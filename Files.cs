using System.Net;
using System.Collections.Concurrent;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace Moa;

record Entry(string Name, string Path, bool Folder, long Size, DateTimeOffset At, int Items = 0);
record Version(string Id, long Size, DateTimeOffset At);
record Trashed(string Id, string Path, string By, DateTimeOffset At, bool Folder, long Size);

/// <summary>함께 쓰는 폴더. 같은 이름으로 올리면 앞의 것을 이전 버전으로 남기고, 지우면 휴지통에 30일 둠.</summary>
sealed class Files : IDisposable
{
    const int KeepVersions = 10;
    static readonly TimeSpan KeepTrash = TimeSpan.FromDays(30);
    public static readonly EnumerationOptions Deep = new()
    {
        RecurseSubdirectories = true, IgnoreInaccessible = true, AttributesToSkip = FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint,
    };
    /// <summary>숨은 것까지 모두. 링크는 따라가면 바깥 것을 건드리게 되므로 뺌.</summary>
    static readonly EnumerationOptions Whole = new() { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint };
    static readonly HashSet<string> PictureTypes = new([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic"], StringComparer.OrdinalIgnoreCase);

    readonly string root, versions, uploads, trash;
    readonly Lock gate = new();
    FileSystemWatcher? watcher;
    readonly Timer settle, look;

    public Files(string folder, string data, Action changed)
    {
        root = Path.TrimEndingDirectorySeparator(folder);
        versions = Path.Combine(data, "versions");
        // 이 둘은 함께 쓰는 폴더와 같은 디스크에 있어야 옮기기가 이름 바꾸기 한 번으로 끝남
        uploads = Path.Combine(root, ".moa-uploads");
        trash = Path.Combine(root, ".moa-trash");
        foreach (var path in new[] { root, versions, uploads }) Directory.CreateDirectory(path);
        foreach (var left in Directory.EnumerateFiles(uploads)) // 올리다 끊긴 조각
        {
            Disk.Unlock(left);
            try { File.Delete(left); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"치우지 못한 조각: {e.Message}"); } // 조각 하나 때문에 켜지지 않으면 안 됨
        }

        settle = new Timer(_ => changed());
        Watch();
        // 외장 디스크를 뽑거나 폴더를 옮기면 지켜보던 것이 끊기고, 돌아와도 저절로 이어지지 않음.
        var gone = false;
        look = new Timer(_ =>
        {
            try
            {
                if (!Directory.Exists(root)) gone = true;
                else if (gone)
                {
                    Watch();
                    gone = false;
                    settle.Change(300, Timeout.Infinite);
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or ObjectDisposedException) { } // 그사이 또 없어졌으면 다음에
            try { look!.Change(2000, Timeout.Infinite); } catch (ObjectDisposedException) { }
        });
        look.Change(2000, Timeout.Infinite);
    }

    void Watch()
    {
        var one = new FileSystemWatcher(root) { IncludeSubdirectories = true };
        void Later(object? s, FileSystemEventArgs e)
        {
            if (e.Name?.StartsWith(".moa-uploads", StringComparison.Ordinal) != true) settle.Change(300, Timeout.Infinite);
        }
        one.Created += Later;
        one.Changed += Later;
        one.Deleted += Later;
        one.Renamed += Later;
        try { one.EnableRaisingEvents = true; }
        catch { one.Dispose(); throw; }
        watcher?.Dispose();
        watcher = one;
    }

    public void Dispose()
    {
        look.Dispose();
        watcher?.Dispose();
        settle.Dispose();
    }

    // ── 경로 ──

    /// <summary>폴더 밖으로 나가는 경로, 숨은 파일, 링크는 모두 거절함.</summary>
    string Resolve(string? path)
    {
        var full = root;
        foreach (var part in (path ?? "").Normalize().Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (part.StartsWith('.') || part.Contains('\\') || part.Any(char.IsControl) || part.Length > 240)
                throw new Refused("쓸 수 없는 이름입니다.");
            full = Path.Combine(full, part);
            if (new FileInfo(full).LinkTarget is not null) throw Refused.Missing("없는 파일입니다.");
        }
        return full;
    }

    string Relative(string full) => Path.GetRelativePath(root, full).Normalize();

    public string Existing(string? path)
    {
        var full = Resolve(path);
        return File.Exists(full) ? full : throw Refused.Missing("없는 파일입니다.");
    }

    /// <summary>파일이든 폴더든 있는 것. 맨 위 폴더 자체는 안 됨.</summary>
    public string Any(string? path)
    {
        var full = Resolve(path);
        return full != root && Path.Exists(full) ? full : throw Refused.Missing("없는 파일입니다.");
    }

    static string Free(string target)
    {
        var (folder, stem, extension) = Directory.Exists(target)
            ? (Path.GetDirectoryName(target)!, Path.GetFileName(target), "")
            : (Path.GetDirectoryName(target)!, Path.GetFileNameWithoutExtension(target), Path.GetExtension(target));
        for (var i = 2; Path.Exists(target); i++) target = Path.Combine(folder, $"{stem} ({i}){extension}");
        return target;
    }

    // ── 보기 ──

    static bool Shown(FileSystemInfo f) => !f.Name.StartsWith('.') && f.LinkTarget is null;

    Entry See(FileSystemInfo f)
    {
        var items = 0;
        if (f is DirectoryInfo folder)
            try { items = folder.EnumerateFileSystemInfos().Count(Shown); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return new(f.Name.Normalize(), Relative(f.FullName), f is DirectoryInfo, (f as FileInfo)?.Length ?? 0, f.LastWriteTimeUtc, items);
    }

    public List<Entry> List(string? path)
    {
        var folder = new DirectoryInfo(Resolve(path));
        if (!folder.Exists) throw Refused.Missing("없는 폴더입니다.");
        return [.. folder.EnumerateFileSystemInfos().Where(Shown).Select(See)
            .OrderBy(e => !e.Folder).ThenBy(e => e.Name, StringComparer.CurrentCultureIgnoreCase)];
    }

    IEnumerable<FileInfo> Walk() => new DirectoryInfo(root).EnumerateFiles("*", Deep);

    public List<Entry> Recent(bool pictures) =>
        [.. Walk().Where(f => !pictures || PictureTypes.Contains(f.Extension)).OrderByDescending(f => f.LastWriteTimeUtc).Take(pictures ? 300 : 60).Select(See)];

    public List<Entry> Search(string? words)
    {
        var find = (words ?? "").Normalize().Trim();
        return find.Length == 0 ? [] : [.. new DirectoryInfo(root).EnumerateFileSystemInfos("*", Deep)
            .Where(f => f.Name.Normalize().Contains(find, StringComparison.CurrentCultureIgnoreCase))
            .Take(200).Select(See).OrderBy(e => !e.Folder).ThenBy(e => e.Name, StringComparer.CurrentCultureIgnoreCase)];
    }

    /// <summary>밖에서 찾아 온 자리들 가운데 보여도 되는 것만. 폴더 밖, 숨은 것(휴지통), 링크는 뺌.</summary>
    public List<Entry> See(IEnumerable<string> fulls)
    {
        var all = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
        foreach (var path in fulls.Select(Relative).Where(p => !p.StartsWith("..", StringComparison.Ordinal) && !Path.IsPathRooted(p)))
            try { if (all.Count < 200) all.TryAdd(path, See(new FileInfo(Existing(path)))); }
            catch (Refused) { }
        return [.. all.Values.OrderBy(e => e.Name, StringComparer.CurrentCultureIgnoreCase)];
    }

    public (long Used, long Free) Space() => (Walk().Sum(f => f.Length), new DriveInfo(root).AvailableFreeSpace);

    // ── 올리기와 이전 버전 ──

    public string NewFolder(string? path)
    {
        var full = Resolve(path);
        if (Path.Exists(full)) throw Refused.Clash("같은 이름이 이미 있습니다.");
        Directory.CreateDirectory(full);
        return Relative(full);
    }

    /// <summary>받는 동안은 임시 자리에 두고, 다 받으면 제자리로. 도중에 끊기면 아무 일도 없던 것이 됨.</summary>
    public async Task<T> Receive<T>(Stream body, Func<string, T> keep, CancellationToken stop)
    {
        var temp = Path.Combine(uploads, Guid.NewGuid().ToString("N"));
        try
        {
            await using (var file = File.Create(temp)) await body.CopyToAsync(file, stop);
            Quarantine(temp);
            return keep(temp);
        }
        finally
        {
            File.Delete(temp);
        }
    }

    // ── 큰 파일을 나눠서 받기 ──

    sealed class Part(string by, long size)
    {
        public string By => by;
        public long Size => size;
        public SemaphoreSlim One { get; } = new(1);
        public DateTime Used { get; set; } = DateTime.UtcNow;
    }
    readonly ConcurrentDictionary<string, Part> parts = [];

    public string Begin(string by, long size)
    {
        foreach (var (old, part) in parts)
            if (part.Used < DateTime.UtcNow.AddDays(-1) && parts.TryRemove(old, out _)) File.Delete(Path.Combine(uploads, old));
        if (size < 0) throw new Refused("잘못된 크기입니다.");
        if (new DriveInfo(root).AvailableFreeSpace - size < 1L << 30) throw new Refused(HttpStatusCode.InsufficientStorage, "모아가 있는 맥에 남은 공간이 모자랍니다.");
        var id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        File.Create(Path.Combine(uploads, id)).Dispose();
        parts[id] = new(by, size);
        return id;
    }

    Part Mine(string id, string by) => parts.TryGetValue(id, out var part) && part.By == by ? part : throw Refused.Missing("올리던 것이 없어졌습니다. 다시 올려 주세요.");

    public long Reached(string id, string by)
    {
        Mine(id, by);
        return new FileInfo(Path.Combine(uploads, id)).Length;
    }

    /// <summary>받은 데까지의 길이를 돌려줌. 도중에 끊긴 조각은 받은 만큼 살려 둠.</summary>
    public async Task<long> Continue(string id, string by, long at, Stream body, CancellationToken stop)
    {
        var part = Mine(id, by);
        await part.One.WaitAsync(stop);
        try
        {
            await using var file = new FileStream(Path.Combine(uploads, id), FileMode.Open, FileAccess.Write, FileShare.Read);
            if (at != file.Length) return file.Length; // 끊긴 사이에 어긋났으면 맞는 자리를 알려 줌
            file.Position = at;
            var buffer = new byte[1 << 16];
            for (int got; (got = await body.ReadAsync(buffer, stop)) > 0;)
            {
                if (file.Length + got > part.Size) throw new Refused("말한 것보다 큰 파일입니다.");
                await file.WriteAsync(buffer.AsMemory(0, got), CancellationToken.None);
            }
            return file.Length;
        }
        finally
        {
            part.Used = DateTime.UtcNow;
            part.One.Release();
        }
    }

    public async Task<T> Finish<T>(string id, string by, Func<string, T> keep)
    {
        var part = Mine(id, by);
        await part.One.WaitAsync();
        try
        {
            var temp = Path.Combine(uploads, id);
            if (new FileInfo(temp).Length != part.Size) throw Refused.Clash("아직 다 올라오지 않았습니다.");
            Quarantine(temp);
            var kept = keep(temp);
            parts.TryRemove(id, out _);
            return kept;
        }
        finally
        {
            part.One.Release();
        }
    }

    public void GiveUp(string id, string by)
    {
        Mine(id, by);
        if (parts.TryRemove(id, out _)) File.Delete(Path.Combine(uploads, id));
    }

    public string Put(string temp, string? path, bool unique = false)
    {
        var target = Resolve(path);
        if (target == root) throw new Refused("파일 이름이 없습니다.");
        lock (gate)
        {
            if (unique) target = Free(target);
            if (Directory.Exists(target)) throw Refused.Clash("같은 이름의 폴더가 있습니다.");
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            var kept = VersionFolder(target);
            if (File.Exists(target))
            {
                // 옮기지 않고 베껴 두므로, 도중에 꺼져도 제자리의 파일은 늘 온전함. APFS에서는 베끼는 것도 바로 끝남.
                Directory.CreateDirectory(kept);
                var copy = Path.Combine(kept, DateTime.UtcNow.Ticks.ToString("D19"));
                File.Copy(target, copy);
                Disk.Unlock(copy); // 잠긴 파일을 베낀 것은 함께 잠겨, 나중에 되돌리거나 치울 수 없음
            }
            File.Move(temp, target, overwrite: true);
            if (Directory.Exists(kept))
                foreach (var old in Directory.GetFiles(kept).OrderDescending(StringComparer.Ordinal).Skip(KeepVersions))
                {
                    Disk.Unlock(old);
                    File.Delete(old);
                }
        }
        return Relative(target);
    }

    string VersionFolder(string full) =>
        Path.Combine(versions, Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Relative(full).ToLowerInvariant()))));

