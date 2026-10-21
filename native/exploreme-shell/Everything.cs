// Everything (voidtools) as a search source: when it is running, a name search over a whole drive answers in
// milliseconds from its database. Its IPC (everything_ipc.h in the Everything SDK): WM_COPYDATA with a QUERY2 to the
// window of class EVERYTHING_TASKBAR_NOTIFICATION; the results come back as WM_COPYDATA to a window of ours (here a
// message-only window on the UI thread, whose loop keeps running while a pool thread waits). Only paths are asked
// for — size, dates and attributes are read from the file system, so they are right whatever Everything indexes.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace ShellHost {
  static class Everything {
    const int WM_COPYDATA = 0x004A;
    const int WM_USER = 0x0400;
    const int IPC_IS_DB_LOADED = 401;
    const int IPC_GET_MAJOR_VERSION = 0;
    const int IPC_GET_MINOR_VERSION = 1;
    const int IPC_GET_REVISION = 2;
    const int IPC_GET_BUILD_NUMBER = 3;
    const int COPYDATA_QUERY2W = 18;
    const uint REQUEST_FULL_PATH_AND_FILE_NAME = 0x00000004;
    const uint SORT_NAME_ASCENDING = 1;
    const uint SMTO_ABORTIFHUNG = 0x0002;
    static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    [StructLayout(LayoutKind.Sequential)]
    struct COPYDATASTRUCT {
      public IntPtr dwData;
      public int cbData;
      public IntPtr lpData;
    }

    // FILETIME is two DWORDs: 4-byte packing, or the longs get padded to 8 and every field after the first shifts
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct WIN32_FILE_ATTRIBUTE_DATA {
      public uint dwFileAttributes;
      public long ftCreationTime;
      public long ftLastAccessTime;
      public long ftLastWriteTime;
      public uint nFileSizeHigh;
      public uint nFileSizeLow;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SendMessageTimeout(IntPtr hwnd, int msg, IntPtr wParam, ref COPYDATASTRUCT lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SendMessageTimeout(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool GetFileAttributesEx(string path, int level, out WIN32_FILE_ATTRIBUTE_DATA data);

    /// <summary>A search waiting for its answer, keyed by the reply id it asked Everything to put in dwData.</summary>
    sealed class Pending {
      public readonly ManualResetEvent Done = new ManualResetEvent(false);
      public byte[] Data;
    }
    static readonly Dictionary<uint, Pending> pending = new Dictionary<uint, Pending>();
    static int nextId = 0x45580000; // "EX" + a counter
    static ReplyWindow reply;
    static readonly object replyLock = new object();

    /// <summary>
    /// Receives the answers. It lives on a thread of its own with its own message loop: on the UI thread, a shell
    /// verb or extension that blocks without pumping would hold every answer (and Everything's sending thread).
    /// </summary>
    sealed class ReplyWindow : NativeWindow {
      public ReplyWindow() {
        var cp = new CreateParams();
        cp.Parent = new IntPtr(-3); // HWND_MESSAGE
        CreateHandle(cp);
      }
      protected override void WndProc(ref Message m) {
        if (m.Msg == WM_COPYDATA && m.LParam != IntPtr.Zero) {
          var cds = (COPYDATASTRUCT)Marshal.PtrToStructure(m.LParam, typeof(COPYDATASTRUCT));
          uint id = unchecked((uint)cds.dwData.ToInt64());
          // under the lock: the waiting side closes the event under it too (a late answer must not Set a closed one)
          lock (pending) {
            Pending p;
            if (pending.TryGetValue(id, out p) && p.Data == null) {
              var buf = new byte[Math.Max(0, cds.cbData)];
              if (buf.Length > 0) Marshal.Copy(cds.lpData, buf, 0, buf.Length);
              p.Data = buf;
              p.Done.Set();
              m.Result = new IntPtr(1);
              return;
            }
          }
        }
        base.WndProc(ref m);
      }
    }

    static ReplyWindow Reply() {
      lock (replyLock) {
        if (reply != null) return reply;
        var ready = new ManualResetEvent(false);
        var t = new Thread(delegate () {
          reply = new ReplyWindow();
          ready.Set();
          Application.Run(); // this thread's message loop, for the life of the process
        });
        t.IsBackground = true;
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        if (!ready.WaitOne(5000)) throw new HostError("EEVERYTHING", "reply window not created");
        return reply;
      }
    }

    static IntPtr FindEverything() {
      IntPtr h = FindWindow("EVERYTHING_TASKBAR_NOTIFICATION", null);
      if (h == IntPtr.Zero) h = FindWindow("EVERYTHING_TASKBAR_NOTIFICATION_(1.5a)", null); // the 1.5 alpha
      return h;
    }

    const long BLOCKED = -2;
    /// <summary>The answer to an IPC query; -1 when it did not answer, BLOCKED when Windows would not deliver the
    /// message (Everything runs as administrator and this process does not: UIPI).</summary>
    static long Ask(IntPtr h, int what) {
      IntPtr r;
      if (SendMessageTimeout(h, WM_USER, new IntPtr(what), IntPtr.Zero, SMTO_ABORTIFHUNG, 1000, out r) == IntPtr.Zero)
        return Marshal.GetLastWin32Error() == 5 ? BLOCKED : -1; // ERROR_ACCESS_DENIED
      return r.ToInt64();
    }

    /// <summary>{"status": "ready" | "loading" | "blocked" | "missing", "version": "1.4.1.1026"}</summary>
    public static string Status() {
      IntPtr h = FindEverything();
      if (h == IntPtr.Zero) return J.Obj("status", J.Q("missing"));
      long loaded = Ask(h, IPC_IS_DB_LOADED);
      if (loaded == BLOCKED) return J.Obj("status", J.Q("blocked"));
      if (loaded < 0) return J.Obj("status", J.Q("missing")); // not answering (hung): nothing to use
      string version = Ask(h, IPC_GET_MAJOR_VERSION) + "." + Ask(h, IPC_GET_MINOR_VERSION) + "." + Ask(h, IPC_GET_REVISION) + "." + Ask(h, IPC_GET_BUILD_NUMBER);
      return "{\"status\":" + J.Q(loaded > 0 ? "ready" : "loading") + ",\"version\":" + J.Q(version) + "}";
    }

    /// <summary>
    /// Items under `dir` whose name contains `q` (or matches it whole, with * ? wildcards), with what the folder walk
    /// would leave out removed: anything inside a hidden folder (unless `includeHidden`), a protected OS folder
    /// (hidden + system), a link / junction or a folder named in `skip`. Rows as IndexSearch: [path, attributes,
    /// size, mtime ms, ctime ms]; "truncated" when there were more matches than `max`. {"status":"missing"} (or
    /// "loading" / "blocked") when Everything is not there to ask.
    /// </summary>
    public static string Search(string dir, string q, int max, bool includeHidden, string[] skip) {
      q = q.Trim().Replace("\"", "");
      if (q.Length == 0) return "{\"status\":\"ready\",\"rows\":[]}";
      IntPtr h = FindEverything();
      if (h == IntPtr.Zero) return J.Obj("status", J.Q("missing"));
      long loaded = Ask(h, IPC_IS_DB_LOADED);
      if (loaded <= 0) return J.Obj("status", J.Q(loaded == BLOCKED ? "blocked" : loaded < 0 ? "missing" : "loading"));
      ReplyWindow rw = Reply();

      string root = dir.TrimEnd('\\') + "\\";
      bool wild = q.IndexOf('*') >= 0 || q.IndexOf('?') >= 0;
      // the folder as a path term, the query against names only: whole name with wildcards, part of it without
      string search = "path:\"" + root + "\" " + (wild ? "wfn:" : "nowfn:") + "\"" + q + "\"";
      max = Math.Max(1, Math.Min(max, 20000));
      // room for what the filter below takes out (a hidden folder's contents, the recycle bin…)
      uint ask = (uint)Math.Min(max * 2, 40000);

      uint id = unchecked((uint)Interlocked.Increment(ref nextId));
      var p = new Pending();
      lock (pending) pending[id] = p;
      try {
        byte[] text = Encoding.Unicode.GetBytes(search + "\0");
        byte[] body = new byte[28 + text.Length];
        Put(body, 0, unchecked((uint)rw.Handle.ToInt64()));    // reply_hwnd (a window handle fits in 32 bits)
        Put(body, 4, id);                                      // reply_copydata_message
        Put(body, 8, 0);                                       // search_flags: no case, no whole word, no path, no regex
        Put(body, 12, 0);                                      // offset
        Put(body, 16, ask);                                    // max_results
        Put(body, 20, REQUEST_FULL_PATH_AND_FILE_NAME);        // request_flags
        Put(body, 24, SORT_NAME_ASCENDING);                    // sort_type
        Buffer.BlockCopy(text, 0, body, 28, text.Length);
        IntPtr mem = Marshal.AllocHGlobal(body.Length);
        try {
          Marshal.Copy(body, 0, mem, body.Length);
          var cds = new COPYDATASTRUCT { dwData = new IntPtr(COPYDATA_QUERY2W), cbData = body.Length, lpData = mem };
          IntPtr ok;
          if (SendMessageTimeout(h, WM_COPYDATA, rw.Handle, ref cds, SMTO_ABORTIFHUNG, 3000, out ok) == IntPtr.Zero || ok == IntPtr.Zero)
            throw new HostError("EEVERYTHING", "Everything did not take the query");
        } finally {
          Marshal.FreeHGlobal(mem);
        }
        if (!p.Done.WaitOne(10000)) throw new HostError("ETIMEDOUT", "Everything did not answer");
        var skipSet = new HashSet<string>(skip ?? new string[0], StringComparer.OrdinalIgnoreCase);
        return Rows(p.Data, root, max, includeHidden, skipSet);
      } finally {
        lock (pending) {
          pending.Remove(id);
          p.Done.Close();
        }
      }
    }

    /// <summary>Whether the walk would go into `dir` (see Search). Answers are kept per search: hits share folders.
    /// (IndexSearch's answer is put through it too.)</summary>
    internal static bool Enterable(string dir, bool includeHidden, HashSet<string> skip, Dictionary<string, bool> seen) {
      bool ok;
      if (seen.TryGetValue(dir, out ok)) return ok;
      ok = !skip.Contains(System.IO.Path.GetFileName(dir));
      if (ok) {
        WIN32_FILE_ATTRIBUTE_DATA a;
        if (!GetFileAttributesEx(Listing.LongPath(dir), 0, out a)) ok = false;
        else {
          uint at = a.dwFileAttributes;
          bool hidden = (at & 0x2) != 0, system = (at & 0x4) != 0, link = (at & 0x400) != 0;
          ok = !link && !(hidden && system) && (includeHidden || !hidden);
        }
      }
      seen[dir] = ok;
      return ok;
    }

    static void Put(byte[] b, int at, uint v) {
      b[at] = (byte)v;
      b[at + 1] = (byte)(v >> 8);
      b[at + 2] = (byte)(v >> 16);
      b[at + 3] = (byte)(v >> 24);
    }
    static uint Get(byte[] b, int at) {
      return (uint)(b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24);
    }

    /// <summary>
    /// EVERYTHING_IPC_LIST2: totitems, numitems, offset, request_flags, sort_type, then numitems × (flags,
    /// data_offset); at data_offset (from the start of the list) the full path as a DWORD length in characters and
    /// the characters with a terminating null.
    /// </summary>
    static string Rows(byte[] d, string root, int max, bool includeHidden, HashSet<string> skip) {
      var sb = new StringBuilder("{\"status\":\"ready\",\"rows\":[");
      if (d == null || d.Length < 20) return sb.Append("]}").ToString();
      uint total = Get(d, 0);
      uint n = Get(d, 4);
      uint flags = Get(d, 12); // what the answer holds, in this order: name (1), path (2), full path (4), …
      bool first = true;
      int kept = 0;
      bool truncated = total > n; // Everything had more than it sent
      var seen = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
      for (uint i = 0; i < n; i++) {
        int item = 20 + (int)i * 8;
        if (item + 8 > d.Length) break;
        int at = (int)Get(d, item + 4);
        string name = null, parent = null, path = null;
        if ((flags & 1) != 0) name = Str(d, ref at);
        if ((flags & 2) != 0) parent = Str(d, ref at);
        if ((flags & 4) != 0) path = Str(d, ref at);
        if (path == null && name != null && parent != null) path = parent.TrimEnd('\\') + "\\" + name;
        if (string.IsNullOrEmpty(path)) continue;
        // the path term matches anywhere in the path: keep what is really under the folder
        if (!path.StartsWith(root, StringComparison.OrdinalIgnoreCase) || path.Length == root.Length) continue;
        // every folder between the root and the item must be one the walk would go into
        bool enter = true;
        for (int sep = path.IndexOf('\\', root.Length); sep > 0 && enter; sep = path.IndexOf('\\', sep + 1))
          enter = Enterable(path.Substring(0, sep), includeHidden, skip, seen);
        if (!enter) continue;
        WIN32_FILE_ATTRIBUTE_DATA a;
        if (!GetFileAttributesEx(Listing.LongPath(path), 0, out a)) continue; // gone since Everything saw it
        if (kept == max) {
          truncated = true;
          break;
        }
        kept++;
        double size = ((ulong)a.nFileSizeHigh << 32 | a.nFileSizeLow);
        if (!first) sb.Append(',');
        first = false;
        sb.Append('[').Append(J.Q(path)).Append(',').Append(a.dwFileAttributes).Append(',').Append(J.N(size)).Append(',')
          .Append(J.N(Ms(a.ftLastWriteTime))).Append(',').Append(J.N(Ms(a.ftCreationTime))).Append(']');
      }
      return sb.Append("],\"truncated\":").Append(truncated ? "true" : "false").Append('}').ToString();
    }

    /// <summary>A DWORD length in characters, the characters, a terminating null. Moves `at` past it; null when the
    /// data ends early.</summary>
    static string Str(byte[] d, ref int at) {
      if (at < 0 || at + 4 > d.Length) {
        at = -1;
        return null;
      }
      int len = (int)Get(d, at);
      if (len < 0 || at + 4 + (len + 1) * 2 > d.Length) {
        at = -1;
        return null;
      }
      string s = Encoding.Unicode.GetString(d, at + 4, len * 2);
      at += 4 + (len + 1) * 2;
      return s;
    }

    static double Ms(long filetime) {
      if (filetime <= 0) return 0;
      try {
        return (DateTime.FromFileTimeUtc(filetime) - Epoch).TotalMilliseconds;
      } catch {
        return 0;
      }
    }
  }
}
