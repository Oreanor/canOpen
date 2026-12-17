using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using static CanOpen.Ffmpeg;

namespace CanOpen
{
    /// <summary>A JSON object from the page with checked access to its fields.</summary>
    class J
    {
        readonly Dictionary<string, object> d;
        public J(object o) { d = o as Dictionary<string, object> ?? new Dictionary<string, object>(); }
        public bool Has(string k) => d.TryGetValue(k, out var v) && v != null;
        public string S(string k) => d.TryGetValue(k, out var v) ? v as string : null;
        public double N(string k, double def = 0) =>
            d.TryGetValue(k, out var v) && v != null && double.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out var x) && !double.IsNaN(x) && !double.IsInfinity(x) ? x : def;
        public bool B(string k) => d.TryGetValue(k, out var v) && v is bool b && b;
        public J O(string k) => new J(d.TryGetValue(k, out var v) ? v : null);
        public List<J> L(string k) => (d.TryGetValue(k, out var v) && v is IEnumerable e && !(v is string) ? e.Cast<object>() : new object[0]).Select(x => new J(x)).ToList();
        public string[] Strings(string k) => (d.TryGetValue(k, out var v) && v is IEnumerable e && !(v is string) ? e.Cast<object>() : new object[0]).OfType<string>().ToArray();
    }

    /// <summary>Turns an edit described by the page into ffmpeg runs.</summary>
    static class Render
    {
        public const double Edge = 0.005; // a few milliseconds of fade on every cut, or it clicks

        static string Pick(string value, params string[] allowed) =>
            allowed.Contains(value) ? value : throw new ArgumentException(L.T("недопустимое значение: {0}", value));

        static double Clamp(double v, double lo, double hi) => Math.Max(lo, Math.Min(hi, v));

        class Clip { public string Src; public double In, Out, Gain = 1, G0 = 1, G1 = 1; public bool Audio, Rev, EdgeIn, EdgeOut; public double Dur => Out - In; }

        static List<Clip> Clips(J a, bool silenceAllowed)
        {
            var list = a.L("clips").Select(c => new Clip
            {
                Src = c.S("src"), In = Math.Max(0, c.N("in")), Out = c.N("out"), Audio = c.Has("audio") ? c.B("audio") : true,
                Gain = Clamp(c.N("gain", 1), 0, 16), G0 = Clamp(c.N("g0", 1), 0, 16), G1 = Clamp(c.N("g1", 1), 0, 16),
                Rev = c.B("rev"), EdgeIn = c.B("edgeIn"), EdgeOut = c.B("edgeOut"),
            }).Where(c => c.Dur > 0.0005).ToList();
            if (list.Count == 0) throw new ArgumentException(L.T("нечего сохранять"));
            foreach (var c in list)
                if (c.Src == null ? !silenceAllowed : !File.Exists(c.Src)) throw new FileNotFoundException(L.T("нет файла {0}", c.Src));
            return list;
        }

        static string Input(Clip c) => "-ss " + N(c.In) + " -t " + N(c.Dur) + " -i " + Q(c.Src) + " ";

        // ---- video ----

        static readonly string[] Containers = { "mp4", "mkv", "webm", "mov" };

        static string VideoCodec(string v, int q)
        {
            var enc = Encoders();
            switch (v)
            {
                case "h264": return "-c:v libx264 -preset medium -crf " + new[] { 18, 23, 28 }[q] + " -pix_fmt yuv420p";
                case "h265": return "-c:v libx265 -preset medium -crf " + new[] { 20, 26, 30 }[q] + " -pix_fmt yuv420p -tag:v hvc1";
                case "vp9": return "-c:v libvpx-vp9 -b:v 0 -crf " + new[] { 24, 32, 40 }[q] + " -row-mt 1 -deadline good -cpu-used 4 -pix_fmt yuv420p";
                case "av1":
                    return enc.Contains("libsvtav1") ? "-c:v libsvtav1 -preset 8 -crf " + new[] { 26, 35, 45 }[q] + " -pix_fmt yuv420p"
                        : "-c:v libaom-av1 -b:v 0 -cpu-used 6 -row-mt 1 -crf " + new[] { 26, 35, 45 }[q] + " -pix_fmt yuv420p";
            }
            throw new ArgumentException(L.T("кодек {0}", v));
        }

        static string AudioCodec(string a, int q, string container)
        {
            switch (a)
            {
                case "aac": return "-c:a aac -b:a " + new[] { "256k", "192k", "128k" }[q];
                case "mp3": return "-c:a libmp3lame -b:a " + new[] { "320k", "192k", "128k" }[q];
                case "opus": return "-c:a libopus -ar 48000 -b:a " + new[] { "192k", "128k", "96k" }[q];
                case "vorbis": return "-c:a libvorbis -q:a " + new[] { 8, 5, 3 }[q];
                case "flac": return "-c:a flac";
                case "wav": return "-c:a " + new[] { "pcm_f32le", "pcm_s24le", "pcm_s16le" }[q];
            }
            throw new ArgumentException(L.T("кодек {0}", a));
        }

        static string Tail(string ext) => ext == "mp4" || ext == "mov" || ext == "m4a" ? " -movflags +faststart " : " ";

        /// <summary>Video with sound: cut by key frames without re-encoding, or re-encoded exactly.</summary>
        public static async Task Video(J a, string output, Action<double> progress, CancellationToken stop)
        {
            var clips = Clips(a, false);
            var container = Pick(a.S("container"), Containers);
            var v = Pick(a.S("video"), "copy", "h264", "h265", "vp9", "av1");
            var au = Pick(a.S("audio"), "copy", "aac", "mp3", "opus", "flac", "none");
            var q = (int)Clamp(a.N("q", 1), 0, 2);
            var total = clips.Sum(c => c.Dur);
            if (v == "copy")
            {
                if (clips.Select(c => c.Src).Distinct(StringComparer.OrdinalIgnoreCase).Count() > 1) throw new ArgumentException(L.T("без перекодирования можно только куски одного файла"));
                var acodec = au == "none" ? "-an" : au == "copy" ? "-c:a copy" : AudioCodec(au, q, container);
                await Copy(clips, "-map 0:v:0 " + (au == "none" ? "" : "-map 0:a? ") + "-c:v copy " + acodec + " -sn", container, output, total, progress, stop);
                return;
            }
            if (au == "copy") throw new ArgumentException(L.T("при перекодировании видео звук тоже перекодируется"));

            int w = (int)Clamp(a.N("w", 1280), 16, 8192) & ~1, h = (int)Clamp(a.N("h", 720), 16, 8192) & ~1;
            var fps = a.S("fps") ?? "30";
            if (!Regex.IsMatch(fps, @"^\d{1,6}(\.\d{1,6})?(/\d{1,6})?$") || fps.StartsWith("0")) fps = "30";
            var sound = au != "none" && clips.Any(c => c.Audio);
            var f = new StringBuilder();
            var inputs = new StringBuilder();
            for (int i = 0; i < clips.Count; i++)
            {
                var c = clips[i];
                inputs.Append(Input(c));
                f.Append($"[{i}:v:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},format=yuv420p,setpts=PTS-STARTPTS[v{i}];");
                if (!sound) continue;
                if (c.Audio) f.Append($"[{i}:a:0]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS");
                else f.Append($"anullsrc=r=48000:cl=stereo,atrim=duration={N(c.Dur)}");
                if (c.EdgeIn) f.Append($",afade=t=in:d={N(Edge)}");
                if (c.EdgeOut) f.Append($",afade=t=out:st={N(Math.Max(0, c.Dur - Edge))}:d={N(Edge)}");
                f.Append($"[a{i}];");
            }
            for (int i = 0; i < clips.Count; i++) f.Append($"[v{i}]" + (sound ? $"[a{i}]" : ""));
            f.Append($"concat=n={clips.Count}:v=1:a={(sound ? 1 : 0)}[vc]" + (sound ? "[ac]" : "") + ";");
            var fades = a.O("fades");
            double fi = Clamp(fades.N("in"), 0, total / 2), fo = Clamp(fades.N("out"), 0, total / 2);
            f.Append("[vc]null");
            if (fi > 0) f.Append($",fade=t=in:st=0:d={N(fi)}");
            if (fo > 0) f.Append($",fade=t=out:st={N(total - fo)}:d={N(fo)}");
            f.Append("[vo]");
            if (sound)
            {
                f.Append(";[ac]anull");
                if (fi > 0) f.Append($",afade=t=in:st=0:d={N(fi)}");
                if (fo > 0) f.Append($",afade=t=out:st={N(total - fo)}:d={N(fo)}");
                f.Append("[ao]");
            }
            var args = inputs + "-filter_complex " + Q(f.ToString()) + " -map [vo] " + (sound ? "-map [ao] " + AudioCodec(au, q, container) + " " : "-an ")
                + VideoCodec(v, q) + Tail(container) + Q(output);
            await Run(args, total, progress, stop);
        }

        /// <summary>Each piece copied on its own, then glued. Pieces start on key frames: the page snaps them there.</summary>
        static async Task Copy(List<Clip> clips, string streams, string container, string output, double total, Action<double> progress, CancellationToken stop)
        {
            if (clips.Count == 1)
            {
                await Run(Input(clips[0]) + streams + " -avoid_negative_ts make_zero" + Tail(container) + Q(output), total, progress, stop);
                return;
            }
            // The concat demuxer cuts the source itself: each piece then lasts exactly out - in, so sound and picture
            // do not drift apart the way they do when pieces cut into files of their own get glued together.
            var dir = Path.Combine(Program.TempDir, "cut" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            try
            {
                var list = new StringBuilder();
                foreach (var c in clips)
                    list.Append("file '").Append(c.Src.Replace("'", "'\\''")).Append("'\n")
                        .Append("inpoint ").Append(N(c.In)).Append('\n')
                        .Append("outpoint ").Append(N(c.In + c.Dur)).Append('\n');
                var listFile = Path.Combine(dir, "list.txt");
                File.WriteAllText(listFile, list.ToString(), new UTF8Encoding(false));
                await Run("-f concat -safe 0 -i " + Q(listFile) + " " + streams + " -avoid_negative_ts make_zero" + Tail(container) + Q(output), total, progress, stop);
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        // ---- sound ----

        static readonly Dictionary<string, string> CopyExt = new Dictionary<string, string>
        {
            ["aac"] = "m4a", ["mp3"] = "mp3", ["opus"] = "opus", ["vorbis"] = "ogg", ["flac"] = "flac", ["alac"] = "m4a",
            ["ac3"] = "ac3", ["eac3"] = "eac3", ["mp2"] = "mp2", ["pcm_s16le"] = "wav", ["pcm_s24le"] = "wav", ["pcm_f32le"] = "wav",
        };

        /// <summary>Extension that a copied sound track of this codec goes into.</summary>
        public static string CopyExtension(string codec) => codec != null && CopyExt.TryGetValue(codec, out var e) ? e : "mka";

        static readonly Dictionary<string, string> FormatCodec = new Dictionary<string, string>
        { ["mp3"] = "mp3", ["m4a"] = "aac", ["opus"] = "opus", ["ogg"] = "vorbis", ["flac"] = "flac", ["wav"] = "wav" };

        /// <summary>Sound from a list of pieces (from any files, or silence) with volume, fades and reverse.</summary>
        public static async Task Audio(J a, string output, Action<double> progress, CancellationToken stop)
        {
            var clips = Clips(a, true);
            var format = Pick(a.S("format"), "mp3", "m4a", "opus", "ogg", "flac", "wav", "copy");
            var q = (int)Clamp(a.N("q", 0), 0, 2);
            var total = clips.Sum(c => c.Dur);
            if (format == "copy")
            {
                if (clips.Any(c => c.Src == null || !c.Src.Equals(clips[0].Src, StringComparison.OrdinalIgnoreCase) || c.Gain != 1 || c.G0 != 1 || c.G1 != 1 || c.Rev))
                    throw new ArgumentException(L.T("без перекодирования можно только вырезать куски"));
                await Copy(clips, "-map 0:a:0 -vn -sn -c:a copy", Path.GetExtension(output).TrimStart('.'), output, total, progress, stop);
                return;
            }
            var rate = (int)a.N("rate", 0);
            if (rate != 44100 && rate != 48000) rate = (int)Clamp(a.N("sourceRate", 44100), 8000, 384000);
            if (format == "opus") rate = 48000;
            var layout = a.N("channels", 2) == 1 ? "mono" : "stereo";
            var meta = clips.FirstOrDefault(c => c.Src != null)?.Src;

            var f = new StringBuilder();
            var inputs = new StringBuilder();
            for (int i = 0; i < clips.Count; i++)
            {
                var c = clips[i];
                if (c.Src == null) inputs.Append($"-f lavfi -t {N(c.Dur)} -i anullsrc=r={rate}:cl={layout} ");
                else inputs.Append(Input(c));
                f.Append($"[{i}:a:0]aformat=sample_fmts=fltp:sample_rates={rate}:channel_layouts={layout},asetpts=PTS-STARTPTS");
                if (c.Rev) f.Append(",areverse");
                if (Math.Abs(c.Gain - 1) > 1e-6) f.Append($",volume={N(c.Gain)}");
                if (Math.Abs(c.G0 - 1) > 1e-6 || Math.Abs(c.G1 - 1) > 1e-6)
                    f.Append($",volume='{N(c.G0)}+({N(c.G1 - c.G0)})*min(t/{N(c.Dur)},1)':eval=frame");
                if (c.EdgeIn) f.Append($",afade=t=in:d={N(Edge)}");
                if (c.EdgeOut) f.Append($",afade=t=out:st={N(Math.Max(0, c.Dur - Edge))}:d={N(Edge)}");
                f.Append($"[a{i}];");
            }
            for (int i = 0; i < clips.Count; i++) f.Append($"[a{i}]");
            f.Append($"concat=n={clips.Count}:v=0:a=1[ao]");

            var args = new StringBuilder(inputs.ToString());
            int metaIndex = clips.Count;
            if (meta != null) args.Append("-i " + Q(meta) + " ");
            args.Append("-filter_complex " + Q(f.ToString()) + " -map [ao] ");
            if (meta != null)
            {
                args.Append($"-map_metadata {metaIndex} ");
                // Cover art goes along where the format can carry it
                if (format == "mp3" || format == "m4a" || format == "flac") args.Append($"-map {metaIndex}:v:0? -c:v copy -disposition:v:0 attached_pic ");
            }
            args.Append(AudioCodec(FormatCodec[format], q, format) + (format == "mp3" ? " -id3v2_version 3" : "") + Tail(format) + Q(output));
            await Run(args.ToString(), total, progress, stop);
        }

        /// <summary>One frame as PNG.</summary>
        public static Task Frame(string src, double at, string output, CancellationToken stop) =>
            Run("-ss " + N(Math.Max(0, at)) + " -i " + Q(src) + " -map 0:v:0 -frames:v 1 -update 1 " + Q(output), 0, p => { }, stop);
    }
}
