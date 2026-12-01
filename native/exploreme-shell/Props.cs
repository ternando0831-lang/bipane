// The details Explorer's details pane shows for a file, whatever its type: the type's own list
// (System.PropList.PreviewDetails — duration and bit rate for music, camera and exposure for photos, authors and pages
// for documents…), each value formatted by Windows itself. Runs on its own STA worker (Thumbs.cs, Kind.Info).
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace ShellHost {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PROPERTYKEY { public Guid fmtid; public uint pid; public PROPERTYKEY(Guid g, uint p) { fmtid = g; pid = p; } }

  /// <summary>PROPVARIANT's size and layout on x64 (the value itself is only ever handed back to Windows).</summary>
  [StructLayout(LayoutKind.Sequential)]
  struct PROPVARIANT { public ushort vt; public ushort r1, r2, r3; public IntPtr p1; public IntPtr p2; }

  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    [PreserveSig] int BindToHandler(IntPtr pbc, [In] ref Guid bhid, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
    [PreserveSig] int GetParent([MarshalAs(UnmanagedType.Interface)] out IShellItem ppsi);
    [PreserveSig] int GetDisplayName(uint sigdnName, out IntPtr ppszName);
    [PreserveSig] int GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    [PreserveSig] int Compare(IShellItem psi, uint hint, out int piOrder);
  }

  [ComImport, Guid("7e9fb0d3-919f-4307-ab2e-9b1860310c93"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem2 {
    [PreserveSig] int BindToHandler(IntPtr pbc, [In] ref Guid bhid, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
    [PreserveSig] int GetParent([MarshalAs(UnmanagedType.Interface)] out IShellItem ppsi);
    [PreserveSig] int GetDisplayName(uint sigdnName, out IntPtr ppszName);
    [PreserveSig] int GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    [PreserveSig] int Compare(IShellItem psi, uint hint, out int piOrder);
    [PreserveSig] int GetPropertyStore(int flags, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore ppv);
    [PreserveSig] int GetPropertyStoreWithCreateObject(int flags, [MarshalAs(UnmanagedType.IUnknown)] object punkCreateObject, [In] ref Guid riid, out IntPtr ppv);
    [PreserveSig] int GetPropertyStoreForKeys(IntPtr rgKeys, uint cKeys, int flags, [In] ref Guid riid, out IntPtr ppv);
    [PreserveSig] int GetPropertyDescriptionList([In] ref PROPERTYKEY keyType, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyDescriptionList ppv);
    [PreserveSig] int Update(IntPtr pbc);
    [PreserveSig] int GetProperty([In] ref PROPERTYKEY key, out PROPVARIANT ppropvar);
    [PreserveSig] int GetCLSID([In] ref PROPERTYKEY key, out Guid pclsid);
    [PreserveSig] int GetFileTime([In] ref PROPERTYKEY key, out System.Runtime.InteropServices.ComTypes.FILETIME pft);
    [PreserveSig] int GetInt32([In] ref PROPERTYKEY key, out int pi);
    [PreserveSig] int GetString([In] ref PROPERTYKEY key, out IntPtr ppsz);
    [PreserveSig] int GetUInt32([In] ref PROPERTYKEY key, out uint pui);
    [PreserveSig] int GetUInt64([In] ref PROPERTYKEY key, out ulong pull);
    [PreserveSig] int GetBool([In] ref PROPERTYKEY key, [MarshalAs(UnmanagedType.Bool)] out bool pf);
  }

  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(); void GetAt();
    [PreserveSig] int GetValue([In] ref PROPERTYKEY key, out PROPVARIANT pv);
  }

  [ComImport, Guid("1f9fc1d0-c39b-4b26-817f-011967d3440e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyDescriptionList {
    [PreserveSig] int GetCount(out uint n);
    [PreserveSig] int GetAt(uint i, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyDescription d);
  }

  [ComImport, Guid("6f79d558-3e96-4549-a1d1-7d75d2288814"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyDescription {
    [PreserveSig] int GetPropertyKey(out PROPERTYKEY key);
    [PreserveSig] int GetCanonicalName(out IntPtr name);
    void GetPropertyType();
    [PreserveSig] int GetDisplayName(out IntPtr name);
    void GetEditInvitation(); void GetTypeFlags(); void GetViewFlags(); void GetDefaultColumnWidth(); void GetDisplayType();
    void GetColumnState(); void GetGroupingRange(); void GetRelativeDescriptionType(); void GetRelativeDescription();
    void GetSortDescription(); void GetSortDescriptionLabel(); void GetAggregationType(); void GetConditionType();
    void GetEnumTypeList(); void CoerceToCanonicalValue();
    [PreserveSig] int FormatForDisplay([In] ref PROPVARIANT pv, int flags, out IntPtr display);
  }

  static class Props {
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pv);

    static readonly Guid IID_IShellItem2 = new Guid("7e9fb0d3-919f-4307-ab2e-9b1860310c93");
    static readonly Guid IID_IPropertyStore = new Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99");
    static readonly Guid IID_IPropertyDescriptionList = new Guid("1f9fc1d0-c39b-4b26-817f-011967d3440e");
    static readonly Guid IID_IPropertyDescription = new Guid("6f79d558-3e96-4549-a1d1-7d75d2288814");
    static readonly PROPERTYKEY PKEY_PropList_PreviewDetails = new PROPERTYKEY(new Guid("C9944A21-A406-48FE-8225-AEC7E24C211B"), 8);
    const int GPS_BESTEFFORT = 0x40, GPS_NO_OPLOCK = 0x80;

    static string Take(IntPtr p) {
      if (p == IntPtr.Zero) return null;
      try { return Marshal.PtrToStringUni(p); } finally { Marshal.FreeCoTaskMem(p); }
    }

    /// <summary>Windows marks the reading order of dates and dimensions with invisible characters: drop them.</summary>
    static string Plain(string s) {
      if (s == null) return null;
      var sb = new System.Text.StringBuilder(s.Length);
      foreach (char c in s) if (!(c == '‎' || c == '‏' || (c >= '‪' && c <= '‮') || (c >= '⁦' && c <= '⁩'))) sb.Append(c);
      return sb.ToString().Trim();
    }

    public static string Get(string path) {
      object o;
      Guid g = IID_IShellItem2;
      try {
        Win.SHCreateItemFromParsingName(path, IntPtr.Zero, ref g, out o);
      } catch (Exception) {
        return "[]"; // not a shell item (a path inside the Fonts folder, a vanished file): no details
      }
      var item = (IShellItem2)o;
      IPropertyStore store = null;
      IPropertyDescriptionList list = null;
      var rows = new List<string>();
      try {
        Guid gs = IID_IPropertyStore;
        if (item.GetPropertyStore(GPS_BESTEFFORT | GPS_NO_OPLOCK, ref gs, out store) != 0 || store == null) return "[]";
        Guid gl = IID_IPropertyDescriptionList;
        PROPERTYKEY pk = PKEY_PropList_PreviewDetails;
        if (item.GetPropertyDescriptionList(ref pk, ref gl, out list) != 0 || list == null) return "[]";
        uint n;
        list.GetCount(out n);
        for (uint i = 0; i < n && i < 64; i++) {
          IPropertyDescription d;
          Guid gd = IID_IPropertyDescription;
          if (list.GetAt(i, ref gd, out d) != 0 || d == null) continue;
          try {
            PROPERTYKEY k;
            if (d.GetPropertyKey(out k) != 0) continue;
            IntPtr p;
            string canon = d.GetCanonicalName(out p) == 0 ? Take(p) : null;
            string label = d.GetDisplayName(out p) == 0 ? Take(p) : null;
            PROPVARIANT pv;
            if (store.GetValue(ref k, out pv) != 0) continue;
            string val = null;
            string ms = null;
            try {
              if (pv.vt != 0 /*VT_EMPTY*/ && d.FormatForDisplay(ref pv, 0, out p) == 0) val = Plain(Take(p));
              // a date also goes out as its value, so the app writes it the way it writes every other date
              if (pv.vt == 64 /*VT_FILETIME*/) {
                long ft = pv.p1.ToInt64();
                if (ft > 0) ms = J.N(Math.Round((double)(ft - 116444736000000000L) / 10000));
              }
            } finally {
              PropVariantClear(ref pv);
            }
            if (string.IsNullOrEmpty(val) || string.IsNullOrEmpty(label)) continue;
            rows.Add(ms == null
              ? J.Obj("key", J.Q(canon), "label", J.Q(Plain(label)), "value", J.Q(val))
              : J.Obj("key", J.Q(canon), "label", J.Q(Plain(label)), "value", J.Q(val), "ms", ms));
          } finally {
            Marshal.ReleaseComObject(d);
          }
        }
      } finally {
        if (list != null) Marshal.ReleaseComObject(list);
        if (store != null) Marshal.ReleaseComObject(store);
        Marshal.ReleaseComObject(item);
      }
      return J.Arr(rows);
    }
  }
}
