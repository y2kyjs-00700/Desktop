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

    // Life: 두드린 것이 살아 있는 동안. 주인이 알림을 보고 와서 들일 만큼은 되고, 잊은 것이 쌓이지는 않게. Rest: 돌려보낸 사람이 다시 두드리기까지.
    static readonly TimeSpan Life = TimeSpan.FromMinutes(10), Rest = TimeSpan.FromMinutes(1);
    const int Most = 3;
    readonly Lock gate = new();
    readonly List<Knock> knocks = [];
    readonly HashSet<string> telling = []; // 곧 알리기로 한 이메일
    readonly Dictionary<string, (DateTimeOffset At, int Count)> told = []; // 이메일마다 마지막으로 알린 때와 알린 횟수

    void Clean() => knocks.RemoveAll(k => k.At + Life < DateTimeOffset.UtcNow);

    /// <param name="was">같은 화면이 앞서 물은 것의 번호표. 그 화면만 알고, 있으면 새 물음으로 갈음함.</param>
    public (string Id, int Number) Add(string? email, string? was)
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
            if (knocks.Exists(k => k.Email == knock.Email && k.No is { } no && no + Rest > DateTimeOffset.UtcNow)) throw Refused.NotAllowed("모아 주인이 방금 돌려보냈습니다. 1분 뒤에 다시 물어볼 수 있습니다.");
            // 이메일만 아는 남이 되풀이해 물어도 먼저 물은 사람의 것을 지우지 않음.
            // 넘치면 가장 나중 것을 새것으로 갈음해, 먼저 물은 사람과 방금 물은 사람이 모두 보이게 함.
            knocks.RemoveAll(k => k.Id == was && k.Email == knock.Email && k.Code is null);
            if (knocks.Count(k => k.Email == knock.Email && k is { Code: null, No: null }) >= Most)
                knocks.Remove(knocks.FindLast(k => k.Email == knock.Email && k is { Code: null, No: null })!);
            knocks.Add(knock);
            // 주인에게는 처음 몇 번만 바로 알리고, 그 뒤로는 모아서 점점 뜸하게 알림. 번호표를 붙여 갈음한 것도 셈.
            var count = told.TryGetValue(knock.Email, out var last) && last.At + Life > DateTimeOffset.UtcNow ? last.Count : 0;
            if (count >= Most)
            {
                if (telling.Add(knock.Email)) _ = Tell(knock, TimeSpan.FromSeconds(5 << Math.Min(count - Most, 5)));
                return (knock.Id, knock.Number);
            }
            told[knock.Email] = (DateTimeOffset.UtcNow, count + 1);
        }
        changed(knock.Name);
        return (knock.Id, knock.Number);
    }

    /// <summary>되풀이해 묻는 것은 모아서 한 번에 알림.</summary>
    async Task Tell(Knock knock, TimeSpan after)
    {
        await Task.Delay(after);
        lock (gate)
        {
            telling.Remove(knock.Email);
            Clean();
            if (!knocks.Exists(k => k.Email == knock.Email && k is { Code: null, No: null })) return; // 그사이 주인이 답했음
            told[knock.Email] = (DateTimeOffset.UtcNow, told.GetValueOrDefault(knock.Email).Count + 1);
        }
        changed(knock.Name);
    }

    /// <summary>들였으면 한 번 쓰는 초대 코드. 아직이면 null.</summary>
    public string? Answer(string id)
    {
        lock (gate)
        {
            Clean();
            if (knocks.Find(k => k.Id == id) is not { } knock) return null;
            if (knock.No is not null) throw Refused.NotAllowed("모아 주인이 들이지 않았습니다.");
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
            var knock = knocks.Find(k => k.Key == key && k is { Code: null, No: null }) ?? throw Refused.Missing("이미 지나간 물음입니다.");
            if (yes)
            {
                knock.Code = store.NewInvite(owner: false, Life, email: knock.Email);
                knocks.RemoveAll(k => k != knock && k.Email == knock.Email); // 들였으니 나머지 물음은 더 볼 것이 없음
            }
            else knock.No = DateTimeOffset.UtcNow;
            return knock.Name;
        }
    }
}
