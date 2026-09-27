// Windows' Quick Access: the pinned folders of Explorer's navigation pane — and of every app's Open / Save dialogs.
// Read from the Frequent Places folder (its items come pinned ones first, in their order, then the frequent ones;
// System.Home.IsPinned tells them apart) and changed with the shell's own verbs, through Shell.Application as Files
// does it. Measured on Windows 11 (2026-09-27): "pintohome" on a folder pins it at the end — and on a folder already
// pinned it takes the pin OFF (a toggle): so it is only invoked after checking. "unpinfromhome" does nothing on the
// folder's own item; on the item in the Frequent Places folder it works (also for a folder that is gone).
// Shell.Application wants an STA: every op here runs on a thread of its own (Program.OnOwnSta). Every COM object is
// released before the op answers: Windows writes the pins to its file only when the objects go (held, nothing was
// written until the process ended — Explorer and the other apps went on without the change).
// A pinned folder renamed by Node keeps a pin on its old path; no change notice sent afterwards (SHCNE_RENAMEFOLDER
// with paths, simple or full ID lists) moves it. The shell's own rename does (ShellOps.Rename).
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

namespace ShellHost {
  static class QuickAccess {
    const string FrequentPlaces = "shell:::{3936e9e4-d92c-4eee-a85a-bc16d5ea0819}";
    /// <summary>shell special folder: This PC (a drive root is an item of it)</summary>
    const int ssfDRIVES = 17;

    /// <summary>The COM objects one op made, released together at its end.</summary>
    sealed class Com : IDisposable {
      readonly List<object> held = new List<object>();
      public object Keep(object o) {
        if (o != null && Marshal.IsComObject(o)) held.Add(o);
        return o;
      }
      public object Shell() {
        Type t = Type.GetTypeFromProgID("Shell.Application");
        if (t == null) throw new HostError("ENOTSUP", "Shell.Application is not available");
        return Keep(Activator.CreateInstance(t));
      }
      public object Call(object o, string name, params object[] args) {
        return Keep(o.GetType().InvokeMember(name, BindingFlags.InvokeMethod, null, o, args));
      }
      public object Get(object o, string name) {
        return Keep(o.GetType().InvokeMember(name, BindingFlags.GetProperty, null, o, null));
      }
      public void Dispose() {
        for (int i = held.Count - 1; i >= 0; i--) {
          try { Marshal.FinalReleaseComObject(held[i]); } catch { }
        }
        held.Clear();
        GC.Collect();
        GC.WaitForPendingFinalizers();
      }
    }

    struct Pinned1 { public string Path; public string Name; public bool Fs; public object Item; }

    /// <summary>A path on a disk or a share (not a shell folder such as the Recycle Bin "::{645FF040-…}" or a library):
    /// told by its shape — asking the shell whether it is one can wait on a server that does not answer.</summary>
    static bool OnDisk(string p) {
      if (p.Length >= 3 && char.IsLetter(p[0]) && p[1] == ':' && p[2] == '\\') return true;
      return p.StartsWith("\\\\") && !p.StartsWith("\\\\?\\") && p.IndexOf('\\', 2) > 2;
    }

    /// <summary>The pinned items, in Quick Access's order.</summary>
    static List<Pinned1> Pinned(Com c, object shell) {
      var list = new List<Pinned1>();
      object folder = c.Call(shell, "NameSpace", FrequentPlaces);
      if (folder == null) throw new HostError("ENOTSUP", "no Frequent Places folder");
      object items = c.Call(folder, "Items");
      int n = (int)c.Get(items, "Count");
      for (int i = 0; i < n; i++) {
        object it = c.Call(items, "Item", i);
        if (it == null) continue;
        object pinned = null;
        try { pinned = c.Call(it, "ExtendedProperty", "System.Home.IsPinned"); } catch { }
        // the pinned ones come first, then the frequent folders (not ours to show)
        if (!(pinned is bool) || !(bool)pinned) continue;
        var p = new Pinned1();
        p.Path = c.Get(it, "Path") as string ?? "";
        p.Name = c.Get(it, "Name") as string ?? "";
        p.Fs = OnDisk(p.Path);
        p.Item = it;
        list.Add(p);
      }
      return list;
    }

