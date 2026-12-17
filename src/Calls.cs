using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using SharpCompress.Common;
using SharpCompress.Writers;
using SharpCompress.Writers.Tar;
using SharpCompress.Writers.Zip;

namespace CanOpen
{
    /// <summary>Requests from the editors: { t: "call", id, fn, a } answered by { t: "reply", id, ok, v | error }.
    /// Long ones send { t: "progress", id, p } and stop on { t: "cancel", id }.</summary>
    partial class MainForm
    {
        readonly Dictionary<string, CancellationTokenSource> jobs = new Dictionary<string, CancellationTokenSource>();
        bool dirty, closeAllowed;

        async void Call(Dictionary<string, object> m)
        {
            var id = m.TryGetValue("id", out var i) ? Convert.ToString(i) : "";
            var fn = m.TryGetValue("fn", out var f) ? f as string : "";
            var a = new J(m.TryGetValue("a", out var args) ? args : null);
            var stop = new CancellationTokenSource();
            lock (jobs) jobs[id] = stop;
            // Progress comes from other threads and often: pass on a few times a second, on the window's thread
            var last = DateTime.MinValue;
            void Report(double p)
            {
                var now = DateTime.UtcNow;
                if ((now - last).TotalMilliseconds < 150 && p < 1) return;
                last = now;
                try { BeginInvoke((Action)(() => Post(new { t = "progress", id, p }))); } catch (InvalidOperationException) { }
            }
            try
            {
                var v = await Do(fn, a, Report, stop.Token);
                Post(new { t = "reply", id, ok = true, v });
            }
            catch (OperationCanceledException) { Post(new { t = "reply", id, ok = false, cancelled = true, error = L.T("Отменено") }); }
            catch (Exception ex)
            {
                Post(new { t = "reply", id, ok = false, error = ex.Message, log = ex.InnerException?.Message });
            }
            finally { lock (jobs) jobs.Remove(id); }
        }

        void Cancel(string id)
        {
            lock (jobs) if (jobs.TryGetValue(id ?? "", out var s)) s.Cancel();
        }

