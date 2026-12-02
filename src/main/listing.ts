import { promises as fs, Dirent, type Stats } from 'node:fs'
import path from 'node:path'
import { app, shell } from 'electron'
import { execFile } from 'node:child_process'
import type { CloudState, DirListing, DriveInfo, Entry, FolderPeek, QuickPlace, RecentFile } from '@shared/types'
import { t } from '@shared/i18n'
import * as host from './shellhost'
import { A_DIRECTORY, cloudState, extsOf, typeKey, type Row } from '@shared/rows'
import { entriesFromRows, joinPrefix, peekEntries, peekRows } from './rows'
import { POWERSHELL, system32 } from './winpaths'
import { NetDownError, netCall, noteDrives } from './netguard'

const HIDDEN_NAMES = new Set([
  '$recycle.bin',
  'system volume information',
  'desktop.ini',
  'thumbs.db',
  '$windows.~bt',
  '$windows.~ws',
  'recovery',
  'config.msi',
  'dumpstack.log.tmp',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys'
])

/** Before the attributes are known (Node fallback): only the OS's own files. A leading dot does not hide anything on
 *  Windows (Explorer shows .git / .env), so it does not here either. */
export function isHiddenName(name: string): boolean {
  return HIDDEN_NAMES.has(name.toLowerCase())
}

export async function entryFromDirent(dir: string, d: Dirent): Promise<Entry | null> {
  const full = path.join(dir, d.name)
  let isDir = d.isDirectory()
  const isLink = d.isSymbolicLink()
  let size = 0
  let mtime = 0
  let birthtime = 0
  try {
    const st = await fs.stat(full)
    isDir = st.isDirectory()
    size = isDir ? 0 : st.size
    mtime = st.mtimeMs
    birthtime = st.birthtimeMs
  } catch {
    // broken links, locked / over-long paths: keep what the dirent told us rather than hiding the entry
  }
  const ext = isDir ? '' : path.extname(d.name).toLowerCase()
  return { name: d.name, path: full, isDir, isLink, hidden: isHiddenName(d.name), size, mtime, birthtime, ext, attrs: '', attr: 0, system: false, cloud: 0 }
}

const A_HIDDEN = 0x2
const A_SYSTEM = 0x4

const ATTRIB_EXE = system32('attrib.exe')
// "A  SH        C:\dir\name": flag letters, whitespace, then a path starting with a drive or UNC prefix.
// The flag field's width differs between Windows versions, so anchor on the path instead of a column.
const ATTRIB_LINE = /^([A-Z ]*?)\s+((?:[A-Za-z]:\\|\\\\).*)$/

/** Windows attribute letters per name (lower-cased), via attrib.exe — invoked directly, never through cmd.exe,
 *  so folder names containing `&` `%` `^` can't be parsed as commands. */
function attrFlags(dir: string): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    const pattern = dir.endsWith('\\') ? dir + '*' : dir + '\\*'
    execFile(
      ATTRIB_EXE,
      ['/D', pattern],
      { timeout: 4000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        const out = new Map<string, string>()
        if (!err && stdout) {
          for (const line of stdout.split(/\r?\n/)) {
            const m = ATTRIB_LINE.exec(line)
            if (!m) continue
            const flags = m[1].replace(/\s+/g, '')
            const full = m[2].replace(/\s+$/, '')
            if (flags) out.set(path.basename(full).toLowerCase(), flags)
          }
        }
        resolve(out)
      }
    )
  })
}

/**
 * attrib.exe's letters don't include the recall attributes; O (offline) and U (unpinned: OneDrive may keep it in the
 * cloud only) count as online-only — the safe side: such a file is not read for a preview without asking.
 */
function cloudFromLetters(flags: string): CloudState {
  if (/[OU]/.test(flags)) return 1
  return flags.includes('P') ? 3 : 0
}

/**
 * Whether each path is online-only (1) or not (0), reading nothing but its attributes: for files outside the listing
 * (a Markdown document's pictures, the items of a label list). At most 2000; an answer that cannot be had counts as
 * online-only.
 */
