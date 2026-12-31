using System.Runtime.InteropServices;
using System.Text.Json;
using AppKit;
using CoreGraphics;
using Foundation;
using ObjCRuntime;
using UserNotifications;
using WebKit;

namespace Moa;

/// <summary>모아.app의 창. 본체를 같은 프로그램 안에서 켜고 그 화면을 띄움. 브라우저는 쓰지 않음.</summary>
sealed class Window(string[] args) : NSApplicationDelegate
{
    const int Ok = 1; // NSModalResponseOK

    readonly CancellationTokenSource stop = new();
    Task server = Task.CompletedTask;
    bool quitting;
    NSWindow window = null!;
    WKWebView web = null!; // 지금 보이는 것
    /// <summary>모아마다 하나씩. 내 모아는 "". 안 보이는 것도 켜 두어 전화와 알림이 오고 하던 말이 이어짐.</summary>
    readonly Dictionary<string, WKWebView> views = [];
    Guests? guests;
    string? invited; // 켜지기 전에 누른 초대 주소
    NSObject? busy;
    uint held;
    // AppKit은 이것들을 붙잡아 두지 않으므로 여기서 들고 있음.
    readonly List<IDisposable> titleWatches = [];
    Pages? pages;
    Panels? panels;
    Bridge? bridge;

    static void Main(string[] args)
    {
        var app = NSApplication.SharedApplication;
        var window = new Window(args);
        app.Delegate = window;
        app.Run();
        GC.KeepAlive(window);
    }

    public override void DidFinishLaunching(NSNotification note)
    {
        // 창을 닫아 두어도 밖의 사람을 받아야 하므로 느려지지 않게 함.
        busy = NSProcessInfo.ProcessInfo.BeginActivity(NSActivityOptions.UserInitiated & ~NSActivityOptions.IdleSystemSleepDisabled, "함께 쓰는 사람을 받음");
        NSApplication.SharedApplication.MainMenu = Menu();

        window = new NSWindow(new CGRect(0, 0, 1180, 780),
            NSWindowStyle.Titled | NSWindowStyle.Closable | NSWindowStyle.Miniaturizable | NSWindowStyle.Resizable | NSWindowStyle.FullSizeContentView, NSBackingStore.Buffered, false)
        {
            Title = "모아",
            TitleVisibility = NSWindowTitleVisibility.Hidden,
            TitlebarAppearsTransparent = true,
            ContentView = new NSView(),
            ContentMinSize = new CGSize(780, 520),
        };
        window.ReleaseWhenClosed(false);
        bridge = new Bridge(window, Script, KeepAwake, Said);
        pages = new Pages(window);
        panels = new Panels(window);
        web = View("");
        window.Center();
        window.FrameAutosaveName = "moa";
        web.LoadHtmlString(Opening(), null!);
        window.MakeKeyAndOrderFront(null);
        server = Task.Run(Serve);
    }

    /// <summary>모아 하나를 보여 줄 화면을 만들어 창에 넣음.</summary>
    WKWebView View(string id)
    {
        var settings = new WKWebViewConfiguration();
        settings.Preferences.TabFocusesLinks = true;
        // 그냥 두면 창을 닫은 지 몇 초 만에 화면이 잠들어 새 메시지 알림이 안 옴.
        settings.Preferences.InactiveSchedulingPolicy = WKInactiveSchedulingPolicy.None;
        settings.MediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypes.None; // 전화벨과 상대 목소리는 누르지 않아도 나야 함
        settings.UserContentController.AddScriptMessageHandler(bridge!, "moa");
        var all = window.ContentView!;
        var view = new WKWebView(all.Bounds, settings) { AutoresizingMask = NSViewResizingMask.WidthSizable | NSViewResizingMask.HeightSizable, NavigationDelegate = pages!, UIDelegate = panels!, Hidden = id != "" };
        all.AddSubview(view);
        titleWatches.Add(view.AddObserver("title", NSKeyValueObservingOptions.New, _ => { Badge(); TellMoas(); }));
        return views[id] = view;
    }

