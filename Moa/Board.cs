using System.Security.Cryptography;
using System.Text.Json;

namespace Moa;

record Comment(long N, string From, string Name, DateTimeOffset At, string Text, bool Edited = false);
/// <param name="Key">올리는 화면이 붙인 표. 대답이 끊겨 같은 글을 다시 올려도 하나만 남게 함.</param>
record News(long N, string From, string Name, DateTimeOffset At, string Title, string Text, Media[]? Files = null, Comment[]? Comments = null,
    bool Pinned = false, bool Edited = false, bool Deleted = false, string? Key = null, Poll? Poll = null, Meet? Meet = null, Dues? Dues = null);
/// <summary>글에 붙인 회비. 낸 것은 쓴 사람이나 주인이 적음(돈이 오가는 것은 모아 밖).</summary>
/// <param name="Paid">사람 번호 → 냈다고 적은 때.</param>
record Dues(long Amount, Dictionary<string, DateTimeOffset>? Paid = null);
/// <summary>글에 붙인 모임. 때와 곳은 쓴 사람이 고칠 수 있고, 고쳐도 대답은 남음.</summary>
/// <param name="Going">사람 번호 → 가면 true, 못 가면 false.</param>
record Meet(DateTimeOffset At, string? Place = null, Dictionary<string, bool>? Going = null);
/// <summary>글에 붙인 투표. 고를 것은 글을 올릴 때 정하고 그 뒤로 바꾸지 않음(이미 고른 사람의 표가 엉뚱한 것을 가리키지 않게).</summary>
/// <param name="Votes">사람 번호 → 고른 것의 자리.</param>
record Poll(string[] Options, bool Multi = false, bool Closed = false, Dictionary<string, int[]>? Votes = null);

/// <summary>한 사람이 어디까지 읽었나. Floor 이하는 모두 읽은 것으로 침(처음 본 때나 이 기능이 생기기 전의 글).</summary>
sealed class Reading
{
    public long Floor { get; init; }
    public HashSet<long> Read { get; init; } = [];
}

/// <summary>
/// 소식. 대화에 밀려나지 않는 글과 공지이고, 들어온 사람은 모두 봄.
/// 글마다 파일 하나(board/번호.json)에 적으므로, 하나가 깨져도 나머지는 남음. 붙인 파일은 board/files에 둠.
/// </summary>
sealed class Board
{
    const int Most = 10_000, MostFiles = 50, MostComments = 2000, Few = 30;

    readonly Lock gate = new();
    readonly string folder, files;
    readonly Store store;
    readonly SortedDictionary<long, News> all = [];
    /// <summary>사람마다 읽은 글. board/reads.json에 적음(이름이 숫자가 아니라 글로 읽지 않음).</summary>
    readonly Dictionary<string, Reading> reads;
    readonly string readsFile;
    /// <summary>올렸지만 아직 글에 붙지 않은 파일.</summary>
    readonly Dictionary<string, (string Who, Media File, DateTimeOffset At)> loose = [];
    long last;

