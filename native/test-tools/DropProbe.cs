// A test tool for the GUI checks (scripts/e2e/specs/r5.mjs): a window that takes files dropped on it and writes, to the
// file named on its command line, the effects the drag's source allowed and the paths dropped. The app's drag out (the
// shell's own, which offers a move) is told apart by it from Electron's (copy and link only). It moves and copies
// nothing: the drop is answered "copy", so no source deletes anything either.
//   csc -target:winexe -platform:x64 -out:DropProbe.exe DropProbe.cs
//   DropProbe.exe <out file> <title> <x> <y> <w> <h>        (screen pixels; closes after a drop, or after 60 s)
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

class DropProbe : Form {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  readonly string outPath;

  DropProbe(string outPath, string title, Rectangle at) {
    this.outPath = outPath;
    Text = title;
    AllowDrop = true;
    StartPosition = FormStartPosition.Manual;
    Bounds = at;
    TopMost = true;
    BackColor = Color.FromArgb(200, 230, 255);
    DragEnter += Allow;
    DragOver += Allow;
    DragDrop += delegate (object s, DragEventArgs e) {
      var files = e.Data.GetData(DataFormats.FileDrop) as string[];
      File.WriteAllText(outPath, "allowed=" + ((int)e.AllowedEffect).ToString() + "\n" + string.Join("\n", files ?? new string[0]));
      e.Effect = DragDropEffects.Copy;
      BeginInvoke((MethodInvoker)Close);
    };
    var t = new Timer { Interval = 60000 };
    t.Tick += delegate { Close(); };
    t.Start();
  }

  static void Allow(object s, DragEventArgs e) {
    e.Effect = (e.AllowedEffect & DragDropEffects.Copy) != 0 ? DragDropEffects.Copy : DragDropEffects.None;
  }

  [STAThread]
  static void Main(string[] a) {
    SetProcessDPIAware();
    Application.EnableVisualStyles();
    Application.Run(new DropProbe(a[0], a[1], new Rectangle(int.Parse(a[2]), int.Parse(a[3]), int.Parse(a[4]), int.Parse(a[5]))));
  }
}
