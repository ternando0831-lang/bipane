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
 * A path the shell's own operations (SHFileOperation, IFileOperation, ShellExecute) would take for another item: Windows
 * drops a trailing dot or space from the last name — "x." is "x" to them (a delete of "x." sent "x" to the recycle
 * bin, measured) — and * ? are wildcards. Such names come from other systems (a Linux-made NTFS drive, a share) and
 * are listed through \\?\; Node's calls (also \\?\) reach them as they are.
 */
export function shellMisreads(p: string): boolean {
  const name = path.win32.basename(p)
  if (!name || name === '.' || name === '..') return false
  return name.endsWith('.') || name.endsWith(' ') || name.includes('*') || name.includes('?')
}

/** Windows Terminal's app execution alias (a per-user stub CreateProcess resolves to the Store app). */
export const WT = path.join(process.env['LOCALAPPDATA'] || path.join(process.env['USERPROFILE'] || 'C:\\Users\\Default', 'AppData', 'Local'), 'Microsoft', 'WindowsApps', 'wt.exe')
