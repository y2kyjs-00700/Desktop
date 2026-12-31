using System.Text;
using System.Text.Json;

namespace Moa;

/// <summary>누가 어느 방에서 말하고 있는지, 누가 누구에게 전화했는지. 소리는 사람들끼리 바로 오가고, 바로 이어지지 않을 때만 여기를 거침.</summary>
sealed class Voice(Hub hub, Store store, Push push)
{
    const int Most = 8; // 모두가 서로 바로 이어지므로 많아지면 맥과 인터넷이 버티지 못함
    const int MostSounds = 3000, LongestSound = 2048; // 0.04초마다 한 묶음씩 일곱 사람에게 보내도 10초에 1750번
    const int MostSignals = 400; // 10초에 이보다 많이 보내는 화면의 것은 버림. 남의 화면을 막지 못하게
    /// <summary>벨을 울리는 시간과, 연결이 끊긴 사람을 기다려 주는 시간. 시험에서는 짧게 함.</summary>
    static readonly int[] Waits = [.. (Environment.GetEnvironmentVariable("MOA_RING") ?? "40000,8000").Split(',').Select(int.Parse)];

    sealed class Talker(string id, string member)
    {
        public string Id => id; // 기기. 한 사람이 여러 기기로 들어와 있을 수 있음
        public string Member => member;
        public bool Muted { get; set; }
        public bool Camera { get; set; }
        public bool Lost { get; set; }
        public long Since { get; set; }
        public int Signals { get; set; }
        public int Sounds { get; set; }
    }

    /// <summary>한 방에서 벌어지는 말하기. 둘만의 대화에서는 전화.</summary>
    sealed class Talk(Room room, string by)
    {
        public Room Room => room;
        public string By => by; // 시작한 사람
        public List<Talker> Who { get; } = [];
        public bool Ringing { get; set; }
        public long Since { get; set; } = Environment.TickCount64; // 전화는 받은 때부터 다시 셈
    }

    readonly Lock gate = new();
    readonly Dictionary<string, Talk> talks = [];

    static object? Look(Talk talk) => talk.Who.Count == 0 ? null : new
    {
        who = talk.Who.Select(t => new { t.Id, t.Member, t.Muted, t.Camera }).ToList(),
        ring = talk.Ringing ? talk.By : null, ago = Environment.TickCount64 - talk.Since,
    };

    /// <summary>이 사람이 볼 수 있는 방들에서 지금 벌어지는 말하기.</summary>
    public Dictionary<string, object?> Of(string member)
    {
        lock (gate) return talks.Values.Where(t => store.RoomFor(member, t.Room.Id) is not null).ToDictionary(t => t.Room.Id, Look);
    }

    void Tell(Talk talk)
    {
        if (talk.Who.Count == 0) talks.Remove(talk.Room.Id);
        hub.Send(new { type = "talk", room = talk.Room.Id, talk = Look(talk) }, store.Audience(talk.Room.Id));
    }

    static readonly string[] Kinds = ["join", "leave", "decline", "state", "signal"];

    /// <summary>화면이 보낸 말이 말하기에 대한 것이면 처리함. 보낸 사람은 화면이 적은 것이 아니라 연결로 앎.</summary>
    public bool Heard(string device, Member me, string said)
    {
        try
        {
            using var parsed = JsonDocument.Parse(said);
            var all = parsed.RootElement;
            if (all.ValueKind != JsonValueKind.Object || !all.TryGetProperty("voice", out var kind)) return false;
            string? Text(string key) => all.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
            bool Yes(string key) => all.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.True;
            if (kind.ValueKind != JsonValueKind.String || !Kinds.Contains(kind.GetString())) return true; // 모르는 것은 버림
            lock (gate)
            {
                switch (kind.GetString())
                {
                    case "join": Join(device, me, Text("room"), Yes("answer"), Yes("back")); break;
                    case "leave": Leave(device); break;
                    case "decline": Decline(me, Text("room")); break;
                    case "state":
                        if (Find(device) is not var (talk, self)) break;
                        if ((self.Muted, self.Camera) == (Yes("muted"), Yes("camera"))) break;
                        (self.Muted, self.Camera) = (Yes("muted"), Yes("camera"));
                        Tell(talk);
                        break;
                    case "signal" when all.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.Object: Signal(device, Text("to"), data); break;
                }
            }
            return true;
        }
        catch (JsonException) { return true; }
    }

