// Pictures Chromium cannot draw (HEIC, TIFF, camera RAW, JPEG XR, DDS…), decoded by whatever WIC codecs this PC has
// and handed over as a JPEG / PNG data URL at the size the preview needs. The WPF imaging classes wrap WIC; they live
// in this file alone so PresentationCore is only loaded once a picture like that is shown.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace ShellHost {
  static class WicImage {
    // Preview/thumbnail aspect ratios within 12% of the frame are centre-cropped (4:3 thumb on a 3:2 frame is 11.1%).
    const double CropableShapeDelta = 0.12;
    /// <summary>Decode `path` to fit in `px` × `px` (never enlarged), the camera's orientation applied. Up to 8192:
    /// クイックルックの等倍 asks for a picture at its own size (quicklook.ts FULL_PX).</summary>
    public static string Render(string path, int px) {
      px = Math.Max(16, Math.Min(px, 8192));
      using (var fs = Win.OpenRead(path)) { // (long paths too: .NET's own FileStream refuses them)
        BitmapDecoder dec;
        try {
          dec = BitmapDecoder.Create(fs, BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None);
        } catch (NotSupportedException) {
          throw new HostError("ENOCODEC", "no codec");
        } catch (FileFormatException) {
          throw new HostError("EBADIMAGE", "cannot decode");
        }
        var frame = dec.Frames[0];
        int w = frame.PixelWidth, h = frame.PixelHeight;
        // the size is what the file says: a few bytes can claim 100,000 × 100,000, and the worker would grind at it long
        // after the preview gave up. Past a gigapixel it is not decoded for a look (Windows' thumbnail stands in). (Not
        // in the thumbnails' memory budget: the one picture asked for to look at is not made to wait behind them.)
        if ((long)w * h > MaxPixels) throw new HostError("ETOOBIG", "too big to decode for a preview");
        int orient = Orientation(frame);
        int frames = 1;
        try { frames = dec.Frames.Count; } catch { }
        // RAW previews (embedded JPEGs) are 10-150x cheaper than developing the whole frame; reuse one when it
        // is big enough, otherwise fall back to the frame (the codec develops it on first read).
        BitmapSource src = Embedded(dec, frame, px) ?? frame;
        return Encode(src, w, h, orient, frames, px);
      }
    }

    /// <summary>What a preview decodes at most (a gigapixel scan still opens; a crafted header's claim does not).</summary>
    internal const long MaxPixels = 1L << 30;

    static string Encode(BitmapSource frame, int w, int h, int orient, int frames, int px) {
      int ow, oh;
      string url = DataUrl(frame, orient, px, out ow, out oh);
      bool swap = orient >= 5 && orient <= 8;
      return J.Obj("url", J.Q(url), "w", (swap ? h : w).ToString(), "h", (swap ? w : h).ToString(), "frames", frames.ToString());
    }

    /// <summary>`frame` shrunk to fit `px` (never enlarged) and turned upright, as a JPEG data URL (PNG when it has
    /// transparency); `outW` × `outH`: the size of what was encoded.</summary>
    static string DataUrl(BitmapSource frame, int orient, int px, out int outW, out int outH) {
      BitmapSource src = frame;
      double s = Math.Min(1.0, (double)px / Math.Max(frame.PixelWidth, frame.PixelHeight));
      if (s < 1) {
        // shrink first and keep the result: a rotation on the full-size frame would be done at full size
        var small = new CachedBitmap(new TransformedBitmap(frame, new ScaleTransform(s, s)), BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
        src = small;
      }
      var turn = OrientTransform(orient);
      if (turn != null) src = new TransformedBitmap(src, turn);

      bool alpha = HasAlpha(ref src);
      BitmapEncoder enc;
      string mime;
      if (alpha) {
        enc = new PngBitmapEncoder();
        mime = "image/png";
      } else {
        if (src.Format != PixelFormats.Bgr24) src = new FormatConvertedBitmap(src, PixelFormats.Bgr24, null, 0);
        enc = new JpegBitmapEncoder { QualityLevel = 88 };
        mime = "image/jpeg";
      }
      outW = src.PixelWidth;
      outH = src.PixelHeight;
      enc.Frames.Add(BitmapFrame.Create(src));
      using (var ms = new MemoryStream()) {
        enc.Save(ms);
        return "data:" + mime + ";base64," + Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
      }
    }

    /// <summary>
    /// The list's thumbnail of a photo Windows has not cached, made here. Windows makes uncached thumbnails one at a
    /// time for the whole system — 36 JPEGs took 0.7 s on 1 to 8 threads, and on 1 to 4 processes, a phone DNG 0.65 s
    /// each — while this runs on every thumbnail worker at once (the same 36 in 0.26 s on 6, the DNGs in 0.1 s each;
    /// measured 2026-10-07). Null when it is not for here (no codec, too big to decode whole): Windows makes it then.
    /// `raw`: the codec's own preview or thumbnail when one is big enough (an embedded JPEG), else the developed picture.
    /// </summary>
    public static string Thumb(string path, int px, bool raw) {
      px = Math.Max(16, Math.Min(px, 1024));
      using (var fs = Win.OpenRead(path)) {
        BitmapDecoder dec;
        try {
          dec = BitmapDecoder.Create(fs, BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None);
        } catch (NotSupportedException) {
          return null;
        } catch (FileFormatException) {
          return null;
        }
        var frame = dec.Frames[0];
        long pixels = (long)frame.PixelWidth * frame.PixelHeight;
        // the size is what the file says (a crafted one made the cost below overflow, and pass the budget): past a
        // gigapixel Windows makes it, as the preview leaves it (R5)
        if (pixels <= 0 || pixels > MaxPixels) return null;
        // Pick the source first: an embedded RAW preview is a JPEG-sized decode, so reserving the full-develop
        // cost (pixels * 14) before choosing it made 6 parallel RAW thumbnails wait behind a 1.5 GB budget.
        BitmapSource embedded = raw ? Embedded(dec, frame, px) : null;
        BitmapSource src = embedded ?? frame;
        long cost = embedded != null
          ? Math.Max(1L, (long)embedded.PixelWidth * embedded.PixelHeight) * 4
          : dec is JpegBitmapDecoder ? pixels : pixels * (raw ? 14 : 4);
        if (!DecodeBudget.Take(cost)) return null;
        try {
          int ow, oh;
          string url = DataUrl(src, Orientation(frame), px, out ow, out oh);
          return J.Obj("url", J.Q(url), "w", ow.ToString(), "h", oh.ToString());
        } finally {
          DecodeBudget.Give(cost);
        }
      }
    }

    /// <summary>A RAW's own smaller picture at least `px` on its long side and of the frame's shape (a letterboxed
    /// thumbnail would show its bars), as stored — the frame's orientation turns it, as it does the frame.</summary>
    static BitmapSource TryFitEmbedded(BitmapSource b, int px, double shape) {
      if (b == null) return null;
      double bw = b.PixelWidth, bh = Math.Max(1, b.PixelHeight);
      double ratio = bw / bh;
      double diff = Math.Abs(ratio - shape);
      if (Math.Max(bw, bh) < px || diff > shape * CropableShapeDelta) return null;
      if (diff <= shape * 0.02) return b;
      // A near-shape preview/thumbnail with letterbox bars: crop the centre to the frame's shape instead of
      // developing the full RAW just because the aspect is a few percent off.
      int cw = (int)bw, ch = (int)bh;
      if (ratio > shape) cw = Math.Max(1, (int)Math.Round(bh * shape));
      else ch = Math.Max(1, (int)Math.Round(bw / shape));
      if (Math.Max(cw, ch) < px) return null;
      return new CroppedBitmap(b, new Int32Rect((b.PixelWidth - cw) / 2, (b.PixelHeight - ch) / 2, cw, ch));
    }

    static BitmapSource Embedded(BitmapDecoder dec, BitmapFrame frame, int px) {
      double shape = (double)frame.PixelWidth / Math.Max(1, frame.PixelHeight);
      try {
        var p = TryFitEmbedded(dec.Preview, px, shape);
        if (p != null) return p;
      } catch { } // (codecs without one throw)
      try {
        var t = TryFitEmbedded(frame.Thumbnail, px, shape);
        if (t != null) return t;
      } catch { }
      return null;
    }

    /// <summary>
    /// How much memory the thumbnails made here may hold at once: a sixteenth of the PC's memory, 256 MB to 1.5 GB. A
    /// worker whose picture does not fit waits for the others; one bigger than all of it is left to Windows.
    /// </summary>
    /// <summary>A worker the watchdog gave up on (Thumbs.Watchdog): what it holds of the budget goes back now — kept until
    /// it returned, if ever, the pictures that did not fit beside it waited for good (R5)</summary>
    internal static void WriteOffBudget(Thread t) {
      DecodeBudget.WriteOff(t);
    }

    static class DecodeBudget {
      static readonly object gate = new object();
      static long inUse;
      static readonly long total = Total();
      /// <summary>what each worker holds now (written off with it when the watchdog gives up on it)</summary>
      static readonly Dictionary<Thread, long> held = new Dictionary<Thread, long>();

      static long Total() {
        var m = new MEMORYSTATUSEX();
        m.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
        long phys = Win.GlobalMemoryStatusEx(ref m) ? (long)m.ullTotalPhys : 4L << 30;
        return Math.Max(256L << 20, Math.Min(1536L << 20, phys / 16));
      }

      public static bool Take(long bytes) {
        if (bytes > total) return false;
        var me = Thread.CurrentThread;
        if (Thumbs.IsAbandoned(me)) return false;
        lock (gate) {
          while (inUse > 0 && inUse + bytes > total) {
            if (Thumbs.IsAbandoned(me)) return false;
            Monitor.Wait(gate, 5000);
            if (Thumbs.IsAbandoned(me)) return false;
            // waiting for room is not hanging: the watchdog replaced workers that only waited behind big RAWs
            Thumbs.StillWorking();
          }
          if (Thumbs.IsAbandoned(me)) return false;
          inUse += bytes;
          long h;
          held.TryGetValue(me, out h);
          held[me] = h + bytes;
        }
        return true;
      }

      public static void Give(long bytes) {
        var me = Thread.CurrentThread;
        lock (gate) {
          long h;
          // (written off by the watchdog meanwhile: given back already)
          if (!held.TryGetValue(me, out h)) return;
          inUse -= bytes;
          if (h - bytes > 0) held[me] = h - bytes;
          else held.Remove(me);
          Monitor.PulseAll(gate);
        }
      }

      public static void WriteOff(Thread t) {
        lock (gate) {
          long h;
          if (!held.TryGetValue(t, out h)) return;
          inUse -= h;
          held.Remove(t);
          Monitor.PulseAll(gate);
        }
      }
    }

    internal static int Orientation(BitmapFrame f) {
      try {
        var md = f.Metadata as BitmapMetadata;
        if (md == null) return 1;
        object o = md.GetQuery("System.Photo.Orientation");
        int v = o == null ? 1 : Convert.ToInt32(o);
        return v >= 1 && v <= 8 ? v : 1;
      } catch {
        return 1; // formats without that metadata throw
      }
    }

    /// <summary>EXIF orientation (1–8) as the transform that shows the picture upright.</summary>
    internal static Transform OrientTransform(int o) {
      var g = new TransformGroup();
      switch (o) {
        case 2: g.Children.Add(new ScaleTransform(-1, 1)); break;
        case 3: g.Children.Add(new RotateTransform(180)); break;
        case 4: g.Children.Add(new ScaleTransform(1, -1)); break;
        case 5: g.Children.Add(new ScaleTransform(-1, 1)); g.Children.Add(new RotateTransform(270)); break;
        case 6: g.Children.Add(new RotateTransform(90)); break;
        case 7: g.Children.Add(new ScaleTransform(-1, 1)); g.Children.Add(new RotateTransform(90)); break;
        case 8: g.Children.Add(new RotateTransform(270)); break;
        default: return null;
      }
      return g;
    }

    /// <summary>Whether any pixel is not fully opaque (decoders hand out BGRA even for opaque photos; indexed GIF/PNG-8 carry alpha in their palette).</summary>
    internal static bool HasAlpha(ref BitmapSource src) {
      var f = src.Format;
      bool indexed = f == PixelFormats.Indexed1 || f == PixelFormats.Indexed2 || f == PixelFormats.Indexed4 || f == PixelFormats.Indexed8;
      if (indexed) {
        var pal = src.Palette;
        if (pal == null || pal.Colors == null) return false;
        bool palAlpha = false;
        foreach (var c in pal.Colors) if (c.A < 255) { palAlpha = true; break; }
        if (!palAlpha) return false;
      } else if (f != PixelFormats.Bgra32 && f != PixelFormats.Pbgra32 && f != PixelFormats.Rgba64 && f != PixelFormats.Prgba64 &&
          f != PixelFormats.Rgba128Float && f != PixelFormats.Prgba128Float) {
        return false;
      }
      if (f != PixelFormats.Bgra32) src = new FormatConvertedBitmap(src, PixelFormats.Bgra32, null, 0);
      int w = src.PixelWidth;
      int h = src.PixelHeight;
      int stride = w * 4;
      int chunk = Math.Min(64, Math.Max(1, h));
      var buf = new byte[stride * chunk];
      for (int y = 0; y < h; y += chunk) {
        int rows = Math.Min(chunk, h - y);
        src.CopyPixels(new System.Windows.Int32Rect(0, y, w, rows), buf, stride, 0);
        int len = rows * stride;
        for (int i = 3; i < len; i += 4) if (buf[i] != 255) return true;
      }
      return false;
    }

    // ---------- which extensions this PC can decode (WIC's own list) ----------
    [ComImport, Guid("ec5ec8a9-c395-4314-9c77-54d7a935ff70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IWICImagingFactory {
      void CreateDecoderFromFilename(); void CreateDecoderFromStream(); void CreateDecoderFromFileHandle(); void CreateComponentInfo();
      void CreateDecoder(); void CreateEncoder(); void CreatePalette(); void CreateFormatConverter(); void CreateBitmapScaler();
      void CreateBitmapClipper(); void CreateBitmapFlipRotator(); void CreateStream(); void CreateColorContext(); void CreateColorTransformer();
      void CreateBitmap(); void CreateBitmapFromSource(); void CreateBitmapFromSourceRect(); void CreateBitmapFromMemory();
      void CreateBitmapFromHBITMAP(); void CreateBitmapFromHICON();
      [PreserveSig] int CreateComponentEnumerator(uint types, uint options, out IEnumUnknown e);
    }

    [ComImport, Guid("00000100-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IEnumUnknown {
      [PreserveSig] int Next(uint celt, [MarshalAs(UnmanagedType.IUnknown)] out object o, out uint fetched);
    }

    [ComImport, Guid("D8CD007F-D08F-4191-9BFC-236EA7F0E4B5"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IWICBitmapDecoderInfo {
      void GetComponentType(); void GetCLSID(); void GetSigningStatus(); void GetAuthor(); void GetVendorGUID(); void GetVersion();
      void GetSpecVersion();
      [PreserveSig] int GetFriendlyName(uint cch, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder sb, out uint actual);
      void GetContainerFormat(); void GetPixelFormats(); void GetColorManagementVersion(); void GetDeviceManufacturer();
      void GetDeviceModels(); void GetMimeTypes();
      [PreserveSig] int GetFileExtensions(uint cch, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder sb, out uint actual);
    }

    /// <summary>Every extension an installed WIC decoder claims (".heic", ".cr3", …), lower-case.</summary>
    public static string Extensions() {
      var items = new List<string>();
      foreach (var s in ExtensionSet()) items.Add(J.Q(s));
      return J.Arr(items);
    }

    static volatile SortedSet<string> extensionSet;
    static readonly object extensionGate = new object();
    /// <summary>
    /// The same as a set, read once (codecs installed while the app runs show up at its next start) and by one thread:
    /// six thumbnail workers reading it at once on their first photo waited 1.3 s, all but one, until that one had
    /// nothing left to do (2026-10-07). Read on the pool at the helper's start (Thumbs.Start), before any thumbnail asks.
    /// </summary>
    public static SortedSet<string> ExtensionSet() {
      var known = extensionSet;
      if (known != null) return known;
      lock (extensionGate) {
        if (extensionSet == null) extensionSet = ReadExtensions();
        return extensionSet;
      }
    }

    static SortedSet<string> ReadExtensions() {
      var exts = new SortedSet<string>(StringComparer.Ordinal);
      object factory = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("cacaf262-9370-4615-a13b-9f5539da4c0a")));
      try {
        IEnumUnknown e;
        if (((IWICImagingFactory)factory).CreateComponentEnumerator(1 /*WICDecoder*/, 0, out e) != 0 || e == null) return exts;
        object o;
        uint n;
        while (e.Next(1, out o, out n) == 0 && n == 1) {
          try {
            var info = o as IWICBitmapDecoderInfo;
            if (info == null) continue;
            var sb = new StringBuilder(4096);
            uint act;
            if (info.GetFileExtensions((uint)sb.Capacity, sb, out act) != 0) continue;
            foreach (var x in sb.ToString().Split(',')) {
              var s = x.Trim().ToLowerInvariant();
              if (s.Length > 1 && s[0] == '.' && s.Length <= 12) exts.Add(s);
            }
          } finally {
            Marshal.ReleaseComObject(o);
          }
        }
        Marshal.ReleaseComObject(e);
      } finally {
        Marshal.ReleaseComObject(factory);
      }
      return exts;
    }
  }
}
