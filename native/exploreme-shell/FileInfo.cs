// What the preview shows for programs and certificates: version resource, CPU, .NET, and whose signature it carries
// (embedded Authenticode, else the Windows catalogs — most of System32 is signed that way); the certificates in a
// .cer / .crt / .pem / .p7b. Nothing here runs or loads the file as code. Requests take turns on a worker of their
// own (Thumbs, Kind.Inspect: newest first, dropped by key once the preview has moved on).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace ShellHost {
  static class FileInfoOp {
    public static string Exe(string path) {
      var parts = new List<string>();
      if (!path.EndsWith(".msi", StringComparison.OrdinalIgnoreCase)) {
        try {
          var v = FileVersionInfo.GetVersionInfo(path); // (a path over 260 characters: none — .NET refuses it, \\?\ too)
          parts.Add("\"version\":" + J.Obj(
            "description", J.Q(Clean(v.FileDescription)), "product", J.Q(Clean(v.ProductName)), "company", J.Q(Clean(v.CompanyName)),
            "fileVersion", J.Q(Clean(v.FileVersion)), "productVersion", J.Q(Clean(v.ProductVersion)),
            "copyright", J.Q(Clean(v.LegalCopyright)), "originalName", J.Q(Clean(v.OriginalFilename))));
        } catch { }
        string machine, subsystem;
        bool dotnet;
        if (ReadPe(path, out machine, out subsystem, out dotnet))
          parts.Add("\"pe\":" + J.Obj("machine", J.Q(machine), "subsystem", J.Q(subsystem), "dotnet", J.B(dotnet)));
      }
      string skip = TooLargeToVerify(path);
      if (skip != null) {
        // checking means reading (hashing) the whole file: not for a preview of a huge or far-away one
        parts.Add("\"signature\":" + J.Obj("status", J.Q("skipped"), "signer", "null", "via", "null", "reason", J.Q(skip)));
      } else {
        string signer, via;
        string status = Signature(path, out signer, out via);
        parts.Add("\"signature\":" + J.Obj("status", J.Q(status), "signer", J.Q(signer), "via", J.Q(via)));
      }
      return "{" + string.Join(",", parts) + "}";
    }

    const long NetworkVerifyMax = 64L << 20, LocalVerifyMax = 1L << 30;

    /// <summary>"network" (over 64 MB on a share or network drive) / "size" (over 1 GB) / null (check it).</summary>
    static string TooLargeToVerify(string path) {
      long size = Win.FileSize(path);
      if (size < 0) return null; // unreadable: the check itself reports it
      if (size > LocalVerifyMax) return "size";
      if (size > NetworkVerifyMax && OnNetwork(path)) return "network";
      return null;
    }

    static bool OnNetwork(string p) {
      if (p.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return true;
      if (p.StartsWith(@"\\?\") || p.StartsWith(@"\\.\")) p = p.Substring(4);
      else if (p.StartsWith(@"\\")) return true;
      return p.Length >= 2 && p[1] == ':' && Win.GetDriveTypeW(p.Substring(0, 2) + "\\") == 4 /*DRIVE_REMOTE*/;
    }

    static string Clean(string s) {
      if (s == null) return null;
      s = s.Trim().TrimEnd('\0');
      return s.Length == 0 ? null : s;
    }

    // ---------- PE header ----------
    static bool ReadPe(string path, out string machine, out string subsystem, out bool dotnet) {
      machine = null; subsystem = null; dotnet = false;
      try {
        using (var fs = Win.OpenRead(path)) // (long paths too: .NET's own FileStream refuses them)
        using (var br = new BinaryReader(fs)) {
          if (fs.Length < 0x40 || br.ReadUInt16() != 0x5A4D) return false; // MZ
          fs.Position = 0x3C;
          int pe = br.ReadInt32();
          if (pe <= 0 || pe > fs.Length - 24) return false;
          fs.Position = pe;
          if (br.ReadUInt32() != 0x00004550) return false; // PE\0\0
          ushort m = br.ReadUInt16();
          switch (m) {
            case 0x8664: machine = "x64"; break;
            case 0x014C: machine = "x86"; break;
            case 0xAA64: machine = "ARM64"; break;
            case 0x01C4: machine = "ARM"; break;
            case 0x0200: machine = "IA64"; break;
            default: machine = "0x" + m.ToString("X4"); break;
          }
          fs.Position = pe + 20;
          ushort optSize = br.ReadUInt16();
          long opt = pe + 24;
          if (optSize < 70) return true;
          fs.Position = opt;
          ushort magic = br.ReadUInt16();
          fs.Position = opt + 68;
          ushort sub = br.ReadUInt16();
          subsystem = sub == 2 ? "gui" : sub == 3 ? "console" : sub == 1 ? "native" : sub == 10 || sub == 11 || sub == 12 || sub == 13 ? "efi" : null;
          // the CLR header is data directory 14 (after the fixed fields: 96 bytes in PE32, 112 in PE32+)
          long dirs = opt + (magic == 0x20B ? 112 : 96);
          if (dirs + 15 * 8 <= opt + optSize) {
            fs.Position = dirs + 14 * 8 + 4;
            dotnet = br.ReadUInt32() != 0;
          }
          return true;
        }
      } catch {
        return false;
      }
    }

    // ---------- Authenticode ----------
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WINTRUST_FILE_INFO { public uint cbStruct; public string pcwszFilePath; public IntPtr hFile; public IntPtr pgKnownSubject; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WINTRUST_CATALOG_INFO {
      public uint cbStruct; public uint dwCatalogVersion; public string pcwszCatalogFilePath; public string pcwszMemberTag;
      public string pcwszMemberFilePath; public IntPtr hMemberFile; public IntPtr pbCalculatedFileHash; public uint cbCalculatedFileHash;
      public IntPtr pcCatalogContext; public IntPtr hCatAdmin;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WINTRUST_DATA {
      public uint cbStruct; public IntPtr pPolicyCallbackData; public IntPtr pSIPClientData; public uint dwUIChoice; public uint fdwRevocationChecks;
      public uint dwUnionChoice; public IntPtr pInfo; public uint dwStateAction; public IntPtr hWVTStateData; public IntPtr pwszURLReference;
      public uint dwProvFlags; public uint dwUIContext; public IntPtr pSignatureSettings;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct CATALOG_INFO { public uint cbStruct; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string wszCatalogFile; }

    static readonly Guid VerifyV2 = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
    const int TRUST_E_NOSIGNATURE = unchecked((int)0x800B0100);

    [DllImport("wintrust.dll")] static extern int WinVerifyTrust(IntPtr hwnd, ref Guid action, ref WINTRUST_DATA data);
    [DllImport("wintrust.dll")] static extern IntPtr WTHelperProvDataFromStateData(IntPtr state);
    [DllImport("wintrust.dll")] static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr prov, uint idxSigner, bool counter, uint idxCounter);
    [DllImport("wintrust.dll", CharSet = CharSet.Unicode)] static extern bool CryptCATAdminAcquireContext2(out IntPtr h, IntPtr subsystem, string hashAlg, IntPtr policy, uint flags);
    [DllImport("wintrust.dll")] static extern bool CryptCATAdminCalcHashFromFileHandle2(IntPtr h, SafeFileHandle file, ref uint cb, byte[] hash, uint flags);
    [DllImport("wintrust.dll")] static extern IntPtr CryptCATAdminEnumCatalogFromHash(IntPtr h, byte[] hash, uint cb, uint flags, ref IntPtr prev);
    [DllImport("wintrust.dll")] static extern bool CryptCATCatalogInfoFromContext(IntPtr cat, ref CATALOG_INFO info, uint flags);
    [DllImport("wintrust.dll")] static extern bool CryptCATAdminReleaseCatalogContext(IntPtr h, IntPtr cat, uint flags);
    [DllImport("wintrust.dll")] static extern bool CryptCATAdminReleaseContext(IntPtr h, uint flags);
    [DllImport("crypt32.dll", CharSet = CharSet.Unicode)] static extern uint CertGetNameStringW(IntPtr cert, uint type, uint flags, IntPtr para, StringBuilder name, uint cch);

    /// <summary>"valid" / "none" / "untrusted" / "expired" / "revoked" / "bad" (tampered or malformed) / "error:hex".</summary>
    static string Signature(string path, out string signer, out string via) {
      via = "embedded";
      string s = null;
      int hr;
      // handed an open file and the \\?\ form: with the plain path WinVerifyTrust cannot open one over 260 characters
      // (CRYPT_E_FILE_ERROR, measured) and the preview said "error" for an unsigned program
      System.IO.FileStream fs = null;
      try { fs = Win.OpenRead(path); } catch { } // (unreadable: the check itself reports it)
      try {
        var fi = new WINTRUST_FILE_INFO {
          cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_FILE_INFO)), pcwszFilePath = Listing.LongPath(path),
          hFile = fs == null ? IntPtr.Zero : fs.SafeFileHandle.DangerousGetHandle()
        };
        hr = WithStruct(fi, delegate (IntPtr p) { return Verify(1 /*WTD_CHOICE_FILE*/, p, out s); });
      } finally {
        if (fs != null) fs.Dispose();
      }
      signer = s;
      if (hr == TRUST_E_NOSIGNATURE) {
        via = null;
        string catSigner;
        int catHr;
        if (Catalog(path, out catHr, out catSigner)) {
          hr = catHr;
          signer = catSigner;
          via = "catalog";
        }
      }
      return Status(hr);
    }

    static string Status(int hr) {
      switch ((uint)hr) {
        case 0: return "valid";
        case 0x800B0100: return "none";
        case 0x800B0004: case 0x800B0109: case 0x800B010A: case 0x800B0111: case 0x80096019: return "untrusted"; // not trusted / untrusted root / chain / explicitly distrusted / basic constraints
        case 0x800B0101: return "expired";
        case 0x80092010: return "revoked";
        case 0x80096010: case 0x80096011: case 0x800B0003: case 0x80096001: return "bad"; // bad digest / malformed / unknown form / invalid signature
        default: return "error:" + ((uint)hr).ToString("X8");
      }
    }

    delegate int WithPtr(IntPtr p);
    static int WithStruct(object s, WithPtr use) {
      IntPtr p = Marshal.AllocHGlobal(Marshal.SizeOf(s));
      Marshal.StructureToPtr(s, p, false);
      try { return use(p); } finally {
        Marshal.DestroyStructure(p, s.GetType());
        Marshal.FreeHGlobal(p);
      }
    }

    static int Verify(uint choice, IntPtr info, out string signer) {
      signer = null;
      // no UI, no revocation, and nothing fetched from the network (a preview must not phone out)
      var d = new WINTRUST_DATA {
        cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_DATA)), dwUIChoice = 2 /*WTD_UI_NONE*/, fdwRevocationChecks = 0 /*WTD_REVOKE_NONE*/,
        dwUnionChoice = choice, pInfo = info, dwStateAction = 1 /*VERIFY*/, dwProvFlags = 0x10 /*REVOCATION_CHECK_NONE*/ | 0x1000 /*CACHE_ONLY_URL_RETRIEVAL*/
      };
      Guid a = VerifyV2;
      int hr = WinVerifyTrust(new IntPtr(-1), ref a, ref d);
      try {
        IntPtr prov = WTHelperProvDataFromStateData(d.hWVTStateData);
        IntPtr sgnr = prov == IntPtr.Zero ? IntPtr.Zero : WTHelperGetProvSignerFromChain(prov, 0, false, 0);
        // CRYPT_PROVIDER_SGNR: cbStruct, FILETIME sftVerifyAsOf, csCertChain, (pad) pasCertChain at 16 on x64;
        // CRYPT_PROVIDER_CERT: cbStruct, (pad) pCert at 8
        IntPtr chain = sgnr == IntPtr.Zero ? IntPtr.Zero : Marshal.ReadIntPtr(sgnr, 16);
        IntPtr cert = chain == IntPtr.Zero ? IntPtr.Zero : Marshal.ReadIntPtr(chain, 8);
        if (cert != IntPtr.Zero) {
          var sb = new StringBuilder(256);
          if (CertGetNameStringW(cert, 4 /*CERT_NAME_SIMPLE_DISPLAY_TYPE*/, 0, IntPtr.Zero, sb, 256) > 1) signer = sb.ToString();
        }
      } finally {
        d.dwStateAction = 2; // CLOSE
        WinVerifyTrust(new IntPtr(-1), ref a, ref d);
      }
      return hr;
    }

    /// <summary>
    /// Signed through a Windows catalog (.cat) rather than in the file: find the catalog that lists its hash. A program
    /// (PE) is read once for both hashes (SHA-256 catalogs, then the older SHA-1 ones), and the hash is handed to the
    /// verification so it does not read the file again. Anything else goes through Windows' own hashing (its format
    /// decides what is hashed: an .msi's streams, a .cab's contents), SHA-1 only when SHA-256 found nothing.
    /// </summary>
    static bool Catalog(string path, out int hr, out string signer) {
      hr = TRUST_E_NOSIGNATURE;
      signer = null;
      byte[] sha256 = null, sha1 = null;
      bool pe;
      try { pe = PeHashes(path, out sha256, out sha1); } catch { return false; } // unreadable (locked, gone)
      bool foundAny = false;
      int bestHr = TRUST_E_NOSIGNATURE;
      string bestSigner = null;
      foreach (var alg in new[] { "SHA256", "SHA1" }) {
        IntPtr admin;
        if (!CryptCATAdminAcquireContext2(out admin, IntPtr.Zero, alg, IntPtr.Zero, 0)) continue;
        try {
          byte[] hash = pe ? (alg == "SHA256" ? sha256 : sha1) : WindowsHash(admin, path);
          if (hash == null) continue;
          IntPtr hashCopy = Marshal.AllocHGlobal(hash.Length);
          IntPtr prev = IntPtr.Zero;
          try {
            Marshal.Copy(hash, 0, hashCopy, hash.Length);
            IntPtr cat;
            while ((cat = CryptCATAdminEnumCatalogFromHash(admin, hash, (uint)hash.Length, 0, ref prev)) != IntPtr.Zero) {
              prev = cat;
              var ci = new CATALOG_INFO { cbStruct = (uint)Marshal.SizeOf(typeof(CATALOG_INFO)) };
              if (!CryptCATCatalogInfoFromContext(cat, ref ci, 0)) continue;
              var wc = new WINTRUST_CATALOG_INFO {
                cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_CATALOG_INFO)), pcwszCatalogFilePath = ci.wszCatalogFile,
                pcwszMemberTag = BitConverter.ToString(hash).Replace("-", ""), pcwszMemberFilePath = Listing.LongPath(path), hCatAdmin = admin,
                pbCalculatedFileHash = hashCopy, cbCalculatedFileHash = (uint)hash.Length
              };
              string s = null;
              int curHr = WithStruct(wc, delegate (IntPtr p) { return Verify(2 /*WTD_CHOICE_CATALOG*/, p, out s); });
              if (curHr == 0) {
                hr = 0;
                signer = s;
                return true;
              }
              if (!foundAny) {
                foundAny = true;
                bestHr = curHr;
                bestSigner = s;
              }
            }
            // EnumCatalogFromHash returning null already released the last prev handle
            prev = IntPtr.Zero;
          } finally {
            if (prev != IntPtr.Zero) CryptCATAdminReleaseCatalogContext(admin, prev, 0);
            Marshal.FreeHGlobal(hashCopy);
          }
        } catch {
          // unreadable (locked, gone): no catalog answer
        } finally {
          CryptCATAdminReleaseContext(admin, 0);
        }
      }
      if (foundAny) {
        hr = bestHr;
        signer = bestSigner;
        return true;
      }
      return false;
    }

    static byte[] WindowsHash(IntPtr admin, string path) {
      using (var fs = Win.OpenRead(path)) {
        uint cb = 0;
        CryptCATAdminCalcHashFromFileHandle2(admin, fs.SafeFileHandle, ref cb, null, 0);
        if (cb == 0 || cb > 128) return null;
        var hash = new byte[cb];
        return CryptCATAdminCalcHashFromFileHandle2(admin, fs.SafeFileHandle, ref cb, hash, 0) ? hash : null;
      }
    }

    /// <summary>
    /// The Authenticode hash of a PE file (what catalogs list for programs), SHA-256 and SHA-1 in one read: the whole
    /// file except the CheckSum field, the certificate table's directory entry and the table itself, then zeros up to a
    /// multiple of 8 bytes. Matches CryptCATAdminCalcHashFromFileHandle2 (checked 2026-09-25 on System32 programs,
    /// a signed electron.exe and unsigned files with 1–13 extra bytes). false (hash nothing) for anything unusual — not
    /// a PE, a table not at the very end — which Windows' own hashing then does.
    /// </summary>
    static bool PeHashes(string path, out byte[] sha256, out byte[] sha1) {
      sha256 = null;
      sha1 = null;
      using (var fs = Win.OpenRead(path)) { // a path over 260 characters: a wrong "unsigned" otherwise
        long len = fs.Length;
        if (len < 0x40) return false;
        var head = new byte[(int)Math.Min(len, 4096)];
        int got = 0;
        while (got < head.Length) { int n = fs.Read(head, got, head.Length - got); if (n <= 0) break; got += n; }
        if (got < 0x40 || head[0] != 'M' || head[1] != 'Z') return false;
        long peLong = BitConverter.ToInt32(head, 0x3C);
        if (peLong <= 0 || peLong + 26L > got) return false;
        int pe = (int)peLong;
        if (BitConverter.ToUInt32(head, pe) != 0x00004550) return false;
        int optSize = BitConverter.ToUInt16(head, pe + 20);
        int opt = pe + 24;
        ushort magic = BitConverter.ToUInt16(head, opt);
        if (magic != 0x10B && magic != 0x20B) return false;
        int dirs = opt + (magic == 0x20B ? 112 : 96);
        int checksum = opt + 64;
        int certDir = dirs + 4 * 8; // IMAGE_DIRECTORY_ENTRY_SECURITY
        if (certDir + 8 > opt + optSize || certDir + 8 > got) return false;
        if (BitConverter.ToUInt32(head, dirs - 4) < 5) return false; // NumberOfRvaAndSizes: no security entry
        long certOff = BitConverter.ToUInt32(head, certDir), certLen = BitConverter.ToUInt32(head, certDir + 4);
        bool hasTable = certOff != 0 && certLen != 0;
        if (hasTable && (certOff < certDir + 8 || certOff + certLen != len || len % 8 != 0)) return false;
        long end = hasTable ? certOff : len;

        // the CNG implementations (hardware SHA where the CPU has it): SHA256.Create() is the slow managed one here
        var h256 = new System.Security.Cryptography.SHA256Cng();
        var h1 = new System.Security.Cryptography.SHA1Cng();
        try {
          fs.Position = 0;
          var buf = new byte[1 << 20];
          long pos = 0;
          while (pos < end) {
            int n = fs.Read(buf, 0, (int)Math.Min(buf.Length, end - pos));
            if (n <= 0) return false; // shorter than it said (being written): let Windows try
            // the two skipped fields sit in the first block; everything else goes in as read
            int from = 0;
            foreach (var skip in new[] { new[] { checksum, 4 }, new[] { certDir, 8 } }) {
              long s = skip[0], e = skip[0] + skip[1];
              if (e <= pos || s >= pos + n) continue;
              int a = (int)Math.Max(0, s - pos), b = (int)Math.Min(n, e - pos);
              if (a > from) { h256.TransformBlock(buf, from, a - from, null, 0); h1.TransformBlock(buf, from, a - from, null, 0); }
              from = Math.Max(from, b);
            }
            if (n > from) { h256.TransformBlock(buf, from, n - from, null, 0); h1.TransformBlock(buf, from, n - from, null, 0); }
            pos += n;
          }
          var pad = new byte[(8 - (int)(end % 8)) % 8];
          h256.TransformFinalBlock(pad, 0, pad.Length);
          h1.TransformFinalBlock(pad, 0, pad.Length);
          sha256 = h256.Hash;
          sha1 = h1.Hash;
          return true;
        } finally {
          h256.Dispose();
          h1.Dispose();
        }
      }
    }

    // ---------- certificates ----------
    public static string Certs(string path) {
      // (Win.FileSize / Win.OpenRead: long paths too — .NET's own FileInfo / File.ReadAllBytes refuse them)
      long size = Win.FileSize(path);
      if (size < 0) throw new HostError("ENOENT", "cannot read: " + path);
      if (size > 4 * 1024 * 1024) throw new HostError("EFBIG", "too large");
      byte[] bytes;
      using (var fs = Win.OpenRead(path)) {
        bytes = new byte[(int)fs.Length];
        int got = 0;
        while (got < bytes.Length) { int n = fs.Read(bytes, got, bytes.Length - got); if (n <= 0) break; got += n; }
        if (got < bytes.Length) Array.Resize(ref bytes, got);
      }
      var col = new X509Certificate2Collection();
      // DER, Base64 (PEM) and PKCS #7 (.p7b). The bytes are the file's, not ours: a PKCS #12 (.pfx) without a password
      // imports its private key too, and by default Windows would keep that key in the user's key store for good.
      // EphemeralKeySet (.NET 4.7.2+) keeps it in memory only, and the certificates are released at the end.
      col.Import(bytes, null, X509KeyStorageFlags.EphemeralKeySet);
      var items = new List<string>();
      try {
        foreach (X509Certificate2 c in col) {
          if (items.Count >= 20) break;
          items.Add(J.Obj(
            "subject", J.Q(c.GetNameInfo(X509NameType.SimpleName, false)), "subjectFull", J.Q(c.Subject),
            "issuer", J.Q(c.GetNameInfo(X509NameType.SimpleName, true)), "issuerFull", J.Q(c.Issuer),
            "notBefore", J.N((c.NotBefore.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds),
            "notAfter", J.N((c.NotAfter.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds),
            "thumbprint", J.Q(c.Thumbprint), "serial", J.Q(c.SerialNumber), "algorithm", J.Q(c.SignatureAlgorithm.FriendlyName)));
        }
        return J.Obj("certs", J.Arr(items), "count", col.Count.ToString());
      } finally {
        foreach (X509Certificate2 c in col) c.Dispose();
      }
    }
  }
}
