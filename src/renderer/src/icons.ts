import type { Entry } from '@shared/types'
import { api } from './api'

const PER_FILE = new Set(['.exe', '.lnk', '.ico', '.url', '.appref-ms', '.msi', '.scr', '.cur'])
const cache = new Map<string, string>()
const pending = new Map<string, Promise<string>>()

function keyFor(e: Entry, large: boolean): string {
  const size = large ? 'L:' : 'N:'
  if (e.isDir) return size + 'dir'
  if (!e.ext) return size + 'none'
  if (PER_FILE.has(e.ext)) return size + 'f:' + e.path.toLowerCase()
  return size + 'x:' + e.ext
}

/** Returns a cached data URL synchronously, or null and kicks off a fetch that resolves later. */
export function iconFor(e: Entry, onReady: (url: string) => void, large = false): string | null {
  if (e.isDir) return e.isLink ? DIR_LINK : FALLBACK_DIR
  const key = keyFor(e, large)
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  let p = pending.get(key)
  if (!p) {
    p = api.icon.get(e.path, e.isDir, large).then((url) => {
      cache.set(key, url)
      pending.delete(key)
      return url
    })
    pending.set(key, p)
  }
  p.then(onReady)
  return null
}

export function applyIcon(img: HTMLImageElement, e: Entry, large = false): void {
  const key = keyFor(e, large)
  const url = iconFor(
    e,
    (u) => {
      if (img.dataset['key'] === key) img.src = u || FALLBACK
    },
    large
  )
  img.dataset['key'] = key
  img.src = url ?? (e.isDir ? FALLBACK_DIR : FALLBACK)
}

const DIR_PATH = 'M1.5 4.2h4.2l1.4 1.8h7.4v7.3a.8.8 0 0 1-.8.8H2.3a.8.8 0 0 1-.8-.8z'
const DIR_LINK_PATH = 'M6 12.5 10.5 8M7.5 8h3v3'

/** Icon element for a list row / preview header: folders are line icons (themable), files use the shell icon. */
export function iconEl(e: Entry, large = false): HTMLElement | SVGSVGElement {
  if (e.isDir) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    s.setAttribute('viewBox', '0 0 16 16')
    s.setAttribute('class', 'icon dir' + (e.isLink ? ' link' : ''))
    for (const d of e.isLink ? [DIR_PATH, DIR_LINK_PATH] : [DIR_PATH]) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      p.setAttribute('d', d)
      s.append(p)
    }
    return s
  }
  const img = document.createElement('img')
  img.className = 'icon'
  img.alt = ''
  img.draggable = false
  applyIcon(img, e, large)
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
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3.6l1.6 1.6h5.8a1 1 0 0 1 1 1V6H1.5z" fill="#5f8de6"/><path d="M1.5 6h13v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="#86acf0"/></svg>`
  )
const DIR_LINK =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3.6l1.6 1.6h5.8a1 1 0 0 1 1 1V6H1.5z" fill="#a4a49d"/><path d="M1.5 6h13v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="#c4c4be"/><path d="M6 12.5 10.5 8M7.5 8h3v3" fill="none" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  )
