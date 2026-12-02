import { api } from './api'
import { uid } from './format'
import { tune } from './tune'

/** Renderer-side view of folder totals: one shared cache, listeners re-render whatever shows the folder. */
export interface FolderSize {
  bytes: number
  files: number
  dirs: number
  done: boolean
  error?: string
  /** when it finished (ms); a total older than TTL is counted again on the next request */
  at?: number
  /** something in the folder changed after it was counted: the total is from before (shown so, counted again on the
   *  next request) */
  stale?: boolean
}
const TTL = 60_000
const SIZES_MAX = 2000

const sizes = new Map<string, FolderSize>()
/** Evict expired completed entries and enforce LRU size bound without touching in-flight walks. */
function trimSizes(): void {
  if (sizes.size <= SIZES_MAX) return
  const now = Date.now()
  for (const [k, v] of sizes) {
    if (v.done && now - (v.at ?? 0) >= TTL) sizes.delete(k)
  }
  if (sizes.size <= SIZES_MAX) return
  for (const [k, v] of sizes) {
    if (sizes.size <= SIZES_MAX) break
    if (v.done) sizes.delete(k)
  }
}
function setSize(k: string, v: FolderSize): void {
  sizes.delete(k)
  sizes.set(k, v)
  trimSizes()
}
/** running walks: id → who wants them */
const jobs = new Map<string, Waiting>()
const listeners = new Set<(path: string, s: FolderSize | undefined) => void>()

const key = (p: string): string => p.toLowerCase()

