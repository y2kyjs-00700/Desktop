namespace Moa;

/// <summary>모아는 아이폰과 맥에서만 돎. 다른 기기에서 열면 그렇다고만 알려 줌.</summary>
static class Devices
{
    public const string Agent = "Moa (Macintosh)"; // 모아끼리 말할 때 쓰는 이름

    /// <summary>아이패드는 스스로 맥이라고 말하므로 화면(core.js)에서 한 번 더 봄.</summary>
    public static bool Fits(HttpRequest request)
    {
        var agent = request.Headers.UserAgent.ToString();
        return (agent.Contains("iPhone", StringComparison.Ordinal) || agent.Contains("Macintosh", StringComparison.Ordinal)) && !agent.Contains("Windows", StringComparison.Ordinal) && !agent.Contains("Android", StringComparison.Ordinal);
    }

    /// <summary>화면의 모양이나 그림은 막지 않음. 클라우드가 이어졌는지 볼 때도 쓰임.</summary>
    public static bool Guarded(PathString path) => path == "/" || path.StartsWithSegments("/api") || path.StartsWithSegments("/f");

    public static Task Refuse(HttpContext c)
    {
        c.Response.StatusCode = StatusCodes.Status403Forbidden;
        if (c.Request.Path.StartsWithSegments("/api")) return c.Response.WriteAsJsonAsync(new { error = "모아는 아이폰과 맥에서만 씁니다." });
        c.Response.ContentType = "text/html; charset=utf-8";
        return c.Response.WriteAsync("""
            <!DOCTYPE html>
            <html lang="ko">
            <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>모아</title>
            <link rel="icon" href="/mark.svg">
            <link rel="stylesheet" href="/style.css">
            </head>
            <body>
            <main id="door"><div class="door-card">
            <img src="/mark.svg" alt="" width="72" height="72">
            <h1>아이폰이나 맥에서 열어 주세요</h1>
            <p>모아는 아이폰과 맥에서만 씁니다. 받은 주소를 아이폰이나 맥에서 누르면 바로 들어갑니다.</p>
            </div></main>
            </body>
            </html>
            """);
    }
}
