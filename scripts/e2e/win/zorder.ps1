# The windows in front, for a check to say why real mouse input went elsewhere: the foreground window, the visible
# top-level windows from the top of the z-order (process, title, topmost or not), and the window under each point.
# Reads only: nothing is moved, activated or raised.
#   zorder.ps1 [-Count 8] [-At "x1,y1;x2,y2"] [-Pids "pid1,pid2"]      (points in screen pixels, physical)
# JSON on one line; text outside ASCII is written as \u escapes (PowerShell 5.1 writes its output in the OEM code page).
param([int]$Count = 8, [string]$At = '', [string]$Pids = '')
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class EmZ {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int n);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetInt(IntPtr h, int a, out int v, int n);
  const int GWL_EXSTYLE = -20, WS_EX_TOPMOST = 0x8, DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;
  const uint GA_ROOT = 2;

  static string Q(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < 0x20 || c > 0x7e) b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }

  static bool Cloaked(IntPtr h) {
    int v; return DwmGetInt(h, DWMWA_CLOAKED, out v, 4) == 0 && v != 0;
  }

  static string Describe(IntPtr h, int z = -1) {
    if (h == IntPtr.Zero) return "null";
    uint pid; GetWindowThreadProcessId(h, out pid);
    string exe = "";
    try { exe = Process.GetProcessById((int)pid).ProcessName; } catch { }
    var t = new StringBuilder(256); GetWindowText(h, t, 256);
    var c = new StringBuilder(256); GetClassName(h, c, 256);
    RECT r; DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, 16);
    bool top = (GetWindowLong(h, GWL_EXSTYLE) & WS_EX_TOPMOST) != 0;
    return "{\"h\":\"0x" + h.ToInt64().ToString("x") + "\",\"pid\":" + pid + ",\"exe\":" + Q(exe) + ",\"title\":" + Q(t.ToString()) +
      ",\"cls\":" + Q(c.ToString()) + ",\"topmost\":" + (top ? "true" : "false") + ",\"cloaked\":" + (Cloaked(h) ? "true" : "false") +
      (z >= 0 ? ",\"z\":" + z : "") + ",\"r\":[" + r.L + "," + r.T + "," + r.R + "," + r.B + "]}";
  }

  /** `pids`: every visible top-level window of these processes too (cloaked or not), with its place in the z-order
   *  (z: how many visible top-level windows are above it) */
  public static string Report(int count, string at, string pids) {
    var top = new List<string>();
    var mine = new List<string>();
    var want = new HashSet<uint>();
    foreach (var s in (pids ?? "").Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) want.Add(uint.Parse(s));
    int z = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (want.Contains(pid)) mine.Add(Describe(h, z));
      z++;
      if (top.Count >= count || Cloaked(h)) return true;
      RECT r; DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, 16);
      if (r.R > r.L && r.B > r.T) top.Add(Describe(h, z - 1));
      return true;
    }, IntPtr.Zero);
    var points = new List<string>();
    foreach (var part in (at ?? "").Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries)) {
      var xy = part.Split(',');
      var p = new POINT { X = int.Parse(xy[0]), Y = int.Parse(xy[1]) };
      points.Add("{\"x\":" + p.X + ",\"y\":" + p.Y + ",\"w\":" + Describe(GetAncestor(WindowFromPoint(p), GA_ROOT)) + "}");
    }
    return "{\"fg\":" + Describe(GetForegroundWindow()) + ",\"top\":[" + string.Join(",", top) + "],\"mine\":[" + string.Join(",", mine) +
      "],\"at\":[" + string.Join(",", points) + "]}";
  }
}
'@
[EmZ]::SetProcessDPIAware() | Out-Null
[EmZ]::Report($Count, $At, $Pids)
