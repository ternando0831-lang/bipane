import { constants as fsConstants, promises as fs, watch as fsWatch, FSWatcher, type Stats } from 'node:fs'
import path from 'node:path'
import { shell, WebContents } from 'electron'
import type { ConflictInfo, ConflictPolicy, OpProgress, OpRequest, OpResultItem } from '@shared/types'
import { t } from '@shared/i18n'
import { describeError } from './listing'
import * as host from './shellhost'

// ---- cancellable jobs (copy / move, archives, folder sizes) ----
interface Job {
  cancel: () => void
  /** writes files (copy / move / archives): quitting half-way would leave damaged ones behind */
  writes: boolean
}
const jobs = new Map<string, Job>()

/** Register a cancel hook for `id`; returns the unregister function. */
export function registerJob(id: string, onCancel: () => void, writes = false): () => void {
  const job: Job = { cancel: onCancel, writes }
  jobs.set(id, job)
  return () => {
    if (jobs.get(id) === job) jobs.delete(id)
  }
}

export function cancelOp(id: string): void {
  jobs.get(id)?.cancel()
}

/** How many jobs are writing files right now. */
export function writingJobs(): number {
  let n = 0
  for (const j of jobs.values()) if (j.writes) n++
  return n
}

/** Stop every writing job and wait (up to `timeoutMs`) until each has cleaned up after itself. */
export async function cancelWritingJobs(timeoutMs: number): Promise<void> {
  for (const j of jobs.values()) if (j.writes) j.cancel()
  const until = Date.now() + timeoutMs
  while (writingJobs() && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
}

/** Drive roots and UNC share roots: never a valid target for delete. */
export function isRootPath(p: string): boolean {
  return /^[A-Za-z]:\\?$/.test(p) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(p)
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p)
    return true
  } catch {
    return false
  }
}

/** The names already taken at `destDir`, with both sides' size and date for the conflict dialog to compare. */
export async function checkConflicts(sources: string[], destDir: string): Promise<ConflictInfo[]> {
  const side = (st: Stats): ConflictInfo['src'] => ({ isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs })
  const hits = await Promise.all(
    sources.map(async (src): Promise<ConflictInfo | null> => {
      const name = path.basename(src)
      let d: Stats
      try {
        d = await fs.lstat(path.join(destDir, name))
      } catch {
        return null
      }
      const s = await fs.lstat(src).catch(() => null)
      return { name, src: s ? side(s) : { isDir: false, size: 0, mtime: 0 }, dest: side(d) }
    })
  )
  return hits.filter((n): n is ConflictInfo => n !== null)
}

/** `name (2)`, `name (3)`, … — extension kept for files, untouched for folders. */
export async function uniqueName(target: string, isDir = false): Promise<string> {
  const dir = path.dirname(target)
  const ext = isDir ? '' : path.extname(target)
  const base = path.basename(target, ext)
  for (let i = 2; i < 10_000; i++) {
    const cand = path.join(dir, `${base} (${i})${ext}`)
    if (!(await pathExists(cand))) return cand
  }
  throw new Error(t('一意な名前を作れませんでした'))
}

interface Tally {
  /** files and folders */
  n: number
  /** bytes in the files */
  bytes: number
}

