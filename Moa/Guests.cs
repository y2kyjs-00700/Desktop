using System.Net;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http.Extensions;

namespace Moa;

/// <summary>다른 사람의 모아 하나. 주소가 바뀌면 Boards, Sign, Key로 새 주소를 찾음.</summary>
sealed record Place(string Id, string Url, int Port, string? Name = null, string[]? Boards = null, string? Sign = null, string? Key = null);

/// <summary>이 컴퓨터의 모아로 들어가 있는 다른 사람의 모아들.</summary>
/// <param name="ours">내 모아가 지금 밖에서 쓰는 주소.</param>
sealed partial class Guests(string data, Func<string?> ours) : IAsyncDisposable
{
    readonly string file = Path.Combine(data, "guests.json");
    readonly SemaphoreSlim one = new(1);
    readonly Dictionary<string, Visit> open = [];

    /// <summary>들어간 곳이나 이름이 바뀌었을 때 부름.</summary>
    public Action Changed { get; set; } = () => { };

    public IReadOnlyList<Place> All { get { lock (open) return [.. open.Values.Select(v => v.Place)]; } }

    /// <summary>전에 들어간 곳들을 다시 켬.</summary>
    public async Task Start()
    {
        List<Place> kept = [];
        try { kept = JsonSerializer.Deserialize<List<Place>>(await File.ReadAllTextAsync(file), Disk.Json) ?? []; }
        catch (Exception e) when (e is JsonException or IOException) { }
        foreach (var place in kept.Where(p => p is { Id.Length: 8, Url.Length: > 0 })) await Add(place);
    }

    [GeneratedRegex(@"\b(?:https?|moa)://[^\s<>""']+", RegexOptions.IgnoreCase)]
    private static partial Regex Address();

    /// <summary>받은 주소로 들어감. 편지를 통째로 붙여 넣어도 그 안의 주소를 찾음.</summary>
    /// <returns>창에 띄울 주소.</returns>
    public async Task<(Place Place, string Url)> Enter(string? said)
    {
        var found = Address().Match(said ?? "").Value;
        if (found.StartsWith("moa:", StringComparison.OrdinalIgnoreCase)) found = "https:" + found[4..];
        if (!Uri.TryCreate(found, UriKind.Absolute, out var url) || url.Scheme != "https" && !url.IsLoopback) throw new Refused("초대받은 주소를 그대로 붙여 넣어 주세요. https로 시작합니다.");
        var site = url.GetLeftPart(UriPartial.Authority);
        if (ours() is { } mine && new Uri(mine).Authority == url.Authority) throw new Refused("내 모아의 주소입니다. 부를 사람에게 보내 주세요.");
        await one.WaitAsync();
        try
        {
            var place = All.FirstOrDefault(p => p.Url == site);
            if (place is null)
            {
                if (!await Visit.Reaches(site)) throw new Refused(HttpStatusCode.BadGateway, "그 모아에 닿지 않습니다. 그 사람의 컴퓨터에서 모아가 켜져 있는지 물어보고 다시 해 주세요.");
                place = await Add(new(Guid.NewGuid().ToString("N")[..8], site, 0));
                Save();
            }
            var code = JoinCode().Match(url.Fragment).Value;
            return (place, $"http://localhost:{place.Port}/{code}");
        }
        finally { one.Release(); }
    }
    [GeneratedRegex("^#join=[0-9a-f]+$")]
    private static partial Regex JoinCode();

    /// <summary>이 컴퓨터에서 그 모아를 지움. 그 사람의 모아에 남은 내 이름과 대화는 그대로임.</summary>
    public async Task Forget(string id)
    {
        Visit? gone;
        lock (open) if (!open.Remove(id, out gone)) return;
        Save();
        await gone.DisposeAsync();
    }

