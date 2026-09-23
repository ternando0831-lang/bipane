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
export function requestSize(path: string, fresh = false): void {
  const k = key(path)
  const cur = sizes.get(k)
  if (cur && !cur.done) return // in flight
  if (cur && !cur.error && Date.now() - (cur.at ?? 0) < (fresh ? 3000 : TTL)) return
  sizes.set(k, cur && !cur.error ? { ...cur, done: false } : { bytes: 0, files: 0, dirs: 0, done: false })
  // the newest request goes first: what the user is looking at now (the folder just opened in 容量の内訳, Alt+S) must
  // not wait behind the folders of one left a minute ago
  waiting.unshift(path)
  pump()
}

// At most a few walks at once: 容量の内訳 asks for every subfolder of a folder at the same time, and each walk runs
// its own workers in the main process — dozens in parallel fought over the disk and flooded the progress channel.
const MAX_RUNNING = 3
const waiting: string[] = []
function pump(): void {
  while (jobs.size < MAX_RUNNING && waiting.length) {
    const path = waiting.shift()!
    const id = uid()
    jobs.set(id, path)
    void api.fs.dirSize({ id, path })
  }
}

/** Drop the requests for these folders that have not started yet (a 容量の内訳 view that was left). Running walks
 *  finish: their totals are still useful, and the queue behind them is short. */
export function dropWaiting(paths: string[]): void {
  const drop = new Set(paths.map(key))
  for (let i = waiting.length - 1; i >= 0; i--) {
    const k = key(waiting[i])
    if (!drop.has(k)) continue
    waiting.splice(i, 1)
    const cur = sizes.get(k)
    if (cur && !cur.done) sizes.delete(k)
  }
}

export function cancelSize(path: string): void {
  const k = key(path)
  for (let i = waiting.length - 1; i >= 0; i--) if (key(waiting[i]) === k) waiting.splice(i, 1)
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
