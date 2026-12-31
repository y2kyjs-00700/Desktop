using System.Globalization;
using System.Net.WebSockets;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Moa;

/// <summary>
/// 이정표. 맥이 15분쯤 넘게 꺼져 있으면 클라우드가 주소를 거둬 가서 새 주소를 받게 됨. 전에 쓰던 주소를 여는 사람이 저절로 따라오도록
/// 지금 주소를 잠가서 공개 알림판(노스트르) 몇 곳에 적어 둠. 풀 열쇠는 들어와 있는 사람에게만 있고, 고쳐 적는 것은 이 맥만 할 수 있음.
/// </summary>
sealed class Signpost : IDisposable
{
    const int Kind = 31878; // 같은 사람이 다시 적으면 앞의 것을 갈아 끼우는 번호대(30000~39999)
    /// <summary>주소가 그대로여도 이만큼 지나면 다시 적음. 게시판이 오래된 것을 지울 수 있음.</summary>
    static readonly TimeSpan Fresh = TimeSpan.FromHours(12);

    /// <summary>시험할 때는 진짜 알림판에 적지 않음.</summary>
    public static readonly string[] Boards = Environment.GetEnvironmentVariable("MOA_BOARDS") is { } own ? own.Split(',', StringSplitOptions.RemoveEmptyEntries)
        : Environment.GetEnvironmentVariable("MOA_CLOUD") is not null ? []
        : ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net", "wss://nostr.mom", "wss://offchain.pub"];

    /// <param name="Secret">이 맥만 아는 서명 열쇠.</param>
    /// <param name="Key">주소를 잠그고 푸는 열쇠. 들어와 있는 사람이 나눠 가짐.</param>
    record Kept(string Secret, string Key);

    readonly Kept kept;
    readonly Func<string?> now;
    readonly Timer timer;
    readonly SemaphoreSlim one = new(1);
    readonly CancellationTokenSource quit = new();
    readonly Dictionary<string, (string Url, DateTimeOffset At)> told = [];

    /// <summary>이 맥이 적은 것임을 알아보는 이름.</summary>
    public string Sign { get; }
    public string Key => kept.Key;

