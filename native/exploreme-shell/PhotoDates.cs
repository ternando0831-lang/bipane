// When photos were taken (System.Photo.DateTaken), for sorting and grouping a folder of pictures by it — and, read from
// the same property store in the same pass (0.14), a picture's or a video's size in pixels and a video's or a sound's
// length, for the 寸法 and 長さ columns. One STA thread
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
    /// <summary>what is read of one file: taken (ms since 1970 UTC), width and height (px), length (ms); 0 = none</summary>
    struct Media { public double Taken; public uint W, H; public double Dur; }

    /// <summary>
    /// what was read while batches keep coming (path → media): a picture asked for again by a batch still waiting (two
    /// panes on one folder, a duplicate in one batch) is read once. Emptied whenever the worker runs out of work.
    /// </summary>
    static readonly Dictionary<string, Media> known = new Dictionary<string, Media>(StringComparer.OrdinalIgnoreCase);
    const int KnownMax = 20000;

    static readonly Guid IID_IPropertyStore = new Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99");
    static readonly PROPERTYKEY PKEY_Photo_DateTaken = new PROPERTYKEY(new Guid("14B81DA1-0135-4D31-96D9-6CBFC9671A99"), 36867);
    // System.Image.HorizontalSize / VerticalSize, System.Video.FrameWidth / FrameHeight (VT_UI4), System.Media.Duration
    // (VT_UI8, in 100 ns)
    static readonly Guid FMTID_Image = new Guid("6444048F-4C8B-11D1-8B70-080036B11A03");
    static readonly Guid FMTID_Video = new Guid("64440491-4C8B-11D1-8B70-080036B11A03");
    static readonly Guid FMTID_Media = new Guid("64440490-4C8B-11D1-8B70-080036B11A03");
    static readonly PROPERTYKEY PKEY_Image_Width = new PROPERTYKEY(FMTID_Image, 3);
    static readonly PROPERTYKEY PKEY_Image_Height = new PROPERTYKEY(FMTID_Image, 4);
    static readonly PROPERTYKEY PKEY_Video_Width = new PROPERTYKEY(FMTID_Video, 3);
    static readonly PROPERTYKEY PKEY_Video_Height = new PROPERTYKEY(FMTID_Video, 4);
    static readonly PROPERTYKEY PKEY_Media_Duration = new PROPERTYKEY(FMTID_Media, 3);
    const int GPS_DEFAULT = 0, GPS_FASTPROPERTIESONLY = 0x2;
    /// <summary>OneDrive and other cloud files whose content is not on this PC (reading it would download it)</summary>
    const uint NOT_HERE = Win.FILE_ATTRIBUTE_OFFLINE | Win.FILE_ATTRIBUTE_RECALL_ON_OPEN | Win.FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr pbc, int flags, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pv);

    /// <summary>
    /// Answers [{path, taken, w, h, dur}] (taken: ms since 1970 UTC; w / h: pixels; dur: ms; 0 = none) for the first 2000
    /// paths, in their order, or {cancelled:true} when photoDatesCancel names its `key` ("" = none: cannot be cancelled)
    /// before it is done.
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
    static void Remember(string path, Media m) {
      if (known.Count >= KnownMax) known.Clear(); // (work never ran out for a long while: start over rather than grow)
      known[path] = m;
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
          Remember(p, new Media()); // (a batch waiting with the same file would get stuck on it again)
          current.Out.Add(Row(p, new Media()));
          current.Next++;
          StartWorker();
          Monitor.PulseAll(gate);
        }
      }
    }

    static string Row(string path, Media m) {
      return J.Obj("path", J.Q(path), "taken", J.N(m.Taken), "w", J.N(m.W), "h", J.N(m.H), "dur", J.N(m.Dur));
    }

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
            Media seen;
            if (known.TryGetValue(p, out seen)) {
              j.Out.Add(Row(p, seen));
              j.Next++;
              continue;
            }
            fileSince = DateTime.UtcNow;
          }
          var m = new Media();
          try { m = Read(p); } catch { }
          lock (gate) {
            if (worker != me) return;
            fileSince = DateTime.MinValue;
            Remember(p, m);
            j.Out.Add(Row(p, m));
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

    static Media Read(string path) {
      var m = new Media();
      uint at = Win.GetFileAttributesW(Listing.LongPath(path));
      if (at == Win.INVALID_ATTRIBUTES || (at & Win.FILE_ATTRIBUTE_DIRECTORY) != 0) return m;
      // not on this PC: only what Windows already knows without the content (the cloud provider's or the cache's)
      int flags = (at & NOT_HERE) != 0 ? GPS_FASTPROPERTIESONLY : GPS_DEFAULT;
      IPropertyStore store;
      Guid g = IID_IPropertyStore;
      if (SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, flags, ref g, out store) != 0 || store == null) return m;
      try {
        long ft = Value(store, PKEY_Photo_DateTaken, 64 /*VT_FILETIME*/);
        if (ft > 0) m.Taken = Math.Round((double)(ft - 116444736000000000L) / 10000);
        m.W = (uint)Value(store, PKEY_Image_Width, 19 /*VT_UI4*/);
        m.H = (uint)Value(store, PKEY_Image_Height, 19);
        if (m.W == 0 || m.H == 0) {
          m.W = (uint)Value(store, PKEY_Video_Width, 19);
          m.H = (uint)Value(store, PKEY_Video_Height, 19);
        }
        long dur = Value(store, PKEY_Media_Duration, 21 /*VT_UI8*/);
        if (dur > 0) m.Dur = Math.Round((double)dur / 10000);
      } finally {
        Marshal.ReleaseComObject(store);
      }
      return m;
    }

    /// <summary>A number property of type `vt` (VT_FILETIME / VT_UI8: all 8 bytes; VT_UI4: the low 4); 0 when it is
    /// missing or of another type</summary>
    static long Value(IPropertyStore store, PROPERTYKEY key, ushort vt) {
      PROPVARIANT pv;
      if (store.GetValue(ref key, out pv) != 0) return 0;
      try {
        if (pv.vt != vt) return 0;
        long v = pv.p1.ToInt64();
        return vt == 19 ? (v & 0xFFFFFFFFL) : v;
      } finally {
        PropVariantClear(ref pv);
      }
    }
  }
}
