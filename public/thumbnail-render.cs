#!/usr/bin/env dotnet

using System.Diagnostics;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

try
{
    await ThumbnailRenderer.RunAsync(args);
}
catch (Exception error)
{
    Console.Error.WriteLine($"Thumbnail generation failed: {error.Message}");
    Environment.ExitCode = 1;
}

static class ThumbnailRenderer
{
    const string DefaultUrl = "https://jongalloway.github.io/thumbnail-generator/";
    static readonly HashSet<string> TopicTemplates =
        ["dotnet-community-standup", "azure-developers-live", "azure-developers-on-demand"];
    static readonly HashSet<string> ClientOptions =
        ["base-url", "browser", "format", "output", "template", "timeout", "title", "topic"];

    public static async Task RunAsync(string[] args)
    {
        var options = ParseArgs(args);
        if (options.ContainsKey("help"))
        {
            Console.WriteLine("""
                Usage: dotnet run thumbnail-render.cs -- --title "My title" --output thumbnail.png

                Requires .NET SDK 10+ and a locally installed Edge, Chrome, or Chromium.
                No repository checkout, Node.js, Playwright, or NuGet packages are needed.
                Options: --template, --title, --topic, --subtitle, --pill, --background,
                  --logos, --resolution, --format (png/jpg/webp/svg), --output, --browser,
                  --timeout (milliseconds), --base-url. Other --name value pairs become URL fields.
                """);
            return;
        }

        var format = options.GetValueOrDefault("format", "png").ToLowerInvariant();
        if (format is not ("png" or "jpg" or "webp" or "svg"))
            throw new ArgumentException($"Unsupported format: {format}");
        if (!int.TryParse(options.GetValueOrDefault("timeout", "30000"), out var timeout) || timeout <= 0)
            throw new ArgumentException("--timeout must be a positive number of milliseconds");

        var url = BuildUrl(options, format);
        var browserPath = FindBrowser(options.GetValueOrDefault("browser"));
        var output = Path.GetFullPath(options.GetValueOrDefault("output", $"thumbnail.{format}"));
        var profile = Path.Combine(Path.GetTempPath(), $"thumbnail-render-{Guid.NewGuid():N}");
        Directory.CreateDirectory(profile);
        Process? browser = null;
        DevTools? devTools = null;
        JsonObject? completedStatus = null;
        using var deadline = new CancellationTokenSource(timeout);
        try
        {
            var start = new ProcessStartInfo(browserPath) { UseShellExecute = false };
            foreach (var argument in new[] {
                "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
                "--remote-debugging-port=0", $"--user-data-dir={profile}", "about:blank",
            })
                start.ArgumentList.Add(argument);
            browser = Process.Start(start) ?? throw new InvalidOperationException("Failed to start browser");
            devTools = await ConnectAsync(browser, profile, deadline.Token);
            await devTools.SendAsync("Browser.setDownloadBehavior", new JsonObject {
                ["behavior"] = "allowAndName", ["downloadPath"] = profile, ["eventsEnabled"] = true,
            }, null, deadline.Token);
            var target = await devTools.SendAsync("Target.createTarget", new JsonObject { ["url"] = "about:blank" }, null, deadline.Token);
            var attached = await devTools.SendAsync("Target.attachToTarget", new JsonObject {
                ["targetId"] = target["targetId"]!.GetValue<string>(), ["flatten"] = true,
            }, null, deadline.Token);
            var session = attached["sessionId"]!.GetValue<string>();
            await devTools.SendAsync("Page.enable", new JsonObject(), session, deadline.Token);
            var navigation = await devTools.SendAsync("Page.navigate", new JsonObject { ["url"] = url }, session, deadline.Token);
            if (navigation["errorText"] is JsonNode navigationError)
                throw new InvalidOperationException($"Navigation failed: {navigationError}");

            while (true)
            {
                var evaluation = await devTools.SendAsync("Runtime.evaluate", new JsonObject {
                    ["expression"] = "window.thumbnailGeneratorStatus || null", ["returnByValue"] = true,
                }, session, deadline.Token);
                var status = evaluation["result"]?["value"] as JsonObject;
                var state = status?["status"]?.GetValue<string>();
                if (state == "error") throw new InvalidOperationException("The hosted page reported a rendering error");
                if (state == "complete")
                {
                    byte[]? bytes = null;
                    if (status!["imageUrl"] is not null)
                    {
                        var image = await devTools.SendAsync("Runtime.evaluate", new JsonObject {
                            ["expression"] = """
                                (async () => {
                                    const response = await fetch(window.thumbnailGeneratorResult.imageUrl);
                                    if (!response.ok) throw new Error('Failed to read generated image');
                                    const bytes = new Uint8Array(await response.arrayBuffer());
                                    let binary = '';
                                    for (let offset = 0; offset < bytes.length; offset += 0x8000)
                                        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
                                    return btoa(binary);
                                })()
                                """,
                            ["awaitPromise"] = true, ["returnByValue"] = true,
                        }, session, deadline.Token);
                        var base64 = image["result"]?["value"]?.GetValue<string>()
                            ?? throw new InvalidOperationException($"Could not retrieve generated image: {image["exceptionDetails"]}");
                        bytes = Convert.FromBase64String(base64);
                    }
                    else if (devTools.CompletedDownload is string download)
                    {
                        bytes = await File.ReadAllBytesAsync(Path.Combine(profile, download), deadline.Token);
                    }

                    if (bytes is not null)
                    {
                        if (!IsImage(bytes, format))
                            throw new InvalidOperationException("The hosted page returned data that is not the requested image format");
                        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
                        await File.WriteAllBytesAsync(output, bytes, deadline.Token);
                        status!["output"] = output;
                        status.Remove("imageUrl");
                        completedStatus = status;
                        break;
                    }
                }
                await Task.Delay(100, deadline.Token);
            }
        }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested)
        {
            throw new TimeoutException($"Timed out after {timeout} ms waiting for the thumbnail");
        }
        finally
        {
            if (devTools is not null)
            {
                try
                {
                    using var closeTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                    await devTools.SendAsync("Browser.close", new JsonObject(), null, closeTimeout.Token);
                }
                catch (Exception error) when (error is WebSocketException or OperationCanceledException or InvalidOperationException)
                {
                    Console.Error.WriteLine($"Could not close the browser cleanly: {error.Message}");
                }
                devTools.Dispose();
            }
            if (browser is not null)
            {
                if (!browser.HasExited)
                {
                    using var exitTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                    try { await browser.WaitForExitAsync(exitTimeout.Token); }
                    catch (OperationCanceledException)
                    {
                        browser.Kill(entireProcessTree: true);
                        await browser.WaitForExitAsync();
                    }
                }
                browser.Dispose();
            }
            for (var attempt = 0; ; attempt++)
            {
                try { Directory.Delete(profile, recursive: true); break; }
                catch (IOException error)
                {
                    if (attempt < 20) { await Task.Delay(250); continue; }
                    Console.Error.WriteLine($"Could not remove temporary browser profile '{profile}': {error.Message}");
                    break;
                }
            }
        }
        Console.WriteLine(completedStatus!.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
    }

