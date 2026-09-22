import { app } from 'electron'
import path from 'node:path'

/** Extensions whose icon depends on the individual file, not the type. */
const PER_FILE = new Set(['.exe', '.lnk', '.ico', '.url', '.appref-ms', '.msi', '.scr', '.cur'])

const cache = new Map<string, Promise<string>>()

function keyFor(p: string, isDir: boolean, large: boolean): string {
  const size = large ? 'L:' : 'N:'
  if (isDir) return size + 'dir:generic'
  const ext = path.extname(p).toLowerCase()
  if (!ext) return size + 'file:none'
  if (PER_FILE.has(ext)) return size + 'file:' + p.toLowerCase()
  return size + 'ext:' + ext
}

export async function getIconDataUrl(p: string, isDir: boolean, large = false): Promise<string> {
  const key = keyFor(p, isDir, large)
  let pending = cache.get(key)
  if (!pending) {
    pending = app
      .getFileIcon(p, { size: large ? 'large' : 'normal' })
      .then((img) => (img.isEmpty() ? '' : img.toDataURL()))
      .catch(() => '')
    cache.set(key, pending)
    // a transient failure (locked file, unreachable share) must not poison the whole extension
    void pending.then((url) => {
      if (!url && cache.get(key) === pending) cache.delete(key)
    })
    if (cache.size > 2000) {
      const first = cache.keys().next().value
      if (first !== undefined) cache.delete(first)
    }
  }
  return pending
}
