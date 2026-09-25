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
import { safeName, STREAM_EXTS } from '@shared/archives'
import { describeError } from './listing'
import { registerJob, replaceFile } from './fsops'
import { system32 } from './winpaths'
import { markFromInternet, zoneOf } from './zone'
import workerPath from './sevenzip-worker?modulePath'

function moduleDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, '7z') : path.join(app.getAppPath(), 'node_modules', '7z-wasm')
}

interface Result {
  rc?: number
  cancelled?: boolean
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
}

/** 7-Zip could not read it; `notArchive`: not an archive of any kind it knows (as opposed to a damaged one). */
class ArchiveError extends Error {
  constructor(
    message: string,
    readonly notArchive: boolean
  ) {
    super(message)
  }
}

export interface Run {
  result: Promise<Result>
  cancel(): void
}

function run(job: Record<string, unknown>, onProgress?: (done: number, current: string) => void): Run {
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
    w.on('message', (m: { type: string; done?: number; current?: string } & Result) => {
      if (m.type === 'progress') onProgress?.(m.done ?? 0, m.current ?? '')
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
    }
  }
}

export interface Item {
  path: string
  isDir: boolean
  size: number
  encrypted: boolean
  link: boolean
  packed?: number
  /** "2026-09-23 21:10:00" (local time, as 7-Zip prints it) → epoch ms */
  mtime?: number
}

const modified = (s: string | undefined): number | undefined => {
  const m = s && /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s)
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : undefined
}

/** `7z l -slt`: one "Key = value" block per item after the "----------" line. */
function parseList(out: string[]): Item[] {
  const items: Item[] = []
  const start = out.indexOf('----------')
  if (start < 0) return items
  let cur: Record<string, string> = {}
  const flush = (): void => {
    if (cur['Path'] === undefined) return
    const attr = cur['Attributes'] ?? ''
    // the POSIX mode after the Windows letters: "D drwxr-xr-x", "A -rw-r--r--", "lrwxrwxrwx" for a link
    const mode = /(?:^|\s)([-dlcbps][-rwxsStT]{9})/.exec(attr)?.[1] ?? ''
    items.push({
      path: cur['Path'],
      isDir: cur['Folder'] === '+' || /^D/.test(attr) || mode.startsWith('d'),
      size: Number(cur['Size']) || 0,
      encrypted: cur['Encrypted'] === '+',
      link: mode.startsWith('l') || !!cur['Symbolic Link'] || !!cur['Link'] || !!cur['Hard Link'],
      packed: cur['Packed Size'] ? Number(cur['Packed Size']) || 0 : undefined,
      mtime: modified(cur['Modified'])
    })
    cur = {}
  }
  for (const line of out.slice(start + 1)) {
    if (!line.trim()) {
      flush()
      continue
    }
    const i = line.indexOf(' = ')
    if (i > 0) cur[line.slice(0, i)] = line.slice(i + 3)
  }
  flush()
  return items
}

