using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Your Filament Manager")]
[assembly: AssemblyDescription("Your Filament Manager - Desktop Application")]
[assembly: AssemblyConfiguration("")]
[assembly: AssemblyCompany("Giulio Cantarelli")]
[assembly: AssemblyProduct("Your Filament Manager")]
[assembly: AssemblyCopyright("Copyright © 2026 Giulio Cantarelli")]
[assembly: AssemblyTrademark("")]
[assembly: AssemblyCulture("")]
[assembly: ComVisible(false)]
[assembly: Guid("8c9e4b2a-5d1f-4e7b-9a3c-2f6d8e1a4b5c")]
[assembly: AssemblyVersion("1.2.0.0")]
[assembly: AssemblyFileVersion("1.2.0.0")]

namespace YourFilamentManager
{
    internal static class Program
    {
        private const int BasePort = 8080;
        private const int MaxPort = 8095;

        private static readonly object DbLock = new object();
        private static string _baseDir;
        private static string _publicDir;
        private static string _dataDir;
        private static string _dbFile;
        private static string _pairingFile;
        private static string _windowStateFile;
        private static string _layerProfilesFile;
        private static string _postProcessLogFile;
        private static volatile bool _running = true;
        private static TcpListener _listener;

        private const int SwShow = 5;
        private const int SwRestore = 9;
        private const int SwShowNormal = 1;
        private const int SwShowMinimized = 2;
        private const int SwShowMaximized = 3;
        private const uint WpfRestoreToMaximized = 2;
        private const uint GwOwner = 4;
        private const int GwlStyle = -16;
        private const int WsCaption = 0x00C00000;

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WINDOWPLACEMENT
        {
            public int length;
            public int flags;
            public int showCmd;
            public POINT ptMinPosition;
            public POINT ptMaxPosition;
            public RECT rcNormalPosition;
        }

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        private sealed class WindowState
        {
            public string Mode = "normal";
            public int X;
            public int Y;
            public int Width = 1320;
            public int Height = 880;
            public bool HasPosition;
        }

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsZoomed(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        private static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

        [DllImport("user32.dll")]
        private static extern int GetWindowLong(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        private static readonly HashSet<string> AllowedReadonlyEndpoints = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "/api/v1/device-management-server/device/list",
            "/api/v1/device-management-server/device/report-data/list",
            "/api/v1/device-management-server/local-file/page",
            "/api/v1/device-management-server/local-file/filename",
            "/api/v1/device-management-server/device/event-data/page",
            "/api/v1/account-center-server/account-info/account"
        };

        [STAThread]
        private static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;

            _baseDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            _publicDir = Path.Combine(_baseDir, "public");
            _dataDir = Path.Combine(_baseDir, "data");
            _dbFile = Path.Combine(_dataDir, "filament_db.json");
            _pairingFile = Path.Combine(_dataDir, "slicer_pairing.json");
            _windowStateFile = Path.Combine(_dataDir, "window_state.json");
            _layerProfilesFile = Path.Combine(_dataDir, "layer_profiles.json");
            _postProcessLogFile = Path.Combine(_dataDir, "postprocess.log");
            Directory.CreateDirectory(_dataDir);

            if (args != null && args.Length >= 2 && string.Equals(args[0], "--post-process", StringComparison.OrdinalIgnoreCase))
            {
                RunPostProcessGcode(args[1]);
                return;
            }

            string profileDir = Path.Combine(_dataDir, "desktop_app_profile");
            Directory.CreateDirectory(profileDir);

            if (!Directory.Exists(_publicDir))
            {
                MessageBox.Show(
                    "Cartella 'public' non trovata in:\n" + _baseDir,
                    "Your Filament Manager",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            WindowState savedWinState = LoadWindowState();

            bool createdNewMutex = false;
            using (Mutex mutex = new Mutex(true, "Local\\YourFilamentManagerNativeAppMutex", out createdNewMutex))
            {
                if (!createdNewMutex)
                {
                    int existingPort = FindActiveLoopbackPort();
                    string existingUrl = "http://127.0.0.1:" + existingPort;
                    string exe = FindAppBrowserExecutable();
                    if (!string.IsNullOrEmpty(exe))
                    {
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = exe,
                            Arguments = BuildBrowserArguments(existingUrl, profileDir, savedWinState),
                            WorkingDirectory = _baseDir,
                            UseShellExecute = false
                        });
                    }
                    else
                    {
                        Process.Start(new ProcessStartInfo(existingUrl) { UseShellExecute = true });
                    }
                    return;
                }

                ResetStaleSlicerPairingOnStartup();

                int boundPort = StartLoopbackListener();
                if (boundPort <= 0)
                {
                    MessageBox.Show(
                        "Impossibile avviare il canale locale dell'app (porte 8080-8095 occupate).",
                        "Your Filament Manager",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }

                Thread acceptThread = new Thread(AcceptLoop);
                acceptThread.IsBackground = true;
                acceptThread.Start();

                string appUrl = "http://127.0.0.1:" + boundPort;

                try
                {
                    string browserExe = FindAppBrowserExecutable();
                    if (!string.IsNullOrEmpty(browserExe))
                    {
                        ProcessStartInfo appPsi = new ProcessStartInfo();
                        appPsi.FileName = browserExe;
                        appPsi.Arguments = BuildBrowserArguments(appUrl, profileDir, savedWinState);
                        appPsi.WorkingDirectory = _baseDir;
                        appPsi.UseShellExecute = false;

                        using (Process appProc = Process.Start(appPsi))
                        {
                            if (appProc != null)
                            {
                                MonitorAndPersistWindowState(appProc, savedWinState);
                                appProc.WaitForExit();
                            }
                        }
                    }
                    else
                    {
                        Process.Start(new ProcessStartInfo(appUrl) { UseShellExecute = true });
                        Application.Run();
                    }
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Errore durante l'esecuzione dell'applicazione:\n" + ex.Message,
                        "Your Filament Manager",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                finally
                {
                    _running = false;
                    try { if (_listener != null) _listener.Stop(); } catch { }
                }
            }
        }

        private static WindowState LoadWindowState()
        {
            try
            {
                if (string.IsNullOrEmpty(_windowStateFile) || !File.Exists(_windowStateFile)) return null;
                string raw = File.ReadAllText(_windowStateFile, Encoding.UTF8);
                if (string.IsNullOrWhiteSpace(raw)) return null;

                Dictionary<string, object> dict = NewSerializer().Deserialize<Dictionary<string, object>>(raw);
                if (dict == null) return null;

                string mode = dict.ContainsKey("mode") ? Convert.ToString(dict["mode"], CultureInfo.InvariantCulture) : "normal";
                if (mode != "normal" && mode != "maximized" && mode != "fullscreen") mode = "normal";

                WindowState ws = new WindowState { Mode = mode };

                int width = dict.ContainsKey("width") ? Convert.ToInt32(dict["width"], CultureInfo.InvariantCulture) : 1320;
                int height = dict.ContainsKey("height") ? Convert.ToInt32(dict["height"], CultureInfo.InvariantCulture) : 880;
                if (width < 400 || width > 10000) width = 1320;
                if (height < 300 || height > 10000) height = 880;
                ws.Width = width;
                ws.Height = height;

                if (dict.ContainsKey("x") && dict.ContainsKey("y") && dict["x"] != null && dict["y"] != null)
                {
                    int x = Convert.ToInt32(dict["x"], CultureInfo.InvariantCulture);
                    int y = Convert.ToInt32(dict["y"], CultureInfo.InvariantCulture);
                    Rectangle candidate = new Rectangle(x, y, width, height);
                    bool visibleOnAny = false;
                    foreach (Screen scr in Screen.AllScreens)
                    {
                        Rectangle intersect = Rectangle.Intersect(scr.WorkingArea, candidate);
                        if (intersect.Width >= 100 && intersect.Height >= 80)
                        {
                            visibleOnAny = true;
                            break;
                        }
                    }
                    if (!visibleOnAny)
                    {
                        Rectangle primary = Screen.PrimaryScreen.WorkingArea;
                        ws.Width = Math.Min(width, Math.Max(400, primary.Width));
                        ws.Height = Math.Min(height, Math.Max(300, primary.Height));
                        x = primary.Left + Math.Max(0, (primary.Width - ws.Width) / 2);
                        y = primary.Top + Math.Max(0, (primary.Height - ws.Height) / 2);
                    }
                    ws.X = x;
                    ws.Y = y;
                    ws.HasPosition = true;
                }

                return ws;
            }
            catch
            {
                return null;
            }
        }

        private static void SaveWindowState(WindowState ws)
        {
            if (ws == null || string.IsNullOrEmpty(_windowStateFile)) return;
            try
            {
                Dictionary<string, object> payload = new Dictionary<string, object>
                {
                    { "mode", ws.Mode ?? "normal" },
                    { "width", ws.Width },
                    { "height", ws.Height }
                };
                if (ws.HasPosition)
                {
                    payload["x"] = ws.X;
                    payload["y"] = ws.Y;
                }
                string json = NewSerializer().Serialize(payload);
                File.WriteAllText(_windowStateFile, json, new UTF8Encoding(false));
            }
            catch
            {
            }
        }

        private static string BuildBrowserArguments(string appUrl, string profileDir, WindowState saved)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("--app=").Append(appUrl);
            sb.Append(" --user-data-dir=\"").Append(profileDir).Append("\"");
            sb.Append(" --no-first-run --no-default-browser-check --disable-background-mode");

            if (saved == null)
            {
                sb.Append(" --window-size=1320,880");
            }
            else if (saved.Mode == "fullscreen")
            {
                sb.Append(" --start-fullscreen");
            }
            else if (saved.Mode == "maximized")
            {
                sb.Append(" --start-maximized");
            }
            else
            {
                sb.Append(" --window-size=").Append(saved.Width).Append(',').Append(saved.Height);
                if (saved.HasPosition)
                {
                    sb.Append(" --window-position=").Append(saved.X).Append(',').Append(saved.Y);
                }
            }
            return sb.ToString();
        }

        private static bool IsUsableAppWindow(IntPtr hWnd)
        {
            if (hWnd == IntPtr.Zero || !IsWindowVisible(hWnd)) return false;
            RECT r;
            if (!GetWindowRect(hWnd, out r)) return false;
            return (r.Right - r.Left) >= 200 && (r.Bottom - r.Top) >= 200;
        }

        private static IntPtr FindBrowserWindowHandle(Process proc)
        {
            if (proc == null) return IntPtr.Zero;
            try
            {
                proc.Refresh();
                IntPtr main = proc.MainWindowHandle;
                if (IsUsableAppWindow(main)) return main;

                uint targetPid = (uint)proc.Id;
                IntPtr found = IntPtr.Zero;
                EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                {
                    uint pid;
                    GetWindowThreadProcessId(hWnd, out pid);
                    if (pid == targetPid && GetWindow(hWnd, GwOwner) == IntPtr.Zero && IsUsableAppWindow(hWnd))
                    {
                        found = hWnd;
                        return false;
                    }
                    return true;
                }, IntPtr.Zero);
                return found;
            }
            catch
            {
                return IntPtr.Zero;
            }
        }

