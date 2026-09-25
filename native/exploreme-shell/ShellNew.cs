// Explorer's 「新規作成」 file types: HKCR\.ext\ShellNew or HKCR\.ext\<ProgID>\ShellNew with NullFile (an empty
// file), FileName (a copy of a template) or Data (these bytes), the first of these that is there. Types that only run
// a Command (Briefcase, the web documents of some cloud apps) and the ones the app offers itself (folder, shortcut) are
// left out.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace ShellHost {
  static class ShellNew {
    static readonly HashSet<string> Excluded = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      ".lnk", ".library-ms", ".contact", "Directory", "Folder"
    };
    const string CacheKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\Discardable\PostSetup\ShellNew";

    sealed class Template {
      public string Ext;
      /// <summary>"null" / "data" / "file"</summary>
      public string Kind;
      public byte[] Data;
      public string FileName;
      /// <summary>the new file's name Explorer gives it ("新規 テキスト ドキュメント"), "@dll,-id" or text</summary>
      public string ItemName;
      /// <summary>the menu's text when the type sets one (otherwise the type name is shown)</summary>
      public string MenuText;
    }

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int SHLoadIndirectString(string src, StringBuilder buf, int cch, IntPtr reserved);

    /// <summary>
    /// [{ext, name, itemName}] sorted by name. name: the menu's text (the type name, as Explorer shows it); itemName:
    /// the name Explorer gives the new file ("新規 テキスト ドキュメント"), null when the type has none.
    /// </summary>
    public static string List() {
      var found = new List<string[]>();
      var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      foreach (string ext in Candidates()) {
        if (!ext.StartsWith(".") || Excluded.Contains(ext) || !seen.Add(ext)) continue;
        Template t = Find(ext);
        if (t == null) continue;
        string name = Indirect(t.MenuText) ?? TypeName(t.Ext);
        if (!string.IsNullOrEmpty(name)) found.Add(new[] { ext, name, Indirect(t.ItemName) });
      }
      found.Sort(delegate (string[] a, string[] b) {
        int c = string.Compare(a[1], b[1], StringComparison.CurrentCultureIgnoreCase);
        return c != 0 ? c : string.CompareOrdinal(a[0], b[0]);
      });
      var items = new List<string>();
      foreach (var f in found) items.Add(J.Obj("ext", J.Q(f[0]), "name", J.Q(f[1]), "itemName", J.Q(f[2])));
      return J.Arr(items);
    }

    /// <summary>
    /// The list Explorer built for its menu (it keeps it in the user's hive and rebuilds it when types change), or,
    /// without it, every extension in HKCR.
    /// </summary>
    static IEnumerable<string> Candidates() {
      try {
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(CacheKey)) {
          var cached = k == null ? null : k.GetValue("Classes") as string[];
          if (cached != null && cached.Length > 0) return cached;
        }
      } catch { }
      var all = new List<string>();
      foreach (string n in Registry.ClassesRoot.GetSubKeyNames()) if (n.StartsWith(".")) all.Add(n);
      return all;
    }

    /// <summary>The first ShellNew key (under the ProgID, then the extension itself) that says how to make the file.</summary>
    static Template Find(string ext) {
      try {
        using (RegistryKey e = Registry.ClassesRoot.OpenSubKey(ext)) {
          if (e == null) return null;
          var names = new List<string>();
          string progId = e.GetValue("") as string;
          if (!string.IsNullOrEmpty(progId)) names.Add(progId + "\\ShellNew");
          names.Add("ShellNew");
          foreach (string n in names) {
            using (RegistryKey s = e.OpenSubKey(n)) {
              if (s == null) continue;
              var t = new Template { Ext = ext, ItemName = s.GetValue("ItemName") as string, MenuText = s.GetValue("MenuText") as string };
              var valueNames = new HashSet<string>(s.GetValueNames(), StringComparer.OrdinalIgnoreCase);
              // one key can carry several: the order Microsoft documents ("Extending the New Submenu": NullFile makes
              // Data and FileName ignored, and Data is ignored when FileName is there). An empty FileName names no
              // template: Data then, when there is one.
              string fileName = valueNames.Contains("FileName") ? s.GetValue("FileName") as string : null; // REG_EXPAND_SZ comes back expanded
              if (valueNames.Contains("NullFile")) t.Kind = "null";
              else if (!string.IsNullOrEmpty(fileName)) {
                t.FileName = fileName;
                t.Kind = "file";
              } else if (valueNames.Contains("Data")) {
                object v = s.GetValue("Data");
                if (v is byte[]) t.Data = (byte[])v;
                // a text value is written as text in the system's ANSI code page, without its terminating zero
                else if (v is string) t.Data = Encoding.Default.GetBytes((string)v);
                if (t.Data == null) continue;
                t.Kind = "data";
              } else continue; // Command / Handler only
              return t;
            }
          }
        }
      } catch { }
      return null;
    }

    /// <summary>A registry text that may be a resource reference ("@%SystemRoot%\system32\x.dll,-123"); null when empty.</summary>
    static string Indirect(string s) {
      if (string.IsNullOrEmpty(s)) return null;
      if (s.StartsWith("@")) {
        var sb = new StringBuilder(512);
        s = SHLoadIndirectString(Environment.ExpandEnvironmentVariables(s), sb, sb.Capacity, IntPtr.Zero) == 0 ? sb.ToString() : null;
      }
      return string.IsNullOrEmpty(s) ? null : s;
    }

    /// <summary>The type's name as Explorer's list and 「新規作成」 menu show it ("テキスト ドキュメント").</summary>
    static string TypeName(string ext) {
      var fi = new SHFILEINFO();
      if (Win.SHGetFileInfoW("x" + ext, Win.FILE_ATTRIBUTE_NORMAL, ref fi, (uint)Marshal.SizeOf(fi), 0x400 /*TYPENAME*/ | 0x10 /*USEFILEATTRIBUTES*/) != IntPtr.Zero)
        return fi.szTypeName;
      return null;
    }

    /// <summary>Make a new file of this type at `path` (which must not exist yet).</summary>
    public static string Create(string ext, string path) {
      if (!ext.StartsWith(".")) ext = "." + ext;
      Template t = Find(ext);
      if (t == null) throw new HostError("ENOENT", "no ShellNew entry for " + ext);
      string dst = Listing.LongPath(path.Replace('/', '\\'));
      if (Win.GetFileAttributesW(dst) != Win.INVALID_ATTRIBUTES) throw new HostError("EEXIST", "already exists: " + path);
      if (t.Kind == "file") {
        string src = TemplatePath(t.FileName);
        if (src == null) throw new HostError("ENOENT", "template not found: " + t.FileName);
        if (!CopyFileW(Listing.LongPath(src), dst, true)) throw Listing.ErrorFor(Marshal.GetLastWin32Error(), path);
        // a new document: not read-only / hidden like a template may be, and dated now (a copy keeps the template's date)
        uint at = Win.GetFileAttributesW(dst);
        if (at != Win.INVALID_ATTRIBUTES && (at & 0x7) != 0) {
          uint keep = at & (0x20 /*ARCHIVE*/ | 0x2000 /*NOT_CONTENT_INDEXED*/);
          Win.SetFileAttributesW(dst, keep == 0 ? Win.FILE_ATTRIBUTE_NORMAL : keep);
        }
        try {
          using (var h = Win.CreateFileW(dst, 0x100 /*FILE_WRITE_ATTRIBUTES*/, Win.FILE_SHARE_ALL, IntPtr.Zero, Win.OPEN_EXISTING, 0, IntPtr.Zero)) {
            if (!h.IsInvalid) {
              long now = DateTime.UtcNow.ToFileTimeUtc();
              SetFileTime(h, ref now, IntPtr.Zero, ref now);
            }
          }
        } catch { }
        return "null";
      }
      using (var h = Win.CreateFileW(dst, Win.GENERIC_WRITE, 0, IntPtr.Zero, Win.CREATE_NEW, Win.FILE_ATTRIBUTE_NORMAL, IntPtr.Zero)) {
        if (h.IsInvalid) throw Listing.ErrorFor(Marshal.GetLastWin32Error(), path);
        if (t.Kind == "data" && t.Data.Length > 0) {
          using (var fs = new FileStream(h, FileAccess.Write)) fs.Write(t.Data, 0, t.Data.Length);
        }
      }
      return "null";
    }

    /// <summary>An absolute FileName as it is; a bare one in the user's Templates, the shared Templates, then Windows\ShellNew.</summary>
    static string TemplatePath(string name) {
      try {
        string f = Environment.ExpandEnvironmentVariables(name);
        if (Path.IsPathRooted(f)) return Exists(f) ? f : null;
        var dirs = new[] {
          Environment.GetFolderPath(Environment.SpecialFolder.Templates),
          Environment.GetFolderPath(Environment.SpecialFolder.CommonTemplates),
          Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "ShellNew")
        };
        foreach (string d in dirs) {
          if (string.IsNullOrEmpty(d)) continue;
          string p = Path.Combine(d, f);
          if (Exists(p)) return p;
        }
      } catch { }
      return null;
    }

    static bool Exists(string p) {
      uint at = Win.GetFileAttributesW(Listing.LongPath(p));
      return at != Win.INVALID_ATTRIBUTES && (at & Win.FILE_ATTRIBUTE_DIRECTORY) == 0;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CopyFileW(string src, string dst, bool failIfExists);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetFileTime(Microsoft.Win32.SafeHandles.SafeFileHandle h, ref long created, IntPtr accessed, ref long written);
  }
}
