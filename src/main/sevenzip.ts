// Archives other than zip (7z, rar, tar and its compressed forms, cab, iso, lzh…) through 7-Zip compiled to
// WebAssembly (7z-wasm, LGPL + unRAR restriction). zip stays on yauzl (archive.ts): its code-page guessing for names
// written by Japanese Windows is ours. 7zz.umd.js / 7zz.wasm ship as separate files in resources\7z (the LGPL lets
// the user replace them), and run in a worker per job (sevenzip-worker.ts, which also guards the destination).
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { app, WebContents } from 'electron'
import type { ArchiveEntry, ArchiveListing, OpProgress } from '@shared/types'
import { t } from '@shared/i18n'
import { diskName, isMacJunk, safeName, STREAM_EXTS } from '@shared/archives'
import { itemParts } from './archivetree'
import { describeError } from './listing'
import { clean, damagedItem, failure, notAnArchive, onlyDamagedOrSymlink, onlyRefusedSymlinks, parseList, passwordState, skippedInputs, type Item } from './sevenzip-text'
export { damagedItem }
import { registerJob, replaceFile, sweepLeftovers } from './fsops'
import { forgetPassword, passwordFor, stampOf } from './passwords'
import { system32 } from './winpaths'
import { noteProgress } from './taskbar'
import { markFromInternet, zoneOf } from './zone'
import workerPath from './sevenzip-worker?modulePath'

/** 設定 → 操作 → Mac の付属ファイルを除く (the page sends it; archivefs.ts reads it too) */
export const archiveOptions = { mac: true }

function moduleDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, '7z') : path.join(app.getAppPath(), 'node_modules', '7z-wasm')
}

interface Result {
  rc?: number
  cancelled?: boolean
  overflow?: boolean
  out: string[]
  err: string[]
  done?: number
  /** files it was still writing when it stopped (incomplete) */
  partial?: string[]
  /** the items it wrote, as the archive names them */
  extracted?: string[]
  /** the real paths of every file it opened for writing (under the destination) */
  written?: string[]
  /** a listing with `maxItems`: every item counted, only the first ones in `out` */
  summary?: { count: number; size: number; tops: string[] }
  /** making a 7z: the links and junctions among the items that were left out */
  hidden?: string[]
  /** a password check (test with `probe`): nothing in the archive needs a password, nothing was tried */
  untested?: boolean
}

/** 7-Zip could not read it; `notArchive`: not an archive of any kind it knows (as opposed to a damaged one);
 *  `password`: it asked for a password it was not given, or the one it was given does not open it. */
export class ArchiveError extends Error {
  constructor(
    message: string,
    readonly notArchive: boolean,
    readonly password?: 'needed' | 'wrong'
  ) {
    super(message)
  }
}

/** What making a 7z reports on the way: files done, the one being read, bytes read of all there are. */
export interface AddProgress {
  bytes?: number
  totalBytes?: number
  totalFiles?: number
}

export interface Run {
  result: Promise<Result>
  cancel(): void
  forceStop(): Promise<void>
}

function run(job: Record<string, unknown>, onProgress?: (done: number, current: string, more: AddProgress) => void): Run {
  const cancelBuf = new SharedArrayBuffer(4)
  const flag = new Int32Array(cancelBuf)
  const w = new Worker(workerPath, { workerData: { ...job, moduleDir: moduleDir(), cancel: cancelBuf } })
  let killTimer: ReturnType<typeof setTimeout> | null = null
  const result = new Promise<Result>((resolve) => {
    let settled = false
    const settle = (r: Result): void => {
      if (settled) return
      settled = true
      if (killTimer) clearTimeout(killTimer)
      resolve(r)
    }
    w.on('message', (m: { type: string; done?: number; current?: string } & Result & AddProgress) => {
      if (m.type === 'progress') onProgress?.(m.done ?? 0, m.current ?? '', { bytes: m.bytes, totalBytes: m.totalBytes, totalFiles: m.totalFiles })
      else if (m.type === 'done') settle(m)
    })
    w.on('error', (err) => settle({ rc: 2, out: [], err: [describeError(err)] }))
    w.on('exit', (code) => settle(Atomics.load(flag, 0) ? { cancelled: true, out: [], err: [] } : { rc: 2, out: [], err: [`7-Zip exited (${code})`] }))
  })
  return {
    result,
    cancel: () => {
      Atomics.store(flag, 0, 1)
      // it stops at its next read / write (they come constantly while it works). One that does neither for this long
      // is stuck: end it outright (the last resort — handles it had open stay open until the app quits)
      killTimer ??= setTimeout(() => void w.terminate(), 15_000)
    },
    forceStop: async () => {
      Atomics.store(flag, 0, 1)
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
      await w.terminate().catch(() => undefined)
    }
  }
}