        private static WindowState ReadLiveWindowState(IntPtr hwnd, WindowState previous)
        {
            try
            {
                WINDOWPLACEMENT wp = new WINDOWPLACEMENT();
                wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
                if (!GetWindowPlacement(hwnd, ref wp)) return null;

                int normalW = wp.rcNormalPosition.Right - wp.rcNormalPosition.Left;
                int normalH = wp.rcNormalPosition.Bottom - wp.rcNormalPosition.Top;
                int normX = wp.rcNormalPosition.Left;
                int normY = wp.rcNormalPosition.Top;

                WindowState next = new WindowState
                {
                    Mode = previous != null ? previous.Mode : "normal",
                    X = (normalW >= 400 && normalH >= 300) ? normX : (previous != null ? previous.X : 0),
                    Y = (normalW >= 400 && normalH >= 300) ? normY : (previous != null ? previous.Y : 0),
                    Width = (normalW >= 400 && normalH >= 300) ? normalW : (previous != null ? previous.Width : 1320),
                    Height = (normalW >= 400 && normalH >= 300) ? normalH : (previous != null ? previous.Height : 880),
                    HasPosition = (normalW >= 400 && normalH >= 300) || (previous != null && previous.HasPosition)
                };

                if (wp.showCmd == SwShowMinimized)
                {
                    if ((wp.flags & (int)WpfRestoreToMaximized) != 0)
                    {
                        next.Mode = "maximized";
                    }
                    return next;
                }

                RECT rect;
                if (!GetWindowRect(hwnd, out rect)) return null;
                int style = GetWindowLong(hwnd, GwlStyle);
                Rectangle bounds = Screen.FromHandle(hwnd).Bounds;

                bool isFullscreen =
                    (style & WsCaption) == 0 &&
                    rect.Left <= bounds.Left + 2 &&
                    rect.Top <= bounds.Top + 2 &&
                    rect.Right >= bounds.Right - 2 &&
                    rect.Bottom >= bounds.Bottom - 2;

                if (isFullscreen)
                {
                    next.Mode = "fullscreen";
                }
                else if (wp.showCmd == SwShowMaximized || IsZoomed(hwnd))
                {
                    next.Mode = "maximized";
                }
                else
                {
                    int w = rect.Right - rect.Left;
                    int h = rect.Bottom - rect.Top;
                    if (w >= 400 && h >= 300)
                    {
                        next.Mode = "normal";
                        next.X = rect.Left;
                        next.Y = rect.Top;
                        next.Width = w;
                        next.Height = h;
                        next.HasPosition = true;
                    }
                }

                return next;
            }
            catch
            {
                return null;
            }
        }

        private static bool WindowStatesDiffer(WindowState a, WindowState b)
        {
            if (a == null && b == null) return false;
            if (a == null || b == null) return true;
            if (!string.Equals(a.Mode, b.Mode, StringComparison.Ordinal)) return true;
            if (a.HasPosition != b.HasPosition) return true;
            if (Math.Abs(a.Width - b.Width) >= 2 || Math.Abs(a.Height - b.Height) >= 2) return true;
            if (a.HasPosition && (Math.Abs(a.X - b.X) >= 2 || Math.Abs(a.Y - b.Y) >= 2)) return true;
            return false;
        }

        private static void MonitorAndPersistWindowState(Process appProc, WindowState initialSaved)
        {
            WindowState lastSaved = initialSaved;
            bool appliedInitialMaximize = false;

            while (!appProc.HasExited)
            {
                try
                {
                    IntPtr hwnd = FindBrowserWindowHandle(appProc);
                    if (hwnd != IntPtr.Zero)
                    {
                        if (!appliedInitialMaximize)
                        {
                            appliedInitialMaximize = true;
                            if (initialSaved != null && initialSaved.Mode == "maximized" && !IsZoomed(hwnd))
                            {
                                ShowWindow(hwnd, SwShowMaximized);
                                Thread.Sleep(150);
                            }
                        }

                        WindowState live = ReadLiveWindowState(hwnd, lastSaved);
                        if (live != null && WindowStatesDiffer(live, lastSaved))
                        {
                            SaveWindowState(live);
                            lastSaved = live;
                        }
                    }
                }
                catch
                {
                }

                Thread.Sleep(400);
            }
        }

        private static string ReadConfiguredCloudUrl()
        {
            try
            {
                string cloudUrlFile = Path.Combine(_dataDir, "cloud_url.txt");
                if (File.Exists(cloudUrlFile))
                {
                    return (File.ReadAllText(cloudUrlFile, Encoding.UTF8) ?? "").Trim();
                }
            }
            catch { }
            return "";
        }

        private static int FindActiveLoopbackPort()
        {
            for (int p = BasePort; p <= MaxPort; p++)
            {
                if (IsPortOpen("127.0.0.1", p, 120)) return p;
            }
            return BasePort;
        }

