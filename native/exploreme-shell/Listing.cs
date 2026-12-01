// Directory listing with one FindFirstFileEx pass: attributes, size and times come with each name,
// so there is no per-file stat and no attrib.exe.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace ShellHost {
  static class Listing {
    const int FindExInfoBasic = 1, FindExSearchNameMatch = 0, FIND_FIRST_EX_LARGE_FETCH = 2;
    static readonly System.Globalization.CultureInfo Inv = System.Globalization.CultureInfo.InvariantCulture;
    static readonly IntPtr INVALID = new IntPtr(-1);

    /// <summary>
    /// The folder `p` is in, as Path.GetDirectoryName answers — null for a drive's root and a share's (\\server\share)
    /// — without .NET Framework's MAX_PATH check: built as this exe is, GetDirectoryName threw PathTooLongException for a
    /// 291-character path (GetFileName and Combine did not; measured 2026-10-21). Rotating such a picture, or a command
    /// from Windows' menu on it, failed with .NET's words (R5).
    /// </summary>
    public static string ParentDir(string p) {
      if (string.IsNullOrEmpty(p)) return null;
      string s = p.Replace('/', '\\');
      // strip trailing separator except drive roots (C:\ and \\?\C:\)
      while (s.Length > 1 && s.EndsWith("\\")) {
        if (s.Length == 3 && s[1] == ':') break;
        if (s.Length == 7 && s.StartsWith(@"\\?\") && s[5] == ':') break;
        s = s.Substring(0, s.Length - 1);
      }
      // \\?\C:\... (extended local path)
      if (s.StartsWith(@"\\?\") && !s.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) {
        if (s.Length >= 7 && s[5] == ':' && s[6] == '\\') {
          if (s.Length == 7) return null; // \\?\C:\ has no parent
          int idx = s.LastIndexOf('\\');
          if (idx <= 6) return s.Substring(0, 7); // \\?\C:\foo -> \\?\C:\
          return s.Substring(0, idx);
        }
        return null;
      }
      // \\?\UNC\server\share\... (extended UNC path)
      if (s.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) {
        int server = s.IndexOf('\\', 8);
        int share = server < 0 ? -1 : s.IndexOf('\\', server + 1);
        int idx = s.LastIndexOf('\\');
        if (share < 0 || idx < share) return null;
        return s.Substring(0, idx);
      }
      int i = s.LastIndexOf('\\');
      if (s.StartsWith(@"\\")) {
        int server = s.IndexOf('\\', 2);
        int share = server < 0 ? -1 : s.IndexOf('\\', server + 1);
        if (share < 0 || i < share) return null;
        return s.Substring(0, i);
      }
      if (i < 0) return null;
      if (i == 2 && s[1] == ':') return s.Length > 3 ? s.Substring(0, 3) : null; // C:\x → C:\ ; C:\ → none
      return s.Substring(0, i);
    }

    /// <summary>`\\?\` form so paths longer than MAX_PATH work.</summary>
    public static string LongPath(string p) {
      if (string.IsNullOrEmpty(p)) return p;
      string s = p.Replace('/', '\\');
      if (s.StartsWith(@"\\?\") || s.StartsWith(@"\\.\")) return s;
      if (s.StartsWith(@"\\")) return @"\\?\UNC\" + s.Substring(2);
      return @"\\?\" + s;
    }

    /// <summary>Strip `\\?\` / `\\?\UNC\` prefix for APIs that refuse extended-length prefixes (e.g. GetDriveTypeW, Restart Manager).</summary>
    public static string StripLongPrefix(string p) {
      if (string.IsNullOrEmpty(p)) return p;
      if (p.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + p.Substring(8);
      if (p.StartsWith(@"\\?\")) return p.Substring(4);
      return p;
    }

    /// <summary>A FILETIME as whole milliseconds since 1970 (written as an integer: a big listing spent much of its
    /// time formatting these as doubles).</summary>
    static long Ms(System.Runtime.InteropServices.ComTypes.FILETIME ft) {
      long v = ((long)(uint)ft.dwHighDateTime << 32) | (uint)ft.dwLowDateTime;
      if (v <= 0) return 0;
      return (long)Math.Floor((v - 116444736000000000L) / 10000.0);
    }

    public static HostError ErrorFor(int code, string path) {
      switch (code) {
        case 2: case 3: case 161: return new HostError("ENOENT", "not found: " + path);
        // the network path / share was not reached: said as such, not as a path that is not there (B3, 2026-10-09).
        // 53 also comes at once, from Windows' memory of a server that did not answer a moment ago
        case 53: case 1203: return new HostError("ENETPATH", "network path not found: " + path);
        case 67: return new HostError("ENETNAME", "network name not found: " + path);
        case 5: case 1244: case 1326: return new HostError("EACCES", "access denied: " + path);
        case 21: return new HostError("ENOTREADY", "device not ready: " + path);
        case 32: case 33: return new HostError("EBUSY", "in use: " + path); // sharing / lock violation
        case 267: return new HostError("ENOTDIR", "not a directory: " + path);
        case 1920: return new HostError("EACCES", "cannot access: " + path);
        case 80: case 183: return new HostError("EEXIST", "already exists: " + path);
        case 39: case 112: return new HostError("ENOSPC", "disk full: " + path);
        case 17: return new HostError("EXDEV", "not the same device: " + path);
        case 123: return new HostError("EINVAL", "invalid name: " + path);
        case 145: return new HostError("ENOTEMPTY", "not empty: " + path);
        case 1223: case 1235: return new HostError("ECANCELED", "cancelled: " + path);
        default: return new HostError("EWIN" + code, new System.ComponentModel.Win32Exception(code).Message);
      }
    }

    /// <summary>
    /// Entries as compact rows: [name, attributes, size, mtime(ms), ctime(ms), reparseTag].
    /// With dirsOnly only directories are returned (folder tree).
    /// </summary>
    public static string List(string dir, bool dirsOnly) {
      if (IsServerRoot(dir)) return Shares(dir.TrimEnd('\\'));
      string pattern = LongPath(dir.EndsWith("\\") ? dir + "*" : dir + "\\*");
      WIN32_FIND_DATAW fd;
      IntPtr h = Win.FindFirstFileExW(pattern, FindExInfoBasic, out fd, dirsOnly ? 1 : FindExSearchNameMatch, IntPtr.Zero, FIND_FIRST_EX_LARGE_FETCH);
      if (h == INVALID) {
        int err = Marshal.GetLastWin32Error();
        if (err == 18 || err == 2) {
          // ERROR_NO_MORE_FILES / FILE_NOT_FOUND on the pattern: an empty folder (check the folder itself exists)
          uint at = Win.GetFileAttributesW(LongPath(dir));
          if (at != 0xFFFFFFFF && (at & Win.FILE_ATTRIBUTE_DIRECTORY) != 0) return "{\"entries\":[]}";
          if (at != 0xFFFFFFFF) throw ErrorFor(267, dir);
        }
        throw ErrorFor(err, dir);
      }
      var sb = new StringBuilder(1 << 16);
      sb.Append("{\"entries\":[");
      bool first = true;
      int n = 0;
      try {
        do {
          string name = fd.cFileName;
          if (name == "." || name == "..") continue;
          bool isDir = (fd.dwFileAttributes & Win.FILE_ATTRIBUTE_DIRECTORY) != 0;
          if (dirsOnly && !isDir) continue;
          long size = isDir ? 0 : ((long)fd.nFileSizeHigh << 32) | fd.nFileSizeLow;
          uint tag = (fd.dwFileAttributes & Win.FILE_ATTRIBUTE_REPARSE_POINT) != 0 ? fd.dwReserved0 : 0;
          if (!first) sb.Append(',');
          first = false;
          sb.Append('[');
          J.QInto(sb, name);
          // (integers in the invariant culture: a minus sign of the user's locale would not be JSON)
          sb.Append(',').Append(fd.dwFileAttributes).Append(',').Append(size.ToString(Inv)).Append(',')
            .Append(Ms(fd.ftLastWriteTime).ToString(Inv)).Append(',').Append(Ms(fd.ftCreationTime).ToString(Inv)).Append(',').Append(tag).Append(']');
          n++;
        } while (Win.FindNextFileW(h, out fd));
        int last = Marshal.GetLastWin32Error();
        // stopped part-way (a network share dropped): half a listing would look like deleted items — report it
        if (last != 18 && last != 0) throw ErrorFor(last, dir);
      } finally {
        Win.FindClose(h);
      }
      sb.Append("]}");
      return sb.ToString();
    }

    /// <summary>`\\server` (no share): not a folder FindFirstFile can open.</summary>
    public static bool IsServerRoot(string p) {
      if (!p.StartsWith(@"\\") || p.StartsWith(@"\\?\") || p.StartsWith(@"\\.\")) return false;
      string rest = p.Substring(2).TrimEnd('\\');
      return rest.Length > 0 && rest.IndexOf('\\') < 0;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    class NETRESOURCE {
      public int dwScope, dwType, dwDisplayType, dwUsage;
      public string lpLocalName, lpRemoteName, lpComment, lpProvider;
    }
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    static extern int WNetOpenEnumW(int scope, int type, int usage, NETRESOURCE container, out IntPtr handle);
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    static extern int WNetEnumResourceW(IntPtr handle, ref int count, IntPtr buffer, ref int size);
    [DllImport("mpr.dll")] static extern int WNetCloseEnum(IntPtr handle);

    /// <summary>
    /// The disk shares of `\\server`, as folder rows — what Explorer shows there. Goes through the network providers,
    /// so SMB servers and `\\wsl.localhost` (its distributions) both work; hidden `$` shares are not listed.
    /// </summary>
    static string Shares(string server) {
      const int RESOURCE_GLOBALNET = 2, RESOURCETYPE_DISK = 1, RESOURCEUSAGE_CONTAINER = 2, RESOURCEDISPLAYTYPE_SERVER = 2;
      var container = new NETRESOURCE {
        dwScope = RESOURCE_GLOBALNET, dwType = RESOURCETYPE_DISK, dwDisplayType = RESOURCEDISPLAYTYPE_SERVER,
        dwUsage = RESOURCEUSAGE_CONTAINER, lpRemoteName = server
      };
      IntPtr h;
      int err = WNetOpenEnumW(RESOURCE_GLOBALNET, RESOURCETYPE_DISK, 0, container, out h);
      if (err != 0) throw ErrorFor(err, server);
      var sb = new StringBuilder("{\"entries\":[");
      bool first = true;
      int size = 64 * 1024;
      IntPtr buf = Marshal.AllocHGlobal(size);
      try {
        int itemSize = Marshal.SizeOf(typeof(NETRESOURCE));
        while (true) {
          int count = -1, got = size;
          err = WNetEnumResourceW(h, ref count, buf, ref got);
          if (err == 259) break; // ERROR_NO_MORE_ITEMS
          if (err == 234) { // ERROR_MORE_DATA: one entry larger than the buffer
            Marshal.FreeHGlobal(buf);
            size = Math.Max(got, size * 2);
            buf = Marshal.AllocHGlobal(size);
            continue;
          }
          if (err != 0) throw ErrorFor(err, server);
          for (int i = 0; i < count; i++) {
            var r = (NETRESOURCE)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + (long)i * itemSize), typeof(NETRESOURCE));
            if (r.dwType != RESOURCETYPE_DISK || string.IsNullOrEmpty(r.lpRemoteName)) continue;
            string name = r.lpRemoteName.TrimEnd('\\');
            name = name.Substring(name.LastIndexOf('\\') + 1);
            if (name.Length == 0) continue;
            if (!first) sb.Append(',');
            first = false;
            sb.Append('[').Append(J.Q(name)).Append(',').Append(Win.FILE_ATTRIBUTE_DIRECTORY).Append(",0,0,0,0]");
          }
        }
      } finally {
        Marshal.FreeHGlobal(buf);
        WNetCloseEnum(h);
      }
      sb.Append("]}");
      return sb.ToString();
    }

    /// <summary>
    /// Explorer's type names ("テキスト ドキュメント", "PNG ファイル") per extension, looked up by attributes only
    /// (no disk access). The key "" is a file without an extension ("ファイル"), "/" the folder type ("ファイル フォルダー",
    /// @shared/rows FOLDER_TYPE): folders were "" once, and a file without an extension showed the folders' name.
    /// </summary>
    public static string TypeNames(List<string> exts) {
      var items = new List<string>();
      foreach (var ext in exts) {
        var fi = new SHFILEINFO();
        bool dir = ext == "/";
        IntPtr ok = Win.SHGetFileInfoW(dir ? "folder" : "x" + ext, dir ? Win.FILE_ATTRIBUTE_DIRECTORY : Win.FILE_ATTRIBUTE_NORMAL, ref fi,
          (uint)Marshal.SizeOf(fi), 0x400 /*TYPENAME*/ | 0x10 /*USEFILEATTRIBUTES*/);
        if (ok != IntPtr.Zero && !string.IsNullOrEmpty(fi.szTypeName)) items.Add(J.Q(ext) + ":" + J.Q(fi.szTypeName));
      }
      return "{" + string.Join(",", items) + "}";
    }

    /// <summary>Attributes of individual paths (-1 when missing): cheap existence checks for many paths.</summary>
    public static string Attrs(List<string> paths) {
      var items = new List<string>(paths.Count);
      foreach (var p in paths) {
        uint at = Win.GetFileAttributesW(LongPath(p));
        items.Add(at == 0xFFFFFFFF ? "-1" : at.ToString());
      }
      return J.Arr(items);
    }
  }

  static class Drives {
    // Win32 / BitLocker error codes where a volume IS present and worth showing (unlike ERROR_NOT_READY on empty slots)
    const int ERROR_ACCESS_DENIED = 5;
    const int ERROR_NOT_READY = 21;
    const int ERROR_UNRECOGNIZED_VOLUME = 1005;
    const int FVE_E_LOCKED_VOLUME = unchecked((int)0x80310000);

    /// <summary>Immutable snapshot of one drive's probe result (swapped atomically by volatile reference to avoid races).</summary>
    sealed class ProbeResult {
      public readonly string Label, Fs;
      public readonly double Total, Free;
      public readonly bool Ready, Locked;
      public readonly int Err;
      public ProbeResult(string label, string fs, double total, double free, bool ready, bool locked, int err) {
        Label = label; Fs = fs; Total = total; Free = free; Ready = ready; Locked = locked; Err = err;
      }
    }

    /// <summary>Active probe per drive root: reused while a dead network drive is still timing out so repeated calls
    /// never pile up OS threads or ManualResetEvents.</summary>
    sealed class Probe {
      public readonly string Root;
      public readonly uint Type;
      public volatile ProbeResult Result;
      public volatile bool Finished;
      public readonly object WaitLock = new object();
      public Probe(string root, uint type) { Root = root; Type = type; }
    }

    static readonly object activeLock = new object();
    static readonly Dictionary<string, Probe> activeProbes = new Dictionary<string, Probe>(StringComparer.OrdinalIgnoreCase);

    static Probe StartOrReuse(string root, uint type) {
      lock (activeLock) {
        Probe existing;
        if (activeProbes.TryGetValue(root, out existing) && !existing.Finished && existing.Type == type) return existing;
        var p = new Probe(root, type);
        activeProbes[root] = p;
        var t = new System.Threading.Thread(delegate () {
          string label = "", fs = "";
          double total = 0, free = 0;
          bool ready = false, locked = false;
          int err = 0;
          try {
            var nb = new StringBuilder(261);
            var fb = new StringBuilder(261);
            uint serial, maxc, flags;
            if (Win.GetVolumeInformationW(p.Root, nb, nb.Capacity, out serial, out maxc, out flags, fb, fb.Capacity)) {
              label = nb.ToString();
              fs = fb.ToString();
              ready = true;
            } else {
              err = Marshal.GetLastWin32Error();
            }
            ulong a, tt, f;
            if (Win.GetDiskFreeSpaceExW(p.Root, out a, out tt, out f)) {
              total = tt;
              free = a;
              ready = true;
            } else if (err == 0) {
              err = Marshal.GetLastWin32Error();
            }
            if (!ready) {
              // FVE_E_LOCKED_VOLUME (BitLocker locked), ERROR_UNRECOGNIZED_VOLUME (RAW), ERROR_ACCESS_DENIED (ACL)
              if (err == FVE_E_LOCKED_VOLUME) locked = true;
            }
          } catch { }
          p.Result = new ProbeResult(label, fs, total, free, ready, locked, err);
          p.Finished = true;
          lock (p.WaitLock) System.Threading.Monitor.PulseAll(p.WaitLock);
          lock (activeLock) {
            Probe cur;
            if (activeProbes.TryGetValue(root, out cur) && cur == p) activeProbes.Remove(root);
          }
        });
        t.IsBackground = true;
        t.Name = "drive " + p.Root;
        t.Start();
        return p;
      }
    }

    public static string List() {
      uint mask = Win.GetLogicalDrives();
      var probes = new List<Probe>();
      // a dead network drive or an empty card reader can hang: each drive is asked on a thread of its own (not the
      // pool, which this call already runs on — a busy pool would time out every drive, local ones too), all at once,
      // and each gets a short budget counted from the start
      for (int i = 0; i < 26; i++) {
        if ((mask & (1u << i)) == 0) continue;
        string root = ((char)('A' + i)) + ":\\";
        uint type = Win.GetDriveTypeW(root);
        probes.Add(StartOrReuse(root, type));
      }
      var start = DateTime.UtcNow;
      var items = new List<string>();
      foreach (var p in probes) {
        int budget = p.Type == 4 ? 1500 : 3000;
        lock (p.WaitLock) {
          while (!p.Finished) {
            int left = budget - (int)(DateTime.UtcNow - start).TotalMilliseconds;
            if (left <= 0) break;
            System.Threading.Monitor.Wait(p.WaitLock, left);
          }
        }
        var r = p.Result;
        string label = r != null ? r.Label : "";
        string fs = r != null ? r.Fs : "";
        double total = r != null ? r.Total : 0;
        double free = r != null ? r.Free : 0;
        bool ready = r != null && r.Ready;
        bool locked = r != null && r.Locked;
        int err = r != null ? r.Err : 0;
        // Present but unformatted (RAW) or ACL-restricted volumes are not empty card readers (ERROR_NOT_READY)
        bool show = ready || p.Type == 4 || locked || err == ERROR_UNRECOGNIZED_VOLUME || err == ERROR_ACCESS_DENIED;
        items.Add(J.Obj("path", J.Q(p.Root), "type", p.Type.ToString(), "label", J.Q(label),
          "fs", J.Q(fs), "total", J.N(total), "free", J.N(free),
          "ready", J.B(ready), "locked", J.B(locked), "show", J.B(show), "err", err.ToString()));
      }
      return J.Arr(items);
    }

    /// <summary>The file system of the volume <paramref name="path"/> is on ("NTFS", "FAT32", "exFAT"…; "" when it
    /// cannot be told). A mounted folder or a share is asked about itself, not about the drive it sits under.</summary>
    public static string VolumeFs(string path) {
      var root = new StringBuilder(1024);
      string target = path != null && path.Length >= 248 ? Listing.LongPath(path) : path;
      if (!Win.GetVolumePathNameW(target, root, (uint)root.Capacity)) return J.Q("");
      var nb = new StringBuilder(261);
      var fb = new StringBuilder(261);
      uint serial, maxc, flags;
      if (!Win.GetVolumeInformationW(root.ToString(), nb, nb.Capacity, out serial, out maxc, out flags, fb, fb.Capacity)) return J.Q("");
      return J.Q(fb.ToString());
    }

    /// <summary>GetDriveType of the volume <paramref name="path"/> is on (3 = fixed: it has a recycle bin), asked of the
    /// volume itself: a USB stick mounted into a folder on C: is removable, not C:'s type. 0 when it cannot be told.</summary>
    public static string VolumeType(string path) {
      var root = new StringBuilder(1024);
      string target = path != null && path.Length >= 248 ? Listing.LongPath(path) : path;
      if (!Win.GetVolumePathNameW(target, root, (uint)root.Capacity)) return "0";
      string vol = Listing.StripLongPrefix(root.ToString());
      return Win.GetDriveTypeW(vol).ToString();
    }
  }
}