    /// <summary>화면 제목이 "(3) 모아"이면 안 읽은 것이 셋.</summary>
    static int Unread(WKWebView view) => view.Title is ['(', ..] title && int.TryParse(title[1..].Split(')')[0], out var n) ? Math.Clamp(n, 0, 9999) : 0; // 들어간 모아가 보낸 수라 얼마든지 클 수 있음
    void Badge() => NSApplication.SharedApplication.DockTile.BadgeLabel = views.Values.Sum(Unread) is > 0 and var n ? $"{n}" : null!;

    // ── 다른 사람의 모아 ──

    void Show(string id)
    {
        if (!views.TryGetValue(id, out var view)) return;
        web = view;
        foreach (var each in views.Values) each.Hidden = each != view;
        window.MakeFirstResponder(view);
        NSUserDefaults.StandardUserDefaults.SetString(id, "at");
    }

    /// <summary>들어가 있는 모아가 달라졌으면 화면을 맞추고, 화면마다 목록을 알려 줌.</summary>
    void TellMoas()
    {
        if (guests is null) return;
        var all = guests.All;
        foreach (var gone in views.Keys.Where(id => id != "" && all.All(p => p.Id != id)).ToList())
        {
            var view = views[gone];
            if (web == view) Show("");
            views.Remove(gone);
            view.LoadHtmlString("", null!); // 하던 말이 있으면 그치게
            view.RemoveFromSuperview();
        }
        foreach (var place in all) pages!.Ports.Add(place.Port);
        var list = JsonSerializer.Serialize(all.Select(p => new { id = p.Id, name = p.Name, unread = views.TryGetValue(p.Id, out var v) ? Unread(v) : 0 }).Prepend(new { id = "", name = (string?)null, unread = Unread(views[""]) }));
        foreach (var (id, view) in views) view.EvaluateJavaScript($"typeof showMoas === 'function' && showMoas({list}, '{id}'); null", (_, _) => { });
    }

    /// <summary>초대받은 주소로 들어감. 그 모아가 이미 있으면 그것을 보여 줌.</summary>
    void Enter(string said)
    {
        var from = web;
        void Answer(string? why) => from.EvaluateJavaScript($"moaAnswer({JsonSerializer.Serialize(why)}); null", (_, _) => { });
        if (guests is null) { invited = said; return; }
        _ = Task.Run(async () =>
        {
            try
            {
                var (place, url) = await guests.Enter(said);
                OnScreen(() =>
                {
                    Answer(null);
                    pages!.Ports.Add(place.Port);
                    (views.GetValueOrDefault(place.Id) ?? View(place.Id)).LoadRequest(new NSUrlRequest(new NSUrl(url)));
                    Show(place.Id);
                    TellMoas();
                });
            }
            catch (Exception e) when (e is Refused or IOException or UnauthorizedAccessException) { OnScreen(() => Answer(e.Message)); }
        });
    }

    /// <summary>모아를 오가는 일. 화면에서 시킴.</summary>
    void Said(string kind, string what)
    {
        switch (kind)
        {
            case "moas": TellMoas(); break;
            case "notice": Show(guests?.All.FirstOrDefault(p => $"{p.Port}" == what)?.Id ?? ""); TellMoas(); break;
            case "visit": Enter(what); break;
            case "go": Show(what); TellMoas(); break;
            case "forget" when guests is not null: _ = guests.Forget(what).ContinueWith(_ => OnScreen(TellMoas), TaskScheduler.Default); break;
        }
    }

    /// <summary>브라우저에서 "모아 앱으로 들어가기"를 누름(moa://).</summary>
    public override void OpenUrls(NSApplication application, NSUrl[] urls)
    {
        if (urls.FirstOrDefault(u => u.Scheme == "moa")?.AbsoluteString is not { } url) return;
        window?.MakeKeyAndOrderFront(null);
        Enter(url);
    }

    /// <summary>본체가 켜지는 동안 보이는 로고.</summary>
    static string Opening()
    {
        using var mark = new StreamReader(typeof(Window).Assembly.GetManifestResourceStream("mark.svg")!);
        return "<!DOCTYPE html><title>모아</title><style>html{color-scheme:light dark;background:#eef2f6}body{margin:0;height:100vh;display:grid;place-items:center}svg{width:96px}"
            + "@media(prefers-color-scheme:dark){html{background:#0e1822}}</style>" + mark.ReadToEnd();
    }

