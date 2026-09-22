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
    static readonly Guid IID_IShellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
    static readonly Guid IID_IDataObject = new Guid("0000010E-0000-0000-C000-000000000046");

    /// <summary>
    /// One path: SHObjectProperties. Several (same folder): SHMultiFileProperties. The sheet is modeless and lives on
    /// in this resident process, so nothing has to be kept alive by polling.
    /// </summary>
    public static string Properties(List<string> paths) {
      if (paths.Count == 0) throw new HostError("EINVAL", "no paths");
      if (paths.Count == 1) {
        if (!Win.SHObjectProperties(IntPtr.Zero, 0x2 /*SHOP_FILEPATH*/, paths[0], null)) throw new HostError("EFAIL", "properties failed");
      } else {
        var toFree = new List<IntPtr>();
        try {
          var kids = new IntPtr[paths.Count];
          object parentObj = null;
          for (int i = 0; i < paths.Count; i++) {
            IntPtr pidl;
            uint o;
            if (Win.SHParseDisplayName(paths[i], IntPtr.Zero, out pidl, 0, out o) != 0) throw new HostError("ENOENT", "cannot resolve " + paths[i]);
            toFree.Add(pidl);
            if (i == 0) {
              IntPtr last;
              Guid g = IID_IShellFolder;
              Win.SHBindToParent(pidl, ref g, out parentObj, out last);
            }
            kids[i] = Win.ILFindLastID(pidl);
          }
          object dobj;
          Guid gd = IID_IDataObject;
          ((IShellFolder)parentObj).GetUIObjectOf(IntPtr.Zero, (uint)kids.Length, kids, ref gd, IntPtr.Zero, out dobj);
          int hr = Win.SHMultiFileProperties(dobj, 0);
          if (hr != 0) throw new HostError("EFAIL", "properties failed 0x" + hr.ToString("x"));
        } finally {
          foreach (var p in toFree) Win.CoTaskMemFree(p);
        }
      }
      BringOwnWindowForward();
      return "null";
    }

    /// <summary>The sheet belongs to this (background) process: pull it in front of the app once it appears.</summary>
    static void BringOwnWindowForward() {
      var pid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
      var t = new Thread(delegate () {
        for (int i = 0; i < 40; i++) {
          Thread.Sleep(50);
          IntPtr found = IntPtr.Zero;
          EnumWindows(delegate (IntPtr h, IntPtr l) {
            uint p;
            GetWindowThreadProcessId(h, out p);
            if (p == pid && IsWindowVisible(h) && h != Program.MenuWindow.Handle) { found = h; return false; }
            return true;
          }, IntPtr.Zero);
          if (found != IntPtr.Zero) {
            // the UI thread has a message queue, which borrowing the foreground thread's input needs
            IntPtr target = found;
            Program.Ui.BeginInvoke((MethodInvoker)delegate {
              if (!ShellMenu.ForceForeground(target)) Program.Log("could not bring the property sheet forward");
            });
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

    public static string ClipRead() {
      IDataObject d = null;
      for (int i = 0; i < 10 && d == null; i++) {
        try { d = Clipboard.GetDataObject(); } catch (ExternalException) { Thread.Sleep(50); }
      }
      if (d == null || !d.GetDataPresent(DataFormats.FileDrop)) return "{\"paths\":[],\"cut\":false}";
      var files = d.GetData(DataFormats.FileDrop) as string[];
      bool cut = false;
      if (d.GetDataPresent("Preferred DropEffect")) {
        var ms = d.GetData("Preferred DropEffect") as MemoryStream;
        if (ms != null && ms.Length >= 4) {
          var b = new byte[4];
          ms.Position = 0;
          ms.Read(b, 0, 4);
          cut = (b[0] & 2) != 0;
        }
      }
      var items = new List<string>();
      if (files != null) foreach (var f in files) items.Add(J.Q(f));
      return J.Obj("paths", J.Arr(items), "cut", J.B(cut));
    }

    // ---------- Open with ----------
    public static string OpenWith(string path) {
      var info = new OPENASINFO();
      info.pcszFile = path;
      info.oaifInFlags = 0x1 | 0x4; // OAIF_ALLOW_REGISTRATION | OAIF_EXEC
      int hr = Win.SHOpenWithDialog(IntPtr.Zero, ref info);
      if (hr != 0 && hr != unchecked((int)0x800704C7)) throw new HostError("EFAIL", "open with failed 0x" + hr.ToString("x"));
      return "null";
    }

    // ---------- recycle bin ----------
    /// <summary>
    /// One SHFileOperation for the whole selection (per-item IFileOperation calls are slow for many files).
    /// No confirmation (the app already asked) but a warning if something is too big for the bin.
    /// </summary>
    public static string Trash(List<string> paths) {
      if (paths.Count == 0) return "null";
      var sb = new StringBuilder();
      foreach (var p in paths) {
        if (p.Length >= 260) throw new HostError("ELONG", "path too long for SHFileOperation");
        sb.Append(p).Append('\0');
      }
      sb.Append('\0');
      IntPtr from = Marshal.StringToHGlobalUni(sb.ToString());
      try {
        var op = new SHFILEOPSTRUCT();
        op.wFunc = 3; // FO_DELETE
        op.pFrom = from;
        // ALLOWUNDO | NOCONFIRMATION | SILENT | NOERRORUI | WANTNUKEWARNING
        op.fFlags = (ushort)(0x40 | 0x10 | 0x4 | 0x400 | 0x4000);
        int rc = Win.SHFileOperationW(ref op);
        if (op.fAnyOperationsAborted) return "{\"aborted\":true}";
        // mostly Win32 codes (in use, access denied, …); 0x71+ are the legacy DE_* codes
        if (rc != 0) throw rc < 0x70 ? Listing.ErrorFor(rc, paths[0]) : new HostError("ETRASH", "ごみ箱に移動できませんでした (0x" + rc.ToString("x") + ")");
        return "null";
      } finally {
        Marshal.FreeHGlobal(from);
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