    (Talk Talk, Talker Self)? Find(string device)
    {
        foreach (var talk in talks.Values)
            if (talk.Who.Find(t => t.Id == device) is { } self) return (talk, self);
        return null;
    }

    /// <param name="answer">걸려 온 전화를 받는 것. 다른 기기에서 먼저 받았거나 끝났으면 들어가지 않음.</param>
    /// <param name="back">끊겼다 다시 이은 것. 그사이 끝난 전화면 새로 걸지 않음.</param>
    void Join(string device, Member me, string? id, bool answer, bool back)
    {
        void No(string why) => hub.Tell(device, new { type = "voice", room = id, no = why });
        if (store.RoomFor(me.Id, id) is not { } room) { No("없는 대화방입니다."); return; }
        var talk = talks.GetValueOrDefault(room.Id);
        if (answer && talk is not { Ringing: true }) { No(talk?.Who.Exists(t => t.Member == me.Id) == true ? "다른 기기에서 받았습니다." : "이미 끝난 전화입니다."); return; }
        var other = room.Direct ? room.Members!.First(m => m != me.Id) : null;
        if (other is not null && !store.Here(other)) { No("모아에서 나간 사람입니다."); return; }
        if (talk?.Who.Exists(t => t.Id == device) == true) return;
        // 같은 사람이 다른 기기로 들어오거나 끊겼다 다시 이으면 자리를 넘겨받음.
        var before = talk?.Who.Find(t => t.Member == me.Id);
        if (back && room.Direct && before is null) { No("통화가 끊겼습니다."); return; }
        if (before is null && talk?.Who.Count >= Most) { No($"한 번에 {Most}명까지 말할 수 있습니다."); return; }
        Leave(device);
        if (talk is null && other is not null && talks.Values.Any(t => t.Who.Exists(w => w.Member == other && !w.Lost)))
        {
            Note(room, me.Id, Missed);
            No("지금 다른 사람과 말하는 중입니다.");
            return;
        }
        if (talk is null || talk.Who.Count == 0)
        {
            talk = talks[room.Id] = new(room, me.Id) { Ringing = other is not null };
            var ringing = talk;
            if (other is not null)
            {
                After(Waits[0], () => End(ringing, "받지 않습니다."));
                push.Call(room, me.Id, other, TimeSpan.FromMilliseconds(Waits[0] / 6.0), () => { lock (gate) return !ringing.Ringing ? false : talks.GetValueOrDefault(room.Id) == ringing ? true : null; });
            }
        }
        else if (talk.Ringing && me.Id != talk.By) (talk.Ringing, talk.Since) = (false, Environment.TickCount64);
        if (before is not null)
        {
            talk.Who.Remove(before);
            if (!before.Lost) hub.Tell(before.Id, new { type = "voice", room = room.Id, off = "다른 기기에서 이어서 말합니다." });
        }
        hub.Tell(device, new { type = "voice", room = room.Id, you = device, others = talk.Who.Select(t => t.Id).ToList() });
        talk.Who.Add(new(device, me.Id));
        Tell(talk);
    }

    /// <summary>벨이 울리는 전화를 끝냄. 이미 받았으면 아무 일도 안 함.</summary>
    void End(Talk talk, string why)
    {
        if (!talk.Ringing || talks.GetValueOrDefault(talk.Room.Id) != talk) return;
        foreach (var caller in talk.Who) hub.Tell(caller.Id, new { type = "voice", room = talk.Room.Id, off = why });
        talk.Who.Clear();
        Close(talk);
    }

    void Decline(Member me, string? id)
    {
        if (store.RoomFor(me.Id, id) is { } room && talks.GetValueOrDefault(room.Id) is { Ringing: true } talk && talk.By != me.Id) End(talk, "지금은 받을 수 없다고 합니다.");
    }

