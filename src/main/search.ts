import { promises as fs } from 'node:fs'
import path from 'node:path'
import { WebContents } from 'electron'
import type { Entry, SearchRequest } from '@shared/types'
import { entryFromDirent, isHiddenName } from './listing'

const active = new Map<string, { cancelled: boolean }>()

export function cancelSearch(id: string): void {
  const s = active.get(id)
  if (s) s.cancelled = true
}

const SKIP_DIRS = new Set(['node_modules', '.git', '$recycle.bin', 'system volume information', 'windows.old'])

/** Case-insensitive match. Supports `*` and `?` wildcards; otherwise substring. */
function makeMatcher(query: string): (name: string) => boolean {
  const q = query.trim().toLowerCase()
  if (!q) return () => false
  if (q.includes('*') || q.includes('?')) {
    const re = new RegExp('^' + q.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
    return (n) => re.test(n.toLowerCase())
  }
  return (n) => n.toLowerCase().includes(q)
}

export async function startSearch(req: SearchRequest, wc: WebContents): Promise<void> {
  const state = { cancelled: false }
  active.set(req.id, state)
  const match = makeMatcher(req.query)
  let batch: Entry[] = []
  let scanned = 0
  let found = 0
  let truncated = false
  let lastFlush = Date.now()

  const flush = (): void => {
    if (batch.length && !wc.isDestroyed()) wc.send('search:batch', { id: req.id, hits: batch })
    batch = []
    lastFlush = Date.now()
  }

  // breadth-first so shallow hits arrive first (index pointer: shift() on a huge array is O(n))
  const queue: string[] = [req.root]
  let head = 0
  let dirsDone = 0
  try {
    while (head < queue.length && !state.cancelled && !truncated) {
      const dir = queue[head++]
      if (head > 4096) {
        queue.splice(0, head)
        head = 0
      }
      let dirents
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const d of dirents) {
        if (state.cancelled || truncated) break
        scanned++
        const full = path.join(dir, d.name)
        if (match(d.name)) {
          const e = await entryFromDirent(dir, d)
          if (e) {
            batch.push(e)
            found++
            if (found >= req.maxResults) truncated = true
          }
        }
        if (
          d.isDirectory() &&
          !d.isSymbolicLink() &&
          !SKIP_DIRS.has(d.name.toLowerCase()) &&
          (req.includeHidden || !isHiddenName(d.name))
        ) {
          queue.push(full)
        }
        if (batch.length >= 50 || Date.now() - lastFlush > 150) flush()
      }
      // let IPC / other handlers breathe now and then
      if (++dirsDone % 50 === 0) await new Promise((r) => setImmediate(r))
    }
    flush()
    if (!wc.isDestroyed()) wc.send('search:done', { id: req.id, scanned, truncated })
  } catch (err) {
    flush()
    if (!wc.isDestroyed()) wc.send('search:done', { id: req.id, scanned, truncated, error: String(err) })
  } finally {
    active.delete(req.id)
  }
}
