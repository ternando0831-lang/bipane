// What the preview shows for programs and certificates: version resource, CPU, .NET, and whose signature it carries
// (embedded Authenticode, else the Windows catalogs — most of System32 is signed that way); the certificates in a
// .cer / .crt / .pem / .p7b. Nothing here runs or loads the file as code.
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
          var v = FileVersionInfo.GetVersionInfo(path);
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
      string signer, via;
      string status = Signature(path, out signer, out via);
      parts.Add("\"signature\":" + J.Obj("status", J.Q(status), "signer", J.Q(signer), "via", J.Q(via)));
      return "{" + string.Join(",", parts) + "}";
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
        using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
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
    [DllImport("wintrust.dll")] static extern IntPtr CryptCATAdminEnumCatalogFromHash(IntPtr h, byte[] hash, uint cb, uint flags, IntPtr prev);
    [DllImport("wintrust.dll")] static extern bool CryptCATCatalogInfoFromContext(IntPtr cat, ref CATALOG_INFO info, uint flags);
    [DllImport("wintrust.dll")] static extern bool CryptCATAdminReleaseCatalogContext(IntPtr h, IntPtr cat, uint flags);
    [DllImport("wintrust.dll")] static extern bool CryptCATAdminReleaseContext(IntPtr h, uint flags);
    [DllImport("crypt32.dll", CharSet = CharSet.Unicode)] static extern uint CertGetNameStringW(IntPtr cert, uint type, uint flags, IntPtr para, StringBuilder name, uint cch);

    /// <summary>"valid" / "none" / "untrusted" / "expired" / "revoked" / "bad" (tampered or malformed) / "error:hex".</summary>
    static string Signature(string path, out string signer, out string via) {
      via = "embedded";
      var fi = new WINTRUST_FILE_INFO { cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_FILE_INFO)), pcwszFilePath = path };
      string s = null;
      int hr = WithStruct(fi, delegate (IntPtr p) { return Verify(1 /*WTD_CHOICE_FILE*/, p, out s); });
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

    /// <summary>Signed through a Windows catalog (.cat) rather than in the file: find the catalog that lists its hash.</summary>
    static bool Catalog(string path, out int hr, out string signer) {
      hr = TRUST_E_NOSIGNATURE;
      signer = null;
      foreach (var alg in new[] { "SHA256", "SHA1" }) {
        IntPtr admin;
        if (!CryptCATAdminAcquireContext2(out admin, IntPtr.Zero, alg, IntPtr.Zero, 0)) continue;
        try {
          using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
            uint cb = 0;
            CryptCATAdminCalcHashFromFileHandle2(admin, fs.SafeFileHandle, ref cb, null, 0);
            if (cb == 0 || cb > 128) continue;
            var hash = new byte[cb];
            if (!CryptCATAdminCalcHashFromFileHandle2(admin, fs.SafeFileHandle, ref cb, hash, 0)) continue;
            IntPtr cat = CryptCATAdminEnumCatalogFromHash(admin, hash, cb, 0, IntPtr.Zero);
            if (cat == IntPtr.Zero) continue;
            try {
              var ci = new CATALOG_INFO { cbStruct = (uint)Marshal.SizeOf(typeof(CATALOG_INFO)) };
              if (!CryptCATCatalogInfoFromContext(cat, ref ci, 0)) continue;
              var wc = new WINTRUST_CATALOG_INFO {
                cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_CATALOG_INFO)), pcwszCatalogFilePath = ci.wszCatalogFile,
                pcwszMemberTag = BitConverter.ToString(hash).Replace("-", ""), pcwszMemberFilePath = path, hCatAdmin = admin
              };
              string s = null;
              hr = WithStruct(wc, delegate (IntPtr p) { return Verify(2 /*WTD_CHOICE_CATALOG*/, p, out s); });
              signer = s;
              return true;
            } finally {
              CryptCATAdminReleaseCatalogContext(admin, cat, 0);
            }
          }
        } catch {
          // unreadable (locked, gone): no catalog answer
        } finally {
          CryptCATAdminReleaseContext(admin, 0);
        }
      }
      return false;
    }

    // ---------- certificates ----------
    public static string Certs(string path) {
      var fi = new System.IO.FileInfo(path);
      if (fi.Length > 4 * 1024 * 1024) throw new HostError("EFBIG", "too large");
      var col = new X509Certificate2Collection();
      col.Import(File.ReadAllBytes(path)); // DER, Base64 (PEM) and PKCS #7 (.p7b); never a private key
      var items = new List<string>();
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
    }
  }
}
