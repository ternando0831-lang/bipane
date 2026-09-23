// Directory listing with one FindFirstFileEx pass: attributes, size and times come with each name,
// so there is no per-file stat and no attrib.exe.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace ShellHost {
  static class Listing {
    const int FindExInfoBasic = 1, FindExSearchNameMatch = 0, FIND_FIRST_EX_LARGE_FETCH = 2;
    static readonly IntPtr INVALID = new IntPtr(-1);

    /// <summary>`\\?\` form so paths longer than MAX_PATH work.</summary>
    public static string LongPath(string p) {
      if (p.StartsWith(@"\\?\")) return p;
      if (p.StartsWith(@"\\")) return @"\\?\UNC\" + p.Substring(2);
      return @"\\?\" + p;
    }

    static double Ms(System.Runtime.InteropServices.ComTypes.FILETIME ft) {
      long v = ((long)(uint)ft.dwHighDateTime << 32) | (uint)ft.dwLowDateTime;
      if (v <= 0) return 0;
      return Math.Floor((v - 116444736000000000L) / 10000.0);
    }

    public static HostError ErrorFor(int code, string path) {
      switch (code) {
        case 2: case 3: case 53: case 67: case 161: case 1203: return new HostError("ENOENT", "not found: " + path);
        case 5: case 1244: case 1326: return new HostError("EACCES", "access denied: " + path);
        case 21: return new HostError("ENOTREADY", "device not ready: " + path);
        case 32: return new HostError("EBUSY", "in use: " + path);
        case 267: return new HostError("ENOTDIR", "not a directory: " + path);
        case 1920: return new HostError("EACCES", "cannot access: " + path);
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
          double size = isDir ? 0 : ((double)fd.nFileSizeHigh * 4294967296.0 + fd.nFileSizeLow);
          uint tag = (fd.dwFileAttributes & Win.FILE_ATTRIBUTE_REPARSE_POINT) != 0 ? fd.dwReserved0 : 0;
          if (!first) sb.Append(',');
          first = false;
          sb.Append('[').Append(J.Q(name)).Append(',').Append(fd.dwFileAttributes).Append(',')
            .Append(J.N(size)).Append(',').Append(J.N(Ms(fd.ftLastWriteTime))).Append(',')
            .Append(J.N(Ms(fd.ftCreationTime))).Append(',').Append(tag).Append(']');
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
    /// (no disk access). The key "" is the folder type ("ファイル フォルダー").
    /// </summary>
    public static string TypeNames(List<string> exts) {
      var items = new List<string>();
      foreach (var ext in exts) {
        var fi = new SHFILEINFO();
        bool dir = ext.Length == 0;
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
    public static string List() {
      uint mask = Win.GetLogicalDrives();
      var items = new List<string>();
      for (int i = 0; i < 26; i++) {
        if ((mask & (1u << i)) == 0) continue;
        string root = ((char)('A' + i)) + ":\\";
        uint type = Win.GetDriveTypeW(root);
        string label = "", fs = "";
        double total = 0, free = 0;
        bool ready = false;
        // a dead network drive or an empty card reader can hang; give each drive a short budget
        var done = new System.Threading.ManualResetEvent(false);
        System.Threading.ThreadPool.QueueUserWorkItem(delegate {
          try {
            var nb = new StringBuilder(261);
            var fb = new StringBuilder(261);
            uint serial, maxc, flags;
            if (Win.GetVolumeInformationW(root, nb, nb.Capacity, out serial, out maxc, out flags, fb, fb.Capacity)) {
              label = nb.ToString();
              fs = fb.ToString();
              ready = true;
            }
            ulong a, t, f;
            if (Win.GetDiskFreeSpaceExW(root, out a, out t, out f)) { total = t; free = a; ready = true; }
          } catch { }
          done.Set();
        });
        done.WaitOne(type == 4 ? 1500 : 3000);
        string display = "";
        var fi = new SHFILEINFO();
        if (ready && Win.SHGetFileInfoW(root, 0, ref fi, (uint)Marshal.SizeOf(fi), 0x200 /*DISPLAYNAME*/) != IntPtr.Zero) display = fi.szDisplayName;
        items.Add(J.Obj("path", J.Q(root), "type", type.ToString(), "label", J.Q(label), "display", J.Q(display),
          "fs", J.Q(fs), "total", J.N(total), "free", J.N(free), "ready", J.B(ready)));
      }
      return J.Arr(items);
    }
  }
}
