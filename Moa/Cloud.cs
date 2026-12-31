using System.ComponentModel;
using System.Diagnostics;
using System.Formats.Tar;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Moa;

/// <summary>
/// 클라우드(Cloudflare의 무료 길)에 이어 밖에서 들어올 수 있게 함. 계정도 서버도 필요 없고, 이 Mac에서 나가는 연결만 씀.
/// 처음 받은 주소를 적어 두고 켤 때마다 다시 쓰므로, 한 번 보낸 주소는 계속 통함.
/// </summary>
sealed class Cloud(string data, int port, Action changed, CancellationToken stopping)
{
    const string Signer = "anchor apple generic and certificate leaf[subject.OU] = \"68WVV388M8\""; // Cloudflare의 애플 개발자 번호

    /// <param name="Host">받아 둔 주소.</param>
    /// <param name="Token">그 주소를 다시 쓸 때 내는 표.</param>
    record Kept(bool Off = false, string? Host = null, string? Token = null);
    record Borrowed(Lent Result);
    record Lent(string Id, string Hostname, string Account_tag, string Secret);

    /// <summary>시험할 때만 씀. "off"면 잇지 않고, "주소|프로그램"이면 진짜 클라우드 대신 그것을 씀.</summary>
    static readonly string? Pretend = Environment.GetEnvironmentVariable("MOA_CLOUD");

    static readonly Regex Joined = new(@"^(\S+ )?INF Registered tunnel connection"), Refusal = new(@"^(\S+ )?ERR Register tunnel error.*Unauthorized");
    /// <summary>이만큼 해도 안 이어지면 와이파이를 바꿔 보라고 알림. 느려도 보통은 이어진 뒤이고, 사람이 고장으로 여기기 전.</summary>
    static readonly TimeSpan Patience = TimeSpan.FromSeconds(Pretend is null ? 60 : 3);

    readonly string file = Path.Combine(data, "cloud.json"), folder = Path.Combine(data, "cloud");
    readonly SemaphoreSlim one = new(1);
    Kept kept = Read(Path.Combine(data, "cloud.json"));
    CancellationTokenSource? stop;
    Task running = Task.CompletedTask;

    public string State => stop is null ? "off" : Since is null ? "waiting" : "on";
    public string? Url => stop is null || kept.Host is null ? null : Site(kept.Host);
    /// <summary>잇는 동안 화면에 보일 말.</summary>
    public string? Step { get; private set; }
    public string? Problem { get; private set; }
    public DateTimeOffset? Since { get; private set; }
    public Task Finished => running;

    static string Site(string host) => host.StartsWith("localhost:", StringComparison.Ordinal) ? $"http://{host}/" : $"https://{host}/";

