import { api } from './api'
import { uid } from './format'

/** Renderer-side view of folder totals: one shared cache, listeners re-render whatever shows the folder. */
export interface FolderSize {
  bytes: number
  files: number
  dirs: number
  done: boolean
  error?: string
  /** when it finished (ms); a total older than TTL is counted again on the next request */
  at?: number
}
const TTL = 60_000

const sizes = new Map<string, FolderSize>()
const jobs = new Map<string, string>() // id → path
const listeners = new Set<(path: string, s: FolderSize) => void>()

const key = (p: string): string => p.toLowerCase()

export function folderSize(path: string): FolderSize | undefined {
  return sizes.get(key(path))
}
export function onSizeUpdate(cb: (path: string, s: FolderSize) => void): () => void {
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
    // in flight; one more view waits for it (a request with no owner — Alt+S, the preview — is never dropped)
    const w = waiting.find((x) => key(x.path) === k) ?? incoming.find((x) => key(x.path) === k)
    if (w && w.owners) {
      if (owner) w.owners.add(owner)
      else w.owners = null
    }
    return
  }
  if (cur && !cur.error && Date.now() - (cur.at ?? 0) < (fresh ? 3000 : TTL)) return
  sizes.set(k, cur && !cur.error ? { ...cur, done: false } : { bytes: 0, files: 0, dirs: 0, done: false })
  incoming.push({ path, owners: owner ? new Set([owner]) : null })
  if (incoming.length === 1) queueMicrotask(takeIncoming)
}

// At most a few walks at once: 容量の内訳 asks for every subfolder of a folder at the same time, and each walk runs
// its own workers in the main process — dozens in parallel fought over the disk and flooded the progress channel.
const MAX_RUNNING = 3
/** who still wants it: views that asked (dropWaiting takes theirs out), or null when someone asked outright */
interface Waiting {
  path: string
  owners: Set<object> | null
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
  while (jobs.size < MAX_RUNNING && waiting.length) {
    const path = waiting.shift()!.path
    const id = uid()
    jobs.set(id, path)
    void api.fs.dirSize({ id, path })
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
      if (!drop.has(k) || !w.owners) continue
      w.owners.delete(owner)
      if (w.owners.size) continue
      list.splice(i, 1)
      const cur = sizes.get(k)
      if (cur && !cur.done) {
        if (cur.at) sizes.set(k, { ...cur, done: true })
        else sizes.delete(k)
      }
    }
  }
}

export function cancelSize(path: string): void {
  const k = key(path)
  for (const list of [waiting, incoming]) for (let i = list.length - 1; i >= 0; i--) if (key(list[i].path) === k) list.splice(i, 1)
  for (const [id, p] of jobs) {
    if (key(p) === k) {
      void api.fs.cancel(id)
      jobs.delete(id)
    }
  }
  const cur = sizes.get(k)
  if (cur && !cur.done) sizes.delete(k)
  pump()
}

/** Drop what we know about `path` (its contents changed). */
export function forgetSize(path: string): void {
  const k = key(path)
  for (const p of [...sizes.keys()]) {
    if (p === k || p.startsWith(k.endsWith('\\') ? k : k + '\\')) sizes.delete(p)
  }
}

api.fs.onDirSize((p) => {
  // a walk this side already let go of (cancelled): its last messages must not overwrite a newer one for the folder
  if (!jobs.has(p.id)) return
  const k = key(p.path)
  if (p.error === 'cancelled') {
    sizes.delete(k)
    jobs.delete(p.id)
    pump()
    return
  }
  const s: FolderSize = { bytes: p.bytes, files: p.files, dirs: p.dirs, done: p.done, error: p.error, at: p.done ? Date.now() : undefined }
  sizes.set(k, s)
  if (p.done) {
    jobs.delete(p.id)
    pump()
  }
  for (const cb of listeners) cb(p.path, s)
})
