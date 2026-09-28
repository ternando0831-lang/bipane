// Which item of an archive a password is tried on (sevenzip.ts check7zPassword). Pure, and imported by the 7-Zip worker
// only: this choice sitting in the main process's bundle is what one antivirus's heuristic took for a password
// stealer (Kaspersky, HEUR:Trojan-PSW.JS.Stealer.gen, v0.9.0–0.10.0: the same code in the worker's file was not flagged).

/** What the choice looks at of a listed item (sevenzip-text.ts Item) */
export interface ProbeItem {
  path: string
  isDir: boolean
  size: number
  encrypted: boolean
  /** a 7z's solid block the item is in (items of one block are decoded one after another from its start) */
  block?: number
}

/**
 * The item to try a password on: of the files with something in them that need one, the smallest a solid block
 * starts with (one in the middle of a block would have everything before it decoded first), else the first of them.
 * Undefined when nothing needs a password.
 */
export function probeItem<T extends ProbeItem>(items: readonly T[]): T | undefined {
  let first: T | undefined
  let best: T | undefined
  let prev: number | undefined
  for (const i of items) {
    if (i.isDir) continue
    const opensBlock = i.block !== undefined && i.block !== prev
    if (i.block !== undefined) prev = i.block
    if (!i.encrypted || !(i.size > 0)) continue
    first ??= i
    if (opensBlock && (!best || i.size < best.size)) best = i
  }
  return best ?? first
}