    static Dictionary<string, string> ParseArgs(string[] args)
    {
        var options = new Dictionary<string, string>(StringComparer.Ordinal);
        for (var i = 0; i < args.Length; i++)
        {
            if (args[i] is "--help" or "-h") return new() { ["help"] = "true" };
            if (!args[i].StartsWith("--", StringComparison.Ordinal) || args[i].Length == 2 ||
                i + 1 >= args.Length || args[i + 1].StartsWith("--", StringComparison.Ordinal))
                throw new ArgumentException($"Expected --name value, got {args[i]}");
            options[args[i][2..]] = args[++i];
        }
        return options;
    }

    static string BuildUrl(Dictionary<string, string> options, string format)
    {
        var template = options.GetValueOrDefault("template", "dotnet-blog");
        var uri = new Uri(options.GetValueOrDefault("base-url", DefaultUrl));
        if (uri.Scheme is not ("http" or "https")) throw new ArgumentException("The base URL must use HTTP or HTTPS");
        var query = new Dictionary<string, string> { ["render"] = "1", ["template"] = template, ["format"] = format };
        if (options.TryGetValue("title", out var title))
            query[TopicTemplates.Contains(template) ? "topic" : "title"] = title;
        if (options.TryGetValue("topic", out var topic)) query["topic"] = topic;
        foreach (var (name, value) in options)
            if (!ClientOptions.Contains(name) && value.Length > 0) query[name] = value;
        var builder = new UriBuilder(uri);
        var existing = builder.Query.TrimStart('?')
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Where(pair =>
            {
                var separator = pair.IndexOf('=');
                var key = separator < 0 ? pair : pair[..separator];
                key = Uri.UnescapeDataString(key.Replace('+', ' '));
                return !query.ContainsKey(key);
            });
        var additions = string.Join("&", query.Select(item => $"{Uri.EscapeDataString(item.Key)}={Uri.EscapeDataString(item.Value)}"));
        builder.Query = string.Join("&", existing.Append(additions).Where(value => value.Length > 0));
        return builder.Uri.ToString();
    }