async function countFiles(p: string, state?: { cancelled: boolean }): Promise<Tally> {
  try {
    const st = await fs.lstat(p)
    if (!st.isDirectory()) return { n: 1, bytes: st.isSymbolicLink() ? 0 : st.size }
    const kids = await fs.readdir(p)
    const out = { n: 1, bytes: 0 }
    for (const k of kids) {
      if (state?.cancelled) break // a huge tree or a slow share: 中止 must not wait for the count
      const c = await countFiles(path.join(p, k), state)
      out.n += c.n
      out.bytes += c.bytes
    }
    return out
  } catch {
    return { n: 1, bytes: 0 }
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** `src` is newer than `dest` (「新しい方だけ上書き」). FAT keeps times to 2 seconds: closer than that is the same. */
function isNewer(src: Stats, dest: Stats): boolean {
  return src.mtimeMs > dest.mtimeMs + 2000
}

interface Ctx {
  state: { cancelled: boolean }
  policy: ConflictPolicy
  /** `n` items finished, `bytes` of them copied */
  tick: (n?: number, bytes?: number) => void
  /** bytes of the file being copied so far */
  partial: (bytes: number) => void
  /** items left alone on purpose (links) and items that failed, reported at the end */
  notes: string[]
  /** the folder the operation's names are shown relative to */
  base: string
  /** stops the file being copied right now (the helper's copy), while one is */
  stopCurrent: (() => void) | null
}

export async function runOp(req: OpRequest, wc: WebContents): Promise<void> {
  const state = { cancelled: false }
  let ctx: Ctx | null = null
  const unregister = registerJob(
    req.id,
    () => {
      state.cancelled = true
      ctx?.stopCurrent?.() // a big file stops where it is, not when it is done
    },
    true
  )
  const send = (p: Partial<OpProgress>): void => {
    if (!wc.isDestroyed()) wc.send('fs:progress', { id: req.id, done: 0, total: 0, current: '', finished: false, ...p })
  }
  const results: OpResultItem[] = []
  const errors: string[] = []
  try {
    send({ current: t('項目を数えています…') })
    const counts: Tally[] = []
    for (const s of req.sources) counts.push(await countFiles(s, state))
    const total = counts.reduce((a, b) => a + b.n, 0)
    const bytesTotal = counts.reduce((a, b) => a + b.bytes, 0)
    // targets this operation already produced: two sources with the same name (search hits from different
    // folders) must not land on one another — the second would silently replace the first
    const claimed = new Set<string>()
    let done = 0
    let bytesDone = 0
    let bytesCurrent = 0
    let current = ''
    let lastSent = 0
    const report = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastSent < 150) return
      lastSent = now
      send({ done, total, current, bytesDone: Math.min(bytesDone + bytesCurrent, bytesTotal), bytesTotal })
    }
    const tick = (n = 1, bytes = 0): void => {
      done += n
      bytesDone += bytes
      bytesCurrent = 0
      report(done >= total)
    }
    const partial = (b: number): void => {
      bytesCurrent = b
      report()
    }
    report(true)

    for (let i = 0; i < req.sources.length; i++) {
      if (state.cancelled) break
      const src = req.sources[i]
      const name = path.basename(src)
      current = name
      const base = { done, bytes: bytesDone }
      try {
        let target = req.targets?.[i] ?? path.join(req.destDir, name)
        const st = await fs.lstat(src)
        const srcIsDir = st.isDirectory()
        if (req.kind === 'move' && samePath(target, src)) {
          results.push({ src, dest: target, overwrote: false, skipped: true })
          continue
        }
        if (srcIsDir && isInside(path.dirname(target), src)) {
          throw new Error(req.kind === 'copy' ? t('フォルダを自分自身の中にはコピーできません') : t('フォルダを自分自身の中には移動できません'))
        }
        let overwrote = false
        let merged = false
        const there = claimed.has(path.resolve(target).toLowerCase()) ? null : await fs.lstat(target).catch(() => null)
        if (claimed.has(path.resolve(target).toLowerCase())) {
          target = await uniqueName(target, srcIsDir)
        } else if (there) {
          if (req.kind === 'copy' && samePath(target, src)) {
            // copying into its own folder: always make a sibling copy (Explorer's "- コピー")
            target = await uniqueName(target, srcIsDir)
          } else if (req.policy === 'skip') {
            results.push({ src, dest: target, overwrote: false, skipped: true })
            continue
          } else if (req.policy === 'rename') {
            target = await uniqueName(target, srcIsDir)
          } else {
            // overwrite / newer: a file may replace a file and a folder may merge into a folder, nothing else
            if (there.isDirectory() !== srcIsDir) throw new Error(t('種類が異なる同名の項目があります'))
            // 新しい方だけ: an older (or the same) file stays; a folder merges and decides file by file
            if (req.policy === 'newer' && !srcIsDir && !isNewer(st, there)) {
              results.push({ src, dest: target, overwrote: false, skipped: true })
              continue
            }
            overwrote = true
            merged = srcIsDir
          }
        }
        claimed.add(path.resolve(target).toLowerCase())
        ctx = { state, policy: req.policy, tick, partial, notes: errors, base: path.dirname(src), stopCurrent: null }
        const c = ctx
        if (req.kind === 'move') await releaseWatches([src], () => moveOne(src, target, c, counts[i]))
        else await copyOne(src, target, c, false)
        results.push({ src, dest: target, overwrote, skipped: false, ...(merged ? { merged } : {}) })
      } catch (err) {
        if (!state.cancelled) errors.push(`${name}: ${await explain(err, src)}`)
      } finally {
        // keep the bar honest even when a source failed half-way
        if (done < base.done + counts[i].n) {
          done = base.done + counts[i].n
          bytesDone = base.bytes + counts[i].bytes
          bytesCurrent = 0
          report(true)
        }
      }
    }
    send({ done, total, current: '', finished: true, cancelled: state.cancelled, results, errors, bytesDone: Math.min(bytesDone, bytesTotal), bytesTotal })
  } catch (err) {
    send({ finished: true, error: describeError(err), results, errors })
  } finally {
    unregister()
  }
}

