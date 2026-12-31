using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Moa;

/// <summary>사용자에게 그대로 보여 줄 수 있는 거절.</summary>
sealed class Refused(HttpStatusCode status, string message) : Exception(message)
{
    /// <summary>적은 것이나 고른 것이 맞지 않음. 화면은 글만 보여 줌.</summary>
    public Refused(string message) : this(HttpStatusCode.BadRequest, message) { }

    // 아래 넷은 화면이 글을 보여 주는 것 말고 다른 일도 하므로 나눔.
    /// <summary>누구인지 모름. 화면이 들어오는 문으로 감.</summary>
    public static Refused Stranger(string message) => new(HttpStatusCode.Unauthorized, message);
    /// <summary>누구인지는 알지만 할 수 없는 일. 다시 해도 같음.</summary>
    public static Refused NotAllowed(string message) => new(HttpStatusCode.Forbidden, message);
    /// <summary>그사이 지워졌거나 볼 수 없음. 화면이 보고 있던 것을 닫음.</summary>
    public static Refused Missing(string message) => new(HttpStatusCode.NotFound, message);
    /// <summary>그사이 다른 사람이 바꿨거나 같은 것이 이미 있음. 화면이 새로 받아 다시 묻게 함.</summary>
    public static Refused Clash(string message) => new(HttpStatusCode.Conflict, message);

    public int Status => (int)status;
}

sealed class Member
{
    public required string Id { get; init; }
    public required string Name { get; set; }
    public string? Email { get; set; } // 이 사람을 알아보는 것. 초대도 다시 들어오기도 이것으로 함.
    public bool Owner { get; init; }
    public long Since { get; init; } // 들어올 때의 마지막 메시지 번호. 그 전 것은 안 읽음으로 치지 않음.
    public DateTimeOffset? Seen { get; set; }
    public Dictionary<string, long> Read { get; init; } = [];
}

/// <param name="Members">null이면 모두가 보는 방.</param>
/// <param name="Direct">둘이서만 하는 대화.</param>
record Room(string Id, string Name, string[]? Members = null, bool Direct = false);
record Media(string Id, string Name, long Size);
/// <summary>고치거나 지우거나 공감하면 같은 번호로 한 줄을 더 적고, 읽을 때 마지막 것을 씀.</summary>
record Message(long N, string Room, string From, string Name, DateTimeOffset At, string Text, Media? Media = null, long Reply = 0,
    bool Edited = false, bool Deleted = false, bool Note = false, Dictionary<string, string>? Reactions = null);
/// <summary>화면에 보내는 모양. 이름은 지금 이름으로, 답장은 원래 글과 함께.</summary>
record View(long N, string Room, string From, string Name, DateTimeOffset At, string Text, Media? Media, Quote? Reply,
    bool Edited, bool Deleted, bool Note, Dictionary<string, string>? Reactions);
record Quote(long N, string From, string Name, string Text, Media? Media, bool Deleted);
/// <param name="Member">이미 있는 사람이 다른 기기로 들어오거나 다시 들어올 때.</param>
/// <param name="Email">메일로 부른 사람.</param>
/// <param name="Site">초대에 적어 보낸 주소. 바뀌었으면 다시 보내야 함.</param>
record Invite(string Hash, bool Owner, DateTimeOffset Until, string? Member = null, string? Email = null, string? Site = null);
/// <param name="Site">밖에서 들어올 때 마지막으로 쓴 주소. 주소가 바뀌면 새 주소를 보내야 할 사람을 앎.</param>
/// <param name="Pass">주소가 바뀐 뒤 새 주소에서도 같은 기기임을 보이는 것의 해시.</param>
record Session(string Hash, string Member, string? Site = null, string? Pass = null, Bell? Bell = null);

