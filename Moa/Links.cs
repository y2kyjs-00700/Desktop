using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Unicode;

namespace Moa;

/// <param name="Hash">주소에 든 코드의 해시. 코드는 만들 때 한 번만 보여 주고 어디에도 적지 않음.</param>
/// <param name="Path">함께 쓰는 폴더 안의 자리. 모아에서 옮기거나 이름을 바꾸면 따라감.</param>
/// <param name="By">만든 사람. 내보내지면 그 사람의 주소도 모두 멈춤.</param>
/// <param name="Site">적어 보낸 주소. 바뀌었으면 다시 만들어 보내야 함.</param>
record Link(string Hash, string Path, string By, DateTimeOffset At, DateTimeOffset Until, int Days, string Site)
{
    public string Id => Hash[..12];
}

/// <summary>모아에 들어오지 않은 사람에게 파일 하나만 주는 주소. 지우거나 파인더에서 옮기면 멈추고, 같은 이름의 다른 파일이 생겨도 되살아나지 않음.</summary>
sealed class Links
{
    const int Mine = 50, All = 300;
    static readonly int[] Lives = [1, 7, 30];
    readonly Lock gate = new();
    readonly string file, root;
    readonly Store store;
    readonly Files files;
    List<Link> all;

    public Links(string folder, string data, Store store, Files files)
    {
        (root, file, this.store, this.files) = (folder, Path.Combine(data, "links.json"), store, files);
        all = Load();
        Sweep();
    }

    List<Link> Load()
    {
        try { return File.Exists(file) ? JsonSerializer.Deserialize<List<Link>>(File.ReadAllText(file), Disk.Json) ?? [] : []; }
        catch (Exception e) when (e is JsonException or IOException) { return []; } // 읽지 못하면 아무것도 내주지 않음
    }

    void Save(List<Link> next)
    {
        Disk.Replace(file, next);
        all = next;
    }

    static string Hash(string code) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(code)));
    static string Flat(string? path) => string.Join('/', (path ?? "").Normalize().Split('/', StringSplitOptions.RemoveEmptyEntries));
    static bool Under(string path, string top) => path.Equals(top, StringComparison.OrdinalIgnoreCase) || path.StartsWith(top + "/", StringComparison.OrdinalIgnoreCase);

    /// <summary>있는 파일이면 그 자리, 없으면 null.</summary>
    string? Full(string path)
    {
        try { return files.Existing(path); }
        catch (Refused) { return null; }
    }

    bool Alive(Link l) => l.Until > DateTimeOffset.UtcNow && store.Here(l.By);

    /// <summary>날이 지났거나, 만든 사람이 나갔거나, 파일이 없어진 것을 치움.</summary>
    public void Sweep()
    {
        lock (gate)
        {
            if (all.Count == 0 || !Directory.Exists(root)) return; // 폴더가 든 디스크를 잠깐 뺀 것일 수 있음
            var left = all.Where(l => Alive(l) && Full(l.Path) is not null).ToList();
            if (left.Count == all.Count) return;
            try { Save(left); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { all = left; }
        }
    }

    public (string Code, Link Link) Make(Member me, string? path, int days, string site, string? instead = null)
    {
        lock (gate)
        {
            if (!Lives.Contains(days)) throw new Refused("하루, 이레, 한 달 가운데 골라 주세요.");
            files.Existing(path);
            var left = all.Where(l => Alive(l) && l.Id != instead).ToList();
            if (left.Count >= All || left.Count(l => l.By == me.Id) >= Mine) throw Refused.Clash("보내 둔 주소가 너무 많습니다. 다 쓴 것을 거둔 다음 다시 만들어 주세요.");
            var code = Convert.ToBase64String(RandomNumberGenerator.GetBytes(18)).Replace('+', '-').Replace('/', '_');
            var link = new Link(Hash(code), Flat(path), me.Id, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow.AddDays(days), days, site);
            Save([.. left, link]);
            return (code, link);
        }
    }

    /// <summary>주소가 바뀌어 못 쓰게 된 것을 같은 날수로 새로 만들고, 앞의 것은 거둠.</summary>
    public (string Code, Link Link) Again(Member me, string id, string site)
    {
        lock (gate)
        {
            var old = Own(me, id);
            return Make(me, old.Path, old.Days, site, instead: id);
        }
    }

    Link Own(Member me, string? id) => all.Find(l => l.Id == id && (me.Owner || l.By == me.Id)) ?? throw Refused.Missing("이미 거뒀거나 없는 주소입니다.");

    public Link Cancel(Member me, string id)
    {
        lock (gate)
        {
            var link = Own(me, id);
            Save([.. all.Where(l => l != link)]);
            return link;
        }
    }

    /// <summary>주인은 모두, 다른 사람은 자기가 만든 것만 봄.</summary>
    public List<Link> Seen(Member me, string? path)
    {
        Sweep();
        lock (gate) return [.. all.Where(l => (me.Owner || l.By == me.Id) && (path is null || l.Path.Equals(Flat(path), StringComparison.OrdinalIgnoreCase))).OrderByDescending(l => l.At)];
    }

    /// <summary>옮기는 동안 치워지지 않게 쥐고 있다가 함께 옮김.</summary>
    public string Move(string? from, string? to)
    {
        lock (gate)
        {
            var moved = files.Move(from, to);
            var old = Flat(from);
            if (all.Exists(l => Under(l.Path, old))) Save(all.ConvertAll(l => Under(l.Path, old) ? l with { Path = moved + l.Path[old.Length..] } : l));
            return moved;
        }
    }

    public string Delete(string? path, string by)
    {
        lock (gate)
        {
            var gone = files.Delete(path, by);
            if (all.Exists(l => Under(l.Path, gone))) Save([.. all.Where(l => !Under(l.Path, gone))]);
            return gone;
        }
    }

    /// <summary>주소를 연 사람에게 줄 파일. 틀렸거나, 거뒀거나, 날이 지났으면 모두 똑같이 null.</summary>
    public (string Full, string Name, string By, DateTimeOffset Until)? Find(string code)
    {
        var hash = Hash(code);
        lock (gate)
        {
            if (all.Find(l => l.Hash == hash) is not { } link || !Alive(link) || Full(link.Path) is not { } full) return null;
            return (full, Path.GetFileName(link.Path), store.Members().Find(m => m.Id == link.By)?.Name ?? "", link.Until);
        }
    }
}

