// 画像を回転 / 画像を変換 (F4, 0.14), with WIC through WPF as WicImage.cs (this file is loaded with it only when used).
//
// Rotating a JPEG changes its EXIF orientation where the file has one, in place: no pixel is decoded or encoded again,
// so nothing is lost and the camera's details stay (Windows' Photos and Explorer turn JPEGs that way too). Any other
// picture — and a JPEG without that tag — is turned pixel by pixel and written again in its own format (PNG, BMP, TIFF,
// GIF and JPEG XR without loss; such a JPEG at quality 95), through a temporary file in the same folder that then takes
// the original's place. Converting writes a new file: JPEG or PNG, upright, at most `max` pixels on its long side.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace ShellHost {
  static class ImageOps {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool MoveFileExW(string from, string to, uint flags);
    const uint MOVEFILE_REPLACE_EXISTING = 1, MOVEFILE_WRITE_THROUGH = 8;

    /// <summary>EXIF orientation after a quarter turn clockwise (cw) or back, the mirrored ones too (2→7→4→5)</summary>
    static int Turn(int o, bool cw) {
      int[] right = { 0, 6, 7, 8, 5, 2, 3, 4, 1 };
      int[] left = { 0, 8, 5, 6, 7, 4, 1, 2, 3 };
      return (cw ? right : left)[o >= 1 && o <= 8 ? o : 1];
    }

    /// <summary>{how: "tag" | "pixels"}</summary>
    public static string Rotate(string path, bool cw) {
      string how;
      if (RotateByTag(path, cw)) how = "tag";
      else {
        RotatePixels(path, cw);
        how = "pixels";
      }
      return J.Obj("how", J.Q(how));
    }

    /// <summary>A JPEG with an orientation tag: the tag changed in place (false: not a JPEG, no tag, or no room)</summary>
    static bool RotateByTag(string path, bool cw) {
      string lower = path.ToLowerInvariant();
      if (!(lower.EndsWith(".jpg") || lower.EndsWith(".jpeg") || lower.EndsWith(".jpe") || lower.EndsWith(".jfif"))) return false;
      var h = Win.CreateFileW(Listing.LongPath(path), Win.GENERIC_READ | Win.GENERIC_WRITE, 0, IntPtr.Zero, Win.OPEN_EXISTING, 0, IntPtr.Zero);
      if (h.IsInvalid) {
        int err = Marshal.GetLastWin32Error();
        h.Dispose();
        throw Listing.ErrorFor(err, path);
      }
      using (var fs = new FileStream(h, FileAccess.ReadWrite)) {
        BitmapDecoder dec;
        try {
          dec = BitmapDecoder.Create(fs, BitmapCreateOptions.None, BitmapCacheOption.Default);
        } catch (Exception) {
          return false;
        }
        if (!(dec is JpegBitmapDecoder)) return false;
        var frame = dec.Frames[0];
        var md = frame.Metadata as BitmapMetadata;
        if (md == null) return false;
        object have;
        try { have = md.GetQuery("/app1/ifd/{ushort=274}"); } catch { have = null; }
        if (have == null) return false; // (no tag: nowhere to write it in place)
        int next = Turn(WicImage.Orientation(frame), cw);
        var w = frame.CreateInPlaceBitmapMetadataWriter();
        try {
          w.SetQuery("/app1/ifd/{ushort=274}", (ushort)next);
          // an XMP copy of it, when the file has one (a reader that takes XMP first would turn it the old way)
          try {
            if (md.GetQuery("/xmp/tiff:Orientation") != null) w.SetQuery("/xmp/tiff:Orientation", next.ToString());
          } catch { }
        } catch {
          return false;
        }
        return w.TrySave();
      }
    }

    /// <summary>Turned pixel by pixel and written again in its own format; the original's place taken at the end</summary>
    static void RotatePixels(string path, bool cw) {
      string dir = Listing.ParentDir(path);
      string tmp = Path.Combine(dir, "~exploreme-" + Guid.NewGuid().ToString("N").Substring(0, 12) + ".part");
      try {
        using (var fs = Win.OpenRead(path)) {
          CheckSize(fs);
          BitmapDecoder dec = Decode(fs, BitmapCacheOption.OnLoad);
          if (dec.Frames.Count > 1) throw new HostError("ENOTSUP", "several frames (an animation, a multi-page TIFF)");
          var frame = dec.Frames[0];
          BitmapEncoder enc = EncoderLike(dec);
          if (enc == null) throw new HostError("ENOTSUP", "no encoder for this format");
          // upright as shown, then the quarter turn: the result carries orientation 1
          BitmapSource src = frame;
          var turn = WicImage.OrientTransform(WicImage.Orientation(frame));
          if (turn != null) src = new TransformedBitmap(src, turn);
          src = new TransformedBitmap(src, new RotateTransform(cw ? 90 : 270));
          var md = Upright(frame);
          enc.Frames.Add(BitmapFrame.Create(src, null, md, frame.ColorContexts));
          using (var outFs = CreateNew(tmp)) enc.Save(outFs);
        }
        if (!MoveFileExW(Listing.LongPath(tmp), Listing.LongPath(path), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
          throw Listing.ErrorFor(Marshal.GetLastWin32Error(), path);
      } finally {
        Win.DeleteFileW(Listing.LongPath(tmp)); // (gone already when it took the original's place)
      }
    }

    /// <summary>A new file `dest`: `path` upright, at most `max` px on its long side (0: as it is), as JPEG or PNG</summary>
    public static string Convert(string path, string dest, string format, int max, int quality) {
      bool jpeg = format == "jpeg";
      quality = Math.Max(30, Math.Min(100, quality));
      if (Win.GetFileAttributesW(Listing.LongPath(dest)) != Win.INVALID_ATTRIBUTES)
        throw new HostError("EEXIST", "already exists: " + dest);
      string dir = Listing.ParentDir(dest);
      if (string.IsNullOrEmpty(dir)) throw new HostError("EINVAL", "no folder: " + dest);
      string tmp = (dir.EndsWith("\\") ? dir : dir + "\\") + "~exploreme-" + Guid.NewGuid().ToString("N").Substring(0, 12) + ".part";
      try {
        int outW, outH;
        using (var fs = Win.OpenRead(path)) {
          CheckSize(fs);
          BitmapDecoder dec = Decode(fs, BitmapCacheOption.OnLoad);
          var frame = dec.Frames[0];
          BitmapSource src = frame;
          int w = frame.PixelWidth, h = frame.PixelHeight;
          double s = max > 0 ? Math.Min(1.0, (double)max / Math.Max(w, h)) : 1.0;
          if (s < 1) src = new TransformedBitmap(src, new ScaleTransform(s, s));
          var turn = WicImage.OrientTransform(WicImage.Orientation(frame));
          if (turn != null) src = new TransformedBitmap(src, turn);
          BitmapEncoder enc;
          BitmapMetadata md = null;
          if (jpeg) {
            src = OnWhite(src);
            enc = new JpegBitmapEncoder { QualityLevel = quality };
            // a JPEG from a JPEG keeps the camera's details, upright now; from another format (HEIC, a camera's RAW), the
            // date taken and the camera at least (the new file had none: R5)
            md = dec is JpegBitmapDecoder ? Upright(frame) : Carried(frame);
          } else {
            enc = new PngBitmapEncoder();
          }
          outW = src.PixelWidth;
          outH = src.PixelHeight;
          enc.Frames.Add(BitmapFrame.Create(src, null, md, null));
          using (var outFs = CreateNew(tmp)) enc.Save(outFs);
        }
        // Atomic move without REPLACE_EXISTING: if dest appeared concurrently, fail EEXIST and delete tmp in finally
        if (!MoveFileExW(Listing.LongPath(tmp), Listing.LongPath(dest), MOVEFILE_WRITE_THROUGH)) {
          int err = Marshal.GetLastWin32Error();
          if (err == 80 || err == 183) throw new HostError("EEXIST", "already exists: " + dest);
          throw Listing.ErrorFor(err, dest);
        }
        return J.Obj("w", outW.ToString(), "h", outH.ToString());
      } finally {
        Win.DeleteFileW(Listing.LongPath(tmp)); // (gone already once moved into place)
      }
    }

    /// <summary>The size the file claims, read from its header before it is decoded whole (OnLoad decodes at once, and a
    /// few bytes can claim 100,000 × 100,000): past WicImage.MaxPixels it is refused, as the preview refuses it. The
    /// stream is back where it was. (Rotating had no such check, converting made it after the whole decode: R5)</summary>
    static void CheckSize(Stream fs) {
      long at = fs.Position;
      try {
        var peek = BitmapDecoder.Create(fs, BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None);
        var f = peek.Frames[0];
        if ((long)f.PixelWidth * f.PixelHeight > WicImage.MaxPixels) throw new HostError("ETOOBIG", "too big");
      } catch (NotSupportedException) {
        throw new HostError("ENOCODEC", "no codec");
      } catch (FileFormatException) {
        throw new HostError("EBADIMAGE", "cannot decode");
      } finally {
        fs.Position = at;
      }
    }

    static BitmapDecoder Decode(Stream fs, BitmapCacheOption cache) {
      try {
        return BitmapDecoder.Create(fs, BitmapCreateOptions.PreservePixelFormat, cache);
      } catch (NotSupportedException) {
        throw new HostError("ENOCODEC", "no codec");
      } catch (FileFormatException) {
        throw new HostError("EBADIMAGE", "cannot decode");
      }
    }

    /// <summary>The encoder of the decoder's own format (null: none — HEIC, camera RAW, WebP have decoders only)</summary>
    static BitmapEncoder EncoderLike(BitmapDecoder dec) {
      if (dec is JpegBitmapDecoder) return new JpegBitmapEncoder { QualityLevel = 95 };
      if (dec is PngBitmapDecoder) return new PngBitmapEncoder();
      if (dec is BmpBitmapDecoder) return new BmpBitmapEncoder();
      if (dec is TiffBitmapDecoder) return new TiffBitmapEncoder();
      if (dec is GifBitmapDecoder) return new GifBitmapEncoder();
      if (dec is WmpBitmapDecoder) return new WmpBitmapEncoder();
      return null;
    }

    /// <summary>The frame's metadata with orientation 1 (the pixels are upright now); null when it has none to carry</summary>
    static BitmapMetadata Upright(BitmapFrame frame) {
      try {
        var md = frame.Metadata as BitmapMetadata;
        if (md == null) return null;
        md = md.Clone();
        // (the policy name is taken for writing too: a converted orientation-6 JPEG came out upright with 1 — checked
        // 2026-10-09 against a review that said it would throw)
        try { md.SetQuery("System.Photo.Orientation", (ushort)1); } catch { }
        // an XMP copy of it, when the picture has one (a reader that takes XMP first would turn it again)
        try {
          if (md.GetQuery("/xmp/tiff:Orientation") != null) md.SetQuery("/xmp/tiff:Orientation", "1");
        } catch { }
        return md;
      } catch {
        return null;
      }
    }

    /// <summary>For a JPEG made from another format: the date taken and the camera, asked of the source by their
    /// property names (as Upright writes the orientation); null when the source has none of them or its metadata cannot
    /// be read</summary>
    static BitmapMetadata Carried(BitmapFrame frame) {
      try {
        var from = frame.Metadata as BitmapMetadata;
        if (from == null) return null;
        var md = new BitmapMetadata("jpg");
        bool any = false;
        foreach (var q in new[] { "System.Photo.DateTaken", "System.Photo.CameraManufacturer", "System.Photo.CameraModel" }) {
          object v = null;
          try { v = from.GetQuery(q); } catch { }
          if (v == null) continue;
          try {
            md.SetQuery(q, v);
            any = true;
          } catch { }
        }
        return any ? md : null;
      } catch {
        return null;
      }
    }

    /// <summary>JPEG has no transparency: what is see-through goes onto white (it came out black)</summary>
    static BitmapSource OnWhite(BitmapSource src) {
      if (!WicImage.HasAlpha(ref src)) return src.Format == PixelFormats.Bgr24 ? src : new FormatConvertedBitmap(src, PixelFormats.Bgr24, null, 0);
      // (HasAlpha gave it back as Bgra32)
      int w = src.PixelWidth, h = src.PixelHeight;
      if ((long)w * 4 > int.MaxValue || (long)w * h > WicImage.MaxPixels) throw new HostError("ETOOBIG", "too big");
      int inStride = w * 4, outStride = w * 3;
      int stripMax = Math.Max(1, Math.Min(h, (4 * 1024 * 1024) / Math.Max(1, inStride)));
      var dst = new WriteableBitmap(w, h, 96, 96, PixelFormats.Bgr24, null);
      var px = new byte[inStride * stripMax];
      var outPx = new byte[outStride * stripMax];
      for (int y = 0; y < h; y += stripMax) {
        int rows = Math.Min(stripMax, h - y);
        var rect = new System.Windows.Int32Rect(0, y, w, rows);
        src.CopyPixels(rect, px, inStride, 0);
        int limit = rows * inStride;
        for (int i = 0, o = 0; i < limit; i += 4, o += 3) {
          int a = px[i + 3];
          outPx[o] = (byte)((px[i] * a + 255 * (255 - a)) / 255);
          outPx[o + 1] = (byte)((px[i + 1] * a + 255 * (255 - a)) / 255);
          outPx[o + 2] = (byte)((px[i + 2] * a + 255 * (255 - a)) / 255);
        }
        dst.WritePixels(rect, outPx, outStride, 0);
      }
      dst.Freeze();
      return dst;
    }

    static FileStream CreateNew(string path) {
      var h = Win.CreateFileW(Listing.LongPath(path), Win.GENERIC_WRITE, 0, IntPtr.Zero, Win.CREATE_NEW, 0, IntPtr.Zero);
      if (h.IsInvalid) {
        int err = Marshal.GetLastWin32Error();
        h.Dispose();
        if (err == 80 || err == 183) throw new HostError("EEXIST", "already exists: " + path);
        throw Listing.ErrorFor(err, path);
      }
      return new FileStream(h, FileAccess.Write);
    }
  }
}
