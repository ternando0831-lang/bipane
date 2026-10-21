// The helper's listing rows in the main process: entries with paths as path.join makes them, and the preview's look
// into a folder. Pure (no Electron): the tests read it. The row → entry part is @shared/rows (the page uses it too).
import path from 'node:path'
import type { Entry } from '@shared/types'
import { A_DIRECTORY, A_HIDDEN, A_SYSTEM, entriesOf, entryOf, type Row } from '@shared/rows'

export type { Row }

/** What `path.join(dir, name)` puts before a bare name: the folder as it normalizes it, and the separator. A server's
 *  root (its shares) is the exception: path.join makes `\\nas` + `x` the share root `\\nas\x\`, and cutting one character
 *  off left `\\nas\x` — every share opened as `\\nas\xphotos` (0.13.0 to 0.16.3) */
export function joinPrefix(dir: string): string {
  const j = path.join(dir, 'x')
  return j.endsWith('\\x\\') ? j.slice(0, -2) : j.slice(0, -1)
}

/**
 * Rows → entries. The folder's part of each path is worked out once: `path.join` and `path.extname` for every row took
 * 0.2 s of a 100,000-item listing (2026-10-07).
 */
export function entriesFromRows(dir: string, rows: Row[]): Entry[] {
  return entriesOf(joinPrefix(dir), rows)
}

/** The preview's order: folders first, then by name. */
export const PEEK_NAMES = new Intl.Collator(['ja', 'en'], { numeric: true, sensitivity: 'base' })

/**
 * The preview's look into a folder: of the items it would show (hidden ones only when shown, protected OS files never),
 * the first `max` in its order, and how many there are. Only those become entries: of a folder of 100,000 the page
 * gets 200, not the whole listing.
 */
export function peekRows(dir: string, rows: Row[], max: number, showHidden: boolean): { entries: Entry[]; total: number } {
  const before = (a: Row, b: Row): number => {
    const ad = (a[1] & A_DIRECTORY) !== 0
    if (ad !== ((b[1] & A_DIRECTORY) !== 0)) return ad ? -1 : 1
    return PEEK_NAMES.compare(a[0], b[0])
  }
  const best: Row[] = []
  let total = 0
  for (const r of rows) {
    const hidden = (r[1] & A_HIDDEN) !== 0
    if (hidden && ((r[1] & A_SYSTEM) !== 0 || !showHidden)) continue
    total++
    if (max <= 0 || (best.length >= max && before(r, best[best.length - 1]) >= 0)) continue
    // into its place (most rows of a big folder stop at the comparison above)
    let lo = 0
    let hi = best.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (before(best[mid], r) <= 0) lo = mid + 1
      else hi = mid
    }
    best.splice(lo, 0, r)
    if (best.length > max) best.pop()
  }
  const prefix = joinPrefix(dir)
  return { entries: best.map((r) => entryOf(prefix, r)), total }
}

/** The same choice from entries (the listing without the helper). */
export function peekEntries(entries: Entry[], max: number, showHidden: boolean): { entries: Entry[]; total: number } {
  const shown = entries.filter((e) => !e.system && (showHidden || !e.hidden))
  shown.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : PEEK_NAMES.compare(a.name, b.name)))
  return { entries: shown.slice(0, Math.max(0, max)), total: shown.length }
}
