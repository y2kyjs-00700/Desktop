using System.Net;
using System.Net.Sockets;

namespace Moa;

sealed class Options
{
    public bool Help { get; private set; }
    public bool RelayMode { get; private set; }
    public bool Open { get; private set; } = true;
    public int Port { get; private set; }
    public string RelayKey { get; private set; } = "";
    public string? Visit { get; private set; }
    public string Folder { get; private set; } = Path.Combine(Home, Directory.Exists(Path.Combine(Home, "Moa")) ? "Moa" : "모아 파일"); // 전에 만든 것이 있으면 그것을 씀
    public string Data { get; private set; } = Path.Combine(Home, "Library/Application Support/Moa");

    static string Home => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

    public static Options Parse(string[] args)
    {
        var o = new Options();
        var rest = new Queue<string>(args);
        if (rest.TryPeek(out var first) && first == "relay")
        {
            rest.Dequeue();
            o.RelayMode = true;
        }
        while (rest.TryDequeue(out var name))
        {
            string Value() => rest.TryDequeue(out var v) ? v : throw new FormatException($"{name} 뒤에 값이 없습니다.");
            switch (name)
            {
                case "--help" or "-h": o.Help = true; return o;
                case "--port":
                    o.Port = int.TryParse(Value(), out var port) && port is > 0 and < 65536 ? port : throw new FormatException("포트는 1~65535 사이 숫자입니다.");
                    break;
                case "--no-open" when !o.RelayMode: o.Open = false; break;
                case "--visit" when !o.RelayMode: o.Visit = Value(); break;
                case "--folder" when !o.RelayMode: o.Folder = Path.GetFullPath(Value()); break;
                case "--data" when !o.RelayMode: o.Data = Path.GetFullPath(Value()); break;
                default: throw new FormatException($"모르는 선택입니다: {name}");
            }
        }
        if (o.Port == 0) o.Port = o.RelayMode ? 8080 : FreePort();
        if (Inside(o.Data, o.Folder) || Inside(o.Folder, o.Data)) throw new FormatException("--folder와 --data는 서로 다른 곳이어야 합니다.");
        if (o.RelayMode)
        {
            o.RelayKey = Environment.GetEnvironmentVariable("MOA_RELAY_KEY") ?? "";
            if (!RelaySettings.GoodKey(o.RelayKey))
                throw new FormatException("환경 변수 MOA_RELAY_KEY에 24자 이상인 열쇠를 넣어 주세요. 만들기: openssl rand -hex 32");
        }
        return o;
    }

    /// <summary>만들어 둔 모아.app. 이 소스 폴더 바로 위나 응용 프로그램 폴더에 있음.</summary>
    public string? Window()
    {
        if (RelayMode || !OperatingSystem.IsMacOS()) return null;
        var here = new DirectoryInfo(AppContext.BaseDirectory);
        while (here is not null && !File.Exists(Path.Combine(here.FullName, "Moa.csproj"))) here = here.Parent;
        return new[] { here?.Parent?.FullName, "/Applications" }.OfType<string>().Select(at => Path.Combine(at, "모아.app")).FirstOrDefault(Directory.Exists);
    }

    /// <summary>켜지 못한 까닭을 알아들을 말로 바꿈.</summary>
    public string Explain(Exception e) => e is IOException { InnerException: Microsoft.AspNetCore.Connections.AddressInUseException }
        ? $"{Port}번 포트를 이미 쓰고 있습니다. 다른 프로그램이 쓰는 중이면 그것을 끄고 다시 켜 주세요. 터미널에서는 --port로 다른 번호를 줄 수 있습니다."
        : e is IOException or UnauthorizedAccessException ? $"자료를 읽거나 쓰지 못했습니다. 디스크 공간과 폴더 권한을 확인해 주세요. ({e.Message})"
        : e.Message;

    /// <summary>늘 쓰던 5180을 다른 프로그램이 쓰고 있으면 그다음 번호.</summary>
    static int FreePort()
    {
        for (var port = 5180; port < 5200; port++)
            try
            {
                foreach (var here in new[] { IPAddress.Loopback, IPAddress.IPv6Loopback })
                {
                    using var trial = new TcpListener(here, port);
                    trial.Start();
                }
                return port;
            }
            catch (SocketException) { }
        return 5180;
    }

    static bool Inside(string path, string folder) =>
        (path.TrimEnd('/') + "/").StartsWith(folder.TrimEnd('/') + "/", StringComparison.OrdinalIgnoreCase);
}