const unsafe = (p: string): boolean => p.replace(/\\/g, '/').split('/').includes('..')
/** A real path from the worker, to compare: NODEFS joins a file to its folder with "/", the paths put together here
 *  with "\" — the half-written files (partial) never matched the written ones and were counted as finished (R5) */
const pathKey = (p: string): string => path.normalize(p).toLowerCase()

/** where an item lands: its name as the worker writes it (safeName per part, put together when `nfc`) under `dir` */
const landing = (dir: string, item: string, nfc = false): string =>
  path.join(dir, ...item.split('/').filter((s) => s && s !== '.').map((s) => safeName(diskName(s, nfc))))

/** At most this many items are listed whole for extracting or checking a password: each one's lines are held (in the
 *  worker, then here), and a small archive can name millions of items (7z keeps its headers compressed). */
const LIST_MAX = 1_000_000

/** The archive's items; null when the listing was cancelled. `track` gets the run (its cancel stops it). Throws for
 *  one of more than LIST_MAX items. */
async function listItems(archive: string, track?: (r: Run) => void, password?: string): Promise<Item[] | null> {
  const r = await listRun(archive, LIST_MAX, track, password, true)
  if (!r) return null
  if (r.overflow || (r.summary?.count ?? 0) > LIST_MAX) throw new ArchiveError(t('項目が多すぎるため扱えません（{n} 項目まで）', { n: LIST_MAX.toLocaleString() }), false)
  return parseList(r.out)
}

/** Free space left on the drive below which a compressed tarball's outer layer stops being taken off (keepRoom).
 *  Development runs only: EXPLOREME_KEEP_FREE (bytes) sets it, to see the stop without filling a drive. */
export const KEEP_FREE = !app.isPackaged && Number(process.env['EXPLOREME_KEEP_FREE']) > 0 ? Number(process.env['EXPLOREME_KEEP_FREE']) : 1024 ** 3

/**
 * Watch `dir`'s drive while `r` takes a compressed tarball's outer layer off: a few bytes of xz or bzip2 can stand for
 * terabytes (and a gzip's own size field is the size modulo 4 GB), so nothing says beforehand how much comes out. `r`
 * is stopped once less than 1 GB is left there; `full()` says whether that is why it ended.
 */
function keepRoom(dir: string, r: Run): { full: () => boolean; stop: () => void } {
  let full = false
  let asking = false // (one question at a time: a drive on a server may be slow to answer)
  const check = async (): Promise<void> => {
    if (asking || full) return
    asking = true
    const st = await fs.statfs(dir).catch(() => null)
    asking = false
    if (st && st.bavail * st.bsize < KEEP_FREE) {
      full = true
      r.cancel()
    }
  }
  void check()
  const timer = setInterval(() => void check(), 500)
  return { full: () => full, stop: () => clearInterval(timer) }
}
const tooBigToUnwrap = (): string => t('ドライブの空きが残り 1 GB を切ったため中止しました（中身が大きすぎる書庫です）')

