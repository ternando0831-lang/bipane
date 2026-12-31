// このフォルダーで削除した項目: the recycle bin's items that came from one folder (or below it), read straight from the
// bin of that folder's drive for this user — $Recycle.Bin\<SID>\$I… (TrashRestore.ReadInfo: where it was, when it went,
// how big it was) — not through the shell's view of the bin, which walks every item of every drive (slow in a big bin).
// Whether an item was a folder is not in its $I record: the $R next to it (the item itself) says.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace ShellHost {
  static class TrashList {
    sealed class Item { public string Path; public double Deleted; public long Size; public bool IsDir; public string Bin; }

    /// <summary>[{path, deleted, size, isDir, bin}], newest first, at most `max`; [] for a drive with no bin of this
    /// user's. `bin`: the item itself in the bin ($R…), whose icon is its own (a shortcut's, a program's — by the path
    /// it came from, there is no file to ask: R5)</summary>
    public static string List(string folder, int max) {
      string key = TrashRestore.Norm(folder);
      if (key.Length < 3 || key[1] != ':' || key[2] != '\\') return "[]";
      string volRoot = key.Substring(0, 3);
      var vbuf = new System.Text.StringBuilder(1024);
      string target = key.Length >= 248 ? Listing.LongPath(key) : key;
      if (Win.GetVolumePathNameW(target, vbuf, (uint)vbuf.Capacity)) {
        string vr = Listing.StripLongPrefix(vbuf.ToString());
        if (vr.Length >= 3) volRoot = vr.EndsWith("\\") ? vr : vr + "\\";
      }
      string sid;
      using (var id = System.Security.Principal.WindowsIdentity.GetCurrent()) {
        if (id == null || id.User == null) return "[]";
        sid = id.User.Value;
      }
      string dir = volRoot + "$Recycle.Bin\\" + sid;
      string prefix = key.EndsWith("\\") ? key : key + "\\";
      // List the $R items first: an orphan $I whose $R is gone (a crash, a restore by another tool) is not an item
      // of the bin. Opening every orphan $I here made a bin with hundreds of leftovers slow on every page view.
      var present = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      WIN32_FIND_DATAW rfd;
      IntPtr rh = Win.FindFirstFileExW(Listing.LongPath(dir + "\\$R*"), 1, out rfd, 0, IntPtr.Zero, 0);
      if (rh == new IntPtr(-1)) return "[]";
      try {
        do {
          // include directories: a deleted folder's $R is a directory and must pair with its $I
          if (rfd.cFileName.Length > 2) present.Add(rfd.cFileName.Substring(2));
        } while (Win.FindNextFileW(rh, out rfd));
      } finally {
        Win.FindClose(rh);
      }
      if (present.Count == 0) return "[]";
      var found = new List<Item>();
      WIN32_FIND_DATAW fd;
      IntPtr h = Win.FindFirstFileExW(Listing.LongPath(dir + "\\$I*"), 1, out fd, 0, IntPtr.Zero, 0);
      if (h == new IntPtr(-1)) return "[]";
      try {
        do {
          if ((fd.dwFileAttributes & Win.FILE_ATTRIBUTE_DIRECTORY) != 0 || fd.cFileName.Length < 3) continue;
          string id = fd.cFileName.Substring(2);
          if (!present.Contains(id)) continue; // no $R next to it: its content is gone (restored, emptied, or orphaned)
          string original;
          double deleted;
          long size;
          if (!TrashRestore.ReadInfo(dir + "\\" + fd.cFileName, out original, out deleted, out size)) continue;
          string o = TrashRestore.Norm(original);
          if (o.Length <= prefix.Length || !o.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
          string bin = dir + "\\$R" + id;
          uint attrs = Win.GetFileAttributesW(Listing.LongPath(bin));
          if (attrs == Win.INVALID_ATTRIBUTES) continue; // its content is gone (restored, or the bin emptied part-way)
          found.Add(new Item { Path = original, Deleted = deleted, Size = size, IsDir = (attrs & Win.FILE_ATTRIBUTE_DIRECTORY) != 0, Bin = bin });
        } while (Win.FindNextFileW(h, out fd));
      } finally {
        Win.FindClose(h);
      }
      found.Sort(delegate (Item a, Item b) { return b.Deleted.CompareTo(a.Deleted); });
      if (max > 0 && found.Count > max) found.RemoveRange(max, found.Count - max);
      return J.Arr(found.ConvertAll(delegate (Item i) {
        return J.Obj("path", J.Q(i.Path), "deleted", J.N(Math.Floor(i.Deleted)), "size", J.N(i.Size), "isDir", J.B(i.IsDir), "bin", J.Q(i.Bin));
      }));
    }
  }
}
