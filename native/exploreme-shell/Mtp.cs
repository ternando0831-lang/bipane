// Portable devices (MTP / PTP / WPD) via Windows Shell Namespace (FOLDERID_ComputerFolder, IShellItem2,
// IFileOperation + IFileOperationProgressSink, BHID_Stream, IShellItemImageFactory) and live device-change
// push notifications (RegisterDeviceNotificationW for GUID_DEVINTERFACE_WPD + SHChangeNotifyRegister on This PC).
// C# 5 (in-box .NET Framework 4.8 csc).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace ShellHost {
  [ComImport, Guid("70629033-e363-4a28-a567-0db78006e6d7"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumShellItems {
    [PreserveSig] int Next(uint celt, [MarshalAs(UnmanagedType.Interface)] out IShellItem rgelt, out uint pceltFetched);
    [PreserveSig] int Skip(uint celt);
    [PreserveSig] int Reset();
    [PreserveSig] int Clone([MarshalAs(UnmanagedType.Interface)] out IEnumShellItems ppenum);
  }

  [ComImport, Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOperationProgressSink {
    [PreserveSig] int StartOperations();
    [PreserveSig] int FinishOperations(int hrResult);
    [PreserveSig] int PreRenameItem(uint dwFlags, IShellItem psiItem, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostRenameItem(uint dwFlags, IShellItem psiItem, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, int hrRename, IShellItem psiNewlyCreated);
    [PreserveSig] int PreMoveItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostMoveItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, int hrMove, IShellItem psiNewlyCreated);
    [PreserveSig] int PreCopyItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostCopyItem(uint dwFlags, IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, int hrCopy, IShellItem psiNewlyCreated);
    [PreserveSig] int PreDeleteItem(uint dwFlags, IShellItem psiItem);
    [PreserveSig] int PostDeleteItem(uint dwFlags, IShellItem psiItem, int hrDelete, IShellItem psiNewlyCreated);
    [PreserveSig] int PreNewItem(uint dwFlags, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int PostNewItem(uint dwFlags, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, [MarshalAs(UnmanagedType.LPWStr)] string pszTemplateName, uint dwFileAttributes, int hrNew, IShellItem psiNewItem);
    [PreserveSig] int UpdateProgress(uint iWorkTotal, uint iWorkSoFar);
    [PreserveSig] int ResetTimer();
    [PreserveSig] int PauseTimer();
    [PreserveSig] int ResumeTimer();
  }

  [ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOperation {
    [PreserveSig] int Advise(IFileOperationProgressSink pfops, out uint pdwCookie);
    [PreserveSig] int Unadvise(uint dwCookie);
    [PreserveSig] int SetOperationFlags(uint dwOperationFlags);
    [PreserveSig] int SetProgressMessage([MarshalAs(UnmanagedType.LPWStr)] string pszMessage);
    [PreserveSig] int SetProgressDialog(IntPtr popd);
    [PreserveSig] int SetProperties(IntPtr pproparray);
    [PreserveSig] int SetOwnerWindow(IntPtr hwndOwner);
    [PreserveSig] int ApplyPropertiesToItem(IShellItem psiItem);
    [PreserveSig] int ApplyPropertiesToItems([MarshalAs(UnmanagedType.IUnknown)] object punkItems);
    [PreserveSig] int RenameItem(IShellItem psiItem, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, IFileOperationProgressSink pfopsItem);
    [PreserveSig] int RenameItems([MarshalAs(UnmanagedType.IUnknown)] object pUnkItems, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName);
    [PreserveSig] int MoveItem(IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszNewName, IFileOperationProgressSink pfopsItem);
    [PreserveSig] int MoveItems([MarshalAs(UnmanagedType.IUnknown)] object punkItems, IShellItem psiDestinationFolder);
    [PreserveSig] int CopyItem(IShellItem psiItem, IShellItem psiDestinationFolder, [MarshalAs(UnmanagedType.LPWStr)] string pszCopyName, IFileOperationProgressSink pfopsItem);
    [PreserveSig] int CopyItems([MarshalAs(UnmanagedType.IUnknown)] object punkItems, IShellItem psiDestinationFolder);
    [PreserveSig] int DeleteItem(IShellItem psiItem, IFileOperationProgressSink pfopsItem);
    [PreserveSig] int DeleteItems([MarshalAs(UnmanagedType.IUnknown)] object punkItems);
    [PreserveSig] int NewItem(IShellItem psiDestinationFolder, uint dwFileAttributes, [MarshalAs(UnmanagedType.LPWStr)] string pszName, [MarshalAs(UnmanagedType.LPWStr)] string pszTemplateName, IFileOperationProgressSink pfopsItem);
    [PreserveSig] int PerformOperations();
    [PreserveSig] int GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool pfAnyOperationsAborted);
  }

  static class Mtp {
    const string Prefix = @"mtp:\";
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    static readonly Guid FOLDERID_ComputerFolder = new Guid("0AC0837C-BBF8-452A-850D-79D08E667CA7");
    static readonly Guid GUID_DEVINTERFACE_WPD = new Guid("6AC27878-A6FA-4155-BA85-F98F491D4F33");
    static readonly Guid CLSID_FileOperation = new Guid("3ad05575-8857-4850-9277-11b85bdb8e09");
    static readonly Guid IID_IShellItem = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
    static readonly Guid IID_IShellItem2 = new Guid("7e9fb0d3-919f-4307-ab2e-9b1860310c93");
    static readonly Guid IID_IEnumShellItems = new Guid("70629033-e363-4a28-a567-0db78006e6d7");
    static readonly Guid IID_IStream = new Guid("0000000c-0000-0000-C000-000000000046");
    static readonly Guid IID_IDataObject = new Guid("0000010e-0000-0000-C000-000000000046");
    static readonly Guid IID_IShellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
    static readonly Guid BHID_EnumItems = new Guid("94f60519-2850-4924-aa5a-d15e84868039");
    static readonly Guid BHID_Stream = new Guid("1cebb3ab-7c10-499a-a417-92ca16c4cb83");

    static readonly PROPERTYKEY PKEY_ItemTypeText = new PROPERTYKEY(new Guid("B725F130-47EF-101A-A5F1-02608C9EEBAC"), 4);
    static readonly PROPERTYKEY PKEY_Size = new PROPERTYKEY(new Guid("B725F130-47EF-101A-A5F1-02608C9EEBAC"), 12);
    static readonly PROPERTYKEY PKEY_DateModified = new PROPERTYKEY(new Guid("B725F130-47EF-101A-A5F1-02608C9EEBAC"), 14);
    static readonly PROPERTYKEY PKEY_DateCreated = new PROPERTYKEY(new Guid("B725F130-47EF-101A-A5F1-02608C9EEBAC"), 15);
    static readonly PROPERTYKEY PKEY_FileName = new PROPERTYKEY(new Guid("41CF5AE0-F75A-4806-BD87-59C7D9248EB9"), 100);
    static readonly PROPERTYKEY PKEY_FreeSpace = new PROPERTYKEY(new Guid("9B174B35-40FF-11D2-A27E-00C04FC30871"), 2);
    static readonly PROPERTYKEY PKEY_Capacity = new PROPERTYKEY(new Guid("9B174B35-40FF-11D2-A27E-00C04FC30871"), 3);
    static readonly PROPERTYKEY PKEY_Devices_ModelName = new PROPERTYKEY(new Guid("78C34FC8-104A-4ACA-9EA4-524D52996E57"), 39);

    const uint SIGDN_NORMALDISPLAY = 0x00000000;
    const uint SIGDN_PARENTRELATIVEEDITING = 0x80031001;
    const uint SIGDN_DESKTOPABSOLUTEPARSING = 0x80028000;

    const uint SFGAO_READONLY = 0x00040000;
    const uint SFGAO_HIDDEN = 0x00080000;
    const uint SFGAO_NONENUMERATED = 0x00100000;
    const uint SFGAO_STREAM = 0x00400000;
    const uint SFGAO_STORAGEANCESTOR = 0x00800000;
    const uint SFGAO_FILESYSANCESTOR = 0x10000000;
    const uint SFGAO_FOLDER = 0x20000000;
    const uint SFGAO_FILESYSTEM = 0x40000000;
    const uint SFGAO_LINK = 0x00010000;

    const uint FOF_SILENT = 0x0004;
    const uint FOF_NOCONFIRMATION = 0x0010;
    const uint FOF_NOCONFIRMMKDIR = 0x0200;
    const uint FOF_NOERRORUI = 0x0400;
    const uint FOFX_NOMINIMIZEBOX = 0x01000000;
    const int COPYENGINE_E_USER_CANCELLED = unchecked((int)0x80270000);
    const int COPYENGINE_E_ALREADY_EXISTS_NORMAL = unchecked((int)0x80270007);
    const int E_ABORT = unchecked((int)0x80004004);

    [DllImport("shell32.dll")]
    static extern int SHGetKnownFolderItem([In] ref Guid rfid, uint flags, IntPtr hToken, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);

    [DllImport("shell32.dll")]
    static extern int SHGetKnownFolderIDList([In] ref Guid rfid, uint flags, IntPtr hToken, out IntPtr ppidl);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DEV_BROADCAST_DEVICEINTERFACE {
      public int dbcc_size;
      public int dbcc_devicetype;
      public int dbcc_reserved;
      public Guid dbcc_classguid;
      public short dbcc_name;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SHChangeNotifyEntry {
      public IntPtr pidl;
      [MarshalAs(UnmanagedType.Bool)]
      public bool fRecursive;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr RegisterDeviceNotificationW(IntPtr hRecipient, ref DEV_BROADCAST_DEVICEINTERFACE notificationFilter, uint flags);

    [DllImport("user32.dll")]
    static extern bool UnregisterDeviceNotification(IntPtr handle);

    [DllImport("shell32.dll", EntryPoint = "#2")]
    static extern uint SHChangeNotifyRegister(IntPtr hwnd, int fSources, int fEvents, uint wMsg, int cEntries, ref SHChangeNotifyEntry pshcne);

    [DllImport("shell32.dll", EntryPoint = "#4")]
    static extern bool SHChangeNotifyDeregister(uint ulID);

    public static bool IsMtpPath(string p) {
      return p != null && p.Length > Prefix.Length && p.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase);
    }

    static string Normalize(string p) {
      if (p == null) return "";
      string s = p.Trim().Replace('/', '\\').TrimEnd('\\');
      if (s.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)) {
        var parts = s.Substring(Prefix.Length).Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length > 0) {
          parts[0] = parts[0].ToLowerInvariant();
          return Prefix + string.Join("\\", parts);
        }
      }
      return s;
    }

    static string[] SplitSegments(string mtpPath, out string deviceId) {
      deviceId = null;
      string norm = Normalize(mtpPath);
      if (!IsMtpPath(norm)) throw new HostError("EINVAL", "not an MTP path: " + mtpPath);
      var parts = norm.Substring(Prefix.Length).Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
      if (parts.Length == 0) throw new HostError("EINVAL", "empty MTP path: " + mtpPath);
      deviceId = parts[0];
      var segs = new string[parts.Length - 1];
      Array.Copy(parts, 1, segs, 0, segs.Length);
      return segs;
    }

    static string HashId(string s) {
      using (var sha = SHA1.Create()) {
        byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(s.ToLowerInvariant()));
        var sb = new StringBuilder("d_", 14);
        for (int i = 0; i < 6; i++) sb.Append(bytes[i].ToString("x2"));
        return sb.ToString();
      }
    }

    const int PathCacheMax = 5000;
    static readonly object cacheLock = new object();
    static readonly Dictionary<string, string> deviceParsing = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    static readonly Dictionary<string, string> pathParsingExact = new Dictionary<string, string>(StringComparer.Ordinal);
    static readonly Dictionary<string, LinkedListNode<string>> pathCacheNodes = new Dictionary<string, LinkedListNode<string>>(StringComparer.Ordinal);
    static readonly LinkedList<string> pathCacheOrder = new LinkedList<string>();

    static void RemoveCacheKeyLocked(string normPath) {
      pathParsingExact.Remove(normPath);
      LinkedListNode<string> node;
      if (pathCacheNodes.TryGetValue(normPath, out node)) {
        pathCacheOrder.Remove(node);
        pathCacheNodes.Remove(normPath);
      }
    }

    static void CachePathLocked(string normPath, string parsing) {
      if (string.IsNullOrEmpty(normPath) || string.IsNullOrEmpty(parsing)) return;
      normPath = Normalize(normPath);
      LinkedListNode<string> existing;
      if (pathCacheNodes.TryGetValue(normPath, out existing)) {
        pathCacheOrder.Remove(existing);
        pathCacheOrder.AddLast(existing);
      } else {
        var node = pathCacheOrder.AddLast(normPath);
        pathCacheNodes[normPath] = node;
      }
      pathParsingExact[normPath] = parsing;
      while (pathParsingExact.Count > PathCacheMax && pathCacheOrder.First != null) {
        string old = pathCacheOrder.First.Value;
        RemoveCacheKeyLocked(old);
      }
    }

    static void CachePath(string normPath, string parsing) {
      lock (cacheLock) CachePathLocked(normPath, parsing);
    }

    public static void InvalidateCache() {
      lock (cacheLock) {
        deviceParsing.Clear();
        pathParsingExact.Clear();
        pathCacheNodes.Clear();
        pathCacheOrder.Clear();
      }
    }

    static void InvalidateUnder(string mtpPath) {
      if (!IsMtpPath(mtpPath)) return;
      string key = Normalize(mtpPath);
      string pref = key + "\\";
      lock (cacheLock) {
        var dropExact = new List<string>();
        foreach (var k in pathParsingExact.Keys) {
          if (string.Equals(k, key, StringComparison.OrdinalIgnoreCase) || k.StartsWith(pref, StringComparison.OrdinalIgnoreCase)) dropExact.Add(k);
        }
        foreach (var k in dropExact) RemoveCacheKeyLocked(k);
      }
    }

    static string ParentMtp(string mtpPath) {
      string norm = Normalize(mtpPath);
      int idx = norm.LastIndexOf('\\');
      if (idx <= Prefix.Length) return null;
      return norm.Substring(0, idx);
    }

    static string GetName(IShellItem item, uint sigdn) {
      IntPtr p;
      if (item.GetDisplayName(sigdn, out p) != 0 || p == IntPtr.Zero) return "";
      try { return Marshal.PtrToStringUni(p) ?? ""; }
      finally { Win.CoTaskMemFree(p); }
    }

    static string GetName2(IShellItem2 item, uint sigdn) {
      IntPtr p;
      if (item.GetDisplayName(sigdn, out p) != 0 || p == IntPtr.Zero) return "";
      try { return Marshal.PtrToStringUni(p) ?? ""; }
      finally { Win.CoTaskMemFree(p); }
    }

    static string GetPropString(IShellItem2 item, PROPERTYKEY key) {
      IntPtr p;
      if (item.GetString(ref key, out p) != 0 || p == IntPtr.Zero) return "";
      try { return Marshal.PtrToStringUni(p) ?? ""; }
      finally { Win.CoTaskMemFree(p); }
    }

    /// <summary>Real item name including extension regardless of Explorer's "Hide extensions for known file types" setting:
    /// PKEY_FileName (System.FileName) first, falling back to SIGDN_NORMALDISPLAY / SIGDN_PARENTRELATIVEEDITING for storages.</summary>
    static string ItemName(IShellItem item) {
      var item2 = item as IShellItem2;
      if (item2 != null) {
        string fn = GetPropString(item2, PKEY_FileName);
        if (!string.IsNullOrEmpty(fn)) return fn;
      }
      string name = GetName(item, SIGDN_NORMALDISPLAY);
      if (string.IsNullOrEmpty(name)) name = GetName(item, SIGDN_PARENTRELATIVEEDITING);
      return name;
    }

    static string ItemName2(IShellItem2 item) {
      string fn = GetPropString(item, PKEY_FileName);
      if (!string.IsNullOrEmpty(fn)) return fn;
      string name = GetName2(item, SIGDN_NORMALDISPLAY);
      if (string.IsNullOrEmpty(name)) name = GetName2(item, SIGDN_PARENTRELATIVEEDITING);
      return name;
    }

    static ulong GetPropUInt64(IShellItem2 item, PROPERTYKEY key) {
      ulong v;
      return item.GetUInt64(ref key, out v) == 0 ? v : 0UL;
    }

    static long GetPropTimeMs(IShellItem2 item, PROPERTYKEY key) {
      System.Runtime.InteropServices.ComTypes.FILETIME ft;
      if (item.GetFileTime(ref key, out ft) != 0) return 0;
      long v = ((long)(uint)ft.dwHighDateTime << 32) | (uint)ft.dwLowDateTime;
      if (v <= 116444736000000000L) return 0;
      return (v - 116444736000000000L) / 10000L;
    }

    static bool IsPortableDeviceItem(uint attrs, string parsing) {
      if ((attrs & SFGAO_FOLDER) == 0) return false;
      if ((attrs & SFGAO_FILESYSTEM) != 0) return false;
      if ((attrs & SFGAO_NONENUMERATED) != 0) return false;
      if (string.IsNullOrEmpty(parsing)) return false;
      // WPD Shell Extension (wpdshext.dll) exposes Android MTP, iPhone PTP, DAPs, cameras under ::{20D04FE0-...}\\\?\...
      if (parsing.IndexOf(@"\\?\", StringComparison.Ordinal) >= 0) return true;
      // Fallback for custom non-filesystem portable storage extensions under This PC (excludes http/ftp/network shares)
      if ((attrs & SFGAO_STORAGEANCESTOR) != 0 && (attrs & SFGAO_FILESYSANCESTOR) == 0 && (attrs & SFGAO_STREAM) == 0 &&
          !parsing.StartsWith("http", StringComparison.OrdinalIgnoreCase) && !parsing.StartsWith("ftp", StringComparison.OrdinalIgnoreCase)) {
        return true;
      }
      return false;
    }

    // ---------- device discovery ----------

    /// <summary>Enumerate portable devices shown under Windows' "This PC" (FOLDERID_ComputerFolder).</summary>
    public static string Devices() {
      var list = EnumerateDevicesInternal();
      var items = new List<string>(list.Count);
      foreach (var d in list) {
        items.Add(J.Obj(
          "path", J.Q(Prefix + d.Id),
          "label", J.Q(d.Name),
          "desc", J.Q(d.Desc),
          "total", J.N(d.Total),
          "free", J.N(d.Free),
          "kind", J.Q("portable"),
          "ready", "true"
        ));
      }
      return J.Arr(items);
    }

    sealed class DeviceInfo {
      public string Id, Name, Desc, Parsing;
      public double Total, Free;
    }

    static List<DeviceInfo> EnumerateDevicesInternal() {
      var result = new List<DeviceInfo>();
      object pcObj = null;
      object enumObj = null;
      try {
        Guid fid = FOLDERID_ComputerFolder;
        Guid riid = IID_IShellItem2;
        if (SHGetKnownFolderItem(ref fid, 0, IntPtr.Zero, ref riid, out pcObj) != 0 || pcObj == null) return result;
        var pc = (IShellItem2)pcObj;
        Guid bhid = BHID_EnumItems;
        Guid eIid = IID_IEnumShellItems;
        if (pc.BindToHandler(IntPtr.Zero, ref bhid, ref eIid, out enumObj) != 0 || enumObj == null) return result;
        var en = (IEnumShellItems)enumObj;
        var nextDevices = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        while (true) {
          IShellItem child;
          uint fetched;
          if (en.Next(1, out child, out fetched) != 0 || fetched == 0 || child == null) break;
          try {
            uint attrs;
            child.GetAttributes(SFGAO_FOLDER | SFGAO_FILESYSTEM | SFGAO_NONENUMERATED | SFGAO_STORAGEANCESTOR | SFGAO_FILESYSANCESTOR | SFGAO_STREAM, out attrs);
            string parsing = GetName(child, SIGDN_DESKTOPABSOLUTEPARSING);
            if (!IsPortableDeviceItem(attrs, parsing)) continue;
            string name = GetName(child, SIGDN_NORMALDISPLAY);
            if (string.IsNullOrEmpty(name)) name = "Portable Device";
            string id = HashId(parsing);
            var d = new DeviceInfo { Id = id, Name = name, Parsing = parsing, Desc = "" };
            var child2 = child as IShellItem2;
            if (child2 != null) {
              d.Desc = GetPropString(child2, PKEY_Devices_ModelName);
              if (string.IsNullOrEmpty(d.Desc)) d.Desc = GetPropString(child2, PKEY_ItemTypeText);
              d.Total = GetPropUInt64(child2, PKEY_Capacity);
              d.Free = GetPropUInt64(child2, PKEY_FreeSpace);
            }
            nextDevices[id] = parsing;
            result.Add(d);
          } finally {
            Marshal.ReleaseComObject(child);
          }
        }
        lock (cacheLock) {
          deviceParsing.Clear();
          foreach (var kv in nextDevices) {
            deviceParsing[kv.Key] = kv.Value;
            CachePathLocked(Prefix + kv.Key, kv.Value);
          }
        }
      } finally {
        if (enumObj != null) Marshal.ReleaseComObject(enumObj);
        if (pcObj != null) Marshal.ReleaseComObject(pcObj);
      }
      return result;
    }

    // ---------- path resolution ----------

    static IShellItem2 CreateItemFromParsing(string parsing) {
      object o;
      Guid g = IID_IShellItem2;
      Win.SHCreateItemFromParsingName(parsing, IntPtr.Zero, ref g, out o);
      return (IShellItem2)o;
    }

    // Strict exact-ordinal cache lookup only: never short-circuit on case-insensitive matches, so case-sensitive
    // MTP folders containing both `notes.txt` and `Notes.txt` always fall through to live folder enumeration in
    // FindChildAndCache (exact match first, CI fallback only if absent).
    static IShellItem2 TryResolveCached(string normPath) {
      string exactParsing = null;
      lock (cacheLock) {
        pathParsingExact.TryGetValue(normPath, out exactParsing);
      }
      if (exactParsing != null) {
        try {
          return CreateItemFromParsing(exactParsing);
        } catch {
          lock (cacheLock) RemoveCacheKeyLocked(normPath);
          return null;
        }
      }
      return null;
    }

    static IShellItem2 ResolveMtp(string mtpPath) {
      string norm = Normalize(mtpPath);
      var cached = TryResolveCached(norm);
      if (cached != null) return cached;

      string deviceId;
      string[] segments = SplitSegments(norm, out deviceId);

      string devParse;
      lock (cacheLock) deviceParsing.TryGetValue(deviceId, out devParse);
      if (string.IsNullOrEmpty(devParse)) {
        EnumerateDevicesInternal();
        lock (cacheLock) deviceParsing.TryGetValue(deviceId, out devParse);
      }
      if (string.IsNullOrEmpty(devParse)) throw new HostError("ENOENT", "device not connected: " + mtpPath);

      IShellItem2 cur = null;
      try {
        cur = CreateItemFromParsing(devParse);
      } catch {
        throw new HostError("ENOENT", "device unavailable: " + mtpPath);
      }

      string curPath = Prefix + deviceId;
      for (int i = 0; i < segments.Length; i++) {
        string want = segments[i];
        string nextPath = curPath + "\\" + want;
        var nextCached = TryResolveCached(nextPath);
        if (nextCached != null) {
          Marshal.ReleaseComObject(cur);
          cur = nextCached;
          curPath = nextPath;
          continue;
        }
        IShellItem2 found = FindChildAndCache(cur, curPath, want);
        Marshal.ReleaseComObject(cur);
        if (found == null) throw new HostError("ENOENT", "not found: " + mtpPath);
        cur = found;
        curPath = nextPath;
      }
      return cur;
    }

    static IShellItem2 FindChildAndCache(IShellItem2 parent, string parentMtpPath, string childName) {
      object enumObj = null;
      try {
        Guid bhid = BHID_EnumItems;
        Guid eIid = IID_IEnumShellItems;
        if (parent.BindToHandler(IntPtr.Zero, ref bhid, ref eIid, out enumObj) != 0 || enumObj == null) return null;
        var en = (IEnumShellItems)enumObj;
        IShellItem2 exactMatch = null;
        IShellItem2 ciMatch = null;
        while (true) {
          IShellItem child;
          uint fetched;
          if (en.Next(1, out child, out fetched) != 0 || fetched == 0 || child == null) break;
          bool keep = false;
          try {
            string name = ItemName(child);
            if (!string.IsNullOrEmpty(name)) {
              string parsing = GetName(child, SIGDN_DESKTOPABSOLUTEPARSING);
              if (!string.IsNullOrEmpty(parsing)) CachePath(parentMtpPath + "\\" + name, parsing);
              if (exactMatch == null && string.Equals(name, childName, StringComparison.Ordinal)) {
                exactMatch = child as IShellItem2;
                if (exactMatch != null) keep = true;
              } else if (ciMatch == null && string.Equals(name, childName, StringComparison.OrdinalIgnoreCase)) {
                ciMatch = child as IShellItem2;
                if (ciMatch != null) keep = true;
              }
            }
          } finally {
            if (!keep) Marshal.ReleaseComObject(child);
          }
          if (exactMatch != null) break;
        }
        if (exactMatch != null) {
          if (ciMatch != null) Marshal.ReleaseComObject(ciMatch);
          return exactMatch;
        }
        return ciMatch;
      } finally {
        if (enumObj != null) Marshal.ReleaseComObject(enumObj);
      }
    }

    static IShellItem2 ResolveAny(string p) {
      if (IsMtpPath(p)) return ResolveMtp(p);
      try {
        return CreateItemFromParsing(p);
      } catch (Exception e) {
        throw new HostError("ENOENT", "not found: " + p + " (" + e.Message + ")");
      }
    }

    // ---------- listing & stat ----------

    public static string List(string mtpPath, bool dirsOnly) {
      string norm = Normalize(mtpPath);
      IShellItem2 folder = ResolveMtp(norm);
      object enumObj = null;
      try {
        uint fAttrs;
        folder.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM, out fAttrs);
        if ((fAttrs & SFGAO_FOLDER) == 0 || (fAttrs & SFGAO_STREAM) != 0) throw new HostError("ENOTDIR", "not a folder: " + mtpPath);
        Guid bhid = BHID_EnumItems;
        Guid eIid = IID_IEnumShellItems;
        int hr = folder.BindToHandler(IntPtr.Zero, ref bhid, ref eIid, out enumObj);
        if (hr != 0 || enumObj == null) return "{\"entries\":[]}";
        var en = (IEnumShellItems)enumObj;
        var sb = new StringBuilder(1 << 14);
        sb.Append("{\"entries\":[");
        bool first = true;
        while (true) {
          IShellItem child;
          uint fetched;
          if (en.Next(1, out child, out fetched) != 0 || fetched == 0 || child == null) break;
          try {
            string name = ItemName(child);
            if (string.IsNullOrEmpty(name)) continue;
            uint attrs;
            child.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM | SFGAO_HIDDEN | SFGAO_READONLY | SFGAO_LINK, out attrs);
            bool isDir = (attrs & SFGAO_FOLDER) != 0 && (attrs & SFGAO_STREAM) == 0;
            if (dirsOnly && !isDir) continue;
            string parsing = GetName(child, SIGDN_DESKTOPABSOLUTEPARSING);
            if (!string.IsNullOrEmpty(parsing)) CachePath(norm + "\\" + name, parsing);
            uint winAttr = isDir ? Win.FILE_ATTRIBUTE_DIRECTORY : Win.FILE_ATTRIBUTE_NORMAL;
            if ((attrs & SFGAO_HIDDEN) != 0) winAttr |= Win.FILE_ATTRIBUTE_HIDDEN;
            if ((attrs & SFGAO_READONLY) != 0) winAttr |= Win.FILE_ATTRIBUTE_READONLY;
            if ((attrs & SFGAO_LINK) != 0) winAttr |= Win.FILE_ATTRIBUTE_REPARSE_POINT;
            ulong size = 0;
            long mtime = 0, ctime = 0;
            var child2 = child as IShellItem2;
            if (child2 != null) {
              if (!isDir) size = GetPropUInt64(child2, PKEY_Size);
              mtime = GetPropTimeMs(child2, PKEY_DateModified);
              ctime = GetPropTimeMs(child2, PKEY_DateCreated);
            }
            if (!first) sb.Append(',');
            first = false;
            sb.Append('[');
            J.QInto(sb, name);
            sb.Append(',').Append(winAttr).Append(',').Append(size.ToString(Inv)).Append(',')
              .Append(mtime.ToString(Inv)).Append(',').Append(ctime.ToString(Inv)).Append(",0]");
          } finally {
            Marshal.ReleaseComObject(child);
          }
        }
        sb.Append("]}");
        return sb.ToString();
      } finally {
        if (enumObj != null) Marshal.ReleaseComObject(enumObj);
        Marshal.ReleaseComObject(folder);
      }
    }

    public static string Stat(string mtpPath) {
      IShellItem2 item = ResolveMtp(mtpPath);
      try {
        uint attrs;
        item.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM, out attrs);
        bool isDir = (attrs & SFGAO_FOLDER) != 0 && (attrs & SFGAO_STREAM) == 0;
        ulong size = isDir ? 0 : GetPropUInt64(item, PKEY_Size);
        long mtime = GetPropTimeMs(item, PKEY_DateModified);
        long ctime = GetPropTimeMs(item, PKEY_DateCreated);
        string name = ItemName2(item);
        return J.Obj("isDir", J.B(isDir), "size", size.ToString(Inv), "mtime", mtime.ToString(Inv), "birthtime", ctime.ToString(Inv), "name", J.Q(name));
      } finally {
        Marshal.ReleaseComObject(item);
      }
    }

    public static string ParsingName(string mtpPath) {
      IShellItem2 item = ResolveMtp(mtpPath);
      try {
        string parsing = GetName2(item, SIGDN_DESKTOPABSOLUTEPARSING);
        if (string.IsNullOrEmpty(parsing)) throw new HostError("ENOENT", "no parsing name: " + mtpPath);
        return J.Q(parsing);
      } finally {
        Marshal.ReleaseComObject(item);
      }
    }

    // ---------- icons & thumbnails ----------

    public static bool TryGetHbitmap(string mtpPath, int px, bool thumbOnly, bool cacheOnly, out IntPtr hbm) {
      hbm = IntPtr.Zero;
      IShellItem2 item = null;
      try {
        item = ResolveMtp(mtpPath);
        var factory = item as IShellItemImageFactory;
        if (factory == null) return false;
        int flags = thumbOnly ? (0x8 /*SIIGBF_THUMBNAILONLY*/ | (cacheOnly ? 0x10 /*SIIGBF_INCACHEONLY*/ : 0)) : 0x4 /*SIIGBF_ICONONLY*/;
        int hr = factory.GetImage(new SIZE(px, px), flags, out hbm);
        if ((hr != 0 || hbm == IntPtr.Zero) && !thumbOnly) {
          hr = factory.GetImage(new SIZE(px, px), 0, out hbm);
        }
        return hr == 0 && hbm != IntPtr.Zero;
      } catch {
        return false;
      } finally {
        if (item != null) Marshal.ReleaseComObject(item);
      }
    }

    // ---------- streaming read (MTP -> local file) ----------

    sealed class Job { public volatile bool Cancel; }
    static readonly object jobLock = new object();
    static readonly Dictionary<long, Job> jobs = new Dictionary<long, Job>();

    public static void Cancel(long id) {
      lock (jobLock) {
        Job j;
        if (jobs.TryGetValue(id, out j)) j.Cancel = true;
      }
    }

    public static void CancelAll() {
      lock (jobLock) {
        foreach (var j in jobs.Values) j.Cancel = true;
      }
    }

    static Job RegisterJob(long id) {
      var j = new Job();
      lock (jobLock) jobs[id] = j;
      return j;
    }

    static void UnregisterJob(long id) {
      lock (jobLock) jobs.Remove(id);
    }

    public static void StartReadFile(long id, string mtpPath, string destPath, long maxBytes) {
      Program.BeginOp();
      var job = RegisterJob(id);
      var t = new Thread(delegate () {
        try { Program.Reply(id, ReadFileSync(id, mtpPath, destPath, maxBytes, job)); }
        catch (Exception e) { Program.Fail(id, e); }
        finally { UnregisterJob(id); Program.EndOp(); }
      });
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      try { t.Start(); }
      catch { UnregisterJob(id); Program.EndOp(); throw; }
    }

    static string ReadFileSync(long id, string mtpPath, string destPath, long maxBytes, Job job) {
      IShellItem2 item = ResolveAny(mtpPath);
      object streamObj = null;
      bool created = false;
      try {
        Guid bhid = BHID_Stream;
        Guid sIid = IID_IStream;
        int hr = item.BindToHandler(IntPtr.Zero, ref bhid, ref sIid, out streamObj);
        if (hr != 0 || streamObj == null) throw new HostError("EIO", "cannot open stream (0x" + hr.ToString("x8") + "): " + mtpPath);
        var istream = (IStream)streamObj;
        long mtimeMs = GetPropTimeMs(item, PKEY_DateModified);

        string parent = Listing.ParentDir(destPath);
        if (!string.IsNullOrEmpty(parent) && !Directory.Exists(parent)) Directory.CreateDirectory(parent);

        var h = Win.CreateFileW(Listing.LongPath(destPath), Win.GENERIC_WRITE, 0, IntPtr.Zero, 2 /*CREATE_ALWAYS*/, 0, IntPtr.Zero);
        if (h.IsInvalid) {
          int err = Marshal.GetLastWin32Error();
          h.Dispose();
          throw Listing.ErrorFor(err, destPath);
        }
        created = true;
        long total = 0;
        var buf = new byte[256 * 1024];
        IntPtr readPtr = Marshal.AllocCoTaskMem(4);
        var clock = Stopwatch.StartNew();
        long lastEv = long.MinValue;
        try {
          using (var fs = new FileStream(h, FileAccess.Write)) {
            while (true) {
              if (job.Cancel) throw new HostError("ECANCELED", "cancelled: " + mtpPath);
              int want = buf.Length;
              if (maxBytes > 0) {
                long rem = maxBytes - total;
                if (rem <= 0) break;
                if (rem < want) want = (int)rem;
              }
              Marshal.WriteInt32(readPtr, 0);
              istream.Read(buf, want, readPtr);
              int got = Marshal.ReadInt32(readPtr);
              if (got <= 0) break;
              fs.Write(buf, 0, got);
              total += got;
              long now = clock.ElapsedMilliseconds;
              if (lastEv == long.MinValue || now - lastEv >= 150) {
                lastEv = now;
                Program.Event(id, "{\"done\":" + total.ToString(Inv) + "}");
              }
            }
          }
          if (mtimeMs > 0) {
            try { File.SetLastWriteTimeUtc(destPath, new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(mtimeMs)); } catch { }
          }
        } catch {
          if (created) { try { Win.DeleteFileW(Listing.LongPath(destPath)); } catch { } }
          throw;
        } finally {
          Marshal.FreeCoTaskMem(readPtr);
        }
        Program.Event(id, "{\"done\":" + total.ToString(Inv) + "}");
        return J.Obj("bytes", total.ToString(Inv));
      } finally {
        if (streamObj != null) Marshal.ReleaseComObject(streamObj);
        Marshal.ReleaseComObject(item);
      }
    }

    // ---------- IFileOperation transfers / delete / rename / mkdir ----------

    sealed class OpSink : IFileOperationProgressSink {
      readonly long id;
      readonly Job job;
      readonly Stopwatch clock = Stopwatch.StartNew();
      long lastEv = long.MinValue;
      public int FirstError;

      public OpSink(long id, Job job) { this.id = id; this.job = job; }

      int CheckCancel() { return job != null && job.Cancel ? COPYENGINE_E_USER_CANCELLED : 0; }
      void NoteErr(int hr) { if (hr < 0 && FirstError == 0) FirstError = hr; }

      public int StartOperations() { return CheckCancel(); }
      public int FinishOperations(int hrResult) { NoteErr(hrResult); return 0; }
      public int PreRenameItem(uint f, IShellItem i, string n) { return CheckCancel(); }
      public int PostRenameItem(uint f, IShellItem i, string n, int hr, IShellItem created) { NoteErr(hr); return 0; }
      public int PreMoveItem(uint f, IShellItem i, IShellItem d, string n) { return CheckCancel(); }
      public int PostMoveItem(uint f, IShellItem i, IShellItem d, string n, int hr, IShellItem created) { NoteErr(hr); return 0; }
      public int PreCopyItem(uint f, IShellItem i, IShellItem d, string n) { return CheckCancel(); }
      public int PostCopyItem(uint f, IShellItem i, IShellItem d, string n, int hr, IShellItem created) { NoteErr(hr); return 0; }
      public int PreDeleteItem(uint f, IShellItem i) { return CheckCancel(); }
      public int PostDeleteItem(uint f, IShellItem i, int hr, IShellItem created) { NoteErr(hr); return 0; }
      public int PreNewItem(uint f, IShellItem d, string n) { return CheckCancel(); }
      public int PostNewItem(uint f, IShellItem d, string n, string t, uint a, int hr, IShellItem created) { NoteErr(hr); return 0; }
      public int UpdateProgress(uint iWorkTotal, uint iWorkSoFar) {
        if (job != null && job.Cancel) return COPYENGINE_E_USER_CANCELLED;
        long now = clock.ElapsedMilliseconds;
        if (id > 0 && (lastEv == long.MinValue || now - lastEv >= 150)) {
          lastEv = now;
          Program.Event(id, "{\"workDone\":" + iWorkSoFar.ToString(Inv) + ",\"workTotal\":" + iWorkTotal.ToString(Inv) + "}");
        }
        return 0;
      }
      public int ResetTimer() { return 0; }
      public int PauseTimer() { return 0; }
      public int ResumeTimer() { return 0; }
    }

    static HostError ErrorFromHr(int hr, string path) {
      if (hr == COPYENGINE_E_USER_CANCELLED || hr == E_ABORT || hr == unchecked((int)0x800704C7)) return new HostError("ECANCELED", "cancelled: " + path);
      if (hr == COPYENGINE_E_ALREADY_EXISTS_NORMAL) return new HostError("EEXIST", "already exists: " + path);
      if ((hr & 0xFFFF0000) == unchecked((int)0x80070000)) return Listing.ErrorFor(hr & 0xFFFF, path);
      return new HostError("EIO", "shell operation failed (0x" + hr.ToString("x8") + "): " + path);
    }

    static bool RunFileOp(long id, IntPtr owner, Job job, string label, Action<IFileOperation> configure) {
      if (job != null && job.Cancel) throw new HostError("ECANCELED", "cancelled: " + label);
      IFileOperation op = null;
      uint cookie = 0;
      bool advised = false;
      var sink = new OpSink(id, job);
      try {
        op = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(CLSID_FileOperation));
        op.SetOperationFlags(FOF_SILENT | FOF_NOCONFIRMATION | FOF_NOCONFIRMMKDIR | FOF_NOERRORUI | FOFX_NOMINIMIZEBOX);
        if (owner != IntPtr.Zero) op.SetOwnerWindow(owner);
        if (op.Advise(sink, out cookie) == 0) advised = true;
        configure(op);
        int hr = op.PerformOperations();
        bool aborted;
        op.GetAnyOperationsAborted(out aborted);
        if (hr < 0) throw ErrorFromHr(hr, label);
        if (sink.FirstError < 0) throw ErrorFromHr(sink.FirstError, label);
        if (aborted) throw new HostError("ECANCELED", "cancelled: " + label);
        // PerformOperations completed without error or abort (even if job.Cancel raced with completion):
        // treat as completed so callers never roll back and delete a finished move.
        return true;
      } finally {
        if (op != null) {
          if (advised) { try { op.Unadvise(cookie); } catch { } }
          Marshal.ReleaseComObject(op);
        }
      }
    }

    public static void StartTransfer(long id, string src, string dstDir, string newName, bool move, bool overwrite, IntPtr owner) {
      Program.BeginOp();
      var job = RegisterJob(id);
      var t = new Thread(delegate () {
        try {
          TransferSync(id, src, dstDir, newName, move, overwrite, owner, job);
          Program.Reply(id, "null");
        } catch (Exception e) { Program.Fail(id, e); }
        finally { UnregisterJob(id); Program.EndOp(); }
      });
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      try { t.Start(); }
      catch { UnregisterJob(id); Program.EndOp(); throw; }
    }

    static void TransferSync(long id, string src, string dstDir, string newName, bool move, bool overwrite, IntPtr owner, Job job) {
      if (IsMtpPath(src)) {
        string dev;
        var segs = SplitSegments(src, out dev);
        if (segs.Length <= 1) throw new HostError("EPERM", "cannot copy or move device/storage root: " + src);
      }
      if (IsMtpPath(dstDir)) {
        string dev;
        var segs = SplitSegments(dstDir, out dev);
        if (segs.Length == 0) throw new HostError("EPERM", "cannot copy into device root: " + dstDir);
      }
      IShellItem2 srcItem = null;
      IShellItem2 dstFolder = null;
      try {
        srcItem = ResolveAny(src);
        dstFolder = ResolveAny(dstDir);
        uint srcAttrs;
        srcItem.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM, out srcAttrs);
        bool srcIsDir = (srcAttrs & SFGAO_FOLDER) != 0 && (srcAttrs & SFGAO_STREAM) == 0;
        string targetName;
        if (!string.IsNullOrEmpty(newName)) targetName = newName;
        else if (IsMtpPath(src)) targetName = ItemName2(srcItem);
        else {
          string trimmed = src.TrimEnd('\\', '/');
          targetName = trimmed.Substring(trimmed.LastIndexOfAny(new[] { '\\', '/' }) + 1);
        }
        // Defend in depth against self-overwrite and transferring a folder into itself/descendant
        string bakPath = null;
        string bakParsing = null;
        string bakOrigPath = null;
        string bakOrigName = null;
        if (IsMtpPath(dstDir) && !string.IsNullOrEmpty(targetName)) {
          string dstNorm = Normalize(dstDir);
          string existingPath = dstNorm + "\\" + targetName;
          if (IsMtpPath(src)) {
            string srcNorm = Normalize(src);
            if (string.Equals(srcNorm, existingPath, StringComparison.OrdinalIgnoreCase))
              throw new HostError("EINVAL", "cannot transfer item onto itself: " + src);
            if (srcIsDir && (string.Equals(dstNorm, srcNorm, StringComparison.OrdinalIgnoreCase) || dstNorm.StartsWith(srcNorm + "\\", StringComparison.OrdinalIgnoreCase)))
              throw new HostError("EINVAL", "cannot transfer folder into itself: " + src);
          }
          // On many MTP devices (Android / DAPs), CopyItem with an existing file fails or duplicates instead of replacing.
          // Rename existing file to a short fixed-length backup name first (never delete before transfer completes),
          // so cancel / USB disconnect / out-of-space can safely restore the original file.
          if (overwrite) {
            IShellItem2 existing = null;
            try { existing = ResolveMtp(existingPath); } catch (Exception) { /* destination file does not exist yet */ }
            if (existing != null) {
              try {
                uint exAttrs;
                existing.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM, out exAttrs);
                bool exIsDir = (exAttrs & SFGAO_FOLDER) != 0 && (exAttrs & SFGAO_STREAM) == 0;
                if (exIsDir != srcIsDir) throw new HostError("EEXIST", "type mismatch at destination: " + existingPath);
                if (!exIsDir && !srcIsDir) {
                  string origParsing = GetName2(existing, SIGDN_DESKTOPABSOLUTEPARSING);
                  string origName = ItemName2(existing);
                  if (string.IsNullOrEmpty(origName)) origName = targetName;
                  string bakName = "~exploreme-bak-" + Guid.NewGuid().ToString("N").Substring(0, 12);
                  if (job != null && job.Cancel) throw new HostError("ECANCELED", "cancelled: " + src);
                  try {
                    // Run backup rename with job: null so a cancel arriving mid-rename never throws ECANCELED
                    // after RenameItem succeeded before bakPath is recorded.
                    RunFileOp(0, owner, null, existingPath, delegate (IFileOperation renOp) {
                      int hr = renOp.RenameItem((IShellItem)existing, bakName, null);
                      if (hr < 0) throw ErrorFromHr(hr, existingPath);
                    });
                  } catch (HostError) {
                    throw;
                  } catch (Exception re) {
                    throw new HostError("EIO", "could not back up existing file before overwrite: " + re.Message);
                  }
                  InvalidateUnder(existingPath);
                  bakPath = dstNorm + "\\" + bakName;
                  bakParsing = origParsing;
                  bakOrigPath = existingPath;
                  bakOrigName = origName;
                }
              } finally {
                Marshal.ReleaseComObject(existing);
              }
            }
          }
        }
        bool recoveredCompleted = false;
        try {
          if (job != null && job.Cancel) throw new HostError("ECANCELED", "cancelled: " + src);
          RunFileOp(id, owner, job, src, delegate (IFileOperation op) {
            int hr = move
              ? op.MoveItem((IShellItem)srcItem, (IShellItem)dstFolder, string.IsNullOrEmpty(newName) ? null : newName, null)
              : op.CopyItem((IShellItem)srcItem, (IShellItem)dstFolder, string.IsNullOrEmpty(newName) ? null : newName, null);
            if (hr < 0) throw ErrorFromHr(hr, src);
          });
        } catch {
          if (bakPath != null) {
            try {
              InvalidateUnder(bakOrigPath);
              // Inspect any item at targetPath: only genuinely distinct items matching exact targetName count
              IShellItem2 leftover = null;
              bool hasValidLeftover = false;
              try { leftover = ResolveMtp(bakOrigPath); } catch (Exception) { /* absent: no partial file left behind */ }
              if (leftover != null) {
                string lp = GetName2(leftover, SIGDN_DESKTOPABSOLUTEPARSING);
                string ln = ItemName2(leftover);
                hasValidLeftover = !string.IsNullOrEmpty(lp) && !string.Equals(lp, bakParsing, StringComparison.Ordinal) && string.Equals(ln, targetName, StringComparison.Ordinal);
              }
              try {
                // For a move, positively confirm the source still exists before ever deleting a file at destination:
                // if the source is already gone while the new file landed at destination, keep the new file and
                // remove the backup instead of destroying the only remaining copy.
                bool srcStillExists = true;
                if (move && hasValidLeftover) {
                  if (!IsMtpPath(src)) {
                    srcStillExists = File.Exists(Listing.LongPath(src)) || Directory.Exists(Listing.LongPath(src));
                  } else {
                    InvalidateUnder(src);
                    srcStillExists = false;
                    try {
                      var sCheck = ResolveMtp(src);
                      if (sCheck != null) {
                        Marshal.ReleaseComObject(sCheck);
                        srcStillExists = true;
                      }
                    } catch (Exception) { /* source missing or unreadable: never delete the destination copy */ }
                  }
                }
                if (move && !srcStillExists && hasValidLeftover) {
                  recoveredCompleted = true;
                } else {
                  if (hasValidLeftover && leftover != null) {
                    RunFileOp(0, owner, null, bakOrigPath, delegate (IFileOperation delOp) {
                      delOp.DeleteItem((IShellItem)leftover, null);
                    });
                    InvalidateUnder(bakOrigPath);
                  }
                  IShellItem2 bakItem = null;
                  try { bakItem = ResolveMtp(bakPath); } catch (Exception) { /* fallback to saved object parsing name below */ }
                  if (bakItem == null && !string.IsNullOrEmpty(bakParsing)) {
                    try { bakItem = CreateItemFromParsing(bakParsing); } catch (Exception) { /* backup no longer resolvable */ }
                  }
                  if (bakItem != null) {
                    try {
                      RunFileOp(0, owner, null, bakPath, delegate (IFileOperation restoreOp) {
                        int hr = restoreOp.RenameItem((IShellItem)bakItem, bakOrigName, null);
                        if (hr < 0) throw ErrorFromHr(hr, bakPath);
                      });
                    } finally {
                      Marshal.ReleaseComObject(bakItem);
                    }
                  }
                  InvalidateUnder(bakPath);
                  InvalidateUnder(bakOrigPath);
                }
              } finally {
                if (leftover != null) Marshal.ReleaseComObject(leftover);
              }
            } catch (Exception rbErr) {
              Program.Log("MTP overwrite rollback failed for " + bakPath + ": " + rbErr.Message);
            }
          }
          if (!recoveredCompleted) throw;
        }
        if (bakPath != null) {
          try {
            IShellItem2 bakItem = null;
            try { bakItem = ResolveMtp(bakPath); } catch (Exception) { /* fallback to saved object parsing name below */ }
            if (bakItem == null && !string.IsNullOrEmpty(bakParsing)) {
              try { bakItem = CreateItemFromParsing(bakParsing); } catch (Exception) { /* backup already removed */ }
            }
            if (bakItem != null) {
              try {
                RunFileOp(0, owner, null, bakPath, delegate (IFileOperation delOp) {
                  delOp.DeleteItem((IShellItem)bakItem, null);
                });
              } finally {
                Marshal.ReleaseComObject(bakItem);
              }
            }
            InvalidateUnder(bakPath);
          } catch (Exception cleanErr) {
            Program.Log("MTP backup cleanup failed for " + bakPath + ": " + cleanErr.Message);
          }
        }
        InvalidateUnder(dstDir);
        if (move && IsMtpPath(src)) {
          InvalidateUnder(src);
          string sp = ParentMtp(src);
          if (sp != null) InvalidateUnder(sp);
        }
      } finally {
        if (dstFolder != null) Marshal.ReleaseComObject(dstFolder);
        if (srcItem != null) Marshal.ReleaseComObject(srcItem);
      }
    }

    public static string Delete(List<string> paths, IntPtr owner) {
      if (paths.Count == 0) return "null";
      var items = new List<IShellItem2>(paths.Count);
      try {
        foreach (var p in paths) {
          string dev;
          var segs = SplitSegments(p, out dev);
          if (segs.Length <= 1) throw new HostError("EPERM", "cannot delete device/storage root: " + p);
          items.Add(ResolveMtp(p));
        }
        RunFileOp(0, owner, null, paths[0], delegate (IFileOperation op) {
          foreach (var it in items) {
            int hr = op.DeleteItem((IShellItem)it, null);
            if (hr < 0) throw ErrorFromHr(hr, paths[0]);
          }
        });
        foreach (var p in paths) {
          InvalidateUnder(p);
          string par = ParentMtp(p);
          if (par != null) InvalidateUnder(par);
        }
        return "null";
      } finally {
        foreach (var it in items) Marshal.ReleaseComObject(it);
      }
    }

    public static string Rename(string from, string newName, IntPtr owner) {
      string dev;
      var segs = SplitSegments(from, out dev);
      if (segs.Length <= 1) throw new HostError("EPERM", "cannot rename device/storage root: " + from);
      IShellItem2 item = ResolveMtp(from);
      try {
        RunFileOp(0, owner, null, from, delegate (IFileOperation op) {
          int hr = op.RenameItem((IShellItem)item, newName, null);
          if (hr < 0) throw ErrorFromHr(hr, from);
        });
        InvalidateUnder(from);
        string par = ParentMtp(from);
        if (par != null) InvalidateUnder(par);
        return "null";
      } finally {
        Marshal.ReleaseComObject(item);
      }
    }

    public static string Mkdir(string parentDir, string name, IntPtr owner) {
      string dev;
      var segs = SplitSegments(parentDir, out dev);
      if (segs.Length == 0) throw new HostError("EPERM", "cannot create folder at device root: " + parentDir);
      IShellItem2 folder = ResolveMtp(parentDir);
      try {
        RunFileOp(0, owner, null, parentDir + "\\" + name, delegate (IFileOperation op) {
          int hr = op.NewItem((IShellItem)folder, Win.FILE_ATTRIBUTE_DIRECTORY, name, null, null);
          if (hr < 0) throw ErrorFromHr(hr, parentDir + "\\" + name);
        });
        InvalidateUnder(parentDir);
        return "null";
      } finally {
        Marshal.ReleaseComObject(folder);
      }
    }

    public static string Properties(List<string> paths) {
      if (paths.Count == 0) return "null";
      var toFree = new List<IntPtr>();
      var kids = new IntPtr[paths.Count];
      object parentObj = null;
      object dataObj = null;
      try {
        for (int i = 0; i < paths.Count; i++) {
          IShellItem2 item = ResolveMtp(paths[i]);
          string parsing;
          try { parsing = GetName2(item, SIGDN_DESKTOPABSOLUTEPARSING); }
          finally { Marshal.ReleaseComObject(item); }
          if (string.IsNullOrEmpty(parsing)) throw new HostError("ENOENT", "cannot resolve " + paths[i]);
          IntPtr pidl;
          uint o;
          int hr = Win.SHParseDisplayName(parsing, IntPtr.Zero, out pidl, 0, out o);
          if (hr != 0) throw new HostError("ENOENT", "cannot parse " + paths[i]);
          toFree.Add(pidl);
          if (i == 0) {
            IntPtr last;
            Guid g = IID_IShellFolder;
            hr = Win.SHBindToParent(pidl, ref g, out parentObj, out last);
            if (hr != 0 || parentObj == null) throw new HostError("EFAIL", "SHBindToParent 0x" + hr.ToString("x"));
          }
          kids[i] = Win.ILFindLastID(pidl);
        }
        Guid gd = IID_IDataObject;
        ((IShellFolder)parentObj).GetUIObjectOf(IntPtr.Zero, (uint)kids.Length, kids, ref gd, IntPtr.Zero, out dataObj);
        IntPtr pData = Marshal.GetComInterfaceForObject(dataObj, typeof(System.Runtime.InteropServices.ComTypes.IDataObject));
        try {
          var before = new HashSet<IntPtr>(ShellOps.OwnVisibleWindows(false));
          Win.SHMultiFileProperties(pData, 0);
          ShellOps.BringOwnWindowForward(before);
        } finally {
          Marshal.Release(pData);
        }
        return "null";
      } finally {
        if (dataObj != null) Marshal.ReleaseComObject(dataObj);
        if (parentObj != null) Marshal.ReleaseComObject(parentObj);
        foreach (var p in toFree) Win.CoTaskMemFree(p);
      }
    }

    // ---------- device arrival / removal & This PC shell watcher ----------

    sealed class DeviceWatcherWindow : NativeWindow {
      const int WM_DEVICECHANGE = 0x0219;
      const int WM_SHCHANGE = 0x8000 + 10; // WM_APP + 10
      const int DBT_DEVNODES_CHANGED = 0x0007;
      const int DBT_DEVICEARRIVAL = 0x8000;
      const int DBT_DEVICEREMOVECOMPLETE = 0x8004;
      const int DBT_DEVTYP_DEVICEINTERFACE = 5;

      IntPtr devNotify = IntPtr.Zero;
      uint shNotify = 0;

      public DeviceWatcherWindow() {
        var cp = new CreateParams();
        cp.Caption = "Bipane device watcher";
        cp.Style = unchecked((int)0x80000000);
        cp.ExStyle = 0x80;
        CreateHandle(cp);
        try {
          var filter = new DEV_BROADCAST_DEVICEINTERFACE();
          filter.dbcc_size = Marshal.SizeOf(typeof(DEV_BROADCAST_DEVICEINTERFACE));
          filter.dbcc_devicetype = DBT_DEVTYP_DEVICEINTERFACE;
          filter.dbcc_classguid = GUID_DEVINTERFACE_WPD;
          devNotify = RegisterDeviceNotificationW(Handle, ref filter, 0);
        } catch (Exception e) {
          Program.Log("RegisterDeviceNotificationW failed: " + e.Message);
        }
        try {
          IntPtr pcPidl;
          Guid fid = FOLDERID_ComputerFolder;
          if (SHGetKnownFolderIDList(ref fid, 0, IntPtr.Zero, out pcPidl) == 0 && pcPidl != IntPtr.Zero) {
            try {
              var entry = new SHChangeNotifyEntry { pidl = pcPidl, fRecursive = false };
              // SHCNE_DRIVEADD | SHCNE_DRIVEREMOVED | SHCNE_MEDIAINSERTED | SHCNE_MEDIAREMOVED | SHCNE_UPDATEDIR |
              // SHCNE_CREATE | SHCNE_DELETE | SHCNE_MKDIR | SHCNE_RMDIR | SHCNE_RENAMEFOLDER
              int events = 0x00000100 | 0x00000080 | 0x00000020 | 0x00000040 | 0x00001000 |
                0x00000002 | 0x00000004 | 0x00000008 | 0x00000010 | 0x00020000;
              shNotify = SHChangeNotifyRegister(Handle, 0x0003 /*InterruptLevel | ShellLevel*/, events, WM_SHCHANGE, 1, ref entry);
            } finally {
              Win.CoTaskMemFree(pcPidl);
            }
          }
        } catch (Exception e) {
          Program.Log("SHChangeNotifyRegister failed: " + e.Message);
        }
      }

      protected override void WndProc(ref Message m) {
        if (m.Msg == WM_DEVICECHANGE) {
          long ev = m.WParam.ToInt64();
          if (ev == DBT_DEVICEARRIVAL || ev == DBT_DEVICEREMOVECOMPLETE || ev == DBT_DEVNODES_CHANGED) {
            InvalidateCache();
            Program.Notify("drivesChanged");
          }
        } else if (m.Msg == WM_SHCHANGE) {
          InvalidateCache();
          Program.Notify("drivesChanged");
        }
        base.WndProc(ref m);
      }

      public void Stop() {
        if (shNotify != 0) { try { SHChangeNotifyDeregister(shNotify); } catch { } shNotify = 0; }
        if (devNotify != IntPtr.Zero) { try { UnregisterDeviceNotification(devNotify); } catch { } devNotify = IntPtr.Zero; }
      }
    }

    static DeviceWatcherWindow watcher;
    public static void StartWatcher() {
      try { watcher = new DeviceWatcherWindow(); }
      catch (Exception e) { Program.Log("device watcher failed: " + e.Message); }
    }
    public static void StopWatcher() {
      if (watcher != null) { watcher.Stop(); watcher = null; }
    }
  }
}
