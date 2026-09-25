// The real shell context menu (IContextMenu) for items or a folder background, shown from our own
// hidden window. Verbs the app implements itself (open a folder, rename, delete, paste, new folder)
// are handed back instead of being invoked, so they go through the app's undo / refresh / in-place editor.
// One verb can also be run without showing the menu (invokeVerb; a drive's eject: driveEject).
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace ShellHost {
  class MenuHost : NativeWindow {
    public IContextMenu2 Cm2;
    public IContextMenu3 Cm3;
    public MenuHost() {
      var cp = new CreateParams();
      cp.Caption = "Explore Me shell helper";
      cp.Style = unchecked((int)0x80000000); // WS_POPUP, never shown
      cp.ExStyle = 0x80; // WS_EX_TOOLWINDOW: never in the taskbar / Alt+Tab
      CreateHandle(cp);
    }
    protected override void WndProc(ref Message m) {
      int msg = m.Msg;
      // owner-drawn / lazily filled submenus (送る, 新規作成, Open with) need these forwarded
      if (msg == 0x117 || msg == 0x2B || msg == 0x2C || msg == 0x120) {
        try {
          if (Cm3 != null) {
            IntPtr res;
            if (Cm3.HandleMenuMsg2((uint)msg, m.WParam, m.LParam, out res) == 0) { m.Result = res; return; }
          } else if (Cm2 != null) {
            if (Cm2.HandleMenuMsg((uint)msg, m.WParam, m.LParam) == 0) { m.Result = IntPtr.Zero; return; }
          }
        } catch { }
      }
      base.WndProc(ref m);
    }
  }

  static class ShellMenu {
    static readonly Guid IID_IShellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
    static readonly Guid IID_IContextMenu = new Guid("000214E4-0000-0000-C000-000000000046");
    const uint FIRST = 1, LAST = 0x7FFF;
    const uint CMF_NORMAL = 0, CMF_EXPLORE = 0x4, CMF_CANRENAME = 0x10, CMF_EXTENDEDVERBS = 0x100;
    const uint TPM_RETURNCMD = 0x100, TPM_RIGHTBUTTON = 0x2;

    static bool dark;
    public static void SetDark(bool on) {
      dark = on;
      try {
        Win.SetPreferredAppMode(on ? 2 : 3); // ForceDark / ForceLight (uxtheme #135, Windows 10 1903+)
        Win.FlushMenuThemes();
      } catch { }
    }

    /// <summary>Parse paths into PIDLs; all items must live in the same folder (they come from one listing).</summary>
    static IContextMenu ItemsMenu(IntPtr owner, List<string> paths, List<IntPtr> toFree) {
      var kids = new IntPtr[paths.Count];
      object parentObj = null;
      for (int i = 0; i < paths.Count; i++) {
        IntPtr pidl;
        uint o;
        int hr = Win.SHParseDisplayName(paths[i], IntPtr.Zero, out pidl, 0, out o);
        if (hr != 0) throw new HostError("ENOENT", "cannot resolve " + paths[i]);
        toFree.Add(pidl);
        if (i == 0) {
          IntPtr last;
          Guid g = IID_IShellFolder;
          hr = Win.SHBindToParent(pidl, ref g, out parentObj, out last);
          if (hr != 0) throw new HostError("EFAIL", "SHBindToParent 0x" + hr.ToString("x"));
        }
        kids[i] = Win.ILFindLastID(pidl);
      }
      object v;
      Guid gc = IID_IContextMenu;
      ((IShellFolder)parentObj).GetUIObjectOf(owner, (uint)kids.Length, kids, ref gc, IntPtr.Zero, out v);
      return (IContextMenu)v;
    }

    static IContextMenu BackgroundMenu(IntPtr owner, string dir, List<IntPtr> toFree) {
      IntPtr pidl;
      uint o;
      int hr = Win.SHParseDisplayName(dir, IntPtr.Zero, out pidl, 0, out o);
      if (hr != 0) throw new HostError("ENOENT", "cannot resolve " + dir);
      toFree.Add(pidl);
      IShellFolder desk;
      Win.SHGetDesktopFolder(out desk);
      object f;
      Guid g = IID_IShellFolder;
      desk.BindToObject(pidl, IntPtr.Zero, ref g, out f);
      object v;
      Guid gc = IID_IContextMenu;
      ((IShellFolder)f).CreateViewObject(owner, ref gc, out v);
      return (IContextMenu)v;
    }

    static string Verb(IContextMenu cm, uint cmd) {
      try {
        var sb = new StringBuilder(260);
        if (cm.GetCommandString((UIntPtr)(cmd - FIRST), 4 /*GCS_VERBW*/, IntPtr.Zero, sb, sb.Capacity) == 0) return sb.ToString();
      } catch { }
      return "";
    }

    /// <summary>
    /// args: paths[] (items) or dir (background), x, y (screen px), extended (Shift), owner (app HWND for focus
    /// return), isDir (single folder item). Result: {none} | {verb, handled:false} (app should do it) | {verb, invoked:true}.
    /// </summary>
    public static string Show(Args a) {
      var host = Program.MenuWindow;
      bool bg = a.Has("dir");
      var paths = a.Strs("paths");
      int x = a.Int("x", 0), y = a.Int("y", 0);
      IntPtr owner = new IntPtr(Convert.ToInt64(a.StrOr("owner", "0")));
      bool folderItem = a.Bool("isDir");
      var toFree = new List<IntPtr>();
      IContextMenu cm = null;
      IntPtr menu = IntPtr.Zero;
      try {
        cm = bg ? BackgroundMenu(host.Handle, a.Str("dir"), toFree) : ItemsMenu(host.Handle, paths, toFree);
        host.Cm3 = cm as IContextMenu3;
        host.Cm2 = cm as IContextMenu2;
        menu = Win.CreatePopupMenu();
        uint flags = CMF_NORMAL | CMF_EXPLORE | (bg ? 0 : CMF_CANRENAME) | (a.Bool("extended") ? CMF_EXTENDEDVERBS : 0);
        cm.QueryContextMenu(menu, 0, FIRST, LAST, flags);

        ForceForeground(host.Handle);
        uint cmd = Win.TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, host.Handle, IntPtr.Zero);
        Win.PostMessageW(host.Handle, 0, IntPtr.Zero, IntPtr.Zero); // WM_NULL: lets the menu fully close
        if (cmd == 0) {
          GiveBackFocus(owner);
          return "{\"none\":true}";
        }
        string verb = Verb(cm, cmd).ToLowerInvariant();
        // things the app does better itself (undo journal, in-place rename, navigation instead of a new Explorer window)
        bool appVerb = verb == "rename" || verb == "delete" || verb == "paste" || verb == "newfolder" ||
          (folderItem && (verb == "open" || verb == "explore" || verb == "opennewwindow" || verb == "opennewtab"));
        if (appVerb) {
          GiveBackFocus(owner);
          return J.Obj("verb", J.Q(verb), "handled", "false");
        }
        var ci = new CMINVOKECOMMANDINFOEX();
        ci.cbSize = Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
        ci.fMask = 0x4000 /*UNICODE*/ | 0x20000000 /*PTINVOKE*/;
        if ((Control.ModifierKeys & Keys.Shift) != 0) ci.fMask |= 0x10000000;
        if ((Control.ModifierKeys & Keys.Control) != 0) ci.fMask |= 0x40000000;
        ci.hwnd = host.Handle;
        ci.lpVerb = new IntPtr(cmd - FIRST);
        ci.lpVerbW = new IntPtr(cmd - FIRST);
        ci.nShow = 1; // SW_SHOWNORMAL
        ci.ptInvoke.X = x;
        ci.ptInvoke.Y = y;
        if (bg) ci.lpDirectoryW = a.Str("dir");
        else if (paths.Count > 0) ci.lpDirectoryW = System.IO.Path.GetDirectoryName(paths[0]);
        int hr = cm.InvokeCommand(ref ci);
        // the command opened its own window (properties, a dialog) → leave it in front; otherwise back to the app
        IntPtr fg = Win.GetForegroundWindow();
        if (fg == IntPtr.Zero || fg == host.Handle) GiveBackFocus(owner);
        if (hr != 0 && hr != unchecked((int)0x800704C7) /*cancelled*/) return J.Obj("verb", J.Q(verb), "invoked", "true", "error", J.Q("0x" + hr.ToString("x")));
        return J.Obj("verb", J.Q(verb), "invoked", "true");
      } finally {
        host.Cm2 = null;
        host.Cm3 = null;
        if (menu != IntPtr.Zero) Win.DestroyMenu(menu);
        if (cm != null) Marshal.ReleaseComObject(cm);
        foreach (var p in toFree) Win.CoTaskMemFree(p);
      }
    }

    /// <summary>Invoke a canonical verb without showing the menu (e.g. "pintohome", "runas").</summary>
    public static string InvokeVerb(Args a) {
      var host = Program.MenuWindow;
      var toFree = new List<IntPtr>();
      IContextMenu cm = null;
      IntPtr menu = IntPtr.Zero;
      try {
        cm = ItemsMenu(host.Handle, a.Strs("paths"), toFree);
        menu = Win.CreatePopupMenu();
        cm.QueryContextMenu(menu, 0, FIRST, LAST, CMF_NORMAL);
        var ci = new CMINVOKECOMMANDINFOEX();
        ci.cbSize = Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
        ci.fMask = 0x4000;
        ci.hwnd = host.Handle;
        string verb = a.Str("verb");
        ci.lpVerb = Marshal.StringToHGlobalAnsi(verb);
        ci.lpVerbW = Marshal.StringToHGlobalUni(verb);
        ci.nShow = 1;
        try {
          int hr = cm.InvokeCommand(ref ci);
          if (hr != 0) throw new HostError("EFAIL", "verb " + verb + " failed 0x" + hr.ToString("x"));
        } finally {
          Marshal.FreeHGlobal(ci.lpVerb);
          Marshal.FreeHGlobal(ci.lpVerbW);
        }
        return "null";
      } finally {
        if (menu != IntPtr.Zero) Win.DestroyMenu(menu);
        if (cm != null) Marshal.ReleaseComObject(cm);
        foreach (var p in toFree) Win.CoTaskMemFree(p);
      }
    }

    /// <summary>
    /// 「取り出す」 for a drive, the way Explorer's own menu item does it: the drive's "eject" verb (a USB stick is made
    /// safe to remove, a disc tray opens, a mounted image is dismounted; Windows itself says when the device can be
    /// unplugged, or that it is in use). `path` must be a drive root ("E:\"). `probe`: only say whether the drive
    /// offers it, {eject: bool} (whether to show the button), running nothing. Otherwise null once the verb has run
    /// (runs on a thread of its own: NOASYNC waits for the device, and Windows may ask the user something);
    /// ENOTSUP when the drive has no such verb.
    /// </summary>
    public static string EjectDrive(string path, bool probe, IntPtr owner) {
      string root = DriveRoot(path);
      if (root == null) throw new HostError("EINVAL", "not a drive root: " + path);
      if ((Win.GetLogicalDrives() & (1u << (root[0] - 'A'))) == 0) throw new HostError("ENOENT", "no such drive: " + root);
      // the drive Windows runs from, whatever its menu offers (Windows To Go)
      if (string.Equals(root, System.IO.Path.GetPathRoot(Environment.SystemDirectory), StringComparison.OrdinalIgnoreCase)) {
        if (probe) return J.Obj("eject", "false");
        throw new HostError("EPERM", "the Windows drive: " + root);
      }
      var toFree = new List<IntPtr>();
      IContextMenu cm = null;
      IntPtr menu = IntPtr.Zero;
      try {
        cm = ItemsMenu(owner, new List<string> { root }, toFree);
        menu = Win.CreatePopupMenu();
        cm.QueryContextMenu(menu, 0, FIRST, LAST, CMF_NORMAL);
        // looked up in the menu rather than invoked by name: a drive without the verb must not get as far as a call
        uint cmd = FindVerb(cm, menu, "eject");
        if (probe) return J.Obj("eject", J.B(cmd != 0));
        if (cmd == 0) throw new HostError("ENOTSUP", "no eject for " + root);
        var ci = new CMINVOKECOMMANDINFOEX();
        ci.cbSize = Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
        ci.fMask = 0x4000 /*UNICODE*/ | 0x100 /*NOASYNC*/;
        ci.hwnd = owner; // "in use" and the like come up in front of the app
        ci.lpVerb = new IntPtr(cmd - FIRST);
        ci.lpVerbW = new IntPtr(cmd - FIRST);
        ci.nShow = 1;
        int hr = cm.InvokeCommand(ref ci);
        if (hr != 0 && hr != unchecked((int)0x800704C7) /*cancelled*/) throw new HostError("EFAIL", "eject failed 0x" + hr.ToString("x8"));
        return "null";
      } finally {
        if (menu != IntPtr.Zero) Win.DestroyMenu(menu);
        if (cm != null) Marshal.ReleaseComObject(cm);
        foreach (var p in toFree) Win.CoTaskMemFree(p);
      }
    }

    /// <summary>"E:", "E:\" or "E:/" → "E:\"; null for anything else (a folder, a share, a volume GUID path).</summary>
    static string DriveRoot(string p) {
      if (p == null || p.Length < 2 || p.Length > 3 || p[1] != ':') return null;
      char c = char.ToUpperInvariant(p[0]);
      if (c < 'A' || c > 'Z' || (p.Length == 3 && p[2] != '\\' && p[2] != '/')) return null;
      return c + ":\\";
    }

    /// <summary>The command id of the item with this canonical verb in a filled menu (0: none).</summary>
    static uint FindVerb(IContextMenu cm, IntPtr menu, string verb) {
      int n = Win.GetMenuItemCount(menu);
      for (int i = 0; i < n; i++) {
        var mii = new MENUITEMINFO();
        mii.cbSize = Marshal.SizeOf(typeof(MENUITEMINFO));
        mii.fMask = 0x2 /*MIIM_ID*/ | 0x4 /*MIIM_SUBMENU*/;
        if (!Win.GetMenuItemInfoW(menu, (uint)i, true, ref mii)) continue;
        if (mii.hSubMenu != IntPtr.Zero) {
          uint inner = FindVerb(cm, mii.hSubMenu, verb);
          if (inner != 0) return inner;
        } else if (mii.wID >= FIRST && mii.wID <= LAST && string.Equals(Verb(cm, mii.wID), verb, StringComparison.OrdinalIgnoreCase)) {
          return mii.wID;
        }
      }
      return 0;
    }

    /// <summary>
    /// Bring one of our windows to the front although this background process does not own the foreground
    /// (Windows refuses a plain SetForegroundWindow then): borrow the foreground thread's input state, and as a
    /// last resort ask for the Alt+Tab-style switch. Call on a thread with a message queue (the UI thread).
    /// A menu owned by a background window only closes on outside clicks if that window is foreground.
    /// </summary>
    public static bool ForceForeground(IntPtr h) {
      if (Win.SetForegroundWindow(h) && Win.GetForegroundWindow() == h) return true;
      IntPtr fg = Win.GetForegroundWindow();
      uint fgThread = Win.GetWindowThreadProcessId(fg, IntPtr.Zero), me = Win.GetCurrentThreadId();
      if (fgThread != 0 && fgThread != me && Win.AttachThreadInput(me, fgThread, true)) {
        try {
          Win.BringWindowToTop(h);
          Win.SetForegroundWindow(h);
        } finally {
          Win.AttachThreadInput(me, fgThread, false);
        }
        if (Win.GetForegroundWindow() == h) return true;
      }
      Win.SwitchToThisWindow(h, true);
      return Win.GetForegroundWindow() == h;
    }

    static void GiveBackFocus(IntPtr owner) {
      if (owner != IntPtr.Zero) Win.SetForegroundWindow(owner);
    }
  }
}
