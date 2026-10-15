// The app's stand-in in the update tests' installers (build.mjs): records where it was started from, and with what, in
// launch.log next to the copies' folders, then ends. A test installer starts it (--force-run) instead of an app that
// would open a window.
using System;
using System.IO;
using System.Reflection;

class Dummy
{
    static void Main(string[] args)
    {
        string exe = Assembly.GetEntryAssembly().Location;
        string log = Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(exe)), "launch.log");
        File.AppendAllText(log, DateTime.Now.ToString("HH:mm:ss.fff") + "\t" + exe + "\t" + string.Join(" ", args) + Environment.NewLine);
    }
}
