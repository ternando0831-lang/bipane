// The tree of an archive's items for 書庫をフォルダーのように (archivefs.ts). Pure: no Electron, no disk — the unit tests
// build trees from item lists directly.
import { diskName, isMacJunk, safeName } from '@shared/archives'

/**
 * An item's path in an archive as parts ('/' between them): a drive letter and a leading "/" dropped, empty and "."
 * parts dropped; null when a ".." part would take it outside (such an item is not shown). "\" is a character here,
 * not a separator (7-Zip's Linux build reads names that way; zip names had theirs turned into "/" already).
 */
export function normParts(name: string): string[] | null {
  const parts = name
    .replace(/^[A-Za-z]:/, '')
    .split('/')
    .filter((p) => p && p !== '.')
  return parts.length && !parts.includes('..') ? parts : null
}

/** normParts, each part as it goes on the disk (`nfc`: a Mac's decomposed names put back together). What the tree
 *  names an item by and what taking it out matches: the two must agree. */
export function itemParts(name: string, nfc: boolean): string[] | null {
  const parts = normParts(name)
  return parts && nfc ? parts.map((p) => diskName(p, true)) : parts
}

export interface Node {
  /** as Windows can hold it (safeName): the name the app shows and puts in paths */
  name: string
  /** its path in the archive as parts (normParts): what taking it out matches */
  parts: string[]
  /** the path as the archive lists it ('' for a folder only implied by its files): what 7-Zip is asked for */
  raw: string
  isDir: boolean
  size: number
  packed: number
  mtime: number
  encrypted: boolean
  link: boolean
  /** lower-cased name → item (folders) */
  kids: Map<string, Node> | null
  /** (the root) files a Mac left that were left out (__MACOSX, .DS_Store, ._name) */
  junk?: number
}

export interface BuildOptions {
  /** 設定「Mac の付属ファイルを除く」: __MACOSX, .DS_Store and ._name are left out, decomposed names put together */
  mac?: boolean
}

export interface RawItem {
  path: string
  isDir: boolean
  size: number
  packed?: number
  mtime?: number
  encrypted: boolean
  link: boolean
}

function folder(name: string, parts: string[]): Node {
  return { name, parts, raw: '', isDir: true, size: 0, packed: 0, mtime: 0, encrypted: false, link: false, kids: new Map() }
}

/**
 * The tree of an archive's items. One pointing outside (".."), or one whose name is the same on Windows as one before
 * it (case, characters made safe, a Mac's decomposed form), is left out — the first stays, as extracting keeps the
 * first. Folders only implied by the paths of their files are made, dated by the newest item in them.
 */
export function build(items: RawItem[], opts: BuildOptions = {}): Node {
  const root = folder('', [])
  root.junk = 0
  for (const it of items) {
    const parts = itemParts(it.path, !!opts.mac)
    if (!parts) continue
    if (opts.mac && isMacJunk(parts, it.isDir)) {
      if (!it.isDir) root.junk++
      continue
    }
    let cur = root
    for (let i = 0; i < parts.length; i++) {
      const name = safeName(parts[i])
      const key = name.toLowerCase()
      let n = cur.kids!.get(key)
      if (i === parts.length - 1) {
        if (!n) {
          n = it.isDir
            ? folder(name, parts)
            : { name, parts, raw: it.path, isDir: false, size: it.size, packed: it.packed ?? 0, mtime: it.mtime ?? 0, encrypted: it.encrypted, link: it.link, kids: null }
          cur.kids!.set(key, n)
        }
        if (it.isDir && n.isDir) {
          n.raw = it.path
          if (it.mtime) n.mtime = it.mtime
        }
        break
      }
      if (!n) {
        n = folder(name, parts.slice(0, i + 1))
        cur.kids!.set(key, n)
      }
      if (!n.isDir) break // a file of that name has the place the folder would take
      cur = n
    }
  }
  const date = (n: Node): number => {
    if (!n.kids) return n.mtime
    let newest = 0
    for (const k of n.kids.values()) newest = Math.max(newest, date(k))
    if (!n.mtime) n.mtime = newest
    return n.mtime
  }
  date(root)
  return root
}

/** The item at `inner` (the names as the app shows them, any case); null when there is none. */
export function find(root: Node, inner: string[]): Node | null {
  let n: Node | undefined = root
  for (const part of inner) {
    n = n.kids?.get(part.toLowerCase())
    if (!n) return null
  }
  return n
}

/** `n` and everything in it. */
export function walk(n: Node, out: Node[] = []): Node[] {
  out.push(n)
  if (n.kids) for (const k of n.kids.values()) walk(k, out)
  return out
}