export async function cloudStates(paths: string[]): Promise<CloudState[]> {
  const list = paths.slice(0, 2000)
  if (host.available()) {
    try {
      const at = await host.call<number[]>('attrs', { paths: list }, 15_000)
      return list.map((_, i) => (typeof at[i] === 'number' && at[i] >= 0 ? cloudState(at[i], 0) : 0))
    } catch (err) {
      if (!host.isHostFailure(err)) return list.map(() => 1)
    }
  }
  const byDir = new Map<string, Promise<Map<string, string>>>()
  return Promise.all(
    list.map(async (p) => {
      const dir = path.dirname(p)
      let flags = byDir.get(dir.toLowerCase())
      if (!flags) byDir.set(dir.toLowerCase(), (flags = attrFlags(dir)))
      const f = (await flags).get(path.basename(p).toLowerCase())
      return f ? cloudFromLetters(f) : 0
    })
  )
}

/** One entry from a full path and its attributes (Windows' index answers this way: no reparse tag). */
export function entryFromRow(full: string, attr: number, size: number, mtime: number, ctime: number): Entry {
  const e = entriesFromRows(path.dirname(full), [[path.basename(full), attr, size, mtime, ctime, 0]])[0]
  e.path = full
  return e
}

/** Type names already asked for (per key: @shared/rows typeKey); they never change while the app runs. */
const typeNameCache = new Map<string, string>()

export function typeNamesFor(entries: Entry[]): Promise<Record<string, string>> {
  return typeNamesForExts(new Set<string>(entries.map((e) => typeKey(e.isDir, e.name))))
}

export async function typeNamesForExts(exts: Set<string>): Promise<Record<string, string>> {
  const missing = [...exts].filter((x) => !typeNameCache.has(x))
  if (missing.length) {
    try {
      const r = await host.call<Record<string, string>>('typeNames', { exts: missing }, 10_000)
      for (const x of missing) typeNameCache.set(x, r[x] ?? '')
    } catch {
      /* the renderer falls back to "TXT ファイル" style labels */
    }
  }
  const out: Record<string, string> = {}
  for (const x of exts) {
    const n = typeNameCache.get(x)
    if (n) out[x] = n
  }
  return out
}

const errCode = (err: unknown): string | undefined => {
  const c = (err as { code?: unknown } | null)?.code
  return typeof c === 'string' && c ? c : undefined
}

export async function listDir(dir: string): Promise<DirListing> {
  if (host.available()) {
    try {
      const r = await host.call<{ entries: Row[] }>('list', { path: dir }, 60_000)
      const entries = entriesFromRows(dir, r.entries)
      return { path: dir, entries, types: await typeNamesFor(entries) }
    } catch (err) {
      if (!host.isHostFailure(err)) return { path: dir, entries: [], error: describeError(err), errorCode: errCode(err), denied: isDenied(err) }
      // the helper is gone: fall through to the Node implementation
    }
  }
  return listDirNode(dir)
}

/** Lightweight listing without `typeNamesFor` or `Entry` allocation when the helper is up (falls back to `listDirNode`). */
export async function listRaw(dir: string): Promise<DirListing> {
  if (host.available()) {
    try {
      const r = await host.call<{ entries: Row[] }>('list', { path: dir }, 60_000)
      return { path: dir, entries: [], rows: r.entries, prefix: joinPrefix(dir) }
    } catch (err) {
      if (!host.isHostFailure(err)) return { path: dir, entries: [], error: describeError(err), errorCode: errCode(err), denied: isDenied(err) }
    }
  }
  return listDirNode(dir)
}

/** A folder's listing for the page: the helper's rows as they are (the page makes the entries: @shared/rows). */
export async function listDirForPage(dir: string): Promise<DirListing> {
  if (host.available()) {
    try {
      const r = await host.call<{ entries: Row[] }>('list', { path: dir }, 60_000)
      return { path: dir, entries: [], rows: r.entries, prefix: joinPrefix(dir), types: await typeNamesForExts(extsOf(r.entries)) }
    } catch (err) {
      if (!host.isHostFailure(err)) return { path: dir, entries: [], error: describeError(err), errorCode: errCode(err), denied: isDenied(err) }
    }
  }
  return listDirNode(dir)
}

