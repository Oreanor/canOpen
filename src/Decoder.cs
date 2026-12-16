using System;
using System.Collections.Concurrent;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using ImageMagick;
using Wpf = System.Windows.Media.Imaging;

namespace GlbViewer
{
    /// <summary>Decodes exotic rasters and makes thumbnails on a few STA threads (shell handlers want STA).</summary>
    static class Decoder
    {
        static readonly BlockingCollection<Action> Jobs = new BlockingCollection<Action>();

        static Decoder()
        {
            for (int i = 0; i < Math.Min(4, Environment.ProcessorCount); i++)
            {
                var t = new Thread(() => { foreach (var j in Jobs.GetConsumingEnumerable()) j(); }) { IsBackground = true };
                t.SetApartmentState(ApartmentState.STA);
                t.Start();
            }
        }

        /// <summary>Runs the job on the pool. Null on any failure: the page then shows an error or a plain tile.</summary>
        public static Task<byte[]> Run(Func<byte[]> job)
        {
            var tcs = new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
            Jobs.Add(() => { try { tcs.SetResult(job()); } catch { tcs.SetResult(null); } });
            return tcs.Task;
        }

        public static byte[] Full(string path)
        {
            try { return Magick(path, 0); }
            catch (MagickException) { return Wic(path); }
        }

        static byte[] Magick(string path, uint max)
        {
            using (var img = new MagickImage(path, new MagickReadSettings { FrameIndex = 0, FrameCount = 1 }))
            {
                img.AutoOrient();
                if (img.ColorSpace == ColorSpace.CMYK || img.HasProfile("icc")) img.TransformColorSpace(ColorProfiles.SRGB);
                else img.ColorSpace = ColorSpace.sRGB;
                if (max > 0) img.Thumbnail(max, max);
                img.Depth = 8;
                img.Quality = 10; // zlib level 1: it never hits the disk, speed matters more
                return img.ToByteArray(MagickFormat.Png);
            }
        }

        static byte[] Wic(string path)
        {
            using (var f = File.OpenRead(path))
            {
                var frame = Wpf.BitmapDecoder.Create(f, Wpf.BitmapCreateOptions.None, Wpf.BitmapCacheOption.OnLoad).Frames[0];
                var enc = new Wpf.PngBitmapEncoder();
                enc.Frames.Add(Wpf.BitmapFrame.Create(
                    new Wpf.FormatConvertedBitmap(frame, System.Windows.Media.PixelFormats.Bgra32, null, 0)));
                var ms = new MemoryStream();
                enc.Save(ms);
                return ms.ToArray();
            }
        }

        // ---- thumbnails ----

        const int ThumbSize = 320;

        static string ThumbFile(string path, string version)
        {
            using (var sha = SHA1.Create())
            {
                var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(path.ToLowerInvariant() + "|" + version));
                return Path.Combine(Program.DataDir, "thumbs", BitConverter.ToString(hash).Replace("-", "") + ".webp");
            }
        }

        /// <summary>What Windows cannot preview the page draws itself; we only keep it on disk.</summary>
        public static void SaveThumb(string path, string version, byte[] data)
        {
            var f = ThumbFile(path, version);
            Directory.CreateDirectory(Path.GetDirectoryName(f));
            File.WriteAllBytes(f, data);
        }

        public static byte[] Thumb(string path, string version)
        {
            var kind = Media.Kind(path);
            var byPage = kind != "image" && kind != "decoded";
            var saved = ThumbFile(path, version);
            if (byPage && File.Exists(saved)) return File.ReadAllBytes(saved);
            if (kind == "model") return null;
            return ShellThumb(path) ?? (byPage ? null : Magick(path, ThumbSize));
        }

        /// <summary>The same thumbnail Explorer shows, from the same system cache.</summary>
        public static byte[] ShellThumb(string path)
        {
            var iid = typeof(IShellItemImageFactory).GUID;
            if (SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out var factory) != 0) return null;
            const int BiggerOk = 1, ThumbnailOnly = 8;
            var hr = factory.GetImage(new SIZE { cx = ThumbSize, cy = ThumbSize }, BiggerOk | ThumbnailOnly, out var hbmp);
            Marshal.ReleaseComObject(factory);
            if (hr != 0) return null;
            var dc = CreateCompatibleDC(IntPtr.Zero);
            try
            {
                // Ask for top-down 32-bit pixels: FromHbitmap drops alpha, and the section itself does not tell which way up it is.
                var info = new BITMAPINFO { size = 40 };
                if (GetDIBits(dc, hbmp, 0, 0, null, ref info, 0) == 0) return null;
                int w = info.width, h = Math.Abs(info.height);
                info = new BITMAPINFO { size = 40, width = w, height = -h, planes = 1, bits = 32 };
                var px = new byte[w * h * 4];
                if (GetDIBits(dc, hbmp, 0, (uint)h, px, ref info, 0) == 0) return null;
                var alpha = false;
                for (int i = 3; i < px.Length && !alpha; i += 4) alpha = px[i] != 0;
                using (var bmp = new Bitmap(w, h, alpha ? PixelFormat.Format32bppPArgb : PixelFormat.Format32bppRgb))
                {
                    var bits = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, bmp.PixelFormat);
                    Marshal.Copy(px, 0, bits.Scan0, px.Length);
                    bmp.UnlockBits(bits);
                    var ms = new MemoryStream();
                    bmp.Save(ms, ImageFormat.Png);
                    return ms.ToArray();
                }
            }
            finally { DeleteDC(dc); DeleteObject(hbmp); }
        }

        [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }

        [StructLayout(LayoutKind.Sequential)]
        struct BITMAPINFO
        {
            public int size, width, height;
            public short planes, bits;
            public int compression, sizeImage, xPels, yPels, clrUsed, clrImportant;
            public int mask0, mask1, mask2, mask3; // room for what GetDIBits may append
        }

        [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr hbmp); }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        static extern int SHCreateItemFromParsingName(string path, IntPtr ctx, ref Guid iid, out IShellItemImageFactory item);
        [DllImport("gdi32.dll")]
        static extern int GetDIBits(IntPtr dc, IntPtr bmp, uint start, uint lines, byte[] px, ref BITMAPINFO info, uint usage);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    }
}
