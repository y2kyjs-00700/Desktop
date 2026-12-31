using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace Moa;

/// <summary>중계 서버 주소와 열쇠. 주인이 화면에서 적은 것을 데이터 폴더에 둠.</summary>
record RelaySettings(string Url, string Key)
{
    public static bool GoodKey(string? key) => key is { Length: >= 24 } && key.All(c => c is > ' ' and <= '~');

    /// <summary>열쇠와 대화가 지나가므로 인터넷에서는 https만 받음.</summary>
    public static RelaySettings Check(string? address, string? key)
    {
        if (!Uri.TryCreate(address?.Trim(), UriKind.Absolute, out var url) || url.AbsolutePath != "/" || url.Query != ""
            || url.Scheme != "https" && url is not { Scheme: "http", IsLoopback: true })
            throw new Refused("중계 서버 주소는 https://주소 꼴이어야 합니다.");
        return GoodKey(key?.Trim()) ? new(url.ToString(), key!.Trim()) : throw new Refused("열쇠는 띄어쓰기 없이 24자 이상이어야 합니다.");
    }
}

/// <summary>중계 연결을 켜고 끔. 설정은 껐다 켜도 남음.</summary>
sealed class RelayLink(string data, int port, Action changed, CancellationToken stopping)
{
    readonly string file = Path.Combine(data, "relay.json");
    readonly SemaphoreSlim one = new(1);
    CancellationTokenSource? stop;
    Task running = Task.CompletedTask;
    Connector? connector;

    public string? Url { get; private set; }
    public bool Connected => connector?.Connected == true;
    public string? Problem { get => field ?? connector?.Problem; private set; }
    public DateTimeOffset? Since => connector?.Since;

    public void Start()
    {
        if (!File.Exists(file)) return;
        try { Connect(JsonSerializer.Deserialize<RelaySettings>(File.ReadAllText(file), Disk.Json)!); }
        catch (Exception e) when (e is JsonException or UriFormatException or ArgumentNullException or NullReferenceException)
        {
            Problem = "저장해 둔 중계 설정을 읽지 못했습니다. 주소와 열쇠를 다시 넣어 주세요.";
            Console.Error.WriteLine(Problem);
        }
    }

    public async Task Set(RelaySettings? settings)
    {
        await one.WaitAsync(stopping);
        try
        {
            stop?.Cancel();
            await running;
            (Url, connector, Problem) = (null, null, null);
            if (settings is null) File.Delete(file);
            else
            {
                Disk.Replace(file, settings);
                Connect(settings);
            }
        }
        finally
        {
            one.Release();
        }
        changed();
    }

    public Task Finished => running;

    void Connect(RelaySettings settings)
    {
        Url = settings.Url;
        stop = CancellationTokenSource.CreateLinkedTokenSource(stopping);
        connector = new(new(settings.Url), settings.Key, port, changed);
        running = connector.Run(stop.Token);
    }
}

/// <summary>
/// 이 Mac에서 중계 서버로 나가는 연결만 만듦. 들어오는 포트는 열지 않음.
/// 중계가 번호를 보내면 그 번호로 새 연결을 하나 더 걸어 모아 본체와 이어 줌.
/// </summary>
sealed class Connector(Uri relay, string key, int port, Action changed)
{
    /// <summary>켤 때마다 새로 정하는 번호. 다른 Mac이 같은 열쇠로 붙어 서로 끊는 일을 중계가 막음.</summary>
    static readonly string Self = Guid.NewGuid().ToString("N");

    public bool Connected { get; private set; }
    public string? Problem { get; private set; }
    public DateTimeOffset? Since { get; private set; }

    ClientWebSocket NewSocket()
    {
        var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Authorization", $"Bearer {key}");
        socket.Options.SetRequestHeader("X-Moa-Mac", Self);
        socket.Options.CollectHttpResponseDetails = true;
        socket.Options.KeepAliveInterval = socket.Options.KeepAliveTimeout = Hub.Poke;
        return socket;
    }

    Uri Address(string path) => new UriBuilder(relay) { Scheme = relay.Scheme == "https" ? "wss" : "ws", Path = path }.Uri;

    public async Task Run(CancellationToken stop)
    {
        var wait = 1;
        var told = "";
        while (!stop.IsCancellationRequested)
        {
            using var control = NewSocket();
            try
            {
                await control.ConnectAsync(Address("/_moa/connect"), stop);
                (wait, told, Problem) = (1, "", null);
                Set(true);
                Console.WriteLine("중계 서버에 연결됨: 바깥에서도 들어올 수 있습니다.");
                var buffer = new byte[64];
                while (true)
                {
                    var got = await control.ReceiveAsync(buffer, stop);
                    if (got.MessageType == WebSocketMessageType.Close) break;
                    _ = Join(Encoding.ASCII.GetString(buffer, 0, got.Count), stop);
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
            catch (Exception e) when (e is WebSocketException or OperationCanceledException)
            {
                Problem = control.HttpStatusCode switch
                {
                    HttpStatusCode.Forbidden => "열쇠가 중계 서버의 것과 다릅니다.",
                    HttpStatusCode.Conflict => "다른 Mac이 이미 이 중계 서버에 연결되어 있습니다.",
                    // 0: 답이 아예 없었음. 101: 이어져 있다가 끊김(연결이 되면 101이 그대로 남아 있음)
                    0 or HttpStatusCode.SwitchingProtocols => "중계 서버에 닿지 않습니다. 주소와 인터넷 연결을 확인해 주세요.",
                    _ => "중계 서버가 제대로 답하지 않습니다. 서버를 확인해 주세요.",
                };
                if (Problem != told)
                {
                    Console.Error.WriteLine($"중계 서버에 연결하지 못함, 계속 다시 시도합니다: {told = Problem}");
                    if (!Connected) changed();
                }
            }
            Set(false);
            try { await Task.Delay(TimeSpan.FromSeconds(wait), stop); }
            catch (OperationCanceledException) { }
            wait = Math.Min(wait * 2, 30); // 서버를 껐다 켜는 동안 두드려 대지 않게 뜸해지되, 돌아온 것을 30초 안에는 앎
        }
    }

    void Set(bool connected)
    {
        if (Connected == connected) return;
        Connected = connected;
        Since = connected ? DateTimeOffset.UtcNow : null;
        changed();
    }

    async Task Join(string id, CancellationToken stop)
    {
        try
        {
            using var local = new TcpClient();
            await local.ConnectAsync("localhost", port, stop);
            using var socket = NewSocket();
            await socket.ConnectAsync(Address($"/_moa/data/{id}"), stop);
            await using var remote = WebSocketStream.Create(socket, WebSocketMessageType.Binary, TimeSpan.FromSeconds(5));
            await using var here = local.GetStream();
            using var either = CancellationTokenSource.CreateLinkedTokenSource(stop);
            var tasks = new[] { here.CopyToAsync(remote, either.Token), remote.CopyToAsync(here, either.Token) };
            await Task.WhenAny(tasks);
            await either.CancelAsync();
            await Task.WhenAll(tasks);
        }
        catch (Exception e) when (e is IOException or SocketException or WebSocketException or OperationCanceledException or ObjectDisposedException) { }
    }
}