    async Task<Place> Add(Place place)
    {
        var visit = await Visit.Open(place, (was, now) =>
        {
            Save();
            if (was.Sign is null && now.Sign is not null && All.FirstOrDefault(p => p.Id != now.Id && p.Sign == now.Sign) is { } twin) _ = Merge(twin, now);
            if (was.Name != now.Name) Changed();
        });
        lock (open) open[place.Id] = visit;
        return visit.Place;
    }

    /// <summary>
    /// 새 주소로 다시 초대받아 같은 모아에 두 번 들어갔으면 앞의 것을 치움. 서명 이름은 그 모아에 들어간 사람이면 누구나 알아 흉내 낼 수 있으므로,
    /// 앞의 모아가 알림판에 서명해 적은 지금 주소가 새로 들어간 그 주소일 때만 같은 모아로 봄.
    /// </summary>
    async Task Merge(Place was, Place now)
    {
        if (was is not { Boards: { } boards, Sign: { } sign, Key: { } key }) return;
        for (var i = 0; i < 3; i++)
        {
            if (i > 0) await Task.Delay(TimeSpan.FromSeconds(10)); // 갓 바뀐 주소는 아직 안 적혀 있을 수 있음
            if (await Signpost.Find(boards, sign, key, CancellationToken.None) != now.Url) continue;
            await Forget(was.Id);
            Changed();
            return;
        }
    }

    void Save()
    {
        lock (open)
        {
            Disk.Replace(file, open.Values.Select(v => v.Place).ToList());
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
    }

    public async ValueTask DisposeAsync()
    {
        List<Visit> all;
        lock (open) { all = [.. open.Values]; open.Clear(); }
        await Task.WhenAll(all.Select(v => v.DisposeAsync().AsTask()));
    }
}

/// <summary>
/// 다른 사람의 모아 하나를 이 컴퓨터의 주소(localhost)로 보여 줌. 화면은 이 컴퓨터의 것을 쓰고 /api만 그 사람의 컴퓨터로 건넴.
/// 그쪽에서 무엇을 보내도 이 컴퓨터의 창에서 돌지 않게, 받은 것의 종류와 머리글은 골라서 넘김.
/// </summary>
sealed class Visit : IAsyncDisposable
{
    static readonly HttpMessageInvoker Web = new(new SocketsHttpHandler
    {
        UseCookies = false, AllowAutoRedirect = false, ConnectTimeout = TimeSpan.FromSeconds(10), PooledConnectionIdleTimeout = TimeSpan.FromSeconds(60), PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
    static readonly string[] Asked = ["Accept", "Accept-Encoding", "Range", "If-Range", "If-Match", "If-None-Match", "If-Modified-Since", "Content-Type", "Content-Length", "Content-Disposition"];
    static readonly string[] Given = ["Content-Type", "Content-Length", "Content-Encoding", "Content-Disposition", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"];

    readonly WebApplication app;
    readonly Action<Place, Place> changed;
    readonly SemaphoreSlim looking = new(1);
    long lookAt;
    int tries;
    public Place Place { get; private set; }

    Visit(Place place, WebApplication app, Action<Place, Place> changed) => (Place, this.app, this.changed) = (place, app, changed);

    public static async Task<Visit> Open(Place place, Action<Place, Place> changed)
    {
        for (var port = place.Port is > 0 ? place.Port : 5200; ; port = port is >= 5200 and < 5300 ? port + 1 : 5200)
        {
            var builder = WebApplication.CreateSlimBuilder();
            builder.Logging.SetMinimumLevel(LogLevel.Critical);
            builder.WebHost.ConfigureKestrel(k =>
            {
                k.AddServerHeader = false;
                k.Limits.MaxRequestBodySize = null; // 크기는 그쪽이 정함
                k.Limits.MaxRequestLineSize = 64 << 10;
                k.ListenLocalhost(port);
            });
            var app = builder.Build();
            var visit = new Visit(place with { Port = port }, app, changed);
            app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = Hub.Poke, KeepAliveTimeout = Hub.Poke });
            app.Use(App.Dress);
            App.MapScreens(app, visiting: true);
            app.Map("/api/{**rest}", visit.Pass);
            try
            {
                await app.StartAsync();
                return visit;
            }
            catch (IOException) when (port != 5300) { await app.DisposeAsync(); } // 다른 프로그램이 쓰는 번호
        }
    }

    public static async Task<bool> Reaches(string site)
    {
        using var late = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{site}/api/state") { Headers = { { "User-Agent", Devices.Agent } } };
            using var got = await Web.SendAsync(request, late.Token);
            return got.StatusCode == HttpStatusCode.Unauthorized && got.Content.Headers.ContentType?.MediaType == "application/json"; // 들어오지 않은 사람에게 모아가 하는 대답
        }
        catch (Exception e) when (e is HttpRequestException or IOException or OperationCanceledException) { return false; }
    }

