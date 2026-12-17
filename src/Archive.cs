using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;
using SharpCompress.Archives;
using SharpCompress.Common;
using SharpCompress.Readers;

namespace CanOpen
{
    /// <summary>An archive unpacked to a temporary folder, so that it can be browsed like any other folder.
    /// Only files we can show are unpacked at once; the rest is listed and unpacked when the user takes it out.</summary>
    class Archive
    {
        const long MaxBytes = 4L << 30; // for browsing; taking files out is limited by the disk only
        const int MaxFiles = 100000;

        static readonly Dictionary<string, Archive> Opened = new Dictionary<string, Archive>(StringComparer.OrdinalIgnoreCase);
        static int count;

        public string Source, Root;
        public bool Truncated;
        byte[] zone; // "came from the internet" mark, passed on to the files
        /// <summary>Files that are in the archive but not on the disk (or not shown): full path and size.</summary>
        readonly Dictionary<string, long> others = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);

        class PasswordNeeded : Exception { }

        /// <summary>The archive this unpacked path belongs to, if any.</summary>
        public static Archive Find(string path)
        {
            lock (Opened) return Opened.Values.FirstOrDefault(a => Inside(path, a.Root));
        }

        static bool Inside(string path, string dir) =>
            path.Equals(dir, StringComparison.OrdinalIgnoreCase) || path.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase);

        public List<KeyValuePair<string, long>> OthersIn(string dir)
        {
            lock (others) return others.Where(o => Path.GetDirectoryName(o.Key).Equals(dir, StringComparison.OrdinalIgnoreCase)).ToList();
        }

        public static Archive Open(string path, Func<bool> cancelled)
        {
            var key = path + "|" + File.GetLastWriteTimeUtc(path).Ticks;
            lock (Opened) if (Opened.TryGetValue(key, out var known) && Directory.Exists(known.Root)) return known;

            var a = new Archive { Source = path, Root = Path.Combine(Program.TempDir, "a" + Interlocked.Increment(ref count)) };
            Directory.CreateDirectory(a.Root);
            try { a.Unpack(cancelled); }
            catch { try { Directory.Delete(a.Root, true); } catch { } throw; }
            lock (Opened) Opened[key] = a;
            return a;
        }

        void Unpack(Func<bool> cancelled)
        {
            zone = Zone.Read(Source);
            var left = Math.Min(MaxBytes, FreeSpace() / 2);
            Walk(cancelled, (entry, target, open) =>
            {
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                var ext = Path.GetExtension(target).ToLowerInvariant();
                var show = Media.Kind(target) != null;
                if (show && (entry.Size > left || !Write(entry, target, open, ref left, cancelled))) { Truncated = true; show = false; }
                if (show) return;
                // These two belong to gltf and obj
                if (ext == ".bin" || ext == ".mtl") Write(entry, target, open, ref left, cancelled);
                others[target] = entry.Size;
            });
        }

        /// <summary>Makes sure these files and folders are completely on the disk, ready to be copied out.</summary>
        public void Materialize(ICollection<string> paths, Func<bool> cancelled)
        {
            HashSet<string> wanted;
            lock (others) wanted = new HashSet<string>(
                others.Keys.Where(o => !File.Exists(o) && paths.Any(p => Inside(o, p))), StringComparer.OrdinalIgnoreCase);
            if (wanted.Count == 0) return;
            var left = FreeSpace() - (1L << 29);
            Walk(cancelled, (entry, target, open) =>
            {
                if (!wanted.Contains(target)) return;
                if (!Write(entry, target, open, ref left, cancelled)) throw new IOException(L.T("не хватает места на диске"));
                lock (others) if (Media.Kind(target) != null) others.Remove(target);
            });
        }

        long FreeSpace() => new DriveInfo(Path.GetPathRoot(Root)).AvailableFreeSpace;

        /// <summary>False if it did not fit. The declared size may lie, so what really comes out is counted.</summary>
        bool Write(IEntry entry, string target, Func<Stream> open, ref long left, Func<bool> cancelled)
        {
            if (entry.IsEncrypted) throw new PasswordNeeded();
            var done = false;
            try
            {
                using (var from = open())
                using (var to = File.Create(target))
                {
                    var buf = new byte[1 << 17];
                    int n;
                    while ((n = from.Read(buf, 0, buf.Length)) > 0)
                    {
                        if (cancelled()) throw new OperationCanceledException();
                        if ((left -= n) < 0) return false;
                        to.Write(buf, 0, n);
                    }
                }
                done = true;
            }
            finally { if (!done) try { File.Delete(target); } catch { } }
            if (zone != null) Zone.Write(target, zone);
            if (entry.LastModifiedTime is DateTime t && t.Year > 1980) try { File.SetLastWriteTime(target, t); } catch { }
            return true;
        }

        delegate void Visit(IEntry entry, string target, Func<Stream> open);

        void Walk(Func<bool> cancelled, Visit visit)
        {
            var options = new ReaderOptions
            {
                // Zips made by Windows in Russian carry names in the DOS code page unless flagged as UTF-8.
                ArchiveEncoding = new ArchiveEncoding { Default = Encoding.GetEncoding(866) }
            };
            var files = 0;
            void Each(IEntry entry, Func<Stream> open)
            {
                if (cancelled()) throw new OperationCanceledException();
                if (entry.IsDirectory || !string.IsNullOrEmpty(entry.LinkTarget)) return;
                if (++files > MaxFiles) throw new InvalidDataException(L.T("слишком много файлов"));
                var target = SafePath(string.IsNullOrEmpty(entry.Key) ? Path.GetFileNameWithoutExtension(Source) : entry.Key);
                if (target != null) visit(entry, target, open);
            }
            void All(IReader reader) { while (reader.MoveToNextEntry()) Each(reader.Entry, reader.OpenEntryStream); }

            try
            {
                if (Media.Packed.Contains(Path.GetExtension(Source)))
                    using (var reader = ReaderFactory.OpenReader(Source, options)) All(reader);
                else
                    using (var archive = ArchiveFactory.OpenArchive(Source, options))
                    {
                        // Solid archives can only be read front to back.
                        if (archive.IsSolid || archive.Type == ArchiveType.SevenZip)
                            using (var reader = archive.ExtractAllEntries()) All(reader);
                        else foreach (var entry in archive.Entries) Each(entry, entry.OpenEntryStream);
                    }
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception e)
            {
                var locked = e is PasswordNeeded || e.GetType().Name.Contains("Crypto");
                throw new Exception(locked ? L.T("Архив под паролем, такие не открываю") : L.T("Не получилось прочитать архив: {0}", e.Message), e);
            }
        }

        /// <summary>Entry names are untrusted: no "..", no absolute paths, nothing outside of our folder.</summary>
        string SafePath(string key)
        {
            var bad = Path.GetInvalidFileNameChars();
            var parts = key.Split('/', '\\')
                .Select(p => new string(p.Select(c => bad.Contains(c) ? '_' : c).ToArray()).TrimEnd('.', ' '))
                .Where(p => p != "").ToArray();
            if (parts.Length == 0) return null;
            var full = Path.GetFullPath(Path.Combine(Root, Path.Combine(parts)));
            return full.StartsWith(Root + "\\", StringComparison.OrdinalIgnoreCase) ? full : null;
        }

        /// <summary>The Zone.Identifier stream: Windows warns before running what came from the internet.</summary>
        static class Zone
        {
            [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
            static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sec, uint mode, uint flags, IntPtr template);

            static FileStream Open(string path, bool write)
            {
                var h = CreateFile(path + ":Zone.Identifier", write ? 0x40000000u : 0x80000000u, 1, IntPtr.Zero, write ? 2u : 3u, 0, IntPtr.Zero);
                return h.IsInvalid ? null : new FileStream(h, write ? FileAccess.Write : FileAccess.Read);
            }
            public static byte[] Read(string path)
            {
                using (var s = Open(path, false))
                {
                    if (s == null) return null;
                    var ms = new MemoryStream();
                    s.CopyTo(ms);
                    return ms.ToArray();
                }
            }
            public static void Write(string path, byte[] data)
            {
                using (var s = Open(path, true)) s?.Write(data, 0, data.Length);
            }
        }
    }
}