static class Disk
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingDefault,
    };

    /// <summary>다 쓰고 디스크까지 내보낸 다음 이름을 바꿈. 도중에 꺼져도 앞의 것이 남음.</summary>
    public static void Replace<T>(string file, T value)
    {
        using (var stream = File.Create(file + ".new"))
        {
            JsonSerializer.Serialize(stream, value, Json);
            stream.Flush(flushToDisk: true);
        }
        File.Move(file + ".new", file, overwrite: true);
    }

    /// <summary>파인더에서 잠근 표시만 풂. 잠긴 파일은 베낀 것도 잠겨 이름을 바꾸거나 지울 수 없음. 다른 표시(맥이 압축해 둔 것 따위)까지 지우면 내용이 빈 것으로 읽힘.</summary>
    public static void Unlock(string file)
    {
        const uint locked = 0x2 | 0x4; // UF_IMMUTABLE, UF_APPEND
        if (!OperatingSystem.IsMacOS()) return;
        var ask = new Ask { Count = 5, Common = 0x40000 }; // ATTR_CMN_FLAGS
        var got = new uint[2]; // 길이, 표시
        if (getattrlist(file, ref ask, got, sizeof(uint) * 2, 0) == 0 && (got[1] & locked) != 0) _ = chflags(file, got[1] & ~locked);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Ask { public ushort Count, Reserved; public uint Common, Volume, Folder, File, Fork; }

    [DllImport("libSystem.dylib")]
    static extern int getattrlist([MarshalAs(UnmanagedType.LPUTF8Str)] string path, ref Ask ask, [Out] uint[] got, nuint size, uint options);

    [DllImport("libSystem.dylib")]
    static extern int chflags([MarshalAs(UnmanagedType.LPUTF8Str)] string path, uint flags);

    /// <summary>앞에도 줄을 바꿔, 전에 쓰다 만 줄이 있어도 이번 것은 온전하게 함.</summary>
    public static void Append<T>(string file, T value) => File.AppendAllText(file, $"\n{JsonSerializer.Serialize(value, Json)}\n");

    public static IEnumerable<T> Lines<T>(string file)
    {
        if (!File.Exists(file)) yield break;
        foreach (var line in File.ReadLines(file))
        {
            if (line.Length == 0) continue;
            T? value = default;
            try { value = JsonSerializer.Deserialize<T>(line, Json); }
            catch (JsonException) { } // 쓰다가 꺼져서 잘린 줄
            if (value is not null) yield return value;
        }
    }
}

/// <summary>사람, 대화방, 메시지. 코드와 세션은 해시만 저장함.</summary>
sealed class Store : IDisposable
{
    sealed class State
    {
        public List<Member> Members { get; init; } = [];
        public List<Room> Rooms { get; init; } = [];
        public List<Invite> Invites { get; init; } = [];
        public List<Session> Sessions { get; init; } = [];
    }

    readonly Lock gate = new();
    readonly string stateFile, messageFile, media;
    readonly Dictionary<string, List<Message>> talk = [];
    readonly Dictionary<long, string> roomOf = [];
    readonly Timer later;
    State state;
    long last;

    public Store(string folder)
    {
        stateFile = Path.Combine(folder, "state.json");
        messageFile = Path.Combine(folder, "messages.jsonl");
        media = Path.Combine(folder, "media");
        Directory.CreateDirectory(media);
        state = File.Exists(stateFile) ? Load() : new();
        later = new Timer(_ => { lock (gate) SaveReads(); });
        foreach (var message in Disk.Lines<Message>(messageFile)) Keep(message);
        if (state.Rooms.Count > 0) return;
        state.Rooms.Add(new(Id(), "모두"));
        Save();
    }

    public void Dispose()
    {
        later.Dispose();
        lock (gate) SaveReads();
    }

