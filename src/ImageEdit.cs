using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using ImageMagick;

namespace CanOpen
{
    /// <summary>Picture edits: turns, flips, crop and size, then any format. All of it in ImageMagick,
    /// so that huge pictures, 16 bits and colour profiles survive.</summary>
    static class ImageEdit
    {
        public static readonly Dictionary<string, MagickFormat> Formats = new Dictionary<string, MagickFormat>
        {
            ["jpg"] = MagickFormat.Jpeg, ["png"] = MagickFormat.Png, ["webp"] = MagickFormat.WebP, ["avif"] = MagickFormat.Avif,
            ["bmp"] = MagickFormat.Bmp, ["tif"] = MagickFormat.Tiff, ["ico"] = MagickFormat.Ico, ["gif"] = MagickFormat.Gif,
        };

        /// <summary>Applies the edits in order. Coordinates of crop and size are in pixels of the picture as it is at that step.</summary>
        static void Apply(IMagickImage<ushort> img, List<J> ops)
        {
            foreach (var op in ops)
                switch (op.S("t"))
                {
                    case "rot": img.Rotate(op.N("v") > 0 ? 90 : -90); break;
                    case "flip": if (op.S("v") == "v") img.Flip(); else img.Flop(); break;
                    case "crop":
                        int x = (int)op.N("x"), y = (int)op.N("y");
                        uint w = (uint)Math.Max(1, op.N("w")), h = (uint)Math.Max(1, op.N("h"));
                        img.Crop(new MagickGeometry(x, y, w, h));
                        img.ResetPage();
                        break;
                    case "resize":
                        img.FilterType = FilterType.Lanczos;
                        img.Resize(new MagickGeometry((uint)Math.Max(1, op.N("w")), (uint)Math.Max(1, op.N("h"))) { IgnoreAspectRatio = true });
                        break;
                }
        }

        static bool Animated(MagickFormat f) => f == MagickFormat.Gif || f == MagickFormat.WebP;

        /// <summary>Writes the edited picture to `output`. Returns a note for the user, or null.</summary>
        public static string Save(string path, List<J> ops, string format, int quality, bool keepMeta, bool stripGps, string output)
        {
            if (!Formats.TryGetValue(format, out var fmt)) throw new ArgumentException(L.T("формат {0}", format));
            var ext = Path.GetExtension(path).ToLowerInvariant();
            var jpeg = ext == ".jpg" || ext == ".jpeg" || ext == ".jpe" || ext == ".jfif";
            // Only turned or flipped: a JPEG keeps every pixel, only its orientation mark changes.
            if (jpeg && fmt == MagickFormat.Jpeg && keepMeta && !stripGps && ops.All(o => o.S("t") == "rot" || o.S("t") == "flip"))
            {
                var bytes = File.ReadAllBytes(path);
                var now = Orientation(bytes, out var at);
                if (now > 0)
                {
                    var next = Compose(now, ops);
                    Write16(bytes, at.Item1, at.Item2, (ushort)next);
                    File.WriteAllBytes(output, bytes);
                    return null;
                }
            }

            using (var all = new MagickImageCollection())
            {
                var settings = new MagickReadSettings();
                if (!Animated(fmt)) { settings.FrameIndex = 0; settings.FrameCount = 1; }
                all.Read(path, settings);
                if (all.Count > 1) all.Coalesce();
                foreach (var img in all)
                {
                    img.AutoOrient();
                    Apply(img, ops);
                    if (!keepMeta) img.Strip();
                    else if (stripGps && img.GetExifProfile() is IExifProfile exif)
                    {
                        foreach (var v in exif.Values.ToList()) if (v.Tag.ToString().StartsWith("GPS")) exif.RemoveValue(v.Tag);
                        exif.RemoveValue(ExifTag.GPSIFDOffset);
                        img.SetProfile(exif);
                    }
                    img.Quality = (uint)Math.Max(1, Math.Min(100, quality));
                    if (fmt == MagickFormat.Ico)
                    {
                        if (img.Width > 256 || img.Height > 256) img.Resize(256, 256);
                        img.Settings.SetDefine(MagickFormat.Icon, "auto-resize", "256,128,64,48,32,16");
                    }
                    if (fmt == MagickFormat.Jpeg && img.HasAlpha) { img.BackgroundColor = MagickColors.White; img.Alpha(AlphaOption.Remove); }
                }
                if (all.Count > 1 && Animated(fmt)) all.Write(output, fmt);
                else all[0].Write(output, fmt);
            }
            return jpeg && fmt == MagickFormat.Jpeg && ops.All(o => o.S("t") == "rot" || o.S("t") == "flip") && keepMeta && !stripGps
                ? L.T("В этом JPEG нет метки поворота, поэтому он пересжат") : null;
        }

