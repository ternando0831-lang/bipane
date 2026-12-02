// 中身が同じファイルを探す (dupes.ts): the walk, the sieves and the reading, in a worker of their own. Imported by
// nothing in the main process on purpose: this walk-and-read in the main process's bundle is what one antivirus's
// heuristic took for a password stealer (Kaspersky, HEUR:Trojan-PSW.JS.Stealer.gen, the 0.14.0 build: a build without
// it was not flagged — the same as probe.ts in 0.10.1). The folders are listed by the main process (listDir: the
// helper's attributes, the network guard), asked for one at a time.
//
// Three sieves, each reading only what the one before could not tell apart: the size (the listing has it), a hash of
// the first 64 KB, then a SHA-256 of the whole file. Online-only cloud files are not read (that would download them):
// they are counted and left out. The walk keeps the search's rules (hidden folders only while shown, never Windows' own,
// nor the folders in 高度な設定's list, nor links).
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import type { DupeGroup, DupeProgress, DupeResult } from '@shared/types'
import { groupsOf } from './dupegroups'

/** What the main process sends of a listed item (dupes.ts) */
export interface DupeItem {
  path: string
  name: string
  isDir: boolean
  size: number
  mtime: number
  hidden: boolean
  system: boolean
  isLink: boolean
  cloud: number
}

export interface DupeJob {
  root: string
  recursive: boolean
  includeHidden: boolean
  minSize: number
  /** folder names the walk leaves out (lower case) */
  skip: string[]
  /** a read that gets no data for this long is given up, with the rest of its server's files */
  stallMs: number
  /** the mapped network drives ("Z:"): servers, as \\server\share is */
  mapped: string[]
}

/** worker → main */
export type DupeMessage =
  | { type: 'list'; seq: number; dir: string }
  | ({ type: 'progress' } & Omit<DupeProgress, 'id'>)
  | { type: 'done'; result: DupeResult }
/** main → worker */
export type DupeReply = { type: 'listed'; seq: number; items: DupeItem[] | null } | { type: 'cancel' }

/** files looked at, at most (a whole drive is not what this is for) */
export const DUPE_FILES_MAX = 300_000
const HEAD = 64 * 1024

const job = workerData as DupeJob
const port = parentPort!
const skip = new Set(job.skip)
let cancelled = false
let seq = 0
const waiting = new Map<number, (items: DupeItem[] | null) => void>()

/** stops all reads currently under way (a cancel) */
const stopReads = new Set<() => void>()

port.on('message', (m: DupeReply) => {
  if (m.type === 'cancel') {
    cancelled = true
    for (const stop of [...stopReads]) stop()
    for (const resolve of waiting.values()) resolve(null)
    waiting.clear()
  } else if (m.type === 'listed') {
    waiting.get(m.seq)?.(m.items)
    waiting.delete(m.seq)
  }
})

const send = (m: DupeMessage): void => port.postMessage(m)

function list(dir: string): Promise<DupeItem[] | null> {
  if (cancelled) return Promise.resolve(null)
  const n = ++seq
  return new Promise((resolve) => {
    waiting.set(n, resolve)
    send({ type: 'list', seq: n, dir })
  })
}

/** where a path's reads go when that is a server: its share (\\server\share) or its mapped drive; null for this PC's
 *  own drives — a stalled read there (a bad sector) is that file's, not a reason to leave the drive's others out, as
 *  it was (R5) */
const mapped = new Set((job.mapped ?? []).map((d) => d.toLowerCase()))
function serverKey(p: string): string | null {
  const unc = /^\\\\[^\\]+\\[^\\]+/.exec(p)
  if (unc) return unc[0].toLowerCase()
  const drive = p.slice(0, 2).toLowerCase()
  return mapped.has(drive) ? drive : null
}
const stalled = new Set<string>()
/** files not read (an error, a stall, a stalled server's): said in the result */
let unread = 0

/**
 * SHA-256 of the first `max` bytes (Infinity: all); null when it could not be read, was cancelled or stalled. A
 * stalled read is not waited for (Windows may take a minute or more to give up on a server): the next file goes on,
 * that server's are left out, and the stream closes whenever its call comes back. A cancel waits a moment for the
 * file to be let go of, so a cancelled job leaves nothing open.
 */
