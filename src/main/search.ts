import { promises as fs } from 'node:fs'
import { WebContents } from 'electron'
import type { Entry, EverythingStatus, SearchRequest } from '@shared/types'
import { nameMatcher } from '@shared/textmatch'
import { isMtpPath } from '@shared/mtp'
import { describeError, entryFromRow, listDir, typeNamesFor } from './listing'
import { listMtpDir } from './mtpfs'
import * as host from './shellhost'
import { listDeadline, netCall } from './netguard'
import { DEFAULT_SKIP_DIRS, FORCED_SKIP_DIRS } from '@shared/tuning'

const active = new Map<string, { cancelled: boolean }>()

export function cancelSearch(id: string): void {
  const s = active.get(id)
  if (s) s.cancelled = true
}

/** Folders the walk never enters (lower case): Windows' own always, and the user's list (高度な設定 → 検索) */
let SKIP_DIRS = new Set([...DEFAULT_SKIP_DIRS, ...FORCED_SKIP_DIRS])
export function setSkipDirs(names: string[]): void {
  SKIP_DIRS = new Set([...names.map((n) => n.toLowerCase()), ...FORCED_SKIP_DIRS])
}
/** a folder a walk does not go into (the search's, and 中身が同じファイルを探す's) */
export const skipsDir = (name: string): boolean => SKIP_DIRS.has(name.toLowerCase())
/** the names skipsDir leaves out (lower case), for a walk elsewhere (dupes-worker.ts) */
export const skipDirNames = (): string[] => [...SKIP_DIRS]

/** The walk's test of a name: textmatch.ts's (the filter box's rules). It used to turn `*` into `.*` in a RegExp run
 *  on the main process's thread — `*a*a*a*a*a*b` against a long name of a's backtracked for minutes and froze the whole
 *  app. */
function makeMatcher(req: SearchRequest): (name: string) => boolean {
  return nameMatcher(req.query, req.foldKana !== false)
}

/**
 * Search `req.root`: from Everything when it is running (a whole drive in milliseconds), from Windows' index when it
 * covers the folder (names, and file contents), otherwise by walking the tree breadth-first. フラット表示 (mode
 * 'flat') always walks and collects every file; a content search skips Everything (its content search reads every
 * file, far slower than the index).
 */
export async function startSearch(req: SearchRequest, wc: WebContents): Promise<void> {
  const state = { cancelled: false }
  active.set(req.id, state)
  try {
    if (req.mode !== 'flat') {
      if (!isMtpPath(req.root)) {
        if (!req.content && req.useEverything !== false && (await fromEverything(req, wc, state))) return
        if (req.useIndex !== false && (await fromIndex(req, wc, state))) return
      }
      if (state.cancelled) return
      // 入力しながら検索: a walk at every key would read the disk over and over — the box says Enter does it
      if (req.live) {
        if (!wc.isDestroyed()) wc.send('search:done', { id: req.id, scanned: 0, truncated: false, needWalk: true })
        return
      }
    }
    if (state.cancelled) return
    await walk(req, wc, state)
  } finally {
    active.delete(req.id)
  }
}

type Row = [string, number, number, number, number]

/** Rows from Everything / the index ([path, attributes, size, mtime, ctime]) as one batch and the end. */
async function sendRows(
  req: SearchRequest,
  wc: WebContents,
  state: { cancelled: boolean },
  rows: Row[],
  how: { indexed?: boolean; everything?: boolean },
  truncated = rows.length >= req.maxResults
): Promise<void> {
  const hits = rows.map(([p, attr, size, mtime, ctime]) => entryFromRow(p, attr, size, mtime, ctime)).filter((e) => !e.system && (req.includeHidden || !e.hidden))
  if (wc.isDestroyed() || state.cancelled) return
  const types = await typeNamesFor(hits)
  if (wc.isDestroyed() || state.cancelled) return
  wc.send('search:batch', { id: req.id, hits, types })
  wc.send('search:done', { id: req.id, scanned: hits.length, truncated, ...how })
}

export async function everythingStatus(): Promise<EverythingStatus> {
  if (!host.available()) return { status: 'missing' }
  // up to five 1-second questions on the helper's side
  return host.call<EverythingStatus>('everythingStatus', {}, 8_000).catch(() => ({ status: 'missing' as const }))
}

