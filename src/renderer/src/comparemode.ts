// フォルダーの比較 (Shift+F2): the two panes' folders side by side — each item marked against the one of its name on
// the other side (compare.ts), counted in the status bar, and what differs sent across. The state lives here, one for
// the window; the panes draw what they are handed (PaneView.setCompare).
import { compareLists, type CompareMark } from '@shared/compare'
import type { Entry } from '@shared/types'
import type { PaneView } from './pane'
import { settings } from './state'

/** What a pane draws: the marks on its own items, their counts, and whether only the differences are listed. */
export interface CompareView {
  marks: Map<string, CompareMark>
  counts: Record<CompareMark, number>
  onlyDiff: boolean
}

let on = false
let onlyDiff = false
/** a 同期ナビ step is on its way to the other pane: compared once both have arrived */
let held = 0
let timer: ReturnType<typeof setTimeout> | null = null
let panesOf: () => [PaneView, PaneView] = () => {
  throw new Error('compare mode not set up')
}
let dualOf: () => boolean = () => false

export function setupCompare(panes: () => [PaneView, PaneView], dual: () => boolean): void {
  panesOf = panes
  dualOf = dual
}

export const compareOn = (): boolean => on
export const compareOnlyDiff = (): boolean => on && onlyDiff

/** The items a pane shows as the folder's (hidden and protected files as the list has them; not the filter box's
 *  choice — filtering must not make items "only here"). */
export function comparedEntries(p: PaneView): Entry[] {
  return p.tab.entries.filter((e) => !e.system && (settings.showHidden || !e.hidden))
}

/** A pane can take part: a folder listed (an archive shown as one too), not the home page, not on its way, not a search / flat / label result list. */
function comparable(p: PaneView): boolean {
  const t = p.tab
  return !p.isPage && !t.loading && !t.error && !t.search
}

export function setCompare(next: boolean): void {
  on = next
  if (!on) onlyDiff = false
  recompare()
}
export function setCompareOnlyDiff(next: boolean): void {
  onlyDiff = next
  recompare()
}

/** A pane's listing changed (opened, re-read, another tab, swapped…): compare again once things settle. */
export function compareListChanged(): void {
  if (!on || timer) return
  // (after the step that caused it has run on: navigate() hands 同期ナビ its step after the listing has landed)
  timer = setTimeout(recompare, 0)
}

/** 同期ナビ: the other pane is about to follow. Returns the release (compares then). */
export function holdCompare(): () => void {
  held++
  if (on) for (const p of panesOf()) p.setCompare(null)
  let done = false
  return () => {
    if (done) return
    done = true
    held--
    compareListChanged()
  }
}

function recompare(): void {
  if (timer) clearTimeout(timer)
  timer = null
  const [l, r] = panesOf()
  if (!on || held || !dualOf() || !comparable(l) || !comparable(r)) {
    l.setCompare(null)
    r.setCompare(null)
    return
  }
  const res = compareLists(comparedEntries(l), comparedEntries(r))
  l.setCompare({ ...res.left, onlyDiff })
  r.setCompare({ ...res.right, onlyDiff })
}
