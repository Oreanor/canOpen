using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace CanOpen
{
    /// <summary>ffmpeg and ffprobe from PATH or from the program folder, and the commands the editors need.
    /// The page only describes an edit; every command line is built here from checked values.</summary>
    static class Ffmpeg
    {
        static readonly string AppDir = Path.GetDirectoryName(Application.ExecutablePath);
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        static string exe, probe;
        static HashSet<string> encoders;

        static string Find(string name) => (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Concat(new[] { AppDir })
            .Select(d => { try { return Path.Combine(d.Trim('"', ' '), name); } catch { return ""; } })
            .FirstOrDefault(File.Exists);

        public static string Exe => exe ?? (exe = Find("ffmpeg.exe"));
        /// <summary>ffprobe usually comes along; without it there are no key frames, the rest is read from ffmpeg itself.</summary>
        public static string Probe => probe ?? (probe = Find("ffprobe.exe"));

        public static HashSet<string> Encoders()
        {
            if (encoders != null || Exe == null) return encoders ?? new HashSet<string>();
            var set = new HashSet<string>();
            foreach (Match m in Regex.Matches(Capture(Exe, "-hide_banner -encoders", out _), @"^\s[VAS][\.A-Z]{5}\s+(\S+)", RegexOptions.Multiline))
                set.Add(m.Groups[1].Value);
            return encoders = set;
        }

        /// <summary>Quotes one argument the way CommandLineToArgvW reads it back.</summary>
        public static string Q(string s)
        {
            if (s.Length > 0 && s.IndexOfAny(new[] { ' ', '\t', '"', '\'' }) < 0) return s;
            var b = new StringBuilder("\"");
            for (int i = 0; i < s.Length; i++)
            {
                int slashes = 0;
                while (i < s.Length && s[i] == '\\') { slashes++; i++; }
                if (i == s.Length) { b.Append('\\', slashes * 2); break; }
                if (s[i] == '"') b.Append('\\', slashes * 2 + 1).Append('"');
                else b.Append('\\', slashes).Append(s[i]);
            }
            return b.Append('"').ToString();
        }

        public static string N(double v) => v.ToString("0.######", Inv);

        static string Capture(string file, string args, out string stderr)
        {
            using (var p = Process.Start(new ProcessStartInfo(file, args)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            }))
            {
                var err = p.StandardError.ReadToEndAsync();
                var output = p.StandardOutput.ReadToEnd();
                p.WaitForExit();
                stderr = err.Result;
                return output;
            }
        }

        // ---- what is inside a file ----

        /// <summary>Duration, streams and their parameters, in a shape the page uses directly.</summary>
        public static Dictionary<string, object> Info(string path)
        {
            var r = new Dictionary<string, object> { ["duration"] = 0.0, ["start"] = 0.0, ["video"] = false, ["audio"] = false, ["audioTracks"] = 0 };
            if (Probe != null)
            {
                var text = Capture(Probe, "-v error -print_format json -show_format -show_streams " + Q(path), out _);
                var j = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
                if (j.TryGetValue("format", out var f) && f is Dictionary<string, object> format)
                {
                    r["duration"] = Num(format, "duration");
                    r["start"] = Num(format, "start_time");
                    r["format"] = format.TryGetValue("format_name", out var fn) ? fn : "";
                }
                foreach (var s in (j.TryGetValue("streams", out var ss) ? (IEnumerable)ss : new object[0]).OfType<Dictionary<string, object>>())
                {
                    var type = s.TryGetValue("codec_type", out var t) ? t as string : "";
                    var cover = s.TryGetValue("disposition", out var d) && d is Dictionary<string, object> disp && disp.TryGetValue("attached_pic", out var ap) && Convert.ToInt32(ap) == 1;
                    if (type == "video" && !cover && !(bool)r["video"])
                    {
                        r["video"] = true;
                        r["vcodec"] = s["codec_name"];
                        r["width"] = s["width"];
                        r["height"] = s["height"];
                        r["fps"] = s.TryGetValue("avg_frame_rate", out var fr) && fr as string != "0/0" ? fr : s.TryGetValue("r_frame_rate", out var rr) ? rr : "30";
                    }
                    else if (type == "video" && cover) r["cover"] = true;
                    else if (type == "audio")
                    {
                        if (!(bool)r["audio"])
                        {
                            r["audio"] = true;
                            r["acodec"] = s["codec_name"];
                            r["rate"] = (int)Num(s, "sample_rate");
                            r["channels"] = s.TryGetValue("channels", out var ch) ? ch : 2;
                        }
                        r["audioTracks"] = (int)r["audioTracks"] + 1;
                    }
                }
                return r;
            }
            // No ffprobe: ffmpeg prints the same in a human form
            Capture(Exe, "-hide_banner -i " + Q(path), out var info);
            var dur = Regex.Match(info, @"Duration: (\d+):(\d+):([\d.]+)");
            if (dur.Success) r["duration"] = int.Parse(dur.Groups[1].Value) * 3600 + int.Parse(dur.Groups[2].Value) * 60 + double.Parse(dur.Groups[3].Value, Inv);
            var v = Regex.Match(info, @"Stream #\S+: Video: (\w+).*?, (\d{2,5})x(\d{2,5}).*?(?:([\d.]+) fps|([\d.]+) tbr)");
            if (v.Success && !v.Value.Contains("attached pic"))
            {
                r["video"] = true; r["vcodec"] = v.Groups[1].Value;
                r["width"] = int.Parse(v.Groups[2].Value); r["height"] = int.Parse(v.Groups[3].Value);
                r["fps"] = v.Groups[4].Success ? v.Groups[4].Value : v.Groups[5].Value;
            }
            var audios = Regex.Matches(info, @"Stream #\S+: Audio: (\w+).*?, (\d+) Hz, (mono|stereo|[\d.]+)");
            if (audios.Count > 0)
            {
                var a = audios[0];
                r["audio"] = true; r["acodec"] = a.Groups[1].Value; r["rate"] = int.Parse(a.Groups[2].Value);
                r["channels"] = a.Groups[3].Value == "mono" ? 1 : a.Groups[3].Value == "stereo" ? 2 : 6;
                r["audioTracks"] = audios.Count;
            }
            return r;
        }

        static double Num(Dictionary<string, object> d, string k) =>
            d.TryGetValue(k, out var v) && double.TryParse(Convert.ToString(v, Inv), NumberStyles.Float, Inv, out var x) ? x : 0;

        /// <summary>Times of the key frames, counted from the start of the file. Reading packets is fast: nothing gets decoded.</summary>
        public static double[] KeyFrames(string path, double start)
        {
            if (Probe == null) return null;
            var text = Capture(Probe, "-v error -select_streams v:0 -show_entries packet=pts_time,flags -of csv=p=0 " + Q(path), out _);
            var list = new List<double>();
            foreach (var line in text.Split('\n'))
            {
                var parts = line.Trim().Split(',');
                if (parts.Length >= 2 && parts[1].Contains("K") && double.TryParse(parts[0], NumberStyles.Float, Inv, out var t)) list.Add(Math.Max(0, t - start));
            }
            list.Sort();
            return list.ToArray();
        }

        /// <summary>Loudest sample per slice of the first sound track, decoded at a low rate.</summary>
        public static float[] Peaks(string path, int n, double duration)
        {
            const int rate = 2000;
            var res = new float[n];
            var total = Math.Max(1, duration * rate);
            using (var p = Process.Start(new ProcessStartInfo(Exe, "-v error -nostdin -i " + Q(path) + $" -map 0:a:0 -ac 1 -ar {rate} -f s16le -")
            { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true }))
            {
                var s = p.StandardOutput.BaseStream;
                var buf = new byte[1 << 16];
                long i = 0;
                int got, odd = -1;
                while ((got = s.Read(buf, 0, buf.Length)) > 0)
                {
                    int k = 0;
                    if (odd >= 0) { Put((short)(odd | buf[0] << 8)); k = 1; odd = -1; }
                    for (; k + 1 < got; k += 2) Put((short)(buf[k] | buf[k + 1] << 8));
                    if (k < got) odd = buf[k];
                }
                p.WaitForExit();
                void Put(short v)
                {
                    var at = (int)Math.Min(n - 1, i++ * n / total);
                    var a = Math.Abs(v / 32768f);
                    if (a > res[at]) res[at] = a;
                }
            }
            return res;
        }

        // ---- running ----

        /// <summary>Runs ffmpeg, reporting the share of `total` seconds done. Throws with the last lines of its complaints.</summary>
        public static async Task Run(string args, double total, Action<double> progress, CancellationToken stop)
        {
            var p = Process.Start(new ProcessStartInfo(Exe, "-hide_banner -nostdin -y -v error -progress pipe:1 -nostats " + args)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            });
            var tail = new Queue<string>();
            p.ErrorDataReceived += (s, e) => { if (e.Data == null) return; lock (tail) { tail.Enqueue(e.Data); if (tail.Count > 12) tail.Dequeue(); } };
            p.OutputDataReceived += (s, e) =>
            {
                if (e.Data == null || !e.Data.StartsWith("out_time_us=")) return;
                if (long.TryParse(e.Data.Substring(12), out var us) && total > 0) progress(Math.Min(1, us / 1e6 / total));
            };
            p.BeginErrorReadLine();
            p.BeginOutputReadLine();
            using (stop.Register(() => { try { p.Kill(); } catch { } }))
                await Task.Run(() => p.WaitForExit());
            stop.ThrowIfCancellationRequested();
            if (p.ExitCode != 0)
            {
                string why;
                lock (tail) why = string.Join("\n", tail);
                throw new FfmpegException(why);
            }
        }

        public class FfmpegException : Exception { public FfmpegException(string log) : base(L.T("ffmpeg не справился"), new Exception(log)) { } }
    }
}
