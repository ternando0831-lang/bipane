// Shell icons (system image list, per extension) and thumbnails (IShellItemImageFactory; photos it has not cached are
// decoded here) as data URLs, and the preview's other per-file requests (decoded pictures, details, programs'
// signatures) in queues it can cancel by key.
// Icons have their own STA thread so a slow thumbnail provider can never hold up the list's icons.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace ShellHost {
  static class Thumbs {
    /// <summary>Op: "thumb" (shell thumbnail), "image" (WicImage), "details" (Props), "fileInfo" / "certs" (FileInfoOp)
    /// — icons use Mode instead. Urgent: the preview's own (the item on show), ahead of the list's.</summary>
    class Job { public long Id; public string Key; public string Path; public int Px; public bool CacheOnly; public bool IsIcon; public bool Urgent; public bool Folder; public string Mode; public string Op; public DateTime Queued; }

    static readonly object gate = new object();
    /// <summary>
    /// shell thumbnails and pictures decoded for the preview (both read and decode files). The preview's (urgent) first,
    /// then the list's in the order they came: the page sends the rows on screen first, top to bottom, and only as many
    /// as the workers can take next (thumbs.ts) — taking the newest first, a screen filled from the bottom up, rows below
    /// the screen first: 9 s for a screen of phone DNGs, the top-left one last (measured 2026-10-07)
    /// </summary>
    static readonly List<Job> thumbQueue = new List<Job>();
    /// <summary>
    /// folders' pictures (the folder with a look inside: Windows reads into the folder and makes a picture of what it
    /// finds, as costly as a file's thumbnail), oldest first, on workers of their own: behind the file thumbnails, two
    /// at a time and only once those were done, a screen of folders took 0.66 s when Windows had not seen the pictures
    /// inside (2026-10-07). On the same workers they made the files' thumbnails wait (2026-09-29); beside them they only
    /// share the processor
    /// </summary>
    static readonly List<Job> folderQueue = new List<Job>();
    /// <summary>the preview's details (property handlers): their own worker so they never wait behind a screen of
    /// thumbnails, and a stuck handler is replaced by the watchdog like any other</summary>
    static readonly List<Job> infoQueue = new List<Job>();
    /// <summary>programs' version and signature, certificate files: a signature check reads (hashes) a whole installer,
    /// so these take turns on one worker of their own, newest first, and ones the preview has left are dropped by key
    /// — on the pool every selected installer was hashed at once, to the end</summary>
    static readonly List<Job> inspectQueue = new List<Job>();
    /// <summary>type icons (by extension, no disk access): always quick</summary>
    static readonly List<Job> iconQueue = new List<Job>();
    /// <summary>an item's own icon (drives, shortcuts, customised folders) reads the item: a disconnected network drive
    /// can hold it for many seconds, so these wait in their own line and never hold up the list's type icons</summary>
    static readonly List<Job> fileIconQueue = new List<Job>();
    enum Kind { Thumb, Folder, Icon, FileIcon, Info, Inspect }
    /// <summary>keys cancelled while their job was running: that job answers {cancelled} instead of its (large) result</summary>
    static readonly HashSet<string> cancelled = new HashSet<string>();
    /// <summary>keys of the thumbnail / image / details / fileInfo / certs jobs being worked on now, with how many</summary>
    static readonly Dictionary<string, int> runningKeys = new Dictionary<string, int>();
    /// <summary>icon PNGs by system image list index and size; the oldest go first past the cap</summary>
    static readonly Dictionary<string, string> iconPngByIndex = new Dictionary<string, string>();
    static readonly Queue<string> iconPngOrder = new Queue<string>();
    const int IconCacheMax = 3000;
    /// <summary>when each worker picked up its current job (watchdog)</summary>
    static readonly Dictionary<Thread, DateTime> busySince = new Dictionary<Thread, DateTime>();
    /// <summary>each worker's current job: one the watchdog gives up on gives its key back (runningKeys) with it</summary>
    static readonly Dictionary<Thread, Job> working = new Dictionary<Thread, Job>();
    /// <summary>workers replaced by the watchdog: refused DecodeBudget so a resumed stuck thread cannot deadlock the pool</summary>
    static readonly HashSet<Thread> abandonedThreads = new HashSet<Thread>();

    /// <summary>The current worker is still at it (waiting its turn for memory: WicImage's DecodeBudget), not hanging.</summary>
    internal static void StillWorking() {
      lock (gate) {
        var me = Thread.CurrentThread;
        if (busySince.ContainsKey(me)) busySince[me] = DateTime.UtcNow;
      }
    }

    /// <summary>True when the watchdog has already abandoned and replaced this worker thread.</summary>
    internal static bool IsAbandoned(Thread t) {
      lock (gate) return abandonedThreads.Contains(t);
    }

    /// <summary>A job with `key` is no longer running (done, or its worker given up on); true when it was cancelled
    /// meanwhile. Under `gate`.</summary>
    static bool KeyDone(string key) {
      int n;
      runningKeys.TryGetValue(key, out n);
      bool wasCancelled = cancelled.Contains(key);
      if (n <= 1) {
        runningKeys.Remove(key);
        cancelled.Remove(key); // consumed: the last job with this key is done
      } else runningKeys[key] = n - 1;
      return wasCancelled;
    }

    /// <summary>
    /// How many of each. Photos Windows has not cached are decoded here, on every thumbnail worker at once (ThumbJson —
    /// Windows makes uncached thumbnails one at a time for the whole system, however many ask), so more workers fill a
    /// screen sooner: half the logical processors, 3 to 6. Folders' pictures (Windows' own; from its cache they come
    /// side by side): a quarter, 2 to 4. Items' own icons read an exe or a shortcut each: 2.
    /// EXPLOREME_THUMB_WORKERS / EXPLOREME_FOLDER_WORKERS override (measuring).
    /// </summary>
    public static void Start() {
      int cpus = Environment.ProcessorCount;
      int thumbs = Workers("EXPLOREME_THUMB_WORKERS", Math.Max(3, Math.Min(6, cpus / 2)));
      int folders = Workers("EXPLOREME_FOLDER_WORKERS", Math.Max(2, Math.Min(4, cpus / 4)));
      for (int i = 0; i < thumbs; i++) StartWorker(Kind.Thumb);
      for (int i = 0; i < folders; i++) StartWorker(Kind.Folder);
      StartWorker(Kind.Icon);
      StartWorker(Kind.FileIcon);
      StartWorker(Kind.FileIcon);
      StartWorker(Kind.Info);
      StartWorker(Kind.Inspect);
      // which photos are made here depends on the codecs: known before the first thumbnail is asked for
      ThreadPool.QueueUserWorkItem(delegate {
        try { WicImage.ExtensionSet(); } catch { }
      });
      var dog = new Thread(Watchdog);
      dog.IsBackground = true;
      dog.Start();
    }

    static int Workers(string env, int def) {
      int n;
      return int.TryParse(Environment.GetEnvironmentVariable(env), out n) && n >= 1 && n <= 32 ? n : def;
    }

    static void StartWorker(Kind kind) {
      var t = new Thread(delegate () { WorkerLoop(kind); });
      t.Name = kind.ToString();
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      t.Start();
    }

    /// <summary>A thumbnail provider that hangs would starve the pool: abandon that thread and start a fresh one.</summary>
    static void Watchdog() {
      while (true) {
        Thread.Sleep(2000);
        var stuck = new List<Thread>();
        lock (gate) {
          foreach (var kv in busySince) if ((DateTime.UtcNow - kv.Value).TotalSeconds > 20) stuck.Add(kv.Key);
          foreach (var t in stuck) {
            busySince.Remove(t);
            abandonedThreads.Add(t);
            // (counted out here: a stuck thumbnail must not hold Windows' own making of the photos back for good)
            if (t.Name == "Thumb" || t.Name == "Folder") foreground--;
            if (t == warmer) warmer = null;
            // its job's key goes too: left in runningKeys, a later job with that key was answered {cancelled} (R5)
            Job sj;
            if (working.TryGetValue(t, out sj)) {
              working.Remove(t);
              if (!sj.IsIcon) KeyDone(sj.Key);
            }
          }
          Monitor.PulseAll(gate);
        }
        foreach (var t in stuck) {
          Program.Log("worker stuck, replacing " + t.Name);
          // (outside gate: the budget's lock is taken before this one, never after)
          WicImage.WriteOffBudget(t);
          if (t.Name == "Warm") {
            lock (gate) {
              if (warmer == null && warmQueue.Count > 0) StartWarmerLocked();
            }
          } else {
            StartWorker((Kind)Enum.Parse(typeof(Kind), t.Name));
          }
        }
      }
    }

    public static void Icon(long id, Args a) {
      var j = new Job { Id = id, Key = a.StrOr("key", ""), Path = a.Str("path"), Px = a.Int("px", 16), Mode = a.StrOr("mode", "ext"), IsIcon = true, Queued = DateTime.UtcNow };
      lock (gate) { (j.Mode == "file" ? fileIconQueue : iconQueue).Add(j); Monitor.PulseAll(gate); }
    }

    /// <summary>
    /// `op`: "thumb" / "image" go to the thumbnail workers ("thumb" with `folder`: to the folder workers), "details" to
    /// the info worker, "fileInfo" / "certs" to the inspect worker. `key` (optional) is what thumbCancel names to drop
    /// the request; `urgent`: the preview's own, taken before the list's.
    /// </summary>
    public static void Enqueue(long id, Args a, string op) {
      var j = new Job {
        Id = id, Key = a.StrOr("key", ""), Path = a.Str("path"), Px = a.Int("px", 96), CacheOnly = a.Bool("cacheOnly"), Urgent = a.Bool("urgent"),
        Folder = op == "thumb" && a.Bool("folder"), Op = op, Queued = DateTime.UtcNow
      };
      lock (gate) {
        cancelled.Remove(j.Key);
        var q = op == "details" ? infoQueue : op == "fileInfo" || op == "certs" ? inspectQueue : j.Folder ? folderQueue : thumbQueue;
        q.Add(j);
        Monitor.PulseAll(gate);
      }
    }

    /// <summary>The next job of a queue: thumbnails — the newest urgent one, else the oldest; the preview's details and
    /// programs' signatures — the newest (the item on show); icons and folders' pictures — the oldest.</summary>
    static int Next(Kind kind, List<Job> q) {
      if (kind == Kind.Thumb) {
        for (int i = q.Count - 1; i >= 0; i--) if (q[i].Urgent) return i;
        return 0;
      }
      return kind == Kind.Info || kind == Kind.Inspect ? q.Count - 1 : 0;
    }

    /// <summary>
    /// Queued jobs with these keys are answered {cancelled} and dropped; a running one answers {cancelled} when it is
    /// done (it cannot be stopped part-way). Keys of jobs already answered, or never asked for, are ignored — nothing
    /// is kept for them.
    /// </summary>
    public static void Cancel(List<string> keys) {
      lock (gate) {
        var want = new HashSet<string>(keys);
        // answer queued ones right away so the main process does not keep them pending
        foreach (var q in new[] { thumbQueue, folderQueue, infoQueue, inspectQueue }) {
          for (int i = q.Count - 1; i >= 0; i--) {
            if (want.Contains(q[i].Key)) {
              Program.Reply(q[i].Id, "{\"cancelled\":true}");
              q.RemoveAt(i);
            }
          }
        }
        foreach (var k in want) if (runningKeys.ContainsKey(k)) cancelled.Add(k);
      }
    }

    static void WorkerLoop(Kind kind) {
      bool icons = kind == Kind.Icon || kind == Kind.FileIcon;
      while (true) {
        Job j;
        lock (gate) {
          var q = kind == Kind.Thumb ? thumbQueue : kind == Kind.Folder ? folderQueue : kind == Kind.Info ? infoQueue :
            kind == Kind.Inspect ? inspectQueue : kind == Kind.Icon ? iconQueue : fileIconQueue;
          while (q.Count == 0) Monitor.Wait(gate);
          int idx = Next(kind, q);
          j = q[idx];
          q.RemoveAt(idx);
          if (!icons) {
            int n;
            runningKeys.TryGetValue(j.Key, out n);
            runningKeys[j.Key] = n + 1;
          }
          busySince[Thread.CurrentThread] = DateTime.UtcNow;
          working[Thread.CurrentThread] = j;
          if (kind == Kind.Thumb || kind == Kind.Folder) {
            foreground++;
            lastForeground = clock.ElapsedMilliseconds;
          }
        }
        string result = null;
        Exception error = null;
        try {
          result = icons ? IconJson(j) : j.Op == "image" ? WicImage.Render(j.Path, j.Px) : j.Op == "details" ? Props.Get(j.Path) :
            j.Op == "fileInfo" ? FileInfoOp.Exe(j.Path) : j.Op == "certs" ? FileInfoOp.Certs(j.Path) : ThumbJson(j);
        } catch (Exception e) {
          error = e;
        }
        bool abandoned, wasCancelled = false;
        lock (gate) {
          abandoned = !busySince.ContainsKey(Thread.CurrentThread);
          // (given up on: the watchdog gave its key back already)
          if (!icons && !abandoned) wasCancelled = KeyDone(j.Key);
          busySince.Remove(Thread.CurrentThread);
          working.Remove(Thread.CurrentThread);
          if (!abandoned && (kind == Kind.Thumb || kind == Kind.Folder)) {
            foreground--;
            lastForeground = clock.ElapsedMilliseconds;
            Monitor.PulseAll(gate);
          }
        }
        // a list thumbnail dropped while it was being made still goes back (small, and the page keeps it: the row may
        // scroll back — a phone DNG is 0.4 s of work); anything else dropped answers {cancelled}
        bool keep = wasCancelled && j.Op == "thumb" && !j.Urgent && error == null && result != null && result.StartsWith("{\"url\"");
        if (wasCancelled && !keep) Program.Reply(j.Id, "{\"cancelled\":true}");
        else if (error != null) Program.Fail(j.Id, error);
        else Program.Reply(j.Id, result);
        if (abandoned) {
          lock (gate) abandonedThreads.Remove(Thread.CurrentThread);
          return; // the watchdog already started a replacement
        }
      }
    }

    // ---------- icons ----------
    const uint SHGFI_SYSICONINDEX = 0x4000, SHGFI_USEFILEATTRIBUTES = 0x10;
    static readonly Guid IID_IImageList = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");
    static readonly int[] listIds = { 1, 0, 2, 4 }; // SMALL, LARGE, EXTRALARGE, JUMBO
    static int[] listSizes;

    static int[] ListSizes() {
      if (listSizes != null) return listSizes;
      var sizes = new int[listIds.Length];
      for (int i = 0; i < listIds.Length; i++) {
        sizes[i] = new[] { 16, 32, 48, 256 }[i];
        try {
          UseImageList(listIds[i], delegate (IImageList il) {
            IntPtr h = IntPtr.Zero;
            il.GetIcon(0, 1, ref h);
            if (h != IntPtr.Zero) {
              using (var ico = System.Drawing.Icon.FromHandle(h)) sizes[i] = ico.Width;
              Win.DestroyIcon(h);
            }
          });
        } catch { }
      }
      listSizes = sizes;
      return sizes;
    }

    static string IconJson(Job j) {
      if (Mtp.IsMtpPath(j.Path) && j.Mode == "file") {
        IntPtr hbm;
        if (!Mtp.TryGetHbitmap(j.Path, j.Px, false, false, out hbm)) throw new HostError("ENOICON", "no mtp icon");
        try {
          bool alpha;
          using (var bmp = FromHbitmap32(hbm, out alpha)) return J.Obj("url", J.Q(ToDataUrl(bmp, true)), "index", "-1");
        } finally {
          Win.DeleteObject(hbm);
        }
      }
      var fi = new SHFILEINFO();
      uint cb = (uint)Marshal.SizeOf(fi);
      IntPtr ok;
      if (j.Mode == "dir") ok = Win.SHGetFileInfoW("folder", Win.FILE_ATTRIBUTE_DIRECTORY, ref fi, cb, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES);
      // plain path: SHGetFileInfo does not understand the \\?\ form (it answers with the generic document icon)
      else if (j.Mode == "file") ok = Win.SHGetFileInfoW(j.Path, 0, ref fi, cb, SHGFI_SYSICONINDEX);
      else ok = Win.SHGetFileInfoW(System.IO.Path.GetFileName(j.Path), Win.FILE_ATTRIBUTE_NORMAL, ref fi, cb, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES);
      if (ok == IntPtr.Zero && j.Mode == "file") {
        // unreachable drive root or custom folder: never fall back to FILE_ATTRIBUTE_NORMAL + GetFileName (which returns
        // a generic document icon or a fake extension icon for a dotted folder name and poisons the cache)
        bool driveRoot = j.Path != null && j.Path.Length >= 2 && j.Path.Length <= 3 && j.Path[1] == ':' && char.IsLetter(j.Path[0]);
        if (!driveRoot) {
          uint at = Win.GetFileAttributesW(Listing.LongPath(j.Path));
          if (at != Win.INVALID_ATTRIBUTES && (at & Win.FILE_ATTRIBUTE_DIRECTORY) != 0)
            ok = Win.SHGetFileInfoW("folder", Win.FILE_ATTRIBUTE_DIRECTORY, ref fi, cb, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES);
          else if (at != Win.INVALID_ATTRIBUTES)
            ok = Win.SHGetFileInfoW(System.IO.Path.GetFileName(j.Path), Win.FILE_ATTRIBUTE_NORMAL, ref fi, cb, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES);
        }
      }
      if (ok == IntPtr.Zero) throw new HostError("ENOICON", "no icon");
      string cacheKey = fi.iIcon + "@" + j.Px;
      string png;
      lock (iconPngByIndex) iconPngByIndex.TryGetValue(cacheKey, out png);
      if (png == null) {
        using (var bmp = IconBitmap(fi.iIcon, j.Px)) png = ToDataUrl(bmp, true);
        lock (iconPngByIndex) {
          if (!iconPngByIndex.ContainsKey(cacheKey)) {
            iconPngOrder.Enqueue(cacheKey);
            while (iconPngOrder.Count > IconCacheMax) iconPngByIndex.Remove(iconPngOrder.Dequeue());
          }
          iconPngByIndex[cacheKey] = png;
        }
      }
      return J.Obj("url", J.Q(png), "index", fi.iIcon.ToString());
    }

    static Bitmap IconBitmap(int index, int px) {
      var sizes = ListSizes();
      int pick = sizes.Length - 1;
      for (int i = 0; i < sizes.Length; i++) if (sizes[i] >= px) { pick = i; break; }
      Bitmap src = ListIcon(listIds[pick], index);
      // JUMBO: icons that only have a 48px image come back as a small picture in the corner of 256x256
      if (listIds[pick] == 4 && src != null && OnlyTopLeft(src, sizes[2])) {
        src.Dispose();
        src = ListIcon(2, index);
      }
      if (src == null) throw new HostError("ENOICON", "no icon image");
      if (src.Width == px && src.Height == px) return src;
      var dst = new Bitmap(px, px, PixelFormat.Format32bppArgb);
      using (var g = Graphics.FromImage(dst)) {
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.CompositingQuality = CompositingQuality.HighQuality;
        g.DrawImage(src, new Rectangle(0, 0, px, px));
      }
      src.Dispose();
      return dst;
    }

    static Bitmap ListIcon(int list, int index) {
      Bitmap result = null;
      UseImageList(list, delegate (IImageList il) {
        IntPtr h = IntPtr.Zero;
        il.GetIcon(index, 1 /*ILD_TRANSPARENT*/, ref h);
        if (h == IntPtr.Zero) return;
        try {
          using (var ico = System.Drawing.Icon.FromHandle(h)) result = ico.ToBitmap();
        } finally {
          Win.DestroyIcon(h);
        }
      });
      return result;
    }

    delegate void ImageListUse(IImageList il);
    /// <summary>
    /// The system image list is one object for the whole process, and the CLR keeps a single wrapper per COM pointer,
    /// bound to the apartment that made it first. Two icon threads (type icons, items' own icons) would then share
    /// one wrapper across apartments, which fails (E_NOINTERFACE: the image list cannot be marshalled). So every use
    /// gets its own wrapper on the calling thread, released right after.
    /// </summary>
    static void UseImageList(int list, ImageListUse use) {
      Guid g = IID_IImageList;
      IntPtr p;
      if (Win.SHGetImageList(list, ref g, out p) != 0 || p == IntPtr.Zero) return;
      object o = null;
      try {
        o = Marshal.GetUniqueObjectForIUnknown(p);
        use((IImageList)o);
      } finally {
        if (o != null) Marshal.ReleaseComObject(o);
        Marshal.Release(p);
      }
    }

    static bool OnlyTopLeft(Bitmap b, int edge) {
      for (int y = 0; y < b.Height; y += 4)
        for (int x = 0; x < b.Width; x += 4)
          if ((x >= edge || y >= edge) && b.GetPixel(x, y).A != 0) return false;
      return true;
    }

    // ---------- thumbnails ----------
    static readonly Guid IID_IShellItemImageFactory = new Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B");
    const int SIIGBF_THUMBNAILONLY = 0x8, SIIGBF_INCACHEONLY = 0x10;

    /// <summary>EXPLOREME_THUMB_TRACE=1: each thumbnail's way and time on stderr (measuring)</summary>
    static readonly bool traceThumbs = Environment.GetEnvironmentVariable("EXPLOREME_THUMB_TRACE") == "1";

    /// <summary>
    /// A file's thumbnail or a folder's picture. A photo Windows has not cached is made here (WicImage.Thumb: Windows
    /// would make it one at a time for the whole system) and then handed to Windows to make too, once nothing else is
    /// asked (Warm): what is in its cache comes from there, as Explorer shows it. Everything else — videos, documents,
    /// folders, online-only files — is Windows' own.
    /// </summary>
    static string ThumbJson(Job j) {
      if (Mtp.IsMtpPath(j.Path)) {
        IntPtr hbm;
        if (!Mtp.TryGetHbitmap(j.Path, j.Px, true, j.CacheOnly, out hbm)) return "{\"none\":true}";
        try {
          bool alpha;
          using (var b = FromHbitmap32(hbm, out alpha))
            return J.Obj("url", J.Q(ToDataUrl(b, alpha)), "w", b.Width.ToString(), "h", b.Height.ToString());
        } finally {
          Win.DeleteObject(hbm);
        }
      }
      var sw = traceThumbs ? System.Diagnostics.Stopwatch.StartNew() : null;
      string way = "windows", result = null;
      Own kind = !j.Folder && !j.CacheOnly && j.Op == "thumb" ? OwnKind(j.Path) : Own.No;
      if (kind != Own.No) {
        // RAW: the Windows cache probe costs ~60-70 ms on an uncached RAW and falls through to WIC anyway.
        // WIC-cheap photos (JPEG/PNG/WebP/GIF/BMP): WIC is faster than even a cache hit (30-40 vs 81-105 ms).
        // Other photos (HEIC/TIFF/AVIF) keep the Windows cache lookup and Warm.
        string ext = ExtOf(j.Path);
        bool skipProbe = kind == Own.Raw || (kind == Own.Photo && wicCheapExts.Contains(ext));
        if (!skipProbe) {
          result = ShellImage(j.Path, j.Px, true);
          way = "cache";
        }
        if (result == null) {
          try {
            result = WicImage.Thumb(j.Path, j.Px, kind == Own.Raw);
            way = "here";
          } catch (Exception) {
            // unreadable here (locked, broken, a codec that gave up): Windows' answer, as before
          }
          // Do not Warm formats that never read the Windows cache: RAW and WIC-cheap photos.
          if (result != null && !skipProbe) Warm(j.Path, j.Px);
        }
      }
      if (result == null) {
        result = ShellImage(j.Path, j.Px, j.CacheOnly) ?? "{\"none\":true}";
        way = "windows";
      }
      if (sw != null) Program.Log("thumb " + way + " " + sw.Elapsed.TotalMilliseconds.ToString("F0") + " ms t" + Thread.CurrentThread.ManagedThreadId + " " + System.IO.Path.GetFileName(j.Path));
      return result;
    }

    /// <summary>Windows' thumbnail (or folder picture) at `px`; `cacheOnly`: only one it has cached. Null when there is
    /// none (or the item is not there).</summary>
    static string ShellImage(string path, int px, bool cacheOnly) {
      object o;
      Guid g = IID_IShellItemImageFactory;
      try {
        Win.SHCreateItemFromParsingName(path, IntPtr.Zero, ref g, out o);
      } catch (Exception) {
        return null;
      }
      try {
        IntPtr hbm;
        int flags = SIIGBF_THUMBNAILONLY | (cacheOnly ? SIIGBF_INCACHEONLY : 0);
        int hr = ((IShellItemImageFactory)o).GetImage(new SIZE(px, px), flags, out hbm);
        if (hr != 0 || hbm == IntPtr.Zero) return null;
        try {
          bool alpha;
          using (var b = FromHbitmap32(hbm, out alpha))
            return J.Obj("url", J.Q(ToDataUrl(b, alpha)), "w", b.Width.ToString(), "h", b.Height.ToString());
        } finally {
          Win.DeleteObject(hbm);
        }
      } finally {
        Marshal.ReleaseComObject(o);
      }
    }

    // ---------- photos made here ----------
    enum Own { No, Photo, Raw }
    static readonly HashSet<string> photoExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      ".jpg", ".jpeg", ".jpe", ".jfif", ".png", ".bmp", ".dib", ".gif", ".tif", ".tiff", ".webp", ".heic", ".heif", ".hif", ".avif", ".jxr", ".wdp", ".hdp"
    };
    // Formats WIC decodes faster than a Windows thumbnail cache hit (JPEG 30-40 ms vs 81-105 ms hit): skip the
    // shell probe and Warm. HEIC/TIFF/AVIF stay on Windows' cache (HEIC cache hit 32-51 ms vs 805-2387 ms direct).
    static readonly HashSet<string> wicCheapExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      ".jpg", ".jpeg", ".jpe", ".jfif", ".png", ".bmp", ".dib", ".gif", ".webp"
    };
    static readonly HashSet<string> rawExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      ".dng", ".cr2", ".cr3", ".crw", ".nef", ".nrw", ".arw", ".srf", ".sr2", ".orf", ".rw2", ".raf", ".pef", ".srw", ".3fr", ".erf", ".kdc",
      ".mos", ".mrw", ".x3f", ".iiq", ".rwl", ".dcr"
    };

    /// <summary>Whether a file is a photo this PC's codecs decode (and whether it is a camera RAW).</summary>
    static string ExtOf(string path) {
      int dot = path.LastIndexOf('.');
      if (dot < 0 || dot < path.LastIndexOf('\\')) return string.Empty;
      return path.Substring(dot);
    }

    static Own OwnKind(string path) {
      string ext = ExtOf(path);
      if (ext.Length == 0) return Own.No;
      bool raw = rawExts.Contains(ext);
      if (!raw && !photoExts.Contains(ext)) return Own.No;
      SortedSet<string> codecs;
      try {
        codecs = WicImage.ExtensionSet();
      } catch {
        return Own.No;
      }
      return !codecs.Contains(ext.ToLowerInvariant()) ? Own.No : raw ? Own.Raw : Own.Photo;
    }

    /// <summary>photos made here, for Windows to make as well (into its cache) once nothing else is asked: one at a time,
    /// the latest first, at most 1000 waiting. Files on fixed drives only (no second read over the network).</summary>
    static readonly List<KeyValuePair<string, int>> warmQueue = new List<KeyValuePair<string, int>>();
    static readonly HashSet<string> warmWaiting = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    /// <summary>thumbnail / folder workers busy now, and when one last started or finished (ms on `clock`)</summary>
    static int foreground;
    static long lastForeground;
    static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    /// <summary>how long the thumbnails and folders' pictures must have been quiet before Windows is given one to make</summary>
    const int WarmQuietMs = 1500;
    static Thread warmer;

    static void Warm(string path, int px) {
      if (path.Length < 3 || path[1] != ':' || Win.GetDriveTypeW(path.Substring(0, 3)) != 3 /*DRIVE_FIXED*/) return;
      lock (gate) {
        if (!warmWaiting.Add(path)) return;
        warmQueue.Add(new KeyValuePair<string, int>(path, px));
        if (warmQueue.Count > 1000) {
          warmWaiting.Remove(warmQueue[0].Key);
          warmQueue.RemoveAt(0);
        }
        if (warmer == null) StartWarmerLocked();
        Monitor.PulseAll(gate);
      }
    }

    static void StartWarmerLocked() {
      warmer = new Thread(WarmLoop);
      warmer.Name = "Warm";
      warmer.SetApartmentState(ApartmentState.STA);
      warmer.IsBackground = true;
      warmer.Start();
    }

    static void WarmLoop() {
      while (true) {
        KeyValuePair<string, int> next;
        lock (gate) {
          if (abandonedThreads.Contains(Thread.CurrentThread)) {
            abandonedThreads.Remove(Thread.CurrentThread);
            return;
          }
          for (;;) {
            if (warmQueue.Count > 0 && thumbQueue.Count == 0 && folderQueue.Count == 0 && foreground == 0) {
              long quiet = clock.ElapsedMilliseconds - lastForeground;
              if (quiet >= WarmQuietMs) break;
              Monitor.Wait(gate, (int)(WarmQuietMs - quiet));
            } else Monitor.Wait(gate);
          }
          next = warmQueue[warmQueue.Count - 1];
          warmQueue.RemoveAt(warmQueue.Count - 1);
          warmWaiting.Remove(next.Key);
          busySince[Thread.CurrentThread] = DateTime.UtcNow;
        }
        try {
          ShellImage(next.Key, next.Value, false);
        } catch { }
        lock (gate) {
          bool abandoned = !busySince.ContainsKey(Thread.CurrentThread);
          busySince.Remove(Thread.CurrentThread);
          if (abandoned) {
            abandonedThreads.Remove(Thread.CurrentThread);
            return;
          }
        }
      }
    }

    /// <summary>Image.FromHbitmap drops alpha: copy the 32bpp DIB rows by hand without reading back WriteOnly LockBits.</summary>
    static Bitmap FromHbitmap32(IntPtr hbm, out bool hasAlpha) {
      hasAlpha = false;
      var ds = new DIBSECTION();
      if (Win.GetObjectDib(hbm, Marshal.SizeOf(typeof(DIBSECTION)), ref ds) != Marshal.SizeOf(typeof(DIBSECTION)))
        return System.Drawing.Image.FromHbitmap(hbm); // not a DIB section: GDI+ copes (without alpha)
      var bm = ds.dsBm;
      if (bm.bmBitsPixel != 32 || bm.bmBits == IntPtr.Zero) return System.Drawing.Image.FromHbitmap(hbm);
      int w = bm.bmWidth, h = Math.Abs(bm.bmHeight);
      // IShellItemImageFactory's DIB stores rows top-down even though its header says bottom-up (biHeight > 0):
      // measured 2026-09-23 against the source images' top / bottom bands. Copy rows as stored.
      int rowBytes = w * 4;
      var buf = new byte[rowBytes * h];
      for (int y = 0; y < h; y++) {
        Marshal.Copy(new IntPtr(bm.bmBits.ToInt64() + (long)y * bm.bmWidthBytes), buf, y * rowBytes, rowBytes);
        if (!hasAlpha) for (int x = 3; x < rowBytes; x += 4) if (buf[y * rowBytes + x] != 0) { hasAlpha = true; break; }
      }
      if (!hasAlpha) {
        // an opaque picture whose alpha bytes are all zero: make it opaque instead of invisible
        for (int i = 3; i < buf.Length; i += 4) buf[i] = 255;
      } else {
        // IShellItemImageFactory hands out premultiplied alpha; GDI+ wants straight alpha
        bool anyClear = false;
        for (int i = 0; i < buf.Length; i += 4) {
          int a = buf[i + 3];
          if (a != 255) anyClear = true;
          if (a == 255 || a == 0) continue;
          buf[i] = (byte)Math.Min(255, buf[i] * 255 / a);
          buf[i + 1] = (byte)Math.Min(255, buf[i + 1] * 255 / a);
          buf[i + 2] = (byte)Math.Min(255, buf[i + 2] * 255 / a);
        }
        hasAlpha = anyClear;
      }
      var outBmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
      var data = outBmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      try {
        if (data.Stride == rowBytes) Marshal.Copy(buf, 0, data.Scan0, buf.Length);
        else for (int y = 0; y < h; y++) Marshal.Copy(buf, y * rowBytes, new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), rowBytes);
      } finally {
        outBmp.UnlockBits(data);
      }
      return outBmp;
    }

    static ImageCodecInfo jpegCodec;
    static string ToDataUrl(Bitmap b, bool alpha) {
      using (var ms = new MemoryStream()) {
        if (alpha) {
          b.Save(ms, ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
        }
        if (jpegCodec == null) foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpegCodec = c;
        using (var ep = new EncoderParameters(1))
        using (var q = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 88L)) {
          ep.Param[0] = q;
          b.Save(ms, jpegCodec, ep);
        }
        return "data:image/jpeg;base64," + Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
      }
    }
  }
}
