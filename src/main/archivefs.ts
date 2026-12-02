// 書庫をフォルダーのように開く (read-only). An archive file is a folder whose items are its entries — C:\dl\a.zip\docs\x.txt,
// as Explorer shows a zip. Only a listing that failed (the path is not a folder) looks for an archive above it, so
// ordinary folders pay nothing. An archive is read once into a tree (again when the file changes); a few are kept.
//
// Nothing here writes into an archive. Taking items out goes through the copy engine (fsops.ts runOp): they are
// extracted into a folder on the destination's drive first, then go in as a move would — the conflict questions, the
// undo and 上書きした側をごみ箱へ come along. Opening one takes it out into a folder of its own under %TEMP%.
import { createHash } from 'node:crypto'
import { promises as fs, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DirListing, Entry } from '@shared/types'
import { isArchiveExt, safeName, STREAM_EXTS } from '@shared/archives'
import { evictUnwrappedOrder, hasTempRoom, UNWRAPPED_MAX_BYTES } from '@shared/archive-limits'
import { t } from '@shared/i18n'
import { extractZipItems, zipItems } from './archive'
import { build, find, normParts, walk, type Node } from './archivetree'
import { describeError, typeNamesFor } from './listing'
import { forgetPassword, passwordFor } from './passwords'
import { ArchiveError, archiveOptions, damagedItem, extract7zItems, isNotArchive, KEEP_FREE, list7zItems, unwrapStream, type Run } from './sevenzip'
import { markFromInternet, zoneOf } from './zone'

/** past this many items an archive is not opened as a folder (a disc image of a million files): extract it instead */
const MAX_ITEMS = 200_000
/** archives whose trees are kept */
const KEEP = 4

interface Tree {
  file: string
  /** size and time of the file when it was read: another answer means it was replaced */
  stamp: string
  root: Node
  /** what takes items out: yauzl, or 7-Zip (every other format, and a zip with a method yauzl cannot decode) */
  reader: 'zip' | '7z'
  /** the file the reader opens: the archive, or the .tar a compressed tarball was unwrapped into */
  source: string
  /** the folder that .tar is in: removed with the tree, once nothing is reading it */
  unwrapped?: string
  /** size in bytes of the unwrapped .tar file on disk (used to cap %TEMP% usage across cached trees) */
  unwrappedBytes?: number
  users: number
  dropped: boolean
}

interface ActiveRead {
  stop: () => void
  forceStop?: () => Promise<void>
  done: Promise<unknown>
  tempDir?: string
}

class TooMany extends Error {}

const trees = new Map<string, Tree>()
const reading = new Map<string, Promise<Tree>>()
const activeReads = new Set<ActiveRead>()

export function hasActiveArchiveReads(): boolean {
  return activeReads.size > 0
}

/**
 * Stop all in-flight archive reads / temp extractions on quit. Sends cooperative cancel first, waits up to
 * `timeoutMs` for NODEFS handles and `finally` cleanup, then terminates stubborn workers to unblock exit and
 * runs best-effort sync removal on any remaining temp directories (locked leftovers are reaped on next start).
 */
export async function cancelArchiveReads(timeoutMs = 2500): Promise<void> {
  const snapshot = [...activeReads]
  if (!snapshot.length) return
  for (const r of snapshot) {
    try {
      r.stop()
    } catch {
      /* ignore */
    }
  }
  const waitOne = async (r: ActiveRead): Promise<void> => {
    let tm: ReturnType<typeof setTimeout> | null = null
    const raced = await Promise.race([
      r.done.then(
        () => 'done' as const,
        () => 'done' as const
      ),
      new Promise<'timeout'>((res) => {
        tm = setTimeout(() => res('timeout'), timeoutMs)
      })
    ])
    if (tm) clearTimeout(tm)
    if (raced === 'timeout' && r.forceStop) await r.forceStop().catch(() => undefined)
    if (r.tempDir) {
      try {
        rmSync(r.tempDir, { recursive: true, force: true })
      } catch {
        /* EBUSY from terminated NODEFS handle: swept on next start by sweepTemp() */
      }
    }
  }
  await Promise.allSettled(snapshot.map(waitOne))
}

