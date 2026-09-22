import { api } from './api'
import { uid } from './format'

/** Renderer-side view of folder totals: one shared cache, listeners re-render whatever shows the folder. */
export interface FolderSize {
  bytes: number
  files: number
  dirs: number
  done: boolean
  error?: string
}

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

/** Start (or reuse) a computation for `path`. */
export function requestSize(path: string): void {
  const k = key(path)
  const cur = sizes.get(k)
  if (cur && (cur.done ? !cur.error : true)) return // finished or in flight
  const id = uid()
  jobs.set(id, path)
  sizes.set(k, { bytes: 0, files: 0, dirs: 0, done: false })
  void api.fs.dirSize({ id, path })
}

export function cancelSize(path: string): void {
  const k = key(path)
  for (const [id, p] of jobs) {
    if (key(p) === k) {
      void api.fs.cancel(id)
      jobs.delete(id)
    }
  }
  const cur = sizes.get(k)
  if (cur && !cur.done) sizes.delete(k)
}

/** Drop what we know about `path` (its contents changed). */
export function forgetSize(path: string): void {
  const k = key(path)
  for (const p of [...sizes.keys()]) {
    if (p === k || p.startsWith(k.endsWith('\\') ? k : k + '\\')) sizes.delete(p)
  }
}

api.fs.onDirSize((p) => {
  const k = key(p.path)
  if (p.error === 'cancelled') {
    sizes.delete(k)
    jobs.delete(p.id)
    return
  }
  const s: FolderSize = { bytes: p.bytes, files: p.files, dirs: p.dirs, done: p.done, error: p.error }
  sizes.set(k, s)
  if (p.done) jobs.delete(p.id)
  for (const cb of listeners) cb(p.path, s)
})
