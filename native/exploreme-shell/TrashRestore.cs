// Undo of a delete to the recycle bin: find the items in the bin by their original path and let Windows restore them
// (the bin's own 「元に戻す」 verb, "undelete"), so the bin's list and icon stay in step as if done in Explorer. The
// recycle bin page's 完全に削除 finds them the same way and deletes the bin's own pair of files (its "delete" verb, run
// with FLAG_NO_UI, never came back in a test run); ごみ箱を空にする is Windows' SHEmptyRecycleBin.
// Each item in a bin is a pair: $R<id><ext> (the file or folder itself) and $I<id><ext> (where it came from and when
// it was deleted). The shell's bin folder gives the $R path of each of its items; the $I next to it is read here.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace ShellHost {
  static class TrashRestore {
    /// <summary>Until: when the delete finished (NaN: not known)</summary>
    sealed class Want { public string Path; public double Since, Until; public Record Match; public string Status; }
    sealed class Record { public string RPath; public string Original; public double Deleted; public IntPtr Pidl; public bool Used; }

    static readonly Guid IID_IShellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
    static readonly Guid IID_IContextMenu = new Guid("000214E4-0000-0000-C000-000000000046");
    const int CSIDL_BITBUCKET = 0x000a;
    const int SHCONTF_FOLDERS = 0x20, SHCONTF_NONFOLDERS = 0x40, SHCONTF_INCLUDEHIDDEN = 0x80, SHCONTF_INCLUDESUPERHIDDEN = 0x10000;
    const uint SHGDN_FORPARSING = 0x8000;
    /// <summary>a bin item deleted this long before `since` (or after `until`) still counts (clocks, rounding)</summary>
    const double Slack = 5000;

    [DllImport("shell32.dll")] static extern int SHGetSpecialFolderLocation(IntPtr hwnd, int csidl, out IntPtr pidl);
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int StrRetToBufW(IntPtr strret, IntPtr pidl, StringBuilder buf, int cch);

    /// <summary>The items asked for ([{path, since, until?}]), one per path and delete — the same one asked twice is one —
    /// and `ofItem`: each item's, in the order asked (its status is that item's answer).</summary>
    static List<Want> Wanted(List<Args> items, out List<Want> ofItem) {
      var wants = new List<Want>();
      var byKey = new Dictionary<string, Want>(StringComparer.OrdinalIgnoreCase);
      ofItem = new List<Want>();
      foreach (var a in items) {
        string p = a.Str("path");
        double since = a.Num("since", 0);
        string k = Norm(p) + "|" + since;
        Want w;
        if (!byKey.TryGetValue(k, out w)) {
          w = new Want { Path = p, Since = since, Until = a.Num("until", double.NaN) };
          byKey[k] = w;
          wants.Add(w);
        }
        ofItem.Add(w);
      }
      return wants;
    }

    /// <summary>
    /// items: [{path, since, until?}] (ms since 1970: when the delete started, and when it finished) →
    /// {restored, missing, blocked, failed} (paths as asked), and `each`: every item's answer in the order asked. The
    /// paths alone could not tell two deletes of one path apart: one of them came back, and both were taken as back (R5).
    /// </summary>
    public static string Restore(List<Args> items, IntPtr owner) {
      List<Want> ofItem;
      var wants = Wanted(items, out ofItem);
      var restored = new List<string>();
      var missing = new List<string>();
      var blocked = new List<string>();
      var failed = new List<string>();
      if (wants.Count == 0) return Result(restored, missing, blocked, failed, ofItem);

      IShellFolder bin = null;
      var pidls = new List<IntPtr>();
      try {
        bin = BinFolder();
        var records = bin == null ? new List<Record>() : Records(bin, pidls, MinSince(wants) - Slack);
        // (one place, one item back: the same path deleted twice and asked for together — the first asked is put back,
        // the other is in the way of it, as of anything else there)
        var taking = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var w in wants) {
          Record best = null;
          string key = Norm(w.Path);
          foreach (var r in records) {
            if (r.Used || r.Deleted < w.Since - Slack || r.Deleted > w.Until + Slack) continue; // (NaN: no upper bound)
            if (!string.Equals(Norm(r.Original), key, StringComparison.OrdinalIgnoreCase)) continue;
            if (best == null || Closer(r, best, w.Since)) best = r;
          }
          if (best == null) { missing.Add(w.Path); w.Status = "missing"; continue; }
          // never over something already there (Windows would ask to replace it)
          if (Win.GetFileAttributesW(Listing.LongPath(w.Path)) != Win.INVALID_ATTRIBUTES || !taking.Add(key)) {
            blocked.Add(w.Path);
            w.Status = "blocked";
            continue;
          }
          best.Used = true;
          w.Match = best;
        }
        var toRestore = wants.FindAll(delegate (Want w) { return w.Match != null; });
        var kids = toRestore.ConvertAll(delegate (Want w) { return w.Match.Pidl; });
        if (toRestore.Count > 0) {
          string error = Undelete(bin, kids.ToArray(), owner);
          if (error != null) Program.Log("restoreTrash: " + error);
          // done when the bin's copy is gone and the item is back where it was (the verb runs synchronously: NOASYNC;
          // a short wait covers an implementation that does not)
          var until = DateTime.UtcNow.AddSeconds(3);
          while (true) {
            bool all = true;
            foreach (var w in toRestore) if (!Back(w)) { all = false; break; }
            if (all || DateTime.UtcNow > until) break;
            Thread.Sleep(50);
          }
          foreach (var w in toRestore) {
            w.Status = Back(w) ? "restored" : "failed";
            (w.Status == "restored" ? restored : failed).Add(w.Path);
          }
        }
      } finally {
        foreach (var p in pidls) Win.CoTaskMemFree(p);
        if (bin != null) Marshal.ReleaseComObject(bin);
      }
      return Result(restored, missing, blocked, failed, ofItem);
    }

    /// <summary>each item's answer, in the order asked (an item never reached says "failed")</summary>
    static string Each(List<Want> ofItem) {
      return J.Arr(ofItem.ConvertAll(delegate (Want w) { return J.Q(w.Status ?? "failed"); }));
    }

    /// <summary>
    /// Whether `r` matches a delete that started at `since` better than `best`: the one closest to it from above. The
    /// same path can go to the bin again later (the undo of a copy puts a same-named file there), and that later item
    /// is not the one being put back. One from the slack before `since` only when none is at or after it: the delete
    /// cannot have happened before it started (the slack is for clocks), and a file an overwrite replaced a moment
    /// earlier went to the bin under the same path.
    /// </summary>
    static bool Closer(Record r, Record best, double since) {
      bool after = r.Deleted >= since, bestAfter = best.Deleted >= since;
      if (after != bestAfter) return after;
      return after ? r.Deleted < best.Deleted : r.Deleted > best.Deleted;
    }

    static bool Back(Want w) {
      return Win.GetFileAttributesW(Listing.LongPath(w.Match.RPath)) == Win.INVALID_ATTRIBUTES &&
        Win.GetFileAttributesW(Listing.LongPath(w.Path)) != Win.INVALID_ATTRIBUTES;
    }

    static string Result(List<string> restored, List<string> missing, List<string> blocked, List<string> failed, List<Want> ofItem) {
      return J.Obj("restored", J.Arr(restored.ConvertAll(J.Q)), "missing", J.Arr(missing.ConvertAll(J.Q)),
        "blocked", J.Arr(blocked.ConvertAll(J.Q)), "failed", J.Arr(failed.ConvertAll(J.Q)), "each", Each(ofItem));
    }

    static double MinSince(List<Want> wants) {
      double m = double.MaxValue;
      foreach (var w in wants) m = Math.Min(m, w.Since);
      return m;
    }

    /// <summary>Paths compared as Windows does: case aside, no \\?\ prefix, no trailing separator.</summary>
    internal static string Norm(string p) {
      p = p.Replace('/', '\\');
      if (p.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) p = @"\\" + p.Substring(8);
      else if (p.StartsWith(@"\\?\")) p = p.Substring(4);
      if (p.Length > 3) p = p.TrimEnd('\\');
      return p;
    }

    static IShellFolder BinFolder() {
      IntPtr pidl;
      if (SHGetSpecialFolderLocation(IntPtr.Zero, CSIDL_BITBUCKET, out pidl) != 0 || pidl == IntPtr.Zero) return null;
      IShellFolder desk = null;
      try {
        Win.SHGetDesktopFolder(out desk);
        object f;
        Guid g = IID_IShellFolder;
        desk.BindToObject(pidl, IntPtr.Zero, ref g, out f);
        return (IShellFolder)f;
      } finally {
        Win.CoTaskMemFree(pidl);
        if (desk != null) Marshal.ReleaseComObject(desk);
      }
    }

    /// <summary>
    /// The bin's items deleted at `notBefore` or later, with where they came from. Only the $I records written since
    /// then are read (their file time is the delete), however full the bin is. Child PIDLs go into `pidls` (freed by
    /// the caller).
    /// </summary>
    static List<Record> Records(IShellFolder bin, List<IntPtr> pidls, double notBefore) {
      // the shell's view of the bin: $R path → its item
      var byPath = new Dictionary<string, IntPtr>(StringComparer.OrdinalIgnoreCase);
      IntPtr enumPtr;
      bin.EnumObjects(IntPtr.Zero, SHCONTF_FOLDERS | SHCONTF_NONFOLDERS | SHCONTF_INCLUDEHIDDEN | SHCONTF_INCLUDESUPERHIDDEN, out enumPtr);
      if (enumPtr != IntPtr.Zero) {
        var en = (IEnumIDList)Marshal.GetObjectForIUnknown(enumPtr);
        Marshal.Release(enumPtr);
        IntPtr strret = Marshal.AllocCoTaskMem(1024); // STRRET is 272 bytes on x64
        try {
          while (true) {
            IntPtr child;
            uint fetched;
            if (en.Next(1, out child, out fetched) != 0 || fetched == 0 || child == IntPtr.Zero) break;
            pidls.Add(child);
            try {
              bin.GetDisplayNameOf(child, SHGDN_FORPARSING, strret);
              var sb = new StringBuilder(1024);
              if (StrRetToBufW(strret, child, sb, sb.Capacity) == 0) byPath[sb.ToString()] = child;
            } catch { }
          }
        } finally {
          Marshal.FreeCoTaskMem(strret);
          Marshal.ReleaseComObject(en);
        }
      }
      // their $I records, one listing per bin folder (a drive's $Recycle.Bin\<SID>)
      var records = new List<Record>();
      var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      foreach (var rp in byPath.Keys) {
        string dir = Listing.ParentDir(rp);
        if (!string.IsNullOrEmpty(dir)) dirs.Add(dir);
      }
      foreach (var dir in dirs) {
        WIN32_FIND_DATAW fd;
        IntPtr h = Win.FindFirstFileExW(Listing.LongPath(dir + "\\$I*"), 1, out fd, 0, IntPtr.Zero, 0);
        if (h == new IntPtr(-1)) continue;
        try {
          do {
            if ((fd.dwFileAttributes & Win.FILE_ATTRIBUTE_DIRECTORY) != 0 || fd.cFileName.Length < 3) continue;
            if (FileMs(fd.ftLastWriteTime) < notBefore - 60000 && FileMs(fd.ftCreationTime) < notBefore - 60000) continue;
            string rPath = dir + "\\$R" + fd.cFileName.Substring(2);
            IntPtr pidl;
            if (!byPath.TryGetValue(rPath, out pidl)) continue;
            string original;
            double deleted;
            if (!ReadInfo(dir + "\\" + fd.cFileName, out original, out deleted) || deleted < notBefore) continue;
            records.Add(new Record { RPath = rPath, Original = original, Deleted = deleted, Pidl = pidl });
          } while (Win.FindNextFileW(h, out fd));
        } finally {
          Win.FindClose(h);
        }
      }
      return records;
    }

    static double FileMs(System.Runtime.InteropServices.ComTypes.FILETIME ft) {
      long v = ((long)(uint)ft.dwHighDateTime << 32) | (uint)ft.dwLowDateTime;
      return v <= 0 ? 0 : (v - 116444736000000000L) / 10000.0;
    }

    /// <summary>
    /// A $I file: version (8 bytes), size (8), deletion FILETIME (8), then the original path — version 1 (Vista–8.1)
    /// a fixed 260-character field, version 2 (Windows 10+) a character count (4) and that many characters.
    /// </summary>
    static bool ReadInfo(string iPath, out string original, out double deleted) {
      long size;
      return ReadInfo(iPath, out original, out deleted, out size);
    }
    /// <summary>…and `size`: the size of the item when it was deleted (a folder's, all it held).</summary>
    internal static bool ReadInfo(string iPath, out string original, out double deleted, out long size) {
      original = null;
      deleted = 0;
      size = 0;
      try {
        byte[] b;
        using (var fs = Win.OpenRead(iPath)) {
          if (fs.Length < 24 || fs.Length > 1 << 20) return false;
          b = new byte[(int)fs.Length];
          int got = 0;
          while (got < b.Length) { int n = fs.Read(b, got, b.Length - got); if (n <= 0) break; got += n; }
          if (got < b.Length) return false;
        }
        long version = BitConverter.ToInt64(b, 0);
        size = BitConverter.ToInt64(b, 8);
        long ft = BitConverter.ToInt64(b, 16);
        string p;
        if (version == 1) {
          if (b.Length < 24 + 2) return false;
          p = Encoding.Unicode.GetString(b, 24, Math.Min(520, b.Length - 24));
        } else if (version == 2) {
          if (b.Length < 28) return false;
          int chars = BitConverter.ToInt32(b, 24);
          if (chars <= 0 || 28 + (long)chars * 2 > b.Length) return false;
          p = Encoding.Unicode.GetString(b, 28, chars * 2);
        } else return false;
        int z = p.IndexOf('\0');
        if (z >= 0) p = p.Substring(0, z);
        if (p.Length == 0 || ft <= 0) return false;
        original = p;
        deleted = (ft - 116444736000000000L) / 10000.0;
        return true;
      } catch {
        return false;
      }
    }

    /// <summary>
    /// The recycle bin page's 完全に削除: items found as for a restore ([{path, since, until?}]), deleted from the bin with no
    /// question (the page asked) → {deleted, missing, failed} (paths as asked), and `each` (every item's, in order).
    /// </summary>
    public static string Purge(List<Args> items, IntPtr owner) {
      List<Want> ofItem;
      var wants = Wanted(items, out ofItem);
      var deleted = new List<string>();
      var missing = new List<string>();
      var failed = new List<string>();
      if (wants.Count > 0) {
        IShellFolder bin = null;
        var pidls = new List<IntPtr>();
        try {
          bin = BinFolder();
          var records = bin == null ? new List<Record>() : Records(bin, pidls, MinSince(wants) - Slack);
          foreach (var w in wants) {
            Record best = null;
            string key = Norm(w.Path);
            foreach (var r in records) {
              if (r.Used || r.Deleted < w.Since - Slack || r.Deleted > w.Until + Slack) continue;
              if (!string.Equals(Norm(r.Original), key, StringComparison.OrdinalIgnoreCase)) continue;
              if (best == null || Closer(r, best, w.Since)) best = r;
            }
            if (best == null) { missing.Add(w.Path); w.Status = "missing"; continue; }
            best.Used = true;
            w.Match = best;
          }
          // The bin's own pair of each, deleted here: the item ($R…) first, then its record ($I…) — kept while anything of
          // the item is left, so a part that would not go stays listed. Not the bin's "delete" verb: with FLAG_NO_UI it
          // still never came back in a test run (2026-10-12; Windows' own question waiting, most likely — not seen).
          foreach (var w in wants) {
            if (w.Match == null) continue;
            string r = w.Match.RPath;
            if (DeleteTree(r)) {
              string rDir = Listing.ParentDir(r);
              string rName = r.Substring(r.LastIndexOfAny(new[] { '\\', '/' }) + 1);
              if (!string.IsNullOrEmpty(rDir) && rName.Length >= 2)
                DeleteTree((rDir.EndsWith("\\") ? rDir : rDir + "\\") + "$I" + rName.Substring(2));
              deleted.Add(w.Path);
              w.Status = "deleted";
            } else failed.Add(w.Path);
          }
          if (deleted.Count > 0) SHUpdateRecycleBinIcon(); // full or empty, on the desktop and in Explorer
        } finally {
          foreach (var p in pidls) Win.CoTaskMemFree(p);
          if (bin != null) Marshal.ReleaseComObject(bin);
        }
      }
      return J.Obj("deleted", J.Arr(deleted.ConvertAll(J.Q)), "missing", J.Arr(missing.ConvertAll(J.Q)), "failed", J.Arr(failed.ConvertAll(J.Q)), "each", Each(ofItem));
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool RemoveDirectoryW(string path);
    [DllImport("shell32.dll")] static extern int SHUpdateRecycleBinIcon();

    /// <summary>
    /// A file, or a folder with all it holds (read-only ones too), deleted for good; a junction or a link inside is
    /// removed, not followed. True when nothing of it is left.
    /// </summary>
    static bool DeleteTree(string path) {
      string lp = Listing.LongPath(path);
      uint a = Win.GetFileAttributesW(lp);
      if (a == Win.INVALID_ATTRIBUTES) return true;
      if ((a & Win.FILE_ATTRIBUTE_READONLY) != 0) Win.SetFileAttributesW(lp, a & ~Win.FILE_ATTRIBUTE_READONLY);
      if ((a & Win.FILE_ATTRIBUTE_DIRECTORY) == 0) return Win.DeleteFileW(lp) || Win.GetFileAttributesW(lp) == Win.INVALID_ATTRIBUTES;
      if ((a & Win.FILE_ATTRIBUTE_REPARSE_POINT) == 0) {
        WIN32_FIND_DATAW fd;
        IntPtr h = Win.FindFirstFileExW(Listing.LongPath(path + "\\*"), 1, out fd, 0, IntPtr.Zero, 0);
        if (h != new IntPtr(-1)) {
          try {
            do {
              if (fd.cFileName == "." || fd.cFileName == "..") continue;
              DeleteTree(path + "\\" + fd.cFileName);
            } while (Win.FindNextFileW(h, out fd));
          } finally {
            Win.FindClose(h);
          }
        }
      }
      return RemoveDirectoryW(lp) || Win.GetFileAttributesW(lp) == Win.INVALID_ATTRIBUTES;
    }

    const uint SHERB_NOCONFIRMATION = 0x1;
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHEmptyRecycleBinW(IntPtr hwnd, string root, uint flags);

    /// <summary>
    /// ごみ箱を空にする: every drive's bin, with Windows' progress for a big one and no question (the page asked) →
    /// {ok, dryRun?, error?}. EXPLOREME_TRASH_DRYRUN=1 (the GUI tests): nothing is emptied, only said.
    /// </summary>
    public static string Empty(IntPtr owner) {
      if (Environment.GetEnvironmentVariable("EXPLOREME_TRASH_DRYRUN") == "1") {
        Program.Log("emptyTrash: dry run, nothing emptied");
        return J.Obj("ok", J.B(true), "dryRun", J.B(true));
      }
      int hr = SHEmptyRecycleBinW(owner, null, SHERB_NOCONFIRMATION);
      // E_UNEXPECTED (0x8000FFFF): the bin was empty already
      if (hr == 0 || hr == unchecked((int)0x8000FFFF)) return J.Obj("ok", J.B(true));
      return J.Obj("ok", J.B(false), "error", J.Q("0x" + hr.ToString("x8")));
    }

    /// <summary>The bin's own restore for these items, in one go (one progress window if it is slow). null when it ran.</summary>
    static string Undelete(IShellFolder bin, IntPtr[] kids, IntPtr owner) {
      object v;
      Guid gc = IID_IContextMenu;
      bin.GetUIObjectOf(owner, (uint)kids.Length, kids, ref gc, IntPtr.Zero, out v);
      var cm = (IContextMenu)v;
      IntPtr menu = Win.CreatePopupMenu();
      IntPtr verbA = Marshal.StringToHGlobalAnsi("undelete"), verbW = Marshal.StringToHGlobalUni("undelete");
      try {
        cm.QueryContextMenu(menu, 0, 1, 0x7FFF, 0 /*CMF_NORMAL*/);
        var ci = new CMINVOKECOMMANDINFOEX();
        ci.cbSize = Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
        // UNICODE | FLAG_NO_UI (no questions: a clash was ruled out above) | NOASYNC (return when it is done)
        ci.fMask = 0x4000 | 0x400 | 0x100;
        ci.hwnd = owner;
        ci.lpVerb = verbA;
        ci.lpVerbW = verbW;
        ci.nShow = 1;
        int hr = cm.InvokeCommand(ref ci);
        return hr == 0 ? null : "undelete 0x" + hr.ToString("x8");
      } finally {
        Marshal.FreeHGlobal(verbA);
        Marshal.FreeHGlobal(verbW);
        Win.DestroyMenu(menu);
        Marshal.ReleaseComObject(cm);
      }
    }
  }
}
