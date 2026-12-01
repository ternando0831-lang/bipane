import { shell, clipboard, ClipboardItem } from 'electron'
import { spawn, ChildProcess } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ClipboardFiles } from '@shared/types'
import { isMtpPath } from '@shared/mtp'
import { t } from '@shared/i18n'
import { describeError, forgetDrives, runPowerShell } from './listing'
import { releaseWatches } from './fsops'
import * as host from './shellhost'
import { exe as inspectExe } from './inspect'
import { CMD, EXPLORER, isWinPath, misreadName, POWERSHELL, system32, WT } from './winpaths'
import { forgetNetworkDrive, netCall } from './netguard'

/** PowerShell single-quoted literal. PowerShell also treats the typographic quotes ‘ ’ ‚ ‛ as single quotes, so
 *  they are doubled too (a name like a’;calc;’ would otherwise break out of the string). */
function psQuote(s: string): string {
  return "'" + s.replace(/['‘’‚‛]/g, (q) => q + q) + "'"
}

/** Fire-and-forget child: an unhandled 'error' event would crash the main process. */
function detach(child: ChildProcess, what: string): void {
  child.on('error', (err) => console.error(`[${what}]`, err.message))
  child.unref()
}

export async function openPath(p: string): Promise<string> {
  return shell.openPath(p)
}

/** Windows "Open with..." dialog (SHOpenWithDialog in the helper; rundll32 as the fallback). */
export async function openWith(p: string): Promise<void> {
  if (!host.available()) return openWithRundll(p)
  // modal: settles only when the user closes the dialog, so no timeout and nobody waits for it
  void host.call('openWith', { path: p, owner: host.ownerWindow() }, null).catch((err) => {
    if (host.isHostFailure(err)) openWithRundll(p)
    else console.error('[openWith]', err.message)
  })
}

function openWithRundll(p: string): void {
  // OpenAs_RunDLL takes the raw command-line tail, so no quoting
  detach(
    spawn(system32('rundll32.exe'), ['shell32.dll,OpenAs_RunDLL ' + p], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true
    }),
    'openWith'
  )
}

/**
 * A folder in Explorer. explorer.exe is run directly: shell.openPath goes through the folders' default verb, which
 * is Bipane itself once it is the default file manager.
 */
export async function openInExplorer(p: string): Promise<void> {
  // explorer.exe splits its command line at commas ("C:\2024,Q1" would open two wrong places): always quote the path.
  // A path cannot contain '"', and explorer takes a trailing backslash inside the quotes as part of the path
  detach(spawn(EXPLORER, [`"${p}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }), 'explorer')
}

/**
 * Windows' share sheet for files (the helper's DataTransferManager; ShareSheet.cs). Files only: Windows shares no
 * folders. Resolves once the sheet is up.
 */
export async function share(paths: string[]): Promise<void> {
  if (!paths.length) return
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため共有できません'))
  await host.call('share', { paths, owner: host.ownerWindow() }, 30_000)
}

/** 取り出す: whether the drive offers Windows' eject verb (asked of its shell menu, nothing is run). */
export async function canEject(root: string): Promise<boolean> {
  if (typeof root !== 'string' || !/^[A-Za-z]:\\?$/.test(root)) return false
  if (!host.available()) throw new Error('shell helper unavailable')
  try {
    const r = await host.call<{ eject?: boolean }>('driveEject', { path: root, probe: true }, 15_000)
    return !!r?.eject
  } catch (err) {
    if (host.isHostFailure(err) || (err as { code?: string })?.code === 'ETIMEDOUT') throw err
    return false
  }
}

/**
 * 取り出す: Windows' own eject (Explorer's menu item). The app's own handles on the drive go first — the folders it
 * watches there (the page lets go of a playing file before asking) — or Windows would find it in use. Windows itself
 * says when the device can be unplugged, or what else holds it; that question waits for the user (no timeout).
 */
export async function eject(root: string): Promise<void> {
  if (typeof root !== 'string' || !/^[A-Za-z]:\\?$/.test(root)) throw new Error(t('ドライブを指定してください'))
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため取り出せません'))
  const drive = root.slice(0, 2).toUpperCase() + '\\'
  try {
    await releaseWatches([drive], () => host.call('driveEject', { path: drive, owner: host.ownerWindow() }, null))
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'ENOTSUP') throw new Error(t('このドライブは取り出せません'))
    if (code === 'EPERM') throw new Error(t('Windows が入っているドライブは取り出せません'))
    if (code === 'ENOENT') throw new Error(t('ドライブが見つかりません'))
    throw new Error(describeError(err))
  } finally {
    forgetDrives()
  }
}

/**
 * ネットワーク ドライブの割り当て / 切断 (E5): Windows' own dialogs (they wait for the user: no timeout), or one mapped
 * drive let go (its watches first, as for 取り出す). true: something was done (the drive list is read again).
 */
export async function networkDrive(req: { action: 'map' | 'disconnectDialog' | 'disconnect'; drive?: string }): Promise<boolean> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため実行できません'))
  try {
    if (req.action === 'disconnect') {
      const d = typeof req.drive === 'string' ? req.drive : ''
      if (!/^[A-Za-z]:\\?$/.test(d)) throw Object.assign(new Error('not a drive'), { code: 'EINVAL' })
      const drive = d.slice(0, 2).toUpperCase()
      await releaseWatches([drive + '\\'], () => host.call('netDisconnect', { drive }, 30_000))
      forgetNetworkDrive(drive)
      return true
    }
    const op = req.action === 'map' ? 'netMap' : 'netDisconnectDialog'
    const r = await host.call<{ done?: boolean }>(op, { owner: host.ownerWindow() }, null)
    return !!r?.done
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'EBUSY') throw new Error(t('このドライブのファイルが開かれているため切断できません。開いているファイルを閉じてから、もう一度お試しください'))
    if (code === 'ENOTCONN') throw new Error(t('ネットワーク ドライブではありません'))
    throw new Error(describeError(err))
  } finally {
    forgetDrives()
  }
}

/** 画像を回転 / 画像を変換 (F4): the helper's WIC (no fallback: Node has no codecs) */
export async function rotateImage(p: string, cw: boolean): Promise<{ how: 'tag' | 'pixels' }> {
  if (!isWinPath(p) || misreadName(p)) throw new Error(t('名前が正しくありません'))
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため実行できません'))
  try {
    return await netCall(p, () => host.call<{ how: 'tag' | 'pixels' }>('imageRotate', { path: p, cw: cw === true }, 120_000), 120_000)
  } catch (err) {
    throw new Error(imageError(err))
  }
}

export async function convertImage(req: { path?: unknown; dest?: unknown; format?: unknown; max?: unknown; quality?: unknown }): Promise<{ w: number; h: number }> {
  const { path: p, dest } = req
  if (!isWinPath(p) || !isWinPath(dest) || misreadName(dest)) throw new Error(t('名前が正しくありません'))
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため実行できません'))
  const format = req.format === 'png' ? 'png' : 'jpeg'
  const max = typeof req.max === 'number' && Number.isFinite(req.max) ? Math.max(0, Math.min(16384, Math.round(req.max))) : 0
  const quality = typeof req.quality === 'number' && Number.isFinite(req.quality) ? Math.max(30, Math.min(100, Math.round(req.quality))) : 90
  try {
    return await netCall(p, () => host.call<{ w: number; h: number }>('imageConvert', { path: p, dest, format, max, quality }, 180_000), 180_000)
  } catch (err) {
    throw new Error(imageError(err))
  }
}

function imageError(err: unknown): string {
  const code = (err as { code?: string }).code
  if (code === 'ENOTSUP') return t('この形式の画像は回転できません（HEIC・RAW・WebP・アニメーション GIF・複数ページの TIFF など）')
  if (code === 'ENOCODEC') return t('この PC にこの形式を読むコーデックがありません')
  if (code === 'EBADIMAGE') return t('画像として読めませんでした')
  if (code === 'ETOOBIG') return t('画像が大きすぎます')
  return describeError(err)
}

/** Visual Studio Code's exe (the stable one first, then Insiders), or null. */
let codeExe: string | null | undefined
async function findCode(): Promise<string | null> {
  if (codeExe !== undefined) return codeExe
  const local = process.env['LOCALAPPDATA'] ?? ''
  const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files'
  const candidates = [
    path.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    path.join(pf, 'Microsoft VS Code', 'Code.exe'),
    path.join(local, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
    path.join(pf, 'Microsoft VS Code Insiders', 'Code - Insiders.exe')
  ]
  const isFile = (c: string): Promise<boolean> => fs.stat(c).then((s) => s.isFile(), () => false)
  for (const c of candidates) {
    if (await isFile(c)) return (codeExe = c)
  }
  // a portable or custom install found through PATH (…\bin\code.cmd sits next to Code.exe's folder) — only when
  // Microsoft signed it: a folder on PATH may be one other users of this PC can write to (a folder made at C:\'s root
  // lets every user add files), and a Code.exe put there would start from 「VS Code で開く」
  for (const dir of (process.env['PATH'] ?? '').split(';')) {
    // (a relative PATH entry would resolve against the working directory: not a place to run programs from)
    if (!/^([A-Za-z]:\\|\\\\)/.test(dir) || !/[\\/]bin[\\/]?$/i.test(dir)) continue
    const c = path.join(dir, '..', 'Code.exe')
    if ((await isFile(c)) && (await signedByMicrosoft(c))) return (codeExe = c)
  }
  return (codeExe = null)
}

/** Whether `exe` carries a valid signature of Microsoft's (the helper checks it; without the helper, no). */
async function signedByMicrosoft(exe: string): Promise<boolean> {
  const info = await inspectExe({ key: 'vscode-signature', path: exe })
  return info?.signature.status === 'valid' && info.signature.signer === 'Microsoft Corporation'
}

export async function codeEditor(): Promise<string | null> {
  const exe = await findCode()
  return exe ? (/insiders/i.test(exe) ? 'VS Code Insiders' : 'VS Code') : null
}

export async function openInCode(p: string): Promise<void> {
  const exe = await findCode()
  if (!exe) throw new Error(t('VS Code が見つかりません'))
  // Code.exe takes the path itself, as its own 「Code で開く」 menu entry does
  detach(spawn(exe, [p], { detached: true, stdio: 'ignore' }), 'vscode')
}

export async function showInExplorer(p: string): Promise<void> {
  shell.showItemInFolder(p)
}

// user32 helpers compiled inside the PowerShell child: "does this process still own a visible window?".
// Built without any double quotes so the script survives the command-line round trip untouched.
const PS_WINDOW_COUNT = [
  '$q = [char]34',
  "$def = '[DllImport(' + $q + 'user32.dll' + $q + ')] public static extern bool IsWindowVisible(IntPtr h); " +
    "[DllImport(' + $q + 'user32.dll' + $q + ')] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); " +
    "[DllImport(' + $q + 'user32.dll' + $q + ')] public static extern bool EnumWindows(EnumProc cb, IntPtr l); " +
    'public delegate bool EnumProc(IntPtr h, IntPtr l); ' +
    "public static int Count(uint pid) { int n = 0; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) n++; return true; }, IntPtr.Zero); return n; }'",
  'Add-Type -Namespace W -Name U -MemberDefinition $def'
].join('; ')

/**
 * Native property sheet. The helper is resident, so the sheet simply lives in it; several items get the
 * combined multi-item sheet (SHMultiFileProperties).
 */
export async function showProperties(paths: string[]): Promise<void> {
  if (!paths.length) return
  if (host.available()) {
    try {
      await host.call('props', { paths }, null)
      return
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
    }
  }
  return showPropertiesPs(paths[0])
}

/** Fallback: Shell.Application in a PowerShell child that stays alive while it still owns a visible window —
 *  polling with EnumWindows, which never activates anything (AppActivate used to yank the focus back). */
async function showPropertiesPs(p: string): Promise<void> {
  const dir = path.dirname(p)
  const name = path.basename(p)
  const isRoot = /^[A-Za-z]:\\?$/.test(p)
  const getItem = isRoot
    ? `$item = $sh.NameSpace(${psQuote(p)}).Self`
    : `$item = $sh.NameSpace(${psQuote(dir)}).ParseName(${psQuote(name)})`
  const script = `${PS_WINDOW_COUNT}; $sh = New-Object -ComObject Shell.Application; ${getItem}; if ($item -eq $null) { exit 1 }; $item.InvokeVerb('Properties'); Start-Sleep -Milliseconds 1500; $deadline = (Get-Date).AddMinutes(30); while ([W.U]::Count($PID) -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }`
  // NOT `detached`: a console app started with DETACHED_PROCESS has no console and PowerShell exits at once
  detach(
    spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
      stdio: 'ignore',
      windowsHide: true
    }),
    'properties'
  )
}

export async function openTerminal(dir: string): Promise<void> {
  // Prefer Windows Terminal, fall back to a PowerShell console. The folder never appears on a command line: wt
  // splits its arguments at ';' (a folder named "x;calc" would run calc), and cmd.exe has its own parser — wt
  // gets it as its working directory ("-d ."), the fallback in an environment variable. Every program by full path:
  // with that folder as the working directory, a bare "wt.exe" would be looked for in the folder first (winpaths.ts)
  const wt = spawn(WT, ['-d', '.'], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true })
  wt.on('error', () => {
    // console apps must not be `detached` (see showProperties); `start` gives PowerShell its own window. The command line
    // is written out as cmd reads it: Node's own quoting turned the empty title into "\"\"", which start does not read
    // as a title (R4). Nothing of the folder is on it (the environment variable carries that)
    detach(
      spawn(CMD, ['/d', '/c', 'start', '""', `"${POWERSHELL}"`, '-NoExit', '-Command', '"Set-Location -LiteralPath $env:EXPLORE_DIR"'], {
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
        env: { ...process.env, EXPLORE_DIR: dir }
      }),
      'terminal'
    )
  })
  wt.unref()
}

/** Write a UTF-8 (BOM) list file so long selections never hit the command-line limit. */
async function withPathFile<T>(paths: string[], fn: (file: string) => Promise<T>): Promise<T> {
  const file = path.join(os.tmpdir(), `explore-me-${process.pid}-${Date.now()}.txt`)
  const BOM = String.fromCharCode(0xfeff)
  await fs.writeFile(file, BOM + paths.join('\r\n') + '\r\n', 'utf8')
  try {
    return await fn(file)
  } finally {
    await fs.unlink(file).catch(() => undefined)
  }
}

const MTP_CLIP_FMT = 'electron application/osclipboard;format="BipaneMtp"'
let mtpClip: ClipboardFiles | null = null

/** Put real file objects on the clipboard so Explorer / other apps can paste them. MTP virtual paths cannot live in
 *  CF_HDROP, so they are kept in memory tied to a custom clipboard format that clears as soon as another app copies. */
let mtpClipMarked = false

export async function copyFilesToClipboard(paths: string[], cut: boolean): Promise<void> {
  if (!paths.length) return
  if (paths.some(isMtpPath)) {
    mtpClip = { paths: [...paths], cut }
    mtpClipMarked = false
    clipboard.clear()
    try {
      await clipboard.write([new ClipboardItem({ [MTP_CLIP_FMT]: new Blob(['1']) })])
      mtpClipMarked = true
    } catch {
      /* fallback: mtpClip still holds the selection while OS clipboard remains empty */
    }
    return
  }
  mtpClip = null
  mtpClipMarked = false
  if (host.available()) {
    try {
      await host.call('clipWrite', { paths, cut }, 10_000)
      return
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
    }
  }
  await withPathFile(paths, async (file) => {
    const load = `$paths = @(Get-Content -LiteralPath ${psQuote(file)} -Encoding UTF8 | Where-Object { $_ -ne '' })`
    // Preferred DropEffect = 2 -> move, 5 -> copy. Set-Clipboard alone always means copy.
    const script = cut
      ? `${load}; Add-Type -AssemblyName System.Windows.Forms; $col = New-Object System.Collections.Specialized.StringCollection; foreach ($p in $paths) { [void]$col.Add($p) }; $data = New-Object System.Windows.Forms.DataObject; $data.SetFileDropList($col); $ms = New-Object System.IO.MemoryStream; $ms.Write([byte[]](2,0,0,0),0,4); $data.SetData('Preferred DropEffect', $ms); [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)`
      : `${load}; Set-Clipboard -LiteralPath $paths`
    await runPowerShell(script)
  })
}

export async function readFilesFromClipboard(): Promise<ClipboardFiles> {
  if (mtpClip) {
    if (mtpClipMarked) {
      if (await clipboard.has(MTP_CLIP_FMT).catch(() => false)) return { paths: [...mtpClip.paths], cut: mtpClip.cut }
      mtpClip = null
      mtpClipMarked = false
    } else {
      const hasText = await clipboard
        .readText()
        .then((s) => s.length > 0)
        .catch(() => false)
      const osFiles = host.available() ? await host.call<ClipboardFiles>('clipRead', {}, 10_000).catch(() => ({ paths: [], cut: false })) : { paths: [], cut: false }
      if (!hasText && !osFiles.paths.length) return { paths: [...mtpClip.paths], cut: mtpClip.cut }
      mtpClip = null
      if (osFiles.paths.length) return osFiles
    }
  }
  if (host.available()) {
    try {
      return await host.call<ClipboardFiles>('clipRead', {}, 10_000)
    } catch (err) {
      if (!host.isHostFailure(err)) return { paths: [], cut: false }
    }
  }
  const script = `Add-Type -AssemblyName System.Windows.Forms; $d = [System.Windows.Forms.Clipboard]::GetDataObject(); if ($d -eq $null -or -not $d.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) { '{"paths":[],"cut":false}'; exit }; $files = @($d.GetData([System.Windows.Forms.DataFormats]::FileDrop)); $cut = $false; if ($d.GetDataPresent('Preferred DropEffect')) { $ms = $d.GetData('Preferred DropEffect'); if ($ms -ne $null) { $b = New-Object byte[] 4; [void]$ms.Read($b,0,4); $cut = ($b[0] -band 2) -ne 0 } }; @{ paths = $files; cut = $cut } | ConvertTo-Json -Compress`
  try {
    const out = await runPowerShell(script)
    const parsed = JSON.parse(out || '{"paths":[],"cut":false}')
    const paths = Array.isArray(parsed.paths) ? parsed.paths : parsed.paths ? [parsed.paths] : []
    return { paths, cut: !!parsed.cut }
  } catch {
    return { paths: [], cut: false }
  }
}

export function clearClipboard(): void {
  mtpClip = null
  clipboard.clear()
}

/** Electron 44+: writing the clipboard is asynchronous (it follows the W3C Clipboard API) */
export async function copyText(text: string): Promise<void> {
  await clipboard.writeText(text)
}

/** Resolve a `.lnk` shortcut (Windows only). */
export async function readShortcut(p: string): Promise<{ target: string; isDir: boolean } | null> {
  if (path.extname(p).toLowerCase() !== '.lnk') return null
  try {
    const link = shell.readShortcutLink(p)
    if (!link.target) return null
    const st = await fs.stat(link.target)
    return { target: link.target, isDir: st.isDirectory() }
  } catch {
    return null
  }
}