/** An item's name for a message: where it is under the operation's folder ("photos\2024\a.jpg"). */
function display(ctx: Ctx, p: string): string {
  return path.relative(ctx.base, p) || path.basename(p)
}

/** What went wrong with `p`, and when a file is in use, which program has it open (Restart Manager). */
export async function explain(err: unknown, p: string): Promise<string> {
  const msg = describeError(err)
  const code = (err as NodeJS.ErrnoException | null)?.code
  if ((code === 'EBUSY' || code === 'EPERM') && host.available()) {
    try {
      const who = await host.call<Array<{ app: string }>>('whoLocks', { paths: [p] }, 5000)
      const apps = [...new Set(who.map((w) => w.app).filter(Boolean))]
      if (apps.length) return msg + t('（{apps} が使用中）', { apps: apps.join(t('、')) })
    } catch {
      /* no answer: the plain message */
    }
  }
  return msg
}

/**
 * Copy `src` → `target`. With `deleteAfter` (cross-device or merge move) each file is removed as soon as
 * its copy succeeded and directories are removed only when they end up empty, so a skipped or failed file
 * always survives at its origin. Symlinks / junctions are skipped (never followed). One item that fails is reported
 * and the rest of the folder carries on (a locked desktop.ini must not end the copy of everything after it).
 */
async function copyOne(src: string, target: string, ctx: Ctx, deleteAfter: boolean): Promise<void> {
  const st = await fs.lstat(src)
  if (st.isSymbolicLink()) {
    // never followed (a junction loop, or a link into a huge tree); say so instead of reporting a full success
    ctx.notes.push(t('{name}: シンボリック リンク／ジャンクションはコピーしません', { name: display(ctx, src) }))
    ctx.tick()
    return
  }
  if (st.isDirectory()) {
    await fs.mkdir(target, { recursive: true })
    ctx.tick()
    for (const k of await fs.readdir(src)) {
      if (ctx.state.cancelled) return
      const from = path.join(src, k)
      try {
        await copyOne(from, path.join(target, k), ctx, deleteAfter)
      } catch (err) {
        if (ctx.state.cancelled) return
        ctx.notes.push(`${display(ctx, from)}: ${await explain(err, from)}`)
      }
    }
    if (deleteAfter) await fs.rmdir(src).catch(() => undefined) // stays if anything was skipped
    return
  }
  const existing = await fs.lstat(target).catch(() => null)
  if (existing && (ctx.policy === 'skip' || (ctx.policy === 'newer' && !isNewer(st, existing)))) {
    ctx.tick(1, st.size)
    return
  }
  if (deleteAfter) {
    // same device: a rename is instant and atomic
    try {
      if (existing) await replaceFile(src, target)
      else await fs.rename(src, target)
      ctx.tick(1, st.size)
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    }
  }
  await copyFileTo(src, target, !!existing, ctx)
  if (deleteAfter) await fs.unlink(src)
  ctx.tick(1, st.size)
}

/**
 * One file's bytes. Replacing a file goes through a name beside it and a swap at the end: a cancel or a failure
 * half-way leaves the file that was there as it was, instead of neither of the two.
 */
async function copyFileTo(src: string, target: string, replacing: boolean, ctx: Ctx): Promise<void> {
  const into = replacing ? `${target}.${process.pid}-${Date.now().toString(36)}.part` : target
  try {
    await copyBytes(src, into, ctx)
    if (replacing) await replaceFile(into, target)
  } catch (err) {
    // what this copy wrote (never the file it replaces; nor one that turned up under the name meanwhile)
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(into, { force: true }).catch(() => undefined)
    throw err
  }
}