        async Task<object> Do(string fn, J a, Action<double> progress, CancellationToken stop)
        {
            string p = a.S("p");
            switch (fn)
            {
                case "caps":
                    return await Task.Run(() => new
                    {
                        ffmpeg = Ffmpeg.Exe != null, ffprobe = Ffmpeg.Probe != null, enc = Ffmpeg.Encoders().ToArray(),
                        image = ImageEdit.Formats.Keys.ToArray(),
                    });
                case "probe": NeedFfmpeg(); return await Task.Run(() => Ffmpeg.Info(p));
                case "keyframes": NeedFfmpeg(); return await Task.Run(() => Ffmpeg.KeyFrames(p, a.N("start")));
                case "peaks": NeedFfmpeg(); return await Task.Run(() => Ffmpeg.Peaks(p, (int)Math.Max(10, Math.Min(20000, a.N("n", 2000))), a.N("duration")));
                case "pickFolder": return TakeOut.PickFolder(Handle);
                case "target": return Target(p, a.S("ext"), a.S("suffix") ?? L.T(" (правка)"));
                case "exists": return File.Exists(Path.Combine(a.S("dir"), a.S("name")));

                case "render":
                {
                    NeedFfmpeg();
                    var kind = a.S("kind");
                    var dest = Destination(a);
                    var temp = TempFile(Path.GetExtension(dest));
                    try
                    {
                        if (kind == "video") await Render.Video(a.O("project"), temp, progress, stop);
                        else if (kind == "audio") await Render.Audio(a.O("project"), temp, progress, stop);
                        else if (kind == "frame") await Render.Frame(p, a.N("at"), temp, stop);
                        else throw new ArgumentException(kind);
                        return Finish(temp, dest, a);
                    }
                    finally { try { File.Delete(temp); } catch { } }
                }
                case "imageSave":
                {
                    var dest = Destination(a);
                    var temp = TempFile(Path.GetExtension(dest));
                    try
                    {
                        var note = await Task.Run(() => ImageEdit.Save(p, a.L("ops"), a.S("format"), (int)a.N("q", 92), a.B("keepMeta"), a.B("stripGps"), temp));
                        return new { path = Finish(temp, dest, a), note };
                    }
                    finally { try { File.Delete(temp); } catch { } }
                }
                case "imageCopy":
                {
                    var png = await Task.Run(() => ImageEdit.Png(p, a.L("ops")));
                    var data = new DataObject();
                    data.SetData("PNG", false, new MemoryStream(png));
                    using (var ms = new MemoryStream(png))
                    using (var bmp = new System.Drawing.Bitmap(ms))
                    {
                        data.SetImage(bmp);
                        Clipboard.SetDataObject(data, true); // copies at once, so the bitmap may go after it
                    }
                    return true;
                }
                case "upload":
                {
                    // A file the page sent with POST to media.example/put
                    var up = Upload(a.S("id"));
                    if (!File.Exists(up)) throw new FileNotFoundException(L.T("файл не дошёл"));
                    try { return Finish(up, Destination(a), a); }
                    finally { try { File.Delete(up); } catch { } }
                }
                case "textSave":
                    if (a.Has("dir"))
                    {
                        // "Save as": a text from an archive goes to a real folder
                        var dest = Destination(a);
                        if (File.Exists(dest))
                        {
                            if (!a.B("overwrite")) throw new IOException(L.T("Файл уже есть: {0}", Path.GetFileName(dest)));
                            TakeOut.Recycle(Handle, new[] { dest }, true);
                        }
                        await Task.Run(() => SaveText(dest, a.S("text") ?? "", a.S("enc")));
                    }
                    else await Task.Run(() => SaveText(p, a.S("text") ?? "", a.S("enc")));
                    return true;

                case "zip": return await Task.Run(() => Pack(a.Strings("ps"), a.S("dir"), a.S("name"), a.S("format"), (int)a.N("level", 1), progress, stop));
                case "extractHere":
                {
                    var arch = Archive.Find(a.Strings("ps").FirstOrDefault() ?? "") ?? throw new ArgumentException(L.T("это не архив"));
                    var paths = await Prepare(new Dictionary<string, object> { ["ps"] = a.Strings("ps") });
                    var to = Path.Combine(Path.GetDirectoryName(arch.Source), Path.GetFileNameWithoutExtension(arch.Source));
                    Directory.CreateDirectory(to);
                    TakeOut.Copy(Handle, paths, to);
                    return to;
                }
                case "rename": return Rename(p, a.S("name"));
                case "recycle": NotInArchive(a.Strings("ps")); TakeOut.Recycle(Handle, a.Strings("ps"), false); return true;
                case "transfer":
                {
                    var ps = a.Strings("ps");
                    if (a.B("move")) NotInArchive(ps);
                    var to = TakeOut.PickFolder(Handle);
                    if (to == null) return null;
                    var ready = await Prepare(new Dictionary<string, object> { ["ps"] = ps });
                    if (a.B("move")) TakeOut.Move(Handle, ready, to); else TakeOut.Copy(Handle, ready, to);
                    return to;
                }
                case "mkdir":
                {
                    var dir = a.S("dir");
                    NotInArchive(new[] { dir });
                    var made = FreeName(dir, L.T("Новая папка"), "");
                    Directory.CreateDirectory(made);
                    return made;
                }
                case "newText":
                {
                    var dir = a.S("dir");
                    NotInArchive(new[] { dir });
                    var made = FreeName(dir, L.T("Новый"), ".txt");
                    File.WriteAllBytes(made, new byte[0]);
                    return made;
                }
                case "pasteImage":
                {
                    var dir = a.S("dir");
                    NotInArchive(new[] { dir });
                    byte[] png = null;
                    if (Clipboard.ContainsData("PNG") && Clipboard.GetData("PNG") is MemoryStream ms) png = ms.ToArray();
                    else if (Clipboard.ContainsImage())
                        using (var img = Clipboard.GetImage())
                        using (var o = new MemoryStream()) { img.Save(o, System.Drawing.Imaging.ImageFormat.Png); png = o.ToArray(); }
                    if (png == null) return null;
                    var made = FreeName(dir, L.T("Вставка {0}", DateTime.Now.ToString("yyyy-MM-dd HH-mm-ss")), ".png");
                    File.WriteAllBytes(made, png);
                    return made;
                }
            }
            throw new ArgumentException(L.T("неизвестный вызов {0}", fn));
        }

