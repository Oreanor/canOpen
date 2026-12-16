using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace GlbViewer
{
    /// <summary>Per-user file type registration (HKCU, no admin rights).</summary>
    static class Associations
    {
        const string ProgId = "GlbViewer.Media", AppName = "GLB Viewer";
        const string Classes = @"Software\Classes\", AppKey = @"Software\GlbViewer";
        const string AppClass = @"Applications\glbviewer.exe";

        [DllImport("shell32.dll")] static extern void SHChangeNotify(int ev, int flags, IntPtr a, IntPtr b);

        static void Set(string key, string name, string value)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(key)) k.SetValue(name, value);
        }

        public static void Register()
        {
            var exe = "\"" + Application.ExecutablePath + "\"";
            foreach (var cls in new[] { ProgId, AppClass })
            {
                Set(Classes + cls, "FriendlyTypeName", AppName);
                Set(Classes + cls + @"\DefaultIcon", "", exe + ",0");
                Set(Classes + cls + @"\shell\open\command", "", exe + " \"%1\"");
            }
            Set(AppKey + @"\Capabilities", "ApplicationName", AppName);
            Set(AppKey + @"\Capabilities", "ApplicationDescription", "Просмотр моделей, видео и картинок");
            foreach (var ext in Media.AllExtensions)
            {
                Set(AppKey + @"\Capabilities\FileAssociations", ext, ProgId);
                Set(Classes + ext + @"\OpenWithProgids", ProgId, "");
            }
            // Models usually have no owner: claim them if so. The rest Windows lets only the user switch.
            foreach (var ext in Media.Model)
                using (var k = Registry.CurrentUser.CreateSubKey(Classes + ext))
                    if (string.IsNullOrEmpty(k.GetValue("") as string)) k.SetValue("", ProgId);
            Set(@"Software\RegisteredApplications", AppName, AppKey + @"\Capabilities");
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }

        public static void Unregister()
        {
            var hkcu = Registry.CurrentUser;
            foreach (var ext in Media.AllExtensions)
            {
                using (var k = hkcu.OpenSubKey(Classes + ext + @"\OpenWithProgids", true)) k?.DeleteValue(ProgId, false);
                using (var k = hkcu.OpenSubKey(Classes + ext, true))
                    if (k?.GetValue("") as string == ProgId) k.DeleteValue("");
            }
            using (var k = hkcu.OpenSubKey(@"Software\RegisteredApplications", true)) k?.DeleteValue(AppName, false);
            foreach (var key in new[] { Classes + ProgId, Classes + AppClass, AppKey }) hkcu.DeleteSubKeyTree(key, false);
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }
    }
}
