using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using System.Xml.Linq;
using Microsoft.Win32;

namespace CanOpen
{
    /// <summary>File types opened by double click. Per user (HKCU), no admin rights.
    /// Windows lets a program take only the types nobody else opens; the rest only the user can switch, in Settings.</summary>
    static class Associations
    {
        public const string AppName = "canOpen";
        const string ProgId = "CanOpen.Media";
        const string Classes = @"Software\Classes\", AppKey = @"Software\CanOpen", AppClass = @"Applications\canOpen.exe";
        const string FileExts = @"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\";
        static readonly string AskedFile = Path.Combine(Program.DataDir, "associations-asked");

        // The supported way to set many types at once: a machine policy Windows applies at every sign-in.
        // Needs admin rights once, and holds the types until the policy is changed or removed here.
        const string PolicyKey = @"SOFTWARE\Policies\Microsoft\Windows\System", PolicyValue = "DefaultAssociationsConfiguration";
        static readonly string PolicyFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "CanOpen", "associations.xml");

        static string Exe => Application.ExecutablePath;
        static string Icon => "\"" + Exe + "\",0";
        static string Command => "\"" + Exe + "\" \"%1\"";

        public static IEnumerable<string> All => Media.Groups.SelectMany(g => g.Exts);

        /// <summary>Only on the very first start, and not if the types were already set up some other way.</summary>
        public static bool ShouldAsk()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(AppKey)) return k == null && !File.Exists(AskedFile);
        }

        public static void MarkAsked()
        {
            Directory.CreateDirectory(Program.DataDir);
            File.WriteAllText(AskedFile, "");
        }

        /// <summary>Per group: is the type ours, does it open here now, and what opens it now.</summary>
        public static object[] Status()
        {
            HashSet<string> on;
            using (var k = Registry.CurrentUser.OpenSubKey(AppKey + @"\Capabilities\FileAssociations"))
                on = new HashSet<string>(k?.GetValueNames() ?? new string[0], StringComparer.OrdinalIgnoreCase);
            return Media.Groups.Select(g => (object)new
            {
                name = L.T(g.Name),
                exts = g.Exts.Select(e => new { e, on = on.Contains(e), def = OpensHere(e), app = Query(e, AssocStr.FriendlyAppName) }).ToArray()
            }).ToArray();
        }

        static bool OpensHere(string ext)
        {
            var exe = Query(ext, AssocStr.Executable);
            try { return exe != null && string.Equals(Path.GetFullPath(exe), Exe, StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }

        /// <summary>Types our machine policy holds, or null when there is no policy of ours.</summary>
        public static string[] Forced()
        {
            using (var k = Registry.LocalMachine.OpenSubKey(PolicyKey))
                if (!string.Equals(k?.GetValue(PolicyValue) as string, PolicyFile, StringComparison.OrdinalIgnoreCase)) return null;
            try
            {
                return XDocument.Load(PolicyFile).Root.Elements("Association")
                    .Where(e => (string)e.Attribute("ProgId") == ProgId).Select(e => (string)e.Attribute("Identifier")).ToArray();
            }
            catch { return null; }
        }

        /// <summary>Asks for admin rights and writes the policy. 0 done, 1223 the user said no, 2 someone else's policy is there.</summary>
        public static int Force(string[] exts)
        {
            var list = Path.Combine(Path.GetTempPath(), "canopen-policy-" + Guid.NewGuid().ToString("N") + ".txt");
            File.WriteAllLines(list, exts);
            try
            {
                using (var p = Process.Start(new ProcessStartInfo(Exe, "--policy \"" + list + "\"") { Verb = "runas", UseShellExecute = true }))
                {
                    p.WaitForExit();
                    return p.ExitCode;
                }
            }
            catch (Win32Exception e) when (e.NativeErrorCode == 1223) { return 1223; }
            finally { try { File.Delete(list); } catch { } }
        }

        /// <summary>Runs elevated: these types, or none (then the policy goes away).</summary>
        public static int WritePolicy(IEnumerable<string> exts)
        {
            var known = new HashSet<string>(All, StringComparer.OrdinalIgnoreCase);
            var list = exts.Select(e => e.Trim()).Where(known.Contains).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            using (var k = Registry.LocalMachine.CreateSubKey(PolicyKey))
            {
                var now = k.GetValue(PolicyValue) as string;
                if (!string.IsNullOrEmpty(now) && !string.Equals(now, PolicyFile, StringComparison.OrdinalIgnoreCase)) return 2; // not ours: leave it
                if (list.Length == 0)
                {
                    k.DeleteValue(PolicyValue, false);
                    try { File.Delete(PolicyFile); } catch { }
                    return 0;
                }
                Directory.CreateDirectory(Path.GetDirectoryName(PolicyFile));
                new XDocument(new XElement("DefaultAssociations", list.Select(e => new XElement("Association",
                    new XAttribute("Identifier", e.ToLowerInvariant()), new XAttribute("ProgId", ProgId), new XAttribute("ApplicationName", AppName))))).Save(PolicyFile);
                k.SetValue(PolicyValue, PolicyFile);
            }
            return 0;
        }

        /// <summary>Makes exactly these types ours, and lets go of the rest.</summary>
        public static void Apply(IEnumerable<string> wanted)
        {
            var on = new HashSet<string>(wanted.Where(e => All.Contains(e, StringComparer.OrdinalIgnoreCase)), StringComparer.OrdinalIgnoreCase);
            var hkcu = Registry.CurrentUser;
            // Asked before our own entries exist, or every type would look taken.
            var free = new HashSet<string>(on.Where(e => Query(e, AssocStr.FriendlyAppName) == null), StringComparer.OrdinalIgnoreCase);

            if (on.Count > 0)
            {
                foreach (var cls in new[] { ProgId, AppClass })
                {
                    Set(Classes + cls, "FriendlyTypeName", AppName);
                    Set(Classes + cls + @"\DefaultIcon", "", Icon);
                    Set(Classes + cls + @"\shell\open\command", "", Command);
                }
                Set(AppKey + @"\Capabilities", "ApplicationName", AppName);
                Set(AppKey + @"\Capabilities", "ApplicationDescription", "Просмотр 3D, видео, звука, картинок, документов и архивов");
                Set(AppKey + @"\Capabilities", "ApplicationIcon", Icon);
                hkcu.DeleteSubKeyTree(AppKey + @"\Capabilities\FileAssociations", false);
                foreach (var e in on) Set(AppKey + @"\Capabilities\FileAssociations", e, ProgId);
                Set(@"Software\RegisteredApplications", AppName, AppKey + @"\Capabilities");
            }

            // Earlier versions put every extension in "Open with", so the whole list gets cleaned.
            var stuck = false;
            foreach (var e in Media.AllExtensions.Concat(All).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (on.Contains(e))
                {
                    Set(Classes + e + @"\OpenWithProgids", ProgId, "");
                    if (free.Contains(e)) Set(Classes + e, "", ProgId);
                    continue;
                }
                using (var k = hkcu.OpenSubKey(Classes + e + @"\OpenWithProgids", true)) k?.DeleteValue(ProgId, false);
                using (var k = hkcu.OpenSubKey(Classes + e, true)) if (k?.GetValue("") as string == ProgId) k.DeleteValue("");
                if (!DropUserChoice(e)) stuck = true;
            }

            if (on.Count == 0)
            {
                using (var k = hkcu.OpenSubKey(@"Software\RegisteredApplications", true)) k?.DeleteValue(AppName, false);
                hkcu.DeleteSubKeyTree(AppKey, false);
                // A type Windows would not give back still needs a way to open
                if (!stuck) foreach (var key in new[] { Classes + ProgId, Classes + AppClass }) hkcu.DeleteSubKeyTree(key, false);
            }
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }

        /// <summary>The user made us the default in Settings and now unticks the type: give it back to Windows.
        /// False if Windows does not allow it (it guards some types, PDF among them).</summary>
        static bool DropUserChoice(string ext)
        {
            using (var key = Registry.CurrentUser.OpenSubKey(FileExts + ext, true))
            {
                if (key == null) return true;
                foreach (var name in key.GetSubKeyNames().Where(n => n.StartsWith("UserChoice", StringComparison.OrdinalIgnoreCase)))
                {
                    string id;
                    using (var choice = key.OpenSubKey(name))
                    using (var nested = choice?.OpenSubKey("ProgId"))
                        id = (choice?.GetValue("ProgId") ?? nested?.GetValue("ProgId")) as string;
                    if (id != ProgId && id != AppClass) continue;
                    try
                    {
                        try { key.DeleteSubKey(name); }
                        catch (InvalidOperationException) { key.DeleteSubKeyTree(name); } // has subkeys
                    }
                    catch { return false; }
                }
            }
            return true;
        }

        /// <summary>Up to 1.0 the app was "GLB Viewer": its types carry over to the new name, and the old entries go.</summary>
        public static void MigrateLegacy()
        {
            const string OldProgId = "GlbViewer.Media", OldAppName = "GLB Viewer", OldAppKey = @"Software\GlbViewer", OldAppClass = @"Applications\glbviewer.exe";
            var hkcu = Registry.CurrentUser;
            string[] exts;
            using (var k = hkcu.OpenSubKey(OldAppKey))
            {
                if (k == null) return;
                using (var f = k.OpenSubKey(@"Capabilities\FileAssociations")) exts = f?.GetValueNames() ?? new string[0];
            }
            foreach (var e in Media.AllExtensions.Concat(All).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                using (var k = hkcu.OpenSubKey(Classes + e + @"\OpenWithProgids", true)) k?.DeleteValue(OldProgId, false);
                using (var k = hkcu.OpenSubKey(Classes + e, true)) if (k?.GetValue("") as string == OldProgId) k.DeleteValue("");
            }
            using (var k = hkcu.OpenSubKey(@"Software\RegisteredApplications", true)) k?.DeleteValue(OldAppName, false);
            hkcu.DeleteSubKeyTree(OldAppKey, false);
            hkcu.DeleteSubKeyTree(Classes + OldAppClass, false);
            // A machine policy or a choice made in Settings may still name the old ProgId: keep it, opening here.
            Set(Classes + OldProgId, "FriendlyTypeName", AppName);
            Set(Classes + OldProgId + @"\DefaultIcon", "", Icon);
            Set(Classes + OldProgId + @"\shell\open\command", "", Command);
            if (exts.Length > 0) Apply(exts);
            else SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }

        /// <summary>The folder was moved: point the registration at this copy, unless the old one is still there.</summary>
        public static void Repair()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(Classes + ProgId + @"\shell\open\command"))
            {
                var command = k?.GetValue("") as string;
                if (command == null || command == Command) return;
                var old = command.Split('"').Skip(1).FirstOrDefault();
                if (!string.IsNullOrEmpty(old) && File.Exists(old)) return;
            }
            foreach (var cls in new[] { ProgId, AppClass })
            {
                Set(Classes + cls + @"\DefaultIcon", "", Icon);
                Set(Classes + cls + @"\shell\open\command", "", Command);
            }
            using (var k = Registry.CurrentUser.OpenSubKey(AppKey + @"\Capabilities", true)) k?.SetValue("ApplicationIcon", Icon);
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }

        static void Set(string key, string name, string value)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(key)) k.SetValue(name, value);
        }

        enum AssocStr { Executable = 2, FriendlyAppName = 4 }

        /// <summary>What Windows would use for the type now, or null when nothing opens it.</summary>
        static string Query(string ext, AssocStr what)
        {
            const int IgnoreUnknown = 0x400, NoTruncate = 0x20;
            var size = 1024u;
            var buf = new StringBuilder((int)size);
            return AssocQueryString(IgnoreUnknown | NoTruncate, what, ext, null, buf, ref size) == 0 && buf.Length > 0 ? buf.ToString() : null;
        }

        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
        static extern int AssocQueryString(int flags, AssocStr str, string assoc, string extra, StringBuilder outBuf, ref uint size);
        [DllImport("shell32.dll")] static extern void SHChangeNotify(int ev, int flags, IntPtr a, IntPtr b);
    }
}
