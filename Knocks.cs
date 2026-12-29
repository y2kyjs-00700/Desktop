using System.Security.Cryptography;

namespace Moa;

/// <summary>
/// 이메일로 다시 들어오기. 쓰던 이메일을 적으면 주인 화면에 묻고, 주인이 들이면 그 화면이 바로 들어옴.
/// 양쪽에 같은 번호가 보여서, 주인이 엉뚱한 사람을 들이지 않게 함.
/// </summary>
sealed class Knocks(Store store, Action<string> changed)
{
    sealed class Knock
    {
        public required string Id { get; init; } // 두드린 화면만 아는 것
        public required string Key { get; init; } // 주인 화면에 주는 것
        public required string Email { get; init; }
        public required string Name { get; init; }
        public required int Number { get; init; }
        public DateTimeOffset At { get; } = DateTimeOffset.UtcNow;
        public string? Code { get; set; }
        public DateTimeOffset? No { get; set; } // 돌려보낸 때
    }

    static readonly TimeSpan Life = TimeSpan.FromMinutes(10), Rest = TimeSpan.FromMinutes(1);
    readonly Lock gate = new();
    readonly List<Knock> knocks = [];

    void Clean() => knocks.RemoveAll(k => k.At + Life < DateTimeOffset.UtcNow);

    public (string Id, int Number) Add(string? email)
    {
        var name = store.Known(email); // 이메일 꼴이 아니면 여기서 거절
        var knock = new Knock
        {
            Id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24)), Key = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6)),
            Email = email!.Trim().ToLowerInvariant(), Name = name ?? "", Number = RandomNumberGenerator.GetInt32(1000, 10000),
        };
        if (name is null) return (knock.Id, knock.Number); // 모르는 이메일. 티를 내지 않고 기다리게만 하고, 적어 두지도 않음
        lock (gate)
        {
            Clean();
            // 방금 돌려보낸 이메일로는 잠깐 다시 묻지 않고, 그렇다고 바로 알려 줌.
            if (knocks.Exists(k => k.Email == knock.Email && k.No is { } no && no + Rest > DateTimeOffset.UtcNow)) throw new Refused(403, "모아 주인이 방금 돌려보냈습니다. 1분 뒤에 다시 물어볼 수 있습니다.");
            knocks.RemoveAll(k => k.Email == knock.Email);
            knocks.Add(knock);
        }
        changed(knock.Name);
        return (knock.Id, knock.Number);
    }

    /// <summary>들였으면 한 번 쓰는 초대 코드. 아직이면 null.</summary>
    public string? Answer(string id)
    {
        lock (gate)
        {
            Clean();
            if (knocks.Find(k => k.Id == id) is not { } knock) return null;
            if (knock.No is not null) throw new Refused(403, "모아 주인이 들이지 않았습니다.");
            if (knock.Code is not null) knocks.Remove(knock);
            return knock.Code;
        }
    }

    public List<(string Key, string Name, string Email, int Number)> Waiting()
    {
        lock (gate)
        {
            Clean();
            return [.. knocks.Where(k => k is { Code: null, No: null }).Select(k => (k.Key, k.Name, k.Email, k.Number))];
        }
    }

    public string Decide(string key, bool yes)
    {
        lock (gate)
        {
            Clean();
            var knock = knocks.Find(k => k.Key == key && k is { Code: null, No: null }) ?? throw new Refused(404, "이미 지나간 물음입니다.");
            if (yes) knock.Code = store.NewInvite(owner: false, Life, email: knock.Email);
            else knock.No = DateTimeOffset.UtcNow;
            return knock.Name;
        }
    }
}