function tooMany(count: number, overflow = false): void {
  if (overflow || count > MAX_ITEMS) {
    throw new TooMany(
      overflow
        ? t('項目が多すぎるため（{n} 件超）、フォルダーとしては開けません。展開してから開いてください', { n: MAX_ITEMS.toLocaleString() })
        : t('項目が多すぎるため（{n} 件）、フォルダーとしては開けません。展開してから開いてください', { n: count.toLocaleString() })
    )
  }
}

const hash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16)
let unwrapSeq = 0
const tmpRoot = (kind: string): string => path.join(os.tmpdir(), kind)

/** The names are encrypted too, and no password (or not the right one) is kept for the archive. */
class Locked extends Error {}

async function read(file: string, stamp: string): Promise<Tree> {
  const base = { file, stamp, users: 0, dropped: false }
  const ext = path.extname(file).toLowerCase()
  const opts = { mac: archiveOptions.mac }
  let resolveDone!: () => void
  const done = new Promise<void>((res) => (resolveDone = res))
  let curRun: Run | null = null
  let stopped = false
  const active: ActiveRead = {
    stop: () => {
      stopped = true
      curRun?.cancel()
    },
    forceStop: () => (curRun ? curRun.forceStop() : Promise.resolve()),
    done
  }
  activeReads.add(active)
  const track = (r: Run): void => {
    curRun = r
    if (stopped) r.cancel()
  }
  try {
    if (ext === '.zip') {
      try {
        const z = await zipItems(file, MAX_ITEMS)
        tooMany(z.count)
        // a method yauzl cannot decode (BZip2, Deflate64…): 7-Zip takes the items out, by the names 7-Zip reads — so the
        // tree is 7-Zip's listing below. Built from yauzl's names (read in the PC's code page), a Shift_JIS zip showed the
        // right names, but none of them could be opened or copied: 7-Zip knew them by others (R4)
        if (!z.needs7z) return { ...base, root: build(z.items, opts), reader: 'zip', source: file }
      } catch (err) {
        if (err instanceof TooMany) throw err
        // not a zip yauzl can read (a self-extracting one, a split one, another format named .zip): 7-Zip tries
      }
    }
    if (stopped) throw new Error(t('中止しました'))
    const password = passwordFor(file, stamp)
    let l: Awaited<ReturnType<typeof list7zItems>>
    try {
      l = await list7zItems(file, MAX_ITEMS, track, password)
    } catch (err) {
      if (!(err instanceof ArchiveError) || !err.password) throw err
      if (err.password === 'wrong') forgetPassword(file)
      throw new Locked(t('パスワードで保護されています（名前も暗号化されています）'))
    }
    if (!l || stopped) throw new Error(t('中止しました'))
    tooMany(l.count, l.overflow)
    // a compressed tarball (x.tar.gz): its one item is the .tar — taken off once, and the tar is what is shown
    const one = l.items.length === 1 ? l.items[0] : null
    if (STREAM_EXTS.has(ext) && one && !one.isDir && /\.tar$/i.test(one.path) && normParts(one.path)) {
      const into = path.join(tmpRoot('exploreme-arch'), `${hash(file.toLowerCase() + '|' + stamp)}-${process.pid}-${++unwrapSeq}`)
      active.tempDir = into
      await fs.rm(into, { recursive: true, force: true }).catch(() => undefined)
      await fs.mkdir(into, { recursive: true })
      try {
        const tar = await unwrapStream(file, one.path, into, track)
        if (!tar || stopped) throw new Error(t('中止しました'))
        const inner = await list7zItems(tar, MAX_ITEMS, track)
        if (!inner || stopped) throw new Error(t('中止しました'))
        tooMany(inner.count, inner.overflow)
        const unwrappedBytes = (await fs.stat(tar).catch(() => null))?.size ?? 0
        active.tempDir = undefined
        return { ...base, root: build(inner.items, opts), reader: '7z', source: tar, unwrapped: into, unwrappedBytes }
      } catch (err) {
        await fs.rm(into, { recursive: true, force: true }).catch(() => undefined)
        active.tempDir = undefined
        if (!isNotArchive(err)) throw err
        // named .tar but not one: the outer layer's one file is what there is to show
      }
    }
    return { ...base, root: build(l.items, opts), reader: '7z', source: file }
  } finally {
    curRun = null
    activeReads.delete(active)
    resolveDone()
  }
}

