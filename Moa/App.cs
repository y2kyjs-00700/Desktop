using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;

namespace Moa;

/// <summary>켜지 못한 까닭. 사용자에게 그대로 보여 줌.</summary>
sealed class CannotStart(string message) : Exception(message);

/// <summary>이 Mac에서 도는 본체. 화면, 대화, 파일을 내줌.</summary>
static partial class App
{
    internal const string Cookie = "moa";
    const long MaxPart = 90L << 20; // 클라우드가 한 번에 100MB까지만 받아 주므로 큰 파일은 나눠서 올림
    const int MaxJson = 64 << 10;
    /// <summary>주소가 바뀌었을 때 화면이 알림판과 새 주소를 볼 수 있게.</summary>
    static readonly string Reach = "https: wss:" + (Signpost.Boards.Any(b => b.StartsWith("ws://localhost", StringComparison.Ordinal)) ? " ws://localhost:* http://localhost:*" : "");

    record JoinBody(string? Code, string? Name, string? Email);
    record NameBody(string? Name, string? Email);
    record KnockBody(string? Email, string? Was);
    record DecideBody(bool Yes);
    record RoomBody(string? Name, string[]? Members, bool Direct);
    record RoomChange(string? Name, string[]? Add);
    record MessageBody(string? Text, string? File, long Media, long Reply);
    record EditBody(string? Text);
    record NewsBody(string? Title, string? Text, string[]? Files, bool Pinned, string? Key, string[]? Poll = null, bool Multi = false, DateTimeOffset? MeetAt = null, string? Place = null, long? Dues = null);
    record PayBody(string Member, bool Paid);
    record GoBody(bool? Going);
    record VoteBody(int[]? Choices);
    record PinBody(bool Yes);
    record FaceBody(string? Face);
    record ReadBody(long N);
    record MoveBody(string? From, string? To);
    record FolderBody(string? Folder);
    record RelayBody(string? Url, string? Key);
    record CloudBody(bool On);
    record KeepBody(string? Place);
    record PassBody(string? Pass, bool Own);