/** A 7-Zip message with the worker's mount points (/a…/ = the archive's folder, /d/ = the destination) taken out. */
const clean = (line: string): string => line.replace(/(^|[\s'"])\/(a[0-9a-f]*|d)\//g, '$1').trim()

/** 7-Zip does not recognise the file as an archive at all (rather than finding a damaged one). */
function notAnArchive(r: Result): boolean {
  return [...r.err, ...r.out].map(clean).some((l) => /^Open ERROR: Can ?not open the file as (\[[^\]]*\] )?archive/i.test(l) || /^Is not archive$/.test(l))
}

/**
 * The message 7-Zip gave for a failure, in words the user can act on. Only its own message lines count (anchored at
 * the start): the archive's name and the item names are printed too, and "encrypted-backup.rar" is not a password.
 */
function failure(r: Result): string {
  const lines = [...r.err, ...r.out].map(clean)
  const has = (re: RegExp): boolean => lines.some((l) => re.test(l))
  // no terminal to type into: a password prompt ends the run ("Enter password:", then an exception)
  if (has(/^Enter password/) || has(/^ERROR: Wrong password\b/) || has(/^Open ERROR: Can ?not open encrypted archive/i))
    return t('パスワード付きの書庫は展開できません')
  if (notAnArchive(r)) return t('書庫として開けませんでした（壊れているか、対応していない形式です）')
  if (has(/^ERROR: (CRC Failed|Data Error|Unexpected end of data|Headers Error)\b/) || has(/^(Unexpected end of archive|There are data after the end of archive|Headers Error)$/))
    return t('書庫が壊れています')
  if (has(/No space left on device|ENOSPC/)) return t('ディスクの空き容量が足りません')
  const line = lines.find((l) => /^(Open )?ERROR:\s*\S/.test(l) && !/^ERROR: (.+) : \1$/.test(l)) ?? r.err.map(clean).find((l) => l && !/^\d+$/.test(l))
  return line?.replace(/^(Open )?ERROR:\s*/, '') || t('7-Zip がエラーを返しました（{rc}）', { rc: r.rc ?? '?' })
}

const unsafe = (p: string): boolean => p.replace(/\\/g, '/').split('/').includes('..')
const topOf = (p: string): string => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '').split('/')[0]
/** where an item lands: its name as the worker writes it (safeName per part) under `dir` */
const landing = (dir: string, item: string): string => path.join(dir, ...item.split('/').filter((s) => s && s !== '.').map(safeName))

/** The archive's items; null when the listing was cancelled. `track` gets the run (its cancel stops it). */
async function listItems(archive: string, track?: (r: Run) => void): Promise<Item[] | null> {
  const r = await listRun(archive, undefined, track)
  return r && parseList(r.out)
}

/** `l -slt`, the first `maxItems` in full (all of them when undefined) and a count of the rest; null when cancelled. */
async function listRun(archive: string, maxItems: number | undefined, track?: (r: Run) => void): Promise<Result | null> {
  const run1 = run({ op: 'list', archive, ...(maxItems !== undefined ? { maxItems } : {}) })
  track?.(run1)
  const r = await run1.result
  if (r.cancelled) return null
  if (r.rc !== 0 && r.rc !== 1) throw new ArchiveError(failure(r), notAnArchive(r))
  return r
}

/** Names at the top of the archive and the number of items (the same answer listZip gives). */
export async function list7z(archive: string): Promise<{ names: string[]; count: number }> {
  const r = await listRun(archive, 0)
  return { names: r?.summary?.tops ?? [], count: r?.summary?.count ?? 0 }
}

/** The items for the preview: the first `max`, and the totals; null when cancelled (`track` gets the run). */
export async function entries7z(archive: string, max: number, track?: (r: Run) => void): Promise<ArchiveListing | null> {
  const r = await listRun(archive, max, track)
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

/** The items of an archive, the first `max` of them, and how many there are in all; null when cancelled. */
export async function list7zItems(archive: string, max: number, track?: (r: Run) => void): Promise<{ items: Item[]; count: number } | null> {
  const r = await listRun(archive, max, track)
  if (!r) return null
  const items = parseList(r.out).slice(0, max)
  return { items, count: r.summary?.count ?? items.length }
}

/** A compressed tarball's outer layer taken off (x.tar.gz → `into`\x.tar): the .tar's path, or null when cancelled.
 *  `inner` is the one item the outer layer lists. */
export async function unwrapStream(archive: string, inner: string, into: string, track?: (r: Run) => void): Promise<string | null> {
  const r1 = run({ op: 'extract', archive, dest: into, overwrite: true })
  track?.(r1)
  const r = await r1.result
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
  exclude: string[] = []
): Promise<{ written: string[]; errors: string[] } | null> {
  // (the exclusion list takes wildcards: a name with * or ? would match others too — left to the worker's guard)
  const r1 = run({ op: 'extract', archive, dest, overwrite: false, include, exclude: exclude.filter((p) => !/[*?]/.test(p)) }, onProgress)
  track?.(r1)
  const r = await r1.result
  const partial = new Set((r.partial ?? []).map((p) => p.toLowerCase()))
  for (const p of r.partial ?? []) await fs.rm(p, { force: true }).catch(() => undefined)
  if (r.cancelled) return null
  const written = (r.written ?? []).filter((p) => !partial.has(p.toLowerCase()))
  const errors = r.err
    .map(clean)
    .filter((l) => /^ERROR:\s*\S/.test(l) && !/^ERROR: Cannot create symbolic link\b/.test(l))
    .map((l) => l.replace(/^ERROR:\s*/, ''))
  if (r.rc !== 0 && r.rc !== 1 && (errors.length || !r.err.length)) throw new Error(failure(r))
  return { written, errors }
}

type Send = (p: Partial<OpProgress>) => void
function sender(id: string, wc: WebContents): Send {
  return (p) => {
    if (!wc.isDestroyed()) wc.send('fs:progress', { id, done: 0, total: 0, current: '', finished: false, ...p })
  }
}

/**
 * The finished files of an extraction staged in `staging`, put in their places under `dest`: a file already there is
 * replaced only now (replaceFile), a folder of that name is left alone. Folders of the archive that hold nothing come
 * along too.
 */
async function moveInto(staging: string, dest: string, files: string[], notes: string[]): Promise<void> {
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
async function tempFolder(destDir: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(destDir, '~exploreme-'))
  await new Promise<void>((resolve) => execFile(system32('attrib.exe'), ['+h', dir], { windowsHide: true, timeout: 3000 }, () => resolve()))
  return dir
}

/**
 * Extract `archive` into `destDir` (created). Items that would land outside it ("..") and links are left out and
 * named in the report, encrypted ones too (no password support), as for zip; names Windows cannot hold are changed
 * and named. `overwrite` false keeps what exists. A downloaded archive passes its mark on (Mark of the Web), as
 * Explorer's extraction does: SmartScreen and Office's Protected View still see where the contents came from.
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
  const steps = async (): Promise<Partial<OpProgress>> => {
    send({ current: t('書庫を読んでいます…') })
    const zone = await zoneOf(req.zip)
    let archive = req.zip
    let items = await listItems(archive, track)
    if (!items || cancelled) return { cancelled: true }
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
      const r = await unwrap.result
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
    for (const it of items) {
      if (unsafe(it.path)) notes.push(t('{name}: 展開先の外を指しているため展開しません', { name: it.path }))
      else if (it.link) notes.push(t('{name}: シンボリック リンクは展開しません', { name: it.path }))
      else if (it.encrypted && !it.isDir) notes.push(t('{name}: パスワード付きの項目は展開できません', { name: it.path }))
      else {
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
      const key = landing(req.destDir, it.path).toLowerCase()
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
    if (!files.length && exclude.size)
      return { error: items.some((i) => i.encrypted) ? t('パスワード付きの書庫は展開できません') : t('展開できる項目がありませんでした') }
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
    const extract = run({ op: 'extract', archive, dest: into, overwrite: req.overwrite, exclude: list }, (done, name) =>
      send({ done: Math.min(done, total), total, current: name })
    )
    track(extract)
    const r = await extract.result
    // what it was writing when it stopped is incomplete (cancelled, or failed half-way)
    const partial = new Set((r.partial ?? []).map((p) => p.toLowerCase()))
    for (const p of r.partial ?? []) await fs.rm(p, { force: true }).catch(() => undefined)
    const finished = (r.written ?? []).filter((p) => !partial.has(p.toLowerCase()))
    // everything it did write carries the mark, also when it stopped half-way — the files it actually opened, not the
    // names it printed (a name it rewrote on the way would be missed)
    await markFromInternet(zone, finished)
    // from the staging folder into place: what was finished, also after a stop (as a plain extraction keeps what it
    // wrote); the file there is replaced only now
    if (staging) await moveInto(staging, req.destDir, finished, notes)
    const done = Math.min(r.done ?? 0, total)
    if (r.cancelled || cancelled) return { done, cancelled: true }
    // "ERROR: CRC Failed : photos/a.jpg": 7-Zip keeps the damaged file — say which ones they are
    const named = new Set<string>()
    for (const l of r.err.map(clean)) {
      const m = /^ERROR: (?:CRC Failed|Data Error|Unexpected end of data)[^:]* : (.+)$/.exec(l)
      if (m) {
        named.add(l)
        notes.push(t('{name}: 中身が壊れています（元の書庫が壊れている可能性があります）', { name: m[1] }))
      }
    }
    // the worker refuses every link; one the exclusion list could not name (a "*" in it) fails that way — already
    // reported as a link, and not a reason to call the whole extraction failed
    const errors = r.err.map(clean).filter((l) => /^ERROR:\s*\S/.test(l) && !/^ERROR: Cannot create symbolic link\b/.test(l))
    if (r.rc !== 0 && r.rc !== 1 && (errors.length || !r.err.length)) return { done, error: failure(r) }
    // some items failed and 7-Zip carried on: its per-item errors (not the summary lines)
    for (const l of errors) if (!named.has(l)) notes.push(l.replace(/^ERROR:\s*/, ''))
    return { done: total }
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
