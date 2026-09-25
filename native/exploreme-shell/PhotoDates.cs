// When photos were taken (System.Photo.DateTaken), for sorting and grouping a folder of pictures by it. One STA thread
// of its own works through the requests in order: a batch of 2000 files would hold the preview's details worker
// (Thumbs, Kind.Info) for seconds. A property handler that hangs on one file is left behind after 20 s (that file
// counts as "no date") and a fresh thread carries on with the rest. A batch the list no longer needs (the folder was
// left) is dropped by its key (photoDatesCancel), also part-way through.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace ShellHost {
  static class PhotoDates {
    sealed class Job {
      public long Id; public string Key; public List<string> Paths; public int Next;
      /// <summary>answered {cancelled} already: the worker drops it without an answer</summary>
      public bool Cancelled;
      public readonly List<string> Out = new List<string>();
    }

    static readonly object gate = new object();
    /// <summary>batches waiting, oldest first</summary>
    static readonly List<Job> queue = new List<Job>();
    static Job current;
    static Thread worker;
    /// <summary>when the worker started on the file it is reading now (DateTime.MinValue: not on a file)</summary>
    static DateTime fileSince = DateTime.MinValue;
    const int Max = 2000;
    /// <summary>
    /// dates read while batches keep coming (path → taken): a picture asked for again by a batch still waiting (two
    /// panes on one folder, a duplicate in one batch) is read once. Emptied whenever the worker runs out of work.
    /// </summary>
    static readonly Dictionary<string, double> known = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
    const int KnownMax = 20000;

    static readonly Guid IID_IPropertyStore = new Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99");
    static readonly PROPERTYKEY PKEY_Photo_DateTaken = new PROPERTYKEY(new Guid("14B81DA1-0135-4D31-96D9-6CBFC9671A99"), 36867);
    const int GPS_DEFAULT = 0, GPS_FASTPROPERTIESONLY = 0x2;
    /// <summary>OneDrive and other cloud files whose content is not on this PC (reading it would download it)</summary>
    const uint NOT_HERE = Win.FILE_ATTRIBUTE_OFFLINE | Win.FILE_ATTRIBUTE_RECALL_ON_OPEN | Win.FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr pbc, int flags, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pv);

    /// <summary>
    /// Answers [{path, taken}] (ms since 1970 UTC; 0 = no date) for the first 2000 paths, in their order, or
    /// {cancelled:true} when photoDatesCancel names its `key` ("" = none: cannot be cancelled) before it is done.
    /// </summary>
    public static void Enqueue(long id, List<string> paths, string key) {
      if (paths.Count > Max) paths = paths.GetRange(0, Max);
      lock (gate) {
        queue.Add(new Job { Id = id, Key = key ?? "", Paths = paths });
        if (worker == null) {
          StartWorker();
          var dog = new Thread(Watchdog);
          dog.IsBackground = true;
          dog.Name = "photoDates watchdog";
          dog.Start();
        }
        Monitor.PulseAll(gate);
      }
    }

    /// <summary>
    /// Batches with these keys are answered {cancelled} now: a waiting one is dropped, the one being read stops before
    /// its next file (the file in hand cannot be interrupted). Keys already answered, or never asked for, are ignored.
    /// </summary>
    public static void Cancel(List<string> keys) {
      var want = new HashSet<string>(keys);
      want.Remove(""); // (a request without a key)
      if (want.Count == 0) return;
      lock (gate) {
        for (int i = queue.Count - 1; i >= 0; i--) {
          if (!want.Contains(queue[i].Key)) continue;
          Program.Reply(queue[i].Id, "{\"cancelled\":true}");
          queue.RemoveAt(i);
        }
        if (current != null && !current.Cancelled && want.Contains(current.Key)) {
          current.Cancelled = true;
          Program.Reply(current.Id, "{\"cancelled\":true}");
        }
      }
    }

    /// <summary>Under the gate.</summary>
    static void Remember(string path, double taken) {
      if (known.Count >= KnownMax) known.Clear(); // (work never ran out for a long while: start over rather than grow)
      known[path] = taken;
    }

    /// <summary>Under the gate.</summary>
    static void StartWorker() {
      var t = new Thread(Loop);
      t.Name = "photoDates";
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      worker = t;
      fileSince = DateTime.MinValue;
      t.Start();
    }

    static void Watchdog() {
      while (true) {
        Thread.Sleep(2000);
        lock (gate) {
          if (fileSince == DateTime.MinValue || (DateTime.UtcNow - fileSince).TotalSeconds <= 20 || current == null) continue;
          // stuck on current.Paths[current.Next]: give up on that one file and carry on in a new thread
          Program.Log("photoDates: stuck on a file, replacing the worker");
          string p = current.Paths[current.Next];
          Remember(p, 0); // (a batch waiting with the same file would get stuck on it again)
          current.Out.Add(Row(p, 0));
          current.Next++;
          StartWorker();
          Monitor.PulseAll(gate);
        }
      }
    }

    static string Row(string path, double taken) { return J.Obj("path", J.Q(path), "taken", J.N(taken)); }

    static void Loop() {
      var me = Thread.CurrentThread;
      while (true) {
        Job j;
        lock (gate) {
          while (worker == me && current == null && queue.Count == 0) Monitor.Wait(gate);
          if (worker != me) return;
          if (current == null) {
            current = queue[0];
            queue.RemoveAt(0);
          }
          j = current;
        }
        while (true) {
          string p;
          lock (gate) {
            if (worker != me) return; // replaced while on a file: the new thread has this job now
            if (j.Cancelled || j.Next >= j.Paths.Count) break;
            p = j.Paths[j.Next];
            double seen;
            if (known.TryGetValue(p, out seen)) {
              j.Out.Add(Row(p, seen));
              j.Next++;
              continue;
            }
            fileSince = DateTime.UtcNow;
          }
          double taken = 0;
          try { taken = Taken(p); } catch { }
          lock (gate) {
            if (worker != me) return;
            fileSince = DateTime.MinValue;
            Remember(p, taken);
            j.Out.Add(Row(p, taken));
            j.Next++;
          }
        }
        lock (gate) {
          if (worker != me) return;
          current = null;
          if (queue.Count == 0) known.Clear(); // nothing waits that could ask for these again
          if (j.Cancelled) continue; // answered when it was cancelled
        }
        Program.Reply(j.Id, J.Arr(j.Out));
      }
    }

    static double Taken(string path) {
      uint at = Win.GetFileAttributesW(Listing.LongPath(path));
      if (at == Win.INVALID_ATTRIBUTES || (at & Win.FILE_ATTRIBUTE_DIRECTORY) != 0) return 0;
      // not on this PC: only what Windows already knows without the content (the cloud provider's or the cache's)
      int flags = (at & NOT_HERE) != 0 ? GPS_FASTPROPERTIESONLY : GPS_DEFAULT;
      IPropertyStore store;
      Guid g = IID_IPropertyStore;
      if (SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, flags, ref g, out store) != 0 || store == null) return 0;
      try {
        PROPERTYKEY k = PKEY_Photo_DateTaken;
        PROPVARIANT pv;
        if (store.GetValue(ref k, out pv) != 0) return 0;
        try {
          if (pv.vt != 64 /*VT_FILETIME*/) return 0;
          long ft = pv.p1.ToInt64();
          return ft > 0 ? Math.Round((double)(ft - 116444736000000000L) / 10000) : 0;
        } finally {
          PropVariantClear(ref pv);
        }
      } finally {
        Marshal.ReleaseComObject(store);
      }
    }
  }
}
