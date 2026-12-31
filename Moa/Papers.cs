using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Moa;

/// <summary>
/// 문서와 영상을 작은 그림과 미리 보기로 바꾸고, 파일 안의 말을 찾음. 맥에 든 프로그램(qlmanage, textutil, mdfind)만 숨겨서 씀.
/// 만든 것은 자료 폴더에 두었다가 다시 쓰고, 200MB가 넘으면 오래 안 본 것부터 치움.
/// </summary>
sealed class Papers : IDisposable
{
    const long Room = 200L << 20, Whole = 30L << 20;
    static readonly TimeSpan Patience = TimeSpan.FromSeconds(8); // 깨진 파일을 주면 qlmanage가 끝나지 않음
    static readonly HashSet<string> Draws = Set(".pdf .doc .docx .xls .xlsx .ppt .pptx .hwp .hwpx .pages .numbers .key .rtf .odt .txt .md .csv .mp4 .mov .m4v");
    static readonly HashSet<string> Office = Set(".docx .xls .xlsx .ppt .pptx"), Words = Set(".rtf .doc .docx .odt"), Pictures = Set(".hwp .hwpx .pages .numbers .key");
    static readonly HashSet<string> Plain = Set(".txt .md .csv .json .xml .html .css .js .ts .cs .swift .py .yml .yaml .log");
    static HashSet<string> Set(string all) => new(all.Split(' '), StringComparer.OrdinalIgnoreCase);

    readonly string root, shelf;
    readonly Files files;
    readonly SemaphoreSlim two = new(2); // 게임을 하는 동안에도 맥이 버벅이지 않게 한 번에 둘까지만
    readonly CancellationTokenSource quit = new();
    readonly ConcurrentDictionary<string, Lazy<Task<string?>>> making = [];
    readonly ConcurrentDictionary<string, byte> cannot = []; // 켜져 있는 동안 다시 해 보지 않을 것
    readonly ConcurrentDictionary<string, int> failed = new(StringComparer.OrdinalIgnoreCase); // 종류마다 내리 못 그린 횟수. 한 번이라도 되면 음수로 둠

    public Papers(string folder, string data, Files files)
    {
        (root, shelf, this.files) = (Path.TrimEndingDirectorySeparator(folder), Path.Combine(data, "papers"), files);
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        Directory.CreateDirectory(shelf);
        foreach (var left in Directory.EnumerateDirectories(shelf)) Directory.Delete(left, recursive: true); // 만들다 꺼진 것
    }

    public void Dispose() => quit.Cancel();

    // ── 그림과 미리 보기 ──

    /// <param name="full">함께 쓰는 폴더 안에 있는 것으로 확인된 자리(Files.Existing).</param>
    public Task<string?> Small(string full) => Draws.Contains(Path.GetExtension(full)) ? Keep(full, "small", async temp => await Picture(await White(full, temp), temp, 400)) : Task.FromResult<string?>(null);

    /// <summary>크게 볼 것. 글이나 표는 .html, 나머지는 첫 쪽 그림(.png).</summary>
    public Task<string?> Big(string full)
    {
        var end = Path.GetExtension(full);
        if (!Office.Contains(end) && !Words.Contains(end) && !Pictures.Contains(end)) return Task.FromResult<string?>(null);
        return Keep(full, "big", async temp =>
        {
            var made = Office.Contains(end) ? await Pages(full, temp) : null;
            if (made is null && Words.Contains(end)) made = await Text(full, temp);
            return made ?? (Words.Contains(end) ? null : await Picture(full, temp, 1600));
        });
    }

