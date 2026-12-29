using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Moa;

/// <summary>
/// 주인의 이메일 계정에 딸린 클라우드(아이클라우드, 원드라이브 따위)에 파일과 주인의 대화를 한 벌 더 둠.
/// 맥에 이어진 그 클라우드의 폴더에 베껴 넣기만 하고, 올리는 것은 그 클라우드가 함. 보관한 것을 다시 읽어 오지는 않음.
/// </summary>
sealed class Keeper : IDisposable
{
    const string Name = "모아 보관", MarkName = ".moa-keep";
    static readonly EnumerationOptions Each = new() { IgnoreInaccessible = false, AttributesToSkip = Files.Deep.AttributesToSkip };

    record Kept(string? Place = null, DateTimeOffset? Last = null, Dictionary<string, string>? Files = null, string? Mark = null);
    public record Place(string Id, string Service, string? Account);

    readonly string root, file, home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    readonly Store store;
    readonly Action changed;
    readonly Timer timer;
    readonly SemaphoreSlim one = new(1);
    readonly CancellationTokenSource quit = new();
    Kept kept;
    int fails;

    public string? Problem { get; private set; }
    public bool Working { get; private set; }
    public string? At => kept.Place;
    public DateTimeOffset? Last => kept.Last;
    public int Count => kept.Files?.Count ?? 0;

    public Keeper(string folder, string data, Store store, Action changed)
    {
        (root, file, this.store, this.changed) = (Path.TrimEndingDirectorySeparator(folder), Path.Combine(data, "keep.json"), store, changed);
        try { kept = File.Exists(file) ? JsonSerializer.Deserialize<Kept>(File.ReadAllText(file), Disk.Json) ?? new() : new(); }
        catch (Exception e) when (e is JsonException or IOException) { kept = new(); }
        timer = new Timer(_ => _ = Task.Run(Run));
        Soon();
    }

    public void Dispose()
    {
        quit.Cancel();
        timer.Dispose();
        one.Wait(TimeSpan.FromSeconds(5)); // 베끼던 파일 하나는 마저 끝냄
    }

    /// <summary>바뀐 것이 잠잠해지면 한 번에 보관함.</summary>
    public void Soon()
    {
        if (kept.Place is null || quit.IsCancellationRequested) return;
        try { timer.Change(TimeSpan.FromSeconds(4), Timeout.InfiniteTimeSpan); }
        catch (ObjectDisposedException) { }
    }

    // ── 이 맥에 이어진 클라우드 ──

    public List<Place> Places()
    {
        var all = new List<Place>();
        if (Directory.Exists(Path.Combine(home, "Library/Mobile Documents/com~apple~CloudDocs"))) all.Add(new("icloud", "아이클라우드", null));
        var others = new DirectoryInfo(Path.Combine(home, "Library/CloudStorage"));
        if (!others.Exists) return all;
        foreach (var one in others.EnumerateDirectories().Where(d => !d.Name.StartsWith('.')).OrderBy(d => d.Name, StringComparer.Ordinal))
        {
            var (kind, rest) = one.Name.Normalize().Split('-', 2) is [var a, var b] ? (a, b) : (one.Name.Normalize(), null);
            var service = kind switch { "OneDrive" => "원드라이브", "GoogleDrive" => "구글 드라이브", "Dropbox" => "드롭박스", "Box" => "박스", _ => kind };
            all.Add(new(one.Name, service, rest is "Personal" or "개인" ? null : rest));
        }
        return all;
    }

    /// <summary>그 클라우드에서 새 폴더를 만들 수 있는 자리.</summary>
    string Spot(string place)
    {
        if (place == "icloud") return Path.Combine(home, "Library/Mobile Documents/com~apple~CloudDocs", Name);
        var top = Path.Combine(home, "Library/CloudStorage", place);
        // 구글 드라이브는 맨 위에 "내 드라이브" 같은 폴더가 있고 그 안에만 쓸 수 있음.
        if (place.StartsWith("GoogleDrive", StringComparison.Ordinal))
            top = Directory.EnumerateDirectories(top).FirstOrDefault(d => Path.GetFileName(d).Normalize() is "내 드라이브" or "My Drive") ?? top;
        return Path.Combine(top, Name);
    }

