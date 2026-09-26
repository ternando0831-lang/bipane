// Measures File Explorer and Files the way scripts/bench measures Explore Me: open a folder from the command line and
// time until the window's status bar shows the folder's item count. Read-only UI Automation: no keys, no clicks. Only
// a window this run opened is closed afterwards (a folder that opened as a tab of an open Explorer window is left).
//
//   UiaBench.exe open explorer "C:\Windows\System32" 4819 [timeoutMs]
//   UiaBench.exe open files "C:\Windows\System32" 4819 [timeoutMs]
//   UiaBench.exe open explore-me "C:\Windows\System32" 4819 [timeoutMs]   (EM_EXE / EM_ARGS: see ExploreMeExe)
//   UiaBench.exe texts <hwnd>        the texts under a window (to see what its status bar says)
//   UiaBench.exe close <hwnd>        ask a window this run opened to close
//
// Build (from PowerShell):
//   & C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe -nologo -target:exe -platform:x64 -out:UiaBench.exe `
//     -r:C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF\UIAutomationClient.dll `
//     -r:C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF\UIAutomationTypes.dll `
//     -r:C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF\WindowsBase.dll -r:System.Management.dll UiaBench.cs
// Prints one JSON line.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

static class UiaBench {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  const int WM_CLOSE = 0x10;

