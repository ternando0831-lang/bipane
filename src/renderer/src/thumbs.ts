import type { Entry, ThumbResult } from '@shared/types'
import { api } from './api'
import { fileUrl } from './format'
import { isMtpPath } from '@shared/mtp'
import { tune } from './tune'

// ---------- shell thumbnails (Windows thumbnail cache, via the helper) ----------
/** key → data URL, '' = no thumbnail for this file (keep the icon), 'fallback' = helper unavailable */
const shellCache = new Map<string, string>()
const shellOrder: string[] = []
const SHELL_LIMIT = 600

/**
 * A thumbnail asked for and not answered yet: waiting here (`sent` false) or with the helper. The helper is given a
 * few at a time per lane, in the order the panes rank them (`rankThumbs`: the rows on screen first, top to bottom) —
 * given all at once it took the newest first, so a screen filled from the bottom up and the rows below it came before
 * the ones on it (a screen of phone DNGs: 9 s, the top-left one last; 2026-10-07).
 */
interface Want {
  key: string
  e: Entry
  px: number
  /** files' thumbnails and folders' pictures go to workers of their own in the helper */
  lane: Lane
  /** the panes that want it (both may show the same folder), each with its place in that pane's order */
  owners: Map<string, number>
  waiters: Array<(url: string) => void>
  sent: boolean
  /** asked again after an answer {cancelled} that this side did not ask for (see answered) */
  retries?: number
}
type Lane = 'file' | 'folder'
const wants = new Map<string, Want>()
/** with the helper at once, per lane: a couple more than it has workers (3–6 for files, 2–4 for folders), so a worker
 *  that finishes finds the next one there rather than waiting for the page to send it */
const IN_FLIGHT: Record<Lane, number> = { file: 8, folder: 6 }
/** (高度な設定 → サムネイルを作る作業の数: more workers than 6 get as many more in flight) */
const inFlight = (lane: Lane): number => (lane === 'file' ? Math.max(IN_FLIGHT.file, tune.thumbWorkers + 2) : IN_FLIGHT.folder)
const flying: Record<Lane, number> = { file: 0, folder: 0 }
/** a row built but not ranked yet (its pane ranks its rows once they are all built) */
const UNRANKED = Number.MAX_SAFE_INTEGER

/** Result of `shellThumb`: a URL now, `null` = wait for onReady, `'fallback'` = draw it the old way. */
export type ThumbNow = string | null | 'fallback'

/**
 * Thumbnail for the icon view, from Windows (images, videos, PDFs, Office files — whatever has a thumbnail
 * handler). Online-only cloud files only get what Windows already has cached, so browsing never downloads them.
 * `owner` identifies the pane, which ranks its requests with `rankThumbs` (and so drops the ones scrolled away).
 * `onReady` receives the URL, or `'fallback'` when the helper is unavailable.
 */
export function shellThumb(e: Entry, cssSize: number, owner: string, onReady: (url: string) => void): ThumbNow {
  const px = Math.round(cssSize * (window.devicePixelRatio || 1))
  const key = `${e.path.toLowerCase()}|${e.mtime}|${e.size}|${px}`
  const hit = shellCache.get(key)
  if (hit !== undefined) return hit === 'fallback' ? 'fallback' : hit || null
  let w = wants.get(key)
  if (!w) {
    w = { key, e, px, lane: e.isDir ? 'folder' : 'file', owners: new Map(), waiters: [], sent: false }
    wants.set(key, w)
  }
  w.waiters.push(onReady)
  if (!w.owners.has(owner)) w.owners.set(owner, UNRANKED)
  // sent after the pane has ranked the rows it is building now (a pane that does not rank still gets them sent)
  if (!shellPumpQueued) {
    shellPumpQueued = true
    queueMicrotask(pumpShell)
  }
  return null
}

/**
 * This pane's thumbnails in the order to make them (`ordered`: keys, first first). Its other requests are dropped —
 * cancelled in the helper once no pane wants them.
 */
export function rankThumbs(owner: string, ordered: string[]): void {
  const place = new Map<string, number>()
  ordered.forEach((k, i) => place.set(k, i))
  const drop: string[] = []
  for (const [key, w] of wants) {
    if (!w.owners.has(owner)) continue
    const at = place.get(key)
    if (at !== undefined) {
      w.owners.set(owner, at)
      continue
    }
    w.owners.delete(owner)
    if (w.owners.size) continue // the other pane still shows it
    // forgotten here at once: asked again (the row scrolled back), it is a new request, not a wait on this one
    wants.delete(key)
    if (w.sent) drop.push(key)
  }
  if (drop.length) void api.thumb.cancel(drop)
  pumpShell()
}

let shellPumpQueued = false
/** Send the best-ranked waiting requests while their lane has room. */
function pumpShell(): void {
  shellPumpQueued = false
  for (const lane of ['file', 'folder'] as const) {
    while (flying[lane] < inFlight(lane)) {
      let best: Want | null = null
      let bestAt = Infinity
      for (const w of wants.values()) {
        if (w.sent || w.lane !== lane) continue
        let at = UNRANKED
        for (const n of w.owners.values()) at = Math.min(at, n)
        // (equal places — one from each pane — go in the order they were asked)
        if (at < bestAt) {
          best = w
          bestAt = at
        }
      }
      if (!best) break
      send(best)
    }
  }
}