/** 設定 → Mac の付属ファイルを除く changed: every tree is read again (with or without them) when next shown. */
export function dropAllTrees(): void {
  for (const tr of [...trees.values()]) drop(tr)
}

function drop(tree: Tree): void {
  if (trees.get(tree.file.toLowerCase()) === tree) trees.delete(tree.file.toLowerCase())
  tree.dropped = true
  if (!tree.users && tree.unwrapped) void fs.rm(tree.unwrapped, { recursive: true, force: true }).catch(() => undefined)
}

/** The archive's tree: kept while the file stays the same (size and time), read again when it changed. */
async function treeOf(file: string): Promise<Tree> {
  const st = await fs.stat(file)
  const stamp = `${st.size}|${st.mtimeMs}`
  const key = file.toLowerCase()
  const have = trees.get(key)
  if (have && have.stamp === stamp) {
    trees.delete(key)
    trees.set(key, have) // the most recently used last
    return have
  }
  // (with the Mac setting it is read under: one switched meanwhile is another tree — R5)
  const mac = archiveOptions.mac
  const readKey = key + '|' + stamp + '|' + mac
  const pending = reading.get(readKey)
  if (pending) return pending
  const p = read(file, stamp)
    .then((tree) => {
      // 設定 → Mac の付属ファイルを除く switched while it was read: its items are the old setting's — not kept, read again
      if (mac !== archiveOptions.mac) {
        drop(tree)
        return treeOf(file)
      }
      const old = trees.get(key)
      if (old) drop(old)
      trees.set(key, tree)
      const evict = evictUnwrappedOrder(
        [...trees.entries()].map(([k, tr]) => ({ key: k, users: tr.users, unwrappedBytes: tr.unwrappedBytes ?? 0 })),
        KEEP,
        UNWRAPPED_MAX_BYTES,
        key
      )
      for (const k of evict) {
        const tr = trees.get(k)
        if (tr) drop(tr)
      }
      return tree
    })
    .finally(() => reading.delete(readKey))
  reading.set(readKey, p)
  return p
}

/**
 * Where `p` is in an archive: the archive and the item's path in it (the parts as the app names them), or null. The
 * first real file with an archive's extension on the way up is the archive; an archive inside it (a.zip\b.zip\…) is an
 * item like any other — opening it takes it out first.
 */
export async function locate(p: string): Promise<{ file: string; inner: string[] } | null> {
  let cur = path.resolve(p)
  const inner: string[] = []
  for (;;) {
    if (isArchiveExt(path.extname(cur).toLowerCase())) {
      const st = await fs.stat(cur).catch(() => null)
      if (st?.isFile()) return { file: cur, inner: inner.reverse() }
      if (st) return null // a real folder of that name: had it the item, it would have been listed
    }
    const up = path.dirname(cur)
    if (up === cur) return null
    inner.push(path.basename(cur))
    cur = up
  }
}


/** What went wrong reading an archive, in words for the pane. */
function readError(err: unknown): string {
  if (err instanceof TooMany) return err.message
  const msg = err instanceof Error ? err.message : describeError(err)
  return msg || t('書庫として開けませんでした（壊れているか、対応していない形式です）')
}

function toEntry(dir: string, n: Node): Entry {
  return {
    name: n.name,
    path: path.join(dir, n.name),
    isDir: n.isDir,
    isLink: n.link,
    hidden: false,
    size: n.isDir ? 0 : n.size,
    mtime: n.mtime,
    birthtime: 0,
    ext: n.isDir ? '' : path.extname(n.name).toLowerCase(),
    attrs: '',
    attr: 0,
    system: false,
    cloud: 0,
    virt: true,
    packed: n.packed,
    ...(n.encrypted ? { encrypted: true } : {})
  }
}

