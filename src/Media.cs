using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace CanOpen
{
    /// <summary>Which files we show, and folder listings.</summary>
    static class Media
    {
        static HashSet<string> Set(string s) =>
            new HashSet<string>(s.Split(' ').Select(x => "." + x), StringComparer.OrdinalIgnoreCase);

        public static readonly HashSet<string> Model = Set("glb gltf fbx obj stl ply dae 3mf usdz");
        public static readonly HashSet<string> Video = Set(
            "mp4 m4v mov webm mkv ogv avi wmv flv f4v mpg mpeg mpe m2v 3gp 3g2 mts m2ts m2t vob asf divx ogm mxf rm rmvb dv amv wtv y4m");
        // Chromium plays the common ones, ffmpeg helps with the rest. Same for video. No .ts: that is TypeScript more often.
        public static readonly HashSet<string> Audio = Set(
            "mp3 wav flac ogg oga opus m4a m4b aac weba wma aif aiff aifc mka mp2 ac3 eac3 dts amr ape wv tta au caf mpc w64");
        // Chromium shows these itself.
        public static readonly HashSet<string> Image = Set(
            "png apng jpg jpeg jpe jfif gif webp avif bmp dib ico cur svg");
        // These are decoded by ImageMagick / WIC and handed over as PNG.
        public static readonly HashSet<string> Decoded = Set(
            "tif tiff heic heif hif psd psb tga exr hdr dds jxl jp2 j2k jpf jpx pcx pnm ppm pgm pbm pam pfm " +
            "xcf ora qoi sgi xpm xbm wbmp ras cin dpx fits fts pict pct icb vda vst jng mng jxr wdp " +
            "dng cr2 cr3 crw nef nrw arw sr2 srf orf rw2 rwl raf pef srw 3fr dcr erf iiq k25 kdc mef mos mrw x3f");

        // Office formats that can be shown without Office.
        public static readonly HashSet<string> Doc = Set("docx docm dotx");
        public static readonly HashSet<string> Sheet = Set("xlsx xlsm xlsb xls ods csv tsv");
        public static readonly HashSet<string> Text = Set(
            "txt md markdown log json jsonl json5 xml yml yaml toml ini cfg conf env properties srt vtt ass lrc nfo diy tex rst " +
            "html htm css scss less js mjs cjs jsx ts tsx vue svelte py rb php java kt kts c h cc cpp hpp cs csproj sln go rs swift " +
            "m lua pl r sql sh bash bat cmd ps1 psm1 reg gradle cmake glsl vert frag hlsl wgsl shader diff patch gitignore gitattributes editorconfig");
        static readonly HashSet<string> TextNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            { "README", "LICENSE", "COPYING", "CHANGELOG", "AUTHORS", "NOTICE", "Makefile", "Dockerfile" };
        // One compressed stream, read front to back; the others have a table of contents.
        public static readonly HashSet<string> Packed = Set("gz tgz bz2 tbz2 xz txz");
        public static readonly HashSet<string> Archives = new HashSet<string>(
            Set("zip rar 7z tar cbz cbr cb7").Concat(Packed), StringComparer.OrdinalIgnoreCase);

        // Text types one may want to open here on double click. Code and scripts never: they belong to the editor or must run.
        public static readonly HashSet<string> PlainText = Set("txt md markdown log json jsonl json5 xml yml yaml toml ini cfg conf srt vtt ass lrc nfo rst tex");

        /// <summary>What the "which files to open here" window offers, group by group.</summary>
        public static readonly (string Name, string[] Exts)[] Groups =
        {
            ("Видео", Video.ToArray()),
            ("Аудио", Audio.ToArray()),
            ("Картинки", Image.Concat(Decoded).ToArray()),
            ("3D", Model.ToArray()),
            ("Документы", new[] { ".pdf" }.Concat(Doc).Concat(Sheet).ToArray()),
            ("Текст", PlainText.ToArray()),
            ("Архивы", Archives.ToArray()),
        };

        public static IEnumerable<string> AllExtensions => new[] { Model, Video, Audio, Image, Decoded, Doc, Sheet, Text, Archives }
            .SelectMany(x => x).Concat(new[] { ".pdf" });

        public static string Kind(string path)
        {
            var e = Path.GetExtension(path);
            return Model.Contains(e) ? "model" : Video.Contains(e) ? "video" : Audio.Contains(e) ? "audio"
                : Image.Contains(e) ? "image" : Decoded.Contains(e) ? "decoded"
                : e.Equals(".pdf", StringComparison.OrdinalIgnoreCase) ? "pdf" : Doc.Contains(e) ? "doc" : Sheet.Contains(e) ? "sheet"
                : Archives.Contains(e) ? "archive" : Text.Contains(e) || TextNames.Contains(Path.GetFileName(path)) ? "text" : null;
        }

        static long Unix(DateTime utc) => (long)(utc - new DateTime(1970, 1, 1)).TotalMilliseconds;

        /// <summary>Folder contents as a message for the page; an empty path lists the drives.</summary>
        public static Dictionary<string, object> List(string dir)
        {
            var folders = new List<object>();
            var files = new List<object>();
            if (dir == "")
            {
                foreach (var d in DriveInfo.GetDrives().Where(d => d.IsReady))
                    folders.Add(new { n = d.Name + "  " + d.VolumeLabel, p = d.Name });
            }
            else
            {
                foreach (var f in new DirectoryInfo(dir).EnumerateFileSystemInfos())
                {
                    try
                    {
                        if ((f.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                        if (!(f is FileInfo fi)) { folders.Add(new { n = f.Name, p = f.FullName, m = Unix(f.LastWriteTimeUtc) }); continue; }
                        var kind = Kind(fi.Name);
                        if (kind != null)
                            files.Add(new { n = fi.Name, p = fi.FullName, k = kind, s = fi.Length,
                                m = Unix(fi.LastWriteTimeUtc) });
                    }
                    catch (IOException) { } // gone in between
                    catch (UnauthorizedAccessException) { }
                }
            }
            // An unpacked archive pretends to be a folder next to the archive itself.
            var a = dir == "" ? null : Archive.Find(dir);
            if (a != null)
                foreach (var o in a.OthersIn(dir))
                    files.Add(new { n = Path.GetFileName(o.Key), p = o.Key, k = "other", s = o.Value, m = 0L });
            var atRoot = a != null && dir.Length == a.Root.Length;
            return new Dictionary<string, object>
            {
                ["title"] = a == null ? dir : a.Source + dir.Substring(a.Root.Length),
                ["archive"] = a == null ? null : Path.GetFileNameWithoutExtension(a.Source),
                ["self"] = atRoot ? a.Source : dir, // what to select after going up
                ["t"] = "list", ["dir"] = dir, ["folders"] = folders, ["files"] = files,
                ["parent"] = dir == "" ? null : Path.GetDirectoryName(atRoot ? a.Source : dir) ?? ""
            };
        }
    }
}