/** The preview's look into a folder (rows.ts peekRows): its first `max` items and the count. */
export async function peekDir(dir: string, max: number, showHidden: boolean): Promise<FolderPeek> {
  if (host.available()) {
    try {
      const r = await host.call<{ entries: Row[] }>('list', { path: dir }, 60_000)
      return { path: dir, ...peekRows(dir, r.entries, max, showHidden) }
    } catch (err) {
      if (!host.isHostFailure(err)) return { path: dir, entries: [], total: 0, error: describeError(err), errorCode: errCode(err), denied: isDenied(err) }
    }
  }
  const all = await listDirNode(dir)
  if (all.error) return { path: dir, entries: [], total: 0, error: all.error, errorCode: all.errorCode, denied: all.denied }
  return { path: dir, ...peekEntries(all.entries, max, showHidden) }
}

/** Folder names only (folder tree, path completion). */
/** The folders in `dir` (the tree, the breadcrumb's › menu). `showHidden`: hidden ones too, as the list shows them
 *  then — but never hidden + system ones (protected OS folders), as in Explorer. */
export async function listSubdirs(dir: string, showHidden = false): Promise<string[]> {
  if (host.available()) {
    try {
      const r = await host.call<{ entries: Row[] }>('list', { path: dir, dirsOnly: true }, 30_000)
      return r.entries.filter((e) => !(e[1] & A_HIDDEN) || (showHidden && !(e[1] & A_SYSTEM))).map((e) => e[0])
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
    }
  }
  const d = await fs.readdir(dir, { withFileTypes: true })
  return d.filter((x) => x.isDirectory() && !isHiddenName(x.name)).map((x) => x.name)
}

/** Fallback: readdir + stat per entry + attrib.exe for the hidden / system flags. */
async function listDirNode(dir: string): Promise<DirListing> {
  try {
    const flagsP = attrFlags(dir)
    const dirents = await fs.readdir(dir, { withFileTypes: true })
    const entries: Entry[] = []
    // stat in chunks so huge folders don't spawn tens of thousands of concurrent handles
    const CHUNK = 256
    for (let i = 0; i < dirents.length; i += CHUNK) {
      const part = await Promise.all(dirents.slice(i, i + CHUNK).map((d) => entryFromDirent(dir, d)))
      for (const e of part) if (e) entries.push(e)
    }
    const flags = await flagsP
    if (flags.size) {
      for (const e of entries) {
        const f = flags.get(e.name.toLowerCase())
        if (!f) continue
        e.attrs = ['R', 'H', 'S', 'A'].filter((c) => f.includes(c)).join('')
        if (f.includes('H')) e.hidden = true
        if (f.includes('H') && f.includes('S')) e.system = true
        e.cloud = cloudFromLetters(f)
      }
    }
    return { path: dir, entries }
  } catch (err) {
    return { path: dir, entries: [], error: describeError(err), errorCode: errCode(err), denied: isDenied(err) }
  }
}

/** A refusal (no permission, a share asking for a sign-in) rather than a missing folder. */
function isDenied(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code
  return code === 'EACCES' || code === 'EPERM'
}

/** The shell's own DE_* codes (SHFileOperation) said in words — "(0x78)" told nobody anything. */
function trashCode(code: string): string {
  switch (code.toLowerCase()) {
    case '0x78':
      return t('アクセスが拒否されました')
    case '0x79':
    case '0x81':
      return t('パスが長すぎます')
    case '0x7c':
      return t('名前が正しくありません')
    case '0x85':
      return t('ファイルが大きすぎます')
    default:
      return t('ごみ箱に移動できませんでした（{code}）', { code })
  }
}