    /// <summary>본체. 화면과 다른 줄기에서 돌고, 끝나면 앱도 끝남.</summary>
    async Task Serve()
    {
        Options? options = null;
        try
        {
            // 앱으로 켜면 지금 폴더가 앱 안쪽이라, 짧게 적은 경로는 앱과 함께 지워질 곳을 가리킴.
            for (var i = 1; i < args.Length; i++)
                if (args[i - 1] is "--folder" or "--data" && !Path.IsPathRooted(args[i])) throw new FormatException($"{args[i - 1]}에는 /로 시작하는 전체 경로를 적어 주세요.");
            options = Options.Parse(args);
            if (options.Help || options.RelayMode) throw new FormatException("모아.app에서는 --folder, --data, --port만 쓸 수 있습니다.");
            await App.Run(options, (home, files, guests) => OnScreen(() =>
            {
                this.guests = guests;
                guests.Changed = () => OnScreen(TellMoas);
                bridge!.Open(options.Folder, options.Port, files);
                pages!.Ports.Add(options.Port);
                panels!.Ports = pages.Ports;
                views[""].LoadRequest(new NSUrlRequest(new NSUrl(home)));
                foreach (var place in guests.All)
                {
                    pages.Ports.Add(place.Port);
                    View(place.Id).LoadRequest(new NSUrlRequest(new NSUrl($"http://localhost:{place.Port}/")));
                }
                Show(NSUserDefaults.StandardUserDefaults.StringForKey("at") ?? "");
                if (invited is { } url) { invited = null; Enter(url); }
            }), stop.Token);
            OnScreen(Quit);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            OnScreen(() => Stopped(options?.Explain(e) ?? e.Message));
        }
    }

    static void OnScreen(Action action) => NSApplication.SharedApplication.BeginInvokeOnMainThread(action);

    /// <summary>창을 앞으로 꺼내고 화면에 일을 시킴.</summary>
    void Script(string code)
    {
        NSApplication.SharedApplication.Activate();
        window.MakeKeyAndOrderFront(null);
        web.EvaluateJavaScript($"state && ({code}); null", (_, _) => { });
    }

    /// <summary>전원에 꽂혀 있는 동안 Mac이 저절로 잠드는 것을 막음. 화면은 꺼지고, 배터리로 쓸 때는 아무 일도 안 함.</summary>
    void KeepAwake(bool on)
    {
        if (on == (held != 0)) return;
        if (!on) { _ = IOPMAssertionRelease(held); held = 0; return; }
        using NSString kind = new("PreventSystemSleep"), why = new("모아: 함께 쓰는 사람을 받음");
        if (IOPMAssertionCreateWithName(kind.Handle, 255, why.Handle, out held) != 0) held = 0;
    }

    [DllImport("/System/Library/Frameworks/IOKit.framework/IOKit")]
    static extern int IOPMAssertionCreateWithName(IntPtr kind, uint level, IntPtr why, out uint id);
    [DllImport("/System/Library/Frameworks/IOKit.framework/IOKit")]
    static extern int IOPMAssertionRelease(uint id);

    void Stopped(string why)
    {
        if (quitting) return;
        using var alert = new NSAlert { MessageText = pages!.Ports.Count == 0 ? "모아를 켜지 못했습니다" : "모아가 멈췄습니다", InformativeText = why };
        alert.AddButton("끝내기");
        alert.RunModal();
        Quit();
    }

    void Quit()
    {
        if (!quitting) NSApplication.SharedApplication.Terminate(null);
    }

    // 창을 닫아도 다른 사람이 쓸 수 있게 켜져 있고, Dock을 누르면 다시 열림. 끝내기를 해야 꺼짐.
    public override bool ApplicationShouldTerminateAfterLastWindowClosed(NSApplication app) => false;

    public override bool ApplicationShouldHandleReopen(NSApplication app, bool hasVisibleWindows)
    {
        window.MakeKeyAndOrderFront(null);
        return true;
    }