    void Leave(string device)
    {
        if (Find(device) is not var (talk, self)) return;
        talk.Who.Remove(self);
        if (talk.Room.Direct) { talk.Who.Clear(); Close(talk); } // 전화는 한 사람이 끊으면 끝남
        else Tell(talk);
    }

    const string Missed = "받지 않은 전화";
    /// <summary>대화에 남긴 통화 줄인지. "민수 님이 들어왔습니다"처럼 이어 읽지 않음.</summary>
    public static bool Written(string note) => note == Missed || note.StartsWith("통화 ", StringComparison.Ordinal);

    /// <summary>끝난 전화를 대화에 한 줄 남김.</summary>
    void Close(Talk talk)
    {
        Tell(talk);
        var seconds = (Environment.TickCount64 - talk.Since) / 1000;
        Note(talk.Room, talk.By, talk.Ringing ? Missed : seconds < 60 ? $"통화 {seconds}초" : seconds < 3600 ? $"통화 {seconds / 60}분 {seconds % 60}초" : $"통화 {seconds / 3600}시간 {seconds / 60 % 60}분");
    }

    void Note(Room room, string by, string what)
    {
        if (store.Members().Find(m => m.Id == by) is not { } who) return;
        try { hub.Send(new { type = "message", message = store.Post(who, room.Id, what, note: true) }, room.Members); }
        catch (Exception e) when (e is Refused or IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"통화를 적지 못함: {e.Message}"); }
    }

    /// <summary>서로 이어지는 데 필요한 것을 건네줌. 같은 방에서 함께 말하는 기기끼리만.</summary>
    void Signal(string device, string? to, JsonElement data)
    {
        if (Find(device) is not var (talk, self) || talk.Who.Find(t => t.Id == to && t.Id != device) is not { } other) return;
        if (store.RoomFor(self.Member, talk.Room.Id) is null || store.RoomFor(other.Member, talk.Room.Id) is null) return;
        var now = Environment.TickCount64;
        if (now - self.Since > 10_000) (self.Since, self.Signals, self.Sounds) = (now, 0, 0);
        if (++self.Signals <= MostSignals) hub.Tell(other.Id, new { type = "voice", from = device, data });
    }

    /// <summary>바로 이어지지 않는 두 기기의 소리를 건네줌. 앞의 32글자는 받을 기기이고, 보낸 기기로 바꿔서 줌.</summary>
    public void Carry(string device, byte[] sound)
    {
        if (sound.Length is <= Head or > Head + LongestSound) return;
        var to = Encoding.ASCII.GetString(sound, 0, Head);
        lock (gate)
        {
            if (Find(device) is not var (talk, self) || talk.Who.Find(t => t.Id == to && t.Id != device) is null) return;
            var now = Environment.TickCount64;
            if (now - self.Since > 10_000) (self.Since, self.Signals, self.Sounds) = (now, 0, 0);
            if (++self.Sounds > MostSounds) return;
        }
        Encoding.ASCII.GetBytes(device, sound);
        hub.Play(to, sound);
    }
    const int Head = 32; // 기기 번호의 길이

    /// <summary>화면이 끊김. 인터넷이 잠깐 끊긴 것일 수 있으므로 조금 기다렸다가 뺌. 그동안 소리는 계속 오감.</summary>
    public void Gone(string device)
    {
        lock (gate)
        {
            if (Find(device) is not var (_, self)) return;
            self.Lost = true;
            After(Waits[1], () => Leave(device)); // 그사이 다시 들어왔으면 번호가 달라 아무 일도 안 함
        }
    }

    /// <summary>내보내졌거나 방에서 나간 사람을 바로 뺌.</summary>
    public void Sweep()
    {
        lock (gate)
            foreach (var (talk, self) in talks.Values.SelectMany(t => t.Who.Select(w => (t, w))).ToList())
                if (store.RoomFor(self.Member, talk.Room.Id) is null) Leave(self.Id);
    }

    void After(int wait, Action work) => _ = Task.Delay(wait).ContinueWith(_ => { lock (gate) work(); }, TaskScheduler.Default);
}