        /// <summary>The edited picture as PNG bytes, for the clipboard.</summary>
        public static byte[] Png(string path, List<J> ops)
        {
            using (var img = new MagickImage(path, new MagickReadSettings { FrameIndex = 0, FrameCount = 1 }))
            {
                img.AutoOrient();
                Apply(img, ops);
                if (img.ColorSpace == ColorSpace.CMYK || img.HasProfile("icc")) img.TransformColorSpace(ColorProfiles.SRGB);
                img.Depth = 8;
                return img.ToByteArray(MagickFormat.Png);
            }
        }

        // ---- the orientation mark inside JPEG ----

        /// <summary>EXIF orientation 1…8 and where its value lies (offset, big endian), or 0 if there is none.</summary>
        static int Orientation(byte[] b, out Tuple<int, bool> at)
        {
            at = null;
            if (b.Length < 4 || b[0] != 0xFF || b[1] != 0xD8) return 0;
            int i = 2;
            while (i + 4 <= b.Length && b[i] == 0xFF)
            {
                int marker = b[i + 1], len = b[i + 2] << 8 | b[i + 3];
                if (marker == 0xDA || len < 2) break; // image data starts, no EXIF before it
                if (marker == 0xE1 && len > 14 && b[i + 4] == 'E' && b[i + 5] == 'x' && b[i + 6] == 'i' && b[i + 7] == 'f')
                {
                    int tiff = i + 10;
                    bool big = b[tiff] == 'M';
                    int R16(int o) => big ? b[o] << 8 | b[o + 1] : b[o + 1] << 8 | b[o];
                    int R32(int o) => big ? b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3] : b[o + 3] << 24 | b[o + 2] << 16 | b[o + 1] << 8 | b[o];
                    int ifd = tiff + R32(tiff + 4);
                    if (ifd + 2 > b.Length) return 0;
                    int n = R16(ifd);
                    for (int k = 0; k < n; k++)
                    {
                        int e = ifd + 2 + k * 12;
                        if (e + 12 > i + 2 + len) break;
                        if (R16(e) == 0x0112 && R16(e + 2) == 3)
                        {
                            at = Tuple.Create(e + 8, big);
                            var v = R16(e + 8);
                            return v >= 1 && v <= 8 ? v : 1;
                        }
                    }
                    return 0;
                }
                i += 2 + len;
            }
            return 0;
        }

        static void Write16(byte[] b, int o, bool big, ushort v)
        {
            if (big) { b[o] = (byte)(v >> 8); b[o + 1] = (byte)v; }
            else { b[o] = (byte)v; b[o + 1] = (byte)(v >> 8); }
        }

        // What each EXIF orientation does to the stored picture to show it, as a 2×2 matrix on (x, y) with y going down.
        static readonly int[][] Matrix =
        {
            null,
            new[] { 1, 0, 0, 1 }, new[] { -1, 0, 0, 1 }, new[] { -1, 0, 0, -1 }, new[] { 1, 0, 0, -1 },
            new[] { 0, 1, 1, 0 }, new[] { 0, -1, 1, 0 }, new[] { 0, -1, -1, 0 }, new[] { 0, 1, -1, 0 },
        };

        static int[] Mul(int[] a, int[] b) => new[]
        { a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3] };

        static int Compose(int orientation, List<J> ops)
        {
            var m = Matrix[orientation];
            foreach (var op in ops)
            {
                var o = op.S("t") == "rot" ? (op.N("v") > 0 ? 6 : 8) : op.S("v") == "v" ? 4 : 2;
                m = Mul(Matrix[o], m);
            }
            for (int k = 1; k <= 8; k++) if (Matrix[k].SequenceEqual(m)) return k;
            return 1;
        }
    }
}
