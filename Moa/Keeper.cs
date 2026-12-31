using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Text.Json;

namespace Moa;

/// <summary>
/// 주인의 이메일 계정에 딸린 클라우드(아이클라우드, 원드라이브 따위)에 파일과 주인의 대화를 한 벌 더 둠.
/// 맥에 이어진 그 클라우드의 폴더에 베껴 넣기만 하고, 올리는 것은 그 클라우드가 함. 보관한 것을 다시 읽어 오지는 않음.
/// </summary>
sealed partial class Keeper : IDisposable
{
    const string Name = "모아 보관", MarkName = ".moa-keep";
    static readonly EnumerationOptions Hidden = new() { RecurseSubdirectories = true, IgnoreInaccessible = true, AttributesToSkip = FileAttributes.ReparsePoint };
    /// <summary>Put이 쓰는 동안의 이름</summary>
    [GeneratedRegex(@"^\.[0-9a-f]{32}$")]
    private static partial Regex Piece();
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
    bool stirred; // 보관하는 동안 또 바뀜
    string? swept; // 쓰다 만 조각을 치운 자리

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
        lock (timer)
        {
            stirred = true; // 말이 잇달아 오가는 동안은 미루고, 4초 조용해지면 한꺼번에 베낌
            try { timer.Change(TimeSpan.FromSeconds(4), Timeout.InfiniteTimeSpan); }
            catch (ObjectDisposedException) { }
        }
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
        if (place is not null && !Places().Exists(p => p.Id == place)) throw Refused.Missing("이 맥에 이어져 있지 않은 클라우드입니다.");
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
        lock (timer) stirred = false;
        // 이름은 늘 모아쓴 꼴로 적음. 두 꼴로 적히면 같은 파일을 두 번 셈.
        var done = new Dictionary<string, string>();
        foreach (var (path, mark) in kept.Files ?? []) done[path.Normalize()] = mark;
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
            const string Away = "함께 쓰는 폴더가 보이지 않아 보관을 멈췄습니다. 외장 디스크를 뽑았거나 폴더를 옮겼는지 확인해 주세요. 보관한 것은 그대로 있습니다.";
            if (!Directory.Exists(root))
            {
                Later(Away); // 무엇을 보관했는지는 잊지 않고 돌아오기를 기다림
                return;
            }
            // 함께 쓰는 폴더가 통째로 옮겨졌거나 새로 만들어졌으면 빈 것처럼 보임. 그때는 앞서 보관한 것을 건드리지 않고 처음부터 다시 셈.
            if (kept.Mark is null || Marked() != kept.Mark)
            {
                var fresh = Guid.NewGuid().ToString("N");
                File.WriteAllText(Path.Combine(root, MarkName), fresh); // 적지 못하면 앞의 목록을 그대로 둠
                done.Clear();
                kept = kept with { Mark = fresh, Files = null };
                Disk.Replace(file, kept);
            }
            var now = new HashSet<string>(StringComparer.OrdinalIgnoreCase); // 맥의 디스크는 크고 작은 글자를 같은 이름으로 봄
            var unread = new List<string>();
            var stuck = 0; // 클라우드 쪽에 넣거나 치우지 못한 것
            // 이번에 넣지 못한 것의 표시와, 그 가운데 보관본이 하나도 없는 것의 이름. 옮기거나 이름을 바꾼 것이면 앞의 자리에 있는 것이 하나뿐인 보관본임.
            var missed = new HashSet<string>();
            var bare = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Directory.CreateDirectory(spot);

            // 파일 하나가 안 된다고 나머지까지 멈추지 않음. 클라우드에 자리가 없거나 폴더 자체에 쓸 수 없을 때만 모두 멈춤.
            void Try(Action work)
            {
                try { work(); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException && !Full(e) && Writable(spot))
                {
                    Console.Error.WriteLine($"보관하지 못한 파일: {e.Message}");
                    stuck++;
                }
            }

            // 끄느라 쓰다 만 조각. 켠 뒤 한 번만 봄.
            if (swept != spot)
            {
                foreach (var piece in Directory.EnumerateFiles(spot, ".*", Hidden).Where(p => Piece().IsMatch(Path.GetFileName(p))).ToList())
                    Try(() =>
                    {
                        Disk.Unlock(piece);
                        File.Delete(piece);
                    });
                swept = spot;
            }

