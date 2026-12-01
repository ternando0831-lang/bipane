// Windows' share sheet (Teams, mail, Phone Link, Nearby sharing…) for files, through DataTransferManager. The shell's
// own 「共有」 verb (Windows.ModernShare) only works hosted in Explorer: invoked from here it fails with
// ERROR_INVALID_WINDOW_HANDLE whatever window it is given.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading;
using System.Windows.Forms;
using Windows.ApplicationModel.DataTransfer;
using Windows.Storage;

namespace ShellHost {
  [ComImport, Guid("3A3DCD6C-3EAB-43DC-BCDE-45671CE800C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDataTransferManagerInterop {
    IntPtr GetForWindow([In] IntPtr appWindow, [In] ref Guid riid);
    void ShowShareUIForWindow(IntPtr appWindow);
  }

  /// <summary>
  /// The window the sheet belongs to. It must be a visible top-level window of this process (the app's window is
  /// another process's; our menu host is never shown): one nearly transparent pixel at the middle of the app's window,
  /// so the sheet comes up over the app. When the sheet closes the pixel gets the focus back: it hands it to the app
  /// and goes away.
  /// </summary>
  class ShareAnchor : NativeWindow {
    readonly IntPtr owner;
    public bool Shown;
    /// <summary>the window's DataTransferManager (with its handler and the files): held while the sheet is up — in a
    /// local only, nothing kept it from the collector (R5)</summary>
    public object Manager;
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    readonly System.Windows.Forms.Timer expire = new System.Windows.Forms.Timer();

    public ShareAnchor(IntPtr owner) {
      this.owner = owner;
      RECT r;
      if (owner == IntPtr.Zero || !GetWindowRect(owner, out r)) r = new RECT { L = 0, T = 0, R = 2, B = 2 };
      var cp = new CreateParams();
      cp.Caption = "Bipane";
      cp.Style = unchecked((int)0x80000000); // WS_POPUP
      cp.ExStyle = 0x80 | 0x80000; // WS_EX_TOOLWINDOW | WS_EX_LAYERED
      cp.X = (r.L + r.R) / 2;
      cp.Y = (r.T + r.B) / 2;
      cp.Width = 1;
      cp.Height = 1;
      CreateHandle(cp);
      SetLayeredWindowAttributes(Handle, 0, 1, 2 /* LWA_ALPHA */);
      ShowWindow(Handle, 5 /* SW_SHOW */);
      // never left behind: gone after a few minutes whatever happens to the sheet
      expire.Interval = 5 * 60 * 1000;
      expire.Tick += delegate { Close(); };
      expire.Start();
    }
    public void Close() {
      expire.Stop();
      expire.Dispose();
      Manager = null;
      if (Handle != IntPtr.Zero) DestroyHandle();
      if (ShareSheet.Current == this) ShareSheet.Current = null;
    }
    protected override void WndProc(ref Message m) {
      // WM_ACTIVATE (active) after the sheet was up: it is gone and focus came back here — give it to the app
      if (m.Msg == 0x0006 && (m.WParam.ToInt64() & 0xFFFF) != 0 && Shown) {
        base.WndProc(ref m);
        if (owner != IntPtr.Zero) Win.SetForegroundWindow(owner);
        Close();
        return;
      }
      base.WndProc(ref m);
    }
  }

  static class ShareSheet {
    /// <summary>the sheet on screen now (one at a time); keeps its window and the handler's files alive</summary>
    public static ShareAnchor Current;
    static readonly Guid IID_IDataTransferManager = new Guid("a5caee9b-8708-49d1-8d36-67d25a8da00c");

    /// <summary>
    /// The files are looked up on a thread of their own (a file on a slow share can take seconds, and the UI thread
    /// runs every menu and dialog of this process); the sheet then comes up on the UI thread.
    /// </summary>
    public static void Start(long id, List<string> paths, IntPtr owner) {
      Program.BeginOp();
      var t = new Thread(delegate () {
        bool handedOver = false;
        try {
          var files = Resolve(paths);
          Program.Ui.BeginInvoke((MethodInvoker)delegate {
            try { Program.Reply(id, Show(files, owner)); } catch (Exception e) { Program.Fail(id, e); } finally { Program.EndOp(); }
          });
          handedOver = true;
        } catch (Exception e) {
          Program.Fail(id, e);
        } finally {
          if (!handedOver) Program.EndOp();
        }
      });
      t.IsBackground = true;
      t.Name = "share";
      t.Start();
    }

    static List<IStorageItem> Resolve(List<string> paths) {
      var files = new List<IStorageItem>();
      foreach (string p in paths) {
        var op = StorageFile.GetFileFromPathAsync(p);
        // no Task bridge in C# 5 against the OS metadata: wait for the operation's own completion callback
        var gate = new object();
        bool closed = false;
        using (var done = new ManualResetEvent(false)) {
          try {
            op.Completed = delegate (Windows.Foundation.IAsyncOperation<StorageFile> info, Windows.Foundation.AsyncStatus status) {
              lock (gate) {
                if (!closed) done.Set();
              }
            };
            if (!done.WaitOne(10000)) {
              try { op.Cancel(); } catch { }
              throw new HostError("ETIMEDOUT", "no answer for " + p);
            }
          } finally {
            lock (gate) closed = true;
          }
        }
        if (op.Status != Windows.Foundation.AsyncStatus.Completed) throw new HostError("EFAIL", "cannot share " + p);
        files.Add(op.GetResults());
      }
      return files;
    }

    /// <summary>Show the sheet for these files (UI thread). Returns once it is up; the rest is between the user and Windows.</summary>
    static string Show(List<IStorageItem> files, IntPtr owner) {
      if (files.Count == 0) return "null";
      if (Current != null) Current.Close();
      var anchor = new ShareAnchor(owner);
      Current = anchor;
      try {
        var interop = (IDataTransferManagerInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(DataTransferManager));
        Guid iid = IID_IDataTransferManager;
        IntPtr ptr = interop.GetForWindow(anchor.Handle, ref iid);
        var dtm = (DataTransferManager)Marshal.GetObjectForIUnknown(ptr);
        Marshal.Release(ptr);
        dtm.DataRequested += (s, e) => {
          e.Request.Data.Properties.Title = files.Count == 1 ? files[0].Name : files.Count + " items";
          e.Request.Data.SetStorageItems(files);
        };
        anchor.Manager = dtm;
        ShellMenu.ForceForeground(anchor.Handle);
        interop.ShowShareUIForWindow(anchor.Handle);
        anchor.Shown = true;
      } catch (Exception ex) {
        anchor.Close();
        throw new HostError("EFAIL", "share sheet: " + ex.Message);
      }
      return "null";
    }
  }
}