export function describeError(err: unknown): string {
  const e = err as NodeJS.ErrnoException
  switch (e?.code) {
    case 'ENOENT':
      return t('パスが見つかりません')
    case 'EACCES':
    case 'EPERM':
      return t('アクセスが拒否されました')
    case 'EBUSY':
      return t('ファイルが使用中です')
    case 'EEXIST':
      return t('同じ名前が既に存在します')
    case 'ENOTEMPTY':
      return t('フォルダーが空ではありません')
    case 'EINVAL':
      return t('名前が正しくありません')
    case 'ENOTDIR':
      return t('フォルダーではありません')
    case 'EISDIR':
      return t('フォルダーです')
    case 'ENOSPC':
      return t('空き容量が足りません')
    case 'EXDEV':
      return t('ドライブをまたぐ操作に失敗しました')
    case 'ENOTREADY':
      return t('デバイスの準備ができていません')
    case 'ETIMEDOUT':
      return t('応答がありません（ネットワークや外付けドライブを確認してください）')
    // (the helper's names for Windows' 53 / 1203 and 67: a server not reached is not a missing folder — B3)
    case 'ENETPATH':
      return t('ネットワーク上の場所に接続できません（サーバーの電源・ネットワーク・VPN を確認してください）')
    case 'ENETNAME':
      return t('ネットワーク上の共有が見つかりません（共有の名前を確認してください）')
    case 'ETRASH':
      return trashCode(e?.message ?? '')
    case 'ECANCELED':
      return t('中止しました')
    default:
      return e?.message ?? String(err)
  }
}

/** Windows' own drive-type label (used when the drive has no volume name). */
function driveTypeLabel(type: number): string {
  switch (type) {
    case 2:
      return t('リムーバブル ディスク')
    case 4:
      return t('ネットワーク ドライブ')
    case 5:
      return t('CD ドライブ')
    case 6:
      return t('RAM ディスク')
    default:
      return t('ローカル ディスク')
  }
}

let driveCache: { at: number; drives: DriveInfo[] } | null = null
let driveEpoch = 0
let drivesInFlight: { epoch: number; promise: Promise<DriveInfo[]> } | null = null
/** drive root ("C:\") → GetDriveType (2 removable, 3 fixed, 4 network…), from the last listing */
const driveTypes = new Map<string, number>()

/** `p` is on a fixed disk: the kind whose recycle bin keeps what is deleted (a USB stick or a network share deletes
 *  outright). Not known (no helper): false. */
export async function isFixedDrive(p: string): Promise<boolean> {
  const m = /^([A-Za-z]):/.exec(p)
  if (!m) return false
  const root = m[1].toUpperCase() + ':\\'
  if (!driveTypes.has(root)) await listDrives().catch(() => undefined)
  if (driveTypes.get(root) !== 3) return false
  // the volume the path is on, asked of itself: a USB stick mounted into a folder on C: has no recycle bin, whatever
  // C: is — what "goes to the bin" there was deleted for good, without a word (R4)
  if (!host.available()) return true
  try {
    const dir = p.endsWith('\\') ? p : p + '\\'
    // (the answer is the number itself)
    return Number(await host.call<number>('volumeType', { path: dir }, 5000)) === 3
  } catch {
    return false
  }
}

/** A drive or portable device came or went: drop cached list, type map, and reject stale in-flight writes. */
export function forgetDrives(): void {
  driveEpoch++
  driveCache = null
  drivesInFlight = null
  driveTypes.clear()
}

async function fetchPortableDrives(): Promise<DriveInfo[]> {
  if (!host.available()) return []
  try {
    const raw = await host.call<Array<{ path: string; label: string; desc?: string; total: number; free: number; ready?: boolean }>>('mtpDevices', {}, 8_000)
    if (!Array.isArray(raw)) return []
    return raw.map((d) => ({
      path: d.path,
      label: d.label || t('ポータブル デバイス'),
      desc: d.desc || '',
      total: Number(d.total) || 0,
      free: Number(d.free) || 0,
      kind: 'portable' as const,
      ready: d.ready !== false
    }))
  } catch {
    return []
  }
}

