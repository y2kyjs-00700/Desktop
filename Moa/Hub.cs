using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;

namespace Moa;

/// <summary>열려 있는 화면들에 바뀐 것을 바로 알림.</summary>
sealed class Hub
{
    sealed class Client(string member, string login, WebSocket socket)
    {
        public string Id { get; } = Guid.NewGuid().ToString("N"); // 한 사람이 여러 기기로 들어와도 기기마다 다름
        public string Member => member;
        public string Login => login;
        public bool Shown { get; set; } // 그 화면을 지금 보고 있는지. 화면이 알려 줌
        public WebSocket Socket => socket;
        public Channel<(byte[] Bytes, bool Sound)> Queue { get; } = Channel.CreateBounded<(byte[], bool)>(256);
    }

    /// <summary>아무 일이 없어도 가끔 보내는 말. 화면은 이것이 오래 안 오면 끊긴 줄 알고 다시 이음(ui/main.js).</summary>
    /// <remarks>
    /// 15초인 까닭: 화면은 40초 동안 못 들으면 끊긴 것으로 침(quietLimit). 두 번 잇달아 보내므로(15, 30초) 하나가 늦어도 멀쩡한 줄을 끊지 않음.
    /// 가려 뒀다 다시 연 화면은 20초만 못 들어도 살펴보므로(hurry), 바꾸려면 20초보다 짧게, 그보다 길게 하려면 ui/main.js의 두 값도 함께 늘려야 함.
    /// 더 짧으면 끊긴 것을 빨리 알지만 아이폰이 자주 깨어남. 이 테두리 안에서 고른 값이고, 배터리를 재 보고 정한 것은 아님.
    /// </remarks>
    static readonly TimeSpan Every = TimeSpan.FromSeconds(15);
    /// <summary>
    /// 줄이 살아 있는지 서버끼리 두드려 보는 사이이자, 답을 기다리는 동안. 화면은 이것을 못 보므로 Beat가 따로 있음.
    /// 공유기와 클라우드는 1~2분쯤 조용한 줄을 끊으므로 그보다 훨씬 잦아야 함. 죽은 줄은 늦어도 이것의 두 배 안에 앎.
    /// </summary>
    public static readonly TimeSpan Poke = TimeSpan.FromSeconds(20);
    static readonly byte[] Beat = JsonSerializer.SerializeToUtf8Bytes(new { type = "beat" });
    const int MaxSaid = 64 << 10;
    readonly ConcurrentDictionary<Client, byte> clients = [];

    public bool Online(string member) => clients.Keys.Any(c => c.Member == member);

    /// <summary>그 기기에서 지금 모아를 보고 있는지.</summary>
    public bool Shown(string login) => clients.Keys.Any(c => c.Login == login && c.Shown);

    /// <summary>화면이 보이거나 가려졌다는 말이면 적어 둠.</summary>
    public bool Looks(string device, string said)
    {
        if (said is not ("{\"shown\":true}" or "{\"shown\":false}")) return false;
        if (clients.Keys.FirstOrDefault(c => c.Id == device) is { } client) client.Shown = said.Contains("true", StringComparison.Ordinal);
        return true;
    }

    /// <param name="to">null이면 모두에게.</param>
    public void Send(object message, string[]? to = null, string? except = null)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(message, JsonSerializerOptions.Web);
        foreach (var client in clients.Keys)
            if ((to is null || to.Contains(client.Member)) && client.Member != except && !client.Queue.Writer.TryWrite((bytes, false)))
                client.Socket.Abort(); // 못 따라오는 화면은 끊고 다시 붙게 함
    }

    /// <summary>기기 하나에만.</summary>
    public void Tell(string device, object message)
    {
        if (clients.Keys.FirstOrDefault(c => c.Id == device) is { } client && !client.Queue.Writer.TryWrite((JsonSerializer.SerializeToUtf8Bytes(message, JsonSerializerOptions.Web), false))) client.Socket.Abort();
    }

    /// <summary>기기 하나에 소리를 보냄. 밀려 있으면 버림. 늦게 온 말은 쓸모가 없고, 다른 알림까지 막음.</summary>
    public void Play(string device, byte[] sound)
    {
        if (clients.Keys.FirstOrDefault(c => c.Id == device) is { } client && client.Queue.Reader.Count < 30) client.Queue.Writer.TryWrite((sound, true));
    }

    public void Drop(string member)
    {
        foreach (var client in clients.Keys.Where(c => c.Member == member)) client.Socket.Abort();
    }

    /// <param name="welcome">아직 들어와 있는 사람인지. 붙는 사이에 내보내졌을 수 있음.</param>
    /// <param name="heard">화면이 보낸 말(입력 중인 방, 말하기). 앞의 것은 기기 번호.</param>
    /// <param name="played">화면이 보낸 소리.</param>
    /// <param name="gone">그 기기의 연결이 끊김.</param>
    public async Task Serve(string member, string login, WebSocket socket, Func<bool> welcome, Action<string, string> heard, Action<string, byte[]> played, Action<string> gone, CancellationToken stop)
    {
        var client = new Client(member, login, socket);
        clients[client] = 0;
        var sending = SendAll(client, stop);
        try
        {
            if (!welcome()) { socket.Abort(); return; }
            Send(new { type = "people" });
            using var beat = new Timer(_ => client.Queue.Writer.TryWrite((Beat, false)), null, TimeSpan.Zero, Every);
            var buffer = new byte[1024];
            var length = 0;
            while (true)
            {
                if (length == MaxSaid) { socket.Abort(); return; } // 이렇게 긴 말은 없음
                if (length == buffer.Length) Array.Resize(ref buffer, Math.Min(length * 4, MaxSaid));
                var got = await socket.ReceiveAsync(buffer.AsMemory(length), stop);
                if (got.MessageType == WebSocketMessageType.Close) break;
                length += got.Count;
                if (!got.EndOfMessage) continue;
                if (got.MessageType == WebSocketMessageType.Text) heard(client.Id, System.Text.Encoding.UTF8.GetString(buffer, 0, length));
                else played(client.Id, buffer[..length]);
                length = 0;
            }
            await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, stop);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException or InvalidOperationException) { }
        finally
        {
            clients.TryRemove(client, out _);
            gone(client.Id);
            client.Queue.Writer.TryComplete();
            await sending;
            Send(new { type = "people" });
        }
    }

    static async Task SendAll(Client client, CancellationToken stop)
    {
        try
        {
            await foreach (var (bytes, sound) in client.Queue.Reader.ReadAllAsync(stop))
                await client.Socket.SendAsync(bytes, sound ? WebSocketMessageType.Binary : WebSocketMessageType.Text, true, stop);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException or InvalidOperationException) { }
    }
}
