using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Http.Extensions;

namespace Moa;

/// <summary>
/// 인터넷 서버에서 도는 중계. 아무것도 저장하지 않고, 받은 요청을 Mac이 걸어 온 연결로 넘김.
/// https는 앞에 둔 웹 서버(Caddy 등)나 호스팅이 맡음.
/// </summary>
static class Relay
{
    static readonly HashSet<string> OneHop = new(StringComparer.OrdinalIgnoreCase)
    {
        "Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Proxy-Connection", "TE", "Trailer", "Transfer-Encoding", "Upgrade", "Host", "Expect",
    };

    public static async Task<int> Run(Options options)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.SetMinimumLevel(LogLevel.Warning);
        builder.WebHost.ConfigureKestrel(k =>
        {
            k.AddServerHeader = false;
            k.Limits.MaxRequestBodySize = null; // 크기는 본체가 정함
            k.Limits.MaxRequestLineSize = 64 << 10;
            k.ListenAnyIP(options.Port);
        });
        var app = builder.Build();
        var stopping = app.Lifetime.ApplicationStopping;
        var line = new Line();
        var key = SHA256.HashData(Encoding.UTF8.GetBytes($"Bearer {options.RelayKey}"));
        bool Trusted(HttpContext c) => c.WebSockets.IsWebSocketRequest
            && CryptographicOperations.FixedTimeEquals(SHA256.HashData(Encoding.UTF8.GetBytes(c.Request.Headers.Authorization.ToString())), key);

        using var handler = new SocketsHttpHandler
        {
            ConnectCallback = line.Open, UseProxy = false, UseCookies = false, AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromSeconds(15), PooledConnectionIdleTimeout = TimeSpan.FromSeconds(60),
        };
        using var client = new HttpMessageInvoker(handler);

        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = Hub.Poke, KeepAliveTimeout = Hub.Poke });
        app.Map("/_moa/connect", async (HttpContext c) =>
        {
            if (!Trusted(c)) { c.Response.StatusCode = StatusCodes.Status403Forbidden; return; }
            var mac = c.Request.Headers["X-Moa-Mac"].ToString();
            if (line.TakenBy(mac)) { c.Response.StatusCode = StatusCodes.Status409Conflict; return; }
            using var socket = await c.WebSockets.AcceptWebSocketAsync();
            Console.WriteLine("Mac이 연결됨");
            await line.Hold(socket, mac, stopping);
            Console.WriteLine("Mac 연결이 끊김");
        });
        app.Map("/_moa/data/{id}", async (string id, HttpContext c) =>
        {
            if (!Trusted(c)) { c.Response.StatusCode = StatusCodes.Status403Forbidden; return; }
            await line.Arrive(id, c, stopping);
        });
        app.Map("/{**path}", async (HttpContext c) =>
        {
            try
            {
                if (!line.Ready) await Away(c);
                else if (c.WebSockets.IsWebSocketRequest) await ForwardSocket(c, client, stopping);
                else await Forward(c, client);
            }
            catch (Exception e) when (e is HttpRequestException or IOException or WebSocketException or OperationCanceledException)
            {
                if (c.Response.HasStarted) c.Abort();
                else if (!c.RequestAborted.IsCancellationRequested) await Away(c);
            }
        });

        await app.StartAsync();
        Console.WriteLine($"중계가 {options.Port}번에서 켜졌습니다. 앞에 https를 붙여 주세요. 끄려면 Control+C.");
        await app.WaitForShutdownAsync();
        return 0;
    }

    static Task Away(HttpContext c)
    {
        const string Why = "모아가 켜진 Mac과 연결되어 있지 않습니다. 잠시 뒤에 다시 열어 주세요.";
        c.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        if (c.Request.Path.StartsWithSegments("/api")) return c.Response.WriteAsJsonAsync(new { error = Why });
        c.Response.ContentType = "text/plain; charset=utf-8";
        return c.Response.WriteAsync(Why);
    }

    static string Scheme(HttpRequest request) =>
        request.Headers["X-Forwarded-Proto"].ToString() is { Length: > 0 } given ? given : request.Scheme;

    static async Task Forward(HttpContext c, HttpMessageInvoker client)
    {
        using var request = new HttpRequestMessage(new(c.Request.Method), $"http://moa{c.Request.GetEncodedPathAndQuery()}");
        if (c.Request.ContentLength > 0 || c.Request.Headers.TransferEncoding.Count > 0) request.Content = new StreamContent(c.Request.Body);
        foreach (var (name, values) in c.Request.Headers)
            if (!OneHop.Contains(name) && !request.Headers.TryAddWithoutValidation(name, (IEnumerable<string?>)values))
                request.Content?.Headers.TryAddWithoutValidation(name, (IEnumerable<string?>)values);
        request.Headers.Host = c.Request.Host.Value;
        request.Headers.Remove("X-Forwarded-Proto");
        request.Headers.TryAddWithoutValidation("X-Forwarded-Proto", Scheme(c.Request));

        using var response = await client.SendAsync(request, c.RequestAborted);
        c.Response.StatusCode = (int)response.StatusCode;
        foreach (var (name, values) in response.Headers.Concat(response.Content.Headers))
            if (!OneHop.Contains(name)) c.Response.Headers[name] = values.ToArray();
        await response.Content.CopyToAsync(c.Response.Body, c.RequestAborted);
    }

    static async Task ForwardSocket(HttpContext c, HttpMessageInvoker client, CancellationToken stopping)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(stopping, c.RequestAborted);
        using var inside = new ClientWebSocket();
        inside.Options.SetRequestHeader("Host", c.Request.Host.Value);
        inside.Options.SetRequestHeader("X-Forwarded-Proto", Scheme(c.Request));
        foreach (var name in new[] { "Cookie", "Origin", "User-Agent" })
            if (c.Request.Headers[name].ToString() is { Length: > 0 } value) inside.Options.SetRequestHeader(name, value);
        inside.Options.CollectHttpResponseDetails = true;
        try
        {
            await inside.ConnectAsync(new Uri($"ws://moa{c.Request.GetEncodedPathAndQuery()}"), client, stop.Token);
        }
        catch (WebSocketException) when ((int)inside.HttpStatusCode is >= 400 and < 500)
        {
            c.Response.StatusCode = (int)inside.HttpStatusCode;
            return;
        }
        using var outside = await c.WebSockets.AcceptWebSocketAsync();
        await Task.WhenAny(Pump(outside, inside, stop.Token), Pump(inside, outside, stop.Token));
        await stop.CancelAsync();
    }

    internal static async Task Pump(WebSocket from, WebSocket to, CancellationToken stop)
    {
        try
        {
            var buffer = new byte[16 * 1024];
            while (true)
            {
                var got = await from.ReceiveAsync(buffer.AsMemory(), stop);
                if (got.MessageType == WebSocketMessageType.Close) break;
                await to.SendAsync(buffer.AsMemory(0, got.Count), got.MessageType, got.EndOfMessage, stop);
            }
            await to.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, stop);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException or InvalidOperationException) { }
    }
}

