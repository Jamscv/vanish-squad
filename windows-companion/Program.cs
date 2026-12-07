using System.Diagnostics;
using System.Collections.Concurrent;
using System.Net.Http.Json;
using System.Runtime.InteropServices;
using System.Text.Json;

const uint ModAlt = 0x0001, ModControl = 0x0002, ModShift = 0x0004, ModNoRepeat = 0x4000;
const uint WmHotkey = 0x0312, PmRemove = 0x0001;
var apiBase = Environment.GetEnvironmentVariable("VANISH_PROXY_URL") ?? "http://127.0.0.1:3000";
using var http = new HttpClient { BaseAddress = new Uri(apiBase), Timeout = TimeSpan.FromSeconds(2) };
var hotkeys = new Dictionary<int, string>();
var pendingKeybinds = new ConcurrentQueue<string>();
string playersSnapshot = "[]";
var lastConfig = "";
var nextId = 1;

Console.CancelKeyPress += (_, e) => { e.Cancel = true; Environment.Exit(0); };
Console.WriteLine($"Vanish Proxy Companion · {apiBase}");
Console.WriteLine("Los atajos solo actúan cuando Minecraft está en primer plano. Ctrl+C para salir.");

// RegisterHotKey posts WM_HOTKEY to the registering thread. Keep registration
// and the message pump here; HTTP polling runs separately so hotkeys stay responsive.
SyncPortal();
_ = PollPortalAsync();
while (true)
{
    while (pendingKeybinds.TryDequeue(out var pending))
    {
        RegisterKeybinds(pending);
    }
    while (NativeMethods.PeekMessage(out var message, IntPtr.Zero, 0, 0, PmRemove))
    {
        if (message.Message != WmHotkey || !hotkeys.TryGetValue(unchecked((int)message.WParam.ToInt64()), out var module)) continue;
        if (IsMinecraftForeground()) Dispatch(module);
    }
    Thread.Sleep(5);
}

void SyncPortal ()
{
    try
    {
        using var keyResponse = http.GetAsync("/api/proxy/keybinds").GetAwaiter().GetResult();
        keyResponse.EnsureSuccessStatusCode();
        using var keyJson = JsonDocument.Parse(keyResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult());
        var keybinds = keyJson.RootElement.GetProperty("keybinds");
        var signature = keybinds.GetRawText();
        if (signature != lastConfig)
        {
            lastConfig = signature;
            RegisterKeybinds(signature);
        }

        using var statusResponse = http.GetAsync("/api/proxy/status").GetAwaiter().GetResult();
        statusResponse.EnsureSuccessStatusCode();
        using var statusJson = JsonDocument.Parse(statusResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult());
        playersSnapshot = statusJson.RootElement.TryGetProperty("players", out var list) ? list.GetRawText() : "[]";
    }
    catch (Exception error) { Console.WriteLine($"Portal no disponible: {error.Message}"); }
}

void RegisterKeybinds (string signature)
{
    foreach (var id in hotkeys.Keys) NativeMethods.UnregisterHotKey(IntPtr.Zero, id);
    hotkeys.Clear();
    nextId = 1;
    using var keyJson = JsonDocument.Parse(signature);
    foreach (var pair in keyJson.RootElement.EnumerateObject())
    {
        if (!TryParseChord(pair.Value.GetString() ?? "", out var modifiers, out var vk)) continue;
        if (!NativeMethods.RegisterHotKey(IntPtr.Zero, nextId, modifiers | ModNoRepeat, vk))
        {
            Console.WriteLine($"Combinación ocupada: {pair.Name} ({pair.Value.GetString()})");
            continue;
        }
        hotkeys[nextId++] = pair.Name;
    }
    Console.WriteLine($"Atajos sincronizados: {hotkeys.Count}");
}

async Task PollPortalAsync ()
{
    var lastError = "";
    while (true)
    {
        try
        {
            using var keyResponse = await http.GetAsync("/api/proxy/keybinds").ConfigureAwait(false);
            keyResponse.EnsureSuccessStatusCode();
            using var keyJson = JsonDocument.Parse(await keyResponse.Content.ReadAsStringAsync().ConfigureAwait(false));
            var signature = keyJson.RootElement.GetProperty("keybinds").GetRawText();
            if (signature != lastConfig)
            {
                lastConfig = signature;
                pendingKeybinds.Enqueue(signature);
            }

            using var statusResponse = await http.GetAsync("/api/proxy/status").ConfigureAwait(false);
            statusResponse.EnsureSuccessStatusCode();
            using var statusJson = JsonDocument.Parse(await statusResponse.Content.ReadAsStringAsync().ConfigureAwait(false));
            var snapshot = statusJson.RootElement.TryGetProperty("players", out var list) ? list.GetRawText() : "[]";
            Interlocked.Exchange(ref playersSnapshot, snapshot);
            lastError = "";
        }
        catch (Exception error)
        {
            if (lastError != error.Message) Console.WriteLine($"Portal no disponible: {error.Message}");
            lastError = error.Message;
        }
        await Task.Delay(400).ConfigureAwait(false);
    }
}