        private static bool PushTokenToConfiguredCloud(string region, string token, string refreshToken)
        {
            if (string.IsNullOrWhiteSpace(token)) return false;
            try
            {
                string cloudUrl = ReadConfiguredCloudUrl().TrimEnd('/');
                if (string.IsNullOrWhiteSpace(cloudUrl)) return false;
                if (cloudUrl.IndexOf("localhost", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    cloudUrl.IndexOf("127.0.0.1", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return false;
                }

                string normRegion = string.Equals(region, "cn", StringComparison.OrdinalIgnoreCase) ? "cn" : "intl";
                string payload = NewSerializer().Serialize(new Dictionary<string, object>
                {
                    { "token", token.Trim() },
                    { "refreshToken", (refreshToken ?? "").Trim() },
                    { "region", normRegion }
                });

                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(cloudUrl + "/api/cloud/login");
                req.Method = "POST";
                req.ContentType = "application/json; charset=utf-8";
                req.Accept = "application/json";
                req.Timeout = 10000;
                byte[] bytes = Encoding.UTF8.GetBytes(payload);
                req.ContentLength = bytes.Length;
                using (Stream rs = req.GetRequestStream())
                {
                    rs.Write(bytes, 0, bytes.Length);
                }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream respStream = resp.GetResponseStream())
                using (StreamReader reader = new StreamReader(respStream, Encoding.UTF8))
                {
                    string body = reader.ReadToEnd();
                    if ((int)resp.StatusCode == 200 && body.IndexOf("\"ok\":true", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        return true;
                    }
                }
            }
            catch
            {
            }
            return false;
        }

        private static int StartLoopbackListener()
        {
            for (int port = BasePort; port <= MaxPort; port++)
            {
                try
                {
                    TcpListener listener = new TcpListener(IPAddress.Loopback, port);
                    listener.Start();
                    _listener = listener;
                    return port;
                }
                catch
                {
                }
            }
            return -1;
        }

        private static void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    if (_listener == null) break;
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClient, client);
                }
                catch
                {
                    if (!_running) break;
                    Thread.Sleep(25);
                }
            }
        }

        private static void HandleClient(object state)
        {
            TcpClient client = state as TcpClient;
            if (client == null) return;

            try
            {
                using (client)
                using (NetworkStream stream = client.GetStream())
                {
                    HttpRequestData req = ReadHttpRequest(stream);
                    if (req == null) return;

                    string method = req.Method;
                    string rawPath = req.RawPath;
                    int qIdx = rawPath.IndexOf('?');
                    string path = qIdx >= 0 ? rawPath.Substring(0, qIdx) : rawPath;

                    if (method == "OPTIONS")
                    {
                        WriteHttpResponse(stream, 204, "No Content", "text/plain; charset=utf-8", new byte[0]);
                        return;
                    }

                    if (path == "/api/info" && method == "GET")
                    {
                        var info = new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "mode", "desktop-native" },
                            { "port", ((IPEndPoint)_listener.LocalEndpoint).Port }
                        };
                        string cloudUrl = ReadConfiguredCloudUrl();
                        if (!string.IsNullOrEmpty(cloudUrl))
                        {
                            info["cloudAppUrl"] = cloudUrl;
                        }
                        WriteJsonResponse(stream, 200, NewSerializer().Serialize(info));
                        return;
                    }

                    if (path == "/api/data" && method == "GET")
                    {
                        SyncPairedSlicerTokenIfNeeded();
                        string json = ReadDbFileRaw();
                        if (string.IsNullOrWhiteSpace(json))
                        {
                            WriteJsonResponse(stream, 200, "{\"empty\":true}");
                        }
                        else
                        {
                            WriteJsonResponse(stream, 200, json);
                        }
                        return;
                    }

                    if (path == "/api/data" && method == "POST")
                    {
                        lock (DbLock)
                        {
                            File.WriteAllText(_dbFile, req.Body ?? "{}", new UTF8Encoding(false));
                        }
                        WriteJsonResponse(stream, 200, "{\"ok\":true}");
                        return;
                    }

                    if (path == "/api/slicer/status" && method == "GET")
                    {
                        WriteJsonResponse(stream, 200, HandleSlicerStatus());
                        return;
                    }

                    if (path == "/api/slicer/force-relogin" && method == "POST")
                    {
                        WriteJsonResponse(stream, 200, HandleSlicerForceRelogin());
                        return;
                    }

                    if (path == "/api/slicer/adopt-current" && method == "POST")
                    {
                        WriteJsonResponse(stream, 200, HandleSlicerAdoptCurrent());
                        return;
                    }

                    if (path == "/api/slicer/uploads" && method == "GET")
                    {
                        WriteJsonResponse(stream, 200, HandleSlicerUploads());
                        return;
                    }

                    if (path == "/api/slicer/postprocess-status" && method == "GET")
                    {
                        WriteJsonResponse(stream, 200, HandleSlicerPostProcessStatus());
                        return;
                    }

                    if (path == "/api/slicer/install-postprocess" && method == "POST")
                    {
                        WriteJsonResponse(stream, 200, HandleSlicerInstallPostProcess());
                        return;
                    }

                    if (path == "/api/slicer/layer-profiles" && method == "GET")
                    {
                        WriteJsonResponse(stream, 200, HandleSlicerLayerProfiles());
                        return;
                    }

                    if (path == "/api/cloud/login" && method == "POST")
                    {
                        WriteJsonResponse(stream, 200, HandleCloudLogin(req.Body));
                        return;
                    }

                    if (path == "/api/cloud/proxy" && method == "POST")
                    {
                        HandleCloudProxy(stream, req.Body);
                        return;
                    }

                    ServeStaticFile(stream, path);
                }
            }
            catch
            {
            }
        }

        // ====================================================================
        // ELEGOO SLICER DPAPI BRIDGE (100% LOCAL)
        // ====================================================================
        private static string GetElegooSlicerUserInfoPath()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ElegooSlicer", "user", "user_info");
        }

        private static string GetElegooSlicerExePath()
        {
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates = new string[]
            {
                Path.Combine(pf, "ElegooSlicer", "elegoo-slicer.exe"),
                Path.Combine(localApp, "Programs", "ElegooSlicer", "elegoo-slicer.exe"),
                Path.Combine(pf86, "ElegooSlicer", "elegoo-slicer.exe")
            };
            foreach (string c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
            }
            return null;
        }

        private static bool IsElegooSlicerRunning()
        {
            Process[] procs = Process.GetProcessesByName("elegoo-slicer");
            bool running = procs != null && procs.Length > 0;
            if (procs != null)
            {
                foreach (Process p in procs) p.Dispose();
            }
            return running;
        }

        private static Dictionary<string, object> ReadElegooSlicerUserInfo()
        {
            string path = GetElegooSlicerUserInfoPath();
            if (!File.Exists(path)) return null;

            try
            {
                byte[] encrypted = File.ReadAllBytes(path);
                byte[] decrypted = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
                string json = Encoding.UTF8.GetString(decrypted);
                var obj = NewSerializer().DeserializeObject(json) as Dictionary<string, object>;
                if (obj == null) return null;

                string rawRegion = GetStr(obj, "region").Trim().ToUpperInvariant();
                string normRegion = rawRegion == "CN" ? "cn" : "intl";

                return new Dictionary<string, object>
                {
                    { "token", GetStr(obj, "token").Trim() },
                    { "refreshToken", GetStr(obj, "refreshToken").Trim() },
                    { "loginStatus", GetInt(obj, "loginStatus") },
                    { "loginTime", GetInt64(obj, "loginTime") },
                    { "email", GetStr(obj, "email").Trim() },
                    { "nickname", GetStr(obj, "nickname").Trim() },
                    { "userId", GetStr(obj, "userId").Trim() },
                    { "region", normRegion }
                };
            }
            catch
            {
                return null;
            }
        }

        private static Dictionary<string, object> TestElegooTokenLive(string region, string token)
        {
            if (string.IsNullOrWhiteSpace(token)) return null;
            try
            {
                string baseUrl = GetMatrixBaseUrl(region);
                HttpResult res = InvokeElegooHttp(baseUrl + "/api/v1/account-center-server/account-info/account", "GET", null, token);
                if (res.StatusCode == 200 && !string.IsNullOrWhiteSpace(res.Body))
                {
                    var parsed = NewSerializer().DeserializeObject(res.Body) as Dictionary<string, object>;
                    if (parsed != null)
                    {
                        int code = GetInt(parsed, "code");
                        if ((code == 0 || code == 200) && parsed.ContainsKey("data"))
                        {
                            var dataDict = parsed["data"] as Dictionary<string, object>;
                            if (dataDict != null && !string.IsNullOrEmpty(GetStr(dataDict, "id")))
                            {
                                return dataDict;
                            }
                        }
                    }
                }
            }
            catch
            {
            }
            return null;
        }

        private static Dictionary<string, object> LoadPairingState()
        {
            lock (DbLock)
            {
                if (File.Exists(_pairingFile))
                {
                    try
                    {
                        string raw = File.ReadAllText(_pairingFile, Encoding.UTF8).TrimStart('\uFEFF');
                        var parsed = NewSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                        if (parsed != null) return parsed;
                    }
                    catch
                    {
                    }
                }
                return new Dictionary<string, object>
                {
                    { "firstRunCompleted", false },
                    { "waitingForFreshLogin", false },
                    { "baselineToken", "" },
                    { "baselineLoginTime", 0L },
                    { "pairedToken", "" },
                    { "pairedLoginTime", 0L }
                };
            }
        }

        private static void SavePairingState(Dictionary<string, object> pairing)
        {
            lock (DbLock)
            {
                string json = NewSerializer().Serialize(pairing);
                File.WriteAllText(_pairingFile, json, new UTF8Encoding(false));
            }
        }

        private static string ReadDbFileRaw()
        {
            lock (DbLock)
            {
                if (!File.Exists(_dbFile)) return null;
                return File.ReadAllText(_dbFile, Encoding.UTF8).TrimStart('\uFEFF');
            }
        }

        private static void SyncTokenIntoLocalDb(string region, string token, string refreshToken, Dictionary<string, object> userObj)
        {
            if (string.IsNullOrWhiteSpace(token)) return;
            lock (DbLock)
            {
                string rawDb = File.Exists(_dbFile) ? File.ReadAllText(_dbFile, Encoding.UTF8).TrimStart('\uFEFF') : "";
                string emailStr = userObj != null ? GetStr(userObj, "email") : "";
                var authObj = new Dictionary<string, object>
                {
                    { "loggedIn", true },
                    { "region", string.IsNullOrEmpty(region) ? "intl" : region },
                    { "email", emailStr },
                    { "token", token },
                    { "refreshToken", refreshToken ?? "" },
                    { "user", userObj }
                };
                string authJson = NewSerializer().Serialize(authObj);
                long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                string updated = ElegooCrypto.UpsertDbAuth(rawDb, authJson, nowMs);
                File.WriteAllText(_dbFile, updated, new UTF8Encoding(false));
            }
        }

        private static void SyncPairedSlicerTokenIfNeeded()
        {
            try
            {
                var pairing = LoadPairingState();
                if (!GetBool(pairing, "firstRunCompleted")) return;

                var slicerInfo = ReadElegooSlicerUserInfo();
                if (slicerInfo == null || GetInt(slicerInfo, "loginStatus") != 1) return;

                string tok = GetStr(slicerInfo, "token");
                if (string.IsNullOrWhiteSpace(tok)) return;

                string cloudUrl = ReadConfiguredCloudUrl();
                string lastPushed = GetStr(pairing, "lastCloudPushedToken");
                string lastPushedRef = GetStr(pairing, "lastCloudPushedRefreshToken");
                string refTok = GetStr(slicerInfo, "refreshToken");
                bool tokenChanged = tok != GetStr(pairing, "pairedToken");
                bool needsCloudPush = !string.IsNullOrWhiteSpace(cloudUrl) && (tok != lastPushed || (!string.IsNullOrWhiteSpace(refTok) && refTok != lastPushedRef));
                if (!tokenChanged && !needsCloudPush) return;

                string reg = GetStr(slicerInfo, "region");
                var liveUser = TestElegooTokenLive(reg, tok);
                if (liveUser != null)
                {
                    pairing["pairedToken"] = tok;
                    pairing["pairedLoginTime"] = GetInt64(slicerInfo, "loginTime");
                    if (tokenChanged)
                    {
                        SyncTokenIntoLocalDb(reg, tok, refTok, liveUser);
                    }
                    if (needsCloudPush && PushTokenToConfiguredCloud(reg, tok, refTok))
                    {
                        pairing["lastCloudPushedToken"] = tok;
                        pairing["lastCloudPushedRefreshToken"] = refTok;
                    }
                    SavePairingState(pairing);
                }
            }
            catch
            {
            }
        }

        private static string HandleSlicerStatus()
        {
            var ser = NewSerializer();
            try
            {
                var slicerInfo = ReadElegooSlicerUserInfo();
                var pairing = LoadPairingState();
                bool slicerRunning = IsElegooSlicerRunning();
                string appDataSlicerDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ElegooSlicer");
                bool slicerInstalled = !string.IsNullOrEmpty(GetElegooSlicerExePath()) || Directory.Exists(appDataSlicerDir);

                bool firstRunCompleted = GetBool(pairing, "firstRunCompleted");
                bool waitingForFresh = GetBool(pairing, "waitingForFreshLogin");

                if (!firstRunCompleted || waitingForFresh)
                {
                    if (
                        waitingForFresh &&
                        slicerInfo != null &&
                        GetInt(slicerInfo, "loginStatus") == 1 &&
                        !string.IsNullOrWhiteSpace(GetStr(slicerInfo, "token")) &&
                        (GetInt64(slicerInfo, "loginTime") > GetInt64(pairing, "baselineLoginTime") || GetStr(slicerInfo, "token") != GetStr(pairing, "baselineToken"))
                    )
                    {
                        string reg = GetStr(slicerInfo, "region");
                        string tok = GetStr(slicerInfo, "token");
                        string refTok = GetStr(slicerInfo, "refreshToken");
                        var liveUser = TestElegooTokenLive(reg, tok);
                        if (liveUser != null)
                        {
                            pairing["firstRunCompleted"] = true;
                            pairing["waitingForFreshLogin"] = false;
                            pairing["pairedToken"] = tok;
                            pairing["pairedLoginTime"] = GetInt64(slicerInfo, "loginTime");
                            if (PushTokenToConfiguredCloud(reg, tok, refTok))
                            {
                                pairing["lastCloudPushedToken"] = tok;
                                pairing["lastCloudPushedRefreshToken"] = refTok;
                            }
                            SavePairingState(pairing);
                            SyncTokenIntoLocalDb(reg, tok, refTok, liveUser);

                            return ser.Serialize(new Dictionary<string, object>
                            {
                                { "ok", true },
                                { "available", slicerInstalled },
                                { "paired", true },
                                { "needsForcedRelogin", false },
                                { "waitingForFreshLogin", false },
                                { "slicerRunning", slicerRunning },
                                { "token", tok },
                                { "refreshToken", refTok },
                                { "region", reg },
                                { "user", liveUser }
                            });
                        }
                    }

                    bool hasCurrentValidToken = false;
                    if (slicerInfo != null && GetInt(slicerInfo, "loginStatus") == 1 && !string.IsNullOrWhiteSpace(GetStr(slicerInfo, "token")))
                    {
                        hasCurrentValidToken = TestElegooTokenLive(GetStr(slicerInfo, "region"), GetStr(slicerInfo, "token")) != null;
                    }

                    return ser.Serialize(new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "available", slicerInstalled },
                        { "paired", false },
                        { "needsForcedRelogin", true },
                        { "waitingForFreshLogin", waitingForFresh },
                        { "hasCurrentValidToken", hasCurrentValidToken },
                        { "slicerRunning", slicerRunning }
                    });
                }

                if (slicerInfo != null && GetInt(slicerInfo, "loginStatus") == 1 && !string.IsNullOrWhiteSpace(GetStr(slicerInfo, "token")))
                {
                    string reg = GetStr(slicerInfo, "region");
                    string tok = GetStr(slicerInfo, "token");
                    string refTok = GetStr(slicerInfo, "refreshToken");
                    var liveUser = TestElegooTokenLive(reg, tok);
                    if (liveUser != null)
                    {
                        pairing["pairedToken"] = tok;
                        pairing["pairedLoginTime"] = GetInt64(slicerInfo, "loginTime");
                        if (PushTokenToConfiguredCloud(reg, tok, refTok))
                        {
                            pairing["lastCloudPushedToken"] = tok;
                            pairing["lastCloudPushedRefreshToken"] = refTok;
                        }
                        SavePairingState(pairing);
                        SyncTokenIntoLocalDb(reg, tok, refTok, liveUser);

                        return ser.Serialize(new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "available", slicerInstalled },
                            { "paired", true },
                            { "needsForcedRelogin", false },
                            { "waitingForFreshLogin", false },
                            { "slicerRunning", slicerRunning },
                            { "token", tok },
                            { "refreshToken", refTok },
                            { "region", reg },
                            { "user", liveUser }
                        });
                    }
                }

                return ser.Serialize(new Dictionary<string, object>
                {
                    { "ok", true },
                    { "available", slicerInstalled },
                    { "paired", false },
                    { "needsForcedRelogin", true },
                    { "waitingForFreshLogin", false },
                    { "slicerRunning", slicerRunning },
                    { "reason", "expired" }
                });
            }
            catch (Exception ex)
            {
                return ser.Serialize(new Dictionary<string, object>
                {
                    { "ok", false },
                    { "available", false },
                    { "error", ex.Message }
                });
            }
        }

        private static bool FocusElegooSlicerWindow()
        {
            bool focused = false;
            Process[] procs = Process.GetProcessesByName("elegoo-slicer");
            if (procs != null)
            {
                foreach (Process p in procs)
                {
                    try
                    {
                        IntPtr hWnd = p.MainWindowHandle;
                        if (hWnd != IntPtr.Zero)
                        {
                            ShowWindow(hWnd, IsIconic(hWnd) ? SwRestore : SwShow);
                            SetForegroundWindow(hWnd);
                            focused = true;
                        }
                    }
                    catch
                    {
                    }
                    finally
                    {
                        p.Dispose();
                    }
                }
            }
            return focused;
        }

        private static void ResetStaleSlicerPairingOnStartup()
        {
            try
            {
                if (IsElegooSlicerRunning()) return;

                string uiPath = GetElegooSlicerUserInfoPath();
                string bakPath = uiPath + ".bak";
                if (!File.Exists(uiPath) && File.Exists(bakPath))
                {
                    File.Move(bakPath, uiPath);
                }

                var pairing = LoadPairingState();
                if (GetBool(pairing, "waitingForFreshLogin"))
                {
                    pairing["waitingForFreshLogin"] = false;
                    SavePairingState(pairing);
                }
            }
            catch
            {
            }
        }

        private static string HandleSlicerForceRelogin()
        {
            var ser = NewSerializer();
            try
            {
                var slicerInfo = ReadElegooSlicerUserInfo();
                bool slicerRunning = IsElegooSlicerRunning();
                string baselineTok = slicerInfo != null ? GetStr(slicerInfo, "token") : "";
                long baselineTs = slicerInfo != null ? GetInt64(slicerInfo, "loginTime") : 0L;
                string exePath = GetElegooSlicerExePath();

                var newPairing = new Dictionary<string, object>
                {
                    { "firstRunCompleted", false },
                    { "waitingForFreshLogin", true },
                    { "baselineToken", baselineTok },
                    { "baselineLoginTime", baselineTs },
                    { "pairedToken", "" },
                    { "pairedLoginTime", 0L }
                };

                bool slicerLaunched = false;
                if (slicerRunning)
                {
                    bool focused = FocusElegooSlicerWindow();
                    if (!focused && !string.IsNullOrEmpty(exePath))
                    {
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = exePath,
                            WorkingDirectory = Path.GetDirectoryName(exePath),
                            UseShellExecute = true,
                            WindowStyle = ProcessWindowStyle.Normal
                        });
                        slicerLaunched = true;
                    }
                }
                else
                {
                    if (string.IsNullOrEmpty(exePath))
                    {
                        return ser.Serialize(new Dictionary<string, object>
                        {
                            { "ok", false },
                            { "error", "Elegoo Slicer non trovato sul PC (atteso in Programmi\\ElegooSlicer\\elegoo-slicer.exe)." }
                        });
                    }

                    string uiPath = GetElegooSlicerUserInfoPath();
                    if (File.Exists(uiPath))
                    {
                        File.Copy(uiPath, uiPath + ".bak", true);
                        File.Delete(uiPath);
                    }

                    Process.Start(new ProcessStartInfo
                    {
                        FileName = exePath,
                        WorkingDirectory = Path.GetDirectoryName(exePath),
                        UseShellExecute = true,
                        WindowStyle = ProcessWindowStyle.Normal
                    });
                    slicerLaunched = true;
                }

                SavePairingState(newPairing);
                return ser.Serialize(new Dictionary<string, object>
                {
                    { "ok", true },
                    { "waitingForFreshLogin", true },
                    { "slicerRunning", slicerRunning },
                    { "slicerLaunched", slicerLaunched }
                });
            }
            catch (Exception ex)
            {
                return ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } });
            }
        }

        private static string HandleSlicerAdoptCurrent()
        {
            var ser = NewSerializer();
            try
            {
                var slicerInfo = ReadElegooSlicerUserInfo();
                if (slicerInfo != null && GetInt(slicerInfo, "loginStatus") == 1 && !string.IsNullOrWhiteSpace(GetStr(slicerInfo, "token")))
                {
                    string reg = GetStr(slicerInfo, "region");
                    string tok = GetStr(slicerInfo, "token");
                    string refTok = GetStr(slicerInfo, "refreshToken");
                    var liveUser = TestElegooTokenLive(reg, tok);
                    if (liveUser != null)
                    {
                        var pairing = new Dictionary<string, object>
                        {
                            { "firstRunCompleted", true },
                            { "waitingForFreshLogin", false },
                            { "baselineToken", "" },
                            { "baselineLoginTime", 0L },
                            { "pairedToken", tok },
                            { "pairedLoginTime", GetInt64(slicerInfo, "loginTime") }
                        };
                        if (PushTokenToConfiguredCloud(reg, tok, refTok))
                        {
                            pairing["lastCloudPushedToken"] = tok;
                            pairing["lastCloudPushedRefreshToken"] = refTok;
                        }
                        SavePairingState(pairing);
                        SyncTokenIntoLocalDb(reg, tok, refTok, liveUser);

                        return ser.Serialize(new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "paired", true },
                            { "token", tok },
                            { "refreshToken", refTok },
                            { "region", reg },
                            { "user", liveUser }
                        });
                    }
                }
                return ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "Nessuna sessione attiva valida trovata in Elegoo Slicer." } });
            }
            catch (Exception ex)
            {
                return ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } });
            }
        }

        private static string HandleSlicerUploads()
        {
            var ser = NewSerializer();
            var uploads = new List<Dictionary<string, object>>();
            try
            {
                string logDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ElegooSlicer", "log");
                if (!Directory.Exists(logDir))
                {
                    return ser.Serialize(new Dictionary<string, object> { { "ok", true }, { "uploads", uploads } });
                }

                string[] logFiles = Directory.GetFiles(logDir, "debug_*.log*");
                foreach (string fp in logFiles)
                {
                    try
                    {
                        using (FileStream fs = new FileStream(fp, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                        using (StreamReader reader = new StreamReader(fs, Encoding.UTF8))
                        {
                            string line;
                            while ((line = reader.ReadLine()) != null)
                            {
                                if (line.IndexOf("\"method\":\"start_upload\"", StringComparison.Ordinal) < 0) continue;

                                long uploadedAtMs = 0L;
                                Match tsMatch = Regex.Match(line, @"(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})");
                                if (tsMatch.Success)
                                {
                                    DateTime dt;
                                    if (DateTime.TryParseExact(
                                        tsMatch.Groups[1].Value,
                                        "yyyy-MM-dd HH:mm:ss",
                                        CultureInfo.InvariantCulture,
                                        DateTimeStyles.AssumeLocal,
                                        out dt))
                                    {
                                        uploadedAtMs = new DateTimeOffset(dt).ToUnixTimeMilliseconds();
                                    }
                                }

                                int jsonStart = line.IndexOf('{');
                                if (jsonStart < 0) continue;

                                string rawJson = line.Substring(jsonStart);
                                string cleanJson = Regex.Replace(rawJson, "\"thumbnail\"\\s*:\\s*\"[^\"]*\"", "\"thumbnail\":\"\"");

                                var obj = ser.DeserializeObject(cleanJson) as Dictionary<string, object>;
                                if (obj == null || !obj.ContainsKey("params")) continue;
                                var prms = obj["params"] as Dictionary<string, object>;
                                if (prms == null) continue;

                                string modelName = GetStr(prms, "modelName").Trim();
                                if (string.IsNullOrEmpty(modelName)) continue;

                                double totalWeight = 0.0;
                                if (prms.ContainsKey("totalWeight") && prms["totalWeight"] != null)
                                {
                                    double.TryParse(
                                        Convert.ToString(prms["totalWeight"], CultureInfo.InvariantCulture),
                                        NumberStyles.Any,
                                        CultureInfo.InvariantCulture,
                                        out totalWeight);
                                }

                                var breakdownList = new List<Dictionary<string, object>>();
                                if (prms.ContainsKey("filamentList") && prms["filamentList"] is IEnumerable)
                                {
                                    foreach (object rawItem in (IEnumerable)prms["filamentList"])
                                    {
                                        var item = rawItem as Dictionary<string, object>;
                                        if (item == null) continue;

                                        double w = 0.0;
                                        if (item.ContainsKey("filamentWeight") && item["filamentWeight"] != null)
                                        {
                                            double.TryParse(
                                                Convert.ToString(item["filamentWeight"], CultureInfo.InvariantCulture),
                                                NumberStyles.Any,
                                                CultureInfo.InvariantCulture,
                                                out w);
                                        }
                                        if (w <= 0.01) continue;

                                        int slot = 0;
                                        if (item.ContainsKey("mappedMmsFilament"))
                                        {
                                            var mms = item["mappedMmsFilament"] as Dictionary<string, object>;
                                            if (mms != null && mms.ContainsKey("trayId") && mms["trayId"] != null)
                                            {
                                                int trayId;
                                                if (int.TryParse(Convert.ToString(mms["trayId"], CultureInfo.InvariantCulture), out trayId) && trayId >= 0 && trayId <= 3)
                                                {
                                                    slot = trayId + 1;
                                                }
                                            }
                                        }
                                        if (slot < 1 || slot > 4)
                                        {
                                            int idx = GetInt(item, "index");
                                            slot = idx + 1;
                                            if (slot < 1) slot = 1;
                                            if (slot > 4) slot = 4;
                                        }

                                        breakdownList.Add(new Dictionary<string, object>
                                        {
                                            { "slot", slot },
                                            { "grams", Math.Round(w, 2) },
                                            { "color", GetStr(item, "filamentColor").Trim() },
                                            { "type", GetStr(item, "filamentType").Trim() },
                                            { "name", GetStr(item, "filamentName").Trim() }
                                        });
                                    }
                                }

                                if (breakdownList.Count == 0) continue;

                                string filename = modelName.EndsWith(".gcode", StringComparison.OrdinalIgnoreCase)
                                    ? modelName
                                    : modelName + ".gcode";

                                uploads.Add(new Dictionary<string, object>
                                {
                                    { "modelName", modelName },
                                    { "filename", filename },
                                    { "totalWeight", Math.Round(totalWeight, 2) },
                                    { "uploadedAtMs", uploadedAtMs },
                                    { "filamentBreakdown", breakdownList }
                                });
                            }
                        }
                    }
                    catch
                    {
                    }
                }

                uploads.Sort((a, b) => GetInt64(a, "uploadedAtMs").CompareTo(GetInt64(b, "uploadedAtMs")));
                return ser.Serialize(new Dictionary<string, object> { { "ok", true }, { "uploads", uploads } });
            }
            catch (Exception ex)
            {
                return ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message }, { "uploads", uploads } });
            }
        }

        // ====================================================================
        // ELEGOO SLICER POST-PROCESSING G-CODE LAYER PROFILER (NO DAEMON)
        // ====================================================================
        private static string NormalizeLayerFileKey(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "";
            string s = raw.Trim().Replace('\\', '/');
            int slash = s.LastIndexOf('/');
            if (slash >= 0) s = s.Substring(slash + 1);
            return s.Trim().ToLowerInvariant();
        }

        private static double[] ParseCsvDoubles(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return new double[0];
            string[] parts = raw.Split(new char[] { ',', ';', ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            var list = new List<double>();
            foreach (string p in parts)
            {
                double v;
                if (double.TryParse(p.Trim(), NumberStyles.Any, CultureInfo.InvariantCulture, out v))
                {
                    list.Add(v);
                }
            }
            return list.ToArray();
        }

        private static double ParseDurationStringSeconds(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return 0.0;
            double total = 0.0;
            var rx = new Regex(@"(\d+(?:\.\d+)?)\s*(d|h|m|s)", RegexOptions.IgnoreCase);
            foreach (Match m in rx.Matches(raw))
            {
                double val;
                if (!double.TryParse(m.Groups[1].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out val)) continue;
                string unit = m.Groups[2].Value.ToLowerInvariant();
                if (unit == "d") total += val * 86400.0;
                else if (unit == "h") total += val * 3600.0;
                else if (unit == "m") total += val * 60.0;
                else if (unit == "s") total += val;
            }
            return total;
        }

        private static object[] FormatLayerPointTuple(double[] pt)
        {
            if (pt.Length >= 4)
            {
                return new object[]
                {
                    (int)Math.Round(pt[0]),
                    Math.Round(pt[1], 2),
                    Math.Round(pt[2], 1),
                    Math.Round(pt[3], 2)
                };
            }
            return new object[] { (int)Math.Round(pt[0]), Math.Round(pt[1], 2) };
        }

        private static List<object> DownsampleLayerPoints(List<double[]> rawPts, int maxPts)
        {
            var outList = new List<object>();
            if (rawPts == null || rawPts.Count == 0) return outList;
            if (rawPts.Count <= maxPts)
            {
                foreach (var pt in rawPts)
                {
                    outList.Add(FormatLayerPointTuple(pt));
                }
                return outList;
            }
            int lastIdx = rawPts.Count - 1;
            int prevIdx = -1;
            for (int i = 0; i < maxPts; i++)
            {
                int idx = (int)Math.Round((double)i * lastIdx / (maxPts - 1));
                if (idx == prevIdx) continue;
                prevIdx = idx;
                outList.Add(FormatLayerPointTuple(rawPts[idx]));
            }
            return outList;
        }

        private static void AppendPostProcessLog(string line)
        {
            try
            {
                string stamped = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) + " " + line;
                var lines = new List<string>();
                if (File.Exists(_postProcessLogFile))
                {
                    lines.AddRange(File.ReadAllLines(_postProcessLogFile, Encoding.UTF8));
                }
                lines.Add(stamped);
                if (lines.Count > 40)
                {
                    lines = lines.GetRange(lines.Count - 40, 40);
                }
                File.WriteAllLines(_postProcessLogFile, lines.ToArray(), new UTF8Encoding(false));
            }
            catch
            {
            }
        }

        private static List<Dictionary<string, object>> LoadLocalLayerProfiles()
        {
            var list = new List<Dictionary<string, object>>();
            try
            {
                if (!File.Exists(_layerProfilesFile)) return list;
                var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                string raw = File.ReadAllText(_layerProfilesFile, Encoding.UTF8);
                var parsed = ser.DeserializeObject(raw) as IEnumerable;
                if (parsed == null) return list;
                foreach (object item in parsed)
                {
                    var d = item as Dictionary<string, object>;
                    if (d != null) list.Add(d);
                }
            }
            catch
            {
            }
            return list;
        }

        private static void SaveLocalLayerProfile(Dictionary<string, object> profile)
        {
            lock (DbLock)
            {
                var list = LoadLocalLayerProfiles();
                string fk = GetStr(profile, "fileKey");
                list.RemoveAll(p => string.Equals(GetStr(p, "fileKey"), fk, StringComparison.OrdinalIgnoreCase));
                list.Insert(0, profile);
                list.Sort((a, b) => GetInt64(b, "createdAt").CompareTo(GetInt64(a, "createdAt")));
                if (list.Count > 50) list = list.GetRange(0, 50);
                var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                string json = ser.Serialize(list);
                string tmp = _layerProfilesFile + ".tmp";
                File.WriteAllText(tmp, json, new UTF8Encoding(false));
                if (File.Exists(_layerProfilesFile)) File.Delete(_layerProfilesFile);
                File.Move(tmp, _layerProfilesFile);
            }
        }

        private static string GetExeFullPath()
        {
            try
            {
                return Assembly.GetExecutingAssembly().Location;
            }
            catch
            {
                return Path.Combine(_baseDir, "Your_Filament_Manager.exe");
            }
        }

        private static string GetElegooProcessDir()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ElegooSlicer", "user", "default", "process");
        }

        private static bool HasPostProcessEntry(Dictionary<string, object> preset, string exePath)
        {
            if (preset == null || !preset.ContainsKey("post_process") || preset["post_process"] == null) return false;
            var arr = preset["post_process"] as IEnumerable;
            if (arr == null || arr is string)
            {
                string s = Convert.ToString(preset["post_process"], CultureInfo.InvariantCulture) ?? "";
                return s.IndexOf("Your_Filament_Manager.exe", StringComparison.OrdinalIgnoreCase) >= 0 &&
                       s.IndexOf("--post-process", StringComparison.OrdinalIgnoreCase) >= 0;
            }
            foreach (object it in arr)
            {
                string s = Convert.ToString(it, CultureInfo.InvariantCulture) ?? "";
                if (s.IndexOf("Your_Filament_Manager.exe", StringComparison.OrdinalIgnoreCase) >= 0 &&
                    s.IndexOf("--post-process", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return true;
                }
            }
            return false;
        }

        private static string HandleSlicerPostProcessStatus()
        {
            var ser = new JavaScriptSerializer();
            string exePath = GetExeFullPath();
            string procDir = GetElegooProcessDir();
            int total = 0;
            int installed = 0;
            try
            {
                if (Directory.Exists(procDir))
                {
                    foreach (string fp in Directory.GetFiles(procDir, "*.json"))
                    {
                        total++;
                        try
                        {
                            string raw = File.ReadAllText(fp, Encoding.UTF8);
                            var obj = ser.Deserialize<Dictionary<string, object>>(raw);
                            if (HasPostProcessEntry(obj, exePath)) installed++;
                        }
                        catch
                        {
                        }
                    }
                }
            }
            catch
            {
            }
            int profileCount = LoadLocalLayerProfiles().Count;
            return ser.Serialize(new Dictionary<string, object>
            {
                { "ok", true },
                { "installedCount", installed },
                { "totalCount", total },
                { "exePath", exePath },
                { "profileCount", profileCount }
            });
        }

        private static string HandleSlicerInstallPostProcess()
        {
            var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            string exePath = GetExeFullPath();
            string cmdEntry = "\"" + exePath + "\" --post-process";
            string procDir = GetElegooProcessDir();
            if (!Directory.Exists(procDir))
            {
                return ser.Serialize(new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "Cartella profili processo Elegoo Slicer non trovata." }
                });
            }

            string backupDir = Path.Combine(_dataDir, "slicer_process_backups");
            Directory.CreateDirectory(backupDir);
            int total = 0;
            int updated = 0;
            foreach (string fp in Directory.GetFiles(procDir, "*.json"))
            {
                total++;
                try
                {
                    string backupPath = Path.Combine(backupDir, Path.GetFileName(fp) + ".bak");
                    if (!File.Exists(backupPath))
                    {
                        File.Copy(fp, backupPath, false);
                    }
                    string raw = File.ReadAllText(fp, Encoding.UTF8);
                    var obj = ser.Deserialize<Dictionary<string, object>>(raw);
                    if (obj == null) continue;

                    var nextScripts = new List<string>();
                    if (obj.ContainsKey("post_process") && obj["post_process"] != null)
                    {
                        var arr = obj["post_process"] as IEnumerable;
                        if (arr != null && !(arr is string))
                        {
                            foreach (object it in arr)
                            {
                                string s = (Convert.ToString(it, CultureInfo.InvariantCulture) ?? "").Trim();
                                if (string.IsNullOrEmpty(s)) continue;
                                if (s.IndexOf("Your_Filament_Manager.exe", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                                nextScripts.Add(s);
                            }
                        }
                    }
                    nextScripts.Add(cmdEntry);
                    obj["post_process"] = nextScripts;

                    string outJson = ser.Serialize(obj);
                    File.WriteAllText(fp, outJson, new UTF8Encoding(false));
                    updated++;
                }
                catch
                {
                }
            }
            return ser.Serialize(new Dictionary<string, object>
            {
                { "ok", updated > 0 || total == 0 },
                { "updatedCount", updated },
                { "totalCount", total },
                { "exePath", exePath }
            });
        }

        private static string HandleSlicerLayerProfiles()
        {
            var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            return ser.Serialize(new Dictionary<string, object>
            {
                { "ok", true },
                { "profiles", LoadLocalLayerProfiles() }
            });
        }

        private static Dictionary<string, object> ParseGcodeLayerProfile(string gcodePath, string outNameHint)
        {
            const int MaxTools = 4;
            bool relativeE = true;
            bool relativeXYZ = false;
            double lastE = 0.0;
            double curX = 0.0;
            double curY = 0.0;
            double curZ = 0.0;
            double curF = 1800.0;
            double cumSec = 0.0;
            double modelTimeMetaSec = 0.0;
            double estTimeMetaSec = 0.0;
            long totalFileBytes = 1L;
            long bytesRead = 0L;
            int curLayer = -1;
            int curT = 0;
            int layerCountMeta = 0;
            double[] mmByT = new double[MaxTools];
            double[] footerMm = new double[0];
            double[] footerGrams = new double[0];
            double totalGramsMeta = 0.0;
            double[] densities = new double[0];
            double[] diameters = new double[0];

            var snapshots = new List<double[]>(); // [layer, mm0, mm1, mm2, mm3, cumSec, bytePct]
            Action recordSnap = () =>
            {
                if (curLayer < 0) return;
                double bytePct = Math.Min(100.0, Math.Max(0.0, ((double)bytesRead / totalFileBytes) * 100.0));
                if (snapshots.Count > 0 && (int)snapshots[snapshots.Count - 1][0] == curLayer)
                {
                    double[] last = snapshots[snapshots.Count - 1];
                    last[1] = mmByT[0];
                    last[2] = mmByT[1];
                    last[3] = mmByT[2];
                    last[4] = mmByT[3];
                    last[5] = cumSec;
                    last[6] = bytePct;
                }
                else
                {
                    snapshots.Add(new double[] { curLayer, mmByT[0], mmByT[1], mmByT[2], mmByT[3], cumSec, bytePct });
                }
            };

            var rxLayer = new Regex(@"^;\s*LAYER:(\d+)", RegexOptions.IgnoreCase);
            var rxLayerNum = new Regex(@"^;\s*layer_num\s*=\s*(\d+)", RegexOptions.IgnoreCase);
            var rxLayerCount = new Regex(@"^;\s*LAYER_COUNT:(\d+)", RegexOptions.IgnoreCase);
            var rxT = new Regex(@"(?:^|\s)T(\d+)", RegexOptions.IgnoreCase);
            var rxL = new Regex(@"(?:^|\s)L(\d+(?:\.\d+)?)", RegexOptions.IgnoreCase);
            var wsSep = new char[] { ' ', '\t' };

            using (var fs = new FileStream(gcodePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (var sr = new StreamReader(fs, Encoding.UTF8, true, 65536))
            {
                totalFileBytes = Math.Max(1L, fs.Length);
                string rawLine;
                while ((rawLine = sr.ReadLine()) != null)
                {
                    bytesRead += Encoding.UTF8.GetByteCount(rawLine) + 1;
                    if (rawLine.Length == 0) continue;
                    char c0 = rawLine[0];
                    if (c0 == ';')
                    {
                        if (rawLine.IndexOf("LAYER", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            var ml = rxLayer.Match(rawLine);
                            if (ml.Success)
                            {
                                recordSnap();
                                int n;
                                if (int.TryParse(ml.Groups[1].Value, out n)) curLayer = n;
                                continue;
                            }
                            var mc = rxLayerCount.Match(rawLine);
                            if (mc.Success)
                            {
                                int n;
                                if (int.TryParse(mc.Groups[1].Value, out n) && n > layerCountMeta) layerCountMeta = n;
                                continue;
                            }
                        }
                        if (rawLine.IndexOf("layer_num", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            var mln = rxLayerNum.Match(rawLine);
                            if (mln.Success)
                            {
                                recordSnap();
                                int n;
                                if (int.TryParse(mln.Groups[1].Value, out n)) curLayer = n;
                                continue;
                            }
                        }
                        int mtIdx = rawLine.IndexOf("model printing time:", StringComparison.OrdinalIgnoreCase);
                        if (mtIdx >= 0)
                        {
                            string sub = rawLine.Substring(mtIdx + "model printing time:".Length);
                            int nextSemi = sub.IndexOf(';');
                            if (nextSemi >= 0) sub = sub.Substring(0, nextSemi);
                            double sec = ParseDurationStringSeconds(sub);
                            if (sec > 0) modelTimeMetaSec = sec;
                        }
                        int eqIdx = rawLine.IndexOf('=');
                        if (eqIdx > 0)
                        {
                            if (rawLine.IndexOf("filament used [mm]", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                footerMm = ParseCsvDoubles(rawLine.Substring(eqIdx + 1));
                            }
                            else if (rawLine.IndexOf("total filament used [g]", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                var vals = ParseCsvDoubles(rawLine.Substring(eqIdx + 1));
                                double sum = 0.0;
                                foreach (double v in vals) if (v > 0) sum += v;
                                if (sum > 0) totalGramsMeta = sum;
                            }
                            else if (rawLine.IndexOf("filament used [g]", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                footerGrams = ParseCsvDoubles(rawLine.Substring(eqIdx + 1));
                            }
                            else if (rawLine.IndexOf("filament_density", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                densities = ParseCsvDoubles(rawLine.Substring(eqIdx + 1));
                            }
                            else if (rawLine.IndexOf("filament_diameter", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                diameters = ParseCsvDoubles(rawLine.Substring(eqIdx + 1));
                            }
                            else if (rawLine.IndexOf("estimated printing time (normal mode)", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                double sec = ParseDurationStringSeconds(rawLine.Substring(eqIdx + 1));
                                if (sec > 0) estTimeMetaSec = sec;
                            }
                        }
                        continue;
                    }

                    string line = rawLine;
                    int semi = line.IndexOf(';');
                    if (semi >= 0) line = line.Substring(0, semi);
                    line = line.Trim();
                    if (line.Length == 0) continue;

                    char lead = char.ToUpperInvariant(line[0]);
                    if (lead == 'G')
                    {
                        bool isMove = line.Length >= 2 && (line[1] == '0' || line[1] == '1' || line[1] == '2' || line[1] == '3') &&
                            (line.Length == 2 || line[2] == ' ' || line[2] == '\t');
                        if (isMove)
                        {
                            double dx = 0.0, dy = 0.0, dz = 0.0, deltaE = 0.0;
                            bool hasE = false;
                            string[] toks = line.Split(wsSep, StringSplitOptions.RemoveEmptyEntries);
                            for (int i = 1; i < toks.Length; i++)
                            {
                                string tok = toks[i];
                                if (tok.Length < 2) continue;
                                char axis = char.ToUpperInvariant(tok[0]);
                                if (axis != 'X' && axis != 'Y' && axis != 'Z' && axis != 'E' && axis != 'F') continue;
                                double val;
                                if (!double.TryParse(tok.Substring(1), NumberStyles.Float, CultureInfo.InvariantCulture, out val)) continue;
                                if (axis == 'X')
                                {
                                    if (relativeXYZ) { dx = val; curX += val; }
                                    else { dx = val - curX; curX = val; }
                                }
                                else if (axis == 'Y')
                                {
                                    if (relativeXYZ) { dy = val; curY += val; }
                                    else { dy = val - curY; curY = val; }
                                }
                                else if (axis == 'Z')
                                {
                                    if (relativeXYZ) { dz = val; curZ += val; }
                                    else { dz = val - curZ; curZ = val; }
                                }
                                else if (axis == 'E')
                                {
                                    hasE = true;
                                    deltaE = relativeE ? val : (val - lastE);
                                    if (!relativeE) lastE = val;
                                }
                                else if (axis == 'F' && val > 0)
                                {
                                    curF = val;
                                }
                            }
                            if (curLayer >= 0)
                            {
                                if (hasE) mmByT[curT] += deltaE;
                                if (curF > 0)
                                {
                                    double dist = Math.Sqrt(dx * dx + dy * dy + dz * dz);
                                    if (dist > 0) cumSec += dist / (curF / 60.0);
                                    else if (hasE && Math.Abs(deltaE) > 0) cumSec += Math.Abs(deltaE) / (curF / 60.0);
                                }
                            }
                        }
                        else if (line.Length >= 2 && line[1] == '4' && (line.Length == 2 || line[2] == ' ' || line[2] == '\t'))
                        {
                            if (curLayer >= 0)
                            {
                                string[] toks = line.Split(wsSep, StringSplitOptions.RemoveEmptyEntries);
                                for (int i = 1; i < toks.Length; i++)
                                {
                                    string tok = toks[i];
                                    if (tok.Length < 2) continue;
                                    char axis = char.ToUpperInvariant(tok[0]);
                                    if (axis != 'P' && axis != 'S') continue;
                                    double val;
                                    if (!double.TryParse(tok.Substring(1), NumberStyles.Float, CultureInfo.InvariantCulture, out val) || val <= 0) continue;
                                    if (axis == 'P') cumSec += val / 1000.0;
                                    else if (axis == 'S') cumSec += val;
                                }
                            }
                        }
                        else if (line.StartsWith("G90", StringComparison.OrdinalIgnoreCase))
                        {
                            relativeXYZ = false;
                        }
                        else if (line.StartsWith("G91", StringComparison.OrdinalIgnoreCase))
                        {
                            relativeXYZ = true;
                        }
                        else if (line.StartsWith("G92", StringComparison.OrdinalIgnoreCase))
                        {
                            string[] toks = line.Split(wsSep, StringSplitOptions.RemoveEmptyEntries);
                            for (int i = 1; i < toks.Length; i++)
                            {
                                string tok = toks[i];
                                if (tok.Length < 2) continue;
                                char axis = char.ToUpperInvariant(tok[0]);
                                if (axis != 'X' && axis != 'Y' && axis != 'Z' && axis != 'E') continue;
                                double val;
                                if (!double.TryParse(tok.Substring(1), NumberStyles.Float, CultureInfo.InvariantCulture, out val)) continue;
                                if (axis == 'X') curX = val;
                                else if (axis == 'Y') curY = val;
                                else if (axis == 'Z') curZ = val;
                                else if (axis == 'E') lastE = val;
                            }
                        }
                    }
                    else if (lead == 'M')
                    {
                        if (line.StartsWith("M83", StringComparison.OrdinalIgnoreCase))
                        {
                            relativeE = true;
                        }
                        else if (line.StartsWith("M82", StringComparison.OrdinalIgnoreCase))
                        {
                            relativeE = false;
                        }
                        else if (line.StartsWith("M6211", StringComparison.OrdinalIgnoreCase))
                        {
                            var mt = rxT.Match(line);
                            if (mt.Success)
                            {
                                int tIdx;
                                if (int.TryParse(mt.Groups[1].Value, out tIdx) && tIdx >= 0 && tIdx < MaxTools) curT = tIdx;
                            }
                            if (curLayer >= 0)
                            {
                                var ml = rxL.Match(line);
                                if (ml.Success)
                                {
                                    double lVal;
                                    if (double.TryParse(ml.Groups[1].Value, NumberStyles.Any, CultureInfo.InvariantCulture, out lVal) && lVal > 67.0)
                                    {
                                        mmByT[curT] += (lVal - 67.0);
                                    }
                                }
                                cumSec += 60.0;
                            }
                        }
                    }
                    else if (lead == 'T' && line.Length <= 3)
                    {
                        int tIdx;
                        if (int.TryParse(line.Substring(1).Trim(), out tIdx) && tIdx >= 0 && tIdx < MaxTools)
                        {
                            curT = tIdx;
                        }
                    }
                }
            }
            recordSnap();

            double[] gPerMm = new double[MaxTools];
            for (int t = 0; t < MaxTools; t++)
            {
                if (t < footerGrams.Length && t < footerMm.Length && footerGrams[t] > 0.01 && footerMm[t] > 1.0)
                {
                    gPerMm[t] = footerGrams[t] / footerMm[t];
                }
                else
                {
                    double dens = (t < densities.Length && densities[t] > 0.2) ? densities[t] : 1.24;
                    double diam = (t < diameters.Length && diameters[t] > 0.5) ? diameters[t] : 1.75;
                    double radius = diam * 0.5;
                    gPerMm[t] = dens * Math.PI * radius * radius / 1000.0;
                }
            }

            double slicerTotalGrams = totalGramsMeta;
            if (slicerTotalGrams <= 0.0 && footerGrams.Length > 0)
            {
                foreach (double g in footerGrams) if (g > 0) slicerTotalGrams += g;
            }
            double trackedFinalGrams = 0.0;
            for (int t = 0; t < MaxTools; t++)
            {
                if (mmByT[t] > 0) trackedFinalGrams += mmByT[t] * gPerMm[t];
            }
            if (slicerTotalGrams <= 0.0) slicerTotalGrams = trackedFinalGrams;
            if (snapshots.Count == 0 || slicerTotalGrams <= 0.0) return null;

            double diff = slicerTotalGrams - trackedFinalGrams;
            double startOverhead = (diff > 0 && diff <= 3.0) ? diff : 0.0;
            double modelScale = 1.0;
            if (trackedFinalGrams > 0.1 && Math.Abs(diff) > 0.05)
            {
                double targetTracked = Math.Max(0.1, slicerTotalGrams - startOverhead);
                double candidate = targetTracked / trackedFinalGrams;
                if (candidate >= 0.85 && candidate <= 1.15) modelScale = candidate;
            }

            double targetModelSec = modelTimeMetaSec > 0 ? modelTimeMetaSec : (estTimeMetaSec > 150 ? estTimeMetaSec - 110.0 : estTimeMetaSec);
            double rawTotalSec = snapshots.Count > 0 ? snapshots[snapshots.Count - 1][5] : 0.0;
            double timeScale = (targetModelSec > 0 && rawTotalSec > 0) ? (targetModelSec / rawTotalSec) : 1.0;

            var totalRawPts = new List<double[]>();
            var activeTools = new List<int>();
            for (int t = 0; t < MaxTools; t++)
            {
                if (mmByT[t] * gPerMm[t] > 0.05) activeTools.Add(t);
            }

            var toolRawPts = new Dictionary<int, List<double[]>>();
            if (activeTools.Count >= 2)
            {
                foreach (int t in activeTools) toolRawPts[t] = new List<double[]>();
            }

            foreach (var s in snapshots)
            {
                double sumG = startOverhead;
                for (int t = 0; t < MaxTools; t++)
                {
                    double g = Math.Max(0.0, s[t + 1]) * gPerMm[t] * modelScale;
                    sumG += g;
                    if (toolRawPts.ContainsKey(t))
                    {
                        toolRawPts[t].Add(new double[] { s[0], g });
                    }
                }
                totalRawPts.Add(new double[] { s[0], Math.Min(slicerTotalGrams, sumG), s[5] * timeScale, s[6] });
            }

            string rawName = !string.IsNullOrWhiteSpace(outNameHint) ? outNameHint.Trim() : Path.GetFileName(gcodePath);
            string baseName = Path.GetFileName(rawName);
            if (!baseName.EndsWith(".gcode", StringComparison.OrdinalIgnoreCase)) baseName += ".gcode";

            int totalLayers = layerCountMeta > 0 ? layerCountMeta : ((int)snapshots[snapshots.Count - 1][0] + 1);
            var profile = new Dictionary<string, object>
            {
                { "filename", baseName },
                { "fileKey", NormalizeLayerFileKey(baseName) },
                { "totalLayers", totalLayers },
                { "totalGrams", Math.Round(slicerTotalGrams, 2) },
                { "points", DownsampleLayerPoints(totalRawPts, 250) },
                { "createdAt", (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds }
            };
            if (toolRawPts.Count >= 2)
            {
                var byT = new Dictionary<string, object>();
                foreach (var kv in toolRawPts)
                {
                    byT[kv.Key.ToString(CultureInfo.InvariantCulture)] = DownsampleLayerPoints(kv.Value, 120);
                }
                profile["byT"] = byT;
            }
            return profile;
        }

        private static void UploadLayerProfileToCloud(Dictionary<string, object> profile)
        {
            try
            {
                if (!File.Exists(_dbFile)) return;
                var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                var db = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(_dbFile, Encoding.UTF8));
                if (db == null) return;
                string accountKey = GetStr(db, "accountKey").Trim();
                var auth = db.ContainsKey("auth") ? (db["auth"] as Dictionary<string, object>) : null;
                if (auth == null) return;
                string token = GetStr(auth, "token").Trim();
                string cloudUrl = GetStr(auth, "cloudUrl").Trim().TrimEnd('/');
                if (string.IsNullOrEmpty(cloudUrl)) cloudUrl = "https://your-filament-manager.ilcanta96.workers.dev";
                if (string.IsNullOrEmpty(accountKey) || string.IsNullOrEmpty(token)) return;

                string url = cloudUrl + "/api/layer-profile?account=" + Uri.EscapeDataString(accountKey);
                byte[] bodyBytes = Encoding.UTF8.GetBytes(ser.Serialize(profile));
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "POST";
                req.ContentType = "application/json; charset=utf-8";
                req.Timeout = 4000;
                req.ReadWriteTimeout = 4000;
                req.Headers.Add("X-Elegoo-Token", token);
                using (var s = req.GetRequestStream())
                {
                    s.Write(bodyBytes, 0, bodyBytes.Length);
                }
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    resp.Close();
                }
            }
            catch (Exception ex)
            {
                AppendPostProcessLog("cloud-upload-skip: " + ex.Message);
            }
        }

        private static void RunPostProcessGcode(string gcodePath)
        {
            var sw = Stopwatch.StartNew();
            try
            {
                if (string.IsNullOrWhiteSpace(gcodePath) || !File.Exists(gcodePath))
                {
                    AppendPostProcessLog("missing-file: " + (gcodePath ?? ""));
                    return;
                }
                string outName = Environment.GetEnvironmentVariable("SLIC3R_PP_OUTPUT_NAME");
                var profile = ParseGcodeLayerProfile(gcodePath, outName);
                if (profile == null)
                {
                    AppendPostProcessLog("empty-profile: " + Path.GetFileName(gcodePath));
                    return;
                }
                SaveLocalLayerProfile(profile);
                UploadLayerProfileToCloud(profile);
                sw.Stop();
                AppendPostProcessLog(string.Format(
                    CultureInfo.InvariantCulture,
                    "ok {0} layers={1} grams={2} ms={3}",
                    GetStr(profile, "filename"),
                    GetInt(profile, "totalLayers"),
                    profile["totalGrams"],
                    sw.ElapsedMilliseconds
                ));
            }
            catch (Exception ex)
            {
                AppendPostProcessLog("error: " + ex.Message);
            }
        }

        // ====================================================================
        // DIRECT ELEGOO CLOUD HTTP CLIENT & AUTH HANDLER
        // ====================================================================
        private static string GetMatrixBaseUrl(string region)
        {
            return string.Equals(region, "cn", StringComparison.OrdinalIgnoreCase)
                ? "https://matrix.elegoo.com.cn"
                : "https://matrix.elegoo.com";
        }

        private sealed class HttpResult
        {
            public int StatusCode;
            public string Body;
        }

        private static HttpResult InvokeElegooHttp(string url, string method, string bodyJson, string token)
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = method;
            req.ContentType = "application/json; charset=utf-8";
            req.Accept = "application/json, text/plain, */*";
            req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ElegooSlicer/1.2.0";
            req.Timeout = 20000;
            req.Headers.Add("Accept-Language", "it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7");

            if (!string.IsNullOrWhiteSpace(token))
            {
                string clean = token.Trim();
                if (clean.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
                {
                    clean = clean.Substring(7).Trim();
                }
                req.Headers.Add("Authorization", "Bearer " + clean);
                req.Headers.Add("token", clean);
                req.Headers.Add("X-Token", clean);
            }

            if (method != "GET" && !string.IsNullOrEmpty(bodyJson))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(bodyJson);
                req.ContentLength = bytes.Length;
                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(bytes, 0, bytes.Length);
                }
            }

            try
            {
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream respStream = resp.GetResponseStream())
                using (StreamReader reader = new StreamReader(respStream, Encoding.UTF8))
                {
                    return new HttpResult { StatusCode = (int)resp.StatusCode, Body = reader.ReadToEnd() };
                }
            }
            catch (WebException wex)
            {
                HttpWebResponse errResp = wex.Response as HttpWebResponse;
                if (errResp != null)
                {
                    using (errResp)
                    using (Stream respStream = errResp.GetResponseStream())
                    using (StreamReader reader = new StreamReader(respStream, Encoding.UTF8))
                    {
                        return new HttpResult { StatusCode = (int)errResp.StatusCode, Body = reader.ReadToEnd() };
                    }
                }
                throw;
            }
        }

        private static string HandleCloudLogin(string reqBody)
        {
            var ser = NewSerializer();
            try
            {
                var payload = ser.DeserializeObject(reqBody ?? "{}") as Dictionary<string, object>;
                string email = GetStr(payload, "email").Trim();
                string password = GetStr(payload, "password").Trim();
                string region = GetStr(payload, "region");
                if (string.IsNullOrEmpty(region)) region = "intl";
                string baseUrl = GetMatrixBaseUrl(region);

                HttpResult keyResp = InvokeElegooHttp(baseUrl + "/api/v1/account-center-server/account-auth/key", "POST", "{\"clientId\":\"Slicer\"}", null);
                var keyData = ser.DeserializeObject(keyResp.Body ?? "{}") as Dictionary<string, object>;
                string pubKey = "";
                if (keyData != null)
                {
                    var kd = keyData.ContainsKey("data") ? keyData["data"] as Dictionary<string, object> : null;
                    if (kd != null) pubKey = GetStr(kd, "publicKey");
                    if (string.IsNullOrEmpty(pubKey)) pubKey = GetStr(keyData, "publicKey");
                }

                if (string.IsNullOrWhiteSpace(pubKey))
                {
                    return ser.Serialize(new Dictionary<string, object>
                    {
                        { "ok", false },
                        { "error", "Impossibile ottenere la chiave pubblica RSA da Elegoo Cloud." }
                    });
                }

                string aesKeyPlain = ElegooCrypto.RandomString("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 32);
                string aesIvPlain = ElegooCrypto.RandomString("0123456789", 16);

                string encPassword = ElegooCrypto.AesEncryptBase64(password, aesKeyPlain, aesIvPlain);
                string encAesKey = ElegooCrypto.RsaEncryptSpkiBase64(aesKeyPlain, pubKey);
                string encAesIv = ElegooCrypto.RsaEncryptSpkiBase64(aesIvPlain, pubKey);

                string loginJson = ser.Serialize(new Dictionary<string, object>
                {
                    { "clientId", "Slicer" },
                    { "email", email },
                    { "password", encPassword },
                    { "aesKey", encAesKey },
                    { "aesIv", encAesIv }
                });

                HttpResult loginResp = InvokeElegooHttp(baseUrl + "/api/v1/account-center-server/account-auth/login/email/password", "POST", loginJson, null);
                var loginObj = ser.DeserializeObject(loginResp.Body ?? "{}") as Dictionary<string, object>;
                var loginData = loginObj != null && loginObj.ContainsKey("data") ? loginObj["data"] as Dictionary<string, object> : null;

                string token = loginData != null ? GetStr(loginData, "token") : "";
                if (string.IsNullOrEmpty(token) && loginData != null) token = GetStr(loginData, "accessToken");
                string refreshToken = loginData != null ? GetStr(loginData, "refreshToken") : "";

                if (string.IsNullOrWhiteSpace(token))
                {
                    string msg = loginObj != null ? GetStr(loginObj, "msg") : "";
                    if (string.IsNullOrEmpty(msg) && loginObj != null) msg = GetStr(loginObj, "message");
                    if (string.IsNullOrEmpty(msg)) msg = "Credenziali non valide o errore Elegoo Cloud.";
                    return ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", msg } });
                }

                Dictionary<string, object> userInfo = TestElegooTokenLive(region, token);
                PushTokenToConfiguredCloud(region, token, refreshToken);
                return ser.Serialize(new Dictionary<string, object>
                {
                    { "ok", true },
                    { "region", region },
                    { "baseUrl", baseUrl },
                    { "token", token },
                    { "refreshToken", refreshToken },
                    { "user", userInfo }
                });
            }
            catch (Exception ex)
            {
                return ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } });
            }
        }

        private static void HandleCloudProxy(NetworkStream stream, string reqBody)
        {
            var ser = NewSerializer();
            try
            {
                var payload = ser.DeserializeObject(reqBody ?? "{}") as Dictionary<string, object>;
                string region = GetStr(payload, "region");
                if (string.IsNullOrEmpty(region)) region = "intl";
                string endpoint = GetStr(payload, "endpoint");
                string token = GetStr(payload, "token");

                if (string.IsNullOrWhiteSpace(token))
                {
                    WriteJsonResponse(stream, 401, "{\"code\":401,\"msg\":\"Missing token\"}");
                    return;
                }

                int qIdx = endpoint.IndexOf('?');
                string cleanEndpoint = (qIdx >= 0 ? endpoint.Substring(0, qIdx) : endpoint).Trim();
                if (!AllowedReadonlyEndpoints.Contains(cleanEndpoint))
                {
                    WriteJsonResponse(stream, 403, "{\"code\":403,\"msg\":\"Endpoint non consentito (solo lettura)\"}");
                    return;
                }

                string targetUrl = GetMatrixBaseUrl(region) + endpoint;
                HttpResult res = InvokeElegooHttp(targetUrl, "GET", null, token);
                if (res.Body != null && (res.Body.IndexOf("\"code\":401", StringComparison.OrdinalIgnoreCase) >= 0 || res.Body.IndexOf("\"code\":\"401\"", StringComparison.OrdinalIgnoreCase) >= 0))
                {
                    string healedToken = TryHealLocalOrRefreshToken(region, token);
                    if (!string.IsNullOrWhiteSpace(healedToken) && healedToken != token)
                    {
                        HttpResult retried = InvokeElegooHttp(targetUrl, "GET", null, healedToken);
                        if (retried.Body != null && retried.Body.IndexOf("\"code\":401", StringComparison.OrdinalIgnoreCase) < 0 && retried.Body.IndexOf("\"code\":\"401\"", StringComparison.OrdinalIgnoreCase) < 0)
                        {
                            res = retried;
                            try
                            {
                                var parsed = ser.DeserializeObject(res.Body) as Dictionary<string, object>;
                                if (parsed != null)
                                {
                                    parsed["_refreshedToken"] = healedToken;
                                    res.Body = ser.Serialize(parsed);
                                }
                            }
                            catch { }
                        }
                    }
                }
                WriteJsonResponse(stream, res.StatusCode, string.IsNullOrEmpty(res.Body) ? "{}" : res.Body);
            }
            catch (Exception ex)
            {
                WriteJsonResponse(stream, 500, ser.Serialize(new Dictionary<string, object> { { "code", 500 }, { "msg", ex.Message } }));
            }
        }

        private static string TryHealLocalOrRefreshToken(string region, string currentToken)
        {
            try
            {
                SyncPairedSlicerTokenIfNeeded();
                string rawDb = ReadDbFileRaw();
                string refreshTok = "";
                if (!string.IsNullOrWhiteSpace(rawDb))
                {
                    var dbObj = NewSerializer().DeserializeObject(rawDb) as Dictionary<string, object>;
                    var authObj = dbObj != null && dbObj.ContainsKey("auth") ? dbObj["auth"] as Dictionary<string, object> : null;
                    if (authObj != null)
                    {
                        string dbTok = GetStr(authObj, "token").Trim();
                        if (!string.IsNullOrWhiteSpace(dbTok) && dbTok != currentToken)
                        {
                            return dbTok;
                        }
                        refreshTok = GetStr(authObj, "refreshToken").Trim();
                    }
                }

                if (string.IsNullOrWhiteSpace(refreshTok))
                {
                    var slicerInfo = ReadElegooSlicerUserInfo();
                    if (slicerInfo != null)
                    {
                        refreshTok = GetStr(slicerInfo, "refreshToken").Trim();
                    }
                }

                if (!string.IsNullOrWhiteSpace(refreshTok))
                {
                    string baseUrl = GetMatrixBaseUrl(region);
                    string reqJson = NewSerializer().Serialize(new Dictionary<string, object>
                    {
                        { "clientId", "Slicer" },
                        { "refreshToken", refreshTok }
                    });
                    HttpResult refRes = InvokeElegooHttp(baseUrl + "/api/v1/account-center-server/account-auth/token/refresh", "POST", reqJson, null);
                    var refObj = NewSerializer().DeserializeObject(refRes.Body ?? "{}") as Dictionary<string, object>;
                    var refData = refObj != null && refObj.ContainsKey("data") ? refObj["data"] as Dictionary<string, object> : null;
                    string newTok = refData != null ? GetStr(refData, "token").Trim() : "";
                    if (string.IsNullOrEmpty(newTok) && refData != null) newTok = GetStr(refData, "accessToken").Trim();
                    string newRef = refData != null ? GetStr(refData, "refreshToken").Trim() : "";
                    if (string.IsNullOrEmpty(newRef)) newRef = refreshTok;

                    if (!string.IsNullOrWhiteSpace(newTok))
                    {
                        var liveUser = TestElegooTokenLive(region, newTok);
                        SyncTokenIntoLocalDb(region, newTok, newRef, liveUser);
                        PushTokenToConfiguredCloud(region, newTok, newRef);
                        return newTok;
                    }
                }
            }
            catch
            {
            }
            return null;
        }

        // ====================================================================
        // MINIMAL LOOPBACK HTTP SERVER FOR UI RENDERING
        // ====================================================================
        private sealed class HttpRequestData
        {
            public string Method;
            public string RawPath;
            public Dictionary<string, string> Headers;
            public string Body;
        }

        private static HttpRequestData ReadHttpRequest(NetworkStream stream)
        {
            stream.ReadTimeout = 10000;
            List<byte> headerBytes = new List<byte>();
            int b1 = -1, b2 = -1, b3 = -1, b4 = -1;

            while (true)
            {
                int b = stream.ReadByte();
                if (b == -1) return null;
                headerBytes.Add((byte)b);
                b1 = b2; b2 = b3; b3 = b4; b4 = b;
                if (b1 == 13 && b2 == 10 && b3 == 13 && b4 == 10) break;
                if (headerBytes.Count > 65536) return null;
            }

            string headerStr = Encoding.ASCII.GetString(headerBytes.ToArray());
            string[] lines = headerStr.Split(new string[] { "\r\n" }, StringSplitOptions.None);
            if (lines.Length == 0 || string.IsNullOrWhiteSpace(lines[0])) return null;

            string[] reqParts = lines[0].Split(' ');
            string method = reqParts[0].ToUpperInvariant();
            string rawPath = reqParts.Length > 1 ? reqParts[1] : "/";

            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < lines.Length; i++)
            {
                string line = lines[i];
                if (string.IsNullOrWhiteSpace(line)) continue;
                int colon = line.IndexOf(':');
                if (colon > 0)
                {
                    headers[line.Substring(0, colon).Trim()] = line.Substring(colon + 1).Trim();
                }
            }

            int contentLength = 0;
            if (headers.ContainsKey("Content-Length"))
            {
                int.TryParse(headers["Content-Length"], out contentLength);
            }

            string body = "";
            if (contentLength > 0 && contentLength < 16 * 1024 * 1024)
            {
                byte[] buf = new byte[contentLength];
                int total = 0;
                while (total < contentLength)
                {
                    int read = stream.Read(buf, total, contentLength - total);
                    if (read <= 0) break;
                    total += read;
                }
                body = Encoding.UTF8.GetString(buf, 0, total);
            }

            return new HttpRequestData
            {
                Method = method,
                RawPath = rawPath,
                Headers = headers,
                Body = body
            };
        }

        private static void ServeStaticFile(NetworkStream stream, string path)
        {
            string rel = string.IsNullOrWhiteSpace(path) || path == "/" ? "index.html" : path.TrimStart('/');
            rel = rel.Replace('/', '\\');
            if (rel.Contains(".."))
            {
                WriteHttpResponse(stream, 403, "Forbidden", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Forbidden"));
                return;
            }

            string fullPath = Path.GetFullPath(Path.Combine(_publicDir, rel));
            string fullPublic = Path.GetFullPath(_publicDir);
            if (!fullPath.StartsWith(fullPublic, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
            {
                WriteHttpResponse(stream, 404, "Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"));
                return;
            }

            string ext = Path.GetExtension(fullPath).ToLowerInvariant();
            string mime = "application/octet-stream";
            switch (ext)
            {
                case ".html": mime = "text/html; charset=utf-8"; break;
                case ".css": mime = "text/css; charset=utf-8"; break;
                case ".js": mime = "application/javascript; charset=utf-8"; break;
                case ".json": mime = "application/json; charset=utf-8"; break;
                case ".svg": mime = "image/svg+xml"; break;
                case ".png": mime = "image/png"; break;
                case ".jpg": mime = "image/jpeg"; break;
                case ".ico": mime = "image/x-icon"; break;
            }

            byte[] bytes = File.ReadAllBytes(fullPath);
            WriteHttpResponse(stream, 200, "OK", mime, bytes);
        }

        private static void WriteJsonResponse(NetworkStream stream, int statusCode, string json)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json ?? "{}");
            string statusText = statusCode == 200 ? "OK" : statusCode == 401 ? "Unauthorized" : statusCode == 403 ? "Forbidden" : "Error";
            WriteHttpResponse(stream, statusCode, statusText, "application/json; charset=utf-8", bytes);
        }

        private static void WriteHttpResponse(NetworkStream stream, int statusCode, string statusText, string contentType, byte[] bodyBytes)
        {
            if (bodyBytes == null) bodyBytes = new byte[0];
            StringBuilder sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(statusCode).Append(' ').Append(statusText).Append("\r\n");
            sb.Append("Content-Type: ").Append(contentType).Append("\r\n");
            sb.Append("Content-Length: ").Append(bodyBytes.Length).Append("\r\n");
            sb.Append("Cache-Control: no-store\r\n");
            sb.Append("Connection: close\r\n\r\n");

            byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            if (bodyBytes.Length > 0)
            {
                stream.Write(bodyBytes, 0, bodyBytes.Length);
            }
            stream.Flush();
        }

        // ====================================================================
        // HELPERS
        // ====================================================================
        private static JavaScriptSerializer NewSerializer()
        {
            var ser = new JavaScriptSerializer();
            ser.MaxJsonLength = int.MaxValue;
            ser.RecursionLimit = 64;
            return ser;
        }

        private static string GetStr(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return "";
            return Convert.ToString(dict[key]);
        }

        private static int GetInt(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return 0;
            try { return Convert.ToInt32(dict[key]); } catch { return 0; }
        }

        private static long GetInt64(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return 0L;
            try { return Convert.ToInt64(dict[key]); } catch { return 0L; }
        }

        private static bool GetBool(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return false;
            try { return Convert.ToBoolean(dict[key]); } catch { return false; }
        }

        private static bool IsPortOpen(string host, int port, int timeoutMs)
        {
            try
            {
                using (TcpClient client = new TcpClient())
                {
                    IAsyncResult res = client.BeginConnect(host, port, null, null);
                    bool success = res.AsyncWaitHandle.WaitOne(timeoutMs, false);
                    if (!success) return false;
                    client.EndConnect(res);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private static string FindAppBrowserExecutable()
        {
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates = new string[]
            {
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(localApp, "Google", "Chrome", "Application", "chrome.exe")
            };

            foreach (string candidate in candidates)
            {
                if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate))
                {
                    return candidate;
                }
            }
            return null;
        }
    }

    internal static class ElegooCrypto
    {
        private static readonly RNGCryptoServiceProvider Rng = new RNGCryptoServiceProvider();

        public static string RandomString(string chars, int length)
        {
            char[] buf = new char[length];
            byte[] rnd = new byte[length];
            Rng.GetBytes(rnd);
            for (int i = 0; i < length; i++)
            {
                buf[i] = chars[rnd[i] % chars.Length];
            }
            return new string(buf);
        }

        public static string AesEncryptBase64(string plainText, string keyStr, string ivStr)
        {
            byte[] plainBytes = Encoding.UTF8.GetBytes(plainText);
            byte[] keyBytes = Encoding.UTF8.GetBytes(keyStr);
            byte[] ivBytes = Encoding.UTF8.GetBytes(ivStr);

            using (Aes aes = Aes.Create())
            {
                aes.KeySize = keyBytes.Length * 8;
                aes.BlockSize = 128;
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                aes.Key = keyBytes;
                aes.IV = ivBytes;

                using (ICryptoTransform encryptor = aes.CreateEncryptor())
                {
                    byte[] cipherBytes = encryptor.TransformFinalBlock(plainBytes, 0, plainBytes.Length);
                    return Convert.ToBase64String(cipherBytes);
                }
            }
        }

        public static string RsaEncryptSpkiBase64(string plainText, string spkiBase64)
        {
            string cleaned = spkiBase64
                .Replace("-----BEGIN PUBLIC KEY-----", "")
                .Replace("-----END PUBLIC KEY-----", "")
                .Replace("\r", "")
                .Replace("\n", "")
                .Trim();

            byte[] spkiBytes = Convert.FromBase64String(cleaned);
            RSAParameters rsaParams = ParseSpkiPublicKey(spkiBytes);

            using (RSACryptoServiceProvider rsa = new RSACryptoServiceProvider())
            {
                rsa.ImportParameters(rsaParams);
                byte[] plainBytes = Encoding.UTF8.GetBytes(plainText);
                byte[] encrypted = rsa.Encrypt(plainBytes, false);
                return Convert.ToBase64String(encrypted);
            }
        }

        private static RSAParameters ParseSpkiPublicKey(byte[] der)
        {
            int idx = 0;
            ExpectTag(der, ref idx, 0x30);
            ReadLength(der, ref idx);

            ExpectTag(der, ref idx, 0x30);
            int algLen = ReadLength(der, ref idx);
            idx += algLen;

            ExpectTag(der, ref idx, 0x03);
            ReadLength(der, ref idx);
            idx += 1;

            ExpectTag(der, ref idx, 0x30);
            ReadLength(der, ref idx);

            ExpectTag(der, ref idx, 0x02);
            int modLen = ReadLength(der, ref idx);
            if (der[idx] == 0x00)
            {
                idx += 1;
                modLen -= 1;
            }
            byte[] modulus = new byte[modLen];
            Buffer.BlockCopy(der, idx, modulus, 0, modLen);
            idx += modLen;

            ExpectTag(der, ref idx, 0x02);
            int expLen = ReadLength(der, ref idx);
            if (der[idx] == 0x00)
            {
                idx += 1;
                expLen -= 1;
            }
            byte[] exponent = new byte[expLen];
            Buffer.BlockCopy(der, idx, exponent, 0, expLen);

            RSAParameters p = new RSAParameters();
            p.Modulus = modulus;
            p.Exponent = exponent;
            return p;
        }

        private static void ExpectTag(byte[] der, ref int idx, byte expected)
        {
            if (idx >= der.Length || der[idx] != expected)
                throw new InvalidDataException("Invalid ASN.1 tag at offset " + idx);
            idx++;
        }

        private static int ReadLength(byte[] der, ref int idx)
        {
            int b = der[idx++];
            if ((b & 0x80) == 0) return b;
            int numBytes = b & 0x7F;
            int len = 0;
            for (int i = 0; i < numBytes; i++)
            {
                len = (len << 8) | der[idx++];
            }
            return len;
        }

        private static int SkipWs(string s, int i)
        {
            while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
            return i;
        }

        private static int ScanStringEnd(string s, int startQuote)
        {
            int i = startQuote + 1;
            while (i < s.Length)
            {
                char c = s[i++];
                if (c == '\\' && i < s.Length) { i++; continue; }
                if (c == '"') return i;
            }
            return s.Length;
        }

        private static int ScanValueEnd(string s, int start)
        {
            if (start >= s.Length) return start;
            char first = s[start];
            if (first == '"') return ScanStringEnd(s, start);
            if (first == '{' || first == '[')
            {
                int depth = 0;
                int i = start;
                while (i < s.Length)
                {
                    char c = s[i];
                    if (c == '"') { i = ScanStringEnd(s, i); continue; }
                    if (c == '{' || c == '[') depth++;
                    else if (c == '}' || c == ']')
                    {
                        depth--;
                        if (depth == 0) return i + 1;
                    }
                    i++;
                }
                return s.Length;
            }
            int j = start;
            while (j < s.Length && s[j] != ',' && s[j] != '}' && s[j] != ']' && !char.IsWhiteSpace(s[j])) j++;
            return j;
        }

        public static string UpsertDbAuth(string dbJson, string authJson, long updatedAt)
        {
            string defaultDb = "{\"spools\":[],\"prints\":[],\"fileMetaCache\":{},\"liveSnapshotsByFile\":{},\"ignoredCloudTaskIds\":[],\"manuallyDeletedTaskIds\":[],\"auth\":" + authJson + ",\"updatedAt\":0}";
            if (string.IsNullOrWhiteSpace(dbJson)) return defaultDb;

            string s = dbJson.Trim();
            if (!s.StartsWith("{") || !s.EndsWith("}")) return defaultDb;

            try
            {
                List<string[]> pairs = new List<string[]>();
                int i = SkipWs(s, 1);
                if (i < s.Length && s[i] != '}')
                {
                    while (i < s.Length)
                    {
                        i = SkipWs(s, i);
                        if (i >= s.Length || s[i] != '"') return defaultDb;
                        int kEnd = ScanStringEnd(s, i);
                        string rawKey = s.Substring(i, kEnd - i);
                        string decodedKey = rawKey.Length >= 2 ? rawKey.Substring(1, rawKey.Length - 2) : rawKey;
                        i = SkipWs(s, kEnd);
                        if (i >= s.Length || s[i] != ':') return defaultDb;
                        i = SkipWs(s, i + 1);
                        int vEnd = ScanValueEnd(s, i);
                        string rawVal = s.Substring(i, vEnd - i);
                        pairs.Add(new string[] { rawKey, decodedKey, rawVal });
                        i = SkipWs(s, vEnd);
                        if (i < s.Length && s[i] == ',') { i++; continue; }
                        if (i < s.Length && s[i] == '}') break;
                        return defaultDb;
                    }
                }

                bool foundAuth = false;
                bool foundUpdated = false;
                for (int p = 0; p < pairs.Count; p++)
                {
                    if (pairs[p][1] == "auth") { pairs[p][2] = authJson; foundAuth = true; }
                    else if (pairs[p][1] == "updatedAt") { foundUpdated = true; }
                }
                if (!foundAuth) pairs.Insert(0, new string[] { "\"auth\"", "auth", authJson });
                if (!foundUpdated) pairs.Add(new string[] { "\"updatedAt\"", "updatedAt", "0" });

                StringBuilder sb = new StringBuilder();
                sb.Append('{');
                for (int p = 0; p < pairs.Count; p++)
                {
                    if (p > 0) sb.Append(',');
                    sb.Append(pairs[p][0]).Append(':').Append(pairs[p][2]);
                }
                sb.Append('}');
                return sb.ToString();
            }
            catch
            {
                return defaultDb;
            }
        }
    }
}
