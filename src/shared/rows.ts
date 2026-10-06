// The helper's listing rows — [name, attributes, size, mtime, ctime, reparseTag] — made into entries, in the main
// process and in the page (a listing goes to the page as rows: copying 100,000 entry objects across took 0.15 s, the
// rows a fifth of that — measured 2026-10-07). Pure: no Node, no DOM.
import type { CloudState, Entry, ListingRow } from './types'

export type Row = ListingRow

export const A_READONLY = 0x1
export const A_HIDDEN = 0x2
export const A_SYSTEM = 0x4
export const A_DIRECTORY = 0x10
const A_ARCHIVE = 0x20
const A_OFFLINE = 0x1000
const A_PINNED = 0x80000
const A_RECALL_ON_OPEN = 0x40000
const A_RECALL_ON_DATA_ACCESS = 0x400000
const TAG_MOUNT_POINT = 0xa0000003
const TAG_SYMLINK = 0xa000000c

/** OneDrive-style placeholder state from the attributes and the reparse tag (IO_REPARSE_TAG_CLOUD_*). */
export function cloudState(attr: number, tag: number): CloudState {
  const isCloud = ((tag & 0xffff0fff) >>> 0) === 0x9000001a
  if (attr & (A_RECALL_ON_DATA_ACCESS | A_RECALL_ON_OPEN | A_OFFLINE)) return 1
  if (!isCloud) return 0
  return attr & A_PINNED ? 3 : 2
}

/** `path.extname` of a bare name (no separators), as it answers: from the last dot, but none for a name that only
 *  starts with one (.gitignore) — without its general scan, which cost most of a 100,000-item listing. */
export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i <= 0 || name === '..' ? '' : name.slice(i)
}

/** The entry of a row; `prefix`: what goes before the name in its path (the folder and a separator). */
export function entryOf(prefix: string, r: Row): Entry {
  const [name, attr, size, mtime, ctime, tag] = r
  const isDir = (attr & A_DIRECTORY) !== 0
  const hidden = (attr & A_HIDDEN) !== 0
  let attrs = ''
  if (attr & A_READONLY) attrs += 'R'
  if (hidden) attrs += 'H'
  if (attr & A_SYSTEM) attrs += 'S'
  if (attr & A_ARCHIVE) attrs += 'A'
  return {
    name,
    path: prefix + name,
    isDir,
    isLink: tag === TAG_MOUNT_POINT || tag === TAG_SYMLINK,
    hidden,
    system: hidden && (attr & A_SYSTEM) !== 0,
    size,
    mtime,
    birthtime: ctime,
    ext: isDir ? '' : extOf(name).toLowerCase(),
    attrs,
    attr,
    cloud: cloudState(attr, tag)
  }
}

export function entriesOf(prefix: string, rows: Row[]): Entry[] {
  const out: Entry[] = new Array(rows.length)
  for (let i = 0; i < rows.length; i++) out[i] = entryOf(prefix, rows[i])
  return out
}

/** The extensions of the rows as the entries will have them ('' = a folder): what Explorer's type names are asked for. */
export function extsOf(rows: Row[]): Set<string> {
  const out = new Set<string>()
  for (const r of rows) out.add(r[1] & A_DIRECTORY ? '' : extOf(r[0]).toLowerCase())
  return out
}
