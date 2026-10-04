// Pictures Chromium cannot draw (HEIC, TIFF, camera RAW, JPEG XR, DDS…), decoded by whatever WIC codecs this PC has
// and handed over as a JPEG / PNG data URL at the size the preview needs. The WPF imaging classes wrap WIC; they live
// in this file alone so PresentationCore is only loaded once a picture like that is shown.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace ShellHost {
  static class WicImage {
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
        int orient = Orientation(frame);
        int frames = 1;
        try { frames = dec.Frames.Count; } catch { }
        // One decoder does it all. The RAW codec develops the whole picture the first time anything of it is read
        // (about 0.3 s for a 12 MP phone DNG, measured) and has no scaled or draft decode; a second decoder for the
        // pixels (as BitmapImage would be) paid that twice. Scaling the frame reuses what it developed.
        return Encode(frame, w, h, orient, frames, px);
      }
    }

    static string Encode(BitmapSource frame, int w, int h, int orient, int frames, int px) {
      BitmapSource src = frame;
      double s = Math.Min(1.0, (double)px / Math.Max(w, h));
      if (s < 1) {
        // shrink first and keep the result: a rotation on the full-size frame would be done at full size
        var small = new CachedBitmap(new TransformedBitmap(frame, new ScaleTransform(s, s)), BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
        src = small;
      }
      var turn = OrientTransform(orient);
      if (turn != null) src = new TransformedBitmap(src, turn);
      bool swap = orient >= 5 && orient <= 8;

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
      enc.Frames.Add(BitmapFrame.Create(src));
      using (var ms = new MemoryStream()) {
        enc.Save(ms);
        return J.Obj(
          "url", J.Q("data:" + mime + ";base64," + Convert.ToBase64String(ms.ToArray())),
          "w", (swap ? h : w).ToString(), "h", (swap ? w : h).ToString(), "frames", frames.ToString());
      }
    }

    static int Orientation(BitmapFrame f) {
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
    static Transform OrientTransform(int o) {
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

    /// <summary>Whether any pixel is not fully opaque (decoders hand out BGRA even for opaque photos).</summary>
    static bool HasAlpha(ref BitmapSource src) {
      var f = src.Format;
      if (f != PixelFormats.Bgra32 && f != PixelFormats.Pbgra32 && f != PixelFormats.Rgba64 && f != PixelFormats.Prgba64 &&
          f != PixelFormats.Rgba128Float && f != PixelFormats.Prgba128Float) return false;
      if (f != PixelFormats.Bgra32) src = new FormatConvertedBitmap(src, PixelFormats.Bgra32, null, 0);
      int stride = src.PixelWidth * 4;
      var row = new byte[stride];
      for (int y = 0; y < src.PixelHeight; y++) {
        src.CopyPixels(new System.Windows.Int32Rect(0, y, src.PixelWidth, 1), row, stride, 0);
        for (int i = 3; i < stride; i += 4) if (row[i] != 255) return true;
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
      var exts = new SortedSet<string>(StringComparer.Ordinal);
      object factory = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("cacaf262-9370-4615-a13b-9f5539da4c0a")));
      try {
        IEnumUnknown e;
        if (((IWICImagingFactory)factory).CreateComponentEnumerator(1 /*WICDecoder*/, 0, out e) != 0 || e == null) return "[]";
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
      var items = new List<string>();
      foreach (var s in exts) items.Add(J.Q(s));
      return J.Arr(items);
    }
  }
}
