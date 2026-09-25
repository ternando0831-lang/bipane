// The exe's version resource. Windows names a program by its file description where it lists who has a file open
// (the Restart Manager: the 「使用中」 message, Explorer's "the file is open in …"), and without an AssemblyTitle csc
// writes a blank one, so the helper was named " " there.
using System.Reflection;

[assembly: AssemblyTitle("Explore Me helper")]
[assembly: AssemblyDescription("Explore Me helper")]
[assembly: AssemblyProduct("Explore Me helper")]
[assembly: AssemblyCompany("ternando0831-lang")]