    public override void WillTerminate(NSNotification note)
    {
        quitting = true;
        UNUserNotificationCenter.Current.RemoveAllDeliveredNotifications(); // 꺼진 뒤에 누르면 그 대화로 못 가므로 치움
        stop.Cancel();
        server.Wait(TimeSpan.FromSeconds(10)); // 쓰던 것을 마저 저장하게 기다림
        KeepAwake(false);
        if (busy is not null) NSProcessInfo.ProcessInfo.EndActivity(busy);
    }

    NSMenu Menu()
    {
        static NSMenuItem Sub(string title, params NSMenuItem[] items)
        {
            var menu = new NSMenu(title);
            foreach (var item in items) menu.AddItem(item);
            return new NSMenuItem { Submenu = menu };
        }
        static NSMenuItem Do(string name, string action, string key = "") => new(name, new Selector(action), key);
        // 물어보는 창이 떠 있을 때는 화면이 단축키를 받지 않으므로 여기서도 안 함.
        NSMenuItem Go(string name, string key, string code) => new(name, key, (_, _) => Script($"!document.querySelector('dialog[open]') && ({code})"));
        var line = () => NSMenuItem.SeparatorItem;
        var full = Do("전체 화면", "toggleFullScreen:", "f");
        full.KeyEquivalentModifierMask = NSEventModifierMask.CommandKeyMask | NSEventModifierMask.ControlKeyMask;

        var bar = new NSMenu();
        bar.AddItem(Sub("모아", Do("모아에 관하여", "orderFrontStandardAboutPanel:"), line(), Do("모아 가리기", "hide:", "h"), line(), Do("모아 끝내기", "terminate:", "q")));
        bar.AddItem(Sub("편집", Do("실행 취소", "undo:", "z"), Do("다시 실행", "redo:", "Z"), line(),
            Do("오려두기", "cut:", "x"), Do("복사", "copy:", "c"), Do("붙여넣기", "paste:", "v"), Do("모두 선택", "selectAll:", "a")));
        bar.AddItem(Sub("보기", Go("대화", "1", "show('chat')"), Go("소식", "2", "canBoard() && show('board')"), Go("파일", "3", "show('files')"), Go("사람", "4", "show('people')"), line(),
            Go("초대받은 모아에 들어가기", "", "enterMoa()"), Go("새로 쓰기", "n", "$(tab === 'board' ? 'news-new' : (show('chat'), 'new-chat')).click()"), Go("찾기", "f", "find()"), line(), full));
        bar.AddItem(Sub("윈도우", Do("최소화", "performMiniaturize:", "m"), Do("닫기", "performClose:", "w")));
        return bar;
    }

    /// <summary>화면이 창에 시키는 일. 여기 적힌 것만 할 수 있고, 파일을 여는 일은 일부러 넣지 않음.</summary>
    sealed class Bridge : NSObject, IWKScriptMessageHandler, IUNUserNotificationCenterDelegate
    {
        readonly NSWindow window;
        readonly Action<string> script;
        readonly Action<bool> awake;
        readonly Action<string, string> moas;
        int port;
        NSEvent? pressed;
        NSSharingServicePicker? sharing;
        string folder = "";
        Files? files;

        public Bridge(NSWindow window, Action<string> script, Action<bool> awake, Action<string, string> moas)
        {
            (this.window, this.script, this.awake, this.moas) = (window, script, awake, moas);
            UNUserNotificationCenter.Current.Delegate = this;
            NSEvent.AddLocalMonitorForEventsMatchingMask(NSEventMask.LeftMouseDown, e => pressed = e);
        }

        public void Open(string folder, int port, Files files) => (this.folder, this.port, this.files) = (folder, port, files);

