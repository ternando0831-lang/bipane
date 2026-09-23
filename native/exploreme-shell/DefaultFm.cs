// "Open folders with Explore Me": our verb made the default one for file-system folders and drives, in the user's
// own hive (HKCU\Software\Classes; no admin, nothing machine-wide). Only Directory and Drive: the virtual folders
// (This PC, Control Panel, the Recycle Bin) have no path to open and stay with Explorer. The uninstaller removes the
// same keys (build/installer.nsh). reg.exe is not used: its output for an unset default value is a localized
// "(value not set)" text that cannot be told apart from a real value.
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace ShellHost {
  static class DefaultFm {
    const string Verb = "ExploreMe";
    /// <summary>the shell key's default verb before ours, kept on our verb's key so turning it off puts it back</summary>
    const string Previous = "ExploreMePrevious";
    static readonly string[] Classes = { @"Software\Classes\Directory\shell", @"Software\Classes\Drive\shell" };

    [DllImport("shell32.dll")] static extern void SHChangeNotify(int eventId, uint flags, IntPtr a, IntPtr b);

    static void DeleteIfEmpty(string path) {
      using (RegistryKey k = Registry.CurrentUser.OpenSubKey(path)) {
        if (k == null || k.ValueCount > 0 || k.SubKeyCount > 0) return;
      }
      Registry.CurrentUser.DeleteSubKey(path, false);
    }

    /// <summary>On only when both keys run exactly `command` (a moved or reinstalled copy counts as off).</summary>
    public static string Get(string command) {
      foreach (string cls in Classes) {
        using (RegistryKey shell = Registry.CurrentUser.OpenSubKey(cls)) {
          if (shell == null || !Verb.Equals(shell.GetValue("") as string)) return "false";
        }
        using (RegistryKey cmd = Registry.CurrentUser.OpenSubKey(cls + "\\" + Verb + "\\command")) {
          if (cmd == null || !command.Equals(cmd.GetValue("") as string)) return "false";
        }
      }
      return "true";
    }

    public static string Set(bool on, string command, string label, string icon) {
      foreach (string cls in Classes) {
        using (RegistryKey shell = Registry.CurrentUser.CreateSubKey(cls)) {
          string current = shell.GetValue("") as string;
          if (on) {
            using (RegistryKey verb = shell.CreateSubKey(Verb)) {
              // re-registering (the exe moved after an update) must not record our own verb as "the previous one"
              if (current != Verb) {
                if (current == null) verb.DeleteValue(Previous, false);
                else verb.SetValue(Previous, current);
              }
              verb.SetValue("", label);
              verb.SetValue("Icon", icon);
              using (RegistryKey cmd = verb.CreateSubKey("command")) cmd.SetValue("", command);
            }
            shell.SetValue("", Verb);
          } else {
            string prev = null;
            using (RegistryKey verb = shell.OpenSubKey(Verb)) if (verb != null) prev = verb.GetValue(Previous) as string;
            if (current == Verb) {
              if (prev != null) shell.SetValue("", prev);
              else shell.DeleteValue("", false);
            }
            shell.DeleteSubKeyTree(Verb, false);
          }
        }
        if (!on) {
          // turning it on may have created these (HKCU has no Drive key by default): leave nothing empty behind
          DeleteIfEmpty(cls);
          DeleteIfEmpty(cls.Substring(0, cls.LastIndexOf('\\')));
        }
      }
      SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero); // SHCNE_ASSOCCHANGED
      return "null";
    }
  }
}
