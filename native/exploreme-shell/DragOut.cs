// 外へのドラッグ (R5, the user's choice 2026-10-21): the selection dragged out as Explorer drags it — the shell's own data
// object and drop source (SHDoDragDrop), so a drop on a folder of the same drive is a move there, as Explorer's own drag
// is. Electron's drag offers copy and link only: dropped in Explorer, it copied even on one drive, and dropped back in
// the app it moved with the copy mark on. The place dropped on does the move itself (Explorer, or the app's own drop):
// nothing here deletes anything.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace ShellHost {
  static class DragOut {
    static readonly Guid IID_IShellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
    static readonly Guid IID_IDataObject = new Guid("0000010E-0000-0000-C000-000000000046");
    const uint DROPEFFECT_COPY = 1, DROPEFFECT_MOVE = 2, DROPEFFECT_LINK = 4;

    [DllImport("shell32.dll")] static extern int SHDoDragDrop(IntPtr hwnd, IntPtr pdata, IntPtr pdsrc, uint dwEffect, out uint pdwEffect);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);

    /// <summary>
    /// {effect: "copy" | "move" | "link" | "none"} once the drag is over. {cancelled: true} when no mouse button is down
    /// any more (the press ended before the drag could start: nothing is dropped where the pointer happens to be).
    /// Items of one folder only (EINVAL else: the app drags them its old way). `owner`: the app's window, whose thread's
    /// input state is shared while the drag runs.
    /// </summary>
    public static string Run(List<string> paths, IntPtr owner) {
      if (paths.Count == 0) throw new HostError("EINVAL", "no paths");
      string parent = Listing.ParentDir(paths[0]);
      foreach (var p in paths)
        if (!string.Equals(Listing.ParentDir(p), parent, StringComparison.OrdinalIgnoreCase)) throw new HostError("EINVAL", "items of several folders");
      if ((GetAsyncKeyState(0x01) & 0x8000) == 0 && (GetAsyncKeyState(0x02) & 0x8000) == 0) return "{\"cancelled\":true}";
      var toFree = new List<IntPtr>();
      object parentObj = null, dobj = null;
      IntPtr unk = IntPtr.Zero, pdo = IntPtr.Zero;
      uint me = Win.GetCurrentThreadId();
      uint them = owner != IntPtr.Zero ? Win.GetWindowThreadProcessId(owner, IntPtr.Zero) : 0;
      bool attached = false;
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
            int hr0 = Win.SHBindToParent(pidl, ref g, out parentObj, out last);
            if (hr0 != 0) throw new HostError("EFAIL", "SHBindToParent 0x" + hr0.ToString("x"));
          }
          kids[i] = Win.ILFindLastID(pidl);
        }
        Guid gd = IID_IDataObject;
        ((IShellFolder)parentObj).GetUIObjectOf(IntPtr.Zero, (uint)kids.Length, kids, ref gd, IntPtr.Zero, out dobj);
        // an IDataObject* for SHDoDragDrop, asked of the object (as ShellOps.Properties does for its sheet)
        unk = Marshal.GetIUnknownForObject(dobj);
        Guid iid = IID_IDataObject;
        int qi = Marshal.QueryInterface(unk, ref iid, out pdo);
        if (qi != 0 || pdo == IntPtr.Zero) throw new HostError("EFAIL", "no IDataObject 0x" + qi.ToString("x"));
        // the app's thread's input state shared while the drag runs: the default drop source reads the buttons of this
        // thread's, which saw no press (a guess, to be measured)
        attached = them != 0 && them != me && Win.AttachThreadInput(me, them, true);
        uint effect;
        int hr = SHDoDragDrop(Program.MenuWindow != null ? Program.MenuWindow.Handle : IntPtr.Zero, pdo, IntPtr.Zero, DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK, out effect);
        // DRAGDROP_S_DROP 0x40100, DRAGDROP_S_CANCEL 0x40101
        if (hr != 0x40100 && hr != 0x40101 && hr != 0) throw new HostError("EFAIL", "SHDoDragDrop 0x" + hr.ToString("x"));
        string what = hr == 0x40101 ? "none" : (effect & DROPEFFECT_MOVE) != 0 ? "move" : (effect & DROPEFFECT_COPY) != 0 ? "copy" : (effect & DROPEFFECT_LINK) != 0 ? "link" : "none";
        return J.Obj("effect", J.Q(what));
      } finally {
        if (attached) Win.AttachThreadInput(me, them, false);
        if (pdo != IntPtr.Zero) Marshal.Release(pdo);
        if (unk != IntPtr.Zero) Marshal.Release(unk);
        if (dobj != null) Marshal.ReleaseComObject(dobj);
        if (parentObj != null) Marshal.ReleaseComObject(parentObj);
        foreach (var p in toFree) Win.CoTaskMemFree(p);
      }
    }
  }
}
