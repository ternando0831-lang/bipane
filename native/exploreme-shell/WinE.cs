// "Win+E opens Explore Me": Win+E runs the opennewwindow verb of the CLSID below, and a command set on that verb in the
// user's own hive (HKCU\Software\Classes; no admin, nothing machine-wide) runs instead of Explorer's window. An empty
// DelegateExecute beside it is what makes Windows use the command: the machine's registration of the same verb names
// a DelegateExecute handler (Explorer's), which would otherwise still be the one run. Only Win+E changes: the
// taskbar's File Explorer and explorer.exe itself stay Explorer. What was on the command key before (another
// program's command) is kept on the verb's key and put back when this is turned off; when nothing was there, turning
// it off leaves no key behind.
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace ShellHost {
  static class WinE {
    const string Clsid = @"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}";
    /// <summary>
    /// on the verb's key: the registration is ours, whichever copy of the app wrote the command (an installed and a
    /// test copy differ in their --user-data-dir: neither must take the other's command for "the previous one")
    /// </summary>
    const string Marker = "ExploreMe";
    /// <summary>
    /// the command key's default value and DelegateExecute from before ours, kept on the verb's key as they were
    /// (kind, unexpanded text) so turning it off puts them back exactly; absent while the marker is there: there was none
    /// </summary>
    const string PreviousCommand = "ExploreMePreviousCommand", PreviousDelegate = "ExploreMePreviousDelegate";
    const string Delegate = "DelegateExecute";

    [DllImport("shell32.dll")] static extern void SHChangeNotify(int eventId, uint flags, IntPtr a, IntPtr b);

    public static string Get(string command) { return J.B(Get(Clsid, command)); }

    public static string Set(bool on, string command) {
      if (Set(Clsid, on, command)) Notify();
      return "null";
    }

    public static string Repair(string command) {
      bool done = Repair(Clsid, command);
      if (done) Notify();
      return J.B(done);
    }

    static void Notify() { SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero); } // SHCNE_ASSOCCHANGED

    // Below, `root` is the CLSID's key under HKCU (a parameter so that tests can point it at a scratch key).
    static string VerbKey(string root) { return root + @"\shell\opennewwindow"; }
    static string CommandKey(string root) { return root + @"\shell\opennewwindow\command"; }

    static bool Ours(RegistryKey verb) { return "1".Equals(verb.GetValue(Marker) as string); }

    /// <summary>On only when the registration is ours and runs exactly `command` (a moved or reinstalled copy counts as off).</summary>
    internal static bool Get(string root, string command) {
      using (RegistryKey verb = Registry.CurrentUser.OpenSubKey(VerbKey(root))) {
        if (verb == null || !Ours(verb)) return false;
      }
      using (RegistryKey cmd = Registry.CurrentUser.OpenSubKey(CommandKey(root))) {
        return cmd != null && command.Equals(cmd.GetValue("") as string) && "".Equals(cmd.GetValue(Delegate) as string);
      }
    }

    /// <summary>
    /// Ours, but it runs an exe that is gone (installed again into another folder: the old copy's uninstaller runs as
    /// an update and leaves the keys). Win+E would then do nothing at all, so point it at this copy. true when it did.
    /// </summary>
    internal static bool Repair(string root, string command) {
      using (RegistryKey verb = Registry.CurrentUser.OpenSubKey(VerbKey(root))) {
        if (verb == null || !Ours(verb)) return false;
      }
      using (RegistryKey cmd = Registry.CurrentUser.OpenSubKey(CommandKey(root))) {
        string exe = DefaultFm.ExeOf(cmd == null ? null : cmd.GetValue("") as string);
        if (exe != null && File.Exists(exe)) return false;
      }
      Set(root, true, command);
      return true;
    }

    /// <summary>false when there was nothing to do (turning off what is not ours).</summary>
    internal static bool Set(string root, bool on, string command) {
      if (on) {
        using (RegistryKey verb = Registry.CurrentUser.CreateSubKey(VerbKey(root)))
        using (RegistryKey cmd = Registry.CurrentUser.CreateSubKey(CommandKey(root))) {
          // re-registering (the exe moved after an update, another copy of the app) must not record our own command
          // as "the previous one"
          if (!Ours(verb)) {
            Copy(cmd, "", verb, PreviousCommand);
            Copy(cmd, Delegate, verb, PreviousDelegate);
            // the marker before the command: stopped in between, the next call still knows what it found first
            verb.SetValue(Marker, "1");
          }
          cmd.SetValue("", command);
          cmd.SetValue(Delegate, "");
        }
        return true;
      }
      using (RegistryKey verb = Registry.CurrentUser.OpenSubKey(VerbKey(root), true)) {
        // never ours, or already off: another program's registration is left as it is, and nothing is created
        if (verb == null || !Ours(verb)) return false;
        using (RegistryKey cmd = Registry.CurrentUser.OpenSubKey(CommandKey(root), true)) {
          if (cmd != null) {
            Copy(verb, PreviousCommand, cmd, "");
            Copy(verb, PreviousDelegate, cmd, Delegate);
          }
        }
        verb.DeleteValue(Marker, false);
        verb.DeleteValue(PreviousCommand, false);
        verb.DeleteValue(PreviousDelegate, false);
      }
      // turning it on created what was not there (HKCU has none of these keys by default): leave nothing empty behind,
      // up to the CLSID's own key (never CLSID itself)
      DeleteIfEmpty(CommandKey(root));
      DeleteIfEmpty(VerbKey(root));
      DeleteIfEmpty(root + @"\shell");
      DeleteIfEmpty(root);
      return true;
    }

    /// <summary>A value as it is (kind, unexpanded text) from one key to another; not there: removed there too.</summary>
    static void Copy(RegistryKey from, string name, RegistryKey to, string toName) {
      object v = from.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
      if (v == null) to.DeleteValue(toName, false);
      else to.SetValue(toName, v, from.GetValueKind(name));
    }

    static void DeleteIfEmpty(string path) {
      using (RegistryKey k = Registry.CurrentUser.OpenSubKey(path)) {
        if (k == null || k.ValueCount > 0 || k.SubKeyCount > 0) return;
      }
      Registry.CurrentUser.DeleteSubKey(path, false);
    }
  }
}