    static Kept Read(string file)
    {
        try { return File.Exists(file) ? JsonSerializer.Deserialize<Kept>(File.ReadAllText(file), Disk.Json) ?? new() : new(); }
        catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException) { return new(); } // 새 주소를 받으면 됨
    }

    /// <summary>끄지 않은 한 늘 이어 둠.</summary>
    public void Start()
    {
        if (stop is not null || kept.Off || Pretend == "off" || !OperatingSystem.IsMacOS()) return;
        stop = CancellationTokenSource.CreateLinkedTokenSource(stopping);
        (Step, Problem) = ("클라우드에 잇는 중", null);
        var token = stop.Token;
        running = Task.Run(() => Run(token), CancellationToken.None);
    }

    /// <summary>자기 서버를 쓰는 동안처럼 잠깐 쉼. 끈 것으로 적지는 않음.</summary>
    public async Task Rest()
    {
        stop?.Cancel();
        await running;
        (stop, Since, Step, Problem) = (null, null, null, null);
    }

    public async Task Set(bool on)
    {
        await one.WaitAsync(stopping);
        try
        {
            Keep(kept with { Off = !on });
            if (on) Start();
            else await Rest();
        }
        finally
        {
            one.Release();
        }
        changed();
    }

    void Keep(Kept now)
    {
        Disk.Replace(file, now);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        kept = now;
    }

    void Tell(string? step, string? problem)
    {
        if (Step == step && Problem == problem) return;
        (Step, Problem) = (step, problem);
        changed();
    }

    async Task Run(CancellationToken stop)
    {
        var wait = 1;
        while (!stop.IsCancellationRequested)
        {
            var began = DateTimeOffset.UtcNow;
            try
            {
                await Hold(stop);
                Tell("클라우드에 다시 잇는 중", Problem);
            }
            catch (Exception) when (stop.IsCancellationRequested) { }
            catch (Exception e) when (e is HttpRequestException or IOException or UnauthorizedAccessException or OperationCanceledException or JsonException or Win32Exception or InvalidDataException or Refused)
            {
                Console.Error.WriteLine($"클라우드에 잇지 못함, 계속 다시 시도합니다: {e.Message}");
                Tell("클라우드에 다시 잇는 중", e is Refused ? e.Message : e is IOException or UnauthorizedAccessException ? "클라우드에 잇는 프로그램을 저장하지 못했습니다. 디스크 공간을 확인해 주세요."
                    : "클라우드에 닿지 않습니다. 인터넷 연결을 확인해 주세요. 이어질 때까지 계속 다시 해 봅니다.");
            }
            finally
            {
                if (Since is not null) { Since = null; changed(); }
            }
            wait = DateTimeOffset.UtcNow - began > TimeSpan.FromMinutes(2) ? 1 : Math.Min(wait * 2, 60); // 잘 이어져 있다 끊긴 것이면 바로, 켜자마자 끊기는 것이면 점점 뜸하게
            try { await Task.Delay(TimeSpan.FromSeconds(wait), stop); }
            catch (OperationCanceledException) { }
        }
    }

    /// <summary>한 번 잇고, 끊어질 때까지 붙들고 있음.</summary>
    async Task Hold(CancellationToken stop)
    {
        var program = await Program(stop);
        var fresh = kept.Host is null;
        if (fresh)
        {
            Tell("주소를 받는 중", Problem);
            await Borrow(stop);
        }
        Tell("클라우드에 잇는 중", Problem);
        using var process = Launch(program);
        var gone = false;
        var joined = new TaskCompletionSource();
        process.ErrorDataReceived += (_, e) =>
        {
            // 줄 안에는 들어온 사람이 연 주소도 적히므로 정해진 자리에 있는 말만 믿음.
            if (e.Data is null) return;
            if (Joined.IsMatch(e.Data)) joined.TrySetResult();
            if (Refusal.IsMatch(e.Data)) { gone = true; joined.TrySetResult(); }
        };
        process.OutputDataReceived += (_, _) => { };
        process.BeginErrorReadLine();
        process.BeginOutputReadLine();
        try
        {
            // 새 주소를 이어지기 전에 두드리면 클라우드가 "없는 곳"으로 한동안 외워 버림. 이어졌다는 말을 듣고, 퍼질 틈을 준 다음 확인함.
            await Task.WhenAny(joined.Task, process.WaitForExitAsync(stop), Task.Delay(TimeSpan.FromSeconds(Pretend is null ? 20 : 2), stop));
            if (fresh && Pretend is null) await Task.Delay(TimeSpan.FromSeconds(3), stop);
            Stopwatch bad = Stopwatch.StartNew(), tried = Stopwatch.StartNew();
            while (!process.HasExited && !gone)
            {
                var reached = await Reach(stop);
                if (reached != false) bad.Restart();
                if (reached == true) tried.Restart();
                if (reached == true && Since is null)
                {
                    Since = DateTimeOffset.UtcNow;
                    Console.WriteLine($"클라우드에 이어짐: {Url}");
                    Tell(null, null);
                }
                else if (reached != true && Since is not null)
                {
                    Since = null;
                    Tell("클라우드에 다시 잇는 중", reached is null ? "인터넷이 끊겼습니다. 다시 이어지면 저절로 이어집니다." : null);
                }
                else if (reached is null) Tell(Step, "클라우드에 닿지 않습니다. 인터넷 연결을 확인해 주세요. 이어질 때까지 계속 다시 해 봅니다.");
                else if (Since is null && !joined.Task.IsCompleted && bad.Elapsed > Patience) // 웹은 되는데 클라우드로 가는 길만 막힌 곳
                    Tell(Step, "이 인터넷에서는 클라우드에 이어지지 않습니다. 다른 와이파이에서 해 보세요. 쓰던 주소는 그대로 두고 계속 다시 해 봅니다.");
                // 이어졌는데도 오래 이 주소만 안 되면 주소가 거둬진 것. 이어지지도 않았으면 주소 탓이 아니므로 버리지 않음.
                if (joined.Task.IsCompleted && bad.Elapsed > TimeSpan.FromMinutes(30)) gone = true;
                using var pause = CancellationTokenSource.CreateLinkedTokenSource(stop);
                await Task.WhenAny(process.WaitForExitAsync(pause.Token), Task.Delay(Since is null ? (int)Math.Clamp(tried.ElapsedMilliseconds / 20, 1000, 25000) : 25000, pause.Token));
                await pause.CancelAsync();
                stop.ThrowIfCancellationRequested();
            }
        }
        finally
        {
            await End(process);
        }
        if (gone) Keep(kept with { Host = null, Token = null });
    }

    // ── 잇는 프로그램(cloudflared) ──

    async Task<string> Program(CancellationToken stop)
    {
        if (Pretend is not null) return Pretend.Split('|')[1];
        var program = Path.Combine(folder, "cloudflared");
        Directory.CreateDirectory(folder);
        var have = File.Exists(program) && await Genuine(program, stop);
        if (have && File.GetLastWriteTimeUtc(program) > DateTime.UtcNow.AddDays(-60)) return program;
        try
        {
            await Download(program + ".new", stop);
            if (!await Genuine(program + ".new", stop)) throw new Refused(HttpStatusCode.InternalServerError, "받은 프로그램이 진짜인지 확인되지 않아 쓰지 않았습니다. 다시 받아 봅니다.");
            File.Move(program + ".new", program, overwrite: true);
        }
        catch (Exception e) when (have && e is HttpRequestException or IOException or InvalidDataException or Refused) { } // 새것을 못 받았으면 쓰던 것으로
        finally
        {
            File.Delete(program + ".new");
        }
        return program;
    }

    async Task Download(string to, CancellationToken stop)
    {
        var kind = RuntimeInformation.OSArchitecture == Architecture.Arm64 ? "arm64" : "amd64";
        using var web = new HttpClient();
        using var response = await web.GetAsync($"https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-{kind}.tgz", HttpCompletionOption.ResponseHeadersRead, stop);
        response.EnsureSuccessStatusCode();
        var whole = response.Content.Headers.ContentLength ?? 0;
        await using var pack = new FileStream(to + ".tgz", FileMode.Create, FileAccess.ReadWrite, FileShare.None, 1 << 16, FileOptions.DeleteOnClose);
        await using (var body = await response.Content.ReadAsStreamAsync(stop))
        {
            var buffer = new byte[1 << 16];
            for (int got; (got = await body.ReadAsync(buffer, stop)) > 0;)
            {
                await pack.WriteAsync(buffer.AsMemory(0, got), stop);
                if (whole > 0) Tell($"클라우드에 이을 준비를 하는 중 ({pack.Length * 10 / whole * 10}%)", null);
            }
        }
        pack.Position = 0;
        await using var open = new GZipStream(pack, CompressionMode.Decompress);
        await using var tar = new TarReader(open);
        while (await tar.GetNextEntryAsync(cancellationToken: stop) is { } entry)
            if (entry is { EntryType: TarEntryType.RegularFile, Name: "cloudflared" or "./cloudflared" })
            {
                await entry.ExtractToFileAsync(to, overwrite: true, stop);
                if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(to, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
                return;
            }
        throw new InvalidDataException("받은 묶음에 프로그램이 없습니다.");
    }

    /// <summary>Cloudflare가 서명한 그대로인지.</summary>
    static async Task<bool> Genuine(string program, CancellationToken stop)
    {
        using var check = Process.Start(new ProcessStartInfo("/usr/bin/codesign", ["--verify", "--strict", $"-R={Signer}", program]) { RedirectStandardError = true })!;
        await check.StandardError.ReadToEndAsync(stop);
        await check.WaitForExitAsync(stop);
        return check.ExitCode == 0;
    }

    /// <summary>주소 하나를 빌림. cloudflared가 하는 것과 같은 물음인데, 표를 적어 두려고 여기서 함.</summary>
    async Task Borrow(CancellationToken stop)
    {
        using var web = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
        using var response = await web.PostAsync($"{Pretend?.Split('|')[0] ?? "https://api.trycloudflare.com"}/tunnel", new StringContent("", Encoding.UTF8, "application/json"), stop);
        if (response.StatusCode == HttpStatusCode.TooManyRequests) throw new Refused(HttpStatusCode.TooManyRequests, "클라우드가 지금 붐빕니다. 잠시 뒤에 저절로 다시 해 봅니다.");
        response.EnsureSuccessStatusCode();
        var lent = (await response.Content.ReadFromJsonAsync<Borrowed>(stop))?.Result;
        if (lent is not { Hostname.Length: > 0, Secret.Length: > 0 }) throw new InvalidDataException("클라우드가 주소를 주지 않았습니다.");
        Keep(kept with { Host = lent.Hostname, Token = Convert.ToBase64String(JsonSerializer.SerializeToUtf8Bytes(new { a = lent.Account_tag, t = lent.Id, s = lent.Secret })) });
    }

    /// <summary>모아가 갑자기 죽어도 켜 둔 프로그램이 남지 않게, 모아와 이은 줄(표준 입력)이 끊기면 스스로 끝나게 함.</summary>
    public const string Tied = "exec 3<&0; (cat <&3; kill $$) >/dev/null 2>&1 & exec \"$0\" \"$@\" </dev/null 3<&-";

    Process Launch(string program)
    {
        var home = Path.Combine(folder, "home"); // 이 Mac에 다른 cloudflared 설정이 있어도 섞이지 않게
        Directory.CreateDirectory(home);
        var start = new ProcessStartInfo("/bin/sh", ["-c", Tied, program, "tunnel", "--no-autoupdate", "--grace-period", "1s", "--metrics", "localhost:0", "run", "--url", $"http://localhost:{port}"])
        {
            RedirectStandardInput = true, RedirectStandardError = true, RedirectStandardOutput = true, WorkingDirectory = home,
        };
        start.Environment["HOME"] = home;
        start.Environment["TUNNEL_TOKEN"] = kept.Token;
        return Process.Start(start)!;
    }

    static async Task End(Process process)
    {
        process.StandardInput.Close();
        using var late = new CancellationTokenSource(TimeSpan.FromSeconds(4)); // 맥은 끌 때 앱을 오래 기다려 주지 않으므로, 얌전히 안 끝나면 그냥 끝냄
        try { await process.WaitForExitAsync(late.Token); }
        catch (OperationCanceledException) { process.Kill(); }
    }

    /// <summary>밖에서 하듯이 주소로 들어와 봄. false면 인터넷은 되는데 이 주소가 안 되는 것, null이면 인터넷이 안 되는 것.</summary>
    async Task<bool?> Reach(CancellationToken stop)
    {
        var host = kept.Host!;
        // 이름이 퍼지기 전에 Mac에 물으면 "없는 이름"으로 한동안 외워 버림. 클라우드의 문은 모두 같으므로 이름을 묻지 않고 바로 감.
        using var straight = new SocketsHttpHandler
        {
            ConnectCallback = async (context, quit) =>
            {
                var socket = new Socket(SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
                try
                {
                    await socket.ConnectAsync(context.DnsEndPoint.Host == host ? new DnsEndPoint("api.trycloudflare.com", 443) : context.DnsEndPoint, quit);
                    return new NetworkStream(socket, ownsSocket: true);
                }
                catch { socket.Dispose(); throw; }
            },
        };
        using var web = new HttpClient(straight) { Timeout = TimeSpan.FromSeconds(12) };
        try
        {
            using var response = await web.GetAsync(Site(host) + "mark.svg", stop);
            return response is { IsSuccessStatusCode: true, Content.Headers.ContentType.MediaType: "image/svg+xml" };
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException && !stop.IsCancellationRequested) { return null; }
    }
}
