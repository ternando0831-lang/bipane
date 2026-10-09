// Shared by the PowerShell helpers of the GUI checks (Add-Type -Path). The window is found by the process that was
// started (never by title: the user's own Bipane has the same title) and must be visible with "Bipane" in its title,
// so a tooltip (a visible top-level window without a title) is not taken for it.
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class EmWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr extra);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int n);

  /** The visible window of `pid` (or of its children: Electron's window belongs to the main process) titled with `title`. */
  public static IntPtr Find(uint pid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      if (sb.ToString().Contains(title)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  /** The window's bounds on screen as DWM draws them (without the invisible resize border), in physical pixels. */
  public static RECT Bounds(IntPtr h) {
    RECT r; DwmGetWindowAttribute(h, 9, out r, 16); return r;
  }

  // mouse_event in absolute coordinates over the whole virtual desktop: OLE drag and drop follows these moves (it did
  // not follow SetCursorPos)
  const uint MOVE = 0x1, LDOWN = 0x2, LUP = 0x4, RDOWN = 0x8, RUP = 0x10, ABS = 0x8000, VDESK = 0x4000;
  static void MoveTo(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    int nx = (int)Math.Round((x - vx) * 65535.0 / (vw - 1)), ny = (int)Math.Round((y - vy) * 65535.0 / (vh - 1));
    mouse_event(MOVE | ABS | VDESK, nx, ny, 0, UIntPtr.Zero);
  }
  public static void Click(int x, int y, string how) {
    SetCursorPos(x, y); MoveTo(x, y); Thread.Sleep(60);
    if (how == "right") { mouse_event(RDOWN, 0, 0, 0, UIntPtr.Zero); mouse_event(RUP, 0, 0, 0, UIntPtr.Zero); return; }
    int n = how == "double" ? 2 : 1;
    for (int i = 0; i < n; i++) { mouse_event(LDOWN, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(20); mouse_event(LUP, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40); }
  }
  public static void Move(int x, int y) { MoveTo(x, y); }
  /** Press at (x1, y1), move to (x2, y2) in steps, wait `holdMs` there (spring-loaded folders, tabs), let go. */
  public static void Drag(int x1, int y1, int x2, int y2, int holdMs) {
    SetCursorPos(x1, y1); MoveTo(x1, y1); Thread.Sleep(80);
    mouse_event(LDOWN, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(80);
    // past the system's drag threshold first, then on to the target
    MoveTo(x1 + 12, y1 + 12); Thread.Sleep(60);
    for (int i = 1; i <= 16; i++) { MoveTo(x1 + (x2 - x1) * i / 16, y1 + (y2 - y1) * i / 16); Thread.Sleep(30); }
    for (int t = 0; t < holdMs; t += 100) { MoveTo(x2 + (t / 100 % 2), y2); Thread.Sleep(100); }
    mouse_event(LUP, 0, 0, 0, UIntPtr.Zero);
  }
  /** keybd_event with the scan code (SendKeys sends 0, and a page reading KeyboardEvent.code gets an empty code). */
  public static void Key(byte vk, byte scan, bool up, bool extended) {
    keybd_event(vk, scan, (up ? 2u : 0u) | (extended ? 1u : 0u), UIntPtr.Zero);
  }
}