/** The listing of a folder inside an archive; null when `p` is not inside one (the caller's error stands then). */
export async function listArchive(p: string): Promise<DirListing | null> {
  const at = await locate(p)
  if (!at) return null
  const archive = { file: at.file, inner: at.inner.join('\\') }
  let tree: Tree
  try {
    tree = await treeOf(at.file)
  } catch (err) {
    return { path: p, entries: [], error: readError(err), archive, ...(err instanceof Locked ? { locked: true } : {}) }
  }
  const node = find(tree.root, at.inner)
  if (!node) return { path: p, entries: [], error: t('パスが見つかりません'), archive }
  if (!node.isDir) return { path: p, entries: [], error: t('フォルダーではありません'), archive }
  const entries = [...node.kids!.values()].map((n) => toEntry(p, n))
  return { path: p, entries, types: await typeNamesFor(entries), archive }
}

/** The folders in a folder inside an archive (the breadcrumb's › menu); null when `p` is not inside one. */
export async function archiveSubdirs(p: string): Promise<string[] | null> {
  const at = await locate(p)
  if (!at) return null
  const node = find((await treeOf(at.file)).root, at.inner)
  if (!node?.isDir) return null
  return [...node.kids!.values()].filter((n) => n.isDir).map((n) => n.name)
}

/** What `p` is inside an archive (the address bar, the conflict question); null when it is not an item of one. */
export async function archiveStat(p: string): Promise<{ isDir: boolean; size: number; mtime: number } | null> {
  const at = await locate(p)
  if (!at) return null
  try {
    const node = find((await treeOf(at.file)).root, at.inner)
    return node ? { isDir: node.isDir, size: node.isDir ? 0 : node.size, mtime: node.mtime } : null
  } catch {
    return null
  }
}

interface Ctl {
  cancelled: boolean
  /** stops what is being taken out right now */
  stop?: () => void
  /** forcibly terminates a stuck 7-Zip worker on app quit */
  forceStop?: () => Promise<void>
}

/**
 * Take `nodes` (with everything in them) out of the archive into `dest`, each at its full path in the archive
 * (dest\docs\x.txt). Password-protected items and links stay in, with a note. False when cancelled.
 */
