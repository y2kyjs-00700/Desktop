using System.Buffers.Binary;
using System.Buffers.Text;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Moa;

/// <summary>아이폰 한 대의 벨. 애플이 그 아이폰에 내준 주소와, 그 아이폰만 풀 수 있게 잠그는 열쇠.</summary>
/// <param name="Site">그 아이폰의 모아 앱이 처음 담긴 주소. 알림을 누르면 이리로 열림.</param>
/// <param name="Quiet">그 아이폰에서 알림을 꺼 둔 방.</param>
record Bell(string Endpoint, string Key, string Auth, string Site, string[]? Quiet = null);

/// <summary>
/// 모아를 닫아 둔 아이폰에도 전화와 새 메시지를 알림. 애플의 웹 알림(Web Push)을 쓰므로 가입도 돈도 필요 없음.
/// 내용은 그 아이폰만 풀 수 있게 잠가서(RFC 8291) 보내므로 애플도 읽지 못함.
/// </summary>
sealed class Push : IDisposable
{
    /// <summary>시험할 때는 애플 대신 이 주소로 보냄.</summary>
    static readonly string? Pretend = Environment.GetEnvironmentVariable("MOA_PUSH");

    record Kept(string Secret);

    readonly Store store;
    readonly Hub hub;
    readonly ECDsa sign;
    readonly HttpClient web = new(new SocketsHttpHandler { AllowAutoRedirect = false, ConnectTimeout = TimeSpan.FromSeconds(10), PooledConnectionLifetime = TimeSpan.FromMinutes(10) }) { Timeout = TimeSpan.FromSeconds(20) };
    readonly CancellationTokenSource quit = new();
    readonly Lock gate = new();
    (string Text, string For, DateTimeOffset Until) pass;

    /// <summary>이 모아가 보낸 알림임을 아이폰이 알아보는 열쇠.</summary>
    public string Key { get; }