/** The helper copies with CopyFileEx (progress, stops mid-file); Node's copyFile when it is not there. */
async function copyBytes(src: string, dst: string, ctx: Ctx): Promise<void> {
  if (host.available()) {
    const run = host.callStream<null>(
      'copyFile',
      { src, dst, overwrite: false },
      (ev) => {
        const d = (ev as { done?: unknown } | null)?.done
        if (typeof d === 'number') ctx.partial(d)
      },
      'copyCancel'
    )
    ctx.stopCurrent = run.cancel
    try {
      await run.result
      return
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
      // the helper went away mid-file: what it wrote is incomplete; start over below
      await fs.rm(dst, { force: true }).catch(() => undefined)
    } finally {
      ctx.stopCurrent = null
      ctx.partial(0)
    }
  }
  await fs.copyFile(src, dst, fsConstants.COPYFILE_EXCL)
}

/** Put `from` in place of `to`. A read-only `to` refuses to be replaced: lift that first (Explorer's "replace"
 *  does the same); if the swap still fails, `to` is left as it was. */
export async function replaceFile(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EPERM' && code !== 'EACCES') throw err
    const st = await fs.stat(to)
    if (st.mode & 0o200) throw err // not the read-only attribute: in use, or no permission
    await fs.chmod(to, 0o666)
    try {
      await fs.rename(from, to)
    } catch (err2) {
      await fs.chmod(to, 0o444).catch(() => undefined)
      throw err2
    }
  }
}

async function moveOne(src: string, target: string, ctx: Ctx, tally: Tally): Promise<void> {
  const st = await fs.lstat(src)
  const existing = await fs.lstat(target).catch(() => null)
  if (!existing || !st.isDirectory()) {
    // new name, or file over file (rename replaces the target atomically on Windows)
    try {
      if (existing) await replaceFile(src, target)
      else await fs.rename(src, target)
      ctx.tick(tally.n, tally.bytes)
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    }
  }
  // directory merge, or cross-device: copy + delete-as-you-go
  await copyOne(src, target, ctx, true)
}

function assertDeletable(p: string): void {
  if (isRootPath(p)) throw new Error(t('ドライブのルートは削除できません'))
}

async function eachPath(paths: string[], fn: (p: string) => Promise<void>): Promise<void> {
  const errors: string[] = []
  for (const p of paths) {
    try {
      assertDeletable(p)
      await fn(p)
    } catch (err) {
      errors.push(`${path.basename(p)}: ${await explain(err, p)}`)
    }
  }
  if (errors.length) throw new Error(t('{n} 件を削除できませんでした\n{list}', { n: errors.length, list: errors.slice(0, 8).join('\n') }))
}

/** false: the user cancelled Windows' own confirmation — not an error (items done before that are in the bin). */
export async function trashPaths(paths: string[]): Promise<boolean> {
  for (const p of paths) assertDeletable(p)
  return releaseWatches(paths, () => trashNow(paths))
}
async function trashNow(paths: string[]): Promise<boolean> {
  // one shell operation for the whole selection (per-item trashItem is slow for many files); it cannot take
  // paths beyond MAX_PATH, and a "too big for the recycle bin" warning may wait on the user → no timeout
  if (host.available() && paths.every((p) => p.length < 260)) {
    try {
      const r = await host.call<{ aborted?: boolean } | null>('trash', { paths, owner: host.ownerWindow() }, null)
      return !r?.aborted
    } catch (err) {
      if (!host.isHostFailure(err)) throw new Error(describeError(err))
    }
  }
  await eachPath(paths, (p) => shell.trashItem(p))
  return true
}

export function removePaths(paths: string[]): Promise<void> {
  return releaseWatches(paths, () => eachPath(paths, (p) => fs.rm(p, { recursive: true, force: true, maxRetries: 2 })))
}

// ---- directory watching (one watcher per path, refcounted) ----
//
// A watch holds a handle on the folder, and NTFS refuses to rename or move a folder while anything below it is
// open: showing D:\photos\2024\trip in one pane would block renaming D:\photos in the other pane, in Explorer, or
// ejecting the USB stick. So handles are held only while the window is in front (the user acts through the app,
// and the app's own renames / moves / deletes close the watches in their way first — `releaseWatches`). While the
// window is in the background the folders are polled instead: a folder's last-write time changes whenever an item
// in it is added, removed or renamed, and a stat holds nothing open.
interface WatchRec {
  dir: string
  w: FSWatcher | null
  refs: number
  timer: NodeJS.Timeout | null
  wc: WebContents
  /** last seen folder mtime while polling */
  mtime: number
  /** held off by an operation on this folder or above it */
  suspended: number
}
const watchers = new Map<string, WatchRec>()
const changeListeners = new Set<(dir: string) => void>()
let foreground = true
let poller: NodeJS.Timeout | null = null
const POLL_MS = 1500