    public Board(string data, Store store)
    {
        (folder, files, this.store) = (Path.Combine(data, "board"), Path.Combine(data, "board", "files"), store);
        Directory.CreateDirectory(files);
        readsFile = Path.Combine(folder, "reads.json");
        try { reads = JsonSerializer.Deserialize<Dictionary<string, Reading>>(File.ReadAllText(readsFile), Disk.Json) ?? []; }
        catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException) { reads = []; } // 없거나 깨졌으면 모두 읽은 것으로 다시 시작
        var whole = true;
        foreach (var file in Directory.EnumerateFiles(folder, "*.json"))
        {
            if (!long.TryParse(Path.GetFileNameWithoutExtension(file), out var n)) continue;
            last = Math.Max(last, n); // 읽지 못한 글의 번호도 다시 쓰지 않음
            try { all[n] = JsonSerializer.Deserialize<News>(File.ReadAllText(file), Disk.Json) ?? throw new JsonException("빈 글"); }
            catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException)
            {
                whole = false;
                Console.Error.WriteLine($"읽지 못한 소식: {Path.GetFileName(file)}, {e.Message}");
            }
        }
        if (!whole) return; // 못 읽은 글의 파일일 수 있어 치우지 않음
        var used = all.Values.SelectMany(p => p.Files ?? []).Select(f => f.Id).ToHashSet();
        foreach (var file in Directory.EnumerateFiles(files).Where(f => !used.Contains(Path.GetFileName(f))).ToList()) Drop(Path.GetFileName(file)); // 올리다 만 것
    }

    // ── 보기 ──

    /// <summary>공지는 모두, 나머지는 새것부터 조금씩.</summary>
    public object List(long before, string me)
    {
        lock (gate)
        {
            var names = Names();
            var mine = Of(me);
            object Row(News p) => Board.Row(p, names, Fresh(p, me, mine));
            var rest = all.Values.Reverse().Where(p => !p.Deleted && !p.Pinned && p.N < before).Take(Few + 1).ToList();
            return new
            {
                pinned = all.Values.Reverse().Where(p => !p.Deleted && p.Pinned).Select(Row).ToList(),
                posts = rest.Take(Few).Select(Row).ToList(),
                more = rest.Count > Few,
                fresh = Count(me, mine),
            };
        }
    }

    /// <summary>글을 열면 읽은 것으로 침.</summary>
    public object One(long n, string me)
    {
        lock (gate)
        {
            var post = Find(n);
            var mine = Of(me);
            if (Fresh(post, me, mine))
            {
                mine.Read.Add(n);
                SaveReads();
            }
            return Full(post, Names(), me);
        }
    }

    // ── 안 읽은 글 ──

    /// <summary>안 읽은 소식 수. 왼쪽 소식 단추에 붙임.</summary>
    public int Unread(string me)
    {
        lock (gate) return Count(me, Of(me));
    }

    int Count(string me, Reading mine) => all.Values.Count(p => !p.Deleted && Fresh(p, me, mine));

    static bool Fresh(News p, string me, Reading mine) => p.From != me && p.N > mine.Floor && !mine.Read.Contains(p.N);

    /// <summary>처음 보는 사람은 지금까지의 글을 모두 읽은 것으로 침. 들어오자마자 수십 개가 새 글로 뜨지 않게.</summary>
    Reading Of(string me)
    {
        if (reads.TryGetValue(me, out var mine)) return mine;
        reads[me] = mine = new() { Floor = last };
        SaveReads();
        return mine;
    }

    void SaveReads()
    {
        foreach (var mine in reads.Values) mine.Read.RemoveWhere(n => n <= mine.Floor || !all.ContainsKey(n) || all[n].Deleted); // 쓸모없어진 번호는 버림
        try { Disk.Replace(readsFile, reads); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"읽은 소식을 적지 못함: {e.Message}"); }
    }

    Dictionary<string, string> Names() => store.Members().ToDictionary(m => m.Id, m => m.Name);

    static object Row(News p, Dictionary<string, string> names, bool fresh) => new
    {
        fresh,
        p.N, p.From, name = names.GetValueOrDefault(p.From, p.Name), p.At, p.Title, text = p.Text.Length > 160 ? p.Text[..(char.IsHighSurrogate(p.Text[159]) ? 159 : 160)] : p.Text,
        p.Pinned, poll = p.Poll is not null, meet = p.Meet?.At, dues = p.Dues?.Amount, files = p.Files?.Length ?? 0, picture = p.Files?.FirstOrDefault(f => Pictures.Contains(Path.GetExtension(f.Name).ToLowerInvariant()) && f.Size < 40_000_000)?.Id, comments = p.Comments?.Length ?? 0,
    };
    static readonly string[] Pictures = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic"];

    static object Full(News p, Dictionary<string, string> names, string me) => new
    {
        p.N, p.From, name = names.GetValueOrDefault(p.From, p.Name), p.At, p.Title, p.Text, p.Pinned, p.Edited, files = p.Files ?? [], poll = Ballot(p.Poll, names, me), meet = Gathering(p.Meet, names, me), dues = Ledger(p.Dues, names, me),
        comments = (p.Comments ?? []).Select(c => new { c.N, c.From, name = names.GetValueOrDefault(c.From, c.Name), c.At, c.Text, c.Edited }),
    };

    /// <summary>투표를 화면에 보이는 꼴로. 내보낸 사람의 표는 세지 않음.</summary>
    static object? Ballot(Poll? poll, Dictionary<string, string> names, string me)
    {
        if (poll is null) return null;
        var votes = (poll.Votes ?? []).Where(v => names.ContainsKey(v.Key)).ToList();
        return new
        {
            options = poll.Options.Select((text, i) => new { text, voters = votes.Where(v => v.Value.Contains(i)).Select(v => names[v.Key]).ToList() }),
            poll.Multi, poll.Closed, people = votes.Count, mine = poll.Votes?.GetValueOrDefault(me) ?? [],
        };
    }

    /// <summary>모임을 화면에 보이는 꼴로. 내보낸 사람의 대답은 세지 않음.</summary>
    static object? Gathering(Meet? meet, Dictionary<string, string> names, string me)
    {
        if (meet is null) return null;
        var said = (meet.Going ?? []).Where(g => names.ContainsKey(g.Key)).ToList();
        return new
        {
            meet.At, meet.Place, going = said.Where(g => g.Value).Select(g => names[g.Key]).ToList(), away = said.Where(g => !g.Value).Select(g => names[g.Key]).ToList(),
            mine = meet.Going?.TryGetValue(me, out var mine) == true ? mine : (bool?)null,
        };
    }

    /// <summary>회비를 화면에 보이는 꼴로. 지금 있는 사람만 냄/안 냄으로 나눔.</summary>
    static object? Ledger(Dues? dues, Dictionary<string, string> names, string me)
    {
        if (dues is null) return null;
        var paid = dues.Paid ?? [];
        return new
        {
            dues.Amount,
            paid = names.Where(n => paid.ContainsKey(n.Key)).OrderBy(n => paid[n.Key]).Select(n => new { id = n.Key, name = n.Value, at = paid[n.Key] }),
            unpaid = names.Where(n => !paid.ContainsKey(n.Key)).Select(n => new { id = n.Key, name = n.Value }),
            mine = paid.ContainsKey(me),
        };
    }

    News Find(long n) => all.TryGetValue(n, out var post) && !post.Deleted ? post : throw Refused.Missing("지웠거나 없는 소식입니다.");

    // ── 쓰기 ──

    static string Said(string? text, int most, string what)
    {
        var clean = (text ?? "").Normalize().Trim();
        return clean.Length <= most ? clean : throw new Refused($"{what} {most:N0}자까지 적을 수 있습니다.");
    }

    static string Titled(string? title)
    {
        var clean = Said(title, 100, "제목은");
        return clean.Length > 0 && !clean.Any(char.IsControl) ? clean : throw new Refused("제목을 적어 주세요.");
    }

    /// <summary>디스크에 적힌 다음에만 바뀐 것으로 침.</summary>
    News Save(News post)
    {
        Disk.Replace(Path.Combine(folder, $"{post.N}.json"), post);
        return all[post.N] = post;
    }

    /// <summary>알림을 보내려고 글을 그대로 꺼냄. 지운 글이면 없음.</summary>
    public News? Post(long n)
    {
        lock (gate) return all.TryGetValue(n, out var post) && !post.Deleted ? post : null;
    }

    /// <param name="fresh">새로 올렸으면 true. 같은 표로 다시 올린 것이면 false라서 다시 알리지 않음.</param>
    public long Add(Member me, string? title, string? text, string[]? attached, bool pinned, string? key, out bool fresh, string[]? options = null, bool multi = false, DateTimeOffset? meetAt = null, string? place = null, long? dues = null)
    {
        fresh = false;
        var (named, said) = (Titled(title), Said(text, Most, "글은"));
        if (dues is not null) Leads(me, "회비는 주인만 걷을 수 있습니다.");
        var fee = dues is { } amount ? new Dues(amount is >= 1 and <= 100_000_000 ? amount : throw new Refused("회비는 1원부터 1억 원까지 적을 수 있습니다.")) : null;
        var poll = options is null ? null : new Poll(Choices(options), multi);
        var meet = meetAt is { } at ? new Meet(When(at), Where(place)) : null;
        if (pinned) Leads(me);
        if (key is { Length: > 64 }) throw new Refused("잘못된 요청입니다.");
        lock (gate)
        {
            if (key is not null && all.Values.Reverse().Take(200).FirstOrDefault(p => p.From == me.Id && p.Key == key) is { } same) return same.N;
            var post = Save(new(last + 1, me.Id, me.Name, DateTimeOffset.UtcNow, named, said, Bound(me, attached, []), Pinned: pinned, Key: key, Poll: poll, Meet: meet, Dues: fee));
            last = post.N;
            Settle(post);
            fresh = true;
            return post.N;
        }
    }

    // ── 모임 ──

    static DateTimeOffset When(DateTimeOffset at)
    {
        var now = DateTimeOffset.UtcNow;
        return at > now.AddDays(-1) && at < now.AddYears(2) ? at.ToUniversalTime() : throw new Refused("모임 날짜는 오늘부터 2년 안으로 골라 주세요.");
    }

    static string? Where(string? place)
    {
        var clean = Said(place, 100, "장소는");
        return clean.Length == 0 ? null : clean.Any(char.IsControl) ? throw new Refused("장소에 쓸 수 없는 글자가 있습니다.") : clean;
    }

    /// <param name="going">가면 true, 못 가면 false, null이면 대답을 거둠.</param>
    public void Attend(Member me, long n, bool? going)
    {
        lock (gate)
        {
            var post = Find(n);
            var meet = post.Meet ?? throw Refused.Missing("모임이 없는 글입니다.");
            var said = new Dictionary<string, bool>(meet.Going ?? []);
            if (going is { } yes) said[me.Id] = yes; else said.Remove(me.Id);
            Save(post with { Meet = meet with { Going = said } });
        }
    }

    // ── 회비 ──

    /// <summary>그 사람이 냈다고 적거나 지움. 쓴 사람이나 주인만.</summary>
    public void Pay(Member me, long n, string member, bool paid)
    {
        lock (gate)
        {
            var post = Find(n);
            var dues = post.Dues ?? throw Refused.Missing("회비가 없는 글입니다.");
            if (!me.Owner) Own(me, post.From);
            if (!store.Members().Exists(m => m.Id == member)) throw Refused.Missing("없는 사람입니다.");
            var book = new Dictionary<string, DateTimeOffset>(dues.Paid ?? []);
            if (paid) book.TryAdd(member, DateTimeOffset.UtcNow); else book.Remove(member);
            Save(post with { Dues = dues with { Paid = book } });
        }
    }

    // ── 투표 ──

    const int MostChoices = 10;

    static string[] Choices(string[] options)
    {
        var clean = options.Select(o => (o ?? "").Normalize().Trim()).Where(o => o.Length > 0).ToArray();
        if (clean.Length < 2) throw new Refused("투표에는 고를 것이 둘 이상 있어야 합니다.");
        if (clean.Length > MostChoices) throw new Refused($"고를 것은 {MostChoices}개까지 둘 수 있습니다.");
        if (clean.Any(o => o.Length > 80 || o.Any(char.IsControl))) throw new Refused("고를 것은 하나에 80자까지 적을 수 있습니다.");
        if (clean.Distinct().Count() != clean.Length) throw new Refused("같은 것을 두 번 적었습니다.");
        return clean;
    }

    /// <param name="choices">비우면 낸 표를 거둠.</param>
    public void Vote(Member me, long n, int[]? choices)
    {
        lock (gate)
        {
            var post = Find(n);
            var poll = post.Poll ?? throw Refused.Missing("투표가 없는 글입니다.");
            if (poll.Closed) throw Refused.Clash("끝난 투표입니다.");
            var picked = (choices ?? []).Distinct().Order().ToArray();
            if (picked.Any(i => i < 0 || i >= poll.Options.Length)) throw new Refused("없는 것을 골랐습니다.");
            if (!poll.Multi && picked.Length > 1) throw new Refused("하나만 고를 수 있습니다.");
            var votes = new Dictionary<string, int[]>(poll.Votes ?? []);
            if (picked.Length == 0) votes.Remove(me.Id); else votes[me.Id] = picked;
            Save(post with { Poll = poll with { Votes = votes } });
        }
    }

    /// <summary>쓴 사람이나 주인이 투표를 끝내거나 다시 엶.</summary>
    public void Close(Member me, long n, bool closed)
    {
        lock (gate)
        {
            var post = Find(n);
            var poll = post.Poll ?? throw Refused.Missing("투표가 없는 글입니다.");
            if (!me.Owner) Own(me, post.From);
            Save(post with { Poll = poll with { Closed = closed } });
        }
    }

    /// <param name="meetAt">모임이 붙은 글이면 때와 곳을 바꿈. 대답은 남김.</param>
    public void Edit(Member me, long n, string? title, string? text, string[]? attached, DateTimeOffset? meetAt = null, string? place = null)
    {
        var (named, said) = (Titled(title), Said(text, Most, "글은"));
        var at = meetAt is { } when ? When(when) : (DateTimeOffset?)null;
        var where = at is null ? null : Where(place);
        lock (gate)
        {
            var post = Find(n);
            Own(me, post.From);
            var before = post.Files ?? [];
            var meet = post.Meet is { } old && at is { } moved ? old with { At = moved, Place = where } : post.Meet;
            var changed = Save(post with { Title = named, Text = said, Files = attached is null ? post.Files : Bound(me, attached, before), Edited = true, Meet = meet });
            Settle(changed);
            foreach (var gone in before.Where(f => changed.Files?.Contains(f) != true)) Drop(gone.Id);
        }
    }

    public void Erase(Member me, long n)
    {
        lock (gate)
        {
            var post = Find(n);
            if (!me.Owner) Own(me, post.From);
            Save(new(post.N, post.From, post.Name, post.At, "", "", Deleted: true, Key: post.Key)); // 번호를 다시 쓰지 않게 자리는 남김
            foreach (var file in post.Files ?? []) Drop(file.Id);
        }
    }

    /// <returns>공지가 아니던 글을 방금 공지로 올렸으면 true.</returns>
    public bool Pin(Member me, long n, bool yes)
    {
        Leads(me);
        lock (gate)
        {
            var post = Find(n);
            Save(post with { Pinned = yes });
            return yes && !post.Pinned;
        }
    }

    public Comment Say(Member me, long n, string? text)
    {
        var said = Said(text, 2000, "댓글은");
        if (said.Length == 0) throw new Refused("댓글을 적어 주세요.");
        lock (gate)
        {
            var post = Find(n);
            var before = post.Comments ?? [];
            if (before.Length >= MostComments) throw new Refused("이 글에는 댓글을 더 달 수 없습니다.");
            Comment added = new(before.Length == 0 ? 1 : before[^1].N + 1, me.Id, me.Name, DateTimeOffset.UtcNow, said);
            Save(post with { Comments = [.. before, added] });
            return added;
        }
    }

    /// <param name="text">null이면 지움.</param>
    public void Resay(Member me, long n, long comment, string? text)
    {
        var said = text is null ? null : Said(text, 2000, "댓글은");
        if (said is "") throw new Refused("댓글을 적어 주세요.");
        lock (gate)
        {
            var post = Find(n);
            var one = post.Comments?.FirstOrDefault(c => c.N == comment) ?? throw Refused.Missing("지웠거나 없는 댓글입니다.");
            if (said is not null || !me.Owner) Own(me, one.From);
            Save(post with { Comments = said is null ? [.. post.Comments!.Where(c => c != one)] : [.. post.Comments!.Select(c => c == one ? c with { Text = said, Edited = true } : c)] });
        }
    }

    static void Own(Member me, string from)
    {
        if (from != me.Id) throw Refused.NotAllowed("내가 쓴 것만 바꿀 수 있습니다.");
    }

    static void Leads(Member me, string why = "공지는 주인만 정할 수 있습니다.")
    {
        if (!me.Owner) throw Refused.NotAllowed(why);
    }

    // ── 붙인 파일 ──

    /// <summary>글을 올리기 전에 파일부터 받아 둠. 하루 안에 글에 붙지 않으면 버림.</summary>
    public Media Attach(Member me, string temp, string? name)
    {
        var clean = (name ?? "").Normalize().Trim().Replace('/', '_');
        if (clean.Length is 0 or > 200 || clean.Any(char.IsControl)) throw new Refused("파일 이름은 1~200자여야 합니다.");
        lock (gate)
        {
            foreach (var old in loose.Values.Where(l => l.At < DateTimeOffset.UtcNow.AddDays(-1)).ToList())
            {
                loose.Remove(old.File.Id);
                Drop(old.File.Id);
            }
            var kept = new Media(Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24)), clean, new FileInfo(temp).Length);
            File.Move(temp, Path.Combine(files, kept.Id));
            loose[kept.Id] = (me.Id, kept, DateTimeOffset.UtcNow);
            return kept;
        }
    }

    /// <summary>글에 붙일 파일. 이미 이 글에 있던 것과 내가 방금 올린 것만 됨.</summary>
    Media[]? Bound(Member me, string[]? ids, Media[] before)
    {
        if (ids is null or []) return null;
        if (ids.Length > MostFiles) throw new Refused($"파일은 {MostFiles}개까지 붙일 수 있습니다.");
        return [.. ids.Distinct().Select(id => before.FirstOrDefault(f => f.Id == id)
            ?? (loose.TryGetValue(id, out var one) && one.Who == me.Id ? one.File : throw Refused.Clash("붙인 파일이 없어졌습니다. 다시 붙여 주세요.")))];
    }

    void Settle(News post)
    {
        foreach (var file in post.Files ?? []) loose.Remove(file.Id);
    }

    void Drop(string id)
    {
        try { File.Delete(Path.Combine(files, id)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"소식의 파일을 치우지 못함: {e.Message}"); }
    }

    /// <summary>올라온 글에 붙은 파일만 내줌.</summary>
    public (string Path, string Name) FileOf(string id)
    {
        lock (gate)
        {
            var found = all.Values.SelectMany(p => p.Files ?? []).FirstOrDefault(f => f.Id == id) ?? throw Refused.Missing("지웠거나 없는 파일입니다.");
            var path = Path.Combine(files, found.Id);
            return File.Exists(path) ? (path, found.Name) : throw Refused.Missing("파일이 없어졌습니다.");
        }
    }
}