    /// <param name="now">지금 밖에서 들어올 수 있는 주소. 이어져 있지 않으면 null.</param>
    public Signpost(string data, Func<string?> now)
    {
        this.now = now;
        var file = Path.Combine(data, "signpost.json");
        try { kept = JsonSerializer.Deserialize<Kept>(File.ReadAllText(file), Disk.Json)!; }
        catch (Exception e) when (e is JsonException or IOException) { }
        if (kept is not { Secret.Length: 64, Key.Length: > 0 })
        {
            kept = new(Convert.ToHexStringLower(Curve.NewSecret()), Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
            Disk.Replace(file, kept);
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        Sign = Convert.ToHexStringLower(Curve.Name(Convert.FromHexString(kept.Secret)));
        timer = new Timer(_ => _ = Tell(), null, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));
    }

    public void Dispose()
    {
        quit.Cancel();
        timer.Dispose();
    }

    /// <summary>주소가 달라졌으면 바로, 아니면 반나절마다 다시 적음. 못 적은 곳은 5분 뒤에 다시 함.</summary>
    public async Task Tell()
    {
        if (Boards.Length == 0 || now() is not { } url || !await one.WaitAsync(0)) return;
        try
        {
            var due = Boards.Where(b => !told.TryGetValue(b, out var last) || last.Url != url || last.At < DateTimeOffset.UtcNow - Fresh).ToList();
            if (due.Count == 0) return;
            var note = Note(url);
            foreach (var (board, done) in due.Zip(await Task.WhenAll(due.Select(b => Put(b, note)))))
                if (done) told[board] = (url, DateTimeOffset.UtcNow);
        }
        finally
        {
            one.Release();
        }
        if (now() is { } later && later != url) _ = Tell(); // 적는 사이에 또 바뀜
    }

    string Note(string url)
    {
        byte[] iv = RandomNumberGenerator.GetBytes(12), open = Encoding.UTF8.GetBytes(url), shut = new byte[open.Length], tag = new byte[16];
        using (var aes = new AesGcm(Convert.FromBase64String(kept.Key), 16)) aes.Encrypt(iv, open, shut, tag);
        var content = Convert.ToBase64String([.. iv, .. shut, .. tag]);
        var at = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        var id = Name(Sign, at, content);
        var sig = Curve.Sign(Convert.FromHexString(kept.Secret), id, RandomNumberGenerator.GetBytes(32));
        return $$"""["EVENT",{"id":"{{Convert.ToHexStringLower(id)}}","pubkey":"{{Sign}}","created_at":{{at}},"kind":{{Kind}},"tags":{{Tags}},"content":"{{content}}","sig":"{{Convert.ToHexStringLower(sig)}}"}]""";
    }

    /// <summary>다른 모아가 적어 둔 지금 주소를 찾음. 그 모아가 서명한 것만 믿음. 없으면 null.</summary>
    public static async Task<string?> Find(string[] boards, string sign, string key, CancellationToken stop)
    {
        using var late = CancellationTokenSource.CreateLinkedTokenSource(stop);
        late.CancelAfter(TimeSpan.FromSeconds(10));
        var found = await Task.WhenAll(boards.Select(b => Read(b, sign, late.Token)));
        foreach (var (_, content) in found.OfType<(long At, string Content)>().OrderByDescending(f => f.At))
            try
            {
                var all = Convert.FromBase64String(content);
                var url = new byte[all.Length - 28];
                using var aes = new AesGcm(Convert.FromBase64String(key), 16);
                aes.Decrypt(all.AsSpan(0, 12), all.AsSpan(12, url.Length), all.AsSpan(all.Length - 16), url);
                if (Uri.TryCreate(Encoding.UTF8.GetString(url), UriKind.Absolute, out var at) && (at.Scheme == "https" || at.IsLoopback)) return at.GetLeftPart(UriPartial.Authority);
            }
            catch (Exception e) when (e is CryptographicException or FormatException or OverflowException or ArgumentException) { }
        return null;
    }

    static async Task<(long At, string Content)?> Read(string board, string sign, CancellationToken stop)
    {
        try
        {
            using var socket = new ClientWebSocket();
            await socket.ConnectAsync(new Uri(board), stop);
            await socket.SendAsync(Encoding.UTF8.GetBytes($$"""["REQ","moa",{"authors":["{{sign}}"],"kinds":[{{Kind}}],"limit":1}]"""), WebSocketMessageType.Text, true, stop);
            var buffer = new byte[8192];
            for (var length = 0; length < buffer.Length;)
            {
                var got = await socket.ReceiveAsync(buffer.AsMemory(length), stop);
                if (got.MessageType == WebSocketMessageType.Close) return null;
                length += got.Count;
                if (!got.EndOfMessage) continue;
                using var said = JsonDocument.Parse(buffer.AsMemory(0, length));
                length = 0;
                var kind = said.RootElement[0].GetString();
                if (kind is "EOSE" or "CLOSED") return null;
                if (kind != "EVENT") continue;
                var note = said.RootElement[2];
                var (at, content) = (note.GetProperty("created_at").GetInt64(), note.GetProperty("content").GetString()!);
                return Curve.Signed(Convert.FromHexString(sign), Name(sign, at.ToString(CultureInfo.InvariantCulture), content), Convert.FromHexString(note.GetProperty("sig").GetString()!)) ? (at, content) : null;
            }
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException or JsonException or InvalidOperationException or FormatException or KeyNotFoundException or IndexOutOfRangeException or ArgumentException) { }
        return null;
    }

    const string Tags = """[["d","moa"]]""";
    /// <summary>쪽지의 이름. 적힌 것 전체를 줄인 값이라 한 글자라도 다르면 달라짐.</summary>
    static byte[] Name(string sign, string at, string content) => SHA256.HashData(Encoding.UTF8.GetBytes($"""[0,"{sign}",{at},{Kind},{Tags},"{content}"]"""));

    async Task<bool> Put(string board, string note)
    {
        using var late = CancellationTokenSource.CreateLinkedTokenSource(quit.Token);
        late.CancelAfter(TimeSpan.FromSeconds(12));
        try
        {
            using var socket = new ClientWebSocket();
            await socket.ConnectAsync(new Uri(board), late.Token);
            await socket.SendAsync(Encoding.UTF8.GetBytes(note), WebSocketMessageType.Text, true, late.Token);
            var buffer = new byte[8192];
            for (var length = 0; length < buffer.Length;)
            {
                var got = await socket.ReceiveAsync(buffer.AsMemory(length), late.Token);
                if (got.MessageType == WebSocketMessageType.Close) return false;
                length += got.Count;
                if (!got.EndOfMessage) continue;
                using var said = JsonDocument.Parse(buffer.AsMemory(0, length));
                if (said.RootElement[0].GetString() == "OK") return said.RootElement[2].GetBoolean();
                length = 0; // 인사말 같은 것은 넘김
            }
            return false;
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException or JsonException or InvalidOperationException) { return false; }
    }
}

/// <summary>알림판이 쓰는 서명(secp256k1 위의 BIP340). 닷넷에 없어서 여기서 함. 하루에 몇 번만 쓰므로 느려도 됨.</summary>
static class Curve
{
    static readonly BigInteger P = Hex("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F"), N = Hex("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
    static readonly (BigInteger X, BigInteger Y) G = (Hex("79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798"), Hex("483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8"));

    static BigInteger Hex(string hex) => Number(Convert.FromHexString(hex));
    static BigInteger Number(ReadOnlySpan<byte> bytes) => new(bytes, isUnsigned: true, isBigEndian: true);
    static byte[] Bytes(BigInteger value)
    {
        var all = new byte[32];
        var some = value.ToByteArray(isUnsigned: true, isBigEndian: true);
        some.CopyTo(all, 32 - some.Length);
        return all;
    }
    static BigInteger Mod(BigInteger a, BigInteger m) => (a % m + m) % m;

    static (BigInteger X, BigInteger Y)? Add((BigInteger X, BigInteger Y)? a, (BigInteger X, BigInteger Y)? b)
    {
        if (a is not var (x, y)) return b;
        if (b is not var (u, v)) return a;
        if (x == u && y != v) return null;
        var slope = x == u ? Mod(3 * x * x * BigInteger.ModPow(2 * y, P - 2, P), P) : Mod((v - y) * BigInteger.ModPow(Mod(u - x, P), P - 2, P), P);
        var w = Mod(slope * slope - x - u, P);
        return (w, Mod(slope * (x - w) - y, P));
    }

    static (BigInteger X, BigInteger Y) Times(BigInteger k) => Times(k, G)!.Value;
    static (BigInteger X, BigInteger Y)? Times(BigInteger k, (BigInteger X, BigInteger Y) point)
    {
        (BigInteger, BigInteger)? sum = null, step = point;
        for (; k > 0; k >>= 1)
        {
            if (!k.IsEven) sum = Add(sum, step);
            step = Add(step, step);
        }
        return sum;
    }

    static byte[] Tagged(string tag, params byte[][] parts)
    {
        var name = SHA256.HashData(Encoding.UTF8.GetBytes(tag));
        return SHA256.HashData([.. name, .. name, .. parts.SelectMany(p => p)]);
    }

    /// <summary>그 이름이 서명한 것이 맞는지.</summary>
    public static bool Signed(byte[] name, byte[] message, byte[] sign)
    {
        if (name.Length != 32 || sign.Length != 64) return false;
        BigInteger x = Number(name), r = Number(sign.AsSpan(0, 32)), s = Number(sign.AsSpan(32));
        if (x >= P || r >= P || s >= N) return false;
        var square = Mod(x * x * x + 7, P);
        var y = BigInteger.ModPow(square, (P + 1) / 4, P);
        if (Mod(y * y, P) != square) return false;
        var e = Mod(Number(Tagged("BIP0340/challenge", Bytes(r), name, message)), N);
        return Add(Times(s, G), Times(N - e, (x, y.IsEven ? y : P - y))) is var (u, v) && v.IsEven && u == r;
    }

    public static byte[] NewSecret()
    {
        while (true)
            if (RandomNumberGenerator.GetBytes(32) is var secret && Number(secret) is var k && k > 0 && k < N) return secret;
    }

    public static byte[] Name(byte[] secret) => Bytes(Times(Number(secret)).X);

    public static byte[] Sign(byte[] secret, byte[] message, byte[] random)
    {
        var d = Number(secret);
        var me = Times(d);
        if (!me.Y.IsEven) d = N - d;
        var mask = Tagged("BIP0340/aux", random);
        var mixed = Bytes(d).Select((b, i) => (byte)(b ^ mask[i])).ToArray();
        var k = Mod(Number(Tagged("BIP0340/nonce", mixed, Bytes(me.X), message)), N);
        var r = Times(k);
        if (!r.Y.IsEven) k = N - k;
        var e = Mod(Number(Tagged("BIP0340/challenge", Bytes(r.X), Bytes(me.X), message)), N);
        return [.. Bytes(r.X), .. Bytes(Mod(k + e * d, N))];
    }
}
