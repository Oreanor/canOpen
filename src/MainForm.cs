using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CanOpen
{
    partial class MainForm : Form
    {
        static readonly string ThemeFile = Path.Combine(Program.DataDir, "theme.txt");
        static readonly bool StartsDark = SavedDark();
        static readonly Color Back = BackOf(StartsDark);
        static Color BackOf(bool dark) => dark ? Color.FromArgb(0x16, 0x17, 0x1a) : Color.FromArgb(0xf2, 0xf3, 0xf5);

        /// <summary>The theme of the last run, so the first frame is not a flash of the other one; else what Windows apps use.</summary>
        static bool SavedDark()
        {
            try { if (File.Exists(ThemeFile)) return File.ReadAllText(ThemeFile).Trim() != "light"; } catch { }
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                return !(k?.GetValue("AppsUseLightTheme") is int v && v == 1);
        }

        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Back };
        readonly Dictionary<string, string> hosts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        readonly Timer refresh = new Timer { Interval = 400 };
        readonly string placementFile = Path.Combine(Program.DataDir, "window.txt");
        readonly System.Threading.ManualResetEventSlim handleReady = new System.Threading.ManualResetEventSlim();

        FileSystemWatcher watcher;
        Process ffmpeg;
        string pending, currentDir;
        bool ready, fullscreen, wasMaximized;
        int listToken;

        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int v, int size);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);

        public MainForm(string path)
        {
            pending = path;
            Text = path == "" ? "canOpen" : Path.GetFileName(path);
            BackColor = Back;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            MinimumSize = new Size(420, 320);
            RestorePlacement();
            Controls.Add(web);
            refresh.Tick += (s, e) => { refresh.Stop(); if (currentDir != null) ShowDir(currentDir, null, true); };
            Activated += (s, e) => web.Focus();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            SetTitleBar(StartsDark);
            handleReady.Set();
        }

        void SetTitleBar(bool dark)
        {
            int on = dark ? 1 : 0;
            DwmSetWindowAttribute(Handle, 20, ref on, 4); // dark or light title bar
        }

        /// <summary>The page picked a theme: the frame and the background under the page follow it.</summary>
        void SetTheme(bool dark)
        {
            BackColor = web.DefaultBackgroundColor = BackOf(dark);
            if (IsHandleCreated) SetTitleBar(dark);
            try { File.WriteAllText(ThemeFile, dark ? "dark" : "light"); } catch { }
        }

        protected override async void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            try { await InitWeb(); }
            catch (Exception ex) when (!IsDisposed)
            {
                MessageBox.Show(this, L.T("Не удалось запустить WebView2:\n{0}", ex.Message), "canOpen");
                Close();
            }
            catch { } // closed while starting
        }

        async Task InitWeb()
        {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.DataDir, "webview"),
                new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required"));
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            var s = core.Settings;
            s.AreDefaultContextMenusEnabled = s.AreBrowserAcceleratorKeysEnabled = s.AreDevToolsEnabled = false;
            s.IsStatusBarEnabled = s.IsZoomControlEnabled = s.IsPinchZoomEnabled = s.IsSwipeNavigationEnabled = false;

            core.SetVirtualHostNameToFolderMapping("app.example", Path.Combine(Program.AppDir, "web"),
                CoreWebView2HostResourceAccessKind.Allow);
            // Fixed drives only: asking about a sleeping network drive could hang the start.
            foreach (var d in DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed)) MapRoot(d.Name);
            MapRoot(Program.DataDir);
            if (pending != "") MapRoot(pending);
            core.AddWebResourceRequestedFilter("https://media.example/*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += OnResource;
            core.WebMessageReceived += OnMessage;
            core.NavigationStarting += (o, a) => a.Cancel = !a.Uri.StartsWith("https://app.example/");
            core.NewWindowRequested += (o, a) => a.Handled = true;
            core.ContainsFullScreenElementChanged += (o, a) => SetFullscreen(core.ContainsFullScreenElement);
            core.Navigate("https://app.example/index.html");
        }

        // ---- page -> host ----

        async void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                var m = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
                string S(string k) => m.TryGetValue(k, out var v) ? v as string : null;
                switch (S("t"))
                {
                    case "ready":
                        L.Set(S("lang"));
                        ready = true;
                        web.Focus();
                        if (pending != "") Open(pending); else Post(new { t = "empty" });
                        if (Associations.ShouldAsk()) await SendAssoc(new { first = true });
                        break;
                    case "open": Open(S("p")); break;
                    case "drop":
                        var file = e.AdditionalObjects.OfType<CoreWebView2File>().FirstOrDefault();
                        if (file != null) Open(file.Path);
                        break;
                    case "title": Text = S("v"); break;
                    case "theme": SetTheme(m.TryGetValue("dark", out var dk) && dk is bool isDark && isDark); break;
                    case "reload": // another language: the page starts again on the same place
                        ready = false;
                        pending = S("p") ?? "";
                        web.CoreWebView2.Reload();
                        break;
                    case "fullscreen": SetFullscreen(!fullscreen); break;
                    case "escape": if (fullscreen) SetFullscreen(false); else Close(); break;
                    case "dialog":
                        using (var d = new OpenFileDialog())
                        {
                            d.Filter = L.T("Всё, что открывается") + "|" + string.Join(";", Media.AllExtensions.Select(x => "*" + x)) + "|" + L.T("Все файлы") + "|*.*";
                            if (d.ShowDialog(this) == DialogResult.OK) Open(d.FileName);
                        }
                        break;
                    case "reveal": Process.Start("explorer.exe", "/select,\"" + S("p") + "\""); break;
                    case "external": Process.Start("rundll32.exe", "shell32.dll,OpenAs_RunDLL " + S("p")); break;
                    case "assoc": await SendAssoc(new { }); break;
                    case "assocSet":
                        var wanted = ((System.Collections.IEnumerable)m["on"]).Cast<string>().ToArray();
                        await Task.Run(() => { Associations.Apply(wanted); Associations.MarkAsked(); });
                        await SendAssoc(new { applied = true });
                        break;
                    case "assocForce":
                        var all = ((System.Collections.IEnumerable)m["on"]).Cast<string>().ToArray();
                        await Task.Run(() => { Associations.Apply(all); Associations.MarkAsked(); });
                        var code = await Task.Run(() => Associations.Force(all));
                        await SendAssoc(new { applied = true, forced = code });
                        break;
                    case "assocLater": Associations.MarkAsked(); break;
                    case "defaults": Process.Start("ms-settings:defaultapps?registeredAppUser=" + Uri.EscapeDataString(Associations.AppName)); break;
                    case "thumb":
                        var data = Convert.FromBase64String(S("d").Substring(S("d").IndexOf(',') + 1));
                        await Task.Run(() => Decoder.SaveThumb(S("p"), S("v"), data));
                        break;
                    case "convert": await ConvertVideo(S("p")); break;
                    case "call": Call(m); break;
                    case "cancel": Cancel(S("id")); break;
                    case "dirty": dirty = m.TryGetValue("v", out var dv) && dv is bool db && db; break;
                    case "closeNow": closeAllowed = true; Close(); break;
                    case "stopConvert": StopConvert(); break;
                    case "copy":
                        var copied = await Prepare(m);
                        Clipboard.SetDataObject(TakeOut.Data(copied), true);
                        Post(new { t = "info", v = L.T("Скопировано: {0}", copied.Length == 1 ? Path.GetFileName(copied[0]) : copied.Length.ToString()) });
                        break;
                    case "drag":
                        var dragged = await Prepare(m);
                        if ((MouseButtons & MouseButtons.Left) == 0) break; // let go while we were unpacking
                        web.AllowExternalDrop = false; // not onto ourselves
                        try { DoDragDrop(TakeOut.Data(dragged), DragDropEffects.Copy); }
                        finally { web.AllowExternalDrop = true; }
                        break;
                    case "save":
                        var to = TakeOut.PickFolder(Handle);
                        if (to == null) break;
                        var saved = await Prepare(m);
                        if (S("into") != null) Directory.CreateDirectory(to = Path.Combine(to, S("into")));
                        TakeOut.Copy(Handle, saved, to);
                        Post(new { t = "info", v = L.T("Сохранено в {0}", to) });
                        break;
                }
            }
            catch (Exception ex) { Post(new { t = "error", v = ex.Message }); }
        }

        /// <summary>Paths from the page; what is still inside an archive gets unpacked first.</summary>
        async Task<string[]> Prepare(Dictionary<string, object> m)
        {
            var paths = ((System.Collections.IEnumerable)m["ps"]).Cast<string>().ToArray();
            var archive = paths.Length > 0 ? Archive.Find(paths[0]) : null;
            if (archive != null)
            {
                var busy = Task.Run(() => archive.Materialize(paths, () => IsDisposed));
                if (await Task.WhenAny(busy, Task.Delay(300)) != busy) Post(new { t = "busy", v = L.T("Достаю из архива…") });
                await busy;
                Post(new { t = "idle" });
            }
            return paths;
        }

        async Task SendAssoc(object how)
        {
            var groups = await Task.Run(() => Associations.Status());
            var policy = await Task.Run(() => Associations.Forced());
            var m = new Dictionary<string, object> { ["t"] = "assoc", ["groups"] = groups, ["policy"] = policy };
            foreach (var p in how.GetType().GetProperties()) m[p.Name] = p.GetValue(how);
            Post(m);
        }

        // ---- host -> page ----

        void Post(object o)
        {
            if (ready && !IsDisposed) web.CoreWebView2.PostWebMessageAsJson(json.Serialize(o));
        }

        /// <summary>Called from the pipe thread. A second launch may come before the window exists: wait for it.</summary>
        public void OpenFromOtherInstance(string path)
        {
            if (handleReady.Wait(10000)) BeginInvoke((Action)(() => OpenHere(path)));
        }

        void OpenHere(string path)
        {
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            SetForegroundWindow(Handle);
            if (path == "") return;
            if (ready) Open(path); else pending = path;
        }

        /// <summary>Opens a file (with its folder around it) or a folder; "" is the list of drives.</summary>
        void Open(string path)
        {
            if (path == "" || Directory.Exists(path)) ShowDir(path, null, false);
            else if (!File.Exists(path)) Post(new { t = "error", v = L.T("Файл не найден: {0}", path) });
            else if (Media.Kind(path) == null) Post(new { t = "error", v = L.T("Не умею открывать {0}", Path.GetFileName(path)) });
            else if (Media.Kind(path) == "archive") OpenArchive(path);
            else ShowDir(Path.GetDirectoryName(path), Path.GetFileName(path), false);
        }

        async void OpenArchive(string path)
        {
            var token = ++listToken;
            Post(new { t = "busy", v = L.T("Распаковываю {0}…", Path.GetFileName(path)) });
            try
            {
                var a = await Task.Run(() => Archive.Open(path, () => token != listToken));
                if (token != listToken || IsDisposed) return;
                ShowDir(a.Root, null, false);
                if (a.Truncated) Post(new { t = "error", v = L.T("Архив очень большой, показываю только часть") });
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { if (token == listToken) Post(new { t = "error", v = ex.Message }); }
        }

        async void ShowDir(string dir, string open, bool isRefresh)
        {
            var token = ++listToken;
            try
            {
                var list = await Task.Run(() => Media.List(dir));
                if (token != listToken || IsDisposed) return;
                if (dir != "" && MapRoot(dir))
                {
                    ready = false;
                    pending = open == null ? dir : Path.Combine(dir, open);
                    web.CoreWebView2.Reload();
                    return;
                }
                if (!isRefresh) { currentDir = dir; Watch(dir); }
                list["base"] = dir == "" ? "" : UrlFor(dir.TrimEnd('\\') + "\\");
                list["open"] = open;
                list["refresh"] = isRefresh;
                Post(list);
            }
            catch (Exception ex) { if (!isRefresh) Post(new { t = "error", v = ex.Message }); }
        }

        void Watch(string dir)
        {
            watcher?.Dispose();
            watcher = null;
            if (dir == "") return;
            try
            {
                void Kick() { refresh.Stop(); refresh.Start(); }
                FileSystemEventHandler changed = (s, e) => { if (Media.Kind(e.Name) != null) Kick(); };
                // Folders are shown too: one made or removed changes the list (their own Changed events do not)
                FileSystemEventHandler madeOrGone = (s, e) =>
                {
                    if (Media.Kind(e.Name) != null || Directory.Exists(e.FullPath) || !Path.HasExtension(e.Name)) Kick();
                };
                watcher = new FileSystemWatcher(dir) { SynchronizingObject = this };
                watcher.Created += madeOrGone;
                watcher.Deleted += madeOrGone;
                watcher.Changed += changed;
                watcher.Renamed += (s, e) => Kick();
                watcher.EnableRaisingEvents = true;
            }
            catch { } // some network shares do not support it
        }

        static string RootOf(string path) => Path.GetPathRoot(path).TrimEnd('\\');

        /// <summary>Every drive or share gets its own virtual host, so Chromium reads files and seeks video by itself.
        /// True if the host is new: a page that is already loaded will not see it until it is reloaded.</summary>
        bool MapRoot(string path)
        {
            var root = RootOf(path);
            if (root == "" || hosts.ContainsKey(root)) return false;
            hosts[root] = "d" + hosts.Count + ".drive.example";
            web.CoreWebView2.SetVirtualHostNameToFolderMapping(hosts[root], root + "\\", CoreWebView2HostResourceAccessKind.Allow);
            return true;
        }

        string UrlFor(string path)
        {
            var root = RootOf(path);
            return "https://" + hosts[root] + string.Join("/", path.Substring(root.Length).Split('\\').Select(Uri.EscapeDataString));
        }

        async void OnResource(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            using (e.GetDeferral())
            {
                var uri = new Uri(e.Request.Uri);
                var q = new Dictionary<string, string>();
                foreach (var pair in uri.Query.TrimStart('?').Split('&').Select(x => x.Split(new[] { '=' }, 2)).Where(x => x.Length == 2))
                    q[pair[0]] = Uri.UnescapeDataString(pair[1]);
                if (uri.AbsolutePath == "/put")
                {
                    // The page lives on app.example: a POST from it is cross-origin and needs these headers
                    const string cors = "Access-Control-Allow-Origin: https://app.example\nAccess-Control-Allow-Methods: POST\nAccess-Control-Allow-Headers: Content-Type\nCache-Control: no-store";
                    var ok = true;
                    if (e.Request.Method == "POST")
                    {
                        var content = e.Request.Content;
                        q.TryGetValue("id", out var id);
                        ok = await Task.Run(() => { try { SavePut(id, content); return true; } catch { return false; } });
                        if (IsDisposed) return;
                    }
                    else if (e.Request.Method != "OPTIONS") ok = false;
                    e.Response = web.CoreWebView2.Environment.CreateWebResourceResponse(null, ok ? 200 : 500, ok ? "OK" : "Error", cors);
                    return;
                }
                byte[] data = null;
                if (q.TryGetValue("p", out var path) && q.TryGetValue("v", out var v))
                    data = await Decoder.Run(() => uri.AbsolutePath == "/thumb" ? Decoder.Thumb(path, v)
                        : uri.AbsolutePath == "/cover" ? Decoder.ShellThumb(path) : Decoder.Full(path));
                if (IsDisposed) return;
                var env = web.CoreWebView2.Environment;
                e.Response = data == null
                    ? env.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store")
                    : env.CreateWebResourceResponse(new MemoryStream(data), 200, "OK", "Cache-Control: max-age=86400");
            }
        }

        // ---- video and sound Chromium cannot play: re-encode with ffmpeg if there is one ----

        async Task ConvertVideo(string path)
        {
            StopConvert();
            var exe = Ffmpeg.Exe;
            if (exe == null) { Post(new { t = "converted", p = path, why = L.T("ffmpeg не найден") }); return; }

            Directory.CreateDirectory(Program.TempDir);
            var output = Path.Combine(Program.TempDir, Guid.NewGuid().ToString("N") + ".mp4");
            using (var p = ffmpeg = Process.Start(new ProcessStartInfo(exe,
                "-v error -nostdin -y -i " + Ffmpeg.Q(path) + " " + (Media.Kind(path) == "audio" ? "-map 0:a:0 -vn" :
                "-map 0:v:0 -map 0:a:0? -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -vf \"scale=trunc(iw/2)*2:trunc(ih/2)*2\"") +
                " -c:a aac -b:a 256k -ac 2 -movflags +faststart " + Ffmpeg.Q(output))
                { UseShellExecute = false, CreateNoWindow = true }))
            {
                await Task.Run(() => p.WaitForExit());
                if (ffmpeg != p) return; // cancelled or superseded
                ffmpeg = null;
                Post(new { t = "converted", p = path, url = p.ExitCode == 0 ? UrlFor(output) : null, why = L.T("ffmpeg не справился") });
            }
        }

        void StopConvert()
        {
            var p = ffmpeg;
            ffmpeg = null;
            try { p?.Kill(); p?.WaitForExit(1000); } catch { }
        }

        // ---- window ----

        void SetFullscreen(bool on)
        {
            if (on == fullscreen) return;
            fullscreen = on;
            if (on)
            {
                SavePlacement();
                wasMaximized = WindowState == FormWindowState.Maximized;
                WindowState = FormWindowState.Normal;
                FormBorderStyle = FormBorderStyle.None;
                WindowState = FormWindowState.Maximized;
            }
            else
            {
                WindowState = FormWindowState.Normal;
                FormBorderStyle = FormBorderStyle.Sizable;
                if (wasMaximized) WindowState = FormWindowState.Maximized;
            }
        }

        void RestorePlacement()
        {
            StartPosition = FormStartPosition.CenterScreen;
            var area = Screen.PrimaryScreen.WorkingArea;
            Size = new Size(area.Width * 2 / 3, area.Height * 3 / 4);
            try
            {
                var v = File.ReadAllText(placementFile).Split(' ').Select(int.Parse).ToArray();
                var r = new Rectangle(v[0], v[1], v[2], v[3]);
                var visible = Screen.AllScreens.Select(x => Rectangle.Intersect(x.WorkingArea, r));
                if (visible.Any(i => i.Width > 200 && i.Height > 100))
                {
                    StartPosition = FormStartPosition.Manual;
                    Bounds = r;
                }
                if (v[4] == 1) WindowState = FormWindowState.Maximized;
            }
            catch { } // first run
        }

        void SavePlacement()
        {
            try
            {
                var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                Directory.CreateDirectory(Program.DataDir);
                File.WriteAllText(placementFile, string.Join(" ", r.X, r.Y, r.Width, r.Height,
                    WindowState == FormWindowState.Maximized ? 1 : 0));
            }
            catch { }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (dirty && !closeAllowed && ready && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true; // the page asks whether to save first
                Post(new { t = "closeAsk" });
                return;
            }
            lock (jobs) foreach (var j in jobs.Values) j.Cancel();
            if (!fullscreen) SavePlacement();
            StopConvert();
            watcher?.Dispose();
            base.OnFormClosing(e);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            base.OnFormClosed(e);
            web.Dispose();
            listToken++; // stops an archive that is still unpacking
            if (TakeOut.OnClipboard().Any(p => p.StartsWith(Program.TempDir + "\\"))) return; // still to be pasted
            try { if (Directory.Exists(Program.TempDir)) Directory.Delete(Program.TempDir, true); } catch { } // the next start retries
        }
    }
}