    public Push(string data, Store store, Hub hub)
    {
        (this.store, this.hub) = (store, hub);
        var file = Path.Combine(data, "push.json");
        sign = ECDsa.Create();
        try { sign.ImportPkcs8PrivateKey(Convert.FromBase64String(JsonSerializer.Deserialize<Kept>(File.ReadAllText(file), Disk.Json)!.Secret), out _); }
        catch (Exception e) when (e is JsonException or IOException or FormatException or CryptographicException or NullReferenceException or ArgumentNullException)
        {
            sign.GenerateKey(ECCurve.NamedCurves.nistP256);
            Disk.Replace(file, new Kept(Convert.ToBase64String(sign.ExportPkcs8PrivateKey())));
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        Key = Base64Url.EncodeToString(Raw(sign.ExportParameters(false).Q));
    }

    public void Dispose()
    {
        quit.Cancel();
        web.Dispose();
        sign.Dispose();
    }

    /// <summary>애플이 내준 주소만 받음. 아무 주소나 받으면 이 맥이 엉뚱한 곳에 말을 걸게 됨.</summary>
    public static Bell Check(Bell? bell)
    {
        var fits = bell is { Endpoint.Length: <= 1000, Site.Length: <= 300 } && Uri.TryCreate(bell.Endpoint, UriKind.Absolute, out var at)
            && (at is { Scheme: "https", IsDefaultPort: true } && at.Host.EndsWith(".push.apple.com", StringComparison.Ordinal) || Pretend is not null && bell.Endpoint.StartsWith(Pretend, StringComparison.Ordinal))
            && Uri.TryCreate(bell.Site, UriKind.Absolute, out var site) && site.GetLeftPart(UriPartial.Authority) == bell.Site && (site.Scheme == "https" || site.IsLoopback);
        try
        {
            if (fits && Base64Url.DecodeFromChars(bell!.Key) is { Length: 65 } key && key[0] == 4 && Base64Url.DecodeFromChars(bell.Auth).Length == 16)
            {
                using var _ = Theirs(key);
                return bell with { Quiet = [.. (bell.Quiet ?? []).Where(r => r.Length <= 40).Take(200)] };
            }
        }
        catch (Exception e) when (e is FormatException or CryptographicException) { }
        throw new Refused("이 아이폰의 알림 주소를 알아볼 수 없습니다.");
    }

    // ── 알릴 것 ──

    static readonly (string Word, string[] Tails)[] Words = [("사진", ["png", "jpg", "jpeg", "gif", "webp", "heic", "svg", "bmp", "tiff"]), ("영상", ["mp4", "mov", "m4v", "webm", "avi", "mkv"]), ("소리", ["mp3", "m4a", "wav", "aac", "flac", "weba", "ogg"])];
    static string Word(string name) => name.StartsWith("음성 ", StringComparison.Ordinal) ? "음성 메시지" : Words.FirstOrDefault(w => w.Tails.Contains(Path.GetExtension(name).TrimStart('.').ToLowerInvariant())).Word ?? name;

    public void Message(View m)
    {
        if (m.Note) return;
        foreach (var member in (store.Audience(m.Room) ?? store.Members().Select(p => p.Id)).Where(id => id != m.From))
            if (store.RoomFor(member, m.Room) is { } room)
                Send(member, room.Id, room.Direct ? m.Name : $"{m.Name} ({room.Name})", m.Text is { Length: > 0 } text ? text : m.Media is { } media ? Word(media.Name) : "새 메시지", $"m{room.Id}", TimeSpan.FromDays(1));
    }

    /// <summary>새 소식이나 새 공지를 모두에게. 쓰거나 공지로 올린 사람은 뺌.</summary>
    public void Posted(News post, string by)
    {
        var people = store.Members();
        var name = NameOf(people, post.From, post.Name);
        foreach (var member in people.Where(m => m.Id != by))
            Send(member.Id, NewsRoom(post.N), post.Pinned ? $"공지 · {name}" : post.Meet is not null ? $"새 모임 · {name}" : post.Dues is not null ? $"회비 · {name}" : post.Poll is not null ? $"새 투표 · {name}" : $"새 소식 · {name}",
                post.Meet is { } meet ? $"{post.Title} ({Day(meet.At)})" : post.Dues is { } dues ? $"{post.Title} ({dues.Amount:N0}원)" : post.Title, $"n{post.N}", TimeSpan.FromDays(3));
    }

    /// <summary>댓글은 그 글을 쓴 사람과 먼저 댓글을 단 사람에게만. 모두에게 보내면 너무 자주 울림.</summary>
    public void Commented(News post, Comment said)
    {
        foreach (var member in (post.Comments ?? []).Select(c => c.From).Prepend(post.From).Distinct().Where(id => id != said.From))
            Send(member, NewsRoom(post.N), $"{NameOf(store.Members(), said.From, said.Name)} · 댓글", $"{post.Title}: {said.Text}", $"n{post.N}", TimeSpan.FromDays(1));
    }

    /// <summary>글에 적힌 이름은 쓸 때의 것이라, 그 뒤 이름을 바꿨으면 지금 이름을 씀(소식 화면과 같게).</summary>
    static string NameOf(List<Member> people, string id, string written) => people.Find(m => m.Id == id)?.Name ?? written;

    /// <summary>모임 때를 짧게. 모임 사람들은 주인의 맥과 같은 곳에 있으므로 맥의 시간대로 적음.</summary>
    static string Day(DateTimeOffset at)
    {
        var local = at.ToLocalTime();
        return $"{local.Month}월 {local.Day}일 ({"일월화수목금토"[(int)local.DayOfWeek]}) {local:HH:mm}";
    }

    /// <summary>알림을 누르면 화면이 대화방 대신 이 글을 엶(ui/main.js의 openFromNotice).</summary>
    static string NewsRoom(long n) => $"board:{n}";

    /// <summary>전화가 울리는 동안 몇 번 되풀이해 알리고, 끝내 받지 않았으면 그렇다고 적어 줌.</summary>
    /// <param name="how">울리는 중이면 true, 받았으면 false, 받지 않고 끝났으면 null.</param>
    public void Call(Room room, string from, string to, TimeSpan every, Func<bool?> how) => _ = Task.Run(async () =>
    {
        if (store.Members().Find(m => m.Id == from) is not { } who) return;
        try
        {
            for (; how() == true; await Task.Delay(every, quit.Token)) Send(to, room.Id, who.Name, "전화가 왔습니다", $"c{room.Id}", every * 2);
            if (how() is null) Send(to, room.Id, who.Name, "받지 않은 전화", $"c{room.Id}", TimeSpan.FromDays(1));
        }
        catch (OperationCanceledException) { }
    });

    /// <summary>이메일로 들어오려는 사람이 있음을 주인에게.</summary>
    public void Knock(string name)
    {
        foreach (var owner in store.Members().Where(m => m.Owner)) Send(owner.Id, "", $"{name} 님이 들어오려고 합니다", "모아를 열어 들일지 골라 주세요.", "knock", TimeSpan.FromMinutes(10));
    }

    /// <summary>그 사람의 아이폰마다 보냄. 지금 모아를 보고 있는 아이폰은 뺌.</summary>
    void Send(string member, string room, string title, string body, string tag, TimeSpan life)
    {
        foreach (var (login, bell) in store.Bells(member))
        {
            if (hub.Shown(login) || bell.Quiet?.Contains(room) == true) continue;
            var said = JsonSerializer.SerializeToUtf8Bytes(new
            {
                web_push = 8030, // 아이폰이 화면을 깨우지 않고 바로 띄우는 꼴. 예전 아이폰에서는 sw.js가 같은 것을 읽어 띄움
                notification = new { title = Cut(title, 80), body = Cut(body, 300), lang = "ko", dir = "auto", tag, navigate = $"{bell.Site}/#room={room}", silent = false, app_badge = $"{store.Unread(member, bell.Quiet)}" },
            });
            _ = Task.Run(() => Post(bell, said, tag, life));
        }
    }
    static string Cut(string text, int most) => text.Length <= most ? text : string.Concat(text.AsSpan(0, char.IsHighSurrogate(text[most - 1]) ? most - 1 : most), "…");

    async Task Post(Bell bell, byte[] said, string tag, TimeSpan life)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, bell.Endpoint) { Content = new ByteArrayContent(Shut(said, Base64Url.DecodeFromChars(bell.Key), Base64Url.DecodeFromChars(bell.Auth))) };
            request.Content.Headers.ContentType = new("application/octet-stream");
            request.Content.Headers.ContentEncoding.Add("aes128gcm");
            request.Headers.TryAddWithoutValidation("TTL", ((int)life.TotalSeconds).ToString(CultureInfo.InvariantCulture));
            request.Headers.TryAddWithoutValidation("Urgency", "high");
            if (tag[0] == 'c') request.Headers.TryAddWithoutValidation("Topic", tag); // 꺼져 있던 아이폰에 같은 전화가 여러 번 쌓이지 않게
            request.Headers.TryAddWithoutValidation("Authorization", $"vapid t={Pass(new Uri(bell.Endpoint).GetLeftPart(UriPartial.Authority))}, k={Key}");
            using var got = await web.SendAsync(request, quit.Token);
            if (got.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Gone) store.DropBell(bell.Endpoint); // 앱을 지웠거나 알림을 끔
            else if (!got.IsSuccessStatusCode) Console.Error.WriteLine($"아이폰에 알리지 못함: {(int)got.StatusCode} {await got.Content.ReadAsStringAsync(quit.Token)}");
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or ObjectDisposedException or CryptographicException) { if (!quit.IsCancellationRequested) Console.Error.WriteLine($"아이폰에 알리지 못함: {e.Message}"); }
    }

    /// <summary>애플에 보이는 신분증(VAPID). 자주 새로 만들면 거절하므로 반나절씩 씀.</summary>
    string Pass(string site)
    {
        lock (gate)
        {
            var now = DateTimeOffset.UtcNow;
            if (pass.For == site && pass.Until > now) return pass.Text;
            static string Part(object value) => Base64Url.EncodeToString(JsonSerializer.SerializeToUtf8Bytes(value));
            var text = $"{Part(new { typ = "JWT", alg = "ES256" })}.{Part(new { aud = site, exp = now.AddHours(20).ToUnixTimeSeconds(), sub = "mailto:moa@example.com" })}"; // 주인의 이메일은 적지 않음
            pass = ($"{text}.{Base64Url.EncodeToString(sign.SignData(Encoding.ASCII.GetBytes(text), HashAlgorithmName.SHA256))}", site, now.AddHours(10));
            return pass.Text;
        }
    }

    // ── 잠그기 (RFC 8291, RFC 8188) ──

    static byte[] Raw(ECPoint q) => [4, .. q.X!, .. q.Y!];
    static ECDiffieHellman Theirs(byte[] raw) => ECDiffieHellman.Create(new ECParameters { Curve = ECCurve.NamedCurves.nistP256, Q = new() { X = raw[1..33], Y = raw[33..65] } });

    static byte[] Shut(byte[] open, byte[] theirs, byte[] auth)
    {
        using var mine = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        using var their = Theirs(theirs);
        byte[] ours = Raw(mine.ExportParameters(false).Q), salt = RandomNumberGenerator.GetBytes(16);
        var both = HKDF.DeriveKey(HashAlgorithmName.SHA256, mine.DeriveRawSecretAgreement(their.PublicKey), 32, auth, [.. "WebPush: info\0"u8, .. theirs, .. ours]);
        byte[] key = HKDF.DeriveKey(HashAlgorithmName.SHA256, both, 16, salt, "Content-Encoding: aes128gcm\0"u8.ToArray()), nonce = HKDF.DeriveKey(HashAlgorithmName.SHA256, both, 12, salt, "Content-Encoding: nonce\0"u8.ToArray());
        byte[] all = [.. open, 2], shut = new byte[all.Length], tag = new byte[16], size = new byte[4];
        using (var aes = new AesGcm(key, 16)) aes.Encrypt(nonce, all, shut, tag);
        BinaryPrimitives.WriteInt32BigEndian(size, 4096);
        return [.. salt, .. size, 65, .. ours, .. shut, .. tag];
    }
}
