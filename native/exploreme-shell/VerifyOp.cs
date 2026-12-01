// コピーの検証: a copy read back and compared with its original, byte for byte. The copy is read past Windows' cache
// (FILE_FLAG_NO_BUFFERING; NTFS first writes out what its cache still holds of the file): what is compared is what the
// disk gives back, not the bytes the copy left in memory. A network share's own cache on the server is out of reach.
// The original is read the ordinary way. Like a copy (CopyOp), each comparison has a thread of its own, reports its
// progress and can be stopped.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace ShellHost {
  static class VerifyOp {
    sealed class Job { public volatile bool Cancel; }
    static readonly Dictionary<long, Job> jobs = new Dictionary<long, Job>();

    const uint FILE_FLAG_NO_BUFFERING = 0x20000000, FILE_FLAG_SEQUENTIAL_SCAN = 0x08000000;
    const uint MEM_COMMIT = 0x1000, MEM_RESERVE = 0x2000, MEM_RELEASE = 0x8000, PAGE_READWRITE = 0x04;
    /// <summary>read at a time: a multiple of every sector size (and the buffers are page-aligned: VirtualAlloc)</summary>
    const int Chunk = 1 << 20;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(SafeFileHandle h, IntPtr buf, int toRead, out int read, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileSizeEx(SafeFileHandle h, out long size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr VirtualAlloc(IntPtr addr, UIntPtr size, uint type, uint protect);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool VirtualFree(IntPtr addr, UIntPtr size, uint type);
    [DllImport("msvcrt.dll", CallingConvention = CallingConvention.Cdecl)]
    static extern int memcmp(IntPtr a, IntPtr b, UIntPtr count);

    public static void Start(long id, string src, string dst) {
      var job = new Job();
      lock (jobs) jobs[id] = job;
      Program.BeginOp();
      var t = new Thread(delegate () {
        try {
          Program.Reply(id, Verify(id, src, dst, job));
        } catch (Exception e) {
          Program.Fail(id, e);
        } finally {
          lock (jobs) jobs.Remove(id);
          Program.EndOp();
        }
      });
      t.IsBackground = true;
      t.Name = "verify";
      t.Start();
    }

    /// <summary>Stop the comparison `target` (the id of its verifyFile request); unknown or finished ids are ignored.</summary>
    public static void Cancel(long target) {
      lock (jobs) {
        Job j;
        if (jobs.TryGetValue(target, out j)) j.Cancel = true;
      }
    }

    /// <summary>The app went away (stdin closed): nobody waits for an answer.</summary>
    public static void CancelAll() {
      lock (jobs) {
        foreach (var j in jobs.Values) j.Cancel = true;
      }
    }

    static SafeFileHandle Open(string path, uint flags) {
      return Win.CreateFileW(Listing.LongPath(path.Replace('/', '\\')), Win.GENERIC_READ, Win.FILE_SHARE_ALL, IntPtr.Zero, Win.OPEN_EXISTING, flags, IntPtr.Zero);
    }

    /// <summary>`want` bytes (fewer only at the end of the file) into `buf`. A handle read past the cache (`once`) takes
    /// one read: it gives all that was asked or what is left, and a second read from where a short one ended would not
    /// <summary>Read up to `want` bytes. Unbuffered reads on SMB/NAS can return sector-aligned short reads (e.g. 64 KiB)
    /// before EOF: keep reading while aligned; stop if unaligned (final tail block) or signal fallback on ERROR_INVALID_PARAMETER.</summary>
    static int ReadAll(SafeFileHandle h, IntPtr buf, int want, string path, bool unbuffered, out bool needCachedFallback) {
      needCachedFallback = false;
      int got = 0;
      while (got < want) {
        int n;
        if (!ReadFile(h, IntPtr.Add(buf, got), want - got, out n, IntPtr.Zero)) {
          int err = Marshal.GetLastWin32Error();
          if (unbuffered && (err == 87 || err == 50 || err == 1)) {
            needCachedFallback = true;
            return 0;
          }
          throw Listing.ErrorFor(err, path);
        }
        if (n == 0) break;
        got += n;
        // On an unbuffered handle, a short read not aligned to a 4 KiB sector boundary means we hit the final EOF block
        if (unbuffered && (got & 4095) != 0) break;
      }
      return got;
    }

    static string Progress(long done) {
      return "{\"done\":" + done.ToString(CultureInfo.InvariantCulture) + "}";
    }

    /// <summary>{"same":bool,"cached":bool}: whether the copy holds the same bytes as the original; `cached`: the copy's
    /// file system would not be read past its cache, and it was read the ordinary way.</summary>
    static string Verify(long id, string src, string dst, Job job) {
      return VerifyPass(id, src, dst, job, false);
    }

    static string VerifyPass(long id, string src, string dst, Job job, bool forceCached) {
      SafeFileHandle a = null, b = null;
      IntPtr bufA = IntPtr.Zero, bufB = IntPtr.Zero;
      try {
        a = Open(src, FILE_FLAG_SEQUENTIAL_SCAN);
        if (a.IsInvalid) throw Listing.ErrorFor(Marshal.GetLastWin32Error(), src);
        bool cached = forceCached;
        if (!cached) {
          b = Open(dst, FILE_FLAG_NO_BUFFERING | FILE_FLAG_SEQUENTIAL_SCAN);
          if (b.IsInvalid) {
            int err = Marshal.GetLastWin32Error();
            b.Dispose();
            b = null;
            if (err != 87 && err != 50 && err != 1) throw Listing.ErrorFor(err, dst);
            cached = true;
          }
        }
        if (cached) {
          b = Open(dst, FILE_FLAG_SEQUENTIAL_SCAN);
          if (b.IsInvalid) throw Listing.ErrorFor(Marshal.GetLastWin32Error(), dst);
        }
        long sizeA, sizeB;
        if (!GetFileSizeEx(a, out sizeA)) throw Listing.ErrorFor(Marshal.GetLastWin32Error(), src);
        if (!GetFileSizeEx(b, out sizeB)) throw Listing.ErrorFor(Marshal.GetLastWin32Error(), dst);
        if (sizeA != sizeB) return Result(false, cached);
        bufA = VirtualAlloc(IntPtr.Zero, (UIntPtr)Chunk, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        bufB = VirtualAlloc(IntPtr.Zero, (UIntPtr)Chunk, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        if (bufA == IntPtr.Zero || bufB == IntPtr.Zero) throw new HostError("ENOMEM", "out of memory");
        long done = 0, lastEvent = long.MinValue;
        var clock = Stopwatch.StartNew();
        while (true) {
          if (job.Cancel) throw new HostError("ECANCELED", "cancelled: " + dst);
          bool fbA, fbB;
          int na = ReadAll(a, bufA, Chunk, src, false, out fbA);
          int nb = ReadAll(b, bufB, Chunk, dst, !cached, out fbB);
          if (fbB && !cached) {
            // Unbuffered ReadFile refused on this FS/SMB share: restart cleanly using cached sequential reads
            a.Dispose(); a = null;
            b.Dispose(); b = null;
            VirtualFree(bufA, UIntPtr.Zero, MEM_RELEASE); bufA = IntPtr.Zero;
            VirtualFree(bufB, UIntPtr.Zero, MEM_RELEASE); bufB = IntPtr.Zero;
            return VerifyPass(id, src, dst, job, true);
          }
          if (na != nb) return Result(false, cached);
          if (na == 0) break;
          if (memcmp(bufA, bufB, (UIntPtr)na) != 0) return Result(false, cached);
          done += na;
          long now = clock.ElapsedMilliseconds;
          if (lastEvent == long.MinValue || now - lastEvent >= 150) {
            lastEvent = now;
            Program.Event(id, Progress(done));
          }
          if (na < Chunk) break;
        }
        Program.Event(id, Progress(done));
        return Result(true, cached);
      } finally {
        if (a != null) a.Dispose();
        if (b != null) b.Dispose();
        if (bufA != IntPtr.Zero) VirtualFree(bufA, UIntPtr.Zero, MEM_RELEASE);
        if (bufB != IntPtr.Zero) VirtualFree(bufB, UIntPtr.Zero, MEM_RELEASE);
      }
    }

    static string Result(bool same, bool cached) {
      return J.Obj("same", J.B(same), "cached", J.B(cached));
    }
  }
}
