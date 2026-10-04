import type { Entry } from '@shared/types'
import { api } from './api'
import { fileUrl } from './format'

// ---------- shell thumbnails (Windows thumbnail cache, via the helper) ----------
/** key → data URL, '' = no thumbnail for this file (keep the icon), 'fallback' = helper unavailable */
const shellCache = new Map<string, string>()
const shellOrder: string[] = []
const SHELL_LIMIT = 600
/** requests on the wire: key → the panes that want it (both may show the same folder) and the callbacks waiting */
const inflight = new Map<string, { owners: Set<string>; waiters: Array<(url: string) => void> }>()

/** Result of `shellThumb`: a URL now, `null` = wait for onReady, `'fallback'` = draw it the old way. */
export type ThumbNow = string | null | 'fallback'

/**
 * Thumbnail for the icon view, from Windows (images, videos, PDFs, Office files — whatever has a thumbnail
 * handler). Online-only cloud files only get what Windows already has cached, so browsing never downloads them.
 * `owner` identifies the pane so its scrolled-away requests can be dropped with `pruneThumbs`.
 * `onReady` receives the URL, or `'fallback'` when the helper is unavailable.
 */
export function shellThumb(e: Entry, cssSize: number, owner: string, onReady: (url: string) => void): ThumbNow {
  const px = Math.round(cssSize * (window.devicePixelRatio || 1))
  const key = `${e.path.toLowerCase()}|${e.mtime}|${e.size}|${px}`
  const hit = shellCache.get(key)
  if (hit !== undefined) return hit === 'fallback' ? 'fallback' : hit || null
  const cur = inflight.get(key)
  if (cur) {
    cur.waiters.push(onReady)
    cur.owners.add(owner)
    return null
  }
  const rec = { owners: new Set([owner]), waiters: [onReady] }
  inflight.set(key, rec)
  void api.thumb.get({ key, path: e.path, px, cacheOnly: e.cloud === 1, folder: e.isDir }).then((r) => {
    const current = inflight.get(key) === rec
    if (current) inflight.delete(key)
    if (r.cancelled) return // asked again later if the row comes back
    const url = r.fallback ? 'fallback' : (r.url ?? '')
    shellCache.set(key, url)
    shellOrder.push(key)
    while (shellOrder.length > SHELL_LIMIT) shellCache.delete(shellOrder.shift()!)
    // waiters get the URL, or 'fallback' so they can draw it themselves (a request dropped meanwhile has none left:
    // a row that came back asked anew)
    if (url && current) for (const w of rec.waiters) w(url)
  })
  return null
}

/** Drop this pane's queued requests whose keys are no longer on screen — cancelled once no pane wants them. */
export function pruneThumbs(owner: string, liveKeys: Set<string>): void {
  const drop: string[] = []
  for (const [key, rec] of inflight) {
    if (!rec.owners.has(owner) || liveKeys.has(key)) continue
    rec.owners.delete(owner)
    if (rec.owners.size) continue // the other pane still shows it
    // forgotten here at once: asked again (the row scrolled back), it is a new request, not a wait on this one
    inflight.delete(key)
    drop.push(key)
  }
  if (drop.length) void api.thumb.cancel(drop)
}

/** The key `shellThumb` uses, for `pruneThumbs`. */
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