/** `l -slt`, the first `maxItems` in full (all of them when undefined) and a count of the rest; null when cancelled. */
async function listRun(
  archive: string,
  maxItems: number | undefined,
  track?: (r: Run) => void,
  password?: string,
  abortOnOverflow = false
): Promise<Result | null> {
  const run1 = run({
    op: 'list',
    archive,
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(abortOnOverflow ? { abortOnOverflow: true } : {}),
    ...(password ? { password } : {})
  })
  track?.(run1)
  const r = await run1.result
  if (r.cancelled) return null
  if (r.rc !== 0 && r.rc !== 1) throw new ArchiveError(hidePassword(failure(r), password), notAnArchive(r), passwordState(r) ?? undefined)
  return r
}

/** Names at the top of the archive and the number of items (the same answer listZip gives). */
export async function list7z(archive: string): Promise<{ names: string[]; count: number }> {
  const r = await listRun(archive, 0, undefined, await keptPassword(archive))
  return { names: r?.summary?.tops ?? [], count: r?.summary?.count ?? 0 }
}

/** A message made of 7-Zip's lines, as the user is shown it: without the password, should it ever be in one. Only
 *  here — the lines themselves are read as they are (the worker masked them all, and a name like the password broke
 *  the listing). */
const hidePassword = (s: string, password: string | undefined): string => (password && password.length >= 4 ? s.split(password).join('***') : s)

/** The password kept for the archive (passwords.ts), if any. */
async function keptPassword(archive: string): Promise<string | undefined> {
  try {
    return passwordFor(archive, await stampOf(archive))
  } catch {
    return undefined
  }
}

/** The items for the preview: the first `max`, and the totals; null when cancelled (`track` gets the run). An archive
 *  whose names are encrypted too (and no password kept for it) comes back empty with `locked`. */
export async function entries7z(archive: string, max: number, track?: (r: Run) => void): Promise<ArchiveListing | null> {
  let r: Result | null
  try {
    r = await listRun(archive, max, track, await keptPassword(archive))
  } catch (err) {
    if (err instanceof ArchiveError && err.password) return { entries: [], count: 0, totalSize: 0, truncated: false, locked: true }
    throw err
  }
  if (!r) return null
  const entries: ArchiveEntry[] = parseList(r.out)
    .slice(0, max)
    .map((i) => ({
      path: i.path.replace(/\\/g, '/'),
      isDir: i.isDir,
      size: i.size,
      packed: i.packed,
      mtime: i.mtime,
      encrypted: i.encrypted
    }))
  const count = r.summary?.count ?? entries.length
  return { entries, count, totalSize: r.summary?.size ?? 0, truncated: count > entries.length }
}

// ---- 書庫をフォルダーのように (archivefs.ts) ----

/** The items of an archive, the first `max` of them, and how many there are in all; null when cancelled. Throws an
 *  ArchiveError with `password` when the names are encrypted too and `password` is missing or wrong. */
export async function list7zItems(
  archive: string,
  max: number,
  track?: (r: Run) => void,
  password?: string
): Promise<{ items: Item[]; count: number; overflow: boolean } | null> {
  const r = await listRun(archive, max, track, password, true)
  if (!r) return null
  const items = parseList(r.out).slice(0, max)
  return { items, count: r.summary?.count ?? items.length, overflow: !!r.overflow }
}

/**
 * Whether `password` opens `archive` (7-Zip's formats). Names encrypted too: listing with it tells. Otherwise one item
 * is tested: the smallest of those a solid block starts with (one in the middle of a block would have everything before
 * it decoded first; the worker picks it, probe.ts) — and an answer that takes more than 5 seconds counts as right (a
 * wrong password fails at once: the decoder meets garbage; extracting reports it item by item should it slip through).
 * True / false, or throws when the archive cannot be read at all.
 */