    /// <summary>자리, 크기, 바꾼 때가 같으면 전에 만든 것을 씀. 같은 것을 한꺼번에 여럿이 달라고 해도 한 번만 만듦.</summary>
    async Task<string?> Keep(string full, string kind, Func<string, Task<string?>> make)
    {
        if (!OperatingSystem.IsMacOS()) return null;
        var from = new FileInfo(full);
        var end = from.Extension;
        var key = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"1\n{kind}\n{full}\n{from.Length}\n{from.LastWriteTimeUtc.Ticks}")));
        foreach (var kept in new[] { ".png", ".html" }.Select(e => Path.Combine(shelf, key + e)))
            if (File.Exists(kept))
            {
                File.SetLastWriteTimeUtc(kept, DateTime.UtcNow);
                return kept;
            }
        if (from.Length == 0 || cannot.ContainsKey(key) || failed.GetValueOrDefault(end) >= 3) return null;
        try
        {
            return await making.GetOrAdd(key, _ => new(async () =>
            {
                await two.WaitAsync(quit.Token);
                var temp = Path.Combine(shelf, Guid.NewGuid().ToString("N"));
                try
                {
                    Directory.CreateDirectory(temp);
                    string? made;
                    try { made = await make(temp); }
                    catch (TimeoutException) { made = null; }
                    if (made is null)
                    {
                        cannot[key] = 0;
                        failed.AddOrUpdate(end, 1, (_, n) => n < 0 ? n : n + 1);
                        return null;
                    }
                    failed[end] = -1;
                    var kept = Path.Combine(shelf, key + Path.GetExtension(made));
                    File.Move(made, kept, overwrite: true);
                    Tidy();
                    return kept;
                }
                finally
                {
                    two.Release();
                    if (Directory.Exists(temp)) Directory.Delete(temp, recursive: true);
                }
            })).Value;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or OperationCanceledException or System.ComponentModel.Win32Exception) { return null; }
        finally { making.TryRemove(key, out _); }
    }

    void Tidy()
    {
        var all = new DirectoryInfo(shelf).GetFiles();
        var sum = all.Sum(f => f.Length);
        if (sum <= Room) return;
        foreach (var old in all.OrderBy(f => f.LastWriteTimeUtc).TakeWhile(_ => sum > Room / 4 * 3))
        {
            sum -= old.Length;
            old.Delete();
        }
    }

    async Task<string?> Picture(string full, string temp, int size)
    {
        await Run("/usr/bin/qlmanage", ["-t", "-s", $"{size}", "-o", temp, full], Patience);
        return Directory.EnumerateFiles(temp, "*.png").FirstOrDefault();
    }

    /// <summary>글은 맥이 어두운 화면이면 까맣게 그려지므로, 늘 흰 종이인 문서로 바꿔서 그리게 함.</summary>
    async Task<string> White(string full, string temp)
    {
        var (kind, made) = (Path.GetExtension(full)[1..].ToLowerInvariant(), Path.Combine(temp, "page.docx"));
        if (kind is "txt" or "md")
        {
            var head = new byte[8192];
            using (var from = File.OpenRead(full)) head = head[..from.ReadAtLeast(head, head.Length, throwOnEndOfStream: false)];
            var start = Path.Combine(temp, "page.txt");
            await File.WriteAllTextAsync(start, string.Join('\n', Read(head).Split('\n').Take(40)));
            return await Run("/usr/bin/textutil", ["-convert", "docx", "-format", "txt", "-inputencoding", "UTF-8", "-fontsize", "34", "-output", made, "--", start], Patience) ? made : full;
        }
        return kind is "rtf" or "odt" && await Run("/usr/bin/textutil", ["-convert", "docx", "-format", kind, "-noload", "-output", made, "--", full], Patience) ? made : full;
    }

    async Task<string?> Text(string full, string temp)
    {
        var (made, kind) = (Path.Combine(temp, "page.html"), Path.GetExtension(full)[1..].ToLowerInvariant());
        // 종류를 못박아 다른 것으로 읽지 않게 하고, 딸린 것(-noload)은 불러오지 않음.
        if (!await Run("/usr/bin/textutil", ["-convert", "html", "-format", kind, "-noload", "-encoding", "UTF-8", "-output", made, "--", full], Patience) || !File.Exists(made) || new FileInfo(made).Length > Whole) return null;
        await File.WriteAllTextAsync(made, "<style>body{max-width:720px;margin:0 auto;padding:36px 28px;font-family:-apple-system,'Apple SD Gothic Neo',sans-serif;line-height:1.5;overflow-wrap:anywhere}img{max-width:100%}</style>" + Bare(await File.ReadAllTextAsync(made)));
        return made;
    }

    static readonly TimeSpan Look = TimeSpan.FromSeconds(3);
    static readonly Regex Script = new(@"<script\b.*?</script\s*>|<!DOCTYPE[^>]*>", RegexOptions.IgnoreCase | RegexOptions.Singleline, Look);
    static readonly Regex Style = new(@"<link\b[^>]*?href=""(Attachment\d+\.css)""[^>]*>", RegexOptions.IgnoreCase, Look);
    static readonly Regex Image = new(@"src=""(Attachment\d+\.(png|jpe?g|gif|tiff?|bmp))""", RegexOptions.IgnoreCase, Look);
    static readonly Regex Tab = new(@"<div class=""TabHeader"">(.*?)</div><a href=""(Attachment\d+\.html)"">", RegexOptions.IgnoreCase | RegexOptions.Singleline, Look);
    static readonly Regex Styles = new(@"<style[^>]*>(.*?)</style>", RegexOptions.IgnoreCase | RegexOptions.Singleline, Look);
    static readonly Regex Body = new(@"<body[^>]*>(.*)</body>", RegexOptions.IgnoreCase | RegexOptions.Singleline, Look);
    const string Sheet = "<style>body{font-family:-apple-system,'Apple SD Gothic Neo',sans-serif;margin:16px}@media(min-width:900px){body{zoom:1.2}}h2{font-size:17px;margin:22px 0 8px}</style>";
    static string Bare(string html) => Script.Replace(html, "");

    /// <summary>표와 발표는 맥이 미리 보기로 그린 것을 받아 한 장으로 묶음. 스크립트는 빼고, 보낼 때도 막음(App.MapPapers).</summary>
    async Task<string?> Pages(string full, string temp)
    {
        await Run("/usr/bin/qlmanage", ["-p", "-o", temp, full], Patience);
        if (Directory.EnumerateDirectories(temp, "*.qlpreview").FirstOrDefault() is not { } made || !File.Exists(Path.Combine(made, "Preview.html"))) return null;
        if (Directory.EnumerateFiles(made, "*.*").Sum(f => new FileInfo(f).Length) > Whole) return null;
        string One(string name)
        {
            var html = Bare(File.ReadAllText(Path.Combine(made, name)));
            html = Style.Replace(html, m => File.Exists(Path.Combine(made, m.Groups[1].Value)) ? $"<style>{File.ReadAllText(Path.Combine(made, m.Groups[1].Value))}</style>" : "");
            return Image.Replace(html, m => File.Exists(Path.Combine(made, m.Groups[1].Value)) ? $"src=\"data:image/{m.Groups[2].Value.ToLowerInvariant().Replace("jpg", "jpeg")};base64,{Convert.ToBase64String(File.ReadAllBytes(Path.Combine(made, m.Groups[1].Value)))}\"" : "");
        }
        try
        {
            var all = One("Preview.html");
            var tabs = Tab.Matches(all);
            if (tabs.Count > 0)
            {
                // 표가 여러 장이면 이름을 붙여 차례로 이음. 장마다 같은 이름의 모양을 쓰므로 그 장 안에서만 듣게 가둠.
                var text = new StringBuilder(Sheet);
                foreach (var (tab, i) in tabs.Take(30).Select((t, i) => (t, i)))
                {
                    var page = One(tab.Groups[2].Value);
                    text.Append($"<h2>{tab.Groups[1].Value}</h2><style>#p{i}{{{string.Concat(Styles.Matches(page).Select(s => s.Groups[1].Value))}}}</style><div id=\"p{i}\">{Styles.Replace(Body.Match(page).Groups[1].Value, "")}</div>");
                }
                all = text.ToString();
            }
            else if (Path.GetExtension(full).StartsWith(".xls", StringComparison.OrdinalIgnoreCase)) all = Sheet + all;
            // 쪽 너비가 정해져 있어 가운데에 두고, 큰 화면에서는 키우고 아이폰에서는 줄여 보임. 바탕색을 적지 않은 발표는 흰 종이로.
            else all = "<style>html{background:#e4e9ee}div.slide{background:#fff}</style>" + all + "<style>body{width:fit-content;margin:0 auto!important;background:none}body>div:not(.slide){background:#fff}@media(min-width:900px){body{zoom:1.3}}@media(max-width:640px){body{zoom:.5}}</style>";
            var page_ = Path.Combine(temp, "page.html");
            await File.WriteAllTextAsync(page_, "<meta charset=\"utf-8\">" + all);
            return page_;
        }
        catch (RegexMatchTimeoutException) { return null; }
    }

    /// <summary>잘 끝났으면 참. 오래 걸리면 끊고 TimeoutException을 냄. 자리는 늘 /로 시작하므로 이름이 -로 시작해도 고르는 말로 읽히지 않음.</summary>
    async Task<bool> Run(string program, string[] args, TimeSpan patience, List<string>? said = null)
    {
        using var late = CancellationTokenSource.CreateLinkedTokenSource(quit.Token);
        late.CancelAfter(patience);
        using var p = Process.Start(new ProcessStartInfo("/bin/sh", ["-c", Cloud.Tied, program, .. args]) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = shelf })!;
        try
        {
            try { p.PriorityClass = ProcessPriorityClass.BelowNormal; }
            catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { } // 벌써 끝남
            var rest = p.StandardError.BaseStream.CopyToAsync(Stream.Null, late.Token);
            while (await p.StandardOutput.ReadLineAsync(late.Token) is { } line)
                if (said is { Count: < 1000 }) said.Add(line);
            await rest;
            await p.WaitForExitAsync(late.Token);
            return p.ExitCode == 0;
        }
        catch (OperationCanceledException)
        {
            try { p.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) { }
            quit.Token.ThrowIfCancellationRequested();
            throw new TimeoutException();
        }
        finally { p.StandardInput.Close(); }
    }

    // ── 파일 안에서 찾기 ──

    /// <summary>맥이 미리 읽어 둔 것(문서, PDF)에서 찾고, 작은 글 파일은 맥이 아직 못 읽었을 수 있어 곧바로 훑음.</summary>
    public async Task<List<Entry>> Inside(string? words, CancellationToken stop)
    {
        var find = (words ?? "").Normalize().Trim();
        if (!OperatingSystem.IsMacOS() || find.Length is < 2 or > 100 || find.Any(char.IsControl)) return [];
        var hits = new List<string>();
        var asked = Run("/usr/bin/mdfind", ["-onlyin", root, $"kMDItemTextContent == \"*{Quoted(find)}*\"cd"], TimeSpan.FromSeconds(3), hits); // 찾는 칸에 적는 대로 도는 것이라, 늦으면 찾은 데까지만 보임
        var scanned = await Task.Run(() => Scan(find, stop), CancellationToken.None);
        try { await asked; }
        catch (Exception e) when (e is TimeoutException or OperationCanceledException or System.ComponentModel.Win32Exception) { } // 그때까지 찾은 것만
        return files.See(hits.Concat(scanned));
    }

    /// <summary>찾는 말에 든 부호가 물음의 부호로 읽히지 않게 함.</summary>
    static string Quoted(string find) => string.Concat(find.Select(c => c is '\\' or '"' or '\'' or '*' or '?' ? $"\\{c}" : $"{c}"));

    List<string> Scan(string find, CancellationToken stop)
    {
        var (found, late) = (new List<string>(), Stopwatch.StartNew());
        foreach (var f in new DirectoryInfo(root).EnumerateFiles("*", Files.Deep).Where(f => Plain.Contains(f.Extension) && f.Length is > 1 and < 2 << 20).OrderByDescending(f => f.LastWriteTimeUtc))
        {
            if (stop.IsCancellationRequested || late.ElapsedMilliseconds > 1500 || found.Count >= 100) break;
            try { if (Read(File.ReadAllBytes(f.FullName)).Contains(find, StringComparison.OrdinalIgnoreCase)) found.Add(f.FullName); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
        return found;
    }

    static readonly UTF8Encoding Strict = new(false, throwOnInvalidBytes: true);
    /// <summary>윈도에서 만든 한글 글 파일은 옛 방식(949)으로 적혀 있을 때가 많음.</summary>
    static string Read(byte[] bytes)
    {
        if (bytes is [0xff, 0xfe, ..]) return Encoding.Unicode.GetString(bytes);
        try
        {
            var all = new char[bytes.Length];
            return new(all, 0, Strict.GetDecoder().GetChars(bytes, all, flush: false)); // 앞부분만 읽어 글자 가운데가 잘렸어도 됨
        }
        catch (DecoderFallbackException) { return Encoding.GetEncoding(949).GetString(bytes); }
    }
}

static partial class App
{
    static void MapPapers(WebApplication app, Papers papers, Files files, Activity log)
    {
        // 그릴 수 없는 것도 탈이 아니므로 204로 답하고, 화면은 종류 그림을 그대로 둠.
        app.MapGet("/api/thumb", async (string path) => await papers.Small(files.Existing(path)) is { } made ? Results.File(made, "image/png") : Results.NoContent());
        app.MapGet("/api/paper", async (string path, bool? show, HttpContext c) =>
        {
            var made = await papers.Big(files.Existing(path));
            var page = made?.EndsWith(".html", StringComparison.Ordinal) == true;
            if (show != true) return Results.Json(new { kind = made is null ? null : page ? "page" : "picture" });
            if (made is null) throw Refused.Missing("미리 볼 수 없는 파일입니다.");
            if (page) c.Response.Headers.ContentSecurityPolicy = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"; // 남이 올린 문서이므로 아무것도 돌리거나 불러오지 못하게
            return Results.File(made, page ? "text/html; charset=utf-8" : "image/png");
        });
        app.MapGet("/api/search/inside", async (string? q, HttpContext c) =>
            (await papers.Inside(q, c.RequestAborted)).Select(e => new { e.Name, e.Path, e.Folder, e.Size, e.At, e.Items, by = log.By(e.Path), inside = true }));
    }
}
