import { app } from 'electron'
import type { IconRequest, ThumbRequest, ThumbResult } from '@shared/types'
import { isMtpPath } from '@shared/mtp'
import * as host from './shellhost'
import { windowsExt } from '@shared/rows'

/** In-flight / finished icon lookups by the renderer's own key (type, size, and the path for per-item icons). */
const cache = new Map<string, Promise<string>>()

function keyFor(r: IconRequest): string {
  if (r.mode === 'dir') return `${r.px}:dir`
  if (r.mode === 'file') return `${r.px}:f:${r.path.toLowerCase()}`
  // the extension Windows sees in the name, as the helper asks it (the page's key is the same: renderer icons.ts)
  const slash = Math.max(r.path.lastIndexOf('\\'), r.path.lastIndexOf('/'))
  return `${r.px}:x:${windowsExt(r.path.slice(slash + 1))}`
}

async function fetchIcon(r: IconRequest): Promise<string> {
  if (host.available()) {
    try {
      return (await host.call<{ url: string }>('icon', { path: r.path, mode: r.mode, px: r.px }, 15_000)).url
    } catch (err) {
      if (!host.isHostFailure(err)) return ''
    }
  }
  // virtual MTP paths cannot be queried by Electron's app.getFileIcon
  if (isMtpPath(r.path)) return ''
  // fallback: Electron's own lookup (32px at most, blurry when scaled up but better than nothing)
  const img = await app.getFileIcon(r.path, { size: r.px > 32 ? 'large' : 'normal' })
  return img.isEmpty() ? '' : img.toDataURL()
}

export function getIconDataUrl(r: IconRequest): Promise<string> {
  const key = keyFor(r)
  let p = cache.get(key)
  if (!p) {
    p = fetchIcon(r).catch(() => '')
    cache.set(key, p)
    // a transient failure (locked file, unreachable share) must not poison the whole type
    void p.then((url) => {
      if (!url && cache.get(key) === p) cache.delete(key)
    })
    if (cache.size > 4000) {
      const first = cache.keys().next().value
      if (first !== undefined) cache.delete(first)
    }
  }
  return p
}

export async function getThumb(r: ThumbRequest): Promise<ThumbResult> {
  if (!host.available()) return { fallback: true }
  try {
    return await host.call<ThumbResult>(
      'thumb',
      { key: r.key, path: r.path, px: r.px, cacheOnly: r.cacheOnly, folder: r.folder === true, urgent: r.urgent === true },
      30_000
    )
  } catch (err) {
    if (host.isHostFailure(err)) return { fallback: true }
    // a timeout says nothing about the file (a slow NAS, a long queue): drop the request and let the row ask again
    // later, instead of remembering "no thumbnail" for it
    if ((err as { code?: string }).code === 'ETIMEDOUT') {
      void cancelThumbs([r.key])
      return { cancelled: true }
    }
    return { none: true }
  }
}

export async function cancelThumbs(keys: string[]): Promise<void> {
  if (!keys.length || !host.available()) return
  try {
    await host.call('thumbCancel', { keys }, 5_000)
  } catch {
    /* nothing queued any more */
  }
}
