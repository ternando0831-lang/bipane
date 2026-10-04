// Shell icons (system image list, per extension) and thumbnails (IShellItemImageFactory) as data URLs, and the
// preview's other per-file requests (decoded pictures, details, programs' signatures) in queues it can cancel by key.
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
    /// — icons use Mode instead.</summary>
    class Job { public long Id; public string Key; public string Path; public int Px; public bool CacheOnly; public bool IsIcon; public string Mode; public string Op; public DateTime Queued; }

    static readonly object gate = new object();
    /// <summary>shell thumbnails and pictures decoded for the preview (both read and decode files)</summary>
    static readonly List<Job> thumbQueue = new List<Job>();
    /// <summary>
    /// folders' pictures (the folder with a look inside: Windows reads into the folder and makes a picture of what it
    /// finds, as costly as a file's thumbnail). The thumbnail workers take one only when no thumbnail or preview picture
    /// is waiting, and never all of them at once: asked along with the files on screen they made the files' thumbnails
    /// come about 0.2 s later on a first view and twice as late from the cache (measured 2026-09-29). Oldest first: only
    /// the rows on screen are left in it (the page drops the others), and the top ones were asked for first — newest
    /// first, one at a time, a screen of slow folders filled from the bottom and the top rows ran into the main
    /// process's 30 s limit (R4 review)
    /// </summary>
    static readonly List<Job> folderQueue = new List<Job>();
    /// <summary>the workers making a folder's picture now; the watchdog takes out one it replaces</summary>
    static readonly HashSet<Thread> folderWorkers = new HashSet<Thread>();
    /// <summary>when the last thumbnail or folder picture was asked for (ms on a clock that only goes forward): a folder's
    /// picture waits until the asking has paused this long, since a screen asks for its folders (at the top) just
    /// before its files</summary>
    static long lastAsk;
    static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    const int FolderGraceMs = 50;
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
    enum Kind { Thumb, Icon, FileIcon, Info, Inspect }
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
    static int thumbWorkers;

    public static void Start(int workers) {
      thumbWorkers = workers;
      for (int i = 0; i < workers; i++) StartWorker(Kind.Thumb);
      StartWorker(Kind.Icon);
      StartWorker(Kind.FileIcon);
      StartWorker(Kind.Info);
      StartWorker(Kind.Inspect);
      var dog = new Thread(Watchdog);
      dog.IsBackground = true;
      dog.Start();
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
          foreach (var t in stuck) busySince.Remove(t);
          // a folder stuck in its picture must not keep the other folders waiting
          bool freed = false;
          foreach (var t in stuck) freed |= folderWorkers.Remove(t);
          if (freed) Monitor.PulseAll(gate);
        }
        foreach (var t in stuck) {
          Program.Log("worker stuck, replacing " + t.Name);
          StartWorker((Kind)Enum.Parse(typeof(Kind), t.Name));
        }
      }
    }

    public static void Icon(long id, Args a) {
      var j = new Job { Id = id, Key = a.StrOr("key", ""), Path = a.Str("path"), Px = a.Int("px", 16), Mode = a.StrOr("mode", "ext"), IsIcon = true, Queued = DateTime.UtcNow };
      lock (gate) { (j.Mode == "file" ? fileIconQueue : iconQueue).Add(j); Monitor.PulseAll(gate); }
    }

    /// <summary>
    /// `op`: "thumb" / "image" go to the thumbnail workers ("thumb" with `folder`: behind them, see folderQueue),
    /// "details" to the info worker, "fileInfo" / "certs" to the inspect worker. `key` (optional) is what thumbCancel
    /// names to drop the request.
    /// </summary>
    public static void Enqueue(long id, Args a, string op) {
      var j = new Job { Id = id, Key = a.StrOr("key", ""), Path = a.Str("path"), Px = a.Int("px", 96), CacheOnly = a.Bool("cacheOnly"), Op = op, Queued = DateTime.UtcNow };
      lock (gate) {
        cancelled.Remove(j.Key);
        var q = op == "details" ? infoQueue : op == "fileInfo" || op == "certs" ? inspectQueue :
          op == "thumb" && a.Bool("folder") ? folderQueue : thumbQueue;
        q.Add(j);
        if (q == thumbQueue || q == folderQueue) lastAsk = clock.ElapsedMilliseconds;
        Monitor.PulseAll(gate);
      }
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
          var q = kind == Kind.Thumb ? thumbQueue : kind == Kind.Info ? infoQueue : kind == Kind.Inspect ? inspectQueue :
            kind == Kind.Icon ? iconQueue : fileIconQueue;
          if (kind == Kind.Thumb) {
            // thumbnails and the preview's pictures first; a folder's picture when none of those waits, a worker is
            // left for the next file (scrolling on) and the asking has paused (the files of the same screen come right
            // after)
            while (thumbQueue.Count == 0) {
              if (folderQueue.Count == 0 || folderWorkers.Count >= Math.Max(1, thumbWorkers - 1)) {
                Monitor.Wait(gate);
                continue;
              }
              long wait = FolderGraceMs - (clock.ElapsedMilliseconds - lastAsk);
              if (wait <= 0) break;
              Monitor.Wait(gate, (int)wait);
            }
            if (thumbQueue.Count == 0) {
              q = folderQueue;
              folderWorkers.Add(Thread.CurrentThread);
            }
          } else while (q.Count == 0) Monitor.Wait(gate);
          // newest first: while scrolling, the rows on screen are the ones asked for last (folders: oldest first, above)
          int idx = icons || q == folderQueue ? 0 : q.Count - 1;
          j = q[idx];
          q.RemoveAt(idx);
          if (!icons) {
            int n;
            runningKeys.TryGetValue(j.Key, out n);
            runningKeys[j.Key] = n + 1;
          }
          busySince[Thread.CurrentThread] = DateTime.UtcNow;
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
          if (!icons) {
            int n;
            runningKeys.TryGetValue(j.Key, out n);
            wasCancelled = cancelled.Contains(j.Key);
            if (n <= 1) {
              runningKeys.Remove(j.Key);
              cancelled.Remove(j.Key); // consumed: the last job with this key is done
            } else runningKeys[j.Key] = n - 1;
          }
          if (folderWorkers.Remove(Thread.CurrentThread)) Monitor.PulseAll(gate); // the next folder's turn
          abandoned = !busySince.ContainsKey(Thread.CurrentThread);
          busySince.Remove(Thread.CurrentThread);
        }
        if (wasCancelled) Program.Reply(j.Id, "{\"cancelled\":true}");
        else if (error != null) Program.Fail(j.Id, error);
        else Program.Reply(j.Id, result);
        if (abandoned) return; // the watchdog already started a replacement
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
      var fi = new SHFILEINFO();
      uint cb = (uint)Marshal.SizeOf(fi);
      IntPtr ok;
      if (j.Mode == "dir") ok = Win.SHGetFileInfoW("folder", Win.FILE_ATTRIBUTE_DIRECTORY, ref fi, cb, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES);
      // plain path: SHGetFileInfo does not understand the \\?\ form (it answers with the generic document icon)
      else if (j.Mode == "file") ok = Win.SHGetFileInfoW(j.Path, 0, ref fi, cb, SHGFI_SYSICONINDEX);
      else ok = Win.SHGetFileInfoW(System.IO.Path.GetFileName(j.Path), Win.FILE_ATTRIBUTE_NORMAL, ref fi, cb, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES);
      if (ok == IntPtr.Zero && j.Mode == "file") // unreadable path: fall back to the type's icon
        ok = Win.SHGetFileInfoW(System.IO.Path.GetFileName(j.Path), Win.FILE_ATTRIBUTE_NORMAL, ref fi, cb, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES);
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

    static string ThumbJson(Job j) {
      object o;
      Guid g = IID_IShellItemImageFactory;
      try {
        Win.SHCreateItemFromParsingName(j.Path, IntPtr.Zero, ref g, out o);
      } catch (Exception) {
        return "{\"none\":true}";
      }
      try {
        IntPtr hbm;
        int flags = SIIGBF_THUMBNAILONLY | (j.CacheOnly ? SIIGBF_INCACHEONLY : 0);
        int hr = ((IShellItemImageFactory)o).GetImage(new SIZE(j.Px, j.Px), flags, out hbm);
        if (hr != 0 || hbm == IntPtr.Zero) return "{\"none\":true}";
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

    /// <summary>Image.FromHbitmap drops alpha: copy the 32bpp DIB rows (bottom-up) by hand.</summary>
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
      const bool bottomUp = false;
      var outBmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
      var data = outBmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      var row = new byte[bm.bmWidthBytes];
      for (int y = 0; y < h; y++) {
        int srcRow = bottomUp ? h - 1 - y : y;
        Marshal.Copy(new IntPtr(bm.bmBits.ToInt64() + (long)srcRow * bm.bmWidthBytes), row, 0, bm.bmWidthBytes);
        if (!hasAlpha) for (int x = 3; x < w * 4; x += 4) if (row[x] != 0) { hasAlpha = true; break; }
        Marshal.Copy(row, 0, new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), w * 4);
      }
      if (!hasAlpha) {
        // an opaque picture whose alpha bytes are all zero: make it opaque instead of invisible
        var buf = new byte[data.Stride * h];
        Marshal.Copy(data.Scan0, buf, 0, buf.Length);
        for (int i = 3; i < buf.Length; i += 4) buf[i] = 255;
        Marshal.Copy(buf, 0, data.Scan0, buf.Length);
      } else {
        // IShellItemImageFactory hands out premultiplied alpha; GDI+ wants straight alpha
        var buf = new byte[data.Stride * h];
        Marshal.Copy(data.Scan0, buf, 0, buf.Length);
        bool translucent = false;
        for (int i = 0; i < buf.Length; i += 4) {
          int a = buf[i + 3];
          if (a == 255 || a == 0) continue;
          translucent = true;
          buf[i] = (byte)Math.Min(255, buf[i] * 255 / a);
          buf[i + 1] = (byte)Math.Min(255, buf[i + 1] * 255 / a);
          buf[i + 2] = (byte)Math.Min(255, buf[i + 2] * 255 / a);
        }
        if (translucent) Marshal.Copy(buf, 0, data.Scan0, buf.Length);
        // fully opaque everywhere: JPEG is fine
        bool anyClear = false;
        for (int i = 3; i < buf.Length; i += 4) if (buf[i] != 255) { anyClear = true; break; }
        hasAlpha = anyClear;
      }
      outBmp.UnlockBits(data);
      return outBmp;
    }

    static ImageCodecInfo jpegCodec;
    static string ToDataUrl(Bitmap b, bool alpha) {
      using (var ms = new MemoryStream()) {
        if (alpha) {
          b.Save(ms, ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
        }
        if (jpegCodec == null) foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpegCodec = c;
        var ep = new EncoderParameters(1);
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 88L);
        b.Save(ms, jpegCodec, ep);
        return "data:image/jpeg;base64," + Convert.ToBase64String(ms.ToArray());
      }
    }
  }
}