function send(w: Want): void {
  w.sent = true
  flying[w.lane]++
  void api.thumb.get({ key: w.key, path: w.e.path, px: w.px, cacheOnly: w.e.cloud === 1, folder: w.e.isDir }).then(
    (r) => answered(w, r),
    () => answered(w, { none: true })
  )
}

function answered(w: Want, r: ThumbResult): void {
  // (a request dropped while with the helper keeps its place until the helper lets go of it: it may be running)
  flying[w.lane]--
  const current = wants.get(w.key) === w
  if (current) wants.delete(w.key)
  if (!r.cancelled) {
    const url = r.fallback ? 'fallback' : (r.url ?? '')
    shellCache.set(w.key, url)
    shellOrder.push(w.key)
    while (shellOrder.length > SHELL_LIMIT) shellCache.delete(shellOrder.shift()!)
    // waiters get the URL, or 'fallback' so they can draw it themselves (a request dropped meanwhile has none left:
    // a row that came back asked anew)
    if (url && current) for (const f of w.waiters) f(url)
  } else if (current && w.waiters.length && (w.retries ?? 0) < 2) {
    // {cancelled} that this side did not ask for (it drops what is scrolled away: then it is not current) — the main
    // process's deadline on a slow server, another request of the key — while its row still waits: asked again, twice
    // at most. The row is drawn once and kept, so it showed its icon until scrolled away and back (R5)
    w.retries = (w.retries ?? 0) + 1
    w.sent = false
    wants.set(w.key, w)
  }
  // (cancelled by this side: asked again if the row comes back)
  pumpShell()
}

/** A thumbnail the list already has for this file (any size; the latest), or null: the preview shows it at once while
 *  it decodes the picture itself. */
export function listedThumb(e: Entry): string | null {
  const head = `${e.path.toLowerCase()}|${e.mtime}|${e.size}|`
  for (let i = shellOrder.length - 1; i >= 0; i--) {
    const k = shellOrder[i]
    if (!k.startsWith(head)) continue
    const url = shellCache.get(k)
    if (url && url !== 'fallback') return url
  }
  return null
}

/** The key `shellThumb` uses, for `rankThumbs`. */
export function thumbKey(e: Entry, cssSize: number): string {
  const px = Math.round(cssSize * (window.devicePixelRatio || 1))
  return `${e.path.toLowerCase()}|${e.mtime}|${e.size}|${px}`
}

// ---------- fallback: video frames grabbed in the page ----------

/**
 * Video thumbnails for the icon view: an off-screen <video> seeks a little into the file and paints a
 * frame onto a canvas. Two at a time, results cached by path + mtime + size, failures remembered so a
 * broken file is not retried on every scroll.
 */
const cache = new Map<string, string>() // key → data URL ('' = failed)
const order: string[] = []
const LIMIT = 300
const pending = new Map<string, Array<(url: string) => void>>()
const queue: string[] = []
let running = 0
const CONCURRENCY = 2

function keyOf(path: string, mtime: number, size: number): string {
  return `${path.toLowerCase()}|${mtime}|${size}`
}

function remember(key: string, url: string): void {
  cache.set(key, url)
  order.push(key)
  while (order.length > LIMIT) {
    const old = order.shift()!
    cache.delete(old)
  }
}

/** Returns a cached thumbnail synchronously, or null and calls `onReady` later (only on success). */
export function videoThumb(path: string, mtime: number, size: number, onReady: (url: string) => void): string | null {
  const key = keyOf(path, mtime, size)
  const hit = cache.get(key)
  if (hit !== undefined) return hit || null
  const waiters = pending.get(key)
  if (waiters) {
    waiters.push(onReady)
    return null
  }
  pending.set(key, [onReady])
  queue.push(key + '\0' + path)
  pump()
  return null
}

function pump(): void {
  while (running < CONCURRENCY && queue.length) {
    const item = queue.shift()!
    const [key, path] = item.split('\0')
    running++
    void grab(path)
      .then((url) => {
        remember(key, url)
        const ws = pending.get(key) ?? []
        pending.delete(key)
        if (url) for (const w of ws) w(url)
      })
      .finally(() => {
        running--
        pump()
      })
  }
}

function grab(path: string): Promise<string> {
  if (isMtpPath(path)) return Promise.resolve('')
  return new Promise((resolve) => {
    const v = document.createElement('video')
    v.muted = true
    v.preload = 'metadata'
    let done = false
    const finish = (url: string): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      v.removeAttribute('src')
      v.load()
      resolve(url)
    }
    const timer = setTimeout(() => finish(''), 6000)
    v.addEventListener('error', () => finish(''))
    v.addEventListener('loadedmetadata', () => {
      // a little way in: the first frame is often black
      v.currentTime = Math.min(1, (v.duration || 0) * 0.1)
    })
    v.addEventListener('seeked', () => {
      try {
        const w = 184
        const h = Math.max(1, Math.round((w * v.videoHeight) / Math.max(1, v.videoWidth)))
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        c.getContext('2d')!.drawImage(v, 0, 0, w, h)
        finish(c.toDataURL('image/jpeg', 0.72))
      } catch {
        finish('')
      }
    })
    v.src = fileUrl(path)
  })
}