export async function check7zPassword(archive: string, password: string): Promise<boolean> {
  let items: Item[] | null
  try {
    items = await listItems(archive)
  } catch (err) {
    if (!(err instanceof ArchiveError) || !err.password) throw err
    // the names are encrypted too: a listing with the password opens it, or does not
    try {
      return !!(await listItems(archive, undefined, password))
    } catch (e) {
      if (e instanceof ArchiveError && e.password) return false
      throw e
    }
  }
  const test = run({ op: 'test', archive, probe: items ?? [], password })
  const timer = setTimeout(() => test.cancel(), 5000)
  const r = await test.result
  clearTimeout(timer)
  if (r.cancelled) return true
  if (r.untested) return true // nothing in it needs one
  if (passwordState(r)) return false
  if (r.rc === 0 || r.rc === 1) return true
  throw new ArchiveError(hidePassword(failure(r), password), notAnArchive(r))
}

/** A compressed tarball's outer layer taken off (x.tar.gz → `into`\x.tar): the .tar's path, or null when cancelled.
 *  `inner` is the one item the outer layer lists. */
export async function unwrapStream(archive: string, inner: string, into: string, track?: (r: Run) => void): Promise<string | null> {
  const r1 = run({ op: 'extract', archive, dest: into, overwrite: true })
  track?.(r1)
  const room = keepRoom(into, r1)
  const r = await r1.result
  room.stop()
  if (room.full()) throw new ArchiveError(tooBigToUnwrap(), false)
  if (r.cancelled) return null
  if (r.rc !== 0) throw new ArchiveError(failure(r), notAnArchive(r))
  return landing(into, inner)
}

/** Whether 7-Zip could not read the file as an archive of any kind it knows (rather than a damaged one). */
export function isNotArchive(err: unknown): boolean {
  return err instanceof ArchiveError && err.notArchive
}

/**
 * Take the items named in `include` (archive paths as the listing printed them) out of `archive` into `dest`, a folder
 * of its own. The real paths of the files finished (Windows-safe names, as the worker wrote them) and the per-item
 * errors; null when cancelled. Throws when 7-Zip failed as a whole.
 */
export async function extract7zItems(
  archive: string,
  dest: string,
  include: string[],
  onProgress: (done: number, current: string) => void,
  track?: (r: Run) => void,
  exclude: string[] = [],
  password?: string
): Promise<{ written: string[]; errors: string[] } | null> {
  // (the exclusion list takes wildcards: a name with * or ? would match others too — left to the worker's guard)
  const r1 = run(
    {
      op: 'extract',
      archive,
      dest,
      overwrite: false,
      include,
      exclude: exclude.filter((p) => !/[*?]/.test(p)),
      nfc: archiveOptions.mac,
      ...(password ? { password } : {})
    },
    onProgress
  )
  track?.(r1)
  const r = await r1.result
  const partial = new Set((r.partial ?? []).map(pathKey))
  for (const p of r.partial ?? []) await fs.rm(p, { force: true }).catch(() => undefined)
  if (r.cancelled) return null
  const written = (r.written ?? []).filter((p) => !partial.has(pathKey(p)))
  const errors = r.err
    .map(clean)
    .filter((l) => /^ERROR:\s*\S/.test(l) && !/^ERROR: Cannot create symbolic link\b/.test(l))
    .map((l) => l.replace(/^ERROR:\s*/, ''))
  // errors that each name an item (a CRC or data error, a wrong password for it) or refused symlinks: the others came
  // out — the caller leaves those out and says which. Anything else (System ERROR, Open ERROR, worker crash, empty
  // stderr) is a whole-archive failure and must throw
  if (r.rc !== 0 && r.rc !== 1 && !onlyDamagedOrSymlink(r.err))
    throw new Error(hidePassword(failure(r), password))
  return { written, errors }
}

type Send = (p: Partial<OpProgress>) => void
function sender(id: string, wc: WebContents): Send {
  return (p) => {
    const msg: OpProgress = { id, done: 0, total: 0, current: '', finished: false, ...p }
    noteProgress(msg) // (the taskbar button too)
    if (!wc.isDestroyed()) wc.send('fs:progress', msg)
  }
}

export interface Pack7zJob {
  /** the items, each with the name it gets at the top of the archive (two of one name from different folders: the
   *  second is "name (2)") */
  inputs: Array<{ real: string; top: string }>
  /** where the archive goes: a name reserved already (an empty file there, replaced at the end) */
  out: string
  /** -mx: 1 fast, 5 normal, 9 best */
  level: number
  password?: string
  /** with a password: the names are encrypted too (nobody sees what is inside without it) */
  encryptNames?: boolean
}