/// <summary>Mac이 걸어 둔 연결 하나와, 요청마다 새로 받는 연결들.</summary>
sealed class Line
{
    readonly ConcurrentDictionary<string, TaskCompletionSource<Stream>> waiting = [];
    readonly SemaphoreSlim sending = new(1);
    volatile WebSocket? control;
    volatile string holder = "";

    public bool Ready => control is not null;

    /// <summary>다른 Mac이 붙어 있는지. 같은 Mac이 다시 거는 것은 앞의 연결을 대신함.</summary>
    public bool TakenBy(string mac) => control is not null && holder != mac;

    public async Task Hold(WebSocket socket, string mac, CancellationToken stop)
    {
        holder = mac;
        Interlocked.Exchange(ref control, socket)?.Abort();
        try
        {
            var buffer = new byte[64];
            while ((await socket.ReceiveAsync(buffer, stop)).MessageType != WebSocketMessageType.Close) { }
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException) { }
        finally
        {
            Interlocked.CompareExchange(ref control, null, socket);
        }
    }

    public async ValueTask<Stream> Open(SocketsHttpConnectionContext context, CancellationToken stop)
    {
        var socket = control ?? throw new IOException("연결된 Mac이 없음");
        var id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        var arrived = new TaskCompletionSource<Stream>(TaskCreationOptions.RunContinuationsAsynchronously);
        waiting[id] = arrived;
        try
        {
            await sending.WaitAsync(stop);
            try { await socket.SendAsync(Encoding.ASCII.GetBytes(id), WebSocketMessageType.Text, true, stop); }
            finally { sending.Release(); }
            return await arrived.Task.WaitAsync(TimeSpan.FromSeconds(10), stop); // 맥이 불러도 안 오면 끊긴 것. 여는 쪽의 15초(ConnectTimeout)보다 짧아야 까닭을 말해 줄 수 있음
        }
        catch (Exception e)
        {
            if (!arrived.TrySetCanceled(CancellationToken.None)) await (await arrived.Task).DisposeAsync();
            throw e is TimeoutException ? new IOException("Mac이 응답하지 않음", e) : e;
        }
        finally
        {
            waiting.TryRemove(id, out _);
        }
    }

    public async Task Arrive(string id, HttpContext c, CancellationToken stop)
    {
        if (!waiting.TryRemove(id, out var arrived)) { c.Response.StatusCode = StatusCodes.Status404NotFound; return; }
        using var socket = await c.WebSockets.AcceptWebSocketAsync();
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stream = new Tunnel(WebSocketStream.Create(socket, WebSocketMessageType.Binary, TimeSpan.FromSeconds(5)), closed);
        if (!arrived.TrySetResult(stream)) return;
        try { await closed.Task.WaitAsync(stop); }
        catch (OperationCanceledException) { }
    }

    /// <summary>다 썼는지 알려 주는 스트림. 그때까지 웹소켓 요청을 붙잡아 두어야 함.</summary>
    sealed class Tunnel(Stream inner, TaskCompletionSource closed) : Stream
    {
        public override bool CanRead => true;
        public override bool CanWrite => true;
        public override bool CanSeek => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Flush() => inner.Flush();
        public override Task FlushAsync(CancellationToken stop) => inner.FlushAsync(stop);
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
        public override void Write(byte[] buffer, int offset, int count) => inner.Write(buffer, offset, count);
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken stop = default) => inner.ReadAsync(buffer, stop);
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken stop) => inner.ReadAsync(buffer, offset, count, stop);
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken stop = default) => inner.WriteAsync(buffer, stop);
        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken stop) => inner.WriteAsync(buffer, offset, count, stop);

        protected override void Dispose(bool disposing)
        {
            if (disposing) inner.Dispose();
            closed.TrySetResult();
            base.Dispose(disposing);
        }

        public override async ValueTask DisposeAsync()
        {
            await inner.DisposeAsync();
            closed.TrySetResult();
            GC.SuppressFinalize(this);
        }
    }
}
