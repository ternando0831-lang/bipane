import { WebContents } from 'electron'
import type { Entry, SearchRequest } from '@shared/types'
import { listDir } from './listing'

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

  let types: Record<string, string> = {}
  const flush = (): void => {
    if (batch.length && !wc.isDestroyed()) wc.send('search:batch', { id: req.id, hits: batch, types })
    batch = []
    types = {}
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
      // the same listing the panes use: real hidden / system attributes (a dot name is not hidden, AppData is),
      // sizes and dates in one pass, and Windows' type names for the 種類 column
      const res = await listDir(dir)
      if (res.error) continue
      if (res.types) Object.assign(types, res.types)
      for (const e of res.entries) {
        if (state.cancelled || truncated) break
        scanned++
        if (match(e.name)) {
          batch.push(e)
          found++
          if (found >= req.maxResults) truncated = true
        }
        // never into protected OS folders, and into hidden ones only while hidden items are shown
        if (e.isDir && !e.isLink && !e.system && !SKIP_DIRS.has(e.name.toLowerCase()) && (req.includeHidden || !e.hidden)) {
          queue.push(e.path)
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
