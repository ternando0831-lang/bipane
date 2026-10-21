// Where Windows' own programs live. Children are always started by full path: CreateProcess (libuv) looks for a bare
// "wt.exe" in the child's working directory before PATH, so opening a terminal in a folder that holds its own
// wt.exe (a downloaded archive, extracted) would run that file instead — with no SmartScreen prompt on the way.
import path from 'node:path'

const WINDIR = process.env['SystemRoot'] || process.env['windir'] || 'C:\\Windows'

export const SYSTEM32 = path.join(WINDIR, 'System32')
export const system32 = (exe: string): string => path.join(SYSTEM32, exe)
export const EXPLORER = path.join(WINDIR, 'explorer.exe')
export const POWERSHELL = path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
export const CMD = path.join(SYSTEM32, 'cmd.exe')
/**
 * A full path of this PC or a server — what the page hands to "open", "open with", "show in Explorer", the terminal:
 * an item it listed. Not a URI (ShellExecute would start whatever handles "ms-settings:", "search-ms:" …), not a
 * name relative to the working folder, nothing with a quote or a line break (no Windows path has them). The page only
 * ever sends such paths; this holds if a page were ever made to send something else.
 */
export function isWinPath(p: unknown): p is string {
  return typeof p === 'string' && p.length < 32_768 && !/["\0\r\n]/.test(p) && /^([A-Za-z]:\\|\\\\\?\\|\\\\[^\\/?.][^\\/]*(\\|$))/.test(p)
}

/** A shell folder by its class ID ("shell:::{f874310e-…}": Explorer's own Home), which "open in Explorer" also takes. */
export const isShellFolder = (p: unknown): p is string => typeof p === 'string' && /^shell:::\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i.test(p)

/**
 * A path the shell's own operations (SHFileOperation, IFileOperation, ShellExecute) would take for another item: Windows
 * drops a trailing dot or space from the last name — "x." is "x" to them (a delete of "x." sent "x" to the recycle
 * bin, measured) — and * ? are wildcards. Such names come from other systems (a Linux-made NTFS drive, a share) and
 * are listed through \\?\; Node's calls (also \\?\) reach them as they are. A folder on the way whose name ends in a
 * dot is read without it too ("a.b.\x.txt" is "a.b\x.txt" to Windows; a space there stays — GetFullPathNameW,
 * measured 2026-10-21): only the last name was looked at (R5).
 */
export function shellMisreads(p: string): boolean {
  return misreadFolder(p) !== null || misreadName(p)
}

/** The folder on the way that Windows would read without its last dot (shellMisreads), or null. */
export function misreadFolder(p: string): string | null {
  return path.win32.dirname(p).split('\\').find((s, i) => i > 0 && s.length > 1 && s !== '..' && s.endsWith('.')) ?? null
}
/** The last name alone (shellMisreads without the folders on the way): for the helper's own calls, which take \\?\
 *  paths — a folder on the way reaches them as it is. */
export function misreadName(p: string): boolean {
  const name = path.win32.basename(p)
  if (!name || name === '.' || name === '..') return false
  return name.endsWith('.') || name.endsWith(' ') || name.includes('*') || name.includes('?')
}

/** Windows Terminal's app execution alias (a per-user stub CreateProcess resolves to the Store app). */
export const WT = path.join(process.env['LOCALAPPDATA'] || path.join(process.env['USERPROFILE'] || 'C:\\Users\\Default', 'AppData', 'Local'), 'Microsoft', 'WindowsApps', 'wt.exe')
