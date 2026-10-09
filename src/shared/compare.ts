// フォルダーの比較 (Shift+F2): how each item in one pane stands against the item of the same name in the other.
// Also the one measure of "newer" — 新しい方だけ上書き (fsops.ts), the conflict dialog and the comparison agree on it.
// Pure (tests run it in Node).
import type { Entry } from './types'

/** FAT keeps modified times to 2 seconds (a copy there rounds them): times closer than this are the same time. */
export const MTIME_SLACK_MS = 2000
/** in force (高度な設定 → フォルダーの比較: 0–10 s). Each process sets its own: the page (main.ts) and the main process
 *  (index.ts, for 新しい方だけ上書き) */
let slack = MTIME_SLACK_MS
export function setTimeSlack(ms: number): void {
  if (Number.isFinite(ms) && ms >= 0) slack = ms
}

/** 1: `a` is the newer time, -1: `b` is, 0: the same within the slack (2 s unless set). */
export function timeOrder(a: number, b: number): -1 | 0 | 1 {
  return a > b + slack ? 1 : b > a + slack ? -1 : 0
}

/**
 * An item against the one of its name on the other side. same: nothing to show (two folders are the same by name —
 * what is inside them is not compared) / only: this side only / newer, older: modified more than 2 seconds apart /
 * size: the same time, another size / kind: a file there and a folder here (or the other way) / form: the name is the
 * same only once both are in NFC — a name from a Mac (NFD) and the Windows one: NTFS keeps them apart, so a copy would
 * add a second item instead of replacing the first.
 */
export type CompareMark = 'same' | 'only' | 'newer' | 'older' | 'size' | 'kind' | 'form'
export const COMPARE_MARKS: CompareMark[] = ['same', 'only', 'newer', 'older', 'size', 'kind', 'form']

export interface CompareSide {
  /** lower-cased name → its mark (every item of the side has one) */
  marks: Map<string, CompareMark>
  counts: Record<CompareMark, number>
}

type Item = Pick<Entry, 'name' | 'isDir' | 'size' | 'mtime'>

/** The key an item is looked up by: Windows names differ in case only as the same name. */
export const compareKey = (name: string): string => name.toLowerCase()

function pair(a: Item, b: Item): [CompareMark, CompareMark] {
  if (a.isDir !== b.isDir) return ['kind', 'kind']
  if (a.isDir) return ['same', 'same']
  const o = timeOrder(a.mtime, b.mtime)
  if (o > 0) return ['newer', 'older']
  if (o < 0) return ['older', 'newer']
  return a.size === b.size ? ['same', 'same'] : ['size', 'size']
}

/** Both sides at once: the marks each pane puts on its own items, and how many of each. */
export function compareLists(left: Item[], right: Item[]): { left: CompareSide; right: CompareSide } {
  const lm = new Map<string, CompareMark>()
  const rm = new Map<string, CompareMark>()
  const rightBy = new Map(right.map((e) => [compareKey(e.name), e]))
  for (const a of left) {
    const b = rightBy.get(compareKey(a.name))
    if (!b) continue
    const [x, y] = pair(a, b)
    lm.set(compareKey(a.name), x)
    rm.set(compareKey(b.name), y)
  }
  // no partner by name: the same name written another way (NFD from a Mac), else this side only
  const nfc = (name: string): string => name.normalize('NFC').toLowerCase()
  const loose = new Map<string, Item>()
  for (const b of right) if (!rm.has(compareKey(b.name))) loose.set(nfc(b.name), b)
  for (const a of left) {
    const k = compareKey(a.name)
    if (lm.has(k)) continue
    const b = loose.get(nfc(a.name))
    if (b) {
      loose.delete(nfc(a.name))
      lm.set(k, 'form')
      rm.set(compareKey(b.name), 'form')
    } else lm.set(k, 'only')
  }
  for (const b of right) if (!rm.has(compareKey(b.name))) rm.set(compareKey(b.name), 'only')
  const count = (m: Map<string, CompareMark>): Record<CompareMark, number> => {
    const c = Object.fromEntries(COMPARE_MARKS.map((k) => [k, 0])) as Record<CompareMark, number>
    for (const v of m.values()) c[v]++
    return c
  }
  return { left: { marks: lm, counts: count(lm) }, right: { marks: rm, counts: count(rm) } }
}