/**
 * Make a 7z (7-Zip's own format, LZMA2; AES-256 with a password). It is written into a hidden folder beside `out` and
 * moved onto it at the end: a half-made archive never stands under the real name. 7-Zip carries on past a file it cannot
 * read (in use, no permission) — each is named in `notes`, like the links and junctions it was not shown.
 */
export function pack7z(
  job: Pack7zJob,
  onProgress: (p: { done: number; total: number; current: string; bytes: number; totalBytes: number }) => void
): { result: Promise<{ notes: string[] } | { cancelled: true } | { error: string }>; cancel(): void } {
  let r1: Run | null = null
  let stopped = false
  const result = (async (): Promise<{ notes: string[] } | { cancelled: true } | { error: string }> => {
    const tmp = await tempFolder(path.dirname(job.out))
    try {
      if (stopped) return { cancelled: true }
      const name = path.basename(job.out)
      r1 = run(
        {
          op: 'add',
          archive: '',
          inputs: job.inputs,
          outDir: tmp,
          outName: name,
          level: job.level,
          ...(job.password ? { password: job.password, encryptNames: !!job.encryptNames } : {})
        },
        (done, current, more) => onProgress({ done, total: more.totalFiles ?? 0, current, bytes: more.bytes ?? 0, totalBytes: more.totalBytes ?? 0 })
      )
      if (stopped) r1.cancel()
      const r = await r1.result
      if (r.cancelled || stopped) return { cancelled: true }
      const notes = (r.hidden ?? []).map((p) => t('{name}: シンボリック リンク／ジャンクションは含めません', { name: p }))
      // a file it could not read (in use, no permission): 7-Zip went on without it
      for (const s of skippedInputs(r.err)) notes.push(t('{name}: 読み取れなかったため含めていません（{reason}）', { name: s.name, reason: s.reason }))
      if (r.rc !== 0 && r.rc !== 1) return { error: hidePassword(failure(r), job.password) }
      await fs.rename(path.join(tmp, name), job.out)
      return { notes }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    }
  })()
  return {
    result,
    cancel: () => {
      stopped = true
      r1?.cancel()
    }
  }
}

/**
 * The finished files of an extraction staged in `staging`, put in their places under `dest`: a file already there is
 * replaced only now (replaceFile), a folder of that name is left alone. Folders of the archive that hold nothing come
 * along too.
 */
async function moveInto(staging: string, dest: string, files: string[], notes: string[], damaged: Set<string>): Promise<void> {
  for (const f of files) {
    const rel = path.relative(staging, f)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
    const target = path.join(dest, rel)
    try {
      await fs.mkdir(path.dirname(target), { recursive: true })
      const there = await fs.lstat(target).catch(() => null)
      if (there?.isDirectory()) {
        notes.push(t('{name}: 同じ名前のフォルダーがあるため展開しません', { name: rel }))
        continue
      }
      // what 7-Zip found damaged does not take the place of the file there (the staging's whole point: a failure keeps
      // the old file). Where nothing was, it comes as a plain extraction leaves it — named in the notes (R4)
      // (the worker's paths join the file to its folder with "/": compared as Windows writes them)
      if (there && damaged.has(path.normalize(f).toLowerCase())) {
        notes.push(t('{name}: 中身が壊れているため、既にあるファイルを残しました', { name: rel }))
        continue
      }
      if (there) await replaceFile(f, target)
      else await fs.rename(f, target)
    } catch (err) {
      notes.push(`${rel}: ${describeError(err)}`)
    }
  }
  const dirs = async (d: string): Promise<void> => {
    for (const k of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (!k.isDirectory()) continue
      const abs = path.join(d, k.name)
      await fs.mkdir(path.join(dest, path.relative(staging, abs)), { recursive: true }).catch(() => undefined)
      await dirs(abs)
    }
  }
  await dirs(staging)
}

