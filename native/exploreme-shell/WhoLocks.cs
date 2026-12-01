// Which programs have a file open (the 「使用中」 message can name them): the Restart Manager, as Explorer's own
// "the action can't be completed because the file is open in …" does. Files only (the Restart Manager does not track
// folders).
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace ShellHost {
  static class WhoLocks {
    [StructLayout(LayoutKind.Sequential)]
    struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct RM_PROCESS_INFO {
      public RM_UNIQUE_PROCESS Process;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName; // CCH_RM_MAX_APP_NAME + 1
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName; // CCH_RM_MAX_SVC_NAME + 1
      public int ApplicationType;
      public uint AppStatus;
      public uint TSSessionId;
      [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint session, uint nFiles, string[] files, uint nApps, IntPtr apps, uint nServices, string[] services);
    [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, ref uint rebootReasons);
    [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr h, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern uint GetShortPathNameW(string path, StringBuilder buf, uint cch);

    const int ERROR_MORE_DATA = 234;
    const int Max = 10;

    /// <summary>[{app, pid}] (at most 10, one per process); [] when nothing is found or the Restart Manager fails.</summary>
    public static string Find(List<string> paths) {
      var items = new List<string>();
      if (paths.Count == 0) return "[]";
      uint session;
      var key = new StringBuilder(33); // CCH_RM_SESSION_KEY + 1
      if (RmStartSession(out session, 0, key) != 0) return "[]";
      try {
        // the Restart Manager refuses paths of MAX_PATH or more (plain or \\?\: error 29): those go by their 8.3 form
        // when the volume has one short enough, else they are left out
        var files = new List<string>();
        foreach (string p in paths) {
          if (p.Length < 260) { files.Add(p); continue; }
          var sb = new StringBuilder(1024);
          uint n = GetShortPathNameW(Listing.LongPath(p), sb, (uint)sb.Capacity);
          if (n > 0 && n < sb.Capacity) {
            string plain = Listing.StripLongPrefix(sb.ToString());
            if (plain.Length < 260) files.Add(plain);
          }
        }
        if (files.Count == 0) return "[]";
        if (RmRegisterResources(session, (uint)files.Count, files.ToArray(), 0, IntPtr.Zero, 0, null) != 0) return "[]";
        RM_PROCESS_INFO[] info = null;
        uint count = 0;
        int rc = ERROR_MORE_DATA;
        // the list can grow between the two calls: ask again a couple of times
        for (int tries = 0; tries < 4 && rc == ERROR_MORE_DATA; tries++) {
          uint needed, reasons = 0;
          count = info == null ? 0 : (uint)info.Length;
          rc = RmGetList(session, out needed, ref count, info, ref reasons);
          if (rc == ERROR_MORE_DATA) info = new RM_PROCESS_INFO[needed + 4];
        }
        if (rc != 0 || info == null) return "[]";
        var seen = new HashSet<int>();
        for (int i = 0; i < count && items.Count < Max; i++) {
          int pid = info[i].Process.dwProcessId;
          if (!seen.Add(pid)) continue;
          // the name is the program's file description, and a program built without one has " " there (csc writes a
          // blank FileDescription when no AssemblyTitle is set): the exe's own name then says more
          string app = info[i].strAppName;
          if (string.IsNullOrWhiteSpace(app)) app = ExeName(pid);
          else app = app.Trim();
          items.Add(J.Obj("app", J.Q(app ?? ""), "pid", pid.ToString()));
        }
      } catch (Exception e) {
        Program.Log("whoLocks: " + e.Message);
        return "[]";
      } finally {
        RmEndSession(session);
      }
      return J.Arr(items);
    }

    static string ExeName(int pid) {
      IntPtr h = OpenProcess(0x1000 /*PROCESS_QUERY_LIMITED_INFORMATION*/, false, pid);
      if (h != IntPtr.Zero) {
        try {
          var sb = new StringBuilder(1024);
          uint size = (uint)sb.Capacity;
          if (QueryFullProcessImageNameW(h, 0, sb, ref size)) return System.IO.Path.GetFileName(sb.ToString());
        } catch { } finally {
          CloseHandle(h);
        }
      }
      try { return System.Diagnostics.Process.GetProcessById(pid).ProcessName + ".exe"; } catch { return null; }
    }
  }
}