async function takeOut(
  tree: Tree,
  nodes: Node[],
  dest: string,
  ctl: Ctl,
  notes: string[],
  progress: (done: number, total: number, current: string) => void,
  maxFile: { bytes: number; fs: string }
): Promise<boolean> {
  const all: Node[] = []
  for (const n of nodes) walk(n, all)
  const files = all.filter((n) => !n.isDir)
  const skip = new Set<Node>()
  // password-protected items come out with the password kept for the archive (typed and checked before this)
  const password = passwordFor(tree.file, tree.stamp)
  for (const f of files) {
    const name = f.parts.join('/')
    if (f.encrypted && !password) notes.push(t('{name}: パスワード付きの項目は展開できません', { name }))
    else if (f.link) notes.push(t('{name}: シンボリック リンクは展開しません', { name }))
    else if (f.size > maxFile.bytes) notes.push(`${name}: ${t('ファイルが大きすぎて、コピー先のファイル システム（{fs}）に置けません（上限 4 GB）', { fs: maxFile.fs })}`)
    else continue
    skip.add(f)
  }
  // folders come along even when empty
  for (const n of all) if (n.isDir) await fs.mkdir(path.join(dest, ...n.parts.map(safeName)), { recursive: true })
  const want = files.filter((f) => !skip.has(f))
  const total = want.length
  let done = 0
  const zone = await zoneOf(tree.file)
  tree.users++
  try {
    if (tree.reader === 'zip') {
      const keys = new Set(want.map((f) => f.parts.map(safeName).join('\\').toLowerCase()))
      const written = await extractZipItems(
        tree.source,
        dest,
        (parts) => keys.has(parts.map(safeName).join('\\').toLowerCase()),
        ctl,
        (name) => progress(++done, total, name),
        notes
      )
      if (!written) return false
      await markFromInternet(zone, written)
      return true
    }
    // 7-Zip takes the names it listed. A name it reads as a wildcard (* ?) may bring others along — only the ones asked
    // for are moved on from here; one that did not come out (a name the list could not express) is taken with a full
    // extraction after all
    let run: Run | null = null
    ctl.stop = () => run?.cancel()
    ctl.forceStop = () => (run ? run.forceStop() : Promise.resolve())
    // the full extraction leaves out what cannot come out anywhere in the archive: a password-protected item would stop
    // it at "Enter password" (no terminal), failing the items asked for with it
    const never = walk(tree.root)
      .filter((n) => !n.isDir && ((n.encrypted && !password) || n.link))
      .map((n) => n.raw)
    // the items 7-Zip said it could not take out whole (a CRC or data error, a wrong password): what it left of them is
    // removed here and they are not looked for again — the rest go on, the notes say which failed (R4)
    const damaged = new Set<string>()
    const rawKey = (raw: string): string => raw.replace(/\\/g, '/').toLowerCase()
    const once = async (include: string[] | undefined): Promise<boolean> => {
      const r = await extract7zItems(
        tree.source,
        dest,
        include ?? [],
        (n, name) => progress(Math.min(n, total), total, name),
        (x) => {
          run = x
          if (ctl.cancelled) x.cancel()
        },
        include ? [] : never,
        password
      )
      if (!r) return false
      await markFromInternet(zone, r.written)
      let wrong = false
      for (const e of r.errors) {
        // "Data Error in encrypted file. Wrong password? : docs/a.txt"
        const m = /\bWrong password\?? : (.+)$/.exec(e)
        if (m) wrong = true
        notes.push(m ? t('{name}: パスワードが違います', { name: m[1] }) : e)
        const item = damagedItem(e)
        if (item) damaged.add(rawKey(item))
      }
      // the password kept does not open them after all: forgotten, the next try asks for it
      if (wrong) forgetPassword(tree.file)
      return true
    }
    if (!want.length) return true
    if (!(await once(want.map((f) => f.raw)))) return false
    const missing = []
    for (const f of want) {
      const out = path.join(dest, ...f.parts.map(safeName))
      if (damaged.has(rawKey(f.raw))) {
        await fs.rm(out, { force: true }).catch(() => undefined)
        continue
      }
      if (!(await fs.lstat(out).catch(() => null))) missing.push(f)
    }
    if (missing.length && !ctl.cancelled) {
      // the full extraction writes the whole archive where these go: only when it fits there (the room checked before
      // was for the items asked for)
      const whole = walk(tree.root).reduce((n, x) => n + (x.isDir ? 0 : x.size), 0)
      const st = await Promise.race([fs.statfs(dest).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 3000))])
      if (st && whole > st.bavail * st.bsize) {
        for (const f of missing) notes.push(t('{name}: 取り出せませんでした（書庫全体を展開する空き容量がありません）', { name: f.parts.join('/') }))
        return !ctl.cancelled
      }
      if (!(await once(undefined))) return false
    }
    return !ctl.cancelled
  } finally {
    ctl.stop = undefined
    ctl.forceStop = undefined
    tree.users--
    if (tree.dropped && !tree.users && tree.unwrapped) void fs.rm(tree.unwrapped, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Before items inside an archive are taken out (opened, copied, dragged): the archive among `paths` that has password-
 * protected items there — or inside the folders among them — and no password kept (the page asks for it first). Null
 * when none does.
 */
export async function archivePasswordNeeded(paths: string[]): Promise<string | null> {
  for (const p of paths) {
    if (!archiveAbove(p)) continue
    const at = await locate(p).catch(() => null)
    if (!at || !at.inner.length) continue
    // (read already: the pane shows it)
    const tree = await treeOf(at.file).catch(() => null)
    if (!tree || passwordFor(tree.file, tree.stamp)) continue
    const node = find(tree.root, at.inner)
    if (node && walk(node).some((n) => !n.isDir && n.encrypted)) return tree.file
  }
  return null
}

/** One of the folders above `p` is named as an archive is (a.zip\…): only then can `p` be an item inside one. */
function archiveAbove(p: string): boolean {
  const parts = path.resolve(p).split(path.sep)
  parts.pop()
  return parts.some((s) => isArchiveExt(path.extname(s).toLowerCase()))
}

/**
 * For the copy engine: which of `sources` are items inside an archive. A path that exists is itself (a zip file copied
 * is the zip file); one that does not and has an archive above it is an item of that archive.
 */
export async function archiveSources(sources: string[]): Promise<Set<number>> {
  const out = new Set<number>()
  await Promise.all(
    sources.map(async (s, i) => {
      // only a path with an archive's name among the folders above it can be an item of one: the rest are not asked
      // about (a paste of thousands of files would look at each of them once more)
      if (!archiveAbove(s)) return
      if (await fs.lstat(s).then(() => true, () => false)) return
      const at = await locate(s)
      if (at && at.inner.length) out.add(i)
    })
  )
  return out
}

/**
 * For the copy engine: take the archive items among `sources` (the indexes in `which`) out into `staging` (a folder
 * on the destination's drive). index → the real path the item is at now; an item that could not be found is left
 * out (the engine reports it). Throws when there is no room for them; resolves null when cancelled.
 */
export async function stageArchiveItems(
  sources: string[],
  which: Set<number>,
  staging: string,
  ctl: Ctl,
  notes: string[],
  progress: (done: number, total: number, current: string) => void,
  maxFile: { bytes: number; fs: string }
): Promise<Map<number, string> | null> {
  const out = new Map<number, string>()
  // one pass per archive (a selection is from one folder, so nearly always one archive)
  const groups = new Map<string, Array<{ i: number; node: Node }>>()
  const treesOf = new Map<string, Tree>()
  for (const i of which) {
    const at = await locate(sources[i])
    if (!at) {
      notes.push(`${path.basename(sources[i])}: ${t('書庫から取り出せませんでした')}`)
      continue
    }
    const tree = await treeOf(at.file)
    const node = find(tree.root, at.inner)
    if (!node) {
      notes.push(`${path.basename(sources[i])}: ${t('書庫から取り出せませんでした')}`)
      continue
    }
    const key = at.file.toLowerCase()
    treesOf.set(key, tree)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push({ i, node })
  }
  // room for what comes out, asked before any of it is written
  let need = 0
  for (const g of groups.values()) {
    const all: Node[] = []
    for (const { node } of g) walk(node, all)
    for (const n of all) if (!n.isDir) need += n.size
  }
  const st = await Promise.race([fs.statfs(staging).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 3000))])
  if (st && need > st.bavail * st.bsize) throw new Error(t('コピー先の空き容量が足りません（必要: {need}、空き: {free}）', { need: sizeText(need), free: sizeText(st.bavail * st.bsize) }))
  let n = 0
  for (const [key, g] of groups) {
    const tree = treesOf.get(key)!
    // each archive in a folder of its own inside the staging one: two archives may hold items of one name
    const dest = path.join(staging, String(n++))
    await fs.mkdir(dest, { recursive: true })
    if (!(await takeOut(tree, g.map((x) => x.node), dest, ctl, notes, progress, maxFile))) return null
    for (const { i, node } of g) {
      const at = path.join(dest, ...node.parts.map(safeName))
      if (await fs.lstat(at).then(() => true, () => false)) out.set(i, at)
    }
  }
  return out
}

