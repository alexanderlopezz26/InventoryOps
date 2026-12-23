using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace InventoryOps.Launcher
{
    internal static class NativeTheme
    {
        private const int DWMWA_USE_IMMUTABLE_DARK_MODE = 20;
        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWCP_ROUND = 2;

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern bool DestroyIcon(IntPtr handle);

        public static bool IsWindowsDarkMode()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("AppsUseLightTheme");
                        if (val is int)
                        {
                            return ((int)val) == 0;
                        }
                    }
                }
            }
            catch { }
            return false;
        }

        public static bool ResolveDark(string themeMode)
        {
            if (string.Equals(themeMode, "dark", StringComparison.OrdinalIgnoreCase)) { return true; }
            if (string.Equals(themeMode, "light", StringComparison.OrdinalIgnoreCase)) { return false; }
            return IsWindowsDarkMode();
        }

        public static void ApplyWindowChrome(IntPtr handle, bool dark, bool roundCorners)
        {
            if (handle == IntPtr.Zero) { return; }
            try
            {
                int useDark = dark ? 1 : 0;
                DwmSetWindowAttribute(handle, DWMWA_USE_IMMUTABLE_DARK_MODE, ref useDark, sizeof(int));
            }
            catch { }

            if (roundCorners)
            {
                try
                {
                    int pref = DWMWCP_ROUND;
                    DwmSetWindowAttribute(handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
                }
                catch { }
            }
        }

        public static Icon CreateBrandIcon()
        {
            using (var bmp = new Bitmap(64, 64, PixelFormat.Format32bppArgb))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.Clear(Color.Transparent);

                using (var path = new GraphicsPath())
                {
                    int r = 14;
                    path.AddArc(2, 2, r * 2, r * 2, 180, 90);
                    path.AddArc(62 - r * 2, 2, r * 2, r * 2, 270, 90);
                    path.AddArc(62 - r * 2, 62 - r * 2, r * 2, r * 2, 0, 90);
                    path.AddArc(2, 62 - r * 2, r * 2, r * 2, 90, 90);
                    path.CloseFigure();

                    using (var brush = new LinearGradientBrush(
                        new Rectangle(0, 0, 64, 64),
                        Color.FromArgb(6, 150, 105),
                        Color.FromArgb(4, 95, 70),
                        135f))
                    {
                        g.FillPath(brush, path);
                    }
                    using (var pen = new Pen(Color.FromArgb(80, 167, 243, 208), 1.5f))
                    {
                        g.DrawPath(pen, path);
                    }
                }

                using (var font = new Font("Segoe UI", 24f, FontStyle.Bold, GraphicsUnit.Pixel))
                using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                using (var brush = new SolidBrush(Color.White))
                {
                    g.DrawString("IO", font, brush, new RectangleF(0, 1, 64, 62), sf);
                }

                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    using (var temp = Icon.FromHandle(hIcon))
                    {
                        return (Icon)temp.Clone();
                    }
                }
                finally
                {
                    DestroyIcon(hIcon);
                }
            }
        }
    }

    internal sealed class LauncherConfig
    {
        public string ActiveDbPath = "";
        public string ThemeMode = "auto";
        public int PreferredPort = 4310;
    }

    internal static class DpapiStore
    {
        public static void SaveProtectedString(string path, string plaintext)
        {
            byte[] raw = Encoding.UTF8.GetBytes(plaintext ?? "");
            byte[] encrypted = ProtectedData.Protect(raw, null, DataProtectionScope.CurrentUser);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllBytes(path, encrypted);
        }

        public static string LoadProtectedString(string path)
        {
            if (!File.Exists(path)) { return ""; }
            try
            {
                byte[] encrypted = File.ReadAllBytes(path);
                byte[] raw = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(raw);
            }
            catch
            {
                // Quarantine unreadable DPAPI blob (e.g. moved from another Windows user/machine) without deleting it.
                try
                {
                    string quarantine = path + ".unreadable-" + DateTime.UtcNow.ToString("yyyyMMddHHmmss");
                    File.Move(path, quarantine);
                }
                catch { }
                return "";
            }
        }

        public static void DeleteIfExists(string path)
        {
            try
            {
                if (File.Exists(path)) { File.Delete(path); }
            }
            catch { }
        }
    }

    internal static class Program
    {
        private const string SingleInstanceMutexName = "Local\\InventoryOps_Portable_Mutex_v1";
        private const string ActivateEventName = "Local\\InventoryOps_Portable_Activate_v1";

        [STAThread]
        private static int Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            bool selfTest = false;
            bool testMenu = false;
            string cliDataDir = "";
            string screenshotDir = "";
            string cliLang = "";

            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--self-test", StringComparison.OrdinalIgnoreCase))
                {
                    selfTest = true;
                }
                else if (string.Equals(args[i], "--test-menu", StringComparison.OrdinalIgnoreCase))
                {
                    testMenu = true;
                }
                else if (string.Equals(args[i], "--screenshot-menu", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    screenshotDir = args[++i];
                }
                else if (string.Equals(args[i], "--lang", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    cliLang = args[++i];
                }
                else if (string.Equals(args[i], "--data-dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    cliDataDir = args[++i];
                }
            }

            if (testMenu)
            {
                return RunMenuStressTest(screenshotDir, cliLang);
            }

            string portableRoot = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'));
            string nodeExe = Path.Combine(portableRoot, "runtime", "node.exe");
            string appDir = Path.Combine(portableRoot, "app");
            string appEntry = Path.Combine(appDir, "app.mjs");

            if (selfTest)
            {
                return RunSelfTest(portableRoot, nodeExe, appEntry, cliDataDir);
            }

            string runtimeError;
            string detectedVersion;
            if (!VerifyBundledNode24(nodeExe, appEntry, out detectedVersion, out runtimeError))
            {
                MessageBox.Show(
                    runtimeError,
                    "InventoryOps",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 2;
            }

            bool createdNew;
            using (var mutex = new Mutex(true, SingleInstanceMutexName, out createdNew))
            {
                if (!createdNew)
                {
                    try
                    {
                        using (EventWaitHandle activate = EventWaitHandle.OpenExisting(ActivateEventName))
                        {
                            activate.Set();
                        }
                    }
                    catch { }
                    return 0;
                }

                string dataDir = ResolveDataDir(portableRoot, cliDataDir);
                Directory.CreateDirectory(dataDir);

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new InventoryOpsAppContext(portableRoot, nodeExe, appEntry, dataDir, detectedVersion));
                return 0;
            }
        }

        public static bool VerifyBundledNode24(string nodeExe, string appEntry, out string versionOut, out string errorOut)
        {
            versionOut = "";
            errorOut = "";

            if (!File.Exists(nodeExe) || !File.Exists(appEntry))
            {
                errorOut = LauncherUiPrefs.T(
                    "El paquete portable de InventoryOps está incompleto.\n\nFalta runtime\\node.exe o app\\app.mjs. Extrae el archivo ZIP completo antes de iniciar.",
                    "The InventoryOps portable package is incomplete.\n\nMissing runtime\\node.exe or app\\app.mjs. Extract the full ZIP archive before starting."
                );
                return false;
            }

            try
            {
                var psi = new ProcessStartInfo(nodeExe)
                {
                    Arguments = "-v",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using (var proc = Process.Start(psi))
                {
                    string output = proc.StandardOutput.ReadToEnd().Trim();
                    proc.WaitForExit(5000);
                    versionOut = output;
                    var match = Regex.Match(output, @"^v(\d+)\.(\d+)\.(\d+)");
                    if (!match.Success)
                    {
                        errorOut = LauncherUiPrefs.T(
                            "No se pudo verificar la versión del runtime Node.js incluido (" + output + ").",
                            "Could not verify the bundled Node.js runtime version (" + output + ")."
                        );
                        return false;
                    }
                    int maj = int.Parse(match.Groups[1].Value);
                    int min = int.Parse(match.Groups[2].Value);
                    int pat = int.Parse(match.Groups[3].Value);
                    bool ok = (maj == 24) && (min > 22 || (min == 22 && pat >= 3));
                    if (!ok)
                    {
                        errorOut = LauncherUiPrefs.T(
                            "InventoryOps requiere Node.js >=24.22.3 <25 en runtime\\node.exe. Versión encontrada: " + output + ".",
                            "InventoryOps requires Node.js >=24.22.3 <25 in runtime\\node.exe. Found version: " + output + "."
                        );
                        return false;
                    }
                    return true;
                }
            }
            catch (Exception ex)
            {
                errorOut = LauncherUiPrefs.T(
                    "Error al comprobar el runtime Node.js 24 incluido: " + ex.Message,
                    "Error checking bundled Node.js 24 runtime: " + ex.Message
                );
                return false;
            }
        }

        private static string ResolveDataDir(string portableRoot, string cliDataDir)
        {
            if (!string.IsNullOrWhiteSpace(cliDataDir))
            {
                return Path.GetFullPath(cliDataDir);
            }
            string envDir = Environment.GetEnvironmentVariable("INVENTORYOPS_DATA_DIR");
            if (!string.IsNullOrWhiteSpace(envDir))
            {
                return Path.GetFullPath(envDir);
            }
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!string.IsNullOrWhiteSpace(localAppData))
            {
                return Path.Combine(localAppData, "InventoryOps");
            }
            return Path.Combine(portableRoot, "data");
        }

        private static int RunMenuStressTest(string screenshotDir, string cliLang)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (!string.IsNullOrWhiteSpace(cliLang))
            {
                LauncherUiPrefs.Language = LauncherUiPrefs.NormalizeLanguage(cliLang);
            }

            int invoked = 0;
            var entries = new List<ModernMenuEntry>
            {
                ModernMenuEntry.Action(LauncherUiPrefs.T("Abrir InventoryOps", "Open InventoryOps"), "\uE8A7", delegate { invoked++; }, true, false),
                ModernMenuEntry.Separator(),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Estado del servicio...", "Service Status..."), "\uE9D2", delegate { invoked++; }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Base de datos y respaldos...", "Database & Backups..."), "\uE968", delegate { invoked++; }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Acceso remoto (Cloudflare)...", "Remote Access (Cloudflare)..."), "\uE774", delegate { invoked++; }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Diagnóstico del sistema...", "System Diagnostics..."), "\uE9D9", delegate { invoked++; }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Idioma y tema...", "Language & Theme..."), "\uE775", delegate { invoked++; }, false, false),
                ModernMenuEntry.Separator(),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Abrir carpeta de datos", "Open Data Folder"), "\uE8B7", delegate { invoked++; }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Ver registros del servidor", "View Server Logs"), "\uE8A5", delegate { invoked++; }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Abrir en navegador externo", "Open in External Browser"), "\uE774", delegate { invoked++; }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Reiniciar servicio", "Restart Service"), "\uE72C", delegate { invoked++; }, false, false),
                ModernMenuEntry.Separator(),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Detener InventoryOps y salir", "Stop InventoryOps and Exit"), "\uE7E8", delegate { invoked++; }, false, true)
            };

            using (var menu = new ModernTrayMenu(entries))
            {
                Rectangle wa = Screen.PrimaryScreen.WorkingArea;
                Point[] anchors = new[]
                {
                    new Point(wa.Right - 40, wa.Bottom - 5),
                    new Point(wa.Left + 10, wa.Top + 10),
                    new Point(wa.Left + 10, wa.Bottom - 5),
                    new Point(wa.Right - 10, wa.Top + 10),
                    new Point(wa.Left + wa.Width / 2, wa.Bottom - 2)
                };

                string suffix = string.IsNullOrWhiteSpace(cliLang) ? "" : ("-" + LauncherUiPrefs.Language);
                for (int cycle = 0; cycle < 40; cycle++)
                {
                    bool dark = (cycle % 2 == 0);
                    Point anchor = anchors[cycle % anchors.Length];
                    menu.ApplyThemeOverride(dark);
                    menu.ShowAt(anchor);
                    Application.DoEvents();

                    if (!menu.Visible) { return 11; }
                    if (menu.Left < wa.Left || menu.Top < wa.Top || menu.Right > wa.Right || menu.Bottom > wa.Bottom)
                    {
                        return 12;
                    }

                    if (!string.IsNullOrEmpty(screenshotDir) && cycle < 2)
                    {
                        Directory.CreateDirectory(screenshotDir);
                        string file = Path.Combine(screenshotDir, (dark ? "tray-menu-dark" : "tray-menu-light") + suffix + ".png");
                        menu.SaveRenderToFile(file);
                    }

                    if (cycle % 3 == 0)
                    {
                        menu.SimulateEscape();
                    }
                    else
                    {
                        menu.Hide();
                    }
                    Application.DoEvents();
                    if (menu.Visible) { return 13; }
                }
            }
            return 0;
        }

        private static int RunSelfTest(string portableRoot, string nodeExe, string appEntry, string cliDataDir)
        {
            string versionOut, runtimeErr;
            if (!VerifyBundledNode24(nodeExe, appEntry, out versionOut, out runtimeErr))
            {
                return 2;
            }

            string dataDir = ResolveDataDir(portableRoot, cliDataDir);
            Directory.CreateDirectory(dataDir);
            string dbPath = Path.Combine(dataDir, "inventory.sqlite");

            int port = FindFreePort(4310);
            string token = GenerateRandomHex(24);
            Process proc = null;

            try
            {
                var psi = new ProcessStartInfo(nodeExe)
                {
                    Arguments = string.Format("--disable-warning=ExperimentalWarning \"{0}\"", appEntry),
                    WorkingDirectory = Path.GetDirectoryName(appEntry),
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardError = true,
                    RedirectStandardOutput = true
                };
                psi.EnvironmentVariables["INVENTORY_DB"] = dbPath;
                psi.EnvironmentVariables["INVENTORY_PORT"] = port.ToString();
                psi.EnvironmentVariables["INVENTORY_CONTROL_TOKEN"] = token;

                proc = Process.Start(psi);
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();

                string healthUrl = string.Format("http://127.0.0.1:{0}/healthz", port);
                bool healthy = false;
                var sw = Stopwatch.StartNew();
                while (sw.ElapsedMilliseconds < 25000)
                {
                    if (proc.HasExited) { return 3; }
                    try
                    {
                        var req = (HttpWebRequest)WebRequest.Create(healthUrl);
                        req.Timeout = 2500;
                        using (var resp = (HttpWebResponse)req.GetResponse())
                        using (var reader = new StreamReader(resp.GetResponseStream()))
                        {
                            string body = reader.ReadToEnd();
                            if ((int)resp.StatusCode == 200 && body.Contains("\"dbOk\":true") && body.Contains("\"nodeCompatible\":true"))
                            {
                                healthy = true;
                                break;
                            }
                        }
                    }
                    catch { }
                    Thread.Sleep(300);
                }

                if (!healthy) { return 4; }

                // Verify root page renders cleanly (200 OK, never HTTP 500).
                var rootReq = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/", port));
                rootReq.Timeout = 3000;
                using (var rootResp = (HttpWebResponse)rootReq.GetResponse())
                using (var reader = new StreamReader(rootResp.GetResponseStream()))
                {
                    string html = reader.ReadToEnd();
                    if ((int)rootResp.StatusCode != 200 || !html.Contains("InventoryOps"))
                    {
                        return 5;
                    }
                }

                // Graceful shutdown via loopback control token.
                try
                {
                    var stopReq = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/__inventoryops_shutdown", port));
                    stopReq.Method = "POST";
                    stopReq.Timeout = 3000;
                    stopReq.Headers["X-InventoryOps-Control-Token"] = token;
                    stopReq.ContentLength = 0;
                    using (var stopResp = (HttpWebResponse)stopReq.GetResponse()) { }
                }
                catch { }

                if (!proc.WaitForExit(8000))
                {
                    proc.Kill();
                    return 6;
                }
                return 0;
            }
            finally
            {
                if (proc != null && !proc.HasExited)
                {
                    try { proc.Kill(); } catch { }
                }
            }
        }

        public static int FindFreePort(int preferred)
        {
            for (int p = preferred; p < preferred + 40; p++)
            {
                try
                {
                    var listener = new TcpListener(IPAddress.Loopback, p);
                    listener.Start();
                    listener.Stop();
                    return p;
                }
                catch { }
            }
            var fallback = new TcpListener(IPAddress.Loopback, 0);
            fallback.Start();
            int assigned = ((IPEndPoint)fallback.LocalEndpoint).Port;
            fallback.Stop();
            return assigned;
        }

        public static string GenerateRandomHex(int bytesLen)
        {
            byte[] buf = new byte[bytesLen];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(buf);
            }
            var sb = new StringBuilder(bytesLen * 2);
            for (int i = 0; i < buf.Length; i++) { sb.Append(buf[i].ToString("x2")); }
            return sb.ToString();
        }

        public static string GenerateRandomBase64Url(int bytesLen)
        {
            byte[] buf = new byte[bytesLen];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(buf);
            }
            return Convert.ToBase64String(buf).Replace("+", "-").Replace("/", "_").TrimEnd('=');
        }

        public static string Sha256Hex(string input)
        {
            using (var sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(input));
                var sb = new StringBuilder(64);
                for (int i = 0; i < hash.Length; i++) { sb.Append(hash[i].ToString("x2")); }
                return sb.ToString();
            }
        }
    }

    internal sealed class InventoryOpsWindow : Form
    {
        private readonly string _userDataFolder;
        private WebView2 _webView;
        private Panel _overlay;
        private Label _statusLabel;
        private Label _detailLabel;
        private Button _fallbackBrowserBtn;
        private Button _retryBtn;
        private string _targetUrl = "";
        private string _themeMode = "auto";
        private bool _webViewReady;
        private bool _allowClose;

        public event Action OpenInBrowserRequested;
        public event Action RetryRequested;

        public InventoryOpsWindow(string userDataFolder, Icon brandIcon, string themeMode)
        {
            _userDataFolder = userDataFolder;
            _themeMode = themeMode;
            Text = "InventoryOps";
            Width = 1320;
            Height = 860;
            MinimumSize = new Size(900, 620);
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            Icon = brandIcon;

            _overlay = new Panel { Dock = DockStyle.Fill };
            _statusLabel = new Label
            {
                Text = LauncherUiPrefs.T("Iniciando InventoryOps...", "Starting InventoryOps..."),
                Font = new Font("Segoe UI", 14.5f, FontStyle.Bold),
                AutoSize = true
            };
            _detailLabel = new Label
            {
                Text = LauncherUiPrefs.T(
                    "Verificando runtime Node.js 24, base de datos SQLite y servicio local.",
                    "Checking Node.js 24 runtime, SQLite database, and local service."
                ),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
                AutoSize = true
            };
            _retryBtn = new Button
            {
                Text = LauncherUiPrefs.T("Reintentar conexión", "Retry connection"),
                Width = 172,
                Height = 38,
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Cursor = Cursors.Hand,
                Visible = false
            };
            _retryBtn.FlatAppearance.BorderSize = 0;
            _retryBtn.Click += delegate { if (RetryRequested != null) { RetryRequested(); } };

            _fallbackBrowserBtn = new Button
            {
                Text = LauncherUiPrefs.T("Abrir en navegador externo", "Open in external browser"),
                Width = 212,
                Height = 38,
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
                Cursor = Cursors.Hand,
                Visible = false
            };
            _fallbackBrowserBtn.FlatAppearance.BorderSize = 1;
            _fallbackBrowserBtn.Click += delegate { if (OpenInBrowserRequested != null) { OpenInBrowserRequested(); } };

            _overlay.Controls.Add(_statusLabel);
            _overlay.Controls.Add(_detailLabel);
            _overlay.Controls.Add(_retryBtn);
            _overlay.Controls.Add(_fallbackBrowserBtn);
            _overlay.Resize += delegate { LayoutOverlay(); };
            Controls.Add(_overlay);

            ApplyTheme(themeMode);

            HandleCreated += delegate { NativeTheme.ApplyWindowChrome(Handle, NativeTheme.ResolveDark(_themeMode), false); };
            Shown += delegate
            {
                NativeTheme.ApplyWindowChrome(Handle, NativeTheme.ResolveDark(_themeMode), false);
                LayoutOverlay();
            };
            FormClosing += delegate(object s, FormClosingEventArgs e)
            {
                if (!_allowClose && e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    Hide();
                }
            };
        }

        public void ApplyLanguage()
        {
            if (InvokeRequired)
            {
                BeginInvoke((Action)ApplyLanguage);
                return;
            }
            _retryBtn.Text = LauncherUiPrefs.T("Reintentar conexión", "Retry connection");
            _fallbackBrowserBtn.Text = LauncherUiPrefs.T("Abrir en navegador externo", "Open in external browser");
            LayoutOverlay();
        }

        public void ApplyTheme(string themeMode)
        {
            _themeMode = themeMode;
            bool dark = NativeTheme.ResolveDark(themeMode);
            BackColor = dark ? Color.FromArgb(11, 18, 16) : Color.FromArgb(244, 246, 245);
            _overlay.BackColor = BackColor;
            _statusLabel.ForeColor = dark ? Color.FromArgb(232, 241, 238) : Color.FromArgb(17, 28, 25);
            _detailLabel.ForeColor = dark ? Color.FromArgb(158, 179, 171) : Color.FromArgb(75, 93, 87);

            _retryBtn.BackColor = dark ? Color.FromArgb(5, 150, 105) : Color.FromArgb(4, 120, 87);
            _retryBtn.ForeColor = Color.White;
            _fallbackBrowserBtn.BackColor = dark ? Color.FromArgb(22, 34, 30) : Color.White;
            _fallbackBrowserBtn.ForeColor = dark ? Color.FromArgb(232, 241, 238) : Color.FromArgb(17, 28, 25);
            _fallbackBrowserBtn.FlatAppearance.BorderColor = dark ? Color.FromArgb(54, 78, 70) : Color.FromArgb(182, 198, 192);

            if (IsHandleCreated)
            {
                NativeTheme.ApplyWindowChrome(Handle, dark, false);
            }
        }

        private void LayoutOverlay()
        {
            int maxTextW = Math.Max(320, Math.Min(680, _overlay.ClientSize.Width - 80));
            _detailLabel.MaximumSize = new Size(maxTextW, 0);
            int blockW = Math.Max(_statusLabel.Width, Math.Max(_detailLabel.Width, 396));
            int cx = Math.Max(40, (_overlay.ClientSize.Width - blockW) / 2);
            int cy = Math.Max(40, (_overlay.ClientSize.Height / 2) - 56);
            _statusLabel.Location = new Point(cx, cy);
            _detailLabel.Location = new Point(cx, cy + _statusLabel.Height + 10);
            int btnY = _detailLabel.Bottom + 20;
            _retryBtn.Location = new Point(cx, btnY);
            _fallbackBrowserBtn.Location = new Point(cx + _retryBtn.Width + 12, btnY);
        }

        public void ShowStatus(string heading, string detail, bool showActions)
        {
            if (InvokeRequired)
            {
                BeginInvoke((Action)delegate { ShowStatus(heading, detail, showActions); });
                return;
            }
            _statusLabel.Text = heading;
            _detailLabel.Text = detail;
            _retryBtn.Visible = showActions;
            _fallbackBrowserBtn.Visible = showActions;
            _overlay.Visible = true;
            _overlay.BringToFront();
            LayoutOverlay();
        }

        public async void NavigateToUrl(string url)
        {
            if (InvokeRequired)
            {
                BeginInvoke((Action)delegate { NavigateToUrl(url); });
                return;
            }
            _targetUrl = url;
            if (_webView == null)
            {
                try
                {
                    _webView = new WebView2 { Dock = DockStyle.Fill };
                    Controls.Add(_webView);
                    _overlay.BringToFront();

                    Directory.CreateDirectory(_userDataFolder);
                    var env = await CoreWebView2Environment.CreateAsync(null, _userDataFolder);
                    await _webView.EnsureCoreWebView2Async(env);

                    _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                    _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                    _webView.CoreWebView2.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs args)
                    {
                        // HTTP 4xx/5xx responses (e.g. 422 form validation, 409 conflict) and cancelled/anchor
                        // navigations are normal server responses and must NOT trigger the disconnect overlay.
                        bool isRealConnectionFailure = !args.IsSuccess && args.HttpStatusCode == 0 && (
                            args.WebErrorStatus == CoreWebView2WebErrorStatus.ConnectionAborted ||
                            args.WebErrorStatus == CoreWebView2WebErrorStatus.ConnectionReset ||
                            args.WebErrorStatus == CoreWebView2WebErrorStatus.Disconnected ||
                            args.WebErrorStatus == CoreWebView2WebErrorStatus.CannotConnect ||
                            args.WebErrorStatus == CoreWebView2WebErrorStatus.HostNameNotResolved ||
                            args.WebErrorStatus == CoreWebView2WebErrorStatus.Timeout ||
                            args.WebErrorStatus == CoreWebView2WebErrorStatus.ServerUnreachable
                        );
                        if (!isRealConnectionFailure)
                        {
                            _overlay.Visible = false;
                        }
                        else
                        {
                            ShowStatus(
                                LauncherUiPrefs.T("Conexión local interrumpida", "Local connection interrupted"),
                                LauncherUiPrefs.T(
                                    "InventoryOps no pudo conectar con el servicio local. Haz clic en Reintentar o revisa el diagnóstico desde la bandeja.",
                                    "InventoryOps could not connect to the local service. Click Retry or open System Diagnostics from the tray menu."
                                ),
                                true
                            );
                        }
                    };
                    _webViewReady = true;
                }
                catch (Exception ex)
                {
                    ShowStatus(
                        LauncherUiPrefs.T("Runtime WebView2 no disponible", "WebView2 Runtime unavailable"),
                        LauncherUiPrefs.T(
                            "La ventana de escritorio integrada requiere Microsoft Edge WebView2 (" + ex.Message + "). Puedes abrir InventoryOps en tu navegador externo.",
                            "The embedded desktop window requires Microsoft Edge WebView2 (" + ex.Message + "). You can open InventoryOps in your external browser."
                        ),
                        true
                    );
                    return;
                }
            }

            if (_webViewReady && !string.IsNullOrEmpty(_targetUrl))
            {
                _webView.CoreWebView2.Navigate(_targetUrl);
            }
        }

        public void AllowRealClose()
        {
            _allowClose = true;
        }
    }

    internal sealed class InventoryOpsAppContext : ApplicationContext
    {
        private readonly string _portableRoot;
        private readonly string _nodeExe;
        private readonly string _appEntry;
        private readonly string _dataDir;
        private readonly string _nodeVersion;
        private readonly Icon _brandIcon;
        private readonly NotifyIcon _tray;
        private readonly ModernTrayMenu _trayMenu;
        private readonly ModernMenuEntry _themeMenuEntry;
        private readonly InventoryOpsWindow _mainWindow;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly EventWaitHandle _activateEvent;
        private readonly Thread _activateThread;
        private readonly object _logLock = new object();

        private LauncherConfig _config;
        private Process _serverProc;
        private Process _tunnelProc;
        private int _port;
        private string _controlToken = "";
        private string _activeRemoteUrl = "";
        private string _activeRemoteKey = "";
        private volatile bool _exiting;

        public InventoryOpsAppContext(string portableRoot, string nodeExe, string appEntry, string dataDir, string nodeVersion)
        {
            _portableRoot = portableRoot;
            _nodeExe = nodeExe;
            _appEntry = appEntry;
            _dataDir = dataDir;
            _nodeVersion = nodeVersion;
            _config = LoadConfig();
            _brandIcon = NativeTheme.CreateBrandIcon();

            LauncherUiPrefs.Load(_dataDir);
            if (!string.IsNullOrEmpty(LauncherUiPrefs.Theme)) { _config.ThemeMode = LauncherUiPrefs.Theme; }
            _mainWindow = new InventoryOpsWindow(Path.Combine(_dataDir, "webview2-profile"), _brandIcon, _config.ThemeMode);
            _mainWindow.OpenInBrowserRequested += delegate { OpenInExternalBrowser(); };
            _mainWindow.RetryRequested += delegate { StartServerAndConnect(); };

            _themeMenuEntry = ModernMenuEntry.Action(LauncherUiPrefs.T("Idioma y tema...", "Language & Theme..."), "\uE775", delegate { OpenPreferencesDialog(); }, false, false);
            _trayMenu = new ModernTrayMenu(BuildMenuEntries());
            ApplyTrayTheme();

            _tray = new NotifyIcon
            {
                Icon = _brandIcon,
                Text = LauncherUiPrefs.T("InventoryOps (Portable Node 24)", "InventoryOps (Portable Node 24)"),
                Visible = true
            };
            _tray.MouseUp += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Right)
                {
                    if (_trayMenu.Visible || _trayMenu.WasRecentlyDismissed())
                    {
                        _trayMenu.Hide();
                    }
                    else
                    {
                        LauncherUiPrefs.Load(_dataDir);
                        if (!string.IsNullOrEmpty(LauncherUiPrefs.Theme)) { _config.ThemeMode = LauncherUiPrefs.Theme; }
                        _trayMenu.SetEntries(BuildMenuEntries());
                        ApplyTrayTheme();
                        _mainWindow.ApplyTheme(_config.ThemeMode);
                        _mainWindow.ApplyLanguage();
                        _trayMenu.ShowAt(Cursor.Position);
                    }
                }
                else if (e.Button == MouseButtons.Left)
                {
                    ShowMainWindow();
                }
            };
            _tray.DoubleClick += delegate { ShowMainWindow(); };

            _activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\InventoryOps_Portable_Activate_v1");
            _activateThread = new Thread(ListenForActivation) { IsBackground = true };
            _activateThread.Start();

            ShowMainWindow();
            StartServerAndConnect();
        }

        internal string ActiveDbPath
        {
            get
            {
                return string.IsNullOrWhiteSpace(_config.ActiveDbPath)
                    ? Path.Combine(_dataDir, "inventory.sqlite")
                    : _config.ActiveDbPath;
            }
        }

        internal string DataDir { get { return _dataDir; } }
        internal string ActiveRemoteUrl { get { return _activeRemoteUrl; } }
        internal string ActiveRemoteKey { get { return _activeRemoteKey; } }

        private string ConfigPath { get { return Path.Combine(_dataDir, "config.json"); } }
        private string RemoteDpapiPath { get { return Path.Combine(_dataDir, "remote-key.dpapi"); } }

        private LauncherConfig LoadConfig()
        {
            try
            {
                if (File.Exists(ConfigPath))
                {
                    var cfg = _json.Deserialize<LauncherConfig>(File.ReadAllText(ConfigPath, Encoding.UTF8));
                    if (cfg != null)
                    {
                        if (string.IsNullOrWhiteSpace(cfg.ThemeMode)) { cfg.ThemeMode = "auto"; }
                        if (cfg.PreferredPort < 1024 || cfg.PreferredPort > 65535) { cfg.PreferredPort = 4310; }
                        return cfg;
                    }
                }
            }
            catch { }
            return new LauncherConfig { ActiveDbPath = Path.Combine(_dataDir, "inventory.sqlite"), ThemeMode = "auto", PreferredPort = 4310 };
        }

        private void SaveConfig()
        {
            try
            {
                Directory.CreateDirectory(_dataDir);
                File.WriteAllText(ConfigPath, _json.Serialize(_config), Encoding.UTF8);
            }
            catch { }
        }

        private static string FormatThemeLabel(string mode)
        {
            if (string.Equals(mode, "dark", StringComparison.OrdinalIgnoreCase)) { return "Tema: Oscuro"; }
            if (string.Equals(mode, "light", StringComparison.OrdinalIgnoreCase)) { return "Tema: Claro"; }
            return "Tema: Automático (Windows)";
        }

        private void CycleThemeMode()
        {
            if (string.Equals(_config.ThemeMode, "auto", StringComparison.OrdinalIgnoreCase)) { _config.ThemeMode = "dark"; }
            else if (string.Equals(_config.ThemeMode, "dark", StringComparison.OrdinalIgnoreCase)) { _config.ThemeMode = "light"; }
            else { _config.ThemeMode = "auto"; }
            _themeMenuEntry.Text = FormatThemeLabel(_config.ThemeMode);
            SaveConfig();
            ApplyTrayTheme();
            _mainWindow.ApplyTheme(_config.ThemeMode);
        }

        private List<ModernMenuEntry> BuildMenuEntries()
        {
            var prefsEntry = ModernMenuEntry.Action(LauncherUiPrefs.T("Idioma y tema...", "Language & Theme..."), "\uE775", delegate { OpenPreferencesDialog(); }, false, false);
            return new List<ModernMenuEntry>
            {
                ModernMenuEntry.Action(LauncherUiPrefs.T("Abrir InventoryOps", "Open InventoryOps"), "\uE8A7", delegate { ShowMainWindow(); }, true, false),
                ModernMenuEntry.Separator(),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Estado del servicio...", "Service Status..."), "\uE9D2", delegate { ShowHealthDialog(); }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Base de datos y respaldos...", "Database & Backups..."), "\uE968", delegate { OpenDatabaseDialog(); }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Acceso remoto (Cloudflare)...", "Remote Access (Cloudflare)..."), "\uE774", delegate { OpenRemoteAccessDialog(); }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Diagnóstico del sistema...", "System Diagnostics..."), "\uE9D9", delegate { ShowDiagnosticsDialog(); }, false, false),
                prefsEntry,
                ModernMenuEntry.Separator(),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Abrir carpeta de datos", "Open Data Folder"), "\uE8B7", delegate { Process.Start("explorer.exe", _dataDir); }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Ver registros del servidor", "View Server Logs"), "\uE8A5", delegate { OpenLogsFolder(); }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Abrir en navegador externo", "Open in External Browser"), "\uE774", delegate { OpenInExternalBrowser(); }, false, false),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Reiniciar servicio", "Restart Service"), "\uE72C", delegate { StartServerAndConnect(); }, false, false),
                ModernMenuEntry.Separator(),
                ModernMenuEntry.Action(LauncherUiPrefs.T("Detener InventoryOps y salir", "Stop InventoryOps and Exit"), "\uE7E8", delegate { ExitCleanly(); }, false, true)
            };
        }

        private void OpenPreferencesDialog()
        {
            LauncherUiPrefs.Load(_dataDir);
            if (!string.IsNullOrEmpty(LauncherUiPrefs.Theme)) { _config.ThemeMode = LauncherUiPrefs.Theme; }
            using (var dlg = new PreferencesDialog(LauncherUiPrefs.Language, _config.ThemeMode, _brandIcon))
            {
                if (dlg.ShowDialog() != DialogResult.OK) { return; }
                LauncherUiPrefs.Language = dlg.SelectedLanguage;
                LauncherUiPrefs.Theme = dlg.SelectedTheme;
                _config.ThemeMode = dlg.SelectedTheme;
                LauncherUiPrefs.Save(_dataDir);
                SaveConfig();
                _trayMenu.SetEntries(BuildMenuEntries());
                ApplyTrayTheme();
                _mainWindow.ApplyTheme(_config.ThemeMode);
                _mainWindow.ApplyLanguage();
            }
        }

        private void ApplyTrayTheme()
        {
            if (string.Equals(_config.ThemeMode, "dark", StringComparison.OrdinalIgnoreCase)) { _trayMenu.ApplyThemeOverride(true); }
            else if (string.Equals(_config.ThemeMode, "light", StringComparison.OrdinalIgnoreCase)) { _trayMenu.ApplyThemeOverride(false); }
            else { _trayMenu.ApplyThemeOverride(null); }
        }

        private void AppendServerLog(string line)
        {
            if (string.IsNullOrEmpty(line)) { return; }
            try
            {
                string logsDir = Path.Combine(_dataDir, "logs");
                Directory.CreateDirectory(logsDir);
                string logFile = Path.Combine(logsDir, "server.log");
                lock (_logLock)
                {
                    File.AppendAllText(logFile, string.Format("[{0:yyyy-MM-dd HH:mm:ss}] {1}{2}", DateTime.Now, line, Environment.NewLine), Encoding.UTF8);
                }
            }
            catch { }
        }

        private void ListenForActivation()
        {
            while (!_exiting)
            {
                if (_activateEvent.WaitOne(500) && !_exiting)
                {
                    try { _mainWindow.BeginInvoke((Action)ShowMainWindow); } catch { }
                }
            }
        }

        private void ShowMainWindow()
        {
            if (_mainWindow.IsDisposed) { return; }
            if (!_mainWindow.Visible) { _mainWindow.Show(); }
            if (_mainWindow.WindowState == FormWindowState.Minimized)
            {
                _mainWindow.WindowState = FormWindowState.Normal;
            }
            _mainWindow.Activate();
            _mainWindow.BringToFront();
        }

        private void OpenInExternalBrowser()
        {
            if (_port > 0)
            {
                Process.Start(string.Format("http://127.0.0.1:{0}/", _port));
            }
        }

        private void OpenLogsFolder()
        {
            string logsDir = Path.Combine(_dataDir, "logs");
            Directory.CreateDirectory(logsDir);
            Process.Start("explorer.exe", logsDir);
        }

        internal string RunNodeCli(string cliArgs, out int exitCode)
        {
            var psi = new ProcessStartInfo(_nodeExe)
            {
                Arguments = string.Format("--disable-warning=ExperimentalWarning \"{0}\" {1}", _appEntry, cliArgs),
                WorkingDirectory = Path.GetDirectoryName(_appEntry),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.EnvironmentVariables["INVENTORY_DB"] = ActiveDbPath;
            using (var proc = Process.Start(psi))
            {
                string stdout = proc.StandardOutput.ReadToEnd();
                string stderr = proc.StandardError.ReadToEnd();
                proc.WaitForExit(20000);
                exitCode = proc.ExitCode;
                return string.IsNullOrWhiteSpace(stdout) ? stderr.Trim() : stdout.Trim();
            }
        }

        internal void SwitchDatabasePath(string newDbPath)
        {
            _config.ActiveDbPath = Path.GetFullPath(newDbPath);
            SaveConfig();
            StartServerAndConnect();
        }

        private void StartServerAndConnect()
        {
            _mainWindow.ShowStatus(
                LauncherUiPrefs.T("Iniciando InventoryOps...", "Starting InventoryOps..."),
                LauncherUiPrefs.T(
                    "Comprobando runtime Node.js " + _nodeVersion + ", integridad de SQLite y servicio local.",
                    "Checking Node.js " + _nodeVersion + " runtime, SQLite integrity, and local service."
                ),
                false
            );

            ThreadPool.QueueUserWorkItem(delegate
            {
                StopTunnel();
                StopServer();

                Directory.CreateDirectory(Path.GetDirectoryName(ActiveDbPath));
                _port = Program.FindFreePort(_config.PreferredPort);
                _controlToken = Program.GenerateRandomHex(24);

                var psi = new ProcessStartInfo(_nodeExe)
                {
                    Arguments = string.Format("--disable-warning=ExperimentalWarning \"{0}\"", _appEntry),
                    WorkingDirectory = Path.GetDirectoryName(_appEntry),
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                psi.EnvironmentVariables["INVENTORY_DB"] = ActiveDbPath;
                psi.EnvironmentVariables["INVENTORYOPS_DATA_DIR"] = _dataDir;
                psi.EnvironmentVariables["INVENTORY_PORT"] = _port.ToString();
                psi.EnvironmentVariables["INVENTORY_CONTROL_TOKEN"] = _controlToken;

                _serverProc = Process.Start(psi);
                _serverProc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { AppendServerLog(e.Data); };
                _serverProc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { AppendServerLog("[ERR] " + e.Data); };
                _serverProc.BeginOutputReadLine();
                _serverProc.BeginErrorReadLine();

                string healthUrl = string.Format("http://127.0.0.1:{0}/healthz", _port);
                bool ready = false;
                var sw = Stopwatch.StartNew();

                while (sw.ElapsedMilliseconds < 25000)
                {
                    if (_serverProc == null || _serverProc.HasExited) { break; }
                    try
                    {
                        var req = (HttpWebRequest)WebRequest.Create(healthUrl);
                        req.Timeout = 2500;
                        using (var resp = (HttpWebResponse)req.GetResponse())
                        using (var reader = new StreamReader(resp.GetResponseStream()))
                        {
                            string body = reader.ReadToEnd();
                            if ((int)resp.StatusCode == 200 && body.Contains("\"dbOk\":true"))
                            {
                                ready = true;
                                break;
                            }
                        }
                    }
                    catch { }
                    Thread.Sleep(250);
                }

                _mainWindow.BeginInvoke((Action)delegate
                {
                    if (!ready)
                    {
                        _mainWindow.ShowStatus(
                            LauncherUiPrefs.T("El servicio de InventoryOps no pudo iniciarse", "The InventoryOps service could not start"),
                            LauncherUiPrefs.T(
                                "Revisa los registros del servidor en la carpeta de datos o intenta reiniciar el servicio.",
                                "Check the server logs in the data folder or try restarting the service."
                            ),
                            true
                        );
                        return;
                    }
                    _mainWindow.NavigateToUrl(string.Format("http://127.0.0.1:{0}/", _port));
                });
            });
        }

        private void StopServer()
        {
            if (_serverProc == null) { return; }
            try
            {
                if (!_serverProc.HasExited && _port > 0 && !string.IsNullOrEmpty(_controlToken))
                {
                    var req = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/__inventoryops_shutdown", _port));
                    req.Method = "POST";
                    req.Timeout = 2500;
                    req.Headers["X-InventoryOps-Control-Token"] = _controlToken;
                    req.ContentLength = 0;
                    using (var resp = (HttpWebResponse)req.GetResponse()) { }
                }
            }
            catch { }
            try
            {
                if (!_serverProc.WaitForExit(4000))
                {
                    _serverProc.Kill();
                }
            }
            catch { }
            _serverProc = null;
        }

        private void ShowHealthDialog()
        {
            string summary = LauncherUiPrefs.T("El servicio local no está en ejecución.", "The local service is not running.");
            if (_port > 0)
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/healthz", _port));
                    req.Timeout = 3000;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    using (var reader = new StreamReader(resp.GetResponseStream()))
                    {
                        var doc = _json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                        var sb = new StringBuilder();
                        sb.AppendLine(LauncherUiPrefs.T("Estado general: ", "Overall status: ") + doc["status"]);
                        sb.AppendLine(LauncherUiPrefs.T("Aplicación: ", "Application: ") + "InventoryOps v" + doc["version"]);
                        sb.AppendLine(LauncherUiPrefs.T("Runtime incluido: ", "Bundled runtime: ") + "Node.js " + doc["node"] + LauncherUiPrefs.T(" (Compatible Node 24: ", " (Node 24 compatible: ") + doc["nodeCompatible"] + ")");
                        sb.AppendLine(LauncherUiPrefs.T("Base de datos SQLite: ", "SQLite database: ") + (Convert.ToBoolean(doc["dbOk"]) ? LauncherUiPrefs.T("Operativa", "Operational") : LauncherUiPrefs.T("Error", "Error")) + LauncherUiPrefs.T(" (esquema v", " (schema v") + doc["schemaVersion"] + ")");
                        sb.AppendLine(LauncherUiPrefs.T("Archivo SQLite: ", "SQLite file: ") + ActiveDbPath);
                        sb.AppendLine(LauncherUiPrefs.T("Dirección local: ", "Local address: ") + "http://127.0.0.1:" + _port + "/");
                        sb.AppendLine(LauncherUiPrefs.T("Acceso remoto: ", "Remote access: ") + (string.IsNullOrEmpty(_activeRemoteUrl) ? LauncherUiPrefs.T("Desactivado (solo loopback)", "Disabled (loopback only)") : LauncherUiPrefs.T("ACTIVO (", "ACTIVE (") + _activeRemoteUrl + ")"));
                        summary = sb.ToString();
                    }
                }
                catch
                {
                    summary = LauncherUiPrefs.T("No se pudo consultar el endpoint /healthz del servicio local.", "Could not query the local service /healthz endpoint.");
                }
            }
            MessageBox.Show(summary, LauncherUiPrefs.T("Estado de InventoryOps", "InventoryOps Status"), MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private void ShowDiagnosticsDialog()
        {
            int code;
            string output = RunNodeCli("diagnostics", out code);
            MessageBox.Show(
                string.IsNullOrEmpty(output) ? LauncherUiPrefs.T("Diagnóstico no disponible.", "Diagnostics unavailable.") : output,
                LauncherUiPrefs.T("Diagnóstico del sistema — InventoryOps", "System Diagnostics — InventoryOps"),
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
        }

        private void OpenDatabaseDialog()
        {
            using (var form = new DatabaseProfilesForm(this))
            {
                form.ShowDialog(_mainWindow);
            }
        }

        private void OpenRemoteAccessDialog()
        {
            using (var form = new RemoteAccessForm(this))
            {
                form.ShowDialog(_mainWindow);
            }
        }

        private string DiscoverSignedCloudflared(out string errorOut)
        {
            errorOut = "";
            var candidates = new List<string>
            {
                Path.Combine(_portableRoot, "tools", "cloudflared.exe"),
                Path.Combine(_dataDir, "tools", "cloudflared.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AutoPack", "tools", "cloudflared.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "cloudflared", "cloudflared.exe")
            };
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                if (!string.IsNullOrWhiteSpace(dir))
                {
                    candidates.Add(Path.Combine(dir.Trim(), "cloudflared.exe"));
                }
            }

            string found = "";
            foreach (string candidate in candidates)
            {
                if (File.Exists(candidate))
                {
                    found = candidate;
                    break;
                }
            }
            if (string.IsNullOrEmpty(found))
            {
                errorOut = LauncherUiPrefs.T(
                    "No se encontró cloudflared.exe. Coloca un binario firmado de cloudflared.exe en tools\\ o instálalo en el sistema.",
                    "cloudflared.exe was not found. Place a signed cloudflared.exe binary in tools\\ or install it on the system."
                );
                return "";
            }

            try
            {
                using (var cert = new X509Certificate2(X509Certificate.CreateFromSignedFile(found)))
                {
                    bool isCloudflare = cert.Subject != null && cert.Subject.IndexOf("Cloudflare", StringComparison.OrdinalIgnoreCase) >= 0;
                    using (var chain = new X509Chain())
                    {
                        chain.ChainPolicy.RevocationMode = X509RevocationMode.Online;
                        chain.ChainPolicy.VerificationFlags = X509VerificationFlags.NoFlag;
                        bool chainValid = chain.Build(cert);
                        if (!isCloudflare || !chainValid)
                        {
                            errorOut = LauncherUiPrefs.T(
                                "Se rechazó cloudflared.exe porque su firma Authenticode de Cloudflare no pudo verificarse.",
                                "cloudflared.exe was rejected because its Cloudflare Authenticode signature could not be verified."
                            );
                            return "";
                        }
                    }
                }
            }
            catch
            {
                errorOut = LauncherUiPrefs.T(
                    "Se rechazó cloudflared.exe porque no posee una firma Authenticode válida.",
                    "cloudflared.exe was rejected because it does not have a valid Authenticode signature."
                );
                return "";
            }

            return found;
        }

        internal bool StartQuickTunnel(out string urlOut, out string keyOut, out string errorOut)
        {
            urlOut = "";
            keyOut = "";
            errorOut = "";

            if (_port <= 0 || _serverProc == null || _serverProc.HasExited)
            {
                errorOut = LauncherUiPrefs.T(
                    "El servicio local de InventoryOps debe estar activo antes de abrir un túnel remoto.",
                    "The local InventoryOps service must be running before starting a remote tunnel."
                );
                return false;
            }

            string cfExe = DiscoverSignedCloudflared(out errorOut);
            if (string.IsNullOrEmpty(cfExe)) { return false; }

            StopTunnel();

            string rawKey = Program.GenerateRandomBase64Url(32); // 256-bit cryptographic entropy
            string saltHex = Program.GenerateRandomHex(16);
            string hashHex = Program.Sha256Hex(saltHex + ":" + rawKey);

            string foundUrl = "";
            bool tunnelRegistered = false;
            bool rateLimited429 = false;
            var tunnelReady = new ManualResetEventSlim(false);
            var regex = new Regex(@"https://[a-z0-9-]+\.trycloudflare\.com", RegexOptions.IgnoreCase);

            var psi = new ProcessStartInfo(cfExe)
            {
                Arguments = string.Format("tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:{0}", _port),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true
            };
            _tunnelProc = Process.Start(psi);
            _tunnelProc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
            {
                if (e.Data == null) { return; }
                if (e.Data.IndexOf("status 429", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    rateLimited429 = true;
                    tunnelReady.Set();
                    return;
                }
                if (string.IsNullOrEmpty(foundUrl))
                {
                    var m = regex.Match(e.Data);
                    if (m.Success) { foundUrl = m.Value; }
                }
                if (!tunnelRegistered && e.Data.IndexOf("Registered tunnel connection", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    tunnelRegistered = true;
                }
                if (!string.IsNullOrEmpty(foundUrl) && tunnelRegistered)
                {
                    tunnelReady.Set();
                }
            };
            _tunnelProc.BeginErrorReadLine();

            if (!tunnelReady.Wait(22000) || rateLimited429 || string.IsNullOrEmpty(foundUrl))
            {
                StopTunnel();
                errorOut = rateLimited429
                    ? LauncherUiPrefs.T(
                        "Cloudflare Quick Tunnel limitó temporalmente esta IP (HTTP 429). Espera unos minutos o utiliza un túnel nombrado.",
                        "Cloudflare Quick Tunnel temporarily rate-limited this IP (HTTP 429). Wait a few minutes or use a named tunnel."
                    )
                    : LauncherUiPrefs.T(
                        "No se pudo establecer el túnel Cloudflare Quick Tunnel. Comprueba la conexión a Internet e inténtalo de nuevo.",
                        "Could not establish the Cloudflare Quick Tunnel. Check your internet connection and try again."
                    );
                return false;
            }

            string host = new Uri(foundUrl).Host;
            if (!PushRemoteConfigToServer(true, host, saltHex, hashHex))
            {
                StopTunnel();
                errorOut = LauncherUiPrefs.T(
                    "No se pudo registrar el hostname remoto en el servicio local de InventoryOps.",
                    "Could not register the remote hostname in the local InventoryOps service."
                );
                return false;
            }

            if (!WaitForPublicTunnelReady(foundUrl, 30000))
            {
                StopTunnel();
                errorOut = LauncherUiPrefs.T(
                    "El túnel se inició, pero la URL HTTPS pública no respondió dentro de 30 segundos.",
                    "The tunnel started, but the public HTTPS URL did not respond within 30 seconds."
                );
                return false;
            }

            DpapiStore.SaveProtectedString(RemoteDpapiPath, _json.Serialize(new Dictionary<string, string>
            {
                { "host", host },
                { "saltHex", saltHex },
                { "hashHex", hashHex },
                { "createdAt", DateTime.UtcNow.ToString("o") }
            }));

            _activeRemoteUrl = foundUrl;
            _activeRemoteKey = rawKey;
            urlOut = foundUrl;
            keyOut = rawKey;
            return true;
        }

        internal bool RotateRemoteKey(out string newKeyOut, out string errorOut)
        {
            newKeyOut = "";
            errorOut = "";
            if (string.IsNullOrEmpty(_activeRemoteUrl))
            {
                errorOut = LauncherUiPrefs.T("No hay un túnel remoto activo.", "No remote tunnel is currently active.");
                return false;
            }
            string host = new Uri(_activeRemoteUrl).Host;
            string rawKey = Program.GenerateRandomBase64Url(32);
            string saltHex = Program.GenerateRandomHex(16);
            string hashHex = Program.Sha256Hex(saltHex + ":" + rawKey);
            if (!PushRemoteConfigToServer(true, host, saltHex, hashHex))
            {
                errorOut = LauncherUiPrefs.T("No se pudo renovar la clave en el servidor local.", "Could not rotate the key on the local server.");
                return false;
            }
            DpapiStore.SaveProtectedString(RemoteDpapiPath, _json.Serialize(new Dictionary<string, string>
            {
                { "host", host },
                { "saltHex", saltHex },
                { "hashHex", hashHex },
                { "createdAt", DateTime.UtcNow.ToString("o") }
            }));
            _activeRemoteKey = rawKey;
            newKeyOut = rawKey;
            return true;
        }

        private bool PushRemoteConfigToServer(bool enabled, string host, string saltHex, string hashHex)
        {
            if (_port <= 0 || string.IsNullOrEmpty(_controlToken)) { return false; }
            try
            {
                var payload = new Dictionary<string, object>
                {
                    { "enabled", enabled },
                    { "host", host ?? "" },
                    { "saltHex", saltHex ?? "" },
                    { "hashHex", hashHex ?? "" }
                };
                byte[] bytes = Encoding.UTF8.GetBytes(_json.Serialize(payload));
                var req = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/__inventoryops_remote", _port));
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = 3000;
                req.Headers["X-InventoryOps-Control-Token"] = _controlToken;
                req.ContentLength = bytes.Length;
                using (var stream = req.GetRequestStream())
                {
                    stream.Write(bytes, 0, bytes.Length);
                }
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    return (int)resp.StatusCode == 200;
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool WaitForPublicTunnelReady(string url, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            Thread.Sleep(5000);
            string probe = url.TrimEnd('/') + "/healthz";
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(probe);
                    req.Timeout = 4000;
                    req.AllowAutoRedirect = false;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if ((int)resp.StatusCode == 200) { return true; }
                    }
                }
                catch { }
                Thread.Sleep(2000);
            }
            return false;
        }

        internal void StopTunnel()
        {
            _activeRemoteUrl = "";
            _activeRemoteKey = "";
            PushRemoteConfigToServer(false, "", "", "");
            DpapiStore.DeleteIfExists(RemoteDpapiPath);
            if (_tunnelProc != null)
            {
                try
                {
                    if (!_tunnelProc.HasExited)
                    {
                        _tunnelProc.Kill();
                        _tunnelProc.WaitForExit(3000);
                    }
                }
                catch { }
                _tunnelProc = null;
            }
        }

        private void ExitCleanly()
        {
            _exiting = true;
            if (_trayMenu != null)
            {
                _trayMenu.Hide();
                _trayMenu.Dispose();
            }
            StopTunnel();
            StopServer();
            try
            {
                _mainWindow.AllowRealClose();
                _mainWindow.Close();
                _mainWindow.Dispose();
            }
            catch { }
            _tray.Visible = false;
            _tray.Dispose();
            _brandIcon.Dispose();
            ExitThread();
        }
    }

    internal sealed class DatabaseProfilesForm : Form
    {
        private readonly InventoryOpsAppContext _ctx;
        private readonly TextBox _dbPathBox = new TextBox { ReadOnly = true, Dock = DockStyle.Fill };
        private readonly Label _statusLabel = new Label { AutoSize = true };

        public DatabaseProfilesForm(InventoryOpsAppContext ctx)
        {
            _ctx = ctx;
            Text = LauncherUiPrefs.T("Base de datos SQLite y respaldos — InventoryOps", "SQLite Database & Backups — InventoryOps");
            Width = 580;
            Height = 340;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Dpi;
            Padding = new Padding(16);

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 5 };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 130));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            var intro = new Label
            {
                Text = LauncherUiPrefs.T(
                    "InventoryOps almacena el libro inmutable y catálogo en SQLite local (WAL + integridad verificada). Tus datos se guardan fuera de la carpeta portable.",
                    "InventoryOps stores the immutable ledger and catalog in local SQLite (WAL + verified integrity). Your data is stored outside the portable folder."
                ),
                AutoSize = true,
                MaximumSize = new Size(520, 0)
            };
            layout.Controls.Add(intro, 0, 0);
            layout.SetColumnSpan(intro, 2);

            layout.Controls.Add(new Label { Text = LauncherUiPrefs.T("Base activa:", "Active database:"), AutoSize = true, Anchor = AnchorStyles.Left }, 0, 1);
            _dbPathBox.Text = _ctx.ActiveDbPath;
            layout.Controls.Add(_dbPathBox, 1, 1);

            var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
            var selectBtn = new Button { Text = LauncherUiPrefs.T("Cambiar archivo SQLite...", "Change SQLite File..."), Width = 175, Height = 36 };
            var backupBtn = new Button { Text = LauncherUiPrefs.T("Crear respaldo verificado", "Create Verified Backup"), Width = 175, Height = 36 };
            var verifyBtn = new Button { Text = LauncherUiPrefs.T("Verificar respaldo...", "Verify Backup..."), Width = 150, Height = 36 };

            selectBtn.Click += delegate
            {
                using (var dlg = new SaveFileDialog
                {
                    Title = LauncherUiPrefs.T("Seleccionar o crear base de datos SQLite de InventoryOps", "Select or create InventoryOps SQLite database"),
                    Filter = "SQLite Database (*.sqlite)|*.sqlite",
                    OverwritePrompt = false,
                    InitialDirectory = _ctx.DataDir,
                    FileName = Path.GetFileName(_ctx.ActiveDbPath)
                })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK)
                    {
                        _dbPathBox.Text = dlg.FileName;
                        _ctx.SwitchDatabasePath(dlg.FileName);
                        _statusLabel.Text = LauncherUiPrefs.T("Base activa actualizada y servicio reiniciado.", "Active database updated and service restarted.");
                    }
                }
            };

            backupBtn.Click += delegate
            {
                string backupsDir = Path.Combine(_ctx.DataDir, "backups");
                Directory.CreateDirectory(backupsDir);
                string target = Path.Combine(backupsDir, "inventory-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + ".sqlite");
                int code;
                string output = _ctx.RunNodeCli(string.Format("backup \"{0}\"", target), out code);
                _statusLabel.Text = code == 0 ? LauncherUiPrefs.T("Respaldo creado y verificado: ", "Backup created and verified: ") + Path.GetFileName(target) : output;
            };

            verifyBtn.Click += delegate
            {
                using (var dlg = new OpenFileDialog
                {
                    Title = LauncherUiPrefs.T("Seleccionar respaldo SQLite para verificar", "Select SQLite backup to verify"),
                    Filter = "SQLite Database (*.sqlite)|*.sqlite",
                    InitialDirectory = Path.Combine(_ctx.DataDir, "backups")
                })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK)
                    {
                        int code;
                        string output = _ctx.RunNodeCli(string.Format("verify-backup \"{0}\"", dlg.FileName), out code);
                        _statusLabel.Text = code == 0 ? LauncherUiPrefs.T("Respaldo verificado correctamente.", "Backup verified successfully.") : output;
                    }
                }
            };

            actions.Controls.Add(selectBtn);
            actions.Controls.Add(backupBtn);
            actions.Controls.Add(verifyBtn);
            layout.Controls.Add(actions, 0, 2);
            layout.SetColumnSpan(actions, 2);

            _statusLabel.MaximumSize = new Size(520, 0);
            _statusLabel.Text = LauncherUiPrefs.T("Listo.", "Ready.");
            layout.Controls.Add(_statusLabel, 0, 3);
            layout.SetColumnSpan(_statusLabel, 2);

            Controls.Add(layout);
        }
    }

    internal sealed class RemoteAccessForm : Form
    {
        private readonly InventoryOpsAppContext _ctx;
        private readonly TextBox _urlBox = new TextBox { ReadOnly = true, Dock = DockStyle.Fill };
        private readonly TextBox _keyBox = new TextBox { ReadOnly = true, Dock = DockStyle.Fill };
        private readonly Label _statusLabel = new Label { AutoSize = true };

        public RemoteAccessForm(InventoryOpsAppContext ctx)
        {
            _ctx = ctx;
            Text = LauncherUiPrefs.T("Acceso remoto (Cloudflare Quick Tunnel) — InventoryOps", "Remote Access (Cloudflare Quick Tunnel) — InventoryOps");
            Width = 590;
            Height = 365;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Dpi;
            Padding = new Padding(16);

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 5 };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 145));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            var intro = new Label
            {
                Text = LauncherUiPrefs.T(
                    "Expone únicamente el servicio HTTP local mediante un túnel HTTPS temporal de Cloudflare protegido con una clave criptográfica de 256 bits + autenticación normal de usuario.",
                    "Exposes only the local HTTP service over a temporary Cloudflare HTTPS tunnel protected by a 256-bit cryptographic key plus normal user sign-in."
                ),
                AutoSize = true,
                MaximumSize = new Size(530, 0)
            };
            layout.Controls.Add(intro, 0, 0);
            layout.SetColumnSpan(intro, 2);

            layout.Controls.Add(new Label { Text = LauncherUiPrefs.T("URL HTTPS pública:", "Public HTTPS URL:"), AutoSize = true, Anchor = AnchorStyles.Left }, 0, 1);
            layout.Controls.Add(_urlBox, 1, 1);
            layout.Controls.Add(new Label { Text = LauncherUiPrefs.T("Clave 256-bit:", "256-bit Key:"), AutoSize = true, Anchor = AnchorStyles.Left }, 0, 2);
            layout.Controls.Add(_keyBox, 1, 2);

            var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
            var startBtn = new Button { Text = LauncherUiPrefs.T("Iniciar Quick Tunnel", "Start Quick Tunnel"), Width = 148, Height = 36 };
            var copyUrlBtn = new Button { Text = LauncherUiPrefs.T("Copiar URL", "Copy URL"), Width = 92, Height = 36 };
            var copyKeyBtn = new Button { Text = LauncherUiPrefs.T("Copiar clave", "Copy Key"), Width = 98, Height = 36 };
            var rotateBtn = new Button { Text = LauncherUiPrefs.T("Renovar clave", "Rotate Key"), Width = 108, Height = 36 };
            var stopBtn = new Button { Text = LauncherUiPrefs.T("Detener y revocar", "Stop & Revoke"), Width = 132, Height = 36 };

            startBtn.Click += delegate
            {
                startBtn.Enabled = false;
                _statusLabel.Text = LauncherUiPrefs.T(
                    "Iniciando cloudflared (HTTP/2), verificando firma y comprobando disponibilidad HTTPS...",
                    "Starting cloudflared (HTTP/2), verifying signature, and checking HTTPS availability..."
                );
                Application.DoEvents();
                string url, key, err;
                if (_ctx.StartQuickTunnel(out url, out key, out err))
                {
                    _urlBox.Text = url;
                    _keyBox.Text = key;
                    _statusLabel.Text = LauncherUiPrefs.T("Acceso remoto verificado y listo sobre HTTPS.", "Remote access verified and ready over HTTPS.");
                }
                else
                {
                    _statusLabel.Text = err;
                }
                startBtn.Enabled = true;
            };
            copyUrlBtn.Click += delegate { if (!string.IsNullOrEmpty(_urlBox.Text)) { Clipboard.SetText(_urlBox.Text); } };
            copyKeyBtn.Click += delegate { if (!string.IsNullOrEmpty(_keyBox.Text)) { Clipboard.SetText(_keyBox.Text); } };
            rotateBtn.Click += delegate
            {
                string nextKey, err;
                if (_ctx.RotateRemoteKey(out nextKey, out err))
                {
                    _keyBox.Text = nextKey;
                    _statusLabel.Text = LauncherUiPrefs.T(
                        "Clave de 256 bits renovada. Las sesiones remotas previas fueron revocadas.",
                        "256-bit key rotated. Previous remote sessions have been revoked."
                    );
                }
                else
                {
                    _statusLabel.Text = err;
                }
            };
            stopBtn.Click += delegate
            {
                _ctx.StopTunnel();
                _urlBox.Text = "";
                _keyBox.Text = "";
                _statusLabel.Text = LauncherUiPrefs.T("Túnel detenido y acceso remoto revocado.", "Tunnel stopped and remote access revoked.");
            };

            actions.Controls.Add(startBtn);
            actions.Controls.Add(copyUrlBtn);
            actions.Controls.Add(copyKeyBtn);
            actions.Controls.Add(rotateBtn);
            actions.Controls.Add(stopBtn);
            layout.Controls.Add(actions, 0, 3);
            layout.SetColumnSpan(actions, 2);

            _statusLabel.MaximumSize = new Size(530, 0);
            _urlBox.Text = _ctx.ActiveRemoteUrl;
            _keyBox.Text = _ctx.ActiveRemoteKey;
            _statusLabel.Text = string.IsNullOrEmpty(_ctx.ActiveRemoteUrl)
                ? LauncherUiPrefs.T("Acceso remoto desactivado por defecto (solo 127.0.0.1).", "Remote access disabled by default (127.0.0.1 only).")
                : LauncherUiPrefs.T("Acceso remoto activo.", "Remote access active.");
            layout.Controls.Add(_statusLabel, 0, 4);
            layout.SetColumnSpan(_statusLabel, 2);

            Controls.Add(layout);
        }
    }

    internal sealed class ModernMenuEntry
    {
        public bool IsSeparator;
        public string Text;
        public string Glyph;
        public Action Handler;
        public bool IsPrimary;
        public bool IsDestructive;

        public static ModernMenuEntry Separator()
        {
            return new ModernMenuEntry { IsSeparator = true };
        }

        public static ModernMenuEntry Action(string text, string glyph, Action handler, bool primary, bool destructive)
        {
            return new ModernMenuEntry
            {
                IsSeparator = false,
                Text = text,
                Glyph = glyph,
                Handler = handler,
                IsPrimary = primary,
                IsDestructive = destructive
            };
        }
    }

    internal sealed class ModernTrayMenu : Form
    {
        private const int CS_DROPSHADOW = 0x00020000;
        private readonly List<ModernMenuEntry> _entries;
        private readonly List<Rectangle> _itemBounds = new List<Rectangle>();
        private int _hoverIndex = -1;
        private bool? _themeOverride;
        private DateTime _lastDismissUtc = DateTime.MinValue;

        private const int MenuWidth = 336;
        private const int PaddingX = 8;
        private const int PaddingY = 8;
        private const int ItemHeight = 36;
        private const int SeparatorHeight = 11;

        public ModernTrayMenu(List<ModernMenuEntry> entries)
        {
            _entries = entries;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            DoubleBuffered = true;
            KeyPreview = true;
            StartPosition = FormStartPosition.Manual;

            RecalculateLayout();

            Deactivate += delegate
            {
                _lastDismissUtc = DateTime.UtcNow;
                Hide();
            };
            KeyDown += delegate(object s, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Escape)
                {
                    _lastDismissUtc = DateTime.UtcNow;
                    Hide();
                    e.Handled = true;
                }
                else if (e.KeyCode == Keys.Down)
                {
                    MoveSelection(1);
                    e.Handled = true;
                }
                else if (e.KeyCode == Keys.Up)
                {
                    MoveSelection(-1);
                    e.Handled = true;
                }
                else if (e.KeyCode == Keys.Enter && _hoverIndex >= 0 && _hoverIndex < _entries.Count && !_entries[_hoverIndex].IsSeparator)
                {
                    Action handler = _entries[_hoverIndex].Handler;
                    Hide();
                    if (handler != null) { handler(); }
                    e.Handled = true;
                }
            };
            MouseMove += delegate(object s, MouseEventArgs e)
            {
                int idx = HitTest(e.Location);
                if (idx != _hoverIndex)
                {
                    _hoverIndex = idx;
                    Invalidate();
                }
            };
            MouseLeave += delegate
            {
                if (_hoverIndex != -1)
                {
                    _hoverIndex = -1;
                    Invalidate();
                }
            };
            MouseUp += delegate(object s, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) { return; }
                int idx = HitTest(e.Location);
                if (idx >= 0 && idx < _entries.Count && !_entries[idx].IsSeparator)
                {
                    Action handler = _entries[idx].Handler;
                    Hide();
                    if (handler != null) { handler(); }
                }
            };
        }

        private void MoveSelection(int step)
        {
            int idx = _hoverIndex;
            for (int tries = 0; tries < _entries.Count; tries++)
            {
                idx = (idx + step + _entries.Count) % _entries.Count;
                if (!_entries[idx].IsSeparator)
                {
                    _hoverIndex = idx;
                    Invalidate();
                    return;
                }
            }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= CS_DROPSHADOW;
                return cp;
            }
        }

        public bool WasRecentlyDismissed()
        {
            return (DateTime.UtcNow - _lastDismissUtc).TotalMilliseconds < 180;
        }

        public void SetEntries(List<ModernMenuEntry> entries)
        {
            _entries.Clear();
            _entries.AddRange(entries);
            RecalculateLayout();
            Invalidate();
        }

        public void ApplyThemeOverride(bool? dark)
        {
            _themeOverride = dark;
            Invalidate();
        }

        public void SimulateEscape()
        {
            _lastDismissUtc = DateTime.UtcNow;
            Hide();
        }

        private bool IsDark()
        {
            return _themeOverride.HasValue ? _themeOverride.Value : NativeTheme.IsWindowsDarkMode();
        }

        private void RecalculateLayout()
        {
            _itemBounds.Clear();
            int y = PaddingY;
            foreach (var entry in _entries)
            {
                int h = entry.IsSeparator ? SeparatorHeight : ItemHeight;
                _itemBounds.Add(new Rectangle(PaddingX, y, MenuWidth - (PaddingX * 2), h));
                y += h;
            }
            ClientSize = new Size(MenuWidth, y + PaddingY);
        }

        private int HitTest(Point p)
        {
            for (int i = 0; i < _itemBounds.Count; i++)
            {
                if (!_entries[i].IsSeparator && _itemBounds[i].Contains(p))
                {
                    return i;
                }
            }
            return -1;
        }

        public void ShowAt(Point anchor)
        {
            Rectangle wa = Screen.FromPoint(anchor).WorkingArea;
            int x = anchor.X;
            int y = anchor.Y - Height;

            if (x + Width > wa.Right - 4) { x = wa.Right - Width - 4; }
            if (x < wa.Left + 4) { x = wa.Left + 4; }
            if (y < wa.Top + 4) { y = anchor.Y + 4; }
            if (y + Height > wa.Bottom - 4) { y = wa.Bottom - Height - 4; }
            if (y < wa.Top) { y = wa.Top; }

            Location = new Point(x, y);
            _hoverIndex = -1;
            Show();
            NativeTheme.ApplyWindowChrome(Handle, IsDark(), true);
            Activate();
            Invalidate();
        }

        public void SaveRenderToFile(string path)
        {
            using (var bmp = new Bitmap(Width, Height, PixelFormat.Format32bppArgb))
            {
                DrawToBitmap(bmp, new Rectangle(0, 0, Width, Height));
                bmp.Save(path, ImageFormat.Png);
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            bool dark = IsDark();
            Color bg = dark ? Color.FromArgb(17, 26, 23) : Color.FromArgb(251, 253, 252);
            Color border = dark ? Color.FromArgb(38, 58, 51) : Color.FromArgb(208, 221, 216);
            Color hoverBg = dark ? Color.FromArgb(26, 46, 40) : Color.FromArgb(232, 245, 239);
            Color textColor = dark ? Color.FromArgb(232, 241, 238) : Color.FromArgb(17, 28, 25);
            Color glyphColor = dark ? Color.FromArgb(52, 211, 153) : Color.FromArgb(4, 120, 87);
            Color dangerColor = dark ? Color.FromArgb(252, 165, 165) : Color.FromArgb(153, 27, 27);
            Color sepColor = dark ? Color.FromArgb(33, 50, 44) : Color.FromArgb(221, 232, 228);

            using (var bgBrush = new SolidBrush(bg))
            {
                g.FillRectangle(bgBrush, ClientRectangle);
            }
            using (var borderPen = new Pen(border, 1f))
            {
                g.DrawRectangle(borderPen, 0, 0, Width - 1, Height - 1);
            }

            string glyphFontName = FontExists("Segoe Fluent Icons") ? "Segoe Fluent Icons" : "Segoe MDL2 Assets";
            using (var normalFont = new Font("Segoe UI", 9.5f, FontStyle.Regular))
            using (var boldFont = new Font("Segoe UI", 9.5f, FontStyle.Bold))
            using (var glyphFont = new Font(glyphFontName, 10.5f, FontStyle.Regular))
            using (var sepPen = new Pen(sepColor, 1f))
            {
                for (int i = 0; i < _entries.Count; i++)
                {
                    ModernMenuEntry entry = _entries[i];
                    Rectangle rect = _itemBounds[i];
                    if (entry.IsSeparator)
                    {
                        int midY = rect.Top + rect.Height / 2;
                        g.DrawLine(sepPen, rect.Left + 8, midY, rect.Right - 8, midY);
                        continue;
                    }

                    if (i == _hoverIndex)
                    {
                        using (var path = RoundedRect(rect, 7))
                        using (var hb = new SolidBrush(hoverBg))
                        {
                            g.FillPath(hb, path);
                        }
                    }

                    Color fg = entry.IsDestructive ? dangerColor : textColor;
                    Color gc = entry.IsDestructive ? dangerColor : glyphColor;
                    var glyphRect = new Rectangle(rect.Left + 10, rect.Top, 22, rect.Height);
                    TextRenderer.DrawText(g, entry.Glyph, glyphFont, glyphRect, gc,
                        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

                    var textRect = new Rectangle(rect.Left + 38, rect.Top, rect.Width - 46, rect.Height);
                    TextRenderer.DrawText(g, entry.Text, entry.IsPrimary ? boldFont : normalFont, textRect, fg,
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
                }
            }
        }

        private static bool FontExists(string name)
        {
            using (var f = new Font(name, 10f))
            {
                return string.Equals(f.Name, name, StringComparison.OrdinalIgnoreCase);
            }
        }

        private static GraphicsPath RoundedRect(Rectangle r, int radius)
        {
            int d = radius * 2;
            var path = new GraphicsPath();
            path.AddArc(r.Left, r.Top, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Top, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.Left, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    internal static class LauncherUiPrefs
    {
        public static string Language = DetectOsDefault();
        public static string Theme = "auto";

        public static string DetectOsDefault()
        {
            try
            {
                string iso = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
                if (string.Equals(iso, "en", StringComparison.OrdinalIgnoreCase)) { return "en"; }
            }
            catch { }
            return "es";
        }

        public static string NormalizeLanguage(string value)
        {
            return string.Equals((value ?? "").Trim(), "en", StringComparison.OrdinalIgnoreCase) ? "en" : "es";
        }

        public static string NormalizeTheme(string value)
        {
            string v = (value ?? "").Trim().ToLowerInvariant();
            return (v == "light" || v == "dark") ? v : "auto";
        }

        public static string T(string es, string en)
        {
            return string.Equals(Language, "en", StringComparison.OrdinalIgnoreCase) ? en : es;
        }

        public static void Load(string dataDir)
        {
            try
            {
                string path = Path.Combine(dataDir, "config", "ui-preferences.json");
                if (!File.Exists(path)) { return; }
                var ser = new JavaScriptSerializer();
                var map = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, Encoding.UTF8));
                if (map != null)
                {
                    if (map.ContainsKey("language"))
                    {
                        Language = NormalizeLanguage(Convert.ToString(map["language"]));
                    }
                    if (map.ContainsKey("theme"))
                    {
                        Theme = NormalizeTheme(Convert.ToString(map["theme"]));
                    }
                }
            }
            catch { }
        }

        public static void Save(string dataDir)
        {
            try
            {
                string cfgDir = Path.Combine(dataDir, "config");
                Directory.CreateDirectory(cfgDir);
                string path = Path.Combine(cfgDir, "ui-preferences.json");
                string tmp = path + ".tmp";
                var ser = new JavaScriptSerializer();
                var map = new Dictionary<string, string>
                {
                    { "language", NormalizeLanguage(Language) },
                    { "theme", NormalizeTheme(Theme) }
                };
                File.WriteAllText(tmp, ser.Serialize(map), Encoding.UTF8);
                if (File.Exists(path)) { File.Delete(path); }
                File.Move(tmp, path);
            }
            catch { }
        }
    }

    internal sealed class PreferencesDialog : Form
    {
        private readonly ComboBox _langCombo = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Left = 140, Top = 18, Width = 200 };
        private readonly ComboBox _themeCombo = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Left = 140, Top = 56, Width = 200 };
        private readonly Label _langLabel = new Label { Left = 18, Top = 22, Width = 115 };
        private readonly Label _themeLabel = new Label { Left = 18, Top = 60, Width = 115 };
        private readonly Button _okBtn = new Button { Left = 148, Top = 104, Width = 92, Height = 30, DialogResult = DialogResult.OK };
        private readonly Button _cancelBtn = new Button { Left = 248, Top = 104, Width = 92, Height = 30, DialogResult = DialogResult.Cancel };

        public string SelectedLanguage { get { return _langCombo.SelectedIndex == 1 ? "en" : "es"; } }
        public string SelectedTheme { get { return _themeCombo.SelectedIndex == 1 ? "light" : (_themeCombo.SelectedIndex == 2 ? "dark" : "auto"); } }

        public PreferencesDialog(string lang, string theme, Icon icon)
        {
            if (icon != null) { Icon = icon; }
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(362, 152);

            _langCombo.Items.AddRange(new object[] { "Español", "English" });
            _langCombo.SelectedIndex = string.Equals(lang, "en", StringComparison.OrdinalIgnoreCase) ? 1 : 0;

            int themeIdx = string.Equals(theme, "light", StringComparison.OrdinalIgnoreCase) ? 1 : (string.Equals(theme, "dark", StringComparison.OrdinalIgnoreCase) ? 2 : 0);
            RebuildThemeItems(_langCombo.SelectedIndex == 1, themeIdx);

            Controls.Add(_langLabel);
            Controls.Add(_langCombo);
            Controls.Add(_themeLabel);
            Controls.Add(_themeCombo);
            Controls.Add(_okBtn);
            Controls.Add(_cancelBtn);
            AcceptButton = _okBtn;
            CancelButton = _cancelBtn;

            _langCombo.SelectedIndexChanged += delegate
            {
                bool isEn = _langCombo.SelectedIndex == 1;
                int idx = Math.Max(0, _themeCombo.SelectedIndex);
                RebuildThemeItems(isEn, idx);
                ApplyLabels(isEn);
            };
            ApplyLabels(_langCombo.SelectedIndex == 1);
        }

        private void RebuildThemeItems(bool isEn, int selectedIndex)
        {
            _themeCombo.Items.Clear();
            _themeCombo.Items.AddRange(isEn
                ? new object[] { "System", "Light", "Dark" }
                : new object[] { "Sistema", "Claro", "Oscuro" });
            _themeCombo.SelectedIndex = Math.Max(0, Math.Min(2, selectedIndex));
        }

        private void ApplyLabels(bool isEn)
        {
            Text = isEn ? "InventoryOps — Language & Theme" : "InventoryOps — Idioma y tema";
            _langLabel.Text = isEn ? "Language:" : "Idioma:";
            _themeLabel.Text = isEn ? "Theme:" : "Tema:";
            _okBtn.Text = isEn ? "Save" : "Guardar";
            _cancelBtn.Text = isEn ? "Cancel" : "Cancelar";
        }
    }
}