    string Login => $"moa-{Place.Id}"; // 로그인은 포트가 달라도 함께 쓰이므로 이름을 따로 둠

    async Task Pass(HttpContext c)
    {
        if (!App.SameOrigin(c.Request)) { c.Response.StatusCode = StatusCodes.Status403Forbidden; return; }
        try
        {
            if (c.WebSockets.IsWebSocketRequest) await Socket(c);
            else await Send(c);
        }
        catch (Exception e) when (e is HttpRequestException or IOException or WebSocketException or OperationCanceledException)
        {
            if (c.Response.HasStarted) c.Abort();
            else if (!c.RequestAborted.IsCancellationRequested) await Away(c);
        }
    }

    Task Away(HttpContext c)
    {
        _ = Look();
        c.Response.Clear();
        c.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        return c.Response.WriteAsJsonAsync(new { error = $"{(Place.Name is { } name ? $"{name} 님" : "그 사람")}의 컴퓨터에 닿지 않습니다. 켜지면 저절로 이어집니다." });
    }

    async Task Send(HttpContext c)
    {
        var path = c.Request.Path.Value ?? "";
        var learn = path is "/api/state" or "/api/way";
        using var request = new HttpRequestMessage(new(c.Request.Method), Place.Url + c.Request.GetEncodedPathAndQuery());
        if (c.Request.ContentLength > 0 || c.Request.Headers.TransferEncoding.Count > 0) request.Content = new StreamContent(c.Request.Body);
        foreach (var name in Asked)
            if (c.Request.Headers[name] is { Count: > 0 } values && !(learn && name == "Accept-Encoding") && !request.Headers.TryAddWithoutValidation(name, (IEnumerable<string?>)values))
                request.Content?.Headers.TryAddWithoutValidation(name, (IEnumerable<string?>)values);
        request.Headers.TryAddWithoutValidation("Origin", Place.Url);
        request.Headers.TryAddWithoutValidation("User-Agent", Devices.Agent);
        if (c.Request.Cookies[Login] is { } login) request.Headers.TryAddWithoutValidation("Cookie", $"{App.Cookie}={login}");

        using var response = await Web.SendAsync(request, c.RequestAborted);
        var type = response.Content.Headers.ContentType?.MediaType ?? "";
        if ((int)response.StatusCode > 500) _ = Look();
        else tries = 0;
        if ((int)response.StatusCode >= 500 && type != "application/json") { await Away(c); return; } // 그쪽이 꺼져 있어 클라우드가 대신 한 대답
        c.Response.StatusCode = (int)response.StatusCode;
        foreach (var (name, values) in response.Headers.Concat(response.Content.Headers))
            if (Given.Contains(name, StringComparer.OrdinalIgnoreCase)) c.Response.Headers[name] = values.ToArray();
        c.Response.Headers.ContentSecurityPolicy = type == "application/pdf" ? "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'"
            : "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
        if (response.Headers.TryGetValues("Set-Cookie", out var cookies))
            foreach (var cookie in cookies)
                if (cookie.Split(';')[0].Split('=', 2) is [App.Cookie, { Length: > 0 } value])
                    c.Response.Cookies.Append(Login, value, new() { HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/", MaxAge = TimeSpan.FromDays(180) });
        if (!learn || !response.IsSuccessStatusCode) { await response.Content.CopyToAsync(c.Response.Body, c.RequestAborted); return; }
        var bytes = await response.Content.ReadAsByteArrayAsync(c.RequestAborted);
        Learn(path, bytes);
        await c.Response.Body.WriteAsync(bytes, c.RequestAborted);
    }

    /// <summary>지나가는 대답에서 그 모아의 주인 이름과, 주소가 바뀌었을 때 찾을 곳을 적어 둠.</summary>
    void Learn(string path, byte[] bytes)
    {
        try
        {
            using var said = JsonDocument.Parse(bytes);
            var all = said.RootElement;
            if (path == "/api/way")
                Change(Place with
                {
                    Boards = [.. all.GetProperty("boards").EnumerateArray().Select(b => b.GetString() ?? "").Where(b => Uri.TryCreate(b, UriKind.Absolute, out var u) && (u.Scheme == "wss" || u is { Scheme: "ws", IsLoopback: true })).Take(8)],
                    Sign = all.GetProperty("sign").GetString(), Key = all.GetProperty("key").GetString(),
                });
            else if (all.GetProperty("people").EnumerateArray().FirstOrDefault(p => p.TryGetProperty("owner", out var owner) && owner.ValueKind == JsonValueKind.True) is { ValueKind: JsonValueKind.Object } master)
                Change(Place with { Name = master.GetProperty("name").GetString() });
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException) { }
    }

    void Change(Place now)
    {
        var was = Place;
        if ((was.Url, was.Name, was.Sign, was.Key) == (now.Url, now.Name, now.Sign, now.Key) && (was.Boards ?? []).SequenceEqual(now.Boards ?? [])) return;
        Place = now;
        changed(was, now);
    }

    async Task Socket(HttpContext c)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(app.Lifetime.ApplicationStopping, c.RequestAborted);
        using var there = new ClientWebSocket();
        there.Options.SetRequestHeader("Origin", Place.Url);
        there.Options.SetRequestHeader("User-Agent", Devices.Agent);
        there.Options.KeepAliveInterval = there.Options.KeepAliveTimeout = Hub.Poke;
        if (c.Request.Cookies[Login] is { } login) there.Options.SetRequestHeader("Cookie", $"{App.Cookie}={login}");
        there.Options.CollectHttpResponseDetails = true;
        try { await there.ConnectAsync(new Uri($"ws{Place.Url[4..]}{c.Request.GetEncodedPathAndQuery()}"), stop.Token); }
        catch (WebSocketException) when ((int)there.HttpStatusCode is >= 400 and < 500)
        {
            c.Response.StatusCode = (int)there.HttpStatusCode;
            return;
        }
        using var here = await c.WebSockets.AcceptWebSocketAsync();
        await Task.WhenAny(Relay.Pump(here, there, stop.Token), Relay.Pump(there, here, stop.Token));
        await stop.CancelAsync();
    }

    /// <summary>그쪽 주소가 바뀌었는지 알림판에서 찾아보고, 새 주소에 닿으면 그리로 옮김.</summary>
    async Task Look()
    {
        if (Place is not { Boards.Length: > 0, Sign: { } sign, Key: { } key } || Environment.TickCount64 < lookAt || !await looking.WaitAsync(0)) return;
        try
        {
            if (await Signpost.Find(Place.Boards, sign, key, app.Lifetime.ApplicationStopping) is { } found && found != Place.Url && await Reaches(found))
            {
                Change(Place with { Url = found });
                tries = 0;
            }
        }
        finally
        {
            lookAt = Environment.TickCount64 + Math.Min(60_000, 2000 << Math.Min(tries++, 5)); // 갓 바뀐 주소는 금방 찾고, 오래 꺼져 있으면 가끔만 물어봄
            looking.Release();
        }
    }

    public async ValueTask DisposeAsync()
    {
        using var late = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        try { await app.StopAsync(late.Token); }
        catch (OperationCanceledException) { }
        await app.DisposeAsync();
    }
}
