// One file copied by CopyFileEx (what Explorer uses: attributes, alternate streams, sparse files and server-side
// copies on SMB come with it), with progress events and cancellation. Each copy has a thread of its own: a copy to a
// slow share can take minutes, and the pool is for quick work.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

namespace ShellHost {
  static class CopyOp {
    sealed class Job {
      public volatile bool Cancel;
      /// <summary>the BOOL CopyFileEx polls between chunks (native memory: another thread sets it)</summary>
      public IntPtr CancelFlag;
    }
    static readonly Dictionary<long, Job> jobs = new Dictionary<long, Job>();

    delegate uint ProgressRoutine(long total, long done, long streamSize, long streamDone, uint stream, uint reason,
      IntPtr hSource, IntPtr hDest, IntPtr data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CopyFileExW(string src, string dst, ProgressRoutine progress, IntPtr data, IntPtr cancel, uint flags);

    const uint COPY_FILE_FAIL_IF_EXISTS = 0x1;
    const uint PROGRESS_CONTINUE = 0, PROGRESS_CANCEL = 1;
    /// <summary>the attributes that make CopyFileEx refuse to replace an existing file (ERROR_ACCESS_DENIED)</summary>
    const uint BLOCKING = Win.FILE_ATTRIBUTE_READONLY | Win.FILE_ATTRIBUTE_HIDDEN | Win.FILE_ATTRIBUTE_SYSTEM;
    /// <summary>the attributes SetFileAttributes can put back</summary>
    const uint SETTABLE = 0x1 | 0x2 | 0x4 | 0x20 /*ARCHIVE*/ | 0x100 /*TEMPORARY*/ | 0x1000 /*OFFLINE*/ | 0x2000 /*NOT_CONTENT_INDEXED*/;

    public static void Start(long id, string src, string dst, bool overwrite) {
      var job = new Job { CancelFlag = Marshal.AllocHGlobal(4) };
      Marshal.WriteInt32(job.CancelFlag, 0);
      lock (jobs) jobs[id] = job;
      Program.BeginOp();
      var t = new Thread(delegate () {
        try {
          Program.Reply(id, Copy(id, src, dst, overwrite, job));
        } catch (Exception e) {
          Program.Fail(id, e);
        } finally {
          lock (jobs) {
            jobs.Remove(id);
            Marshal.FreeHGlobal(job.CancelFlag);
            job.CancelFlag = IntPtr.Zero;
          }
          Program.EndOp();
        }
      });
      t.IsBackground = true;
      t.Name = "copy";
      t.Start();
    }

    /// <summary>Stop the copy `target` (the id of its copyFile request); unknown or finished ids are ignored.</summary>
    public static void Cancel(long target) {
      lock (jobs) {
        Job j;
        if (jobs.TryGetValue(target, out j)) Stop(j);
      }
    }

    /// <summary>
    /// The app went away (stdin closed): stop every copy. Nobody is left to take the file over (rename a `.part` into
    /// place, finish a move), and a copy left to run holds both files open until it is done; each one removes what it
    /// wrote, as a cancel does.
    /// </summary>
    public static void CancelAll() {
      lock (jobs) {
        foreach (var j in jobs.Values) Stop(j);
      }
    }

    /// <summary>Under the jobs lock (the copy's thread frees the flag under it).</summary>
    static void Stop(Job j) {
      j.Cancel = true;
      if (j.CancelFlag != IntPtr.Zero) Marshal.WriteInt32(j.CancelFlag, 1);
    }

    static string Long(string p) { return Listing.LongPath(p.Replace('/', '\\')); }

    static string Progress(long done, long total) {
      return "{\"done\":" + done.ToString(CultureInfo.InvariantCulture) + ",\"total\":" + total.ToString(CultureInfo.InvariantCulture) + "}";
    }

    static string Copy(long id, string src, string dst, bool overwrite, Job job) {
      // stopped before it began (the app went away right after asking): nothing touched yet
      if (job.Cancel) throw new HostError("ECANCELED", "cancelled: " + dst);
      string s = Long(src), d = Long(dst);
      if (string.Equals(s, d, StringComparison.OrdinalIgnoreCase)) throw new HostError("EINVAL", "copy onto itself: " + src);
      uint sa = Win.GetFileAttributesW(s);
      if (sa == Win.INVALID_ATTRIBUTES) throw Listing.ErrorFor(Marshal.GetLastWin32Error(), src);
      if ((sa & Win.FILE_ATTRIBUTE_DIRECTORY) != 0) throw new HostError("EISDIR", "a folder: " + src);
      uint da = Win.GetFileAttributesW(d);
      uint cleared = 0; // the destination's attributes before we took the blocking ones off (0: untouched)
      if (da != Win.INVALID_ATTRIBUTES) {
        if ((da & Win.FILE_ATTRIBUTE_DIRECTORY) != 0) throw overwrite ? new HostError("EISDIR", "a folder: " + dst) : new HostError("EEXIST", "already exists: " + dst);
        if (!overwrite) throw new HostError("EEXIST", "already exists: " + dst);
        // CopyFile will not replace a read-only / hidden / system file (an existing desktop.ini): take those off first
        if ((da & BLOCKING) != 0) {
          uint rest = da & SETTABLE & ~BLOCKING;
          if (Win.SetFileAttributesW(d, rest == 0 ? Win.FILE_ATTRIBUTE_NORMAL : rest)) cleared = da;
        }
      }

      // the destination was opened (created, or an existing one truncated) once the first callback came: from then on
      // a failure or a cancel leaves no half-written file behind, whatever was there before
      bool touched = false;
      long lastTotal = 0;
      long lastEvent = long.MinValue;
      var clock = Stopwatch.StartNew();
      ProgressRoutine cb = delegate (long total, long done, long ss, long sd, uint stream, uint reason, IntPtr hs, IntPtr hd, IntPtr data) {
        touched = true;
        lastTotal = total;
        if (job.Cancel) return PROGRESS_CANCEL;
        long now = clock.ElapsedMilliseconds;
        if (lastEvent == long.MinValue || now - lastEvent >= 150) {
          lastEvent = now;
          Program.Event(id, Progress(done, total));
        }
        return PROGRESS_CONTINUE;
      };
      bool ok = CopyFileExW(s, d, cb, IntPtr.Zero, job.CancelFlag, overwrite ? 0 : COPY_FILE_FAIL_IF_EXISTS);
      int err = ok ? 0 : Marshal.GetLastWin32Error();
      GC.KeepAlive(cb);
      if (ok) {
        Program.Event(id, Progress(lastTotal, lastTotal));
        return "null";
      }

      bool cancelled = job.Cancel || err == 1235 /*ERROR_REQUEST_ABORTED*/;
      if (touched) {
        // CopyFileEx normally deletes what it wrote; whatever it left is a partial file
        uint now = Win.GetFileAttributesW(d);
        if (now != Win.INVALID_ATTRIBUTES && (now & Win.FILE_ATTRIBUTE_DIRECTORY) == 0) {
          if ((now & BLOCKING) != 0) Win.SetFileAttributesW(d, Win.FILE_ATTRIBUTE_NORMAL);
          if (!Win.DeleteFileW(d)) {
            Program.Log("could not remove a partial copy: " + dst);
            if (cleared != 0) Win.SetFileAttributesW(d, cleared & SETTABLE);
          }
        }
      } else if (cleared != 0) {
        Win.SetFileAttributesW(d, cleared & SETTABLE); // the existing file was never opened: as it was
      }
      if (cancelled) throw new HostError("ECANCELED", "cancelled: " + dst);
      throw Listing.ErrorFor(err, err == 80 || err == 183 || err == 112 || err == 39 ? dst : src + " -> " + dst);
    }
  }
}