function hashOf(p: string, max: number): Promise<string | null> {
  const key = serverKey(p)
  if (key && stalled.has(key)) {
    unread++
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const h = createHash('sha256')
    let ok = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      s.destroy()
      clearTimeout(timer)
      timer = setTimeout(() => finish(null), 2000)
    }
    const finish = (v: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stopReads.delete(stop)
      if (v === null && !cancelled) unread++
      resolve(v)
    }
    // Fresh stream + internal buffer per call so a stalled/aborted read never shares memory with another worker slot.
    const s = createReadStream(p, max === Infinity ? {} : { start: 0, end: max - 1 })
    const arm = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (key) stalled.add(key)
        s.destroy()
        finish(null)
      }, job.stallMs)
    }
    stopReads.add(stop)
    if (cancelled) {
      stop()
      return
    }
    s.on('data', (chunk) => {
      h.update(chunk)
      arm()
    })
    s.on('end', () => (ok = true))
    s.on('error', () => (ok = false))
    s.on('close', () => finish(ok && !cancelled ? h.digest('hex') : null))
    arm()
  })
}

async function run(): Promise<DupeResult> {
  let lastSent = 0
  const progress = (p: Omit<DupeProgress, 'id'>, force = false): void => {
    const now = Date.now()
    if (!force && now - lastSent < 200) return
    lastSent = now
    send({ type: 'progress', ...p })
  }
  // ---- walk ----
  const files: DupeItem[] = []
  let cloudSkipped = 0
  let truncated = false
  const queue = [job.root]
  for (let head = 0; head < queue.length && !cancelled && !truncated; head++) {
    const items = await list(queue[head])
    if (!items) continue
    for (const e of items) {
      if (e.system || (!job.includeHidden && e.hidden) || e.isLink) continue
      if (e.isDir) {
        if (job.recursive && !skip.has(e.name.toLowerCase())) queue.push(e.path)
        continue
      }
      if (e.size < Math.max(1, job.minSize)) continue
      if (e.cloud === 1) {
        cloudSkipped++
        continue
      }
      files.push(e)
      if (files.length >= DUPE_FILES_MAX) truncated = true
    }
    progress({ phase: 'walk', done: files.length, total: 0 })
  }
  // ---- sieves (4-way parallel hashing) ----
  const HASH_CONCURRENCY = 4
  const runPool = async (items: DupeItem[], max: number, phase: 'head' | 'full', target: Map<DupeItem, string>): Promise<void> => {
    let idx = 0
    const bytesTotal = items.reduce((s, e) => s + (max === Infinity ? e.size : Math.min(e.size, max)), 0)
    let bytesDone = 0
    const worker = async (): Promise<void> => {
      while (!cancelled && idx < items.length) {
        const e = items[idx++]
        const h = await hashOf(e.path, max)
        bytesDone += max === Infinity ? e.size : Math.min(e.size, max)
        if (h) target.set(e, h)
        progress({ phase, done: bytesDone, total: bytesTotal })
      }
    }
    await Promise.all(Array.from({ length: Math.min(HASH_CONCURRENCY, items.length) }, worker))
  }
  const bySize = groupsOf(files, (e) => String(e.size))
  const candidates = bySize.flat()
  const heads = new Map<DupeItem, string>()
  await runPool(candidates, HEAD, 'head', heads)
  const byHead = bySize.flatMap((g) => groupsOf(g.filter((e) => heads.has(e)), (e) => heads.get(e)!))
  // a file of 64 KB or less was read whole already
  const needFull = byHead.flat().filter((e) => e.size > HEAD)
  const fulls = new Map<DupeItem, string>()
  await runPool(needFull, Infinity, 'full', fulls)
  if (cancelled) return { groups: [], cancelled: true, scanned: files.length, cloudSkipped, truncated }
  const groups: DupeGroup[] = []
  for (const g of byHead) {
    const sure = g[0].size <= HEAD ? [g] : groupsOf(g.filter((e) => fulls.has(e)), (e) => fulls.get(e)!)
    for (const s of sure) groups.push({ size: s[0].size, paths: s.map((e) => e.path), mtimes: s.map((e) => e.mtime) })
  }
  // the most room to win first
  groups.sort((a, b) => b.size * (b.paths.length - 1) - a.size * (a.paths.length - 1))
  progress({ phase: 'done', done: 0, total: 0 }, true)
  return { groups, cancelled: false, scanned: files.length, cloudSkipped, truncated, ...(unread ? { unread } : {}) }
}

void run().then((result) => send({ type: 'done', result }))