    static string Norm(string p) {
      if (p == null) return "";
      string s = p.Replace('/', '\\');
      if (s.Length > 3 && s.EndsWith("\\")) s = s.TrimEnd('\\');
      return s;
    }
    static bool Same(string a, string b) { return string.Equals(Norm(a), Norm(b), StringComparison.OrdinalIgnoreCase); }
    static bool IsPinned(string path) {
      using (var c = new Com()) {
        foreach (var p in Pinned(c, c.Shell())) if (Same(p.Path, path)) return true;
        return false;
      }
    }

    /// <summary>Wait (up to 6 s) until the path is pinned or not: the verb returns before Quick Access has it.</summary>
    static bool WaitPinned(string path, bool want) {
      for (int i = 0; i < 30; i++) {
        if (IsPinned(path) == want) return true;
        Thread.Sleep(200);
      }
      return false;
    }

    /// <summary>[{path, name, fs}] — `fs` false for what is no folder on a disk (the Recycle Bin, a library).</summary>
    public static string List() {
      var parts = new List<string>();
      using (var c = new Com()) {
        foreach (var p in Pinned(c, c.Shell())) parts.Add(J.Obj("path", J.Q(p.Path), "name", J.Q(p.Name), "fs", J.B(p.Fs)));
      }
      return J.Arr(parts);
    }

    /// <summary>Pins and unpins one at a time: "pintohome" is a toggle, and the check before it must still hold when it
    /// runs (each op has a thread of its own).</summary>
    static readonly object changing = new object();

    /// <summary>Pin a folder (at the end); true once Quick Access has it — also when it had it already (then nothing
    /// is invoked: "pintohome" would take it off).</summary>
    public static string Pin(string path) {
      if (!Monitor.TryEnter(changing, Wait)) throw new HostError("EBUSY", "Quick Access is busy");
      try { return PinNow(path); } finally { Monitor.Exit(changing); }
    }
    /// <summary>how long a change waits for the one before it (the app gives up on an op after 10 s)</summary>
    const int Wait = 8000;
    static string PinNow(string path) {
      if (IsPinned(path)) return "true";
      using (var c = new Com()) {
        object shell = c.Shell();
        string full = Norm(path);
        object item;
        string parent = Path.GetDirectoryName(full);
        if (parent == null && full.StartsWith("\\\\")) {
          // a share (\\server\share): an item of the server
          int cut = full.IndexOf('\\', 2);
          if (cut < 0) throw new HostError("EINVAL", "not a folder: " + path);
          object server = c.Call(shell, "NameSpace", full.Substring(0, cut));
          item = server == null ? null : c.Call(server, "ParseName", full.Substring(cut + 1));
        } else if (parent == null) {
          // a drive root: an item of This PC
          object pc = c.Call(shell, "NameSpace", ssfDRIVES);
          item = pc == null ? null : c.Call(pc, "ParseName", full.EndsWith("\\") ? full : full + "\\");
        } else {
          object folder = c.Call(shell, "NameSpace", parent);
          item = folder == null ? null : c.Call(folder, "ParseName", Path.GetFileName(full));
        }
        if (item == null) throw new HostError("ENOENT", "not found: " + path);
        c.Call(item, "InvokeVerb", "pintohome");
      }
      return J.B(WaitPinned(path, true));
    }

    /// <summary>Take a pin off, through its item in the Frequent Places folder; true once it is gone (also when it was
    /// not pinned).</summary>
    public static string Unpin(string path) {
      if (!Monitor.TryEnter(changing, Wait)) throw new HostError("EBUSY", "Quick Access is busy");
      try { return UnpinNow(path); } finally { Monitor.Exit(changing); }
    }
    static string UnpinNow(string path) {
      bool found = false;
      using (var c = new Com()) {
        foreach (var p in Pinned(c, c.Shell())) {
          if (!Same(p.Path, path)) continue;
          c.Call(p.Item, "InvokeVerb", "unpinfromhome");
          found = true;
          break;
        }
      }
      return found ? J.B(WaitPinned(path, false)) : "true";
    }

  }
}