    /// <summary>휴지통에 있는 것의 이전 버전을 두는 곳. 지운 자리에 다른 파일이 와도 섞이거나 없어지지 않게 따로 둠.</summary>
    string Shelf(string id) => Path.Combine(versions, $"trash-{id}");

    static List<string> Inside(string full) => Directory.Exists(full) ? [.. new DirectoryInfo(full).EnumerateFiles("*", Deep).Select(f => f.FullName)] : [full];

    public List<Version> Versions(string? path)
    {
        var kept = new DirectoryInfo(VersionFolder(Existing(path)));
        return !kept.Exists ? [] : [.. kept.EnumerateFiles().OrderByDescending(f => f.Name, StringComparer.Ordinal)
            .Select(f => new Version(f.Name, f.Length, f.LastWriteTimeUtc))];
    }

    public string OldFile(string? path, string id)
    {
        var full = Path.Combine(VersionFolder(Existing(path)), id);
        return id.Length == 19 && id.All(char.IsAsciiDigit) && File.Exists(full) ? full : throw Refused.Missing("없는 버전입니다.");
    }

    /// <summary>이전 버전으로 되돌림. 지금 것도 이전 버전으로 남으므로 다시 되돌릴 수 있음.</summary>
    public string Restore(string? path, string id)
    {
        var temp = Path.Combine(uploads, Guid.NewGuid().ToString("N"));
        try
        {
            File.Copy(OldFile(path, id), temp);
            Disk.Unlock(temp);
            return Put(temp, path);
        }
        finally
        {
            Disk.Unlock(temp);
            File.Delete(temp);
        }
    }

