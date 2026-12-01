import type { Entry, IconMode } from '@shared/types'
import { windowsExt } from '@shared/rows'
import { mtpIsProtectedRoot } from '@shared/mtp'
import { api } from './api'

/** Files whose icon belongs to the file itself rather than to its type. */
const PER_FILE = new Set(['.exe', '.lnk', '.ico', '.url', '.appref-ms', '.msi', '.scr', '.cur'])
const A_READONLY = 0x1
const A_SYSTEM = 0x4

const cache = new Map<string, string>()
const pending = new Map<string, Promise<string>>()
/** the icons of files themselves (an .exe's, a shortcut's), oldest first: held at most PER_FILE_MAX — every one seen
 *  in a session was kept (R5). A type's icons are few and stay */
const perFile: string[] = []
const PER_FILE_MAX = 2000

/**
 * Folders marked read-only / system are the ones Windows lets carry their own icon (desktop.ini: Downloads,
 * Documents, customised folders); drive roots have theirs too. Everything else shares one folder icon.
 */
function modeFor(e: Entry): IconMode {
  // inside an archive there is no file to ask: an .exe gets the icon of its kind
  if (e.virt) return e.isDir ? 'dir' : 'ext'
  if (e.isDir) return /^[A-Za-z]:\\?$/.test(e.path) || mtpIsProtectedRoot(e.path) || e.attr & (A_READONLY | A_SYSTEM) ? 'file' : 'dir'
  return PER_FILE.has(windowsExt(e.name)) ? 'file' : 'ext'
}

/** Device pixels for a CSS size, so icons are drawn from a bitmap of the right resolution (125% → 20px). */
function devicePx(css: number): number {
  return Math.round(css * (window.devicePixelRatio || 1))
}

function keyFor(e: Entry, px: number, mode: IconMode): string {
  if (mode === 'dir') return `${px}:dir`
  if (mode === 'file') return `${px}:f:${e.path.toLowerCase()}`
  // by the extension Windows sees, as the helper asks it by the file's own name: by `ext` (path.extname), a file named
  // ".txt" (a text file's icon) and "x" (the plain one) shared a key, and the first one asked gave both its icon
  return `${px}:x:${windowsExt(e.name)}`
}

/** Returns a cached data URL synchronously, or null and calls `onReady` once it has been fetched. */
export function iconFor(e: Entry, cssSize: number, onReady: (url: string) => void): string | null {
  const px = devicePx(cssSize)
  const mode = modeFor(e)
  const key = keyFor(e, px, mode)
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  let p = pending.get(key)
  if (!p) {
    p = api.icon
      .get({ path: e.path, mode, px })
      .then((url) => {
        if (url) {
          cache.set(key, url)
          if (mode === 'file') {
            perFile.push(key)
            while (perFile.length > PER_FILE_MAX) cache.delete(perFile.shift()!)
          }
        }
        return url
      })
      .finally(() => {
        if (pending.get(key) === p) pending.delete(key)
      })
    pending.set(key, p)
  }
  void p.then(onReady, () => undefined)
  return null
}

/** Icon element for a row / card / preview header: the Windows icon, drawn at `cssSize` CSS pixels. */
export function iconEl(e: Entry, cssSize = 16): HTMLImageElement {
  const img = document.createElement('img')
  img.className = 'icon' + (e.isDir ? ' dir' : '')
  img.alt = ''
  img.draggable = false
  img.width = cssSize
  img.height = cssSize
  const url = iconFor(e, cssSize, (u) => {
    if (u && img.isConnected !== false) img.src = u
  })
  img.src = url || (e.isDir ? FALLBACK_DIR : FALLBACK)
  return img
}

const FALLBACK =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M3 1h7l3 3v11H3z" fill="none" stroke="#a4a49d" stroke-width="1.2"/><path d="M10 1v3h3" fill="none" stroke="#a4a49d" stroke-width="1.2"/></svg>`
  )
const FALLBACK_DIR =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3.6l1.6 1.6h5.8a1 1 0 0 1 1 1V6H1.5z" fill="#e8b33c"/><path d="M1.5 6h13v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="#f5c84c"/></svg>`
  )