    /// <summary>null이면 그만 보관함. 이미 보관한 것은 그대로 둠.</summary>
    public async Task Set(string? place)
    {
        if (place is not null && !Places().Exists(p => p.Id == place)) throw new Refused(404, "이 맥에 이어져 있지 않은 클라우드입니다.");
        await one.WaitAsync();
        try
        {
            kept = new(place);
            Problem = null;
            Disk.Replace(file, kept);
        }
        finally
        {
            one.Release();
        }
        changed();
        if (place is not null) _ = Task.Run(Run);
    }

    // ── 보관 ──

    async Task Run()
    {
        if (!await one.WaitAsync(0))
        {
            Soon(); // 하고 있는 것이 끝난 다음 다시
            return;
        }
        var done = new Dictionary<string, string>(kept.Files ?? []);
        try
        {
            if (kept.Place is null || quit.IsCancellationRequested) return;
            Working = true;
            changed();
            // 클라우드가 맥에서 떨어졌을 때 그 자리에 폴더를 새로 만들면, 올라가지도 않는데 보관한 것처럼 보임.
            if (!Places().Exists(p => p.Id == kept.Place))
            {
                Later("이 맥에서 그 클라우드가 끊겨 보관을 멈췄습니다. 다시 이으면 저절로 이어서 보관합니다.");
                return;
            }
            var spot = Spot(kept.Place);
            // 함께 쓰는 폴더가 통째로 옮겨졌거나 새로 만들어졌으면 빈 것처럼 보임. 그때는 앞서 보관한 것을 건드리지 않고 처음부터 다시 셈.
            if (kept.Mark is null || Marked() != kept.Mark)
            {
                done.Clear();
                kept = kept with { Mark = Guid.NewGuid().ToString("N"), Files = null };
                File.WriteAllText(Path.Combine(root, MarkName), kept.Mark);
                Disk.Replace(file, kept);
            }
            var now = new HashSet<string>(StringComparer.OrdinalIgnoreCase); // 맥의 디스크는 크고 작은 글자를 같은 이름으로 봄
            var unread = new List<string>();

            void Copy(string path, string mark, Action<string> write)
            {
                if (done.GetValueOrDefault(path) != mark || !File.Exists(Path.Combine(spot, path))) Put(Path.Combine(spot, path), write);
                done[path] = mark;
            }

            foreach (var from in All(new DirectoryInfo(root), unread))
            {
                quit.Token.ThrowIfCancellationRequested();
                var path = Path.Combine("파일", Path.GetRelativePath(root, from.FullName));
                try
                {
                    using (from.OpenRead()) { } // 읽지 못하는 것과 클라우드에 쓰지 못하는 것을 가려냄
                    var mark = $"{from.Length}:{from.LastWriteTimeUtc.Ticks}";
                    now.Add(path.Normalize());
                    Copy(path, mark, into => File.Copy(from.FullName, into, overwrite: true));
                }
                catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException && !File.Exists(from.FullName)) { } // 그사이 지워짐
                catch (Exception e) when (e is IOException or UnauthorizedAccessException && !Readable(from)) { unread.Add(path); }
            }
            foreach (var (name, text) in store.Written())
            {
                var path = Path.Combine("대화", name + ".txt");
                now.Add(path.Normalize());
                Copy(path, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))), into => File.WriteAllText(into, text)); // 클라우드 것을 다시 읽으면 내려받게 될 수 있어 읽지 않음
            }
            // 모아에서 없어진 것은 여기서도 치움. 내가 넣은 것만 건드리고, 읽지 못한 것은 없어진 것으로 치지 않음. 모아 휴지통에는 30일 남아 있음.
            foreach (var gone in done.Keys.Where(path => !unread.Exists(u => path == u || path.StartsWith(u + "/", StringComparison.Ordinal))).ToList())
            {
                if (now.TryGetValue(gone.Normalize(), out var same))
                {
                    if (same == gone.Normalize()) continue;
                    File.Move(Path.Combine(spot, gone), Path.Combine(spot, same)); // 크고 작은 글자만 바뀜. 디스크에서는 같은 파일이라 지우지 않고 이름만 고침
                    done.Remove(gone);
                    continue;
                }
                File.Delete(Path.Combine(spot, gone));
                done.Remove(gone);
                for (var folder = Path.GetDirectoryName(Path.Combine(spot, gone))!; folder.Length > spot.Length + 1 && Directory.Exists(folder) && !Directory.EnumerateFileSystemEntries(folder).Any(); folder = Path.GetDirectoryName(folder)!)
                    Directory.Delete(folder);
            }
            Problem = unread.Count == 0 ? null : $"읽지 못한 파일이나 폴더가 {unread.Count}개 있어 그것만 빼고 보관했습니다.";
            fails = 0;
            kept = kept with { Last = DateTimeOffset.UtcNow };
        }
        catch (OperationCanceledException) { }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Console.Error.WriteLine($"보관하지 못함: {e.Message}");
            Later("클라우드 폴더에 넣지 못했습니다. 그 클라우드에 남은 공간이 있는지, 맥이 물었을 때 허락했는지 확인해 주세요. 잠시 뒤 다시 해 봅니다.");
        }
        finally
        {
            if (Working) Save(done); // 하다 만 것도 적어 두어 다음에 처음부터 다시 베끼지 않음
            Working = false;
            one.Release();
            if (!quit.IsCancellationRequested) changed();
        }
    }

    void Save(Dictionary<string, string> done)
    {
        kept = kept with { Files = done };
        try { Disk.Replace(file, kept); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"보관한 목록을 적지 못함: {e.Message}"); }
    }

    /// <summary>안 되는 까닭을 보이고 나중에 다시 함. 거듭 안 되면 점점 뜸하게.</summary>
    void Later(string why)
    {
        Problem = why;
        try { timer.Change(TimeSpan.FromMinutes(Math.Min(5 << Math.Min(fails++, 5), 120)), Timeout.InfiniteTimeSpan); }
        catch (ObjectDisposedException) { }
    }

    string? Marked()
    {
        try { return File.ReadAllText(Path.Combine(root, MarkName)).Trim(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    static bool Readable(FileInfo file)
    {
        try { using var _ = file.OpenRead(); return true; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
    }

    /// <summary>함께 쓰는 파일 모두. 열리지 않는 폴더는 빈 것으로 넘기지 않고 따로 적음.</summary>
    IEnumerable<FileInfo> All(DirectoryInfo at, List<string> unread)
    {
        FileSystemInfo[] inside;
        try { inside = at.GetFileSystemInfos("*", Each); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            unread.Add(at.FullName == root ? "파일" : Path.Combine("파일", Path.GetRelativePath(root, at.FullName)));
            yield break;
        }
        foreach (var one in inside)
            if (one is FileInfo file) yield return file;
            else foreach (var deeper in All((DirectoryInfo)one, unread)) yield return deeper;
    }

    /// <summary>다른 이름으로 다 쓴 다음 바꿔 넣어, 쓰다 만 것이 올라가지 않게 함.</summary>
    static void Put(string to, Action<string> write)
    {
        var folder = Path.GetDirectoryName(to)!;
        Directory.CreateDirectory(folder);
        var temp = Path.Combine(folder, $".{Guid.NewGuid():N}");
        try
        {
            write(temp);
            File.Move(temp, to, overwrite: true);
        }
        finally
        {
            File.Delete(temp);
        }
    }
}
