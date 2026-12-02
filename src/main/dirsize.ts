import { WebContents } from 'electron'
import type { DirListing, DirSizeProgress } from '@shared/types'
import { isMtpPath } from '@shared/mtp'
import { A_DIRECTORY, TAG_MOUNT_POINT, TAG_SYMLINK } from '@shared/rows'
import { t } from '@shared/i18n'
import { describeError, listRaw } from './listing'
import { joinPrefix } from './rows'
import { onDirChanged, registerJob } from './fsops'
import { listDeadline, netCall } from './netguard'

interface Cached {
  bytes: number
  files: number
  dirs: number
  at: number
}

const TTL = 60_000
const CACHE_MAX = 2000
const cache = new Map<string, Cached>()

function setCache(key: string, v: Cached): void {
  cache.delete(key)
  cache.set(key, v)
  if (cache.size <= CACHE_MAX) return
  const now = Date.now()
  for (const [k, c] of cache) {
    if (now - c.at >= TTL) cache.delete(k)
  }
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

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
export async function dirSize(req: { id: string; path: string; fresh?: boolean }, wc: WebContents): Promise<void> {
  const key = req.path.toLowerCase()
  const send = (p: Partial<DirSizeProgress>): void => {
    if (!wc.isDestroyed()) wc.send('fs:dirSize', { id: req.id, path: req.path, bytes: 0, files: 0, dirs: 0, done: false, ...p })
  }
  if (isMtpPath(req.path)) {
    send({ done: true, error: t('ポータブル デバイスではフォルダーのサイズを計算できません') })
    return
  }
  // `fresh`: the page knows the total is from before (a drop onto the folder's row, a delete from a search's results —
  // changes the watches here do not see) or was asked again: the minute kept here gave it back as new (R5)
  const hit = req.fresh === true ? undefined : cache.get(key)
  if (hit && Date.now() - hit.at < TTL) {
    cache.delete(key)
    cache.set(key, hit)
    send({ bytes: hit.bytes, files: hit.files, dirs: hit.dirs, done: true })
    return
  }
  if (hit) cache.delete(key)
  let cancelled = false
  const unregister = registerJob(req.id, () => {
    cancelled = true
  })
  let bytes = 0
  let files = 0
  let dirs = 0
  let last = Date.now()
  const stack = [req.path]
  // the pane's own listing (sizes come with the names: no stat per file), a few folders at a time; links and
  // junctions are never followed, a folder that cannot be read is skipped and the rest still counted
  const worker = async (): Promise<void> => {
    while (!cancelled) {
      const dir = stack.pop()
      if (dir === undefined) {
        if (busy === 0) return
        await new Promise((r) => setTimeout(r, 5)) // another worker may still add folders
        continue
      }
      busy++
      try {
        // (a server that stops answering: left alone at once, not 60 seconds per folder still to count — R5)
        const res = await netCall(dir, () => listRaw(dir), listDeadline(), (r) => (r.error && !r.denied ? r.errorCode || true : false)).catch(
          (): DirListing => ({ path: dir, entries: [] })
        )
        if (res.rows) {
          const prefix = res.prefix ?? joinPrefix(dir)
          for (const r of res.rows) {
            const tag = r[5]
            if (tag === TAG_MOUNT_POINT || tag === TAG_SYMLINK) continue
            if (r[1] & A_DIRECTORY) {
              dirs++
              stack.push(prefix + r[0])
            } else {
              files++
              bytes += r[2]
            }
          }
        } else {
          for (const e of res.entries) {
            if (e.isLink) continue
            if (e.isDir) {
              dirs++
              stack.push(e.path)
            } else {
              files++
              bytes += e.size
            }
          }
        }
      } finally {
        busy--
      }
      if (Date.now() - last > 200) {
        last = Date.now()
        send({ bytes, files, dirs })
      }
    }
  }
  let busy = 0
  try {
    await Promise.all([worker(), worker(), worker(), worker()])
    if (cancelled) {
      send({ bytes, files, dirs, done: true, error: 'cancelled' })
    } else {
      setCache(key, { bytes, files, dirs, at: Date.now() })
      send({ bytes, files, dirs, done: true })
    }
  } catch (err) {
    send({ bytes, files, dirs, done: true, error: describeError(err) })
  } finally {
    unregister()
  }
}
