using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CanOpen
{
    /// <summary>Getting files out of the window: clipboard, drag and drop, "save to".</summary>
    static class TakeOut
    {
        public static DataObject Data(string[] paths)
        {
            var list = new StringCollection();
            list.AddRange(paths);
            var data = new DataObject();
            data.SetFileDropList(list);
            data.SetData("Preferred DropEffect", new MemoryStream(new byte[] { 1, 0, 0, 0 })); // copy, never move
            return data;
        }

        /// <summary>Files on the clipboard, so that temporary ones are not deleted before they are pasted.</summary>
        public static string[] OnClipboard()
        {
            try { return Clipboard.ContainsFileDropList() ? Clipboard.GetFileDropList().Cast<string>().ToArray() : new string[0]; }
            catch { return new string[0]; }
        }

        /// <summary>Copies the way Explorer does: with its progress window and its questions about existing files.</summary>
        public static void Copy(IntPtr owner, IEnumerable<string> paths, string to)
        {
            var op = new SHFILEOPSTRUCT
            {
                hwnd = owner, wFunc = 2, pFrom = string.Join("\0", paths) + "\0\0", pTo = to + "\0\0",
                fFlags = 0x40 | 0x200 // undo in Explorer, no question about creating the folder
            };
            var code = SHFileOperation(ref op);
            if (code != 0 && code != 1223 && code != 0x4C7 && !op.aborted) throw new IOException(L.T("Не получилось скопировать, код {0}", code));
        }

        /// <summary>Moves the way Explorer does.</summary>
        public static void Move(IntPtr owner, IEnumerable<string> paths, string to) => Operate(owner, 1, paths, to, 0x40 | 0x200);

        /// <summary>To the Recycle Bin. The page has already asked; quiet ones are files being replaced by a new version.</summary>
        public static void Recycle(IntPtr owner, IEnumerable<string> paths, bool quiet) =>
            Operate(owner, 3, paths, null, (ushort)(0x40 | 0x10 | (quiet ? 0x4 | 0x400 : 0)));

        static void Operate(IntPtr owner, uint func, IEnumerable<string> paths, string to, ushort flags)
        {
            var op = new SHFILEOPSTRUCT { hwnd = owner, wFunc = func, pFrom = string.Join("\0", paths) + "\0\0", pTo = to == null ? null : to + "\0\0", fFlags = flags };
            var code = SHFileOperation(ref op);
            if (code != 0 && code != 1223 && code != 0x4C7 && !op.aborted) throw new IOException(L.T("Не получилось, код {0}", code));
        }

        public static string PickFolder(IntPtr owner)
        {
            var dialog = (IFileOpenDialog)new FileOpenDialogClass();
            dialog.GetOptions(out var options);
            dialog.SetOptions(options | 0x20 | 0x40); // folders, file system only
            dialog.SetTitle(L.T("Куда сохранить"));
            if (dialog.Show(owner) != 0) return null;
            dialog.GetResult(out var item);
            item.GetDisplayName(0x80058000, out var path);
            return path;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct SHFILEOPSTRUCT
        {
            public IntPtr hwnd;
            public uint wFunc;
            public string pFrom, pTo;
            public ushort fFlags;
            [MarshalAs(UnmanagedType.Bool)] public bool aborted;
            public IntPtr mappings;
            public string title;
        }
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref SHFILEOPSTRUCT op);

        [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogClass { }

        [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileOpenDialog
        {
            [PreserveSig] int Show(IntPtr owner);
            void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise(); // not used
            void SetOptions(uint options);
            void GetOptions(out uint options);
            void SetDefaultFolder(); void SetFolder(); void GetFolder(); void GetCurrentSelection(); void SetFileName(); void GetFileName();
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel(); void SetFileNameLabel();
            void GetResult(out IShellItem item);
        }

        [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(); void GetParent();
            void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        }
    }
}
