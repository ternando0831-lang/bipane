// The recycle bin as a place to open (0.16): its tab's path, Windows' names for it, and its list from every drive.
import type { TrashItem } from './types'

/** The tab path of the recycle bin page, as `home:` is the home page's. */
export const TRASH_PATH = 'trash:'

const BIN_CLSID = '{645ff040-5081-101b-9f08-00aa002f954e}'

/**
 * The recycle bin by a name Windows gives it: `shell:RecycleBinFolder` (what other apps pass to the file manager —
 * MacOS's Dock does — and what the Run box takes), `shell:::{645FF040-…}` and `::{645FF040-…}` (its CLSID). Case
 * aside, quotes and a trailing backslash allowed. `typed`: in the address bar, its shown name too (ごみ箱, Recycle Bin),
 * as Explorer's address bar takes it.
 */
export function isRecycleBinName(text: string, typed = false): boolean {
  const s = text
    .trim()
    .replace(/^"+|"+$/g, '')
    .replace(/[\\/]+$/, '')
    .toLowerCase()
  if (s === 'shell:recyclebinfolder' || s === 'shell:::' + BIN_CLSID || s === '::' + BIN_CLSID) return true
  return typed && (s === 'ごみ箱' || s === 'recycle bin')
}

/** Each drive's bin in one list: newest first, an item once (the same record from a drive asked twice). */
export function mergeTrash(lists: TrashItem[][]): TrashItem[] {
  const seen = new Set<string>()
  const out: TrashItem[] = []
  for (const list of lists)
    for (const item of list) {
      const key = item.path.toLowerCase() + '|' + item.deleted
      if (seen.has(key)) continue
      seen.add(key)
      out.push(item)
    }
  return out.sort((a, b) => b.deleted - a.deleted || a.path.localeCompare(b.path))
}

/** How many items, and how many bytes they take (a folder's: all it held). */
export function trashTotals(items: TrashItem[]): { count: number; size: number } {
  let size = 0
  for (const i of items) size += Math.max(0, i.size || 0)
  return { count: items.length, size }
}
