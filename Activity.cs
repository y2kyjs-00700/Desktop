namespace Moa;

/// <summary>누가 언제 무엇을 했는지. 파일을 마지막으로 바꾼 사람도 여기서 앎.</summary>
/// <param name="Kind">join, leave, invite, letin, relay, cloud, keep, upload, folder, move, copy, delete, restore, version, purge, link, unlink</param>
record Act(DateTimeOffset At, string Name, string Kind, string What = "", string To = "");

sealed class Activity
{
    const int Remember = 2000;
    readonly Lock gate = new();
    readonly string file;
    readonly List<Act> acts = [];
    readonly Dictionary<string, string> by = [];

    public Activity(string data)
    {
        file = Path.Combine(data, "activity.jsonl");
        foreach (var act in Disk.Lines<Act>(file)) Keep(act);
        if (acts.Count <= Remember * 2) return;
        acts.RemoveRange(0, acts.Count - Remember);
        File.WriteAllLines(file + ".new", acts.Select(a => System.Text.Json.JsonSerializer.Serialize(a, Disk.Json)));
        File.Move(file + ".new", file, overwrite: true);
    }

    void Keep(Act act)
    {
        acts.Add(act);
        if (act.Kind is "upload" or "version" or "folder") by[act.What] = act.Name;
        else if (act.Kind is "copy") by[act.To] = act.Name;
        else if (act.Kind == "move")
            foreach (var path in by.Keys.Where(p => p == act.What || p.StartsWith(act.What + "/", StringComparison.Ordinal)).ToList())
                if (by.Remove(path, out var name)) by[act.To + path[act.What.Length..]] = name;
    }

    /// <summary>기록을 못 남겼다고 하던 일을 그르치지는 않음.</summary>
    public void Add(Member who, string kind, string what = "", string to = "")
    {
        var act = new Act(DateTimeOffset.UtcNow, who.Name, kind, what, to);
        lock (gate)
        {
            Keep(act);
            try { Disk.Append(file, act); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"기록을 남기지 못함: {e.Message}"); }
        }
    }

    public string? By(string path)
    {
        lock (gate) return by.GetValueOrDefault(path);
    }
}
