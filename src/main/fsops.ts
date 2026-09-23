import { promises as fs, watch as fsWatch, FSWatcher } from 'node:fs'
import path from 'node:path'
import { shell, WebContents } from 'electron'
import type { ConflictPolicy, OpProgress, OpRequest, OpResultItem } from '@shared/types'
import { t } from '@shared/i18n'
import { describeError } from './listing'
import * as host from './shellhost'

// ---- cancellable jobs (copy / move now; archives and folder sizes reuse this) ----
const jobs = new Map<string, () => void>()

/** Register a cancel hook for `id`; returns the unregister function. */
export function registerJob(id: string, onCancel: () => void): () => void {
  jobs.set(id, onCancel)
  return () => {
    if (jobs.get(id) === onCancel) jobs.delete(id)
  }
}

export function cancelOp(id: string): void {
  jobs.get(id)?.()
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

export async function checkConflicts(sources: string[], destDir: string): Promise<string[]> {
  const hits = await Promise.all(
    sources.map(async (src) => ((await pathExists(path.join(destDir, path.basename(src)))) ? path.basename(src) : null))
  )
  return hits.filter((n): n is string => n !== null)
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

async function countFiles(p: string, state?: { cancelled: boolean }): Promise<number> {
  try {
    const st = await fs.lstat(p)
    if (!st.isDirectory()) return 1
    const kids = await fs.readdir(p)
    let n = 1
    for (const k of kids) {
      if (state?.cancelled) break // a huge tree or a slow share: 中止 must not wait for the count
      n += await countFiles(path.join(p, k), state)
    }
    return n
  } catch {
    return 1
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

interface Ctx {
  state: { cancelled: boolean }
  policy: ConflictPolicy
  tick: (n?: number) => void
  /** items left alone on purpose (links), reported with the failures */
  notes: string[]
}

export async function runOp(req: OpRequest, wc: WebContents): Promise<void> {
  const state = { cancelled: false }
  const unregister = registerJob(req.id, () => {
    state.cancelled = true
  })
  const send = (p: Partial<OpProgress>): void => {
    if (!wc.isDestroyed()) wc.send('fs:progress', { id: req.id, done: 0, total: 0, current: '', finished: false, ...p })
  }
  const results: OpResultItem[] = []
  const errors: string[] = []
  try {
    send({ current: t('項目を数えています…') })
    const counts: number[] = []
    for (const s of req.sources) counts.push(await countFiles(s, state))
    const total = counts.reduce((a, b) => a + b, 0)
    // targets this operation already produced: two sources with the same name (search hits from different
    // folders) must not land on one another — the second would silently replace the first
    const claimed = new Set<string>()
    let done = 0
    let lastSent = 0
    const tick = (n = 1): void => {
      done += n
      if (done - lastSent >= 8 || done >= total) {
        lastSent = done
        send({ done, total, current: '' })
      }
    }
    send({ done: 0, total, current: '' })

    for (let i = 0; i < req.sources.length; i++) {
      if (state.cancelled) break
      const src = req.sources[i]
      const name = path.basename(src)
      const base = done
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
        if (claimed.has(path.resolve(target).toLowerCase())) {
          target = await uniqueName(target, srcIsDir)
        } else if (await pathExists(target)) {
          if (req.kind === 'copy' && samePath(target, src)) {
            // copying into its own folder: always make a sibling copy (Explorer's "- コピー")
            target = await uniqueName(target, srcIsDir)
          } else if (req.policy === 'skip') {
            results.push({ src, dest: target, overwrote: false, skipped: true })
            continue
          } else if (req.policy === 'rename') {
            target = await uniqueName(target, srcIsDir)
          } else {
            // overwrite: a file may replace a file and a folder may merge into a folder, nothing else
            const tst = await fs.lstat(target)
            if (tst.isDirectory() !== srcIsDir) throw new Error(t('種類が異なる同名の項目があります'))
            overwrote = true
            merged = srcIsDir
          }
        }
        claimed.add(path.resolve(target).toLowerCase())
        const ctx: Ctx = { state, policy: req.policy, tick, notes: errors }
        if (req.kind === 'move') await releaseWatches([src], () => moveOne(src, target, ctx, counts[i]))
        else await copyOne(src, target, ctx, false)
        results.push({ src, dest: target, overwrote, skipped: false, ...(merged ? { merged } : {}) })
      } catch (err) {
        errors.push(`${name}: ${describeError(err)}`)
      } finally {
        // keep the bar honest even when a source failed half-way
        if (done < base + counts[i]) {
          done = base + counts[i]
          lastSent = done
          send({ done, total, current: '' })
        }
      }
    }
    send({ done, total, current: '', finished: true, cancelled: state.cancelled, results, errors })
  } catch (err) {
    send({ finished: true, error: describeError(err), results, errors })
  } finally {
    unregister()
  }
}

/**
 * Copy `src` → `target`. With `deleteAfter` (cross-device or merge move) each file is removed as soon as
 * its copy succeeded and directories are removed only when they end up empty, so a skipped or failed file
 * always survives at its origin. Symlinks / junctions are skipped (never followed).
 */
async function copyOne(src: string, target: string, ctx: Ctx, deleteAfter: boolean): Promise<void> {
  const st = await fs.lstat(src)
  if (st.isSymbolicLink()) {
    // never followed (a junction loop, or a link into a huge tree); say so instead of reporting a full success
    ctx.notes.push(t('{name}: シンボリック リンク／ジャンクションはコピーしません', { name: path.basename(src) }))
    ctx.tick()
    return
  }
  if (st.isDirectory()) {
    await fs.mkdir(target, { recursive: true })
    ctx.tick()
    for (const k of await fs.readdir(src)) {
      if (ctx.state.cancelled) return
      await copyOne(path.join(src, k), path.join(target, k), ctx, deleteAfter)
    }
    if (deleteAfter) await fs.rmdir(src).catch(() => undefined) // stays if anything was skipped
    return
  }
  const existed = await pathExists(target)
  if (ctx.policy === 'skip' && existed) {
    ctx.tick()
    return
  }
  if (deleteAfter) {
    // same device: a rename is instant and atomic
    try {
      await fs.rename(src, target)
      ctx.tick()
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    }
  }
  try {
    await fs.copyFile(src, target)
  } catch (err) {
    if (!existed) await fs.unlink(target).catch(() => undefined) // no half-written leftovers
    throw err
  }
  if (deleteAfter) await fs.unlink(src)
  ctx.tick()
}

async function moveOne(src: string, target: string, ctx: Ctx, count: number): Promise<void> {
  const st = await fs.lstat(src)
  const exists = await pathExists(target)
  if (!exists || !st.isDirectory()) {
    // new name, or file over file (rename replaces the target atomically on Windows)
    try {
      await fs.rename(src, target)
      ctx.tick(count)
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
      errors.push(`${path.basename(p)}: ${describeError(err)}`)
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