/**
 * A folder for the unwrapped .tar and for staging, inside the destination (hidden): what is moved on from it is a
 * rename, and it has the destination's permissions already — moved in from %TEMP% a file keeps %TEMP%'s (only its
 * owner may read it), which in a shared folder locks the others out.
 */
export async function tempFolder(destDir: string): Promise<string> {
  await sweepLeftovers(destDir)
  const dir = await fs.mkdtemp(path.join(destDir, '~exploreme-'))
  await new Promise<void>((resolve) => execFile(system32('attrib.exe'), ['+h', dir], { windowsHide: true, timeout: 3000 }, () => resolve()))
  return dir
}

/**
 * Extract `archive` into `destDir` (created). Items that would land outside it ("..") and links are left out and
 * named in the report, as for zip; names Windows cannot hold are changed and named. `overwrite` false keeps what
 * exists. A downloaded archive passes its mark on (Mark of the Web), as Explorer's extraction does: SmartScreen and
 * Office's Protected View still see where the contents came from.
 *
 * Password-protected items need the password kept for the archive (passwords.ts): without one, nothing is written —
 * not even the folder — and the answer says `needPassword` (the page asks for it, then starts over). A Mac's leftovers
 * (__MACOSX, .DS_Store, ._name) are left out and counted, and its decomposed names put together (設定, on by default).
 */