async function queryDrives(epoch: number): Promise<DriveInfo[]> {
  let logical: DriveInfo[] | null = null
  const typesFound = new Map<string, number>()
  const portableP = fetchPortableDrives()

  if (host.available()) {
    try {
      const r = await host.call<
        Array<{ path: string; type: number; label: string; total: number; free: number; ready: boolean; locked?: boolean; show?: boolean }>
      >('drives', {}, 20_000)
      for (const d of r) typesFound.set(d.path.toUpperCase(), Number(d.type))
      // empty card readers / optical drives without media (show === false) are skipped; BitLocker-locked / RAW stay visible
      logical = r
        .filter((d) => d.show ?? (d.ready || d.type === 4 || d.locked))
        .map((d) => ({
          path: d.path,
          label: d.label || driveTypeLabel(d.type),
          total: d.total,
          free: d.free,
          type: Number(d.type),
          kind: 'drive' as const,
          ...(d.ready === false ? { ready: false } : {}),
          ...(d.locked ? { locked: true } : {})
        }))
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
    }
  }

  if (logical === null) {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
    const present = (
      await Promise.all(
        letters.map(async (l) => {
          const p = `${l}:\\`
          try {
            await fs.access(p)
            return p
          } catch {
            return null
          }
        })
      )
    ).filter((p): p is string => !!p)

    const info = new Map<string, { label: string; total: number; free: number; type: number }>()
    try {
      const json = await runPowerShell(
        "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,Size,FreeSpace,DriveType | ConvertTo-Json -Compress"
      )
      const parsed = JSON.parse(json || '[]')
      const arr = Array.isArray(parsed) ? parsed : [parsed]
      for (const d of arr) {
        info.set(`${d.DeviceID}\\`, {
          label: d.VolumeName || driveTypeLabel(Number(d.DriveType)),
          total: Number(d.Size) || 0,
          free: Number(d.FreeSpace) || 0,
          type: Number(d.DriveType) || 0
        })
      }
    } catch {
      // labels are optional
    }
    logical = present.map((p) => {
      const i = info.get(p)
      return {
        path: p,
        label: i?.label || t('ローカル ディスク'),
        total: i?.total ?? 0,
        free: i?.free ?? 0,
        kind: 'drive' as const,
        ...(i?.type ? { type: i.type } : {})
      }
    })
    for (const d of logical) if (d.type) typesFound.set(d.path.toUpperCase(), d.type)
  }

  const portable = await portableP
  const drives: DriveInfo[] = [...logical, ...portable]

  // Only commit to caches when no forgetDrives() invalidated this epoch while the probe was in flight
  if (epoch === driveEpoch) {
    driveTypes.clear()
    for (const [k, v] of typesFound) driveTypes.set(k, v)
    noteDrives(drives)
    driveCache = { at: Date.now(), drives }
  }
  return drives
}

export async function listDrives(): Promise<DriveInfo[]> {
  if (driveCache && Date.now() - driveCache.at < 15_000) return driveCache.drives
  if (drivesInFlight && drivesInFlight.epoch === driveEpoch) return drivesInFlight.promise
  const epoch = driveEpoch
  const p = queryDrives(epoch).finally(() => {
    if (drivesInFlight?.promise === p) drivesInFlight = null
  })
  drivesInFlight = { epoch, promise: p }
  return p
}

/** Run a PowerShell snippet. Any error record (not only a non-zero exit) rejects with its message. */
export function runPowerShell(script: string, timeout = 10_000): Promise<string> {
  // PowerShell 5.1 writes stdout in the OEM code page (cp932 here); force UTF-8 so Japanese names survive
  const wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop'; try { ${script} } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`
  return new Promise((resolve, reject) => {
    execFile(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', wrapped],
      { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(String(stderr).trim() || err.message))
        else resolve(stdout.trim())
      }
    )
  })
}

/** Short TTL cache + in-flight dedup so both Home panes at startup share one Recent scan. */
let recentCache: { at: number; limit: number; items: RecentFile[] } | null = null
let recentInFlight: { limit: number; promise: Promise<RecentFile[]> } | null = null
const RECENT_TTL = 5000

/**
 * Files opened recently, from the shell's Recent folder (`%APPDATA%\Microsoft\Windows\Recent\*.lnk`).
 * Shortcut targets that no longer exist are dropped; sorted by the shortcut's time, newest first.
 */