/**
 * true when Everything answered (results and done already sent). Not when it is not running, still loading its
 * database, or found nothing: a folder it does not index (a network share, an excluded folder, a FAT drive it was
 * not told about) would look empty, so the next source gets to look.
 */
async function fromEverything(req: SearchRequest, wc: WebContents, state: { cancelled: boolean }): Promise<boolean> {
  // a "\" or "/" in the query would make Everything match it against the path (a name never holds one: the walk
  // finds nothing, and so must this)
  if (!host.available() || req.root.startsWith('\\\\') || /[\\/]/.test(req.query)) return false
  try {
    const r = await host.call<{ status: string; rows?: Row[]; truncated?: boolean }>(
      'everythingSearch',
      // what the walk leaves out, Everything's answer must leave out too (hidden folders, protected ones, SKIP_DIRS)
      { path: req.root, query: req.query, max: req.maxResults, includeHidden: req.includeHidden, skip: [...SKIP_DIRS] },
      20_000
    )
    if (state.cancelled) return true
    if (r.status !== 'ready' || !r.rows?.length) return false
    await sendRows(req, wc, state, r.rows, { everything: true }, !!r.truncated)
    return true
  } catch (err) {
    console.error('[search] Everything did not answer:', describeError(err))
    return false
  }
}

/** true when the index answered (results and done already sent) */
async function fromIndex(req: SearchRequest, wc: WebContents, state: { cancelled: boolean }): Promise<boolean> {
  if (!host.available()) return false
  try {
    const cov = await host.call<{ covered: boolean }>('indexCovered', { path: req.root }, 10_000)
    if (state.cancelled) return true
    if (!cov.covered) return false
    // (what the walk leaves out, left out here too — as from Everything)
    const r = await host.call<{ rows: Row[] }>(
      'indexSearch',
      { path: req.root, query: req.query, content: !!req.content, max: req.maxResults, includeHidden: req.includeHidden, skip: [...SKIP_DIRS] },
      30_000
    )
    if (state.cancelled) return true
    // the index keeps a folder's date from when it was indexed: show the real one (folders are few)
    await Promise.all(
      r.rows
        .filter((row) => row[1] & 0x10)
        .slice(0, 500)
        .map(async (row) => {
          try {
            row[3] = (await fs.stat(row[0])).mtimeMs
          } catch {
            /* gone since it was indexed */
          }
        })
    )
    if (state.cancelled) return true
    await sendRows(req, wc, state, r.rows, { indexed: true })
    return true
  } catch (err) {
    console.error('[search] index unavailable, walking instead:', describeError(err))
    return false
  }
}

async function walk(req: SearchRequest, wc: WebContents, state: { cancelled: boolean }): Promise<void> {
  const flat = req.mode === 'flat'
  const match = flat ? (): boolean => true : makeMatcher(req)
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
      // (on a server through netCall: one that stops answering half-way is left alone at once — each folder still to go
      // waited its own 60 seconds, and the search went on for half an hour: R5)
      const res = isMtpPath(dir)
        ? await listMtpDir(dir).catch(() => null)
        : await netCall(dir, () => listDir(dir), listDeadline(), (r) => (r.error && !r.denied ? r.errorCode || true : false)).catch(() => null)
      if (!res || res.error) continue
      if (res.types) Object.assign(types, res.types)
      for (const e of res.entries) {
        if (state.cancelled || truncated) break
        scanned++
        // フラット表示 lists the files; a search matches folders too
        if ((!flat || !e.isDir) && !e.system && (req.includeHidden || !e.hidden) && match(e.name)) {
          batch.push(e)
          found++
          if (found >= req.maxResults) truncated = true
        }
        // never into protected OS folders, and into hidden ones only while hidden items are shown
        if (e.isDir && !e.isLink && !e.system && !SKIP_DIRS.has(e.name.toLowerCase()) && (req.includeHidden || !e.hidden)) {
          queue.push(e.path)
        }
        if (batch.length >= 200 || Date.now() - lastFlush > 150) flush()
      }
      // let IPC / other handlers breathe now and then
      if (++dirsDone % 50 === 0) await new Promise((r) => setImmediate(r))
    }
    flush()
    if (!wc.isDestroyed()) wc.send('search:done', { id: req.id, scanned, truncated })
  } catch (err) {
    flush()
    if (!wc.isDestroyed()) wc.send('search:done', { id: req.id, scanned, truncated, error: describeError(err) })
  }
}
