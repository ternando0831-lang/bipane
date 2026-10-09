// 中身が同じファイルを探す (F6, 0.14): files whose contents are the same, in a folder (and its subfolders). Three sieves,
// each reading only what the one before could not tell apart: the size (the listing has it), a hash of the first 64 KB,
// then a SHA-256 of the whole file. Online-only cloud files are not read (that would download them): they are counted
// and left out. The walk keeps the search's rules (hidden folders only while shown, never Windows' own, nor the
// folders in 高度な設定's list, nor links). Cancellable (fs.cancel with its id); progress goes to the page as it walks.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { WebContents } from 'electron'
import type { DupeGroup, DupeProgress, DupeRequest, DupeResult, Entry } from '@shared/types'
import { listDir } from './listing'
import { listDeadline, netCall } from './netguard'
import { skipsDir } from './search'
import { registerJob } from './fsops'
import { groupsOf } from './dupegroups'

/** files looked at, at most (a whole drive is not what this is for) */
export const DUPE_FILES_MAX = 300_000
const HEAD = 64 * 1024

export async function findDuplicates(req: DupeRequest, wc: WebContents): Promise<DupeResult> {
  const state = { cancelled: false }
  const done = registerJob(req.id, () => (state.cancelled = true))
  let lastSent = 0
  const progress = (p: Omit<DupeProgress, 'id'>, force = false): void => {
    const now = Date.now()
    if (!force && now - lastSent < 200) return
    lastSent = now
    if (!wc.isDestroyed()) wc.send('dupes:progress', { id: req.id, ...p })
  }
  try {
    // ---- walk ----
    const files: Entry[] = []
    let cloudSkipped = 0
    let truncated = false
    const queue = [req.root]
    for (let head = 0; head < queue.length && !state.cancelled && !truncated; head++) {
      const res = await netCall(queue[head], () => listDir(queue[head]), listDeadline()).catch(() => null)
      if (!res || res.error) continue
      for (const e of res.entries) {
        if (e.system || (!req.includeHidden && e.hidden) || e.isLink) continue
        if (e.isDir) {
          if (req.recursive && !skipsDir(e.name)) queue.push(e.path)
          continue
        }
        if (e.size < Math.max(1, req.minSize)) continue
        if (e.cloud === 1) {
          cloudSkipped++
          continue
        }
        files.push(e)
        if (files.length >= DUPE_FILES_MAX) truncated = true
      }
      progress({ phase: 'walk', done: files.length, total: 0 })
    }
    // ---- sieves ----
    const bySize = groupsOf(files, (e) => String(e.size))
    const candidates = bySize.flat()
    let bytesTotal = candidates.reduce((s, e) => s + Math.min(e.size, HEAD), 0)
    let bytesDone = 0
    const heads = new Map<Entry, string>()
    for (const e of candidates) {
      if (state.cancelled) break
      const h = await netCall(e.path, () => hashOf(e.path, HEAD, state), listDeadline()).catch(() => null)
      bytesDone += Math.min(e.size, HEAD)
      if (h) heads.set(e, h)
      progress({ phase: 'head', done: bytesDone, total: bytesTotal })
    }
    const byHead = bySize.flatMap((g) => groupsOf(g.filter((e) => heads.has(e)), (e) => heads.get(e)!))
    // a file of 64 KB or less was read whole already
    const needFull = byHead.flat().filter((e) => e.size > HEAD)
    bytesTotal = needFull.reduce((s, e) => s + e.size, 0)
    bytesDone = 0
    const fulls = new Map<Entry, string>()
    for (const e of needFull) {
      if (state.cancelled) break
      const h = await netCall(e.path, () => hashOf(e.path, Infinity, state), listDeadline()).catch(() => null)
      bytesDone += e.size
      if (h) fulls.set(e, h)
      progress({ phase: 'full', done: bytesDone, total: bytesTotal })
    }
    if (state.cancelled) return { groups: [], cancelled: true, scanned: files.length, cloudSkipped, truncated }
    const groups: DupeGroup[] = []
    for (const g of byHead) {
      const sure = g[0].size <= HEAD ? [g] : groupsOf(g.filter((e) => fulls.has(e)), (e) => fulls.get(e)!)
      for (const s of sure) groups.push({ size: s[0].size, paths: s.map((e) => e.path), mtimes: s.map((e) => e.mtime) })
    }
    // the most room to win first
    groups.sort((a, b) => b.size * (b.paths.length - 1) - a.size * (a.paths.length - 1))
    progress({ phase: 'done', done: 0, total: 0 }, true)
    return { groups, cancelled: false, scanned: files.length, cloudSkipped, truncated }
  } finally {
    done()
  }
}

/** SHA-256 of the first `max` bytes (Infinity: all); stops when cancelled */
function hashOf(p: string, max: number, state: { cancelled: boolean }): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const s = createReadStream(p, max === Infinity ? {} : { start: 0, end: max - 1 })
    s.on('data', (chunk) => {
      if (state.cancelled) return void s.destroy(new Error('cancelled'))
      h.update(chunk)
    })
    s.on('error', reject)
    s.on('end', () => resolve(h.digest('hex')))
  })
}
