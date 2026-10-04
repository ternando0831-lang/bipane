// "Open folders with Bipane": our verb made the default one for file-system folders and drives, in the user's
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

    /// <summary>
    /// Our verb is the default but runs an exe that is gone (installed again into another folder: the old copy's
    /// uninstaller runs as an update and leaves the keys). Every folder opened from Windows would fail to open, so
    /// point it at this copy. "true" when it did.
    /// </summary>
    public static string Repair(string command, string label, string icon) {
      bool broken = false;
      string self = ExeOf(command);
      foreach (string cls in Classes) {
        using (RegistryKey shell = Registry.CurrentUser.OpenSubKey(cls)) {
          if (shell == null || !Verb.Equals(shell.GetValue("") as string)) continue;
        }
        using (RegistryKey cmd = Registry.CurrentUser.OpenSubKey(cls + "\\" + Verb + "\\command")) {
          string exe = ExeOf(cmd == null ? null : cmd.GetValue("") as string);
          if (exe == null || !System.IO.File.Exists(exe)) broken = true;
          // this very copy, under an older name or icon (the installer of an update from Explore Me points the command
          // at the new exe; the menu still said "Explore Me で開く"): written again with this one's
          else if (self != null && string.Equals(exe, self, StringComparison.OrdinalIgnoreCase)) {
            using (RegistryKey verb = Registry.CurrentUser.OpenSubKey(cls + "\\" + Verb)) {
              if (verb != null && (!label.Equals(verb.GetValue("") as string) || !icon.Equals(verb.GetValue("Icon") as string))) broken = true;
            }
          }
        }
      }
      if (!broken) return "false";
      Set(true, command, label, icon);
      return "true";
    }

    /// <summary>the program of a command line: the quoted first token, or everything up to the first space</summary>
    internal static string ExeOf(string command) {
      if (string.IsNullOrEmpty(command)) return null;
      command = command.TrimStart();
      if (command.StartsWith("\"")) {
        int end = command.IndexOf('"', 1);
        return end > 1 ? command.Substring(1, end - 1) : null;
      }
      int sp = command.IndexOf(' ');
      return sp < 0 ? command : command.Substring(0, sp);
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
