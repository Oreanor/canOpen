using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace GlbViewer
{
    static class Program
    {
        public static readonly string DataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "glbviewer");

        /// <summary>Unpacked archives and converted video of this run.</summary>
        public static readonly string TempDir = Path.Combine(DataDir, "temp", Process.GetCurrentProcess().Id.ToString());

        static readonly string Id = "glbviewer-" + Environment.UserName + "-" + Process.GetCurrentProcess().SessionId;

        [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);

        [STAThread]
        static void Main(string[] args)
        {
            // Libraries ask for slightly different versions of System.Memory and friends: give them the one we ship.
            AppDomain.CurrentDomain.AssemblyResolve += (o, e) =>
            {
                var dll = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, new AssemblyName(e.Name).Name + ".dll");
                return File.Exists(dll) ? Assembly.LoadFrom(dll) : null;
            };
            if (args.Length > 0 && args[0] == "--register") { Associations.Register(); return; }
            if (args.Length > 0 && args[0] == "--unregister") { Associations.Unregister(); return; }

            var path = args.Length > 0 ? FullPath(args[0]) : "";

            // One window: a second launch hands its file over to the running one.
            using (new Mutex(true, Id, out var first))
            {
                if (!first && SendToRunning(path)) return;
                Application.EnableVisualStyles();
                var form = new MainForm(path);
                if (first) { Listen(form); var keep = TakeOut.OnClipboard(); ThreadPool.QueueUserWorkItem(_ => CleanTemp(keep)); }
                Application.Run(form);
            }
        }

        /// <summary>Leftovers of runs that did not get to clean up after themselves.</summary>
        static void CleanTemp(string[] keep)
        {
            try
            {
                foreach (var d in Directory.GetDirectories(Path.GetDirectoryName(TempDir)))
                    if (d != TempDir && !keep.Any(k => k.StartsWith(d + "\\"))) try { Directory.Delete(d, true); } catch { }
            }
            catch { }
        }

        static string FullPath(string p)
        {
            try { return Path.GetFullPath(p); } catch { return ""; }
        }

        static bool SendToRunning(string path)
        {
            try
            {
                using (var pipe = new NamedPipeClientStream(".", Id, PipeDirection.Out))
                {
                    pipe.Connect(3000);
                    AllowSetForegroundWindow(-1);
                    var data = Encoding.UTF8.GetBytes(path);
                    pipe.Write(data, 0, data.Length);
                    return true;
                }
            }
            catch { return false; }
        }

        static void Listen(MainForm form)
        {
            new Thread(() =>
            {
                while (true)
                {
                    try
                    {
                        using (var pipe = new NamedPipeServerStream(Id, PipeDirection.In, 1))
                        {
                            pipe.WaitForConnection();
                            using (var r = new StreamReader(pipe, Encoding.UTF8)) form.OpenFromOtherInstance(r.ReadToEnd());
                        }
                    }
                    catch { Thread.Sleep(200); }
                }
            }) { IsBackground = true }.Start();
        }
    }
}