    // ── 옮기기, 베끼기, 지우기 ──

    public string Move(string? from, string? to)
    {
        lock (gate)
        {
            var (source, target) = (Any(from), Resolve(to));
            if (source == target) return Relative(target);
            var recase = source.Normalize().Equals(target.Normalize(), StringComparison.OrdinalIgnoreCase); // 대소문자만 바꿈
            if (target == root || !recase && Path.Exists(target)) throw Refused.Clash("같은 이름이 이미 있습니다.");
            if (target.StartsWith(source + "/", StringComparison.OrdinalIgnoreCase)) throw new Refused("폴더를 그 안으로 옮길 수는 없습니다.");
            if (!Directory.Exists(Path.GetDirectoryName(target))) throw Refused.Missing("옮길 폴더가 없습니다.");
            var folder = Directory.Exists(source);
            // 이전 버전은 경로로 찾으므로 함께 옮김.
            var pairs = Inside(source).Select(f => (Old: VersionFolder(f), New: VersionFolder(target + f[source.Length..]))).Where(p => Directory.Exists(p.Old) && p.Old != p.New).ToList();
            if (folder) Directory.Move(source, target);
            else File.Move(source, target);
            foreach (var (old, now) in pairs)
            {
                if (Directory.Exists(now)) Erase(now); // 그 자리에 전에 있던 다른 파일의 것
                Directory.Move(old, now);
            }
            return Relative(target);
        }
    }