        static void NeedFfmpeg()
        {
            if (Ffmpeg.Exe == null) throw new InvalidOperationException(L.T("Нужен ffmpeg.exe: положите его рядом с программой или в PATH"));
        }

        static void NotInArchive(IEnumerable<string> paths)
        {
            if (paths.Any(x => x != null && Archive.Find(x) != null)) throw new InvalidOperationException(L.T("Внутри архива так нельзя"));
        }

        // ---- where results go ----

        static string TempFile(string ext)
        {
            Directory.CreateDirectory(Program.TempDir);
            return Path.Combine(Program.TempDir, "out" + Guid.NewGuid().ToString("N") + ext);
        }

        static string Upload(string id) =>
            Path.Combine(Program.TempDir, "put-" + (Regex.IsMatch(id ?? "", "^[a-z0-9]{8,40}$") ? id : throw new ArgumentException("id")));

        /// <summary>A free name like "name (правка).ext", "name (правка 2).ext" in the folder of the file.
        /// A file from an archive gets the folder the archive lies in.</summary>
        static object Target(string path, string ext, string suffix)
        {
            var arch = Archive.Find(path);
            var dir = arch != null ? Path.GetDirectoryName(arch.Source) : Path.GetDirectoryName(path);
            ext = "." + (ext ?? Path.GetExtension(path).TrimStart('.'));
            var full = FreeName(dir, Path.GetFileNameWithoutExtension(path) + suffix, ext);
            return new { dir, name = Path.GetFileName(full), archive = arch != null };
        }

        static string FreeName(string dir, string stem, string ext)
        {
            var bare = stem.EndsWith(")") && stem.Contains(" (") ? stem.Substring(0, stem.Length - 1) : null;
            for (int n = 1; ; n++)
            {
                var name = n == 1 ? stem : bare != null ? bare + " " + n + ")" : stem + " " + n;
                var full = Path.Combine(dir, name + ext);
                if (!File.Exists(full) && !Directory.Exists(full)) return full;
            }
        }

        static string Destination(J a)
        {
            var dir = a.S("dir");
            var name = (a.S("name") ?? "").Trim();
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) throw new DirectoryNotFoundException(L.T("Нет такой папки: {0}", dir));
            if (name == "" || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name.Trim('.') == "") throw new ArgumentException(L.T("Недопустимое имя файла"));
            if (Archive.Find(dir) != null) throw new InvalidOperationException(L.T("Сохранить внутрь архива нельзя, выберите другую папку"));
            return Path.Combine(dir, name);
        }

        /// <summary>Puts the finished file in place. What it replaces goes to the Recycle Bin, never away for good.</summary>
        string Finish(string temp, string dest, J a)
        {
            var original = a.S("p");
            var replace = a.B("replace") && original != null;
            if (replace && Archive.Find(original) != null) throw new InvalidOperationException(L.T("Файл из архива заменить нельзя"));
            if (File.Exists(dest) && !a.B("overwrite") && !(replace && dest.Equals(original, StringComparison.OrdinalIgnoreCase)))
                throw new IOException(L.T("Файл уже есть: {0}", Path.GetFileName(dest)));
            var gone = new List<string>();
            if (File.Exists(dest)) gone.Add(dest);
            if (replace && File.Exists(original) && !gone.Contains(original, StringComparer.OrdinalIgnoreCase)) gone.Add(original);
            if (gone.Count > 0) TakeOut.Recycle(Handle, gone, true);
            if (File.Exists(dest)) throw new IOException(L.T("Не получилось убрать старый файл в Корзину"));
            File.Move(temp, dest);
            return dest;
        }

