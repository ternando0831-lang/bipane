// ネットワーク ドライブの割り当て / 切断 (E5, 0.14): Windows' own dialogs, as Explorer's 「…」 menu on この PC opens
// them (the server, the share, the letter, "reconnect at sign-in" and the credentials are all theirs), and the
// disconnection of one mapped drive from its right-click menu.
using System;
using System.Runtime.InteropServices;

namespace ShellHost {
  static class NetDrives {
    const uint RESOURCETYPE_DISK = 1;
    const uint CONNECT_UPDATE_PROFILE = 1;
    const int NO_ERROR = 0;
    // (the dialogs say "cancelled" with -1, as a DWORD 0xFFFFFFFF)
    const int CANCELLED = -1;
    const int ERROR_OPEN_FILES = 2401, ERROR_DEVICE_IN_USE = 2404, ERROR_NOT_CONNECTED = 2250;

    [DllImport("mpr.dll")] static extern int WNetConnectionDialog(IntPtr hwnd, uint type);
    [DllImport("mpr.dll")] static extern int WNetDisconnectDialog(IntPtr hwnd, uint type);
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)] static extern int WNetCancelConnection2W(string name, uint flags, bool force);

    /// <summary>{done}: false when the user cancelled</summary>
    public static string MapDialog(IntPtr owner) {
      int r = WNetConnectionDialog(owner, RESOURCETYPE_DISK);
      if (r == CANCELLED) return J.Obj("done", "false");
      if (r != NO_ERROR) throw new HostError("ENETMAP", "WNetConnectionDialog " + r);
      return J.Obj("done", "true");
    }

    public static string DisconnectDialog(IntPtr owner) {
      int r = WNetDisconnectDialog(owner, RESOURCETYPE_DISK);
      if (r == CANCELLED) return J.Obj("done", "false");
      if (r != NO_ERROR) throw new HostError("ENETMAP", "WNetDisconnectDialog " + r);
      return J.Obj("done", "true");
    }

    /// <summary>"Z:" disconnected, and not reconnected at the next sign-in. Not forced: files open on it say so.</summary>
    public static string Disconnect(string drive) {
      if (drive == null || drive.Length < 2 || drive[1] != ':' || !char.IsLetter(drive[0])) throw new HostError("EINVAL", "not a drive: " + drive);
      string name = char.ToUpperInvariant(drive[0]) + ":";
      int r = WNetCancelConnection2W(name, CONNECT_UPDATE_PROFILE, false);
      if (r == NO_ERROR) return "null";
      if (r == ERROR_OPEN_FILES || r == ERROR_DEVICE_IN_USE) throw new HostError("EBUSY", "files are open on " + name);
      if (r == ERROR_NOT_CONNECTED) throw new HostError("ENOTCONN", name + " is not a network drive");
      throw new HostError("ENETMAP", "WNetCancelConnection2 " + r);
    }
  }
}