/** Main-side subscribers (e.g. folder-size cache invalidation). */
export function onDirChanged(fn: (dir: string) => void): void {
  changeListeners.add(fn)
}

function changed(rec: WatchRec): void {
  if (rec.timer) clearTimeout(rec.timer)
  rec.timer = setTimeout(() => {
    rec.timer = null
    for (const fn of changeListeners) fn(rec.dir)
    if (!rec.wc.isDestroyed()) rec.wc.send('fs:changed', rec.dir)
  }, 250)
}

function open(rec: WatchRec): void {
  if (rec.w || !foreground || rec.suspended) return
  try {
    const w = fsWatch(rec.dir, { persistent: false }, () => changed(rec))
    w.on('error', () => {
      // the folder went away (deleted, drive removed): stop holding it; the pane finds out on its next listing
      w.close()
      if (rec.w === w) rec.w = null
      changed(rec)
    })
    rec.w = w
  } catch {
    /* unwatchable (e.g. drive root without permission) */
  }
}
function close(rec: WatchRec): void {
  rec.w?.close()
  rec.w = null
}

async function statMtime(dir: string): Promise<number> {
  try {
    return (await fs.stat(dir)).mtimeMs
  } catch {
    return -1
  }
}
function poll(): void {
  for (const rec of watchers.values()) {
    if (rec.suspended) continue
    void statMtime(rec.dir).then((m) => {
      if (rec.mtime !== m) {
        rec.mtime = m
        changed(rec)
      }
    })
  }
}

/** The window came to the front / went to the back (see above). */
export function setWatchForeground(on: boolean): void {
  if (foreground === on) return
  foreground = on
  if (on) {
    if (poller) clearInterval(poller)
    poller = null
    for (const rec of watchers.values()) {
      open(rec)
      changed(rec) // catch up with what polling cannot see (a file growing in place)
    }
  } else {
    for (const rec of watchers.values()) {
      close(rec)
      void statMtime(rec.dir).then((m) => (rec.mtime = m))
    }
    poller = setInterval(poll, POLL_MS)
  }
}

export function watchDir(dir: string, wc: WebContents): void {
  const key = dir.toLowerCase()
  const cur = watchers.get(key)
  if (cur) {
    cur.refs++
    cur.wc = wc // a reloaded renderer must keep receiving events
    return
  }
  const rec: WatchRec = { dir, w: null, refs: 1, timer: null, wc, mtime: -1, suspended: 0 }
  watchers.set(key, rec)
  open(rec)
  if (!foreground) void statMtime(dir).then((m) => (rec.mtime = m))
}

export function unwatchDir(dir: string, force = false): void {
  const key = dir.toLowerCase()
  const cur = watchers.get(key)
  if (!cur) return
  cur.refs--
  if (cur.refs <= 0 || force) {
    if (cur.timer) clearTimeout(cur.timer)
    close(cur)
    watchers.delete(key)
  }
}

/** Drop every watcher (renderer reloaded: its refcounts are gone). */
export function closeAllWatchers(): void {
  for (const rec of watchers.values()) {
    if (rec.timer) clearTimeout(rec.timer)
    close(rec)
  }
  watchers.clear()
}

/**
 * Let go of every watch on `paths` or below them for the duration of `fn` (renaming / moving / deleting a folder
 * that one of the panes shows the inside of), then pick them up again where the folders still exist.
 */
export async function releaseWatches<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const roots = paths.map((p) => path.resolve(p).toLowerCase())
  const hit = [...watchers.values()].filter((rec) => {
    const d = path.resolve(rec.dir).toLowerCase()
    return roots.some((r) => d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
  })
  for (const rec of hit) {
    rec.suspended++
    close(rec)
  }
  try {
    return await fn()
  } finally {
    for (const rec of hit) {
      rec.suspended--
      if (watchers.get(rec.dir.toLowerCase()) !== rec) continue // unwatched meanwhile
      open(rec)
      changed(rec)
    }
  }
}
