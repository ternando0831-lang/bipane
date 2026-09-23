// A stand-in for Everything's IPC window, to test the helper's client without installing Everything.
// Usage: FakeEverything.exe <root folder> [split] [slow]
//   split: answer with name + path fields instead of the full path; slow: answer after 1.5 s
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

static class Fake {
  delegate IntPtr WndProcFn(IntPtr h, int msg, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct WNDCLASSEX { public int cbSize; public int style; public WndProcFn lpfnWndProc; public int cbClsExtra; public int cbWndExtra; public IntPtr hInstance; public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground; public string lpszMenuName; public string lpszClassName; public IntPtr hIconSm; }
  [StructLayout(LayoutKind.Sequential)] struct COPYDATASTRUCT { public IntPtr dwData; public int cbData; public IntPtr lpData; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public int message; public IntPtr wParam; public IntPtr lParam; public int time; public int x; public int y; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassEx(ref WNDCLASSEX c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string title, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
  [DllImport("user32.dll")] static extern IntPtr DefWindowProc(IntPtr h, int msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, int a, int b);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, ref COPYDATASTRUCT l);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string n);

  static WndProcFn keep;
  static string root;
  static bool split, slow;
  static readonly Queue<KeyValuePair<IntPtr, KeyValuePair<uint, byte[]>>> outbox = new Queue<KeyValuePair<IntPtr, KeyValuePair<uint, byte[]>>>();
  const int WM_APP_SEND = 0x8001;

  static uint U(byte[] b, int at) { return (uint)(b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24); }
  static void P(List<byte> o, uint v) { o.Add((byte)v); o.Add((byte)(v >> 8)); o.Add((byte)(v >> 16)); o.Add((byte)(v >> 24)); }
  static void PS(List<byte> o, string s) { P(o, (uint)s.Length); o.AddRange(Encoding.Unicode.GetBytes(s + "\0")); }

  static IntPtr Proc(IntPtr h, int msg, IntPtr w, IntPtr l) {
    if (msg == 0x0400) {
      int q = w.ToInt32();
      Console.WriteLine("WM_USER " + q);
      if (q == 401) return new IntPtr(1);
      if (q == 0) return new IntPtr(1);
      if (q == 1) return new IntPtr(4);
      if (q == 2) return new IntPtr(1);
      return IntPtr.Zero;
    }
    if (msg == 0x004A) {
      var cds = (COPYDATASTRUCT)Marshal.PtrToStructure(l, typeof(COPYDATASTRUCT));
      var b = new byte[cds.cbData];
      Marshal.Copy(cds.lpData, b, 0, b.Length);
      uint replyHwnd = U(b, 0), replyId = U(b, 4), sflags = U(b, 8), offset = U(b, 12), max = U(b, 16), rflags = U(b, 20), sort = U(b, 24);
      string search = Encoding.Unicode.GetString(b, 28, b.Length - 28).TrimEnd('\0');
      Console.WriteLine("QUERY dwData=" + cds.dwData + " reply=" + replyHwnd.ToString("X") + " id=" + replyId.ToString("X") + " sflags=" + sflags + " max=" + max + " rflags=" + rflags + " sort=" + sort);
      Console.WriteLine("SEARCH [" + search + "]");
      if (cds.dwData.ToInt64() != 18) return IntPtr.Zero;
      // path:"X\" (wfn:|nowfn:)"q"
      var m = Regex.Match(search, "^path:\"(.*?)\" (wfn|nowfn):\"(.*)\"$");
      if (!m.Success) { Console.WriteLine("UNPARSED"); return IntPtr.Zero; }
      string under = m.Groups[1].Value, q = m.Groups[3].Value;
      Regex re = m.Groups[2].Value == "wfn" ? new Regex("^" + Regex.Escape(q).Replace("\\*", ".*").Replace("\\?", ".") + "$", RegexOptions.IgnoreCase) : null;
      var hits = new List<string>();
      foreach (var p in Directory.EnumerateFileSystemEntries(root, "*", SearchOption.AllDirectories)) {
        string n = Path.GetFileName(p);
        bool ok = re != null ? re.IsMatch(n) : n.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0;
        if (ok && p.StartsWith(under, StringComparison.OrdinalIgnoreCase)) hits.Add(p);
      }
      hits.Add(@"C:\does-not-exist\ghost " + q + ".txt"); // gone since indexed: must be dropped
      // FAKE_EV_EXTRA: one more path to answer with (.NET Framework's enumeration skips paths over 260 characters)
      string extra = Environment.GetEnvironmentVariable("FAKE_EV_EXTRA");
      if (!string.IsNullOrEmpty(extra)) hits.Add(extra);
      hits.Sort(StringComparer.OrdinalIgnoreCase);
      int count = Math.Min(hits.Count, (int)max);
      var o = new List<byte>();
      uint flags = split ? 3u : 4u;
      P(o, (uint)hits.Count); P(o, (uint)count); P(o, 0); P(o, flags); P(o, sort);
      var data = new List<byte>();
      int dataStart = 20 + count * 8;
      for (int i = 0; i < count; i++) {
        P(o, Directory.Exists(hits[i]) ? 1u : 0u);
        P(o, (uint)(dataStart + data.Count));
        if (split) { PS(data, Path.GetFileName(hits[i])); PS(data, Path.GetDirectoryName(hits[i])); }
        else PS(data, hits[i]);
      }
      o.AddRange(data);
      outbox.Enqueue(new KeyValuePair<IntPtr, KeyValuePair<uint, byte[]>>(new IntPtr(replyHwnd), new KeyValuePair<uint, byte[]>(replyId, o.ToArray())));
      PostMessage(h, WM_APP_SEND, IntPtr.Zero, IntPtr.Zero);
      return new IntPtr(1);
    }
    if (msg == WM_APP_SEND) {
      if (slow) System.Threading.Thread.Sleep(1500);
      var r = outbox.Dequeue();
      IntPtr mem = Marshal.AllocHGlobal(r.Value.Value.Length);
      Marshal.Copy(r.Value.Value, 0, mem, r.Value.Value.Length);
      var cds = new COPYDATASTRUCT { dwData = new IntPtr(r.Value.Key), cbData = r.Value.Value.Length, lpData = mem };
      IntPtr res = SendMessage(r.Key, 0x004A, h, ref cds);
      Marshal.FreeHGlobal(mem);
      Console.WriteLine("REPLIED items bytes=" + r.Value.Value.Length + " result=" + res);
      return IntPtr.Zero;
    }
    return DefWindowProc(h, msg, w, l);
  }

  static int Main(string[] args) {
    root = args[0];
    split = Array.IndexOf(args, "split") >= 0;
    slow = Array.IndexOf(args, "slow") >= 0;
    keep = Proc;
    var wc = new WNDCLASSEX { cbSize = Marshal.SizeOf(typeof(WNDCLASSEX)), lpfnWndProc = keep, hInstance = GetModuleHandle(null), lpszClassName = "EVERYTHING_TASKBAR_NOTIFICATION" };
    if (RegisterClassEx(ref wc) == 0) { Console.WriteLine("register failed"); return 1; }
    IntPtr hwnd = CreateWindowEx(0, "EVERYTHING_TASKBAR_NOTIFICATION", "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
    Console.WriteLine("READY " + hwnd.ToString("X"));
    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
    return 0;
  }
}