    // 화면에 바로 띄우는 것. 여기 없는 것은 실행되지 않게 늘 내려받게 함(html, svg 따위).
    static readonly Dictionary<string, string> Shows = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png", [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg", [".gif"] = "image/gif", [".webp"] = "image/webp", [".heic"] = "image/heic",
        [".mp4"] = "video/mp4", [".m4v"] = "video/mp4", [".mov"] = "video/quicktime", [".webm"] = "video/webm",
        [".mp3"] = "audio/mpeg", [".m4a"] = "audio/mp4", [".aac"] = "audio/aac", [".wav"] = "audio/wav", [".weba"] = "audio/webm", [".ogg"] = "audio/ogg", [".pdf"] = "application/pdf",
    };

    /// <param name="ready">창이 줌. 주인용 주소를 받아 바로 띄움. 없으면 터미널에 적음.</param>
    /// <param name="stop">창이 꺼질 때 알림.</param>
    public static async Task<int> Run(Options options, Action<string, Files, Guests>? ready = null, CancellationToken stop = default)
    {
        using var only = await Alone(options.Data, instead: ready is not null, stop);
        var hub = new Hub();
        using var store = new Store(options.Data);
        var board = new Board(options.Data, store);
        using var push = new Push(options.Data, store, hub);
        var voice = new Voice(hub, store, push);
        var log = new Activity(options.Data);
        Keeper? keeper = null;
        Links? links = null;
        using var files = new Files(options.Folder, options.Data, () => { hub.Send(new { type = "files" }); keeper?.Soon(); links?.Sweep(); });
        links = new Links(options.Folder, options.Data, store, files);
        using var papers = new Papers(options.Folder, options.Data, files);
        using var keeping = keeper = new Keeper(options.Folder, options.Data, store, () => hub.Send(new { type = "people" }));

        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.SetMinimumLevel(LogLevel.Warning);
        builder.WebHost.ConfigureKestrel(k =>
        {
            k.AddServerHeader = false;
            k.Limits.MaxRequestBodySize = MaxJson; // 큰 것은 파일을 올리는 주소에서만 받음
            k.Limits.MaxRequestLineSize = MaxJson; // 여러 파일을 묶어 받을 때 이름이 주소에 다 들어감
            k.ListenLocalhost(options.Port); // 바깥에서는 클라우드를 거쳐서만 들어옴
        });
        var app = builder.Build();
        var stopping = app.Lifetime.ApplicationStopping;
        Signpost? post = null;
        void Moved()
        {
            hub.Send(new { type = "people" });
            if (post is not null) _ = Task.Run(post.Tell);
        }
        var relay = new RelayLink(options.Data, options.Port, Moved, stopping);
        var cloud = new Cloud(options.Data, options.Port, Moved, stopping);
        using var posting = post = new Signpost(options.Data, () => relay.Url is not null ? relay.Connected ? relay.Url : null : cloud.Since is null ? null : cloud.Url);

        await using var guests = new Guests(options.Data, () => relay.Url ?? cloud.Url);

        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = Hub.Poke, KeepAliveTimeout = Hub.Poke });
        app.Use(Dress);
        var tickets = new Tickets();
        app.Use((context, next) => Guard(context, next, store, tickets));
        MapScreens(app);
        MapPeople(app, options, hub, store, log, relay, cloud, keeper, post, voice, push, board);
        MapPhones(app, store, push, tickets);
        MapChat(app, hub, store, files, log, keeper, voice, push);
        MapBoard(app, board, hub, store, files, keeper, push);
        MapFiles(app, store, files, log, links);
        MapLinks(app, links, hub, store, log, () => relay.Url ?? cloud.Url);
        MapPapers(app, papers, files, log);

        app.MapGet("/api/live", async (HttpContext c) =>
        {
            if (!c.WebSockets.IsWebSocketRequest) throw new Refused("웹소켓 주소입니다.");
            var me = Me(c);
            using var socket = await c.WebSockets.AcceptWebSocketAsync();
            await hub.Serve(me.Id, Login(c), socket, () => store.Here(me.Id), (device, said) => { if (!hub.Looks(device, said) && !voice.Heard(device, me, said)) Typing(said, me, hub, store); }, voice.Carry, voice.Gone, stopping);
            if (!hub.Online(me.Id)) store.SeenNow(me.Id);
        });
        app.Map("/api/{**rest}", IResult () => throw Refused.Missing("없는 주소입니다."));

        await app.StartAsync(stop);
        await guests.Start();
        var home = $"http://localhost:{options.Port}/#join={store.NewInvite(owner: true, TimeSpan.FromDays(1))}";
        if (ready is not null) ready(home, files, guests);
        else
        {
            Console.WriteLine($"모아가 켜졌습니다. 끄려면 Control+C를 누르세요.\n");
            Console.WriteLine($"  내 화면:     {home}\n               (한 번만 쓸 수 있는 주인용 주소라 남에게 보내면 안 됨)");
            Console.WriteLine($"  함께 쓸 폴더: {options.Folder.Normalize()}");
            if (options.Visit is { } invited)
                try { Console.WriteLine($"  들어간 모아: {(await guests.Enter(invited)).Url}"); }
                catch (Refused e) { Console.WriteLine($"  들어가지 못함: {e.Message}"); }
        }

        relay.Start();
        if (relay.Url is null && store.Members().Any(m => m.Owner)) cloud.Start(); // 처음 켰으면 주인이 이름을 적은 다음에
        await app.WaitForShutdownAsync(stop);
        await Task.WhenAll(relay.Finished, cloud.Finished);
        return 0;
    }

    /// <summary>같은 자료를 두 프로그램이 함께 쓰면 서로 덮어쓰므로, 켜져 있는 동안 자물쇠를 쥠.</summary>
    /// <param name="instead">창으로 켤 때. 먼저 켜져 있던 것을 끝내고 그 자리를 이어받음.</param>
    static async Task<FileStream> Alone(string data, bool instead, CancellationToken stop)
    {
        if (OperatingSystem.IsWindows()) Directory.CreateDirectory(data);
        else Directory.CreateDirectory(data, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute); // 나만 볼 수 있게
        string path = Path.Combine(data, "lock"), who = Path.Combine(data, "running"); // 쥔 자물쇠는 남이 읽지 못해 번호는 따로 적음
        var asked = false;
        for (var tries = 0; ; tries++)
            try
            {
                var mine = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
                File.WriteAllText(who, $"{Environment.ProcessId}");
                return mine;
            }
            catch (IOException e) when (e.HResult is 11 or 35)
            {
                asked = asked || instead && AskToLeave(who);
                if (tries == (asked ? 60 : instead ? 4 : 0)) throw new CannotStart("모아가 이미 켜져 있습니다. 켜져 있는 모아를 쓰거나, 먼저 끝낸 다음 다시 켜 주세요.");
                await Task.Delay(250, stop);
            }
    }

    /// <summary>자물쇠를 쥔 프로그램에게 저장하고 끝내라고 함.</summary>
    static bool AskToLeave(string who) => File.Exists(who) && int.TryParse(File.ReadAllText(who), out var id) && id > 1 && kill(id, 15) == 0;

    [System.Runtime.InteropServices.DllImport("libc")]
    static extern int kill(int id, int signal);

    // ── 사람과 연결 ──

    static void MapPeople(WebApplication app, Options options, Hub hub, Store store, Activity log, RelayLink relay, Cloud cloud, Keeper keeper, Signpost post, Voice voice, Push push, Board board)
    {
        app.MapPost("/api/join", (JoinBody body, HttpContext c) =>
        {
            if (store.Join(body.Code, body.Name, body.Email) is not var (token, member, fresh))
            {
                var (first, email) = store.Asked(body.Code);
                return Results.Json(new { needName = true, owner = first, email });
            }
            Remember(c, token);
            if (fresh)
            {
                log.Add(member, "join");
                if (!member.Owner) Say(hub, store, member, store.Everyone(), "들어왔습니다");
                else if (relay.Url is null) cloud.Start();
            }
            hub.Send(new { type = "people" });
            return Results.Json(new { needName = false });
        });

        var knocks = new Knocks(store, name => { hub.Send(new { type = "people" }); push.Knock(name); });
        app.MapPost("/api/knock", (KnockBody body) => { var (id, number) = knocks.Add(body.Email, body.Was); return new { id, number }; });
        app.MapGet("/api/knock/{id}", (string id) => new { code = knocks.Answer(id) });
        app.MapPost("/api/knocks/{key}", (string key, DecideBody body, HttpContext c) =>
        {
            Owner(c);
            var name = knocks.Decide(key, body.Yes);
            if (body.Yes) log.Add(Me(c), "letin", name);
            hub.Send(new { type = "people" });
            return Done();
        });

        // 주소가 바뀌어도 따라오기. 들어와 있는 동안 어디를 보면 되는지 받아 두고(way), 새 주소에서 전에 쓰던 기기임을 보임(back).
        app.MapPut("/api/way", (PassBody body, HttpContext c) =>
        {
            store.Pass(Login(c), body.Pass);
            return new { boards = Signpost.Boards, sign = post.Sign, key = post.Key };
        });
        app.MapPost("/api/back", (PassBody body, HttpContext c) =>
        {
            // 이미 들어와 있으면 주소에 적힌 표는 쓰지 않음. 홈 화면의 앱(own)은 사파리와 따로 제 표로 들어옴.
            if (!body.Own && store.Who(c.Request.Cookies[Cookie]) is not null) return Results.Json(new { moved = false });
            Remember(c, store.Back(body.Pass));
            return Results.Json(new { moved = true });
        });

        app.MapGet("/api/state", (HttpContext c) =>
        {
            var me = Me(c);
            if (Carried(c.Request) is null) Remember(c, c.Request.Cookies[Cookie]!); // 쓰는 동안에는 로그인이 풀리지 않게 날짜를 늘림
            if (c.Request.Host.Port != options.Port) store.At(Login(c), c.Request.Host.Value ?? "");
            var road = relay.Url ?? cloud.Url;
            var site = road is null ? null : new Uri(road).Authority;
            return new
            {
                me = new { me.Id, me.Name, me.Email, me.Owner },
                rooms = store.Rooms(me),
                talks = voice.Of(me.Id),
                people = store.Members().Select(m => new { m.Id, m.Name, email = me.Owner ? m.Email : null, m.Owner, m.Seen, online = hub.Online(m.Id), lost = me.Owner && site is not null && store.Lost(m.Id, site) }),
                cloud = relay.Url is null ? cloud.State : relay.Connected ? "on" : "waiting",
                road = !me.Owner ? null : new
                {
                    url = road, own = relay.Url is not null, step = relay.Url is null ? cloud.Step : null,
                    problem = relay.Problem ?? cloud.Problem, since = relay.Url is null ? cloud.Since : relay.Since, used = store.Outside(),
                },
                invites = me.Owner ? store.Invites().Select(i => new { i.Id, i.Until, i.Member, i.Email, old = site is not null && i.Site is not null && i.Site != site }) : null,
                knocks = me.Owner ? knocks.Waiting().Select(k => new { k.Key, k.Name, k.Email, k.Number }) : null,
                folder = me.Owner ? options.Folder.Normalize() : null,
                board = new { lead = me.Owner, fresh = board.Unread(me.Id) }, // 없으면 소식을 모르는 예전 모아
            };
        });

        app.MapPut("/api/me", (NameBody body, HttpContext c) =>
        {
            store.Rename(Me(c), body.Name, body.Email);
            hub.Send(new { type = "people" });
            return Done();
        });

        app.MapPost("/api/invites", (string? member, string? email, HttpContext c) =>
        {
            Owner(c);
            var road = (relay.Url ?? cloud.Url) ?? throw Refused.Clash("아직 클라우드에 이어지지 않았습니다. 이어진 다음 다시 눌러 주세요.");
            // 이미 있는 사람의 이메일이면 새 사람이 아니라 그 사람으로 들어오게 됨. 주인이 알고서 member를 붙여 다시 물을 때만 만듦.
            if (email is not null && member is null && store.Holder(email) is { } holder) return Results.Json(new { taken = new { holder.Id, holder.Name } });
            var url = $"{road}#join={store.NewInvite(owner: false, TimeSpan.FromDays(email is null ? 1 : 7), member, email, new Uri(road).Authority)}";
            log.Add(Me(c), "invite");
            return Results.Json(new { url });
        });
        app.MapDelete("/api/invites/{id}", (string id, HttpContext c) =>
        {
            Owner(c);
            store.CancelInvite(id);
            return Done();
        });
        app.MapPut("/api/relay", async (RelayBody body, HttpContext c) =>
        {
            Owner(c);
            var settings = string.IsNullOrWhiteSpace(body.Url) ? null : RelaySettings.Check(body.Url, body.Key);
            if (settings is not null) await cloud.Rest(); // 길은 하나만 씀
            await relay.Set(settings);
            if (settings is null) cloud.Start();
            log.Add(Me(c), "relay", settings?.Url ?? "");
            hub.Send(new { type = "people" });
            return Done();
        });
        app.MapPut("/api/cloud", async (CloudBody body, HttpContext c) =>
        {
            Owner(c);
            if (relay.Url is not null) throw Refused.Clash("지금은 내 서버로 이어져 있습니다. 그것부터 끊어 주세요.");
            if (body.On == (cloud.State != "off")) return Done();
            log.Add(Me(c), "cloud", body.On ? "on" : "");
            if (body.On) await cloud.Set(true);
            else _ = cloud.Set(false); // 클라우드로 들어와 끄는 사람에게 대답이 간 다음에 끊기게
            return Done();
        });

        app.MapGet("/api/keep", (HttpContext c) =>
        {
            Owner(c);
            return new { places = keeper.Places(), at = keeper.At, last = keeper.Last, count = keeper.Count, working = keeper.Working, problem = keeper.Problem };
        });
        app.MapPut("/api/keep", async (KeepBody body, HttpContext c) =>
        {
            Owner(c);
            await keeper.Set(string.IsNullOrEmpty(body.Place) ? null : body.Place);
            log.Add(Me(c), "keep", body.Place ?? "");
            return Done();
        });

        app.MapDelete("/api/people/{id}", (string id, HttpContext c) =>
        {
            Owner(c);
            try { log.Add(Me(c), "leave", store.Remove(id).Name); }
            finally { if (!store.Here(id)) { voice.Sweep(); hub.Drop(id); } }
            hub.Send(new { type = "people" });
            return Done();
        });
    }

    // ── 아이폰의 모아 앱 ──

    static void MapPhones(WebApplication app, Store store, Push push, Tickets tickets)
    {
        // 사파리에서 홈 화면에 담을 앱이 쓸 표. 앱은 사파리의 로그인을 물려받지 못하므로 담기는 주소에 넣어 둠.
        app.MapPost("/api/device", (PassBody body, HttpContext c) =>
        {
            store.NewDevice(Me(c), body.Pass);
            return Done();
        });
        app.MapGet("/api/bell", (HttpContext c) => new { key = push.Key });
        app.MapPut("/api/bell", (Bell body, HttpContext c) =>
        {
            store.SetBell(Login(c), Push.Check(body));
            return Done();
        });
        app.MapDelete("/api/bell", (HttpContext c) =>
        {
            store.SetBell(Login(c), null);
            return Done();
        });
        app.MapPost("/api/ticket", (HttpContext c) => new { ticket = tickets.New(Carried(c.Request) ?? throw new Refused("잘못된 요청입니다.")) });
    }

    /// <summary>웹소켓에는 머리글을 붙일 수 없어, 주소가 바뀐 아이폰 앱이 한 번 쓰는 표를 받아 붙음.</summary>
    sealed class Tickets
    {
        readonly Dictionary<string, (string Pass, long Until)> all = [];
        public string New(string pass)
        {
            var ticket = Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(24));
            lock (all)
            {
                foreach (var old in all.Where(t => t.Value.Until < Environment.TickCount64).Select(t => t.Key).ToList()) all.Remove(old);
                all[ticket] = (pass, Environment.TickCount64 + 30_000);
            }
            return ticket;
        }
        public string? Take(string ticket)
        {
            lock (all) return all.Remove(ticket, out var found) && found.Until > Environment.TickCount64 ? found.Pass : null;
        }
    }

    /// <summary>홈 화면의 앱이 바뀐 주소로 물을 때 머리글에 붙이는 표. 쿠키는 다른 주소로 가지 않음.</summary>
    static string? Carried(HttpRequest request) => request.Headers.Authorization.ToString() is var said && said.StartsWith("Moa ", StringComparison.Ordinal) ? said[4..] : null;

    // ── 대화 ──

    /// <summary>"민수 님이 들어왔습니다" 같은 알림 줄.</summary>
    static void Say(Hub hub, Store store, Member who, string? room, string what)
    {
        if (room is not null) hub.Send(new { type = "message", message = store.Post(who, room, what, note: true) }, store.Audience(room));
    }

    static void Typing(string said, Member me, Hub hub, Store store)
    {
        try
        {
            var room = JsonDocument.Parse(said).RootElement.GetProperty("typing").GetString()!;
            var who = store.Audience(room);
            if (who is null || who.Contains(me.Id)) hub.Send(new { type = "typing", room, member = me.Id }, who, except: me.Id);
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or KeyNotFoundException) { }
    }

    static void MapBoard(WebApplication app, Board board, Hub hub, Store store, Files files, Keeper keeper, Push push)
    {
        object Changed(long n)
        {
            hub.Send(new { type = "board", n });
            keeper.Soon();
            return new { n };
        }

        app.MapGet("/api/board", (long? before, HttpContext c) => board.List(before ?? long.MaxValue, Me(c).Id));
        app.MapGet("/api/board/{n:long}", (long n, HttpContext c) => board.One(n, Me(c).Id));
        app.MapGet("/api/board/fresh", (HttpContext c) => new { fresh = board.Unread(Me(c).Id) });
        app.MapPost("/api/board", (NewsBody body, HttpContext c) =>
        {
            var n = board.Add(Me(c), body.Title, body.Text, body.Files, body.Pinned, body.Key, out var fresh, body.Poll, body.Multi, body.MeetAt, body.Place, body.Dues);
            if (fresh && board.Post(n) is { } post) push.Posted(post, post.From);
            return Changed(n);
        });
        app.MapPatch("/api/board/{n:long}", (long n, NewsBody body, HttpContext c) =>
        {
            board.Edit(Me(c), n, body.Title, body.Text, body.Files, body.MeetAt, body.Place);
            return Changed(n);
        });
        app.MapDelete("/api/board/{n:long}", (long n, HttpContext c) =>
        {
            board.Erase(Me(c), n);
            return Changed(n);
        });
        app.MapPut("/api/board/{n:long}/pin", (long n, PinBody body, HttpContext c) =>
        {
            if (board.Pin(Me(c), n, body.Yes) && board.Post(n) is { } post) push.Posted(post, Me(c).Id);
            return Changed(n);
        });

        app.MapPut("/api/board/{n:long}/paid", (long n, PayBody body, HttpContext c) =>
        {
            board.Pay(Me(c), n, body.Member, body.Paid);
            return Changed(n);
        });
        app.MapPut("/api/board/{n:long}/go", (long n, GoBody body, HttpContext c) =>
        {
            board.Attend(Me(c), n, body.Going);
            return Changed(n);
        });
        app.MapPut("/api/board/{n:long}/vote", (long n, VoteBody body, HttpContext c) =>
        {
            board.Vote(Me(c), n, body.Choices);
            return Changed(n);
        });
        app.MapPut("/api/board/{n:long}/poll", (long n, PinBody body, HttpContext c) =>
        {
            board.Close(Me(c), n, body.Yes);
            return Changed(n);
        });

        app.MapPost("/api/board/{n:long}/comments", (long n, EditBody body, HttpContext c) =>
        {
            var said = board.Say(Me(c), n, body.Text);
            if (board.Post(n) is { } post) push.Commented(post, said);
            return Changed(n);
        });
        app.MapPatch("/api/board/{n:long}/comments/{comment:long}", (long n, long comment, EditBody body, HttpContext c) =>
        {
            board.Resay(Me(c), n, comment, body.Text ?? "");
            return Changed(n);
        });
        app.MapDelete("/api/board/{n:long}/comments/{comment:long}", (long n, long comment, HttpContext c) =>
        {
            board.Resay(Me(c), n, comment, null);
            return Changed(n);
        });

        app.MapPut("/api/board/files", (string name, string? part, HttpContext c) =>
            Take(files, part, c, temp => board.Attach(Still(c, store), temp, name))).WithMetadata(new RequestSizeLimitAttribute(MaxPart));
        app.MapGet("/api/board/files/{id}", (string id, bool? show, HttpContext c) =>
        {
            var (path, name) = board.FileOf(id);
            return Give(c, path, name, show == true);
        });
    }

    static void MapChat(WebApplication app, Hub hub, Store store, Files files, Activity log, Keeper keeper, Voice voice, Push push)
    {
        app.MapPost("/api/rooms", (RoomBody body, HttpContext c) =>
        {
            var room = store.NewRoom(Me(c), body.Name, body.Members, body.Direct);
            hub.Send(new { type = "rooms" }, room.Members);
            return room;
        });
        app.MapPatch("/api/rooms/{room}", (string room, RoomChange body, HttpContext c) =>
        {
            var before = store.Audience(room);
            var changed = store.EditRoom(Me(c), room, body.Name, body.Add);
            if (body.Name is not null) Say(hub, store, Me(c), room, $"대화방 이름을 바꿨습니다: {changed.Name}");
            var added = store.Members().Where(m => changed.Members?.Contains(m.Id) == true && before?.Contains(m.Id) == false).Select(m => m.Name).ToList();
            if (added.Count > 0) Say(hub, store, Me(c), room, $"{string.Join(", ", added)} 님을 초대했습니다");
            hub.Send(new { type = "rooms" }, changed.Members);
            return changed;
        });
        app.MapPost("/api/rooms/{room}/leave", (string room, HttpContext c) =>
        {
            var left = store.Leave(Me(c), room);
            voice.Sweep();
            hub.Send(new { type = "rooms" }, [.. left.Members!, Me(c).Id]);
            return Done();
        });

        app.MapGet("/api/rooms/{room}/messages", (string room, long? before, HttpContext c) => store.Page(Me(c), room, before ?? long.MaxValue, 50));
        app.MapGet("/api/rooms/{room}/media", (string room, HttpContext c) => store.Shared(Me(c), room));
        app.MapGet("/api/messages", (string? q, string? room, HttpContext c) => store.Search(Me(c), q, room));

        View Sent(View message)
        {
            hub.Send(new { type = "message", message }, store.Audience(message.Room));
            push.Message(message);
            keeper.Soon();
            return message;
        }
        View Changed(View message)
        {
            hub.Send(new { type = "change", message }, store.Audience(message.Room));
            keeper.Soon();
            return message;
        }
        View PostFile(Member me, string room, string temp, string? name, string? text, long reply)
        {
            var kept = store.Attach(temp, name);
            try { return Sent(store.Post(me, room, text, kept, reply)); }
            catch { store.Discard(kept); throw; }
        }

        app.MapPost("/api/rooms/{room}/messages", async (string room, MessageBody body, HttpContext c) =>
        {
            if (body.File is null && body.Media == 0) return Sent(store.Post(Me(c), room, body.Text, null, body.Reply));
            // 함께 쓰는 파일이나 다른 대화의 파일은 베껴서 보냄. 나중에 옮기거나 지워도 이 대화에는 남음.
            var (path, name) = body.File is null ? store.MediaOf(Me(c), body.Media) : (files.Existing(body.File), Path.GetFileName(body.File));
            await using var from = File.OpenRead(path);
            return await files.Receive(from, temp => PostFile(Me(c), room, temp, name, body.Text, body.Reply), c.RequestAborted);
        });
        app.MapPut("/api/rooms/{room}/media", (string room, string name, string? text, long? reply, string? part, HttpContext c) =>
            Take(files, part, c, temp => PostFile(Still(c, store), room, temp, name, text, reply ?? 0))).WithMetadata(new RequestSizeLimitAttribute(MaxPart));
        app.MapPost("/api/rooms/{room}/read", (string room, ReadBody body, HttpContext c) =>
        {
            if (store.MarkRead(Me(c), room, body.N)) hub.Send(new { type = "read", room, member = Me(c).Id, body.N }, store.Audience(room));
            return Done();
        });

        app.MapPatch("/api/messages/{n:long}", (long n, EditBody body, HttpContext c) => Changed(store.Edit(Me(c), n, body.Text)));
        app.MapDelete("/api/messages/{n:long}", (long n, HttpContext c) => Changed(store.Erase(Me(c), n)));
        app.MapPut("/api/messages/{n:long}/reaction", (long n, FaceBody body, HttpContext c) => Changed(store.React(Me(c), n, body.Face)));

        app.MapGet("/api/media/{n:long}", (long n, bool? show, HttpContext c) =>
        {
            var (path, name) = store.MediaOf(Me(c), n);
            return Give(c, path, name, show == true);
        });
        app.MapPost("/api/media/{n:long}/save", async (long n, FolderBody body, HttpContext c) =>
        {
            var (path, name) = store.MediaOf(Me(c), n);
            await using var from = File.OpenRead(path);
            var saved = await files.Receive(from, temp => files.Put(temp, $"{body.Folder}/{name}", unique: true), c.RequestAborted);
            log.Add(Me(c), "upload", saved);
            return new { path = saved };
        });
    }

    // ── 파일 ──

    static void MapFiles(WebApplication app, Store store, Files files, Activity log, Links links)
    {
        object Show(IEnumerable<Entry> entries) => entries.Select(e => new { e.Name, e.Path, e.Folder, e.Size, e.At, e.Items, by = log.By(e.Path) });

        app.MapGet("/api/files", (string? path) => Show(files.List(path)));
        app.MapGet("/api/recent", (bool? pictures) => Show(files.Recent(pictures == true)));
        app.MapGet("/api/search", (string? q) => Show(files.Search(q)));
        app.MapGet("/api/space", () => { var (used, free) = files.Space(); return new { used, free }; });

        // 큰 파일: 자리를 만들고, 나눠서 채운 다음, 그 번호(part)를 붙여 올리기를 부름. 끊겨도 받은 데부터 이어 감.
        app.MapPost("/api/parts", (long size, HttpContext c) => new { id = files.Begin(Me(c).Id, size) });
        app.MapGet("/api/parts/{id}", (string id, HttpContext c) => new { at = files.Reached(id, Me(c).Id) });
        app.MapPut("/api/parts/{id}", async (string id, long at, HttpContext c) => new { at = await files.Continue(id, Me(c).Id, at, c.Request.Body, c.RequestAborted) })
            .WithMetadata(new RequestSizeLimitAttribute(MaxPart));
        app.MapDelete("/api/parts/{id}", (string id, HttpContext c) =>
        {
            files.GiveUp(id, Me(c).Id);
            return Done();
        });

        app.MapPut("/api/files", (string path, bool? unique, string? part, HttpContext c) => Take(files, part, c, temp =>
        {
            var me = Still(c, store);
            var saved = files.Put(temp, path, unique == true);
            log.Add(me, "upload", saved);
            return new { path = saved };
        })).WithMetadata(new RequestSizeLimitAttribute(MaxPart));
        app.MapPost("/api/folders", (string path, HttpContext c) =>
        {
            var made = files.NewFolder(path);
            log.Add(Me(c), "folder", made);
            return new { path = made };
        });
        app.MapPost("/api/move", (MoveBody body, HttpContext c) =>
        {
            var moved = links.Move(body.From, body.To);
            log.Add(Me(c), "move", body.From!.Normalize().Trim('/'), moved);
            return new { path = moved };
        });
        app.MapPost("/api/copy", (string path, HttpContext c) =>
        {
            var copied = files.Copy(path);
            log.Add(Me(c), "copy", path.Normalize(), copied);
            return new { path = copied };
        });
        app.MapDelete("/api/files", (string path, HttpContext c) =>
        {
            log.Add(Me(c), "delete", links.Delete(path, Me(c).Name));
            return Done();
        });
        app.MapGet("/api/trash", () => files.Trash());
        app.MapPost("/api/trash/{id}", (string id, HttpContext c) =>
        {
            var back = files.PutBack(id);
            log.Add(Me(c), "restore", back);
            return new { path = back };
        });
        app.MapDelete("/api/trash/{id}", (string id, HttpContext c) =>
        {
            Owner(c); // 아주 없애는 것은 되돌릴 수 없으므로 주인만
            log.Add(Me(c), "purge", files.Forget(id).Path);
            return Done();
        });

        app.MapGet("/api/versions", (string path) => files.Versions(path));
        app.MapPost("/api/restore", (string path, string version, HttpContext c) =>
        {
            log.Add(Me(c), "version", files.Restore(path, version));
            return Done();
        });
        app.MapGet("/api/download", (string path, string? version, bool? show, HttpContext c) =>
            Give(c, version is null ? files.Existing(path) : files.OldFile(path, version), Path.GetFileName(path.Normalize()), show == true));
        app.MapGet("/api/zip", async (string[] path, HttpContext c) =>
        {
            if (path.Length is 0 or > 500) throw new Refused("받을 것을 골라 주세요.");
            foreach (var one in path) files.Any(one);
            var name = path.Length == 1 ? Path.GetFileName(path[0].Normalize()) : "모아 파일";
            c.Response.ContentType = "application/zip";
            c.Response.Headers.ContentDisposition = $"attachment; filename=\"moa.zip\"; filename*=UTF-8''{Uri.EscapeDataString(name + ".zip")}";
            await files.Zip(path, c.Response.Body, c.RequestAborted);
        });
    }

    /// <summary>올린 것을 받음. part가 있으면 나눠서 미리 올려 둔 것.</summary>
    static Task<T> Take<T>(Files files, string? part, HttpContext c, Func<string, T> keep) =>
        part is null ? files.Receive(c.Request.Body, keep, c.RequestAborted) : files.Finish(part, Me(c).Id, keep);

    static IResult Give(HttpContext c, string full, string name, bool show)
    {
        if (!show || !Shows.TryGetValue(Path.GetExtension(name), out var type))
            return Results.File(full, "application/octet-stream", name, enableRangeProcessing: true);
        if (type == "application/pdf") c.Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'"; // 모아 화면 안에서만
        return Results.File(full, type, enableRangeProcessing: true);
    }

    // ── 모두가 쓰는 것 ──

    static IResult Done() => Results.Json(new { ok = true });
    static Member Me(HttpContext c) => (Member)c.Items["me"]!;
    /// <summary>지금 물은 기기의 로그인.</summary>
    static string Login(HttpContext c) => (string)c.Items["login"]!;

    static void Owner(HttpContext c)
    {
        if (!Me(c).Owner) throw Refused.NotAllowed("주인만 할 수 있습니다.");
    }

    /// <summary>큰 파일을 올리는 사이에 내보내졌으면 받아 둔 것을 버림.</summary>
    static Member Still(HttpContext c, Store store) => store.Here(Me(c).Id) ? Me(c) : throw Refused.Stranger("초대 주소로 들어와 주세요.");

    static void Remember(HttpContext c, string token) => c.Response.Cookies.Append(Cookie, token, new()
    {
        HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/", MaxAge = TimeSpan.FromDays(180),
        Secure = c.Request.Headers["X-Forwarded-Proto"] == "https",
    });

    /// <summary>모든 대답에 붙는 머리글. 화면은 모아가 준 것만 돌리고 불러옴.</summary>
    internal static Task Dress(HttpContext c, RequestDelegate next)
    {
        var headers = c.Response.Headers;
        headers.ContentSecurityPolicy = $"default-src 'self'; connect-src 'self' {Reach}; img-src 'self' blob:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
        headers.XContentTypeOptions = "nosniff";
        headers["Referrer-Policy"] = "no-referrer";
        headers.CacheControl = "no-store";
        return next(c);
    }

    /// <summary>모든 요청이 지나는 문. /api는 들어오기(join, back, knock) 말고는 전부 로그인이 있어야 함.</summary>
    static async Task Guard(HttpContext c, RequestDelegate next, Store store, Tickets tickets)
    {
        var pass = Carried(c.Request);
        if (pass is not null || HttpMethods.IsOptions(c.Request.Method) && c.Request.Headers.AccessControlRequestMethod.Count > 0 && c.Request.Path.StartsWithSegments("/api"))
        {
            // 표를 들고 온 앱에만 답을 읽게 함. 쿠키는 받지 않으므로 다른 사이트가 남의 로그인으로 들여다볼 수 없음.
            c.Response.Headers.AccessControlAllowOrigin = c.Request.Headers.Origin;
            c.Response.Headers.Vary = "Origin";
            c.Response.Headers.AccessControlExposeHeaders = "Content-Disposition, Content-Range, Accept-Ranges, ETag";
            if (pass is null)
            {
                c.Response.Headers.AccessControlAllowMethods = "GET, POST, PUT, PATCH, DELETE";
                c.Response.Headers.AccessControlAllowHeaders = "Authorization, Content-Type, Range";
                c.Response.Headers.AccessControlMaxAge = "7200";
                c.Response.StatusCode = StatusCodes.Status204NoContent;
                return;
            }
        }
        if (Devices.Guarded(c.Request.Path) && !Devices.Fits(c.Request)) { await Devices.Refuse(c); return; }
        try
        {
            if (c.WebSockets.IsWebSocketRequest && c.Request.Query["ticket"].ToString() is { Length: > 0 } ticket) pass = tickets.Take(ticket) ?? throw Refused.Stranger("초대 주소로 들어와 주세요.");
            var who = pass is null ? store.Who(c.Request.Cookies[Cookie]) : store.Carries(pass) ?? throw Refused.Stranger("이 아이폰의 로그인이 풀렸습니다.");
            var changes = !(HttpMethods.IsGet(c.Request.Method) || HttpMethods.IsHead(c.Request.Method));
            if (pass is null && (changes || c.WebSockets.IsWebSocketRequest) && !SameOrigin(c.Request)) throw Refused.NotAllowed("다른 사이트에서 온 요청이라 막았습니다.");
            if (c.Request.Path.StartsWithSegments("/api") && c.Request.Path != "/api/join" && c.Request.Path != "/api/back" && !c.Request.Path.StartsWithSegments("/api/knock"))
                (c.Items["me"], c.Items["login"]) = who ?? throw Refused.Stranger("초대 주소로 들어와 주세요.");
            await next(c);
        }
        catch (Exception e) when (!c.Response.HasStarted && e is Refused or BadHttpRequestException or IOException or UnauthorizedAccessException)
        {
            if (c.RequestAborted.IsCancellationRequested) return;
            var (status, message) = e switch
            {
                Refused refused => (refused.Status, refused.Message),
                BadHttpRequestException { StatusCode: 413 } => (413, "한 번에 보내기에는 너무 큽니다."),
                BadHttpRequestException bad => (bad.StatusCode, "잘못된 요청입니다."),
                _ => (500, "파일을 읽거나 쓰지 못했습니다. 디스크 공간과 폴더 권한을 확인해 주세요."),
            };
            if (status == 500) Console.Error.WriteLine($"오류: {e.Message}");
            c.Response.Headers.ContentDisposition = default;
            c.Response.StatusCode = status;
            await c.Response.WriteAsJsonAsync(new { error = message });
        }
    }

    internal static bool SameOrigin(HttpRequest request)
    {
        var origin = request.Headers.Origin.ToString();
        return origin == "" || Uri.TryCreate(origin, UriKind.Absolute, out var uri)
            && uri.Authority.Equals(request.Host.Value, StringComparison.OrdinalIgnoreCase);
    }

    /// <param name="visiting">다른 사람의 모아를 보여 주는 화면(Guests.cs). 화면이 그런 줄 알게 적어 둠.</param>
    internal static void MapScreens(WebApplication app, bool visiting = false)
    {
        var all = Assembly.GetExecutingAssembly();
        foreach (var name in all.GetManifestResourceNames())
        {
            var type = Path.GetExtension(name) switch
            {
                ".html" => "text/html; charset=utf-8", ".js" => "text/javascript; charset=utf-8", ".css" => "text/css; charset=utf-8", ".svg" => "image/svg+xml",
                ".png" => "image/png", ".webmanifest" => "application/manifest+json", _ => null,
            };
            if (type is null) continue;
            using var stream = all.GetManifestResourceStream(name)!;
            var bytes = new byte[stream.Length];
            stream.ReadExactly(bytes);
            if (visiting && name == "index.html") bytes = Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(bytes).Replace("<html ", "<html data-visiting ", StringComparison.Ordinal));
            app.MapGet(name == "index.html" ? "/" : $"/{name}", (HttpContext c) =>
            {
                c.Response.Headers.AccessControlAllowOrigin = "*"; // 전에 쓰던 주소의 화면이 새 주소에 닿는지 보고, 홈 화면의 앱이 새 화면을 받아 감
                c.Response.Headers.AccessControlExposeHeaders = "Content-Security-Policy";
                // 홈 화면에 담길 때 그 앱의 표를 첫 주소에 넣음.
                if (name == "app.webmanifest" && c.Request.Query["back"].ToString() is { Length: 48 } back && back.All(char.IsAsciiHexDigitLower))
                    return Results.Bytes(Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(bytes).Replace("\"start_url\": \"/\"", $"\"start_url\": \"/#back={back}\"", StringComparison.Ordinal)), type);
                return Results.Bytes(bytes, type);
            });
        }
    }
}
