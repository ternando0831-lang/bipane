// Compile native/exploreme-shell/*.cs into resources/exploreme-shell.exe with the C# compiler that ships with Windows
// (.NET Framework 4.8, C# 5). Skipped when the exe is newer than every source file.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = path.join(root, 'native', 'exploreme-shell')
const outDir = path.join(root, 'resources')
const out = path.join(outDir, 'exploreme-shell.exe')
const framework = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
const csc = path.join(framework, 'csc.exe')
const winmd = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WinMetadata')

const sources = readdirSync(srcDir)
  .filter((f) => f.endsWith('.cs'))
  .map((f) => path.join(srcDir, f))
const newest = Math.max(...sources.map((f) => statSync(f).mtimeMs), statSync(fileURLToPath(import.meta.url)).mtimeMs)
if (existsSync(out) && statSync(out).mtimeMs >= newest && !process.argv.includes('--force')) {
  console.log('[exploreme-shell] up to date')
  process.exit(0)
}
if (!existsSync(csc)) {
  console.error(`[exploreme-shell] C# compiler not found: ${csc}`)
  process.exit(1)
}
mkdirSync(outDir, { recursive: true })
const args = [
  '-nologo',
  '-target:exe',
  '-platform:x64',
  '-optimize+',
  '-codepage:65001',
  `-out:${out}`,
  '-r:System.Windows.Forms.dll',
  '-r:System.Drawing.dll',
  '-r:System.Web.Extensions.dll',
  '-r:System.Data.dll',
  // WPF's imaging classes (WicImage.cs: HEIC, RAW, TIFF… through the PC's WIC codecs); part of .NET Framework 4.8
  ...['PresentationCore', 'WindowsBase', 'System.Xaml'].map((n) => `-r:${path.join(framework, n === 'System.Xaml' ? '' : 'WPF', n + '.dll')}`),
  // Windows Runtime (the share sheet, ShareSheet.cs): the OS's own metadata and the .NET Framework bridges, both
  // present on every Windows 10 / 11 — no Windows SDK needed
  ...['Windows.ApplicationModel', 'Windows.Storage', 'Windows.Foundation'].map((n) => `-r:${path.join(winmd, n + '.winmd')}`),
  `-r:${path.join(framework, 'System.Runtime.dll')}`,
  `-r:${path.join(framework, 'System.Runtime.InteropServices.WindowsRuntime.dll')}`,
  ...sources
]
try {
  const log = execFileSync(csc, args, { encoding: 'utf8' })
  if (log.trim()) console.log(log.trim())
  console.log(`[exploreme-shell] built ${path.relative(root, out)}`)
} catch (err) {
  console.error(String(err.stdout ?? '') + String(err.stderr ?? ''))
  console.error('[exploreme-shell] build failed')
  process.exit(1)
}