            void Miss(string path, string mark)
            {
                missed.Add(mark);
                if (!done.ContainsKey(path)) bare.Add(Path.GetFileName(path)); // 옮긴 뒤에 고쳤으면 표시가 달라지므로 이름으로도 봄
            }

            // 같은 이름의 파일과 폴더가 서로 바뀌면 앞서 보관한 것이 새것의 자리를 막음. 지우지 않고 옆으로 비켜 두면, 새것을 넣은 다음 아래에서 치워짐.
            void Clear(string path)
            {
                for (var at = path; at.Contains('/'); at = Path.GetDirectoryName(at)!)
                {
                    var full = Path.Combine(spot, at);
                    if (at == path ? !Directory.Exists(full) : !File.Exists(full)) continue;
                    var mine = done.Keys.Where(k => at == path ? k.StartsWith(at + "/", StringComparison.OrdinalIgnoreCase) : k.Equals(at, StringComparison.OrdinalIgnoreCase)).ToList();
                    if (mine.Count == 0) continue; // 내가 넣은 것이 아님
                    var aside = $"{at} {Guid.NewGuid().ToString("N")[..8]}";
                    Directory.Move(full, Path.Combine(spot, aside)); // 파일도 옮겨짐
                    foreach (var one in mine)
                    {
                        done[aside + one[at.Length..]] = done[one];
                        done.Remove(one);
                    }
                }
            }

            void Copy(string path, string mark, Action<string> write)
            {
                try
                {
                    if (done.GetValueOrDefault(path) != mark || !File.Exists(Path.Combine(spot, path)))
                    {
                        Clear(path);
                        Put(Path.Combine(spot, path), write);
                    }
                }
                catch { Miss(path, mark); throw; }
                done[path] = mark;
            }