export async function recentFiles(limit: number): Promise<RecentFile[]> {
  if (recentCache && Date.now() - recentCache.at < RECENT_TTL && recentCache.limit >= limit) {
    return recentCache.items.slice(0, limit)
  }
  if (recentInFlight && recentInFlight.limit >= limit) {
    return (await recentInFlight.promise).slice(0, limit)
  }
  const p = scanRecentFiles(limit)
    .then((items) => {
      recentCache = { at: Date.now(), limit, items }
      return items
    })
    .finally(() => {
      if (recentInFlight?.promise === p) recentInFlight = null
    })
  recentInFlight = { limit, promise: p }
  return p
}

async function scanRecentFiles(limit: number): Promise<RecentFile[]> {
  const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Recent')
  let ordered: Array<{ name: string; at: number }> = []
  let listed = false
  if (host.available()) {
    try {
      const r = await host.call<{ entries: Row[] }>('list', { path: dir }, 10_000)
      ordered = r.entries
        .filter((row) => !(row[1] & A_DIRECTORY) && row[0].toLowerCase().endsWith('.lnk'))
        .map((row) => ({ name: row[0], at: row[3] }))
        .sort((a, b) => b.at - a.at)
      listed = true
    } catch {
      /* fallback below */
    }
  }
  if (!listed) {
    let names: string[]
    try {
      names = (await fs.readdir(dir)).filter((n) => n.toLowerCase().endsWith('.lnk'))
    } catch {
      return []
    }
    const stamped: Array<{ name: string; at: number }> = []
    let idx = 0
    const statWorker = async (): Promise<void> => {
      while (idx < names.length) {
        const n = names[idx++]
        try {
          const st = await fs.stat(path.join(dir, n))
          stamped.push({ name: n, at: st.mtimeMs })
        } catch {
          /* disappeared */
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(16, names.length) }, statWorker))
    ordered = stamped.sort((a, b) => b.at - a.at)
  }
  const out: RecentFile[] = []
  const seen = new Set<string>()
  // a mapped network drive that is not connected takes ~20 s to fail each stat: 1.5 s per drive, then its other items
  // are left out of this listing (the home page waited for every one of them in turn)
  const slow = new Set<string>()
  for (const s of ordered) {
    if (out.length >= limit) break
    let target: string
    try {
      target = shell.readShortcutLink(path.join(dir, s.name)).target
    } catch {
      continue
    }
    if (!target || !/^[A-Za-z]:\\/.test(target) || seen.has(target.toLowerCase())) continue
    const drive = target.slice(0, 2).toLowerCase()
    if (slow.has(drive)) continue
    const st = await statWithin(target, 1500)
    if (st === 'slow') {
      slow.add(drive)
      continue
    }
    if (!st) continue // target gone
    seen.add(target.toLowerCase())
    const isDir = st.isDirectory()
    out.push({ name: path.basename(target), path: target, isDir, at: s.at, ext: isDir ? '' : path.extname(target).toLowerCase() })
  }
  return out
}

/** `fs.stat` that gives up after `ms` ('slow'); null when the item is not there. A mapped drive goes through netCall:
 *  one that stopped answering was asked again at every drawing of the home page, each stat holding a thread (R5). */
function statWithin(p: string, ms: number): Promise<Stats | null | 'slow'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('slow'), ms)
    netCall(p, () => fs.stat(p)).then(
      (st) => (clearTimeout(timer), resolve(st)),
      (err: unknown) => (clearTimeout(timer), resolve(err instanceof NetDownError ? 'slow' : null))
    )
  })
}

export function quickPlaces(): QuickPlace[] {
  const get = (k: Parameters<typeof app.getPath>[0]): string | null => {
    try {
      return app.getPath(k)
    } catch {
      return null
    }
  }
  const items: Array<[QuickPlace['kind'], string, string | null]> = [
    ['home', t('ホーム'), get('home')],
    ['desktop', t('デスクトップ'), get('desktop')],
    ['documents', t('ドキュメント'), get('documents')],
    ['downloads', t('ダウンロード'), get('downloads')],
    ['pictures', t('ピクチャ'), get('pictures')],
    ['music', t('ミュージック'), get('music')],
    ['videos', t('ビデオ'), get('videos')]
  ]
  return items.filter(([, , p]) => !!p).map(([kind, name, p]) => ({ kind, name, path: p! }))
}