    public string Copy(string? path)
    {
        lock (gate)
        {
            var source = Existing(path);
            var target = Free(source);
            File.Copy(source, target);
            return Relative(target);
        }
    }

    public string Delete(string? path, string by)
    {
        lock (gate)
        {
            var source = Any(path);
            var folder = Directory.Exists(source);
            var id = $"{DateTime.UtcNow.Ticks:D19}";
            var size = folder ? new DirectoryInfo(source).EnumerateFiles("*", Deep).Sum(f => f.Length) : new FileInfo(source).Length;
            Directory.CreateDirectory(Path.Combine(trash, id));
            Disk.Replace(Path.Combine(trash, id + ".json"), new Trashed(id, Relative(source), by, DateTimeOffset.UtcNow, folder, size));
            var old = Inside(source).Select(VersionFolder).Where(Directory.Exists).ToList();
            var kept = Path.Combine(trash, id, Path.GetFileName(source));
            if (folder) Directory.Move(source, kept);
            else File.Move(source, kept);
            if (old.Count > 0) Directory.CreateDirectory(Shelf(id));
            foreach (var one in old) Directory.Move(one, Path.Combine(Shelf(id), Path.GetFileName(one)));
            return Relative(source);
        }
    }

    public List<Trashed> Trash()
    {
        if (!Directory.Exists(trash)) return [];
        var all = Directory.GetFiles(trash, "*.json").SelectMany(Disk.Lines<Trashed>)
            .Where(t => Directory.Exists(Path.Combine(trash, t.Id)) && Directory.EnumerateFileSystemEntries(Path.Combine(trash, t.Id)).Any()).ToList();
        foreach (var old in all.Where(t => t.At + KeepTrash < DateTimeOffset.UtcNow))
        {
            try { Purge(old.Id); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"비우지 못한 휴지통: {e.Message}"); } // 하나를 못 비워도 나머지는 보이고 되돌릴 수 있어야 함
        }
        return [.. all.Where(t => t.At + KeepTrash >= DateTimeOffset.UtcNow).OrderByDescending(t => t.At)];
    }

    Trashed InTrash(string id) => Trash().Find(t => t.Id == id) ?? throw Refused.Missing("휴지통에 없습니다.");

    public string PutBack(string id)
    {
        lock (gate)
        {
            var item = InTrash(id);
            var kept = Directory.EnumerateFileSystemEntries(Path.Combine(trash, id)).First();
            var target = Free(Resolve(item.Path));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            if (item.Folder) Directory.Move(kept, target);
            else File.Move(kept, target);
            if (Directory.Exists(Shelf(id)))
                foreach (var file in Inside(target))
                {
                    var old = Path.Combine(Shelf(id), Path.GetFileName(VersionFolder(Path.Combine(root, item.Path) + file[target.Length..])));
                    if (!Directory.Exists(old)) continue;
                    var now = VersionFolder(file);
                    if (!Directory.Exists(now)) { Directory.Move(old, now); continue; }
                    foreach (var one in Directory.GetFiles(old))
                    {
                        Disk.Unlock(one); // 잠긴 파일의 예전 버전은 함께 잠겨 있음
                        File.Move(one, Path.Combine(now, Path.GetFileName(one)), overwrite: true);
                    }
                }
            Purge(id);
            return Relative(target);
        }
    }

    public Trashed Forget(string id)
    {
        lock (gate)
        {
            var item = InTrash(id);
            Purge(id);
            return item;
        }
    }

    void Purge(string id)
    {
        foreach (var full in new[] { Path.Combine(trash, id), Shelf(id) }.Where(Directory.Exists)) Erase(full);
        File.Delete(Path.Combine(trash, id + ".json"));
    }

    /// <summary>잠긴 것이 들어 있어도 폴더째 지움.</summary>
    static void Erase(string full)
    {
        foreach (var one in Directory.EnumerateFileSystemEntries(full, "*", Whole)) Disk.Unlock(one);
        Directory.Delete(full, recursive: true);
    }

    // ── 여러 개를 한꺼번에 받기 ──

    public async Task Zip(IEnumerable<string> paths, Stream output, CancellationToken stop)
    {
        await using var zip = await ZipArchive.CreateAsync(output, ZipArchiveMode.Create, leaveOpen: true, Encoding.UTF8, stop);
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var source in paths.Select(Any))
        {
            // 다른 폴더에서 고른 같은 이름이 서로 덮지 않게 번호를 붙임.
            var folder = Directory.Exists(source);
            var name = Path.GetFileName(source).Normalize();
            var (stem, extension) = folder ? (name, "") : (Path.GetFileNameWithoutExtension(name), Path.GetExtension(name));
            for (var i = 2; !used.Add(name); i++) name = $"{stem} ({i}){extension}";
            var all = folder ? new DirectoryInfo(source).EnumerateFiles("*", Deep).Select(f => (f.FullName, Path.Combine(name, Path.GetRelativePath(source, f.FullName)))) : [(source, name)];
            foreach (var (file, inside) in all)
            {
                var entry = zip.CreateEntry(inside.Normalize(), CompressionLevel.Fastest);
                if (File.GetLastWriteTime(file) is { Year: >= 1980 and <= 2107 } at) entry.LastWriteTime = at; // 묶음에 적을 수 있는 해
                await using var from = File.OpenRead(file);
                await using var into = await entry.OpenAsync(stop);
                await from.CopyToAsync(into, stop);
            }
        }
    }

    // ── 밖에서 온 파일 표시. 브라우저로 받은 파일처럼 Mac이 열기 전에 검사하게 함. ──

    [DllImport("libSystem.dylib", CharSet = CharSet.Ansi, BestFitMapping = false, ThrowOnUnmappableChar = true)]
    static extern int setxattr([MarshalAs(UnmanagedType.LPUTF8Str)] string path, string name, byte[] value, nint size, uint position, int options);

    static void Quarantine(string file)
    {
        if (!OperatingSystem.IsMacOS()) return;
        var mark = Encoding.ASCII.GetBytes($"0081;{DateTimeOffset.UtcNow.ToUnixTimeSeconds():x};Moa;");
        _ = setxattr(file, "com.apple.quarantine", mark, mark.Length, 0, 0);
    }
}