export function folderSize(path: string): FolderSize | undefined {
  return sizes.get(key(path))
}
export function onSizeUpdate(cb: (path: string, s: FolderSize | undefined) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/**
 * Start a computation for `path`, or reuse one in flight / finished within the last minute. `fresh`: the user asked
 * again (Alt+S, 計算する) — count again unless it finished a moment ago. The last total stays on screen meanwhile.
 */
export function requestSize(path: string, fresh = false, owner?: object): void {
  const k = key(path)
  const cur = sizes.get(k)
  if (cur && !cur.done) {
    // in flight (queued or running); one more view waits for it
    const w = waiting.find((x) => key(x.path) === k) ?? incoming.find((x) => key(x.path) === k) ?? [...jobs.values()].find((x) => key(x.path) === k)
    if (w) {
      if (owner) w.owners.add(owner)
      else w.outright = true
    }
    return
  }
  if (cur && !cur.error && !cur.stale && Date.now() - (cur.at ?? 0) < (fresh ? 3000 : TTL)) return
  setSize(k, cur && !cur.error ? { ...cur, done: false, stale: false } : { bytes: 0, files: 0, dirs: 0, done: false })
  incoming.push({ path, owners: owner ? new Set([owner]) : new Set(), outright: !owner })
  if (incoming.length === 1) queueMicrotask(takeIncoming)
}

// At most a few walks at once: 容量の内訳 asks for every subfolder of a folder at the same time, and each walk runs
// its own workers in the main process — dozens in parallel fought over the disk and flooded the progress channel.
// (高度な設定 → フォルダーの大きさを同時に数える数: 3 by default)
const maxRunning = (): number => tune.dirSizeJobs
/** who still wants it: views that asked (dropWaiting takes theirs out), and whether someone asked outright (Alt+S, the
 *  preview's 計算する — taken back only by cancelSize) */
interface Waiting {
  path: string
  owners: Set<object>
  outright: boolean
}
const waiting: Waiting[] = []
const incoming: Waiting[] = []
/**
 * The newest requests go first — what the user is looking at now (the folder just opened in 容量の内訳, Alt+S) must
 * not wait behind the folders of one left a minute ago — but one batch (a folder's subfolders) keeps its order.
 */
function takeIncoming(): void {
  waiting.unshift(...incoming.splice(0))
  pump()
}
function pump(): void {
  while (jobs.size < maxRunning() && waiting.length) {
    const w = waiting.shift()!
    const id = uid()
    jobs.set(id, w)
    // (always counted anew: this side has decided it is due — its own minute passed, it was marked stale, or asked again
    // — and the main process's minute gave the old total back as new, the mark gone: R5)
    void api.fs.dirSize({ id, path: w.path, fresh: true }).catch(() => {
      if (!jobs.has(id)) return
      jobs.delete(id)
      const k = key(w.path)
      sizes.delete(k)
      for (const cb of listeners) cb(w.path, undefined)
      pump()
    })
  }
}

/**
 * `owner` no longer needs these folders (the 容量の内訳 view it asked for was left): drop the requests that have not
 * started and nobody else wants — another tab or pane may show the same folder. Running walks finish: their totals
 * are still useful, and the queue behind them is short. A folder counted before keeps its last total.
 */
export function dropWaiting(paths: string[], owner: object): void {
  const drop = new Set(paths.map(key))
  for (const list of [waiting, incoming]) {
    for (let i = list.length - 1; i >= 0; i--) {
      const w = list[i]
      const k = key(w.path)
      if (!drop.has(k)) continue
      w.owners.delete(owner)
      if (w.owners.size || w.outright) continue
      list.splice(i, 1)
      const cur = sizes.get(k)
      if (cur && !cur.done) {
        if (cur.at) {
          const next: FolderSize = { ...cur, done: true }
          sizes.set(k, next)
          for (const cb of listeners) cb(w.path, next)
        } else {
          sizes.delete(k)
          for (const cb of listeners) cb(w.path, undefined)
        }
      }
    }
  }
}

/**
 * The outright request for `path` is taken back (the folder it was asked from was left). A view that still wants the
 * total (容量の内訳 in the other pane, on the same folder) keeps it counting — it stayed at "…" for good before.
 */
export function cancelSize(path: string): void {
  const k = key(path)
  let stopped = false
  for (const list of [waiting, incoming]) {
    for (let i = list.length - 1; i >= 0; i--) {
      const w = list[i]
      if (key(w.path) !== k) continue
      w.outright = false
      if (w.owners.size) continue
      list.splice(i, 1)
      stopped = true
    }
  }
  for (const [id, w] of jobs) {
    if (key(w.path) !== k) continue
    w.outright = false
    if (w.owners.size) continue
    void api.fs.cancel(id)
    jobs.delete(id)
    stopped = true
  }
  const cur = sizes.get(k)
  if (stopped && cur && !cur.done) {
    if (cur.at) {
      const next: FolderSize = { ...cur, done: true }
      sizes.set(k, next)
      for (const cb of listeners) cb(path, next)
    } else {
      sizes.delete(k)
      for (const cb of listeners) cb(path, undefined)
    }
  }
  pump()
}

/** Drop what we know about `path` (its contents changed). */
export function forgetSize(path: string): void {
  const k = key(path)
  for (const p of [...sizes.keys()]) {
    if (p === k || p.startsWith(k.endsWith('\\') ? k : k + '\\')) sizes.delete(p)
  }
}

/**
 * Something changed in these folders (a watched folder told so, an operation wrote there): their totals, and the totals
 * of every folder they are in, are from before. They stay on show, marked, and count again when next asked for — a
 * total counted once stayed as it was for good (forgetSize was called nowhere).
 */
export function staleSizes(dirs: string[]): void {
  if (!sizes.size) return
  const changed: Array<[string, FolderSize]> = []
  for (const d of dirs) {
    const k = key(d).replace(/\\+$/, '')
    for (const [p, s] of sizes) {
      if (!s.done || s.stale || s.error) continue
      // the folder itself, or one it is in (C:\a holds C:\a\b; a drive root "c:" holds everything on it)
      const q = p.replace(/\\+$/, '')
      if (k === q || k.startsWith(q + '\\')) changed.push([p, { ...s, stale: true }])
    }
  }
  for (const [p, s] of changed) {
    sizes.set(p, s)
    for (const cb of listeners) cb(p, s)
  }
}

// a folder on show changed (the panes watch theirs): its total and its parents' are from before now
api.fs.onChanged((dir) => staleSizes([dir]))

api.fs.onDirSize((p) => {
  // a walk this side already let go of (cancelled): its last messages must not overwrite a newer one for the folder
  if (!jobs.has(p.id)) return
  const k = key(p.path)
  if (p.error === 'cancelled') {
    sizes.delete(k)
    jobs.delete(p.id)
    for (const cb of listeners) cb(p.path, undefined)
    pump()
    return
  }
  const s: FolderSize = { bytes: p.bytes, files: p.files, dirs: p.dirs, done: p.done, error: p.error, at: p.done ? Date.now() : undefined }
  setSize(k, s)
  if (p.done) {
    jobs.delete(p.id)
    pump()
  }
  for (const cb of listeners) cb(p.path, s)
})