        // ---- text ----

        static void SaveText(string path, string text, string enc)
        {
            if (Archive.Find(path) != null) throw new InvalidOperationException(L.T("Файл из архива так не сохранить, используйте «Сохранить как»"));
            Encoding e;
            byte[] bom = new byte[0];
            switch (enc)
            {
                case "utf-8-bom": e = new UTF8Encoding(false); bom = new byte[] { 0xEF, 0xBB, 0xBF }; break;
                case "utf-16le": e = new UnicodeEncoding(false, false); bom = new byte[] { 0xFF, 0xFE }; break;
                case "utf-16be": e = new UnicodeEncoding(true, false); bom = new byte[] { 0xFE, 0xFF }; break;
                case "windows-1251": e = Encoding.GetEncoding(1251, EncoderFallback.ExceptionFallback, DecoderFallback.ReplacementFallback); break;
                default: e = new UTF8Encoding(false); break;
            }
            byte[] body;
            try { body = e.GetBytes(text); }
            catch (EncoderFallbackException) { throw new InvalidOperationException(L.T("В тексте есть символы, которых нет в кодировке 1251. Сохраните в UTF-8")); }
            var temp = Path.Combine(Path.GetDirectoryName(path), "~" + Path.GetFileName(path) + "." + Guid.NewGuid().ToString("N").Substring(0, 6) + ".tmp");
            using (var s = File.Create(temp)) { s.Write(bom, 0, bom.Length); s.Write(body, 0, body.Length); }
            try
            {
                if (File.Exists(path))
                {
                    try { File.Replace(temp, path, null, true); }
                    catch (IOException) { File.Copy(temp, path, true); File.Delete(temp); } // some shares cannot replace
                }
                else File.Move(temp, path);
            }
            finally { if (File.Exists(temp)) try { File.Delete(temp); } catch { } }
        }

        // ---- files in a folder ----

        static string Rename(string path, string name)
        {
            name = (name ?? "").Trim();
            if (name == "" || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name.Trim('.') == "") throw new ArgumentException(L.T("Недопустимое имя"));
            NotInArchive(new[] { path });
            var to = Path.Combine(Path.GetDirectoryName(path), name);
            if (to == path) return to;
            var sameButCase = to.Equals(path, StringComparison.OrdinalIgnoreCase);
            if (!sameButCase && (File.Exists(to) || Directory.Exists(to))) throw new IOException(L.T("Такое имя уже есть"));
            if (Directory.Exists(path))
            {
                if (sameButCase) { var tmp = path + "~" + Guid.NewGuid().ToString("N").Substring(0, 6); Directory.Move(path, tmp); Directory.Move(tmp, to); }
                else Directory.Move(path, to);
            }
            else File.Move(path, to);
            return to;
        }

        /// <summary>Names in UTF-8 (zip marks them so): otherwise anything not Latin turns into question marks.</summary>
        static SharpCompress.Common.ArchiveEncoding Utf8Names() => new SharpCompress.Common.ArchiveEncoding { Default = Encoding.UTF8, UTF8 = Encoding.UTF8 };

