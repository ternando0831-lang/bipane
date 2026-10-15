# What Windows sends a program's windows when it signs out, restarts or shuts down: WM_QUERYENDSESSION, then
# WM_ENDSESSION (ending). To the visible windows of one process (the test instance, by its id) only. ASCII only.
# -LParam: the reason Windows gives (0x80000000 sign-out, 0x1 an app closed for servicing (Restart Manager),
# 0x40000000 critical, 0 a shutdown or restart)
param([Parameter(Mandatory = $true)][int]$ProcessId, [string]$LParam = '0x80000000')
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class EndSession {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  const uint WM_QUERYENDSESSION = 0x0011, WM_ENDSESSION = 0x0016, SMTO_ABORTIFHUNG = 2;
  public static string Send(int pid, uint reason) {
    IntPtr why = new IntPtr(unchecked((int)reason));
    var wins = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) wins.Add(h); return true; }, IntPtr.Zero);
    var said = new List<string>();
    foreach (var h in wins) {
      IntPtr ok; SendMessageTimeout(h, WM_QUERYENDSESSION, IntPtr.Zero, why, SMTO_ABORTIFHUNG, 5000, out ok);
      said.Add("query=" + ok.ToInt64());
    }
    foreach (var h in wins) {
      IntPtr r; SendMessageTimeout(h, WM_ENDSESSION, new IntPtr(1), why, SMTO_ABORTIFHUNG, 5000, out r);
    }
    return wins.Count + " window(s) " + string.Join(" ", said);
  }
}
'@
[EndSession]::Send($ProcessId, [Convert]::ToUInt32($LParam, 16))
