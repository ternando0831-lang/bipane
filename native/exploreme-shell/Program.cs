// exploreme-shell: Explore Me's resident Windows helper.
// Protocol: one JSON request per stdin line {"id":n,"op":"...",...}; one JSON reply per stdout line
// {"id":n,"ok":true,"r":<result>} or {"id":n,"ok":false,"e":"message","code":"ENOENT"}.
// The process exits when stdin closes (the Electron main process went away).
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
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
      sb.Append('"');
      for (int i = 0; i < s.Length; i++) {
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
      return sb.ToString();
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
    public static MenuHost MenuWindow;

    public static void Reply(long id, string resultJson) {
      Write("{\"id\":" + id + ",\"ok\":true,\"r\":" + (resultJson ?? "null") + "}");
    }
    public static void Fail(long id, Exception e) {
      var he = e as HostError;
      string code = he != null ? he.Code : "EFAIL";
      Write("{\"id\":" + id + ",\"ok\":false,\"code\":" + J.Q(code) + ",\"e\":" + J.Q(e.Message) + "}");
    }
    static void Write(string line) {
      lock (outLock) {
        stdout.Write(line);
        stdout.Write('\n');
        stdout.Flush();
      }
    }
    public static void Log(string s) {
      try { Console.Error.WriteLine("[exploreme-shell] " + s); } catch { }
    }

    [STAThread]
    static int Main() {
      // never pop "insert a disk" / critical-error boxes for empty card readers or dead network drives
      Win.SetErrorMode(0x0001 | 0x8000); // SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX
      try { Win.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { Win.SetProcessDPIAware(); } catch { } } // per-monitor v2
      stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
      stdout.AutoFlush = false;
      AppDomain.CurrentDomain.UnhandledException += (s, e) => { Log("fatal: " + e.ExceptionObject); Environment.Exit(3); };

      Ui = new Control();
      Ui.CreateControl();
      var h = Ui.Handle; // force the handle on this thread
      MenuWindow = new MenuHost();
      Thumbs.Start(3);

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
      string line;
      while ((line = input.ReadLine()) != null) {
        if (line.Length == 0) continue;
        Dictionary<string, object> d;
        try { d = ser.Deserialize<Dictionary<string, object>>(line); } catch (Exception e) { Log("bad request: " + e.Message); continue; }
        long id = d.ContainsKey("id") ? Convert.ToInt64(d["id"]) : 0;
        string op = d.ContainsKey("op") ? Convert.ToString(d["op"]) : "";
        // a malformed request (a missing argument read right here) must fail that request, not end the reader
        try { Dispatch(id, op, new Args(d)); } catch (Exception e) { Fail(id, e); }
      }
      // parent is gone. Hand over what a shell menu put on the clipboard first (it lives in this process)
      try {
        var r = Ui.BeginInvoke((MethodInvoker)ShellOps.FlushClipboard);
        r.AsyncWaitHandle.WaitOne(2000);
      } catch { }
      Environment.Exit(0);
    }

    /// <summary>The app's window handle sent along with a request (owner of dialogs this process shows).</summary>
    static IntPtr Hwnd(Args a) {
      return new IntPtr(Convert.ToInt64(a.StrOr("owner", "0")));
    }

    delegate string Work();

    static void OnPool(long id, Work w) {
      ThreadPool.QueueUserWorkItem(delegate {
        try { Reply(id, w()); } catch (Exception e) { Fail(id, e); }
      });
    }
    static void OnUi(long id, Work w) {
      Ui.BeginInvoke((MethodInvoker)delegate {
        try { Reply(id, w()); } catch (Exception e) { Fail(id, e); }
      });
    }
    /// <summary>Modal shell dialogs (Open with) block their thread: give each its own STA thread.</summary>
    static void OnOwnSta(long id, Work w) {
      var t = new Thread(delegate () {
        try { Reply(id, w()); } catch (Exception e) { Fail(id, e); }
      });
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      t.Start();
    }

    static void Dispatch(long id, string op, Args a) {
      switch (op) {
        case "ping": Reply(id, J.Obj("version", J.Q("1"))); break;
        case "list": OnPool(id, delegate { return Listing.List(a.Str("path"), a.Bool("dirsOnly")); }); break;
        case "attrs": OnPool(id, delegate { return Listing.Attrs(a.Strs("paths")); }); break;
        case "typeNames": OnPool(id, delegate { return Listing.TypeNames(a.Strs("exts")); }); break;
        case "drives": OnPool(id, delegate { return Drives.List(); }); break;
        case "icon": Thumbs.Icon(id, a); break;
        case "thumb": Thumbs.Enqueue(id, a, "thumb"); break;
        case "image": Thumbs.Enqueue(id, a, "image"); break;
        case "details": Thumbs.Enqueue(id, a, "details"); break;
        case "imageExts": OnPool(id, delegate { return WicImage.Extensions(); }); break;
        case "fileInfo": OnPool(id, delegate { return FileInfoOp.Exe(a.Str("path")); }); break;
        case "certs": OnPool(id, delegate { return FileInfoOp.Certs(a.Str("path")); }); break;
        case "thumbCancel": Thumbs.Cancel(a.Strs("keys")); Reply(id, "null"); break;
        case "menu": OnUi(id, delegate { return ShellMenu.Show(a); }); break;
        case "invokeVerb": OnUi(id, delegate { return ShellMenu.InvokeVerb(a); }); break;
        case "share": OnUi(id, delegate { return ShareSheet.Show(a.Strs("paths"), Hwnd(a)); }); break;
        case "props": OnUi(id, delegate { return ShellOps.Properties(a.Strs("paths")); }); break;
        case "clipWrite": OnUi(id, delegate { return ShellOps.ClipWrite(a.Strs("paths"), a.Bool("cut")); }); break;
        case "clipRead": OnUi(id, delegate { return ShellOps.ClipRead(); }); break;
        case "openWith": OnOwnSta(id, delegate { return ShellOps.OpenWith(a.Str("path"), Hwnd(a)); }); break;
        case "trash": OnOwnSta(id, delegate { return ShellOps.Trash(a.Strs("paths"), Hwnd(a)); }); break;
        case "theme": OnUi(id, delegate { ShellMenu.SetDark(a.Bool("dark")); return "null"; }); break;
        case "mica": OnPool(id, delegate { return ShellOps.ExtendFrame(new IntPtr(Convert.ToInt64(a.StrOr("hwnd", "0")))); }); break;
        case "indexCovered": OnPool(id, delegate { return IndexSearch.Covered(a.Str("path")); }); break;
        case "indexSearch": OnPool(id, delegate { return IndexSearch.Query(a.Str("path"), a.Str("query"), a.Bool("content"), a.Int("max", 5000)); }); break;
        case "defaultFmGet": OnPool(id, delegate { return DefaultFm.Get(a.Str("command")); }); break;
        case "defaultFmSet": OnPool(id, delegate { return DefaultFm.Set(a.Bool("on"), a.Str("command"), a.Str("label"), a.Str("icon")); }); break;
        case "everythingStatus": OnPool(id, delegate { return Everything.Status(); }); break;
        case "everythingSearch": OnPool(id, delegate { return Everything.Search(a.Str("path"), a.Str("query"), a.Int("max", 5000), a.Bool("includeHidden"), a.Strs("skip").ToArray()); }); break;
        case "defaultFmRepair":OnPool(id, delegate { return DefaultFm.Repair(a.Str("command"), a.Str("label"), a.Str("icon")); }); break;
        default: Fail(id, new HostError("EINVAL", "unknown op " + op)); break;
      }
    }
  }
}
