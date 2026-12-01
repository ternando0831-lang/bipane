// Property sheets, the clipboard (shared with Explorer), Open with, and the recycle bin.
using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace ShellHost {
  static class ShellOps {
    [StructLayout(LayoutKind.Sequential)]
    struct SHELLSTATE { public uint Flags1; public uint Win95Unused; public uint Win95Unused2; public int lParamSort; public int iSortDirection; public uint Version; public uint NotUsed; public uint Flags2; }
    [DllImport("shell32.dll")] static extern void SHGetSetSettings(ref SHELLSTATE lpss, uint dwMask, bool bSet);
    const uint SSF_NOCONFIRMRECYCLE = 0x00008000;

    /// <summary>Explorer asks before it sends items to the recycle bin (the Recycle Bin's 「削除の確認メッセージを表示する」:
    /// SHELLSTATE.fNoConfirmRecycle, the first word's third bit, off). Windows' own default since Windows 8 is not to ask.
    /// 設定 → 操作 「ごみ箱へ移す前の確認」 follows it by default (2026-10-04, the user's choice).</summary>
    public static string ConfirmRecycle() {
      var s = new SHELLSTATE();
      SHGetSetSettings(ref s, SSF_NOCONFIRMRECYCLE, false);
      return (s.Flags1 & 4) != 0 ? "false" : "true";
    }

    static readonly Guid IID_IShellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
    static readonly Guid IID_IDataObject = new Guid("0000010E-0000-0000-C000-000000000046");

    /// <summary>
    /// One path: SHObjectProperties. Several (same folder): SHMultiFileProperties. The sheet is modeless and lives on
    /// in this resident process, so nothing has to be kept alive by polling.
    /// </summary>
    public static string Properties(List<string> paths) {
      if (paths.Count == 0) throw new HostError("EINVAL", "no paths");
      // the sheet to bring forward is the window that was not there before (an earlier sheet may still be open)
      var before = new HashSet<IntPtr>(OwnVisibleWindows(true));
      if (paths.Count == 1) {
        if (!Win.SHObjectProperties(IntPtr.Zero, 0x2 /*SHOP_FILEPATH*/, paths[0], null)) throw new HostError("EFAIL", "properties failed");
      } else {
        var toFree = new List<IntPtr>();
        object parentObj = null;
        try {
          var kids = new IntPtr[paths.Count];
          for (int i = 0; i < paths.Count; i++) {
            IntPtr pidl;
            uint o;
            if (Win.SHParseDisplayName(paths[i], IntPtr.Zero, out pidl, 0, out o) != 0) throw new HostError("ENOENT", "cannot resolve " + paths[i]);
            toFree.Add(pidl);
            if (i == 0) {
              IntPtr last;
              Guid g = IID_IShellFolder;
              int hrBind = Win.SHBindToParent(pidl, ref g, out parentObj, out last);
              if (hrBind != 0 || parentObj == null) throw new HostError("EFAIL", "SHBindToParent 0x" + hrBind.ToString("x"));
            }
            kids[i] = Win.ILFindLastID(pidl);
          }
          object dobj;
          Guid gd = IID_IDataObject;
          ((IShellFolder)parentObj).GetUIObjectOf(IntPtr.Zero, (uint)kids.Length, kids, ref gd, IntPtr.Zero, out dobj);
          // SHMultiFileProperties takes an IDataObject*: ask the object for that interface rather than handing over
          // whatever pointer the marshaler would pass for an `object` (its IUnknown)
          IntPtr unk = Marshal.GetIUnknownForObject(dobj), pdo = IntPtr.Zero;
          try {
            Guid iid = IID_IDataObject;
            int qi = Marshal.QueryInterface(unk, ref iid, out pdo);
            if (qi != 0 || pdo == IntPtr.Zero) throw new HostError("EFAIL", "no IDataObject 0x" + qi.ToString("x"));
            int hr = Win.SHMultiFileProperties(pdo, 0);
            if (hr != 0) throw new HostError("EFAIL", "properties failed 0x" + hr.ToString("x"));
          } finally {
            if (pdo != IntPtr.Zero) Marshal.Release(pdo);
            Marshal.Release(unk);
            Marshal.ReleaseComObject(dobj);
          }
        } finally {
          // (the parent folder let go too, as TrashRestore.BinFolder lets go of its own: it was left to the finalizer — R5)
          if (parentObj != null) Marshal.ReleaseComObject(parentObj);
          foreach (var p in toFree) Win.CoTaskMemFree(p);
        }
      }
      BringOwnWindowForward(before);
      return "null";
    }

    /// <summary>
    /// This process's visible top-level windows: property sheets, Open with, dialogs of shell verbs. Never the hidden
    /// helpers (the menu host, the UI marshalling control). `forSheet` also leaves out the share sheet's 1-pixel anchor
    /// and tool windows (what a property sheet is not); the exit after stdin closes counts the anchor (the files being
    /// shared live in this process until the sheet is done).
    /// </summary>
    public static List<IntPtr> OwnVisibleWindows(bool forSheet) {
      var pid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
      IntPtr menu = Program.MenuWindow != null ? Program.MenuWindow.Handle : IntPtr.Zero;
      IntPtr ui = Program.UiHandle;
      var anchor = ShareSheet.Current;
      IntPtr anchorHandle = anchor != null ? anchor.Handle : IntPtr.Zero;
      var list = new List<IntPtr>();
      EnumWindows(delegate (IntPtr h, IntPtr l) {
        uint p;
        GetWindowThreadProcessId(h, out p);
        if (p != pid || !IsWindowVisible(h) || h == menu || h == ui) return true;
        if (forSheet && (h == anchorHandle || (GetWindowLongPtrW(h, -20 /*GWL_EXSTYLE*/).ToInt64() & 0x80 /*WS_EX_TOOLWINDOW*/) != 0)) return true;
        list.Add(h);
        return true;
      }, IntPtr.Zero);
      return list;
    }

    /// <summary>The sheet belongs to this (background) process: pull it in front of the app once it appears.</summary>
    internal static void BringOwnWindowForward(HashSet<IntPtr> before) {
      var t = new Thread(delegate () {
        for (int i = 0; i < 40; i++) {
          Thread.Sleep(50);
          IntPtr found = IntPtr.Zero;
          foreach (var h in OwnVisibleWindows(true)) if (!before.Contains(h)) { found = h; break; }
          if (found != IntPtr.Zero) {
            // the UI thread has a message queue, which borrowing the foreground thread's input needs
            IntPtr target = found;
            try {
              Program.Ui.BeginInvoke((MethodInvoker)delegate {
                if (!ShellMenu.ForceForeground(target)) Program.Log("could not bring the property sheet forward");
              });
            } catch { }
            return;
          }
        }
      });
      t.IsBackground = true;
      t.Start();
    }

    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtrW(IntPtr h, int index);

    // ---------- clipboard ----------
    public static string ClipWrite(List<string> paths, bool cut) {
      var col = new StringCollection();
      foreach (var p in paths) col.Add(p);
      var data = new DataObject();
      data.SetFileDropList(col);
      // Preferred DropEffect: 2 = move (cut), 5 = copy | link (what Explorer writes for copy)
      data.SetData("Preferred DropEffect", new MemoryStream(new byte[] { (byte)(cut ? 2 : 5), 0, 0, 0 }));
      Clipboard.SetDataObject(data, true, 10, 50);
      return "null";
    }

    /// <summary>
    /// Files on the clipboard (CF_HDROP) and whether they were cut. Read with the Win32 calls directly: WinForms'
    /// FileDrop getter reads each name into a MAX_PATH buffer and returns anything longer cut to 259 characters
    /// (a deep node_modules path came back as its parent folder).
    /// </summary>
    public static string ClipRead() {
      bool open = false;
      for (int i = 0; i < 10 && !open; i++) {
        open = OpenClipboard(Program.Ui.Handle);
        if (!open) Thread.Sleep(50);
      }
      if (!open) return "{\"paths\":[],\"cut\":false}";
      var items = new List<string>();
      bool cut = false;
      try {
        IntPtr hdrop = GetClipboardData(15 /*CF_HDROP*/);
        if (hdrop != IntPtr.Zero) {
          uint n = DragQueryFileW(hdrop, 0xFFFFFFFF, null, 0);
          for (uint k = 0; k < n; k++) {
            uint len = DragQueryFileW(hdrop, k, null, 0);
            var sb = new StringBuilder((int)len + 1);
            if (DragQueryFileW(hdrop, k, sb, len + 1) > 0) items.Add(J.Q(sb.ToString()));
          }
        }
        IntPtr hEff = GetClipboardData(RegisterClipboardFormatW("Preferred DropEffect"));
        if (hEff != IntPtr.Zero) {
          IntPtr p = GlobalLock(hEff);
          if (p != IntPtr.Zero) {
            try { cut = (Marshal.ReadInt32(p) & 2) != 0; } finally { GlobalUnlock(hEff); }
          }
        }
      } finally {
        CloseClipboard();
      }
      return J.Obj("paths", J.Arr(items), "cut", J.B(cut));
    }

    /// <summary>
    /// The process is about to exit: whatever a shell menu put on the clipboard (its コピー / 切り取り hand over a
    /// data object that lives in this process) is rendered now, or it would vanish with us.
    /// </summary>
    public static void FlushClipboard() {
      try { OleFlushClipboard(); } catch { }
    }

    [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormatW(string name);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern uint DragQueryFileW(IntPtr hdrop, uint i, StringBuilder buf, uint cch);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
    [DllImport("ole32.dll")] static extern int OleFlushClipboard();

    // ---------- Open with ----------
    /// <param name="owner">the app's window: the dialog is owned by it, so it comes up in front of the app rather than
    /// behind it (this background process may not take the foreground on its own)</param>
    public static string OpenWith(string path, IntPtr owner) {
      var info = new OPENASINFO();
      info.pcszFile = path;
      info.oaifInFlags = 0x1 | 0x4; // OAIF_ALLOW_REGISTRATION | OAIF_EXEC
      int hr = Win.SHOpenWithDialog(owner, ref info);
      if (hr != 0 && hr != unchecked((int)0x800704C7)) throw new HostError("EFAIL", "open with failed 0x" + hr.ToString("x"));
      return "null";
    }

    /// <summary>
    /// A path SHFileOperation would take for another item: Windows drops a trailing dot or space from the last name
    /// ("x." is "x" to it: a rename of "x." renamed "x", measured 2026-10-07), and * ? are wildcards. The listing shows
    /// such names (\\?\); main reaches them with Node's calls instead (winpaths.ts shellMisreads).
    /// </summary>
    static void RefuseMisread(string p) {
      if (string.IsNullOrEmpty(p)) return;
      string s = p.Replace('/', '\\').TrimEnd('\\');
      if (s.Length == 0) return;
      // Windows also strips trailing dots on intermediate folders (matches src/main/winpaths.ts misreadFolder)
      string parent = Listing.ParentDir(s);
      if (!string.IsNullOrEmpty(parent)) {
        string[] segs = parent.Split('\\');
        for (int i = 1; i < segs.Length; i++) {
          string seg = segs[i];
          if (seg.Length > 1 && seg != ".." && seg.EndsWith("."))
            throw new HostError("EBADNAME", "a folder the shell reads as another: " + seg);
        }
      }
      string name = s.Substring(s.LastIndexOf('\\') + 1);
      if (name.Length == 0 || name == "." || name == "..") return;
      if (name.EndsWith(".") || name.EndsWith(" ") || name.IndexOfAny(new[] { '*', '?' }) >= 0)
        throw new HostError("EBADNAME", "a name the shell reads as another: " + name);
    }

    /// <summary>Legacy pre-Win32 DE_* codes from SHFileOperationW (0x71..0x88 excluding Win32 0x7B ERROR_INVALID_NAME,
    /// 0x402 DE_UNKNOWN, and >= 0x10000 ERRORONDEST); other non-zero values are Win32 error codes.</summary>
    static bool IsLegacyDeCode(int rc) {
      return (rc >= 0x71 && rc <= 0x88 && rc != 0x7B) || rc == 0x402 || rc >= 0x10000;
    }

    // ---------- recycle bin ----------
    /// <summary>
    /// One SHFileOperation for the whole selection (per-item IFileOperation calls are slow for many files).
    /// No confirmation (the app already asked) but a warning if something is too big for the bin. `silent`: nothing
    /// is ever shown, not that warning either (no owner window, no FOF_WANTNUKEWARNING), so an item too big for the bin
    /// is deleted outright — for the file an overwrite replaces: the user asked for it to be replaced, and a question
    /// about the recycle bin would come out of nowhere.
    /// </summary>
    public static string Trash(List<string> paths, IntPtr owner, bool silent) {
      if (paths.Count == 0) return "null";
      var sb = new StringBuilder();
      foreach (var p in paths) {
        if (p.Length >= 260) throw new HostError("ELONG", "path too long for SHFileOperation");
        RefuseMisread(p);
        sb.Append(p).Append('\0');
      }
      sb.Append('\0');
      IntPtr from = Marshal.StringToHGlobalUni(sb.ToString());
      try {
        var op = new SHFILEOPSTRUCT();
        op.hwnd = silent ? IntPtr.Zero : owner; // "too big for the recycle bin" asks in front of the app, not behind it
        op.wFunc = 3; // FO_DELETE
        op.pFrom = from;
        // ALLOWUNDO | NOCONFIRMATION | SILENT | NOERRORUI | WANTNUKEWARNING (not when silent)
        op.fFlags = (ushort)(0x40 | 0x10 | 0x4 | 0x400 | (silent ? 0 : 0x4000));
        int rc = Win.SHFileOperationW(ref op);
        if (op.fAnyOperationsAborted) return "{\"aborted\":true}";
        // mostly Win32 codes (in use, access denied, disk full 0x70, cancelled 0x4c7, …); only DE_* are legacy shell codes
        if (rc != 0) throw IsLegacyDeCode(rc) ? new HostError("ETRASH", "0x" + rc.ToString("x")) : Listing.ErrorFor(rc, paths[0]);
        return "null";
      } finally {
        Marshal.FreeHGlobal(from);
      }
    }

    /// <summary>
    /// Rename through the shell's own file operation (クイック アクセスと共有): a pin on the folder moves along with it and
    /// keeps its place — Node's rename leaves the pin at the old path, and no change notice sent afterwards moves it
    /// (measured 2026-09-27). Nothing is shown: the app has checked the new name, and says what went wrong itself.
    /// </summary>
    public static string Rename(string from, string to) {
      if (from.Length >= 260 || to.Length >= 260) throw new HostError("ELONG", "path too long for SHFileOperation");
      RefuseMisread(from);
      RefuseMisread(to);
      // onto a folder that is there, the shell merges the two without a word (measured): never (a change of case only
      // names the same folder)
      if (!string.Equals(from, to, StringComparison.OrdinalIgnoreCase) && (Directory.Exists(to) || File.Exists(to)))
        throw new HostError("EEXIST", "exists: " + to);
      IntPtr pFrom = Marshal.StringToHGlobalUni(from + "\0\0");
      IntPtr pTo = Marshal.StringToHGlobalUni(to + "\0\0");
      try {
        var op = new SHFILEOPSTRUCT();
        op.hwnd = IntPtr.Zero;
        op.wFunc = 4; // FO_RENAME
        op.pFrom = pFrom;
        op.pTo = pTo;
        // NOCONFIRMATION | SILENT | NOERRORUI | NOCONFIRMMKDIR
        op.fFlags = (ushort)(0x10 | 0x4 | 0x400 | 0x200);
        int rc = Win.SHFileOperationW(ref op);
        if (op.fAnyOperationsAborted) throw new HostError("ECANCELED", "rename aborted");
        if (rc != 0) throw IsLegacyDeCode(rc) ? new HostError("ERENAME", "0x" + rc.ToString("x")) : Listing.ErrorFor(rc, from);
        return "null";
      } finally {
        Marshal.FreeHGlobal(pFrom);
        Marshal.FreeHGlobal(pTo);
      }
    }

    /// <summary>
    /// Electron 33 drops the window's glass margins when it maximizes and never puts them back, so Mica comes out
    /// black while maximized and stays black after restoring. main calls this after a restore: extending the frame over
    /// the whole client area again brings Mica back (works from this process too).
    /// </summary>
    public static string ExtendFrame(IntPtr hwnd) {
      var m = new MARGINS { Left = -1, Right = -1, Top = -1, Bottom = -1 };
      int hr = Win.DwmExtendFrameIntoClientArea(hwnd, ref m);
      if (hr != 0) throw new HostError("EDWM", "DwmExtendFrameIntoClientArea 0x" + hr.ToString("x8"));
      return "null";
    }
  }
}