        public void DidReceiveScriptMessage(WKUserContentController controller, WKScriptMessage message)
        {
            if (!message.FrameInfo.MainFrame || message.Body is not NSDictionary said) return;
            string Said(string key) => said[key]?.ToString() ?? "";
            var home = message.FrameInfo.SecurityOrigin.Port == port; // 이 맥의 폴더와 전원은 내 모아 화면만 다룸
            switch (Said("kind"))
            {
                case "drag" when pressed is not null && (NSEvent.CurrentPressedMouseButtons & 1) != 0: window.PerformWindowDrag(pressed); break;
                case "zoom": window.PerformZoom(null); break;
                case "reveal" when home: Reveal(Said("path")); break;
                case "awake" when home: awake(Said("on") == "1"); break;
                case "mail" when NSUrl.FromString(Said("url")) is { Scheme: "mailto" } letter: NSWorkspace.SharedWorkspace.OpenUrl(letter); break;
                case "share": Share(Said("text")); break;
                case "notify": Notify(Said("title"), Said("body"), home ? Said("room") : $"{message.FrameInfo.SecurityOrigin.Port}/{Said("room")}"); break;
                case "moas" or "visit" or "go" or "forget": moas(Said("kind"), Said("url") + Said("id")); break;
            }
        }

        void Reveal(string path)
        {
            if (files is null) return;
            try
            {
                if (path == "") NSWorkspace.SharedWorkspace.OpenUrl(NSUrl.FromFilename(folder));
                else NSWorkspace.SharedWorkspace.ActivateFileViewer([NSUrl.FromFilename(files.Any(path))]);
            }
            catch (Refused) { } // 그사이 없어진 파일
        }

        /// <summary>맥의 보내기 목록(메시지, 메일, 에어드롭). 누른 자리에 뜸.</summary>
        void Share(string text)
        {
            var view = window.ContentView!;
            var at = view.ConvertPointFromView(window.MouseLocationOutsideOfEventStream, null);
            sharing = new NSSharingServicePicker([new NSString(text)]);
            sharing.ShowRelativeToRect(new CGRect(at.X, at.Y, 1, 1), view, NSRectEdge.MinYEdge);
        }

        static void Notify(string title, string body, string room)
        {
            var center = UNUserNotificationCenter.Current;
            // 처음 한 번만 Mac이 물어봄. 싫다고 하면 조용히 넘어감.
            center.RequestAuthorization(UNAuthorizationOptions.Alert | UNAuthorizationOptions.Sound, (allowed, _) =>
            {
                if (!allowed) return;
                using var content = new UNMutableNotificationContent { Title = title, Body = body, Sound = UNNotificationSound.Default, ThreadIdentifier = room };
                center.AddNotificationRequest(UNNotificationRequest.FromIdentifier(Guid.NewGuid().ToString(), content, null), _ => { });
            });
        }

        [Export("userNotificationCenter:willPresentNotification:withCompletionHandler:")]
        public void WillPresentNotification(UNUserNotificationCenter center, UNNotification notification, Action<UNNotificationPresentationOptions> done) =>
            done(UNNotificationPresentationOptions.Banner | UNNotificationPresentationOptions.Sound);

        [Export("userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:")]
        public void DidReceiveNotificationResponse(UNUserNotificationCenter center, UNNotificationResponse response, Action done)
        {
            var room = response.Notification.Request.Content.ThreadIdentifier;
            OnScreen(() =>
            {
                var at = room.Split('/', 2); // 다른 사람의 모아에서 온 것은 앞에 그 번호가 적혀 있음
                moas("notice", at.Length > 1 ? at[0] : "");
                script($"openFromNotice({JsonSerializer.Serialize(at[^1])})");
            });
            done();
        }
    }

    /// <summary>화면 이동과 받기.</summary>
    sealed class Pages(NSWindow window) : WKNavigationDelegate
    {
        readonly Downloads downloads = new(window);
        public HashSet<int> Ports { get; } = [];

        public override void DecidePolicy(WKWebView web, WKNavigationAction action, Action<WKNavigationActionPolicy> decide)
        {
            var url = action.Request.Url;
            var ours = url is { Scheme: "http", Host: "localhost" } && Ports.Contains(url.Port) || url?.Scheme == "about";
            // 대화 속 주소를 누르면 늘 쓰던 브라우저에서 열림.
            if (!ours && action.NavigationType == WKNavigationType.LinkActivated && url?.Scheme is "http" or "https") NSWorkspace.SharedWorkspace.OpenUrl(url!);
            decide(!ours ? WKNavigationActionPolicy.Cancel : action.ShouldPerformDownload ? WKNavigationActionPolicy.Download : WKNavigationActionPolicy.Allow);
        }