/// <summary>주소를 연 사람이 보는 화면. 스크립트 없이 이 파일 하나에 대한 것만 적음.</summary>
static class Given
{
    static readonly HtmlEncoder Html = HtmlEncoder.Create(UnicodeRanges.All);

    /// <summary>글자 방향을 뒤집어 다른 종류의 파일처럼 보이게 하는 숨은 글자는 빼고 보임.</summary>
    static string Said(string text) => Html.Encode(new string([.. text.Where(c => char.GetUnicodeCategory(c) != UnicodeCategory.Format)]));

    static string Size(long n) => FormattableString.Invariant(n < 1000 ? $"{n}B" : n < 1_000_000 ? $"{Math.Round(n / 1e3)}KB" : n < 1_000_000_000 ? $"{n / 1e6:0.0}MB" : (FormattableString)$"{n / 1e9:0.0}GB");

    static string When(DateTimeOffset at)
    {
        var t = at.ToLocalTime();
        return $"{t.Year}년 {t.Month}월 {t.Day}일 {(t.Hour < 12 ? "오전" : "오후")} {(t.Hour + 11) % 12 + 1}시 {t.Minute}분까지";
    }

    static string Page(string title, string about, string inside) => $"""
        <!DOCTYPE html>
        <html lang="ko">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
        <meta property="og:title" content="{title}">
        <meta property="og:description" content="{about}">
        <title>{title}</title>
        <link rel="icon" href="/mark.svg">
        <link rel="stylesheet" href="/style.css">
        <link rel="stylesheet" href="/given.css">
        </head>
        <body>
        <main id="door"><div class="door-card given">{inside}</div></main>
        </body>
        </html>
        """;

    public static string File(string code, string name, long size, string by, DateTimeOffset until, bool picture)
    {
        var end = Path.GetExtension(name).TrimStart('.');
        var top = picture ? $"""<img class="seen" src="/f/{code}/see" alt="">"""
            : $"""<span class="kind"><svg viewBox="0 0 48 48"><path class="page" d="M11 8a4 4 0 0 1 4-4h13.5L38 13.5V40a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4z"/><path class="fold" d="M28.5 4 38 13.500h-7a2.500 2.500 0 0 1-2.500-2.500z"/></svg><em>{Said(end.Length is > 0 and < 5 ? end : "파일")}</em></span>""";
        return Page(Said(name), $"{Said(by)} 님이 보낸 파일, {Size(size)}", $"""
            {top}
            <h1><bdi>{Said(name)}</bdi></h1>
            <p>{Said(by)} 님이 보낸 파일, {Size(size)}</p>
            <a class="main" href="/f/{code}/file" download>받기</a>
            <p class="small">{When(until)} 받을 수 있습니다.</p>
            """);
    }

