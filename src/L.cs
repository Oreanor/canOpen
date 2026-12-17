using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace CanOpen
{
    /// <summary>
    /// Texts of the host in the page's language. Same dictionaries as the page (web\locales\*.json), keyed by the Russian text;
    /// a missing one falls back to English, then to Russian. Placeholders are {0}, {1}…
    /// </summary>
    static class L
    {
        static readonly string Dir = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "web", "locales");
        static readonly string Saved = Path.Combine(Program.DataDir, "lang.txt");
        static Dictionary<string, object> dict = new Dictionary<string, object>();

        public static string Lang { get; private set; } = "ru";

        static L() { Init(); }

        /// <summary>The language of the last run, or of Windows until the page tells.</summary>
        static void Init()
        {
            string l = null;
            try { if (File.Exists(Saved)) l = File.ReadAllText(Saved).Trim(); } catch { }
            if (string.IsNullOrEmpty(l))
            {
                l = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
                if (l == "be" || l == "kk") l = "ru";
                else if (l != "ru" && !File.Exists(Path.Combine(Dir, l + ".json"))) l = "en";
            }
            Load(l);
        }

        public static void Set(string lang)
        {
            if (string.IsNullOrEmpty(lang) || lang == Lang) return;
            Load(lang);
            try { Directory.CreateDirectory(Program.DataDir); File.WriteAllText(Saved, lang); } catch { }
        }

        static void Load(string lang)
        {
            var d = new Dictionary<string, object>();
            if (lang != "ru")
            {
                Merge(d, "en");
                if (lang != "en") Merge(d, lang);
            }
            dict = d;
            Lang = lang;
        }

        static void Merge(Dictionary<string, object> into, string lang)
        {
            try
            {
                var file = Path.Combine(Dir, lang + ".json");
                if (!File.Exists(file)) return;
                var read = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Deserialize<Dictionary<string, object>>(File.ReadAllText(file));
                foreach (var kv in read) into[kv.Key] = kv.Value;
            }
            catch { } // a broken dictionary leaves the texts in English or Russian
        }

        public static string T(string key, params object[] args)
        {
            var s = dict.TryGetValue(key, out var v) && v is string x && x != "" ? x : key;
            if (args.Length == 0) return s;
            try { return string.Format(s, args); }
            catch (FormatException) { return string.Format(key, args); }
        }
    }
}