function sizeText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${i ? v.toFixed(v < 10 ? 1 : 0) : v} ${units[i]}`
}

/**
 * Opening an item inside an archive: it is taken out into a folder of its own under %TEMP% (once for as long as the
 * archive stays the same) and that file's path comes back — the page opens it, or goes into it when it is an archive
 * itself. A downloaded archive's mark comes along (SmartScreen, Protected View).
 */
/** takeOutToOpen's runs by the folder they take out to: the same item opened again (a double click twice, Enter held)
 *  waits for the run already on its way — two runs on one work folder failed each other (R4) */
const openingNow = new Map<string, Promise<string>>()

export async function takeOutToOpen(p: string): Promise<string> {
  const at = await locate(p)
  if (!at || !at.inner.length) throw new Error(t('パスが見つかりません'))
  const tree = await treeOf(at.file)
  const node = find(tree.root, at.inner)
  if (!node) throw new Error(t('パスが見つかりません'))
  // (the Mac setting is part of what was taken out: a folder taken out with its ._ files is not the one asked for now)
  const dir = path.join(tmpRoot('exploreme-open'), hash(at.file.toLowerCase() + '|' + tree.stamp + '|' + at.inner.join('\\').toLowerCase() + (archiveOptions.mac ? '' : '|mac-kept')))
  const running = openingNow.get(dir)
  if (running) return running
  const run = takeOutInto(tree, node, dir)
  openingNow.set(dir, run)
  try {
    return await run
  } finally {
    openingNow.delete(dir)
  }
}

async function takeOutInto(tree: Tree, node: Node, dir: string): Promise<string> {
  const target = path.join(dir, ...node.parts.map(safeName))
  if (await fs.lstat(target).then(() => true, () => false)) return target
  const work = dir + '.part'
  await fs.rm(work, { recursive: true, force: true }).catch(() => undefined)
  await fs.mkdir(work, { recursive: true })
  const notes: string[] = []
  let resolveDone!: () => void
  const done = new Promise<void>((res) => (resolveDone = res))
  const ctl: Ctl = { cancelled: false }
  const active: ActiveRead = {
    stop: () => {
      ctl.cancelled = true
      ctl.stop?.()
    },
    forceStop: () => {
      ctl.cancelled = true
      return ctl.forceStop ? ctl.forceStop() : Promise.resolve()
    },
    done,
    tempDir: work
  }
  activeReads.add(active)
  let outOfRoom = false
  let checkingRoom = false
  let roomTimer: ReturnType<typeof setInterval> | null = null
  try {
    // %TEMP% is on the system drive: keep KEEP_FREE headroom so a large archive entry cannot stall Windows.
    const need = walk(node).reduce((n, x) => n + (x.isDir ? 0 : x.size), 0)
    const st = await Promise.race([fs.statfs(work).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 3000))])
    if (st && !hasTempRoom(st.bavail * st.bsize, need, KEEP_FREE))
      throw new Error(t('一時フォルダーのドライブに空きが足りないため開けません。ほかの場所へコピーしてから開いてください'))
    roomTimer = setInterval(() => {
      if (checkingRoom || outOfRoom || ctl.cancelled) return
      checkingRoom = true
      void fs
        .statfs(work)
        .then((s) => {
          if (s.bavail * s.bsize < KEEP_FREE) {
            outOfRoom = true
            ctl.cancelled = true
            ctl.stop?.()
          }
        })
        .catch(() => undefined)
        .finally(() => {
          checkingRoom = false
        })
    }, 500)
    const ok = await takeOut(tree, [node], work, ctl, notes, () => undefined, { bytes: Infinity, fs: '' })
    if (outOfRoom) throw new Error(t('一時フォルダーのドライブに空きが足りないため開けません。ほかの場所へコピーしてから開いてください'))
    const got = path.join(work, ...node.parts.map(safeName))
    if (!ok || !(await fs.lstat(got).then(() => true, () => false))) throw new Error(notes[0] ?? t('書庫から取り出せませんでした'))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    await fs.rename(work, dir)
    active.tempDir = undefined
    // read-only: an app that opens it says so (Word offers 名前を付けて保存), rather than saving edits into a copy under
    // %TEMP% that is swept a day later — they never went back into the archive (R4)
    if (!node.isDir) await fs.chmod(target, 0o444).catch(() => undefined)
    return target
  } finally {
    if (roomTimer) clearInterval(roomTimer)
    activeReads.delete(active)
    resolveDone()
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** A fresh folder for what Ctrl+C takes out of an archive (the clipboard gets its items). */
export async function clipFolder(): Promise<string> {
  const root = tmpRoot('exploreme-clip')
  await fs.mkdir(root, { recursive: true })
  return fs.mkdtemp(path.join(root, 'c'))
}

/**
 * At start-up: what was taken out for opening or copying more than a day ago, and unwrapped tarballs left by a run that
 * did not get to remove them. By age, not all of them: a test copy of the app (a profile of its own) shares %TEMP%
 * with the one in use.
 */
export async function sweepTemp(): Promise<void> {
  const dayAgo = Date.now() - 24 * 3600_000
  for (const kind of ['exploreme-open', 'exploreme-clip', 'exploreme-arch']) {
    const root = tmpRoot(kind)
    for (const name of await fs.readdir(root).catch((): string[] => [])) {
      const p = path.join(root, name)
      const st = await fs.stat(p).catch(() => null)
      if (st && st.mtimeMs < dayAgo) await fs.rm(p, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/** On quit: the unwrapped tarballs of the trees kept (they can be big; one file each, so this is quick). */
export function dropTrees(): void {
  for (const tr of trees.values()) {
    if (!tr.unwrapped) continue
    try {
      rmSync(tr.unwrapped, { recursive: true, force: true })
    } catch {
      /* in use: the next start's sweep takes it */
    }
  }
  trees.clear()
}