    static string Id() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8));
    static string Secret() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24));
    static string Hash(string secret) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(secret)));

    State Load() => JsonSerializer.Deserialize<State>(File.ReadAllText(stateFile), Disk.Json)!;

    void Save()
    {
        try { Disk.Replace(stateFile, state); }
        catch
        {
            if (File.Exists(stateFile)) state = Load(); // 저장 못 한 것은 없던 일로
            throw;
        }
    }

    // 어디까지 읽었는지는 자주 바뀌므로 모아서 적음.
    bool reads;
    void SaveSoon()
    {
        reads = true;
        later.Change(2000, Timeout.Infinite);
    }
    void SaveReads()
    {
        if (!reads) return;
        reads = false;
        try { Disk.Replace(stateFile, state); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"읽은 곳을 적지 못함: {e.Message}"); }
    }

    static string Clean(string? name, int limit)
    {
        var clean = (name ?? "").Normalize().Trim();
        if (clean.Length == 0 || clean.Length > limit || clean.Any(char.IsControl))
            throw new Refused($"이름은 1~{limit}자로 적어 주세요.");
        return clean;
    }

    static string Mail(string? email)
    {
        var clean = (email ?? "").Normalize().Trim().ToLowerInvariant();
        var at = clean.IndexOf('@');
        return clean.Length <= 254 && at > 0 && at == clean.LastIndexOf('@') && clean.LastIndexOf('.') > at + 1 && !clean.EndsWith('.') && !clean.Any(c => char.IsWhiteSpace(c) || char.IsControl(c) || c is ',' or ';' or '<' or '>' or '"')
            ? clean : throw new Refused("이메일을 다시 확인해 주세요. 예: hong@example.com");
    }

    string FreeMail(string? email, string? self)
    {
        var clean = Mail(email);
        return state.Members.Exists(m => m.Id != self && m.Email == clean) ? throw Refused.Clash("이미 들어와 있는 이메일입니다. 그 이메일로 다시 들어오려면 모아 주소를 열고 이메일로 들어가기를 해 주세요.") : clean;
    }

    // ── 들어오기 ──

    /// <param name="email">메일로 부를 때. 이미 있는 사람의 이메일이면 그 사람으로 들어옴.</param>
    public string NewInvite(bool owner, TimeSpan life, string? member = null, string? email = null, string? site = null)
    {
        lock (gate)
        {
            if (member is not null && !Here(member)) throw Refused.Missing("없는 사람입니다.");
            if (email is not null)
            {
                email = Mail(email);
                var known = state.Members.Find(m => m.Email == email);
                if (member is not null && known?.Id != member) throw Refused.Clash("그사이 그 이메일을 쓰는 사람이 바뀌었습니다. 사람 화면에서 확인한 다음 다시 해 주세요.");
                if (known is not null) (member, email) = (known.Id, null);
            }
            var code = Secret();
            state.Invites.RemoveAll(i => i.Until < DateTimeOffset.UtcNow || owner && i.Owner || email is not null && i.Email == email); // 같은 사람에게 다시 보내면 앞의 것은 못 씀
            state.Invites.Add(new(Hash(code), owner, DateTimeOffset.UtcNow + life, member, email, site));
            Save();
            return code;
        }
    }

    public List<(string Id, DateTimeOffset Until, string? Member, string? Email, string? Site)> Invites()
    {
        lock (gate) return [.. state.Invites.Where(i => !i.Owner && i.Until > DateTimeOffset.UtcNow).Select(i => (i.Hash[..12], i.Until, i.Member, i.Email, i.Site))];
    }

    /// <summary>이 이메일이 들어와 있거나 메일로 부른 사람의 것이면 그 이름(아직 없으면 이메일)을 돌려줌.</summary>
    public string? Known(string? email)
    {
        var clean = Mail(email);
        lock (gate) return state.Members.Find(m => m.Email == clean)?.Name ?? state.Invites.Find(i => i.Email == clean && i.Until > DateTimeOffset.UtcNow)?.Email;
    }

    /// <summary>이 이메일을 쓰고 있는 사람. 이메일은 누구나 스스로 바꿀 수 있어, 그 이메일로 부르기 전에 주인이 보고 정하게 함.</summary>
    public Member? Holder(string email)
    {
        var clean = Mail(email);
        lock (gate) return state.Members.Find(m => m.Email == clean);
    }

    /// <summary>이름을 물어볼 때 함께 보일 것.</summary>
    public (bool Owner, string? Email) Asked(string? code)
    {
        lock (gate) return state.Invites.Find(i => i.Hash == Hash(code ?? "")) is { } invite ? (invite.Owner, invite.Email) : (false, null);
    }

    public void CancelInvite(string id)
    {
        lock (gate)
        {
            if (state.Invites.RemoveAll(i => !i.Owner && i.Hash[..12] == id) == 0) throw Refused.Missing("이미 쓰였거나 없는 초대입니다.");
            Save();
        }
    }

    /// <summary>초대 코드를 세션으로 바꿈. 이름이 더 필요하면 null을 돌려주고 코드는 그대로 둠.</summary>
    public (string Token, Member Member, bool New)? Join(string? code, string? name, string? email)
    {
        lock (gate)
        {
            var hash = Hash(code ?? "");
            var invite = state.Invites.Find(i => i.Hash == hash && i.Until > DateTimeOffset.UtcNow)
                ?? throw Refused.NotAllowed("이미 썼거나 시간이 지난 초대입니다. 새 초대 주소를 받아 주세요.");
            var member = state.Members.Find(m => invite.Owner ? m.Owner : m.Id == invite.Member);
            var fresh = member is null;
            if (member is null)
            {
                if (string.IsNullOrWhiteSpace(name)) return null;
                member = new() { Id = Id(), Name = FreeName(name, null), Email = FreeMail(invite.Email ?? email, null), Owner = invite.Owner, Since = last };
                state.Members.Add(member);
                DropInvites(member.Email);
            }
            var token = Secret();
            state.Invites.Remove(invite);
            state.Sessions.Add(new(Hash(token), member.Id));
            Save();
            return (token, member, fresh);
        }
    }

    /// <summary>들어온 사람이나 내보낸 사람에게 전에 보낸 메일로 또 들어오지 못하게 함.</summary>
    void DropInvites(string? email)
    {
        if (email is not null) state.Invites.RemoveAll(i => i.Email == email);
    }

    string FreeName(string? name, string? self)
    {
        var clean = Clean(name, 30);
        return state.Members.Exists(m => m.Id != self && m.Name.Equals(clean, StringComparison.OrdinalIgnoreCase))
            ? throw Refused.Clash("이미 쓰는 이름입니다. 다른 이름을 적어 주세요.") : clean;
    }

    /// <summary>들어와 있는 사람과 그 기기의 로그인.</summary>
    public (Member Me, string Login)? Who(string? token) => string.IsNullOrEmpty(token) ? null : Found(Hash(token), s => s.Hash);
    /// <summary>쿠키 대신 표(Pass)를 들고 온 기기.</summary>
    public (Member Me, string Login)? Carries(string pass) => pass.Length < 32 ? null : Found(Hash(pass), s => s.Pass);

    (Member, string)? Found(string hash, Func<Session, string?> by)
    {
        lock (gate) return state.Sessions.Find(s => by(s) == hash) is { } session && state.Members.Find(m => m.Id == session.Member) is { } member ? (member, session.Hash) : null;
    }

    /// <summary>홈 화면에 담을 앱의 자리를 미리 만듦. 같은 표로 다시 부르면 그대로 둠.</summary>
    public void NewDevice(Member me, string? pass)
    {
        if (pass is not { Length: >= 32 and <= 200 }) throw new Refused("잘못된 요청입니다.");
        lock (gate)
        {
            var kept = Hash(pass);
            if (state.Sessions.Exists(s => s.Pass == kept)) return;
            state.Sessions.Add(new(Hash(Secret()), me.Id, Pass: kept));
            Save();
        }
    }

    public void SetBell(string login, Bell? bell)
    {
        lock (gate)
        {
            var at = state.Sessions.FindIndex(s => s.Hash == login);
            if (at < 0) return;
            var before = state.Sessions[at].Bell;
            if (before == bell || before is not null && bell is not null && before with { Quiet = null } == bell with { Quiet = null } && (before.Quiet ?? []).SequenceEqual(bell.Quiet ?? [])) return;
            if (bell is not null) Unring(bell.Endpoint); // 같은 아이폰에서 다시 들어온 것
            state.Sessions[at] = state.Sessions[at] with { Bell = bell };
            Save();
        }
    }
    void Unring(string endpoint)
    {
        for (var i = 0; i < state.Sessions.Count; i++)
            if (state.Sessions[i].Bell?.Endpoint == endpoint) state.Sessions[i] = state.Sessions[i] with { Bell = null };
    }
    public void DropBell(string endpoint)
    {
        lock (gate) { Unring(endpoint); Save(); }
    }
    public List<(string Login, Bell Bell)> Bells(string member)
    {
        lock (gate) return [.. state.Sessions.Where(s => s.Member == member && s.Bell is not null).Select(s => (s.Hash, s.Bell!))];
    }
    /// <summary>안 읽은 메시지 수. 앱 그림 위에 적힘.</summary>
    public int Unread(string member, string[]? quiet)
    {
        lock (gate) return state.Members.Find(m => m.Id == member) is not { } me ? 0 : state.Rooms.Where(r => Sees(r, member) && quiet?.Contains(r.Id) != true).Sum(r => Unread(me, r.Id));
    }
    int Unread(Member me, string room)
    {
        var read = ReadTo(me, room);
        return Enumerable.Reverse(Talk(room)).TakeWhile(m => m.N > read).Count(m => m.From != me.Id && !m.Deleted && !m.Note);
    }

    public void At(string login, string site)
    {
        lock (gate)
        {
            var at = state.Sessions.FindIndex(s => s.Hash == login);
            if (at < 0 || state.Sessions[at].Site == site) return;
            state.Sessions[at] = state.Sessions[at] with { Site = site };
            SaveSoon();
        }
    }

    /// <summary>이 기기가 새 주소에서 낼 표를 적어 둠.</summary>
    public void Pass(string login, string? pass)
    {
        if (pass is not { Length: >= 32 and <= 200 }) throw new Refused("잘못된 요청입니다.");
        lock (gate)
        {
            var kept = Hash(pass);
            var at = state.Sessions.FindIndex(s => s.Hash == login);
            if (at < 0 || state.Sessions[at].Pass == kept) return;
            for (var i = 0; i < state.Sessions.Count; i++)
                if (state.Sessions[i].Pass == kept) state.Sessions[i] = state.Sessions[i] with { Pass = null }; // 한 기기에서 다른 사람이 들어왔으면 앞사람 것은 못 씀
            state.Sessions[at] = state.Sessions[at] with { Pass = kept };
            Save();
        }
    }

    /// <summary>주소가 바뀌어 따라온 기기. 앞의 로그인을 새것으로 바꿈.</summary>
    public string Back(string? pass)
    {
        lock (gate)
        {
            var kept = Hash(pass ?? "");
            var before = state.Sessions.Find(s => s.Pass == kept) ?? throw Refused.Stranger("이 기기의 로그인이 풀렸습니다.");
            var token = Secret();
            state.Sessions.RemoveAll(s => s.Pass == kept);
            state.Sessions.Add(before with { Hash = Hash(token) });
            Save();
            return token;
        }
    }

    /// <summary>밖에서 들어와 쓰는 기기가 있는지.</summary>
    public bool Outside()
    {
        lock (gate) return state.Sessions.Exists(s => s.Site is not null);
    }

    /// <summary>밖에서 들어오던 사람인데 지금 주소로는 들어온 적이 없는지. 쓰던 주소가 없어진 것.</summary>
    public bool Lost(string id, string site)
    {
        lock (gate)
        {
            var used = state.Sessions.Where(s => s.Member == id && s.Site is not null).Select(s => s.Site).ToList();
            return used.Count > 0 && !used.Contains(site);
        }
    }

    public bool Here(string id)
    {
        lock (gate) return state.Members.Exists(m => m.Id == id);
    }

    public void Rename(Member me, string? name, string? email)
    {
        lock (gate)
        {
            var (called, mail) = (FreeName(name, me.Id), email is null ? null : FreeMail(email, me.Id));
            var self = state.Members.Find(m => m.Id == me.Id)!;
            self.Name = called;
            if (mail is not null) DropInvites(self.Email = mail);
            Save();
        }
    }

    public void SeenNow(string id)
    {
        lock (gate)
        {
            if (state.Members.Find(m => m.Id == id) is not { } member) return;
            member.Seen = DateTimeOffset.UtcNow;
            SaveSoon();
        }
    }

    public Member Remove(string id)
    {
        lock (gate)
        {
            var member = state.Members.Find(m => m.Id == id) ?? throw Refused.Missing("없는 사람입니다.");
            if (member.Owner) throw new Refused("주인은 내보낼 수 없습니다.");
            state.Members.Remove(member);
            state.Sessions.RemoveAll(s => s.Member == id);
            state.Invites.RemoveAll(i => i.Member == id);
            DropInvites(member.Email);
            Save();
            return member;
        }
    }

    public List<Member> Members()
    {
        lock (gate) return [.. state.Members];
    }

    // ── 대화방 ──

    static bool Sees(Room room, string member) => room.Members is null || room.Members.Contains(member);

    /// <summary>모두가 함께 보는 방.</summary>
    public string? Everyone()
    {
        lock (gate) return state.Rooms.Find(r => r.Members is null)?.Id;
    }

    /// <summary>볼 수 없는 방은 없는 방과 똑같이 답함.</summary>
    Room Mine(Member me, string id) =>
        state.Rooms.Find(r => r.Id == id && Sees(r, me.Id)) ?? throw Refused.Missing("없는 대화방입니다.");

    /// <summary>이 사람이 지금 볼 수 있는 방이면 그 방.</summary>
    public Room? RoomFor(string member, string? id)
    {
        lock (gate) return state.Members.Exists(m => m.Id == member) ? state.Rooms.Find(r => r.Id == id && Sees(r, member)) : null;
    }

    public string[]? Audience(string room)
    {
        lock (gate) return state.Rooms.Find(r => r.Id == room)?.Members;
    }

    string[] Known(IEnumerable<string>? members, Member me)
    {
        string[] all = [me.Id, .. (members ?? []).Where(id => id != me.Id).Distinct()];
        return all.All(id => state.Members.Exists(m => m.Id == id)) ? all : throw Refused.Missing("없는 사람입니다.");
    }

    /// <summary>둘만의 대화는 이미 있으면 그것을 돌려줌.</summary>
    public Room NewRoom(Member me, string? name, string[]? members, bool direct)
    {
        lock (gate)
        {
            string[]? who = members is null ? null : Known(members, me);
            if (direct)
            {
                if (who is not { Length: 2 }) throw new Refused("대화할 사람을 한 명 골라 주세요.");
                if (state.Rooms.Find(r => r.Direct && who.All(r.Members!.Contains)) is { } old) return old;
            }
            var room = new Room(Id(), direct ? "" : Clean(name, 40), who, direct);
            state.Rooms.Add(room);
            Save();
            return room;
        }
    }

    public Room EditRoom(Member me, string id, string? name, string[]? add)
    {
        lock (gate)
        {
            var room = Mine(me, id);
            if (room.Direct) throw new Refused("둘만의 대화는 바꿀 수 없습니다.");
            if (room.Members is null && !me.Owner) throw Refused.NotAllowed("모두의 방은 주인만 바꿀 수 있습니다.");
            var changed = room with
            {
                Name = name is null ? room.Name : Clean(name, 40),
                Members = room.Members is null || add is null ? room.Members : [.. room.Members.Union(Known(add, me))],
            };
            state.Rooms[state.Rooms.IndexOf(room)] = changed;
            Save();
            return changed;
        }
    }

    public Room Leave(Member me, string id)
    {
        lock (gate)
        {
            var room = Mine(me, id);
            if (room.Direct || room.Members is null) throw new Refused("이 대화에서는 나갈 수 없습니다.");
            var changed = room with { Members = [.. room.Members.Where(m => m != me.Id)] };
            state.Rooms[state.Rooms.IndexOf(room)] = changed;
            Save();
            return changed;
        }
    }

    List<Message> Talk(string room) => talk.TryGetValue(room, out var list) ? list : talk[room] = [];
    static long ReadTo(Member m, string room) => Math.Max(m.Since, m.Read.GetValueOrDefault(room));

    public List<object> Rooms(Member me)
    {
        lock (gate)
            return [.. state.Rooms.Where(r => Sees(r, me.Id)).Select(r =>
            {
                var list = Talk(r.Id);
                var read = ReadTo(state.Members.Find(m => m.Id == me.Id) ?? me, r.Id);
                return (object)new
                {
                    r.Id, r.Name, r.Direct, r.Members,
                    last = list.Count == 0 ? null : Look(list[^1]),
                    unread = Unread(state.Members.Find(m => m.Id == me.Id) ?? me, r.Id),
                    read,
                    reads = state.Members.Where(m => Sees(r, m.Id)).ToDictionary(m => m.Id, m => ReadTo(m, r.Id)),
                };
            })];
    }

    // ── 메시지 ──

    void Keep(Message message)
    {
        var list = Talk(message.Room);
        var at = roomOf.ContainsKey(message.N) ? list.FindLastIndex(m => m.N == message.N) : -1; // 새 글까지 찾아 보면 켤 때 글 수의 제곱만큼 걸림
        if (at >= 0) list[at] = message;
        else list.Add(message);
        roomOf[message.N] = message.Room;
        last = Math.Max(last, message.N);
    }

    View Look(Message m)
    {
        var q = m.Reply == 0 ? null : Talk(m.Room).Find(q => q.N == m.Reply);
        return new(m.N, m.Room, m.From, Called(m), m.At, m.Text, m.Media, q is null ? null : new(q.N, q.From, Called(q), q.Text, q.Media, q.Deleted),
            m.Edited, m.Deleted, m.Note, m.Reactions);
    }

    string Called(Message m) => state.Members.Find(p => p.Id == m.From)?.Name ?? m.Name;

    public View Post(Member me, string room, string? text, Media? file = null, long reply = 0, bool note = false)
    {
        var clean = (text ?? "").Normalize().Trim();
        if (clean.Length == 0 && file is null) throw new Refused("보낼 내용이 없습니다.");
        if (clean.Length > 5000) throw new Refused("한 번에 5,000자까지 보낼 수 있습니다.");
        lock (gate)
        {
            Mine(me, room);
            if (reply != 0 && roomOf.GetValueOrDefault(reply) != room) throw Refused.Missing("답장할 메시지가 없습니다.");
            var message = new Message(last + 1, room, me.Id, me.Name, DateTimeOffset.UtcNow, clean, file, reply, Note: note);
            Disk.Append(messageFile, message);
            Keep(message);
            if (!note && state.Members.Find(m => m.Id == me.Id) is { } self)
            {
                self.Read[room] = message.N;
                SaveSoon();
            }
            return Look(message);
        }
    }

    View Change(Member me, long n, Func<Message, Message> change)
    {
        lock (gate)
        {
            var message = Find(me, n);
            if (message.Deleted || message.Note) throw new Refused("지운 메시지는 바꿀 수 없습니다.");
            var changed = change(message);
            Disk.Append(messageFile, changed);
            Keep(changed);
            return Look(changed);
        }
    }

    Message Find(Member me, long n)
    {
        if (roomOf.TryGetValue(n, out var room) && state.Rooms.Exists(r => r.Id == room && Sees(r, me.Id))
            && Talk(room).Find(m => m.N == n) is { } message) return message;
        throw Refused.Missing("없는 메시지입니다.");
    }

    static void Own(Member me, Message message)
    {
        if (message.From != me.Id) throw Refused.NotAllowed("내가 보낸 메시지만 바꿀 수 있습니다.");
    }

    public View Edit(Member me, long n, string? text) => Change(me, n, message =>
    {
        Own(me, message);
        var clean = (text ?? "").Normalize().Trim();
        if (clean.Length is 0 or > 5000) throw new Refused("1자에서 5,000자까지 적을 수 있습니다.");
        return message with { Text = clean, Edited = true };
    });

    public View Erase(Member me, long n)
    {
        string? file = null;
        var view = Change(me, n, message =>
        {
            Own(me, message);
            file = message.Media?.Id;
            return message with { Text = "", Media = null, Deleted = true, Reactions = null };
        });
        if (file is not null) File.Delete(Path.Combine(media, file));
        return view;
    }

    static readonly string[] Faces = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

    public View React(Member me, long n, string? face) => Change(me, n, message =>
    {
        if (face is not null && !Faces.Contains(face)) throw new Refused("쓸 수 없는 공감입니다.");
        var all = new Dictionary<string, string>(message.Reactions ?? []);
        if (face is null || all.GetValueOrDefault(me.Id) == face) all.Remove(me.Id);
        else all[me.Id] = face;
        return message with { Reactions = all.Count == 0 ? null : all };
    });

    public List<View> Page(Member me, string room, long before, int count)
    {
        lock (gate)
        {
            Mine(me, room);
            var page = Enumerable.Reverse(Talk(room)).Where(m => m.N < before).Take(count).ToList();
            page.Reverse();
            return page.ConvertAll(Look);
        }
    }

    public List<View> Search(Member me, string? words, string? room)
    {
        var find = (words ?? "").Normalize().Trim();
        if (find.Length == 0) return [];
        lock (gate)
            return [.. state.Rooms.Where(r => Sees(r, me.Id) && (room is null || r.Id == room)).SelectMany(r => Talk(r.Id))
                .Where(m => !m.Deleted && !m.Note && (m.Text.Contains(find, StringComparison.CurrentCultureIgnoreCase)
                    || m.Media?.Name.Contains(find, StringComparison.CurrentCultureIgnoreCase) == true))
                .OrderByDescending(m => m.N).Take(60).Select(Look)];
    }

    /// <summary>이 방에서 주고받은 파일. 새것부터.</summary>
    public List<View> Shared(Member me, string room)
    {
        lock (gate)
        {
            Mine(me, room);
            return [.. Enumerable.Reverse(Talk(room)).Where(m => m.Media is not null).Take(1000).Select(Look)];
        }
    }

    /// <summary>주인이 보는 대화를 글로 적은 것과 거기 붙인 파일. 주인이 없는 대화는 넣지 않음.</summary>
    public List<(string Name, string Text, List<Media> Attached)> Written()
    {
        lock (gate)
        {
            if (state.Members.Find(m => m.Owner) is not { } owner) return [];
            var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var all = new List<(string, string, List<Media>)>();
            foreach (var room in state.Rooms.Where(r => Sees(r, owner.Id) && Talk(r.Id).Count > 0))
            {
                var name = room.Direct ? state.Members.Find(m => m.Id != owner.Id && room.Members!.Contains(m.Id))?.Name ?? "나간 사람" : room.Name;
                name = new string([.. name.Select(c => c is '/' or ':' or '\\' ? '_' : c)]).TrimStart('.');
                if (name == "") name = "대화";
                var stem = name;
                for (var i = 2; !used.Add(name); i++) name = $"{stem} ({i})";
                var text = new StringBuilder();
                foreach (var m in Talk(room.Id))
                {
                    var said = m.Deleted ? "(지운 메시지)" : m.Media is null ? m.Text : $"[{m.Media.Name}] {m.Text}".TrimEnd();
                    text.Append($"{m.At.ToLocalTime():yyyy-MM-dd HH:mm}  {Called(m)}{(m.Note && !Voice.Written(said) ? " 님이 " : ": ")}{said}\n");
                }
                // 같은 이름의 사진이 많으므로 글 번호를 앞에 붙임.
                all.Add((name, text.ToString(), [.. Talk(room.Id).Where(m => m.Media is not null).Select(m => m.Media! with { Name = $"{m.N} {m.Media.Name}" })]));
            }
            return all;
        }
    }

    public bool MarkRead(Member me, string room, long n)
    {
        lock (gate)
        {
            Mine(me, room);
            var self = state.Members.Find(m => m.Id == me.Id)!;
            if (ReadTo(self, room) >= n) return false;
            self.Read[room] = Math.Min(n, last);
            SaveSoon();
            return true;
        }
    }

    // ── 대화에 붙인 파일. 공유 폴더가 아니라 자료 폴더에 두어 그 방 사람만 봄. ──

    public Media Attach(string temp, string? name)
    {
        var clean = Clean(name?.Replace('/', '_'), 200);
        var kept = new Media(Secret(), clean, new FileInfo(temp).Length);
        File.Move(temp, Path.Combine(media, kept.Id));
        return kept;
    }

    public string PathOf(Media kept) => Path.Combine(media, kept.Id);
    public void Discard(Media kept) => File.Delete(Path.Combine(media, kept.Id));

    public (string Path, string Name) MediaOf(Member me, long n)
    {
        lock (gate)
        {
            var found = Find(me, n).Media ?? throw Refused.Missing("파일이 없는 메시지입니다.");
            var path = Path.Combine(media, found.Id);
            return File.Exists(path) ? (path, found.Name) : throw Refused.Missing("파일이 없어졌습니다.");
        }
    }
}