  static string Q(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < 0x20) b.AppendFormat("\\u{0:x4}", (int)c);
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }

  static string ClassOf(IntPtr h) {
    var s = new StringBuilder(256);
    GetClassName(h, s, s.Capacity);
    return s.ToString();
  }
  static string TitleOf(IntPtr h) {
    var s = new StringBuilder(512);
    GetWindowText(h, s, s.Capacity);
    return s.ToString();
  }
  static string ProcessOf(IntPtr h) {
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }
  static readonly Dictionary<uint, string> commandLines = new Dictionary<uint, string>();
  /** The command line of the window's process (WMI), kept per process. */
  static string CommandLineOf(IntPtr h) {
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    string line;
    if (commandLines.TryGetValue(pid, out line)) return line;
    line = "";
    try {
      using (var s = new System.Management.ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE ProcessId = " + pid))
        foreach (System.Management.ManagementObject o in s.Get()) line = (o["CommandLine"] as string) ?? "";
    } catch { }
    commandLines[pid] = line;
    return line;
  }

  /** The app's visible top-level windows. */
  static List<IntPtr> Windows(string app) {
    var list = new List<IntPtr>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      bool mine;
      if (app == "explorer") mine = ClassOf(h) == "CabinetWClass";
      else if (app == "files") mine = ProcessOf(h).Equals("Files", StringComparison.OrdinalIgnoreCase) && TitleOf(h).Length > 0;
      // (only the test copy: the user's own Explore Me runs under the same name)
      else mine = TitleOf(h).EndsWith("Explore Me", StringComparison.Ordinal) && ProcessOf(h).Equals(Path.GetFileNameWithoutExtension(ExploreMeExe()), StringComparison.OrdinalIgnoreCase)
        && CommandLineOf(h).IndexOf("profile-uia", StringComparison.OrdinalIgnoreCase) >= 0;
      if (mine) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  /** explore-me: EM_EXE (default: the development build's electron.exe) and EM_ARGS before the folder (default: the
   *  repository and a profile of its own, so the user's own copy and settings are never touched). */
  static string ExploreMeExe() {
    return Environment.GetEnvironmentVariable("EM_EXE") ?? @"C:\dev\Explore-me\node_modules\electron\dist\electron.exe";
  }
  static string ExploreMeArgs() {
    return Environment.GetEnvironmentVariable("EM_ARGS")
      ?? "\"C:\\dev\\Explore-me\" \"--user-data-dir=" + Path.Combine(Path.GetTempPath(), @"explore-me-bench\profile-uia") + "\"";
  }

  /** The count as Windows writes it ("4,819") and bare ("4819"). */
  static string[] CountTexts(int n) {
    return new[] { n.ToString("N0", CultureInfo.CurrentCulture), n.ToString(CultureInfo.InvariantCulture) };
  }

  /** A text under `root` (skipping the item lists: thousands of rows) that holds the count and says "items". */
  static string FindCount(AutomationElement root, string[] counts) {
    var walker = TreeWalker.ControlViewWalker;
    var stack = new Stack<AutomationElement>();
    stack.Push(root);
    int seen = 0;
    while (stack.Count > 0 && seen < 5000) {
      var e = stack.Pop();
      seen++;
      ControlType type;
      string name;
      try {
        type = e.Current.ControlType;
        name = e.Current.Name ?? "";
      } catch { continue; }
      if (type == ControlType.List || type == ControlType.DataGrid || type == ControlType.Tree) continue;
      if (name.Length < 80) {
        foreach (var c in counts) {
          int at = name.IndexOf(c, StringComparison.Ordinal);
          // the whole number (not 14,819 for 4,819) and a word for items after it
          if (at >= 0 && (at == 0 || !char.IsDigit(name[at - 1])) && (at + c.Length == name.Length || !char.IsDigit(name[at + c.Length]))
              && (name.IndexOf("項目", StringComparison.Ordinal) >= 0 || name.IndexOf("item", StringComparison.OrdinalIgnoreCase) >= 0))
            return name;
        }
      }
      try {
        for (var child = walker.GetFirstChild(e); child != null; child = walker.GetNextSibling(child)) stack.Push(child);
      } catch { }
    }
    return null;
  }

  static int Open(string app, string path, int count, int timeoutMs) {
    var before = new HashSet<IntPtr>(Windows(app));
    string exe = app == "explorer"
      ? @"C:\Windows\explorer.exe"
      : app == "files"
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\WindowsApps\files-stable.exe")
        : ExploreMeExe();
    string before_args = app == "explore-me" ? ExploreMeArgs() + " " : "";
    string folderName = Path.GetFileName(path.TrimEnd('\\'));
    var counts = CountTexts(count);
    var sw = Stopwatch.StartNew();
    Process.Start(new ProcessStartInfo(exe, before_args + "\"" + path + "\"") { UseShellExecute = false });
    IntPtr hwnd = IntPtr.Zero;
    bool fresh = false;
    string found = null;
    long windowAt = -1;
    while (sw.ElapsedMilliseconds < timeoutMs) {
      if (hwnd == IntPtr.Zero) {
        foreach (var h in Windows(app)) {
          // a new window; for Explore Me also its one window, as it opens the folder in a new tab (a window of File
          // Explorer or Files that was already there — one left over from an earlier run — would answer at once)
          if (!before.Contains(h) || (app == "explore-me" && TitleOf(h).StartsWith(folderName, StringComparison.OrdinalIgnoreCase))) {
            hwnd = h;
            fresh = !before.Contains(h);
            windowAt = sw.ElapsedMilliseconds;
            break;
          }
        }
      }
      if (hwnd != IntPtr.Zero) {
        try {
          found = FindCount(AutomationElement.FromHandle(hwnd), counts);
        } catch { }
        if (found != null) break;
      }
      Thread.Sleep(20);
    }
    long ms = found != null ? sw.ElapsedMilliseconds : -1;
    Console.WriteLine("{\"app\":" + Q(app) + ",\"path\":" + Q(path) + ",\"ms\":" + ms + ",\"windowMs\":" + windowAt + ",\"status\":" + Q(found)
      + ",\"hwnd\":" + hwnd.ToInt64() + ",\"newWindow\":" + (fresh ? "true" : "false") + ",\"title\":" + Q(hwnd == IntPtr.Zero ? "" : TitleOf(hwnd)) + "}");
    return found != null ? 0 : 1;
  }

  static int Texts(IntPtr hwnd) {
    var walker = TreeWalker.ControlViewWalker;
    var stack = new Stack<KeyValuePair<AutomationElement, int>>();
    stack.Push(new KeyValuePair<AutomationElement, int>(AutomationElement.FromHandle(hwnd), 0));
    int n = 0;
    while (stack.Count > 0 && n < 400) {
      var kv = stack.Pop();
      var e = kv.Key;
      try {
        var type = e.Current.ControlType;
        Console.WriteLine(new string(' ', kv.Value * 2) + type.ProgrammaticName + " " + Q(e.Current.Name) + " " + Q(e.Current.ClassName));
        n++;
        if (type == ControlType.List || type == ControlType.DataGrid || type == ControlType.Tree) continue;
        var kids = new List<AutomationElement>();
        for (var c = walker.GetFirstChild(e); c != null; c = walker.GetNextSibling(c)) kids.Add(c);
        for (int i = kids.Count - 1; i >= 0; i--) stack.Push(new KeyValuePair<AutomationElement, int>(kids[i], kv.Value + 1));
      } catch { }
    }
    return 0;
  }

  static int Close(IntPtr hwnd) {
    return PostMessage(hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero) ? 0 : 1;
  }

  /** Close every window of `app` whose title starts with one of the folder names (the benchmark's own folders). */
  static int CloseAll(string app, string[] names) {
    int n = 0;
    foreach (var h in Windows(app)) {
      string title = TitleOf(h);
      foreach (var name in names)
        if (title.StartsWith(name + " - ", StringComparison.OrdinalIgnoreCase)) {
          PostMessage(h, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
          n++;
          break;
        }
    }
    Console.WriteLine("{\"closed\":" + n + "}");
    return 0;
  }

  [STAThread]
  static int Main(string[] args) {
    Console.OutputEncoding = Encoding.UTF8;
    try {
      if (args.Length >= 4 && args[0] == "open")
        return Open(args[1], args[2], int.Parse(args[3]), args.Length > 4 ? int.Parse(args[4]) : 60000);
      if (args.Length == 2 && args[0] == "texts") return Texts(new IntPtr(long.Parse(args[1])));
      if (args.Length == 2 && args[0] == "close") return Close(new IntPtr(long.Parse(args[1])));
      if (args.Length >= 3 && args[0] == "closeall") return CloseAll(args[1], args.Skip(2).ToArray());
    } catch (Exception e) {
      Console.WriteLine("{\"error\":" + Q(e.Message) + "}");
      return 2;
    }
    Console.Error.WriteLine("usage: UiaBench open explorer|files <path> <count> [timeoutMs] | texts <hwnd> | close <hwnd>");
    return 64;
  }
}