        public override void DecidePolicy(WKWebView web, WKNavigationResponse response, Action<WKNavigationResponsePolicy> decide)
        {
            var how = (response.Response as NSHttpUrlResponse)?.GetHttpHeaderValue("Content-Disposition") ?? "";
            decide(how.StartsWith("attachment", StringComparison.Ordinal) || !response.CanShowMimeType ? WKNavigationResponsePolicy.Download : WKNavigationResponsePolicy.Allow);
        }

        public override void ContentProcessDidTerminate(WKWebView web) => web.Reload();
        public override void NavigationActionDidBecomeDownload(WKWebView web, WKNavigationAction action, WKDownload download) => download.Delegate = downloads;
        public override void NavigationResponseDidBecomeDownload(WKWebView web, WKNavigationResponse response, WKDownload download) => download.Delegate = downloads;
    }

    /// <summary>파일 고르기와 마이크.</summary>
    sealed class Panels(NSWindow window) : WKUIDelegate
    {
        public HashSet<int> Ports { get; set; } = [];

        /// <summary>마이크와 카메라는 모아 화면에만 줌. 맥이 처음 한 번 묻는 것은 따로 뜸(Info.plist에 까닭이 없으면 화면에 마이크가 아예 없음).</summary>
        public override void RequestMediaCapturePermission(WKWebView web, WKSecurityOrigin origin, WKFrameInfo frame, WKMediaCaptureType type, Action<WKPermissionDecision> decide) =>
            decide(frame.MainFrame && origin.Protocol == "http" && origin.Host == "localhost" && Ports.Contains((int)origin.Port) ? WKPermissionDecision.Grant : WKPermissionDecision.Deny);

        public override void RunOpenPanel(WKWebView web, WKOpenPanelParameters parameters, WKFrameInfo frame, Action<NSUrl[]> done)
        {
            var panel = NSOpenPanel.OpenPanel;
            panel.AllowsMultipleSelection = parameters.AllowsMultipleSelection;
            panel.CanChooseDirectories = parameters.AllowsDirectories;
            panel.CanChooseFiles = !parameters.AllowsDirectories;
            panel.Prompt = "고르기";
            panel.BeginSheet(window, answer => done(answer == Ok ? panel.Urls : [])); // 묶음 코드가 null을 못 받음. 빈 목록이면 고르지 않은 것과 같음
        }
    }

    /// <summary>받은 파일을 둘 곳.</summary>
    sealed class Downloads(NSWindow window) : WKDownloadDelegate
    {
        public override void DecideDestination(WKDownload download, NSUrlResponse response, string name, Action<NSUrl> done)
        {
            var panel = NSSavePanel.SavePanel;
            panel.NameFieldStringValue = name;
            panel.BeginSheet(window, answer =>
            {
                var url = answer == Ok ? panel.Url : null;
                // 덮어쓰기를 고른 경우. 앞의 것은 휴지통에 남음. 휴지통이 없는 디스크면 고른 대로 지움.
                if (url is not null && !NSFileManager.DefaultManager.TrashItem(url, out _, out _) && File.Exists(url.Path)) NSFileManager.DefaultManager.Remove(url, out _);
                done(url!); // null이면 받지 않음
            });
        }

        public override void DidFail(WKDownload download, NSError error, NSData? resumeData)
        {
            if (error.Code == (nint)(long)NSUrlError.Cancelled) return;
            // -3000대는 디스크에 못 쓴 것. 맥이 주는 말이 영어라 바꿔 적음.
            var why = error.Domain == NSError.NSUrlErrorDomain && error.Code is <= -3000 and > -3100 ? "그곳에 저장하지 못했습니다. 남은 공간을 확인하거나 다른 폴더를 골라 주세요." : error.LocalizedDescription;
            var alert = new NSAlert { MessageText = "파일을 받지 못했습니다", InformativeText = why };
            alert.BeginSheet(window);
        }
    }
}
