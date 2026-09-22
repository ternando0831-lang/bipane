import { promises as fs } from 'node:fs'
import path from 'node:path'
import { WebContents } from 'electron'
import type { DirSizeProgress } from '@shared/types'
import { describeError } from './listing'
import { onDirChanged, registerJob } from './fsops'

interface Cached {
  bytes: number
  files: number
  dirs: number
  at: number
}

const TTL = 60_000
const cache = new Map<string, Cached>()

// a change anywhere below a cached folder makes its total stale
onDirChanged((dir) => {
  const d = dir.toLowerCase()
  for (const key of [...cache.keys()]) {
    if (d === key || d.startsWith(key.endsWith('\\') ? key : key + '\\')) cache.delete(key)
  }
})

/**
 * Walk `req.path` iteratively (no recursion, links are never followed) and report the running total
 * every 200 ms on `fs:dirSize`. Cancelled through the shared job registry.
 */
export async function dirSize(req: { id: string; path: string }, wc: WebContents): Promise<void> {
  const key = req.path.toLowerCase()
  const send = (p: Partial<DirSizeProgress>): void => {
    if (!wc.isDestroyed()) wc.send('fs:dirSize', { id: req.id, path: req.path, bytes: 0, files: 0, dirs: 0, done: false, ...p })
  }
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) {
    send({ bytes: hit.bytes, files: hit.files, dirs: hit.dirs, done: true })
    return
  }
  let cancelled = false
  const unregister = registerJob(req.id, () => {
    cancelled = true
  })
  let bytes = 0
  let files = 0
  let dirs = 0
  let last = Date.now()
  const stack = [req.path]
  try {
    while (stack.length && !cancelled) {
      const dir = stack.pop()!
      let dirents
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        continue // access denied etc.: skip the branch, keep counting the rest
      }
      for (const d of dirents) {
        if (cancelled) break
        const full = path.join(dir, d.name)
        if (d.isSymbolicLink()) continue
        if (d.isDirectory()) {
          dirs++
          stack.push(full)
        } else if (d.isFile()) {
          files++
          try {
            bytes += (await fs.stat(full)).size
          } catch {
            /* vanished meanwhile */
          }
        }
        if (Date.now() - last > 200) {
          last = Date.now()
          send({ bytes, files, dirs })
        }
      }
    }
    if (cancelled) {
      send({ bytes, files, dirs, done: true, error: 'cancelled' })
    } else {
      cache.set(key, { bytes, files, dirs, at: Date.now() })
      send({ bytes, files, dirs, done: true })
    }
  } catch (err) {
    send({ bytes, files, dirs, done: true, error: describeError(err) })
  } finally {
    unregister()
  }
}