    static string FindBrowser(string? explicitPath)
    {
        if (!string.IsNullOrEmpty(explicitPath))
            return File.Exists(explicitPath) ? explicitPath : throw new FileNotFoundException($"Browser not found: {explicitPath}");
        var candidates = new List<string>();
        if (OperatingSystem.IsWindows())
        {
            foreach (var root in new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) })
            {
                if (root.Length == 0) continue;
                candidates.Add(Path.Combine(root, "Microsoft", "Edge", "Application", "msedge.exe"));
                candidates.Add(Path.Combine(root, "Google", "Chrome", "Application", "chrome.exe"));
            }
        }
        else if (OperatingSystem.IsMacOS())
        {
            candidates.AddRange(["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "/Applications/Chromium.app/Contents/MacOS/Chromium"]);
        }
        string[] names = OperatingSystem.IsWindows() ? ["msedge.exe", "chrome.exe"] :
            ["microsoft-edge", "microsoft-edge-stable", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            candidates.AddRange(names.Select(name => Path.Combine(dir, name)));
        return candidates.FirstOrDefault(File.Exists)
            ?? throw new FileNotFoundException("Edge, Chrome, or Chromium not found. Specify its executable with --browser.");
    }

    static async Task<DevTools> ConnectAsync(Process browser, string profile, CancellationToken token)
    {
        var activePortFile = Path.Combine(profile, "DevToolsActivePort");
        var launcherExitTime = DateTime.UtcNow;
        while (true)
        {
            token.ThrowIfCancellationRequested();
            if (File.Exists(activePortFile))
            {
                var lines = await File.ReadAllLinesAsync(activePortFile, token);
                if (lines.Length >= 2 && int.TryParse(lines[0], out var port))
                {
                    var socket = new ClientWebSocket();
                    try
                    {
                        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{port}{lines[1]}"), token);
                        return new DevTools(socket);
                    }
                    catch (WebSocketException) { socket.Dispose(); }
                }
            }
            else if (!browser.HasExited) launcherExitTime = DateTime.UtcNow;
            else if (DateTime.UtcNow - launcherExitTime > TimeSpan.FromSeconds(5))
                throw new InvalidOperationException($"Browser exited with code {browser.ExitCode} before opening DevTools");
            await Task.Delay(100, token);
        }
    }

    static bool IsImage(byte[] bytes, string format) => format switch {
        "png" => bytes.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }),
        "jpg" => bytes.AsSpan().StartsWith(new byte[] { 255, 216, 255 }),
        "webp" => bytes.Length >= 12 && Encoding.ASCII.GetString(bytes, 0, 4) == "RIFF" && Encoding.ASCII.GetString(bytes, 8, 4) == "WEBP",
        "svg" => Encoding.UTF8.GetString(bytes, 0, Math.Min(bytes.Length, 256)).Contains("<svg", StringComparison.Ordinal),
        _ => false,
    };
}

sealed class DevTools(ClientWebSocket socket) : IDisposable
{
    int nextId;
    string? downloadId;
    public string? CompletedDownload { get; private set; }

    public async Task<JsonObject> SendAsync(string method, JsonObject parameters, string? session, CancellationToken token)
    {
        var id = ++nextId;
        var command = new JsonObject { ["id"] = id, ["method"] = method, ["params"] = parameters };
        if (session is not null) command["sessionId"] = session;
        await socket.SendAsync(Encoding.UTF8.GetBytes(command.ToJsonString()), WebSocketMessageType.Text, true, token);
        while (true)
        {
            using var buffer = new MemoryStream();
            var chunk = new byte[16384];
            WebSocketReceiveResult result;
            do
            {
                result = await socket.ReceiveAsync(new ArraySegment<byte>(chunk), token);
                if (result.MessageType == WebSocketMessageType.Close) throw new WebSocketException("Browser connection closed");
                buffer.Write(chunk, 0, result.Count);
            } while (!result.EndOfMessage);
            var message = JsonNode.Parse(buffer.ToArray())!.AsObject();
            if (message["id"]?.GetValue<int>() == id)
            {
                if (message["error"] is JsonNode error) throw new InvalidOperationException($"DevTools error: {error}");
                return message["result"]?.AsObject() ?? new JsonObject();
            }
            if (message["method"]?.GetValue<string>() == "Browser.downloadWillBegin" &&
                message["params"]?["url"]?.GetValue<string>().StartsWith("blob:", StringComparison.Ordinal) == true)
                downloadId = message["params"]!["guid"]!.GetValue<string>();
            if (message["method"]?.GetValue<string>() == "Browser.downloadProgress" &&
                message["params"]?["guid"]?.GetValue<string>() == downloadId)
            {
                var state = message["params"]!["state"]!.GetValue<string>();
                if (state == "canceled") throw new InvalidOperationException("Browser download was canceled");
                if (state == "completed") CompletedDownload = downloadId;
            }
        }
    }

    public void Dispose() => socket.Dispose();
}