    public static string None() => Page("받을 수 없는 주소입니다", "모아", """
        <img src="/mark.svg" alt="" width="72" height="72">
        <h1>받을 수 없는 주소입니다</h1>
        <p>보낸 사람이 거뒀거나 날짜가 지났습니다. 주소가 잘렸을 수도 있으니 끝까지 있는지 보고, 그래도 안 되면 보낸 사람에게 다시 보내 달라고 해 주세요.</p>
        """);
}

static partial class App
{
    /// <param name="Id">있으면 그것을 새 주소로 다시 만듦.</param>
    record LinkBody(string? Path, int Days, string? Id);

    static void MapLinks(WebApplication app, Links links, Hub hub, Store store, Activity log, Func<string?> road)
    {
        void Tell(Link link) => hub.Send(new { type = "links" }, [.. store.Members().Where(m => m.Owner || m.Id == link.By).Select(m => m.Id)]);

        app.MapGet("/api/links", (string? path, HttpContext c) =>
        {
            var (site, people) = (road() is { } at ? new Uri(at).Authority : null, store.Members());
            return links.Seen(Me(c), path).Select(l => new { l.Id, l.Path, l.Until, by = people.Find(m => m.Id == l.By)?.Name, mine = l.By == Me(c).Id, old = site is not null && l.Site != site });
        });
        app.MapPost("/api/links", (LinkBody body, HttpContext c) =>
        {
            var at = new Uri(road() ?? throw Refused.Clash("아직 클라우드에 이어지지 않았습니다. 이어진 다음 다시 눌러 주세요."));
            var (code, link) = body.Id is null ? links.Make(Me(c), body.Path, body.Days, at.Authority) : links.Again(Me(c), body.Id, at.Authority);
            log.Add(Me(c), "link", link.Path);
            Tell(link);
            return new { url = new Uri(at, $"/f/{code}").AbsoluteUri, link.Path, link.Until };
        });
        app.MapDelete("/api/links/{id}", (string id, HttpContext c) =>
        {
            var link = links.Cancel(Me(c), id);
            log.Add(Me(c), "unlink", link.Path);
            Tell(link);
            return Done();
        });

        // 여기부터는 로그인 없이 열림. 코드가 맞는 파일 하나 말고는 아무것도 알려 주지 않음.
        void Bare(HttpContext c)
        {
            c.Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
            c.Response.Headers["X-Robots-Tag"] = "noindex, nofollow";
        }
        IResult None(HttpContext c)
        {
            Bare(c);
            return Results.Content(Given.None(), "text/html; charset=utf-8", statusCode: StatusCodes.Status404NotFound);
        }
        // 그림은 크기가 알맞은 것만 미리 보여 줌. heic는 못 여는 기계가 많아 뺌.
        static bool Seen(string name, string full) => Path.GetExtension(name).ToLowerInvariant() is ".png" or ".jpg" or ".jpeg" or ".gif" or ".webp" && new FileInfo(full).Length < 40_000_000;
        string[] looking = ["GET", "HEAD"];
        app.MapMethods("/f/{code}", looking, (string code, HttpContext c) =>
        {
            if (links.Find(code) is not var (full, name, by, until)) return None(c);
            Bare(c);
            return Results.Content(Given.File(code, name, new FileInfo(full).Length, by, until, Seen(name, full)), "text/html; charset=utf-8");
        });
        app.MapMethods("/f/{code}/file", looking, (string code, HttpContext c) =>
        {
            if (links.Find(code) is not var (full, name, _, _)) return None(c);
            Bare(c);
            return Give(c, full, name, show: false);
        });
        app.MapMethods("/f/{code}/see", looking, (string code, HttpContext c) =>
        {
            if (links.Find(code) is not var (full, name, _, _) || !Seen(name, full)) return None(c);
            Bare(c);
            return Give(c, full, name, show: true);
        });
        app.Map("/f/{**rest}", None);
    }
}