void Dispatch (string module)
{
    using var snapshot = JsonDocument.Parse(Volatile.Read(ref playersSnapshot));
    if (snapshot.RootElement.ValueKind != JsonValueKind.Array) return;
    foreach (var player in snapshot.RootElement.EnumerateArray())
    {
        if (!player.TryGetProperty("hasUpstream", out var connected) || !connected.GetBoolean()) continue;
        if (!player.TryGetProperty("key", out var key) || !player.TryGetProperty("modules", out var modules)) return;
        object patch;
        if (module == "clickgui") patch = new Dictionary<string, bool> { ["openInGameGui"] = true };
        else if (!TryMakePatch(module, modules, out patch)) return;
        var body = Flatten(key.GetString()!, patch);
        using var response = http.PostAsJsonAsync("/api/proxy/module", body).GetAwaiter().GetResult();
        if (!response.IsSuccessStatusCode) Console.WriteLine($"No se pudo activar {module}: {response.Content.ReadAsStringAsync().GetAwaiter().GetResult()}");
        return;
    }
}

static Dictionary<string, object?> Flatten (string playerKey, object patch)
{
    var values = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(JsonSerializer.Serialize(patch))!;
    var result = new Dictionary<string, object?> { ["playerKey"] = playerKey };
    foreach (var (key, value) in values) result[key] = value.ValueKind switch
    {
        JsonValueKind.True => true, JsonValueKind.False => false,
        JsonValueKind.Number => value.GetDouble(), _ => value.ToString()
    };
    return result;
}

static bool TryMakePatch (string id, JsonElement modules, out object patch)
{
    var (field, apiField) = id switch
    {
        "automine" => ("autoMine", "autoMine"), "tpmine" => ("tpMine", "tpMine"),
        "arraylist" => ("arraylist", "arraylist"), "fullbright" => ("fullbright", "fullbright"),
        "oreesp" => ("oreEsp", "oreEsp"), "storageesp" => ("storageEsp", "storageEsp"),
        "tracers" => ("tracers", "tracers"), "radar" => ("radar", "radar"),
        "killaura" => ("killaura", "kaEnabled"), "beastmode" => ("beastMode", "beastMode"),
        "crit" => ("kaCrit", "kaCrit"), "tpaura" => ("tpaura", "tpaura"),
        "infreach" => ("infinitereach", "infinitereach"), "aimbot" => ("aimbot", "aimbot"),
        "fly" => ("fly", "fly"), "creativefly" => ("creativeFly", "creativeFly"),
        "noclip" => ("noclip", "noclip"), "antiborder" => ("flyAntiborder", "flyAntiborder"),
        "nofall" => ("noFall", "noFall"), "clickguisneak" => ("clickGuiSneak", "clickGuiSneak"),
        "joinmsg" => ("joinMessage", "joinMessage"), _ => ("", "")
    };
    if (field.Length == 0 || !modules.TryGetProperty(field, out var current) || current.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
    { patch = new { }; return false; }
    patch = new Dictionary<string, bool> { [apiField] = !current.GetBoolean() };
    return true;
}

static bool TryParseChord (string chord, out uint modifiers, out uint virtualKey)
{
    modifiers = 0; virtualKey = 0;
    var parts = chord.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
    if (parts.Length == 0) return false;
    foreach (var part in parts[..^1]) modifiers |= part switch { "CTRL" => ModControl, "ALT" => ModAlt, "SHIFT" => ModShift, _ => 0 };
    var key = parts[^1];
    if (key.StartsWith("Key") && key.Length == 4 && char.IsAsciiLetterUpper(key[3])) virtualKey = key[3];
    else if (key.StartsWith("Digit") && key.Length == 6 && char.IsAsciiDigit(key[5])) virtualKey = key[5];
    else if (key.StartsWith("F") && int.TryParse(key[1..], out var f) && f is >= 1 and <= 12) virtualKey = (uint)(0x70 + f - 1);
    else virtualKey = key switch
    {
        "Insert" => 0x2D, "Home" => 0x24, "End" => 0x23, "PageUp" => 0x21, "PageDown" => 0x22,
        "Space" => 0x20, "Tab" => 0x09, "Backspace" => 0x08,
        "Numpad0" => 0x60, "Numpad1" => 0x61, "Numpad2" => 0x62, "Numpad3" => 0x63,
        "Numpad4" => 0x64, "Numpad5" => 0x65, "Numpad6" => 0x66, "Numpad7" => 0x67,
        "Numpad8" => 0x68, "Numpad9" => 0x69, "NumpadAdd" => 0x6B, "NumpadSubtract" => 0x6D,
        "NumpadMultiply" => 0x6A, "NumpadDivide" => 0x6F, "NumpadDecimal" => 0x6E, _ => 0
    };
    return virtualKey != 0;
}

static bool IsMinecraftForeground ()
{
    var window = NativeMethods.GetForegroundWindow();
    if (window == IntPtr.Zero) return false;
    NativeMethods.GetWindowThreadProcessId(window, out var processId);
    try
    {
        var name = Process.GetProcessById((int)processId).ProcessName;
        return name.Equals("Minecraft.Windows", StringComparison.OrdinalIgnoreCase) || name.Equals("Minecraft", StringComparison.OrdinalIgnoreCase) || name.Equals("MinecraftUWP", StringComparison.OrdinalIgnoreCase);
    }
    catch { return false; }
}

static class NativeMethods
{
    [StructLayout(LayoutKind.Sequential)] public struct NativeMessage { public IntPtr HWnd; public uint Message; public IntPtr WParam; public IntPtr LParam; public uint Time; public int X; public int Y; }
    [DllImport("user32.dll", SetLastError = true)] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint virtualKey);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] public static extern bool PeekMessage(out NativeMessage message, IntPtr hWnd, uint filterMin, uint filterMax, uint remove);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
