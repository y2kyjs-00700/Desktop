using System.Diagnostics;
using Moa;

const string Usage = """
    모아 - 대화, 파일, 바깥 접속을 하나로 묶은 프로그램

    dotnet run -- [선택]              이 Mac에서 모아를 켬
      --folder 폴더                   함께 쓸 폴더 (기본: ~/모아 파일)
      --data 폴더                     대화와 이전 버전을 둘 곳 (기본: ~/Library/Application Support/Moa)
      --port 번호                     기본 5180
      --no-open                       모아 창을 열지 않고 이 자리에서 켬
      --visit 주소                    초대받은 다른 사람의 모아에도 들어감

    dotnet run -- relay [--port 번호]  인터넷 서버에서 중계만 함 (기본 8080, MOA_RELAY_KEY 필요)
    """;

Options options;
try
{
    options = Options.Parse(args);
}
catch (FormatException e)
{
    Console.Error.WriteLine($"{e.Message}\n\n{Usage}");
    return 2;
}
if (options.Help)
{
    Console.WriteLine(Usage);
    return 0;
}
// 맥에서는 만들어 둔 모아 창을 엶. 이미 켜져 있으면 그 창이 앞으로 나옴.
if (options.Open && options.Window() is { } window)
{
    using var opening = Process.Start("/usr/bin/open", [window, "--args", .. args]);
    await opening.WaitForExitAsync();
    if (opening.ExitCode == 0)
    {
        Console.WriteLine("모아 창을 열었습니다.");
        return 0;
    }
}
if (!options.RelayMode && !OperatingSystem.IsMacOS())
{
    Console.Error.WriteLine("모아는 맥에서만 켜집니다. 아이폰에서는 받은 주소를 누르면 들어갑니다.");
    return 1;
}
try
{
    return options.RelayMode ? await Relay.Run(options) : await App.Run(options);
}
catch (Exception e) when (e is CannotStart or IOException or UnauthorizedAccessException)
{
    Console.Error.WriteLine(options.Explain(e));
    return 1;
}