export async function extract7z(req: { id: string; zip: string; destDir: string; overwrite: boolean }, wc: WebContents): Promise<void> {
  const send = sender(req.id, wc)
  let current: Run | null = null
  let cancelled = false
  const unregister = registerJob(
    req.id,
    () => {
      cancelled = true
      current?.cancel()
    },
    true
  )
  const track = (r: Run): void => {
    current = r
    if (cancelled) r.cancel() // asked while it was being started
  }
  const notes: string[] = []
  let total = 0
  let tmp: string | null = null
  let stagingDir: string | null = null
  const mac = archiveOptions.mac
  const steps = async (): Promise<Partial<OpProgress>> => {
    send({ current: t('書庫を読んでいます…') })
    const zone = await zoneOf(req.zip)
    let archive = req.zip
    const password = await keptPassword(req.zip)
    let items: Item[] | null
    try {
      items = await listItems(archive, track, password)
    } catch (err) {
      // the names are encrypted too: nothing can be done without the password (or the one kept does not open it)
      if (!(err instanceof ArchiveError) || !err.password) throw err
      if (err.password === 'wrong') forgetPassword(req.zip)
      return { needPassword: req.zip }
    }
    if (!items || cancelled) return { cancelled: true }
    if (!password && items.some((i) => i.encrypted && !i.isDir && !unsafe(i.path) && !i.link)) return { needPassword: req.zip }
    // a compressed tarball (.tar.gz, .tgz, .tar.xz…): 7-Zip opens one layer at a time, and the first holds only the
    // .tar. Unwrap it into a temporary folder, then extract the tar — its items are the ones to check
    const outer = path.extname(req.zip).toLowerCase()
    if (STREAM_EXTS.has(outer) && items.length === 1 && !items[0].isDir && /\.tar$/i.test(items[0].path) && !unsafe(items[0].path)) {
      await fs.mkdir(req.destDir, { recursive: true })
      tmp = await tempFolder(req.destDir)
      if (cancelled) return { cancelled: true }
      send({ current: items[0].path })
      const unwrap = run({ op: 'extract', archive, dest: tmp, overwrite: true })
      track(unwrap)
      const room = keepRoom(tmp, unwrap)
      const r = await unwrap.result
      room.stop()
      if (room.full()) return { error: tooBigToUnwrap() }
      if (r.cancelled || cancelled) return { cancelled: true }
      if (r.rc !== 0) return { error: failure(r) }
      const tar = landing(tmp, items[0].path)
      let inner: Item[] | null
      try {
        inner = await listItems(tar, track)
      } catch (err) {
        // a damaged tar is an error to report, not a finished extraction of one odd file
        if (!(err instanceof ArchiveError) || !err.notArchive) throw err
        // named .tar but not one: what the user gets is the file itself
        const to = landing(req.destDir, items[0].path.split('/').pop()!)
        await fs.rename(tar, to).catch(() => fs.copyFile(tar, to, 1))
        await markFromInternet(zone, [to])
        total = 1
        return { done: 1 }
      }
      if (!inner || cancelled) return { cancelled: true }
      archive = tar
      items = inner
    }
    const exclude = new Set<string>()
    let junk = 0
    for (const it of items) {
      const parts = mac ? itemParts(it.path, true) : null
      if (unsafe(it.path)) notes.push(t('{name}: 展開先の外を指しているため展開しません', { name: it.path }))
      else if (it.link) notes.push(t('{name}: シンボリック リンクは展開しません', { name: it.path }))
      else if (parts && isMacJunk(parts, it.isDir)) {
        if (!it.isDir) junk++
      } else {
        // (a leading "/" and "." parts are dropped by 7-Zip itself)
        const parts = it.path.split('/').filter((p) => p && p !== '.')
        if (parts.some((p) => p !== safeName(p)))
          notes.push(t('{name}: Windows で使えない文字を含むため「{safe}」として展開しました', { name: it.path, safe: parts.map(safeName).join('\\') }))
        continue
      }
      exclude.add(it.path)
    }
    // an item pointing outside ("..") whose name the exclusion list cannot hold (a * or ?: it takes wildcards) would be
    // written after all, under a name 7-Zip makes of it ("a*/../x.exe" → a_\x.exe): names like that are made to trick
    // an extractor — the whole archive is refused
    const loose = items.find((i) => unsafe(i.path) && /[*?]/.test(i.path))
    if (loose) return { error: t('安全に展開できない名前の項目が含まれているため、展開しません: {name}', { name: loose.path }) }
    // "Foo.txt" and "foo.txt" (an archive made on Linux), or two names that become the same once made Windows-safe:
    // Windows can hold one of them. The first stays; the others are left out and named rather than silently lost
    // (or, extracting over what exists, silently written over the first)
    const landed = new Map<string, string>()
    for (const it of items) {
      if (it.isDir || exclude.has(it.path)) continue
      const key = landing(req.destDir, it.path, mac).toLowerCase()
      const first = landed.get(key)
      if (first === undefined) landed.set(key, it.path)
      else {
        notes.push(t('{name}: 「{first}」と同じ名前になるため展開しません（Windows では大文字と小文字を区別しません）', { name: it.path, first }))
        exclude.add(it.path)
      }
    }
    // names in a legacy code page (Shift_JIS in an old tar / lzh / rar): this build of 7-Zip reads them as UTF-8 and
    // what comes out cannot be turned back (-mcp has no effect). Say so rather than leave odd names unexplained
    // eslint-disable-next-line no-misleading-character-class
    // (lone surrogates, U+FFFD, and code points in planes nothing is assigned to or only private use)
    const garbled = items.filter((i) => /[\uD800-\uDFFF�]|[\u{40000}-\u{DFFFF}\u{F0000}-\u{10FFFF}]/u.test(i.path)).length
    if (garbled) notes.push(t('名前の文字コードを読み取れない項目が {n} 件あります（古い日本語の書庫など）。名前が正しく展開されていない可能性があります', { n: garbled }))
    const files = items.filter((i) => !i.isDir && !exclude.has(i.path))
    total = files.length
    if (!files.length && exclude.size && !junk) return { error: t('展開できる項目がありませんでした') }
    await fs.mkdir(req.destDir, { recursive: true })
    if (cancelled) return { cancelled: true }
    // extracting over what is there: into a folder of its own first (on the same drive), then each finished file is
    // swapped in (replaceFile). 7-Zip's own overwrite (-aoa) empties the old file before it writes the new one:
    // stopped half-way (中止, a damaged archive, a full disk), neither the old nor the new one was left
    const staging = req.overwrite ? await tempFolder(req.destDir) : null
    stagingDir = staging
    // the exclusion list takes wildcards: a name with * or ? would match others too. Those are left to the worker's
    // guard (a link is never created, nothing lands outside the destination)
    const list = [...exclude].filter((p) => !/[*?]/.test(p))
    const into = staging ?? req.destDir
    const extract = run(
      { op: 'extract', archive, dest: into, overwrite: req.overwrite, exclude: list, nfc: mac, ...(password ? { password } : {}) },
      (done, name) => send({ done: Math.min(done, total), total, current: name })
    )
    track(extract)
    const r = await extract.result
    // what it was writing when it stopped is incomplete (cancelled, or failed half-way)
    const partial = new Set((r.partial ?? []).map(pathKey))
    for (const p of r.partial ?? []) await fs.rm(p, { force: true }).catch(() => undefined)
    const finished = (r.written ?? []).filter((p) => !partial.has(pathKey(p)))
    // everything it did write carries the mark, also when it stopped half-way — the files it actually opened, not the
    // names it printed (a name it rewrote on the way would be missed)
    await markFromInternet(zone, finished)
    // from the staging folder into place: what was finished, also after a stop (as a plain extraction keeps what it
    // wrote); the file there is replaced only now — not by one 7-Zip reported damaged or could not decrypt
    const damaged = new Set<string>()
    for (const l of r.err.map(clean)) {
      const m = /^ERROR: (?:CRC Failed|Data Error|Unexpected end of data|Wrong password)[^:]* : (.+)$/.exec(l)
      if (m) damaged.add(landing(into, m[1], mac).toLowerCase())
    }
    if (staging) await moveInto(staging, req.destDir, finished, notes, damaged)
    const done = Math.min(r.done ?? 0, total)
    if (r.cancelled || cancelled) return { done, cancelled: true }
    // the password kept does not open these items (another one for part of the archive, or it slipped past the
    // check): forgotten, so the next try asks
    const wrong = passwordState(r) === 'wrong'
    if (wrong) forgetPassword(req.zip)
    // "ERROR: CRC Failed : photos/a.jpg": 7-Zip keeps the damaged file — say which ones they are
    const named = new Set<string>()
    let wrongItems = 0
    for (const l of r.err.map(clean)) {
      const m = /^ERROR: (?:CRC Failed|Data Error|Unexpected end of data|Wrong password)[^:]* : (.+)$/.exec(l)
      if (!m) continue
      named.add(l)
      if (/Wrong password/.test(l)) {
        wrongItems++
        notes.push(t('{name}: パスワードが違います', { name: m[1] }))
      } else notes.push(t('{name}: 中身が壊れています（元の書庫が壊れている可能性があります）', { name: m[1] }))
    }
    // the worker refuses every link; one the exclusion list could not name (a "*" in it) fails that way — already
    // reported as a link, and not a reason to call the whole extraction failed
    const errors = r.err.map(clean).filter((l) => /^ERROR:\s*\S/.test(l) && !/^ERROR: Cannot create symbolic link\b/.test(l))
    if (wrong && wrongItems >= total) return { done, error: t('パスワードが違います') }
    if (r.rc !== 0 && r.rc !== 1 && !wrong && !onlyRefusedSymlinks(r.err)) return { done, error: hidePassword(failure(r), password) }
    // some items failed and 7-Zip carried on: its per-item errors (not the summary lines)
    for (const l of errors) if (!named.has(l)) notes.push(hidePassword(l.replace(/^ERROR:\s*/, ''), password))
    return { done: total, ...(junk ? { macJunk: junk } : {}) }
  }
  let final: Partial<OpProgress>
  try {
    final = await steps()
  } catch (err) {
    final = { error: err instanceof Error ? err.message : describeError(err) }
  }
  // the temporary tar (and what was staged and not moved) goes before the end is announced: the folder is re-listed then
  if (tmp) await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined)
  if (stagingDir) await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  unregister()
  send({ total, ...final, finished: true, errors: notes.length ? notes : undefined })
}
