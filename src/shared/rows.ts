// The helper's listing rows — [name, attributes, size, mtime, ctime, reparseTag] — made into entries, in the main
// process and in the page (a listing goes to the page as rows: copying 100,000 entry objects across took 0.15 s, the
// rows a fifth of that — measured 2026-10-07). Pure: no Node, no DOM.
import type { CloudState, Entry, ListingRow, SearchBatch } from './types'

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
export const TAG_MOUNT_POINT = 0xa0000003
export const TAG_SYMLINK = 0xa000000c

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

/** Decode all entries carried in a `search:batch` message (supporting both legacy `hits` and grouped raw `rows`). */
export function entriesFromBatch(batch: SearchBatch): Entry[] {
  if (!batch.groups?.length) return batch.hits
  const out: Entry[] = batch.hits.length ? [...batch.hits] : []
  for (const g of batch.groups) {
    for (let i = 0; i < g.rows.length; i++) out.push(entryOf(g.prefix, g.rows[i]))
  }
  return out
}

/** The folders' key among Explorer's type names (`DirListing.types`, the helper's `typeNames`): no extension can be
 *  this, as no name holds a '/'. The folders were '' — the key of a file without an extension too, which then showed
 *  「ファイル フォルダー」 (0.13; 0.14 put the app's own 「ファイル」 there, not Windows' name for it). */
export const FOLDER_TYPE = '/'

/** A name's extension as Windows takes it (shlwapi PathFindExtension), in lower case: from the last dot, one that
 *  starts the name too — ".env" is an 「ENV ファイル」 in Explorer, where extOf (path.extname) has none — and none when a
 *  space comes after that dot ("a.b c", measured 2026-10-18). What the type name goes by; `Entry.ext` stays extOf's. */
export function windowsExt(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 || name.indexOf(' ', i) >= 0 ? '' : name.slice(i).toLowerCase()
}

/** The key of an item's type name: the extension Windows sees in its name ('' = none), or FOLDER_TYPE. */
export function typeKey(isDir: boolean, name: string): string {
  return isDir ? FOLDER_TYPE : windowsExt(name)
}

/** The type-name keys of the rows' items (typeKey): what Explorer's type names are asked for. */
export function extsOf(rows: Row[]): Set<string> {
  const out = new Set<string>()
  for (const r of rows) out.add(typeKey((r[1] & A_DIRECTORY) !== 0, r[0]))
  return out
}