        /// <summary>A zip or tar.gz of these files and folders, next to them.</summary>
        static string Pack(string[] paths, string dir, string name, string format, int level, Action<double> progress, CancellationToken stop)
        {
            if (paths.Length == 0) throw new ArgumentException(L.T("нечего упаковывать"));
            NotInArchive(paths.Concat(new[] { dir }));
            var tgz = format == "tgz";
            var ext = tgz ? ".tar.gz" : ".zip";
            name = (name ?? "").Trim();
            if (name.EndsWith(ext, StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - ext.Length);
            if (name == "" || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) throw new ArgumentException(L.T("Недопустимое имя"));
            var dest = FreeName(dir, name, ext);

            // Every file with its name inside the archive, relative to the folder it was picked in
            var files = new List<Tuple<string, string>>();
            var dirs = new List<Tuple<string, string>>();
            foreach (var p in paths)
            {
                var root = Path.GetDirectoryName(p.TrimEnd('\\'));
                string Rel(string x) => x.Substring(root.Length).TrimStart('\\').Replace('\\', '/');
                if (Directory.Exists(p))
                {
                    foreach (var d in new[] { p }.Concat(Directory.EnumerateDirectories(p, "*", SearchOption.AllDirectories)))
                        if (!Directory.EnumerateFileSystemEntries(d).Any()) dirs.Add(Tuple.Create(d, Rel(d)));
                    foreach (var x in Directory.EnumerateFiles(p, "*", SearchOption.AllDirectories)) files.Add(Tuple.Create(x, Rel(x)));
                }
                else if (File.Exists(p)) files.Add(Tuple.Create(p, Rel(p)));
            }
            long total = Math.Max(1, files.Sum(x => new FileInfo(x.Item1).Length)), done = 0;
            var temp = dest + ".part";
            try
            {
                using (var fs = File.Create(temp))
                {
                    var deflate = new[] { 1, 6, 9 }[Math.Max(0, Math.Min(2, level))];
                    IWriter w = tgz
                        ? WriterFactory.OpenWriter(fs, ArchiveType.Tar, new TarWriterOptions(CompressionType.GZip, true) { ArchiveEncoding = Utf8Names() })
                        : WriterFactory.OpenWriter(fs, ArchiveType.Zip, new ZipWriterOptions(CompressionType.Deflate, deflate) { UseZip64 = total > 0xF0000000L, ArchiveEncoding = Utf8Names() });
                    using (w)
                    {
                        foreach (var d in dirs) w.WriteDirectory(d.Item2, Directory.GetLastWriteTime(d.Item1));
                        foreach (var x in files)
                            using (var src = new Counting(File.OpenRead(x.Item1), n => { done += n; progress((double)done / total); }, stop))
                                w.Write(x.Item2, src, File.GetLastWriteTime(x.Item1));
                    }
                }
                File.Move(temp, dest);
                return dest;
            }
            finally { if (File.Exists(temp)) try { File.Delete(temp); } catch { } }
        }

        /// <summary>Reports how much has been read, and stops reading when asked to.</summary>
        class Counting : Stream
        {
            readonly Stream s; readonly Action<int> read; readonly CancellationToken stop;
            public Counting(Stream s, Action<int> read, CancellationToken stop) { this.s = s; this.read = read; this.stop = stop; }
            public override int Read(byte[] b, int o, int c)
            {
                stop.ThrowIfCancellationRequested();
                var n = s.Read(b, o, c);
                read(n);
                return n;
            }
            public override bool CanRead => true; public override bool CanSeek => false; public override bool CanWrite => false;
            public override long Length => s.Length; public override long Position { get => s.Position; set => throw new NotSupportedException(); }
            public override void Flush() { }
            public override long Seek(long o, SeekOrigin k) => throw new NotSupportedException();
            public override void SetLength(long v) => throw new NotSupportedException();
            public override void Write(byte[] b, int o, int c) => throw new NotSupportedException();
            protected override void Dispose(bool disposing) { if (disposing) s.Dispose(); base.Dispose(disposing); }
        }

        /// <summary>POST https://media.example/put?id=…: a file made on the page (3D export, picture of the model).</summary>
        void SavePut(string id, Stream content)
        {
            Directory.CreateDirectory(Program.TempDir);
            var target = Upload(id);
            using (var to = File.Create(target)) content?.CopyTo(to);
        }
    }
}