            foreach (var from in All(new DirectoryInfo(root), unread))
            {
                quit.Token.ThrowIfCancellationRequested();
                var path = Path.Combine("파일", Path.GetRelativePath(root, from.FullName)).Normalize();
                Try(() =>
                {
                    string? mark = null;
                    try
                    {
                        mark = $"{from.Length}:{from.LastWriteTimeUtc.Ticks}";
                        using (from.OpenRead()) { } // 읽지 못하는 것과 클라우드에 쓰지 못하는 것을 가려냄
                        now.Add(path);
                        Copy(path, mark, into => File.Copy(from.FullName, into, overwrite: true));
                    }
                    catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException && !File.Exists(from.FullName)) { } // 그사이 지워짐
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException && !Readable(from))
                    {
                        unread.Add(path);
                        if (mark is not null) Miss(path, mark);
                    }
                });
            }
            foreach (var (name, text, attached) in store.Written())
            {
                quit.Token.ThrowIfCancellationRequested();
                var path = Path.Combine("대화", name + ".txt").Normalize();
                now.Add(path);
                Try(() => Copy(path, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))), into => { using var writer = new StreamWriter(into); writer.Write(text); })); // 클라우드 것을 다시 읽으면 내려받게 될 수 있어 읽지 않음
                foreach (var one in attached)
                {
                    quit.Token.ThrowIfCancellationRequested();
                    var from = store.PathOf(one);
                    var to = Path.Combine("대화", $"{name} 첨부", one.Name).Normalize();
                    now.Add(to); // 원본이 안 보여도 글이 남아 있으면 보관한 것을 치우지 않음. 그사이 지운 글이면 다음번에 치움
                    if (!Readable(new FileInfo(from)))
                    {
                        unread.Add(to);
                        Miss(to, one.Id);
                    }
                    else Try(() => Copy(to, one.Id, into => File.Copy(from, into, overwrite: true)));
                }
            }
            // 하는 사이에 디스크가 뽑히거나 폴더가 옮겨졌으면 뒤의 파일이 모두 없어진 것처럼 보이므로 아무것도 치우지 않음.
            if (Marked() != kept.Mark)
            {
                Later(Away);
                return;
            }
            // 처음 보는 폴더가 안 열리면, 이름을 바꾼 것인지 알 수 없음.
            var shut = unread.Exists(u => Directory.Exists(Path.Combine(root, Path.GetRelativePath("파일", u))) && !done.Keys.Any(k => k.StartsWith(u + "/", StringComparison.OrdinalIgnoreCase)));
            // 모아에서 없어진 것은 여기서도 치움. 내가 넣은 것만 건드리고, 읽지 못한 것은 없어진 것으로 치지 않음. 모아 휴지통에는 30일 남아 있음.
            foreach (var gone in done.Keys.Where(path => !unread.Exists(u => path.Equals(u, StringComparison.OrdinalIgnoreCase) || path.StartsWith(u + "/", StringComparison.OrdinalIgnoreCase))).ToList())
            {
                var old = Path.Combine(spot, gone);
                if (now.TryGetValue(gone, out var same))
                {
                    if (same == gone) continue;
                    Try(() =>
                    {
                        if (File.Exists(old)) File.Move(old, Path.Combine(spot, same)); // 크고 작은 글자만 바뀜. 디스크에서는 같은 파일이라 지우지 않고 이름만 고침
                        done.Remove(gone);
                    });
                    continue;
                }
                // 옮긴 것이면 새 자리에 넣은 다음에 치움
                if (missed.Contains(done[gone]) || bare.Contains(Path.GetFileName(gone))) continue;
                if (shut && gone.StartsWith("파일/", StringComparison.Ordinal) && !Directory.Exists(Path.GetDirectoryName(Path.Combine(root, gone["파일/".Length..])))) continue;
                Try(() =>
                {
                    if (File.Exists(old)) File.Delete(old); // 클라우드에서 먼저 지웠으면 폴더까지 없을 수 있음
                    done.Remove(gone);
                    for (var folder = Path.GetDirectoryName(old)!; folder.Length > spot.Length + 1; folder = Path.GetDirectoryName(folder)!)
                        if (!Directory.Exists(folder)) continue;
                        else if (Directory.EnumerateFileSystemEntries(folder).Any(e => Path.GetFileName(e) != ".DS_Store")) break;
                        else Directory.Delete(folder, recursive: true); // 파인더가 남긴 것뿐임
                });
            }
            string?[] left = [unread.Count == 0 ? null : $"읽지 못한 파일이나 폴더가 {unread.Count}개 있어 그것만 빼고 보관했습니다.",
                stuck == 0 ? null : $"클라우드 폴더에 넣거나 치우지 못한 파일이 {stuck}개 있습니다. 이름이나 폴더 경로가 너무 길면 줄여 주세요. 나머지는 보관했습니다."];
            Problem = left.Any(l => l is not null) ? string.Join(" ", left.OfType<string>()) : null;
            if (stuck == 0) fails = 0; else Again();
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
        Again();
    }

    void Again()
    {
        lock (timer)
        {
            if (stirred) return; // 그사이 바뀐 것이 있어 곧 다시 하기로 되어 있음
            // 클라우드가 잠깐 안 되면 5분 뒤, 계속 안 되면 두 배씩 늘려 두 시간까지
            try { timer.Change(TimeSpan.FromMinutes(Math.Min(5 << Math.Min(fails++, 5), 120)), Timeout.InfiniteTimeSpan); }
            catch (ObjectDisposedException) { }
        }
    }

    string? Marked()
    {
        try { return File.ReadAllText(Path.Combine(root, MarkName)).Trim(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    static bool Full(Exception e) => e.HResult is 28 or 69; // ENOSPC, EDQUOT

    /// <summary>보관하는 폴더에 새 파일을 만들 수 있는지.</summary>
    static bool Writable(string spot)
    {
        var trial = Path.Combine(spot, $".{Guid.NewGuid():N}");
        try { File.WriteAllText(trial, "모아"); File.Delete(trial); return true; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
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
            unread.Add(at.FullName == root ? "파일" : Path.Combine("파일", Path.GetRelativePath(root, at.FullName)).Normalize());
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
            Disk.Unlock(temp);
            File.Move(temp, to, overwrite: true);
        }
        finally
        {
            Disk.Unlock(temp);
            File.Delete(temp);
        }
    }
}
