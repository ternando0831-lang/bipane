// exploreme-shell: Bipane's resident Windows helper.
// Protocol: one JSON request per stdin line {"id":n,"op":"...",...}; one JSON reply per stdout line
// {"id":n,"ok":true,"r":<result>} or {"id":n,"ok":false,"e":"message","code":"ENOENT"}. A long operation may send
// progress lines {"id":n,"ev":<json>} (no "ok": not finished yet) before its reply.
// When stdin closes (the Electron main process went away) copies are cancelled, and the process exits once nothing
// else it started is still running: no operation in flight and none of its own windows (a property sheet, Open with)
// on screen.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace ShellHost {
  /// <summary>A failure with a Node-style code the main process maps to a Japanese message.</summary>
  class HostError : Exception {
    public readonly string Code;
    public HostError(string code, string message) : base(message) { Code = code; }
  }

  /// <summary>Request arguments with typed accessors (JavaScriptSerializer gives ints / decimals / ArrayLists).</summary>
  class Args {
    readonly Dictionary<string, object> d;
    public Args(Dictionary<string, object> d) { this.d = d; }
    public bool Has(string k) { return d.ContainsKey(k) && d[k] != null; }
    public string Str(string k) {
      object v;
      if (!d.TryGetValue(k, out v) || v == null) throw new HostError("EINVAL", "missing " + k);
      return Convert.ToString(v);
    }
    public string StrOr(string k, string def) { return Has(k) ? Convert.ToString(d[k]) : def; }
    public int Int(string k, int def) { return Has(k) ? Convert.ToInt32(d[k]) : def; }
    public long Long(string k) {
      if (!Has(k)) throw new HostError("EINVAL", "missing " + k);
      return Convert.ToInt64(d[k]);
    }
    public double Num(string k, double def) { return Has(k) ? Convert.ToDouble(d[k], System.Globalization.CultureInfo.InvariantCulture) : def; }
    public bool Bool(string k) { return Has(k) && Convert.ToBoolean(d[k]); }
    public List<string> Strs(string k) {
      var list = new List<string>();
      object v;
      if (d.TryGetValue(k, out v) && v is IEnumerable && !(v is string)) foreach (var x in (IEnumerable)v) list.Add(Convert.ToString(x));
      return list;
    }
    public List<Args> Objs(string k) {
      var list = new List<Args>();
      object v;
      if (d.TryGetValue(k, out v) && v is IEnumerable && !(v is string))
        foreach (var x in (IEnumerable)v) { var dd = x as Dictionary<string, object>; if (dd != null) list.Add(new Args(dd)); }
      return list;
    }
  }

  /// <summary>Minimal JSON writer: results are built as raw JSON text.</summary>
  static class J {
    public static string Q(string s) {
      if (s == null) return "null";
      var sb = new StringBuilder(s.Length + 2);
      QInto(sb, s);
      return sb.ToString();
    }

    /// <summary>`s` as a JSON string, written straight into `sb` — most names need no escaping and go in whole (a big
    /// listing wrote every name through a builder of its own).</summary>
    public static void QInto(StringBuilder sb, string s) {
      int i = 0;
      for (; i < s.Length; i++) {
        char c = s[i];
        if (c < 0x20 || c == '"' || c == '\\' || c == (char)0x2028 || c == (char)0x2029 || char.IsSurrogate(c)) break;
      }
      sb.Append('"').Append(s, 0, i);
      for (; i < s.Length; i++) {
        char c = s[i];
        // a name can hold half of a surrogate pair (NTFS names are raw UTF-16): the UTF-8 writer would turn it into
        // U+FFFD, so it goes out escaped and two such names stay two names
        if (char.IsSurrogate(c)) {
          if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) {
            sb.Append(c).Append(s[i + 1]);
            i++;
          } else sb.Append("\\u").Append(((int)c).ToString("x4"));
          continue;
        }
        switch (c) {
          case '"': sb.Append("\\\""); break;
          case '\\': sb.Append("\\\\"); break;
          case '\n': sb.Append("\\n"); break;
          case '\r': sb.Append("\\r"); break;
          case '\t': sb.Append("\\t"); break;
          default:
            if (c < 0x20 || c == (char)0x2028 || c == (char)0x2029) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
            break;
        }
      }
      sb.Append('"');
    }
    public static string B(bool b) { return b ? "true" : "false"; }
    public static string N(double v) { return v.ToString("R", System.Globalization.CultureInfo.InvariantCulture); }
    public static string Obj(params string[] kv) {
      var sb = new StringBuilder("{");
      for (int i = 0; i + 1 < kv.Length; i += 2) {
        if (i > 0) sb.Append(',');
        sb.Append(Q(kv[i])).Append(':').Append(kv[i + 1]);
      }
      return sb.Append('}').ToString();
    }
    public static string Arr(IEnumerable<string> items) {
      var sb = new StringBuilder("[");
      bool first = true;
      foreach (var s in items) { if (!first) sb.Append(','); sb.Append(s); first = false; }
      return sb.Append(']').ToString();
    }
  }

  static class Program {
    static readonly object outLock = new object();
    static StreamWriter stdout;
    /// <summary>Marshals work onto the main STA thread (menus, clipboard, property sheets).</summary>
    public static Control Ui;
    /// <summary>Ui's window, readable from any thread (Control.Handle checks the calling thread)</summary>
    public static IntPtr UiHandle;
    public static MenuHost MenuWindow;

    public static void Reply(long id, string resultJson) {
      // Write framing and payload directly to avoid allocating a second LOH string for 100k-item directory replies
      lock (outLock) {
        if (outBroken) return;
        try {
          stdout.Write("{\"id\":");
          stdout.Write(id);
          stdout.Write(",\"ok\":true,\"r\":");
          stdout.Write(resultJson ?? "null");
          stdout.Write("}\n");
          stdout.Flush();
        } catch (Exception e) {
          outBroken = true;
          Log("stdout closed: " + e.Message);
        }
      }
    }
    public static void Fail(long id, Exception e) {
      var he = e as HostError;
      string code = he != null ? he.Code : "EFAIL";
      Write("{\"id\":" + id + ",\"ok\":false,\"code\":" + J.Q(code) + ",\"e\":" + J.Q(e.Message) + "}");
    }
    /// <summary>Progress of a request still running (copy bytes…); its Reply / Fail comes later.</summary>
    public static void Event(long id, string json) {
      Write("{\"id\":" + id + ",\"ev\":" + (json ?? "null") + "}");
    }
    /// <summary>Unsolicited push notification to main (e.g. WPD / This PC device arrival or removal).</summary>
    public static void Notify(string name) {
      Write("{\"notify\":" + J.Q(name) + "}");
    }
    static bool outBroken;
    static void Write(string line) {
      lock (outLock) {
        // after the main process is gone the pipe is closed: work still finishing (a copy, the recycle bin) must not
        // die on its answer (an exception here would end the process through the unhandled-exception handler)
        if (outBroken) return;
        try {
          stdout.Write(line);
          stdout.Write('\n');
          stdout.Flush();
        } catch (Exception e) {
          outBroken = true;
          Log("stdout closed: " + e.Message);
        }
      }
    }

    /// <summary>Requests started and not answered yet (the exit after stdin closes waits for them).</summary>
    static int running;
    /// <summary>Set once an op that can place a process-owned OLE data object on the clipboard ran (menu / clipWrite / dragOut).</summary>
    static volatile bool clipboardTouched;
    /// <summary>Set once an op that can show a visible OS window ran (props / openWith / menu / trash / share / etc.).</summary>
    static volatile bool windowOpStarted;
    public static void BeginOp() { Interlocked.Increment(ref running); }
    public static void EndOp() { Interlocked.Decrement(ref running); }
    public static void Log(string s) {
      try { Console.Error.WriteLine("[exploreme-shell] " + s); } catch { }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessPowerThrottlingState { public uint Version, ControlMask, StateMask; }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetProcessInformation(IntPtr hProcess, int infoClass, ref ProcessPowerThrottlingState state, uint size);
    /// <summary>
    /// Windows EcoQoS puts an idle background helper into efficiency mode; a thumbnail batch after a 5 s idle took
    /// ~5x longer (JPEG pass2 498 ms vs 95 ms). Ask for HighQoS (execution speed throttling off) once.
    /// https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setprocessinformation
    /// </summary>
    static void RequestHighQos() {
      if (Environment.GetEnvironmentVariable("EXPLOREME_NO_HIGHQOS") == "1") return;
      try {
        var state = new ProcessPowerThrottlingState { Version = 1, ControlMask = 1 /* EXECUTION_SPEED */, StateMask = 0 /* off */ };
        SetProcessInformation(GetCurrentProcess(), 4 /* ProcessPowerThrottling */, ref state, (uint)Marshal.SizeOf(typeof(ProcessPowerThrottlingState)));
      } catch { }
    }

    [STAThread]
    static int Main() {
      RequestHighQos();
      // never pop "insert a disk" / critical-error boxes for empty card readers or dead network drives
      Win.SetErrorMode(0x0001 | 0x8000); // SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX
      try { Win.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { Win.SetProcessDPIAware(); } catch { } } // per-monitor v2
      stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 65536);
      stdout.AutoFlush = false;
      AppDomain.CurrentDomain.UnhandledException += (s, e) => { Log("fatal: " + e.ExceptionObject); Environment.Exit(3); };

      Ui = new Control();
      Ui.CreateControl();
      UiHandle = Ui.Handle; // force the handle on this thread
      MenuWindow = new MenuHost();
      Mtp.StartWatcher();
      Thumbs.Start();

      var reader = new Thread(ReadLoop);
      reader.IsBackground = true;
      reader.Start();
      Write("{\"ready\":true,\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id + "}");
      Application.Run();
      return 0;
    }

    static void ReadLoop() {
      var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      var ser = new JavaScriptSerializer();
      ser.MaxJsonLength = int.MaxValue;
      while (true) {
        string line;
        try { line = input.ReadLine(); } catch (Exception e) { Log("stdin: " + e.Message); break; }
        if (line == null) break;
        if (line.Length == 0) continue;
        // nothing about one line may end the reader: a line that is not an object ("null", "3"), an id that is not a
        // number, a missing argument read right here — that request fails (or is logged when it has no id)
        long id = 0;
        bool haveId = false;
        try {
          var d = ser.Deserialize<Dictionary<string, object>>(line);
          if (d == null) { Log("bad request: not an object"); continue; }
          object v;
          if (d.TryGetValue("id", out v) && v != null) { id = Convert.ToInt64(v); haveId = true; }
          string op = d.TryGetValue("op", out v) && v != null ? Convert.ToString(v) : "";
          Dispatch(id, op, new Args(d));
        } catch (Exception e) {
          if (haveId) Fail(id, e);
          else Log("bad request: " + e.Message);
        }
      }
      // parent is gone. A copy stops here (with nobody to take its file over it would only hold both files open and
      // leave a finished `.part` behind); what a shell menu put on the clipboard is handed over (it lives in this process)
      CopyOp.CancelAll();
      VerifyOp.CancelAll();
      Mtp.CancelAll();
      FlushClipboardNow();
      // then let what the user started here finish: a property sheet, the recycle bin, Open with, a verb, or file writes
      var until = DateTime.UtcNow.AddHours(1);
      bool said = false;
      while (DateTime.UtcNow < until) {
        int ops = Thread.VolatileRead(ref running);
        int windows = windowOpStarted ? ShellOps.OwnVisibleWindows(false).Count : 0;
        if (ops <= 0 && windows == 0) break;
        if (!said) { Log("stdin closed; waiting for " + ops + " operation(s) and " + windows + " window(s)"); said = true; }
        Thread.Sleep(100);
      }
      if (said) FlushClipboardNow(); // a verb that ran meanwhile may have put something new there
      try { Console.Error.Flush(); } catch { }
      // All mutating operations and visible windows have finished and the clipboard has been flushed; terminate directly
      // so background read-only Win32/COM calls (Drives.List, Mtp.Devices) cannot stall CLR ExitProcess for 2+ seconds
      // and hold inherited sockets or the exe lock during restart / auto-update.
      TerminateProcess(GetCurrentProcess(), 0);
      Environment.Exit(0);
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    static void FlushClipboardNow() {
      if (!clipboardTouched) return;
      try {
        var r = Ui.BeginInvoke((MethodInvoker)ShellOps.FlushClipboard);
        r.AsyncWaitHandle.WaitOne(2000);
      } catch { }
    }

    /// <summary>The app's window handle sent along with a request (owner of dialogs this process shows).</summary>
    static IntPtr Hwnd(Args a) {
      return new IntPtr(Convert.ToInt64(a.StrOr("owner", "0")));
    }

    delegate string Work();

    static void Run(long id, Work w, bool keepAlive) {
      try { Reply(id, w()); } catch (Exception e) { Fail(id, e); } finally { if (keepAlive) EndOp(); }
    }
    static void OnPool(long id, Work w) {
      BeginOp();
      try {
        ThreadPool.QueueUserWorkItem(delegate { Run(id, w, true); });
      } catch { EndOp(); throw; }
    }
    /// <summary>Read-only background query: nobody reads its reply after stdin closes, so never hold exit open for it.</summary>
    static void OnPoolRead(long id, Work w) {
      ThreadPool.QueueUserWorkItem(delegate { Run(id, w, false); });
    }
    static void OnUi(long id, Work w) {
      BeginOp();
      try {
        Ui.BeginInvoke((MethodInvoker)delegate { Run(id, w, true); });
      } catch { EndOp(); throw; }
    }
    static void OnUiRead(long id, Work w) {
      Ui.BeginInvoke((MethodInvoker)delegate { Run(id, w, false); });
    }
    /// <summary>Modal shell dialogs (Open with) block their thread: give each its own STA thread.</summary>
    static void OnOwnSta(long id, Work w) {
      BeginOp();
      var t = new Thread(delegate () { Run(id, w, true); });
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      try { t.Start(); } catch { EndOp(); throw; }
    }
    /// <summary>Read-only STA query (MTP / Quick Access enumeration): runs on a background STA thread without blocking exit.</summary>
    static void OnOwnStaRead(long id, Work w) {
      var t = new Thread(delegate () { Run(id, w, false); });
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      t.Start();
    }

    static void Dispatch(long id, string op, Args a) {
      switch (op) {
        case "ping": Reply(id, J.Obj("version", J.Q("1"))); break;
        case "list": OnPoolRead(id, delegate { return Listing.List(a.Str("path"), a.Bool("dirsOnly")); }); break;
        case "attrs": OnPoolRead(id, delegate { return Listing.Attrs(a.Strs("paths")); }); break;
        case "typeNames": OnPoolRead(id, delegate { return Listing.TypeNames(a.Strs("exts")); }); break;
        case "drives": OnPoolRead(id, delegate { return Drives.List(); }); break;
        case "volumeFs": OnPoolRead(id, delegate { return Drives.VolumeFs(a.Str("path")); }); break;
        case "volumeType": OnPoolRead(id, delegate { return Drives.VolumeType(a.Str("path")); }); break;
        case "confirmRecycle": OnPoolRead(id, delegate { return ShellOps.ConfirmRecycle(); }); break;
        case "icon": Thumbs.Icon(id, a); break;
        case "thumb": Thumbs.Enqueue(id, a, "thumb"); break;
        case "image": Thumbs.Enqueue(id, a, "image"); break;
        case "details": Thumbs.Enqueue(id, a, "details"); break;
        case "imageExts": OnPoolRead(id, delegate { return WicImage.Extensions(); }); break;
        case "fileInfo": Thumbs.Enqueue(id, a, "fileInfo"); break;
        case "certs": Thumbs.Enqueue(id, a, "certs"); break;
        case "thumbCancel": Thumbs.Cancel(a.Strs("keys")); Reply(id, "null"); break;
        case "menu": clipboardTouched = true; windowOpStarted = true; OnUi(id, delegate { return ShellMenu.Show(a); }); break;
        case "driveEject": windowOpStarted = true; OnOwnSta(id, delegate { return ShellMenu.EjectDrive(a.Str("path"), a.Bool("probe"), Hwnd(a)); }); break;
        case "share": windowOpStarted = true; ShareSheet.Start(id, a.Strs("paths"), Hwnd(a)); break;
        case "props": windowOpStarted = true; OnUi(id, delegate { return ShellOps.Properties(a.Strs("paths")); }); break;
        // (the drag runs its own loop on the UI thread until the drop: the menus and the clipboard wait that long)
        case "dragOut": clipboardTouched = true; OnUi(id, delegate { return DragOut.Run(a.Strs("paths"), Hwnd(a)); }); break;
        case "clipWrite": clipboardTouched = true; OnUi(id, delegate { return ShellOps.ClipWrite(a.Strs("paths"), a.Bool("cut")); }); break;
        case "clipRead": OnUiRead(id, delegate { return ShellOps.ClipRead(); }); break;
        case "openWith": windowOpStarted = true; OnOwnSta(id, delegate { return ShellOps.OpenWith(a.Str("path"), Hwnd(a)); }); break;
        case "imageRotate": OnOwnSta(id, delegate { return ImageOps.Rotate(a.Str("path"), a.Bool("cw")); }); break;
        case "imageConvert": OnOwnSta(id, delegate { return ImageOps.Convert(a.Str("path"), a.Str("dest"), a.StrOr("format", "jpeg"), a.Int("max", 0), a.Int("quality", 90)); }); break;
        case "netMap": windowOpStarted = true; OnOwnSta(id, delegate { return NetDrives.MapDialog(Hwnd(a)); }); break;
        case "netDisconnectDialog": windowOpStarted = true; OnOwnSta(id, delegate { return NetDrives.DisconnectDialog(Hwnd(a)); }); break;
        case "netDisconnect": OnOwnSta(id, delegate { return NetDrives.Disconnect(a.Str("drive")); }); break;
        case "trash": windowOpStarted = true; OnOwnSta(id, delegate { return ShellOps.Trash(a.Strs("paths"), Hwnd(a), a.Bool("silent")); }); break;
        case "theme": OnUiRead(id, delegate { ShellMenu.SetDark(a.Bool("dark")); return "null"; }); break;
        case "mica": OnPoolRead(id, delegate { return ShellOps.ExtendFrame(new IntPtr(Convert.ToInt64(a.StrOr("hwnd", "0")))); }); break;
        case "indexCovered": OnPoolRead(id, delegate { return IndexSearch.Covered(a.Str("path")); }); break;
        case "indexSearch": OnPoolRead(id, delegate { return IndexSearch.Query(a.Str("path"), a.Str("query"), a.Bool("content"), a.Int("max", 5000), a.Bool("includeHidden"), a.Has("skip") ? a.Strs("skip").ToArray() : null); }); break;
        case "defaultFmGet": OnPoolRead(id, delegate { return DefaultFm.Get(a.Str("command")); }); break;
        case "defaultFmSet": OnPool(id, delegate { return DefaultFm.Set(a.Bool("on"), a.Str("command"), a.Str("label"), a.Str("icon")); }); break;
        case "everythingStatus": OnPoolRead(id, delegate { return Everything.Status(); }); break;
        case "everythingSearch": OnPoolRead(id, delegate { return Everything.Search(a.Str("path"), a.Str("query"), a.Int("max", 5000), a.Bool("includeHidden"), a.Strs("skip").ToArray()); }); break;
        case "defaultFmRepair":OnPool(id, delegate { return DefaultFm.Repair(a.Str("command"), a.Str("label"), a.Str("icon")); }); break;
        case "winEGet": OnPoolRead(id, delegate { return WinE.Get(a.Str("command")); }); break;
        case "winESet": OnPool(id, delegate { return WinE.Set(a.Bool("on"), a.Str("command")); }); break;
        case "winERepair": OnPool(id, delegate { return WinE.Repair(a.Str("command")); }); break;
        case "copyFile": CopyOp.Start(id, a.Str("src"), a.Str("dst"), a.Bool("overwrite")); break;
        case "copyCancel": CopyOp.Cancel(a.Long("target")); Reply(id, "null"); break;
        case "verifyFile": VerifyOp.Start(id, a.Str("src"), a.Str("dst")); break;
        case "verifyCancel": VerifyOp.Cancel(a.Long("target")); Reply(id, "null"); break;
        case "restoreTrash": windowOpStarted = true; OnOwnSta(id, delegate { return TrashRestore.Restore(a.Objs("items"), Hwnd(a)); }); break;
        case "purgeTrash": OnOwnSta(id, delegate { return TrashRestore.Purge(a.Objs("items"), Hwnd(a)); }); break;
        case "emptyTrash": windowOpStarted = true; OnOwnSta(id, delegate { return TrashRestore.Empty(Hwnd(a)); }); break;
        case "trashList": OnPoolRead(id, delegate { return TrashList.List(a.Str("folder"), a.Int("max", 1000)); }); break;
        case "whoLocks": OnPoolRead(id, delegate { return WhoLocks.Find(a.Strs("paths")); }); break;
        case "shellNewList": OnPoolRead(id, delegate { return ShellNew.List(); }); break;
        case "shellNewCreate": OnPool(id, delegate { return ShellNew.Create(a.Str("ext"), a.Str("path")); }); break;
        case "photoDates": PhotoDates.Enqueue(id, a.Strs("paths"), a.StrOr("key", "")); break;
        case "photoDatesCancel": PhotoDates.Cancel(a.Strs("keys")); Reply(id, "null"); break;
        case "qaList": OnOwnStaRead(id, delegate { return QuickAccess.List(); }); break;
        case "qaPin": OnOwnSta(id, delegate { return QuickAccess.Pin(a.Str("path")); }); break;
        case "qaUnpin": OnOwnSta(id, delegate { return QuickAccess.Unpin(a.Str("path")); }); break;
        case "shellRename": OnOwnSta(id, delegate { return ShellOps.Rename(a.Str("from"), a.Str("to")); }); break;
        case "mtpDevices": OnOwnStaRead(id, delegate { return Mtp.Devices(); }); break;
        case "mtpList": OnOwnStaRead(id, delegate { return Mtp.List(a.Str("path"), a.Bool("dirsOnly")); }); break;
        case "mtpStat": OnOwnStaRead(id, delegate { return Mtp.Stat(a.Str("path")); }); break;
        case "mtpParsingName": OnOwnStaRead(id, delegate { return Mtp.ParsingName(a.Str("path")); }); break;
        case "mtpReadFile": Mtp.StartReadFile(id, a.Str("path"), a.Str("dest"), a.Has("maxBytes") ? a.Long("maxBytes") : 0L); break;
        case "mtpTransfer": windowOpStarted = true; Mtp.StartTransfer(id, a.Str("src"), a.Str("dstDir"), a.StrOr("newName", ""), a.Bool("move"), a.Bool("overwrite"), Hwnd(a)); break;
        case "mtpCancel": Mtp.Cancel(a.Long("target")); Reply(id, "null"); break;
        case "mtpDelete": windowOpStarted = true; OnOwnSta(id, delegate { return Mtp.Delete(a.Strs("paths"), Hwnd(a)); }); break;
        case "mtpRename": windowOpStarted = true; OnOwnSta(id, delegate { return Mtp.Rename(a.Str("from"), a.Str("name"), Hwnd(a)); }); break;
        case "mtpMkdir": windowOpStarted = true; OnOwnSta(id, delegate { return Mtp.Mkdir(a.Str("parent"), a.Str("name"), Hwnd(a)); }); break;
        case "mtpProps": windowOpStarted = true; OnUi(id, delegate { return Mtp.Properties(a.Strs("paths")); }); break;
        default: Fail(id, new HostError("EINVAL", "unknown op " + op)); break;
      }
    }
  }
}
