/**
 * Electron/DOM-independent pure logic extracted from pane.ts and dest-picker.ts for direct unit testing.
 */

/** Text that looks like a path rather than words to filter candidates: drive, UNC, slash, ~ or %VAR%. */
export const looksLikePath = (s: string): boolean => /^[a-z]:|^\\\\|[\\/]|^~|^%/i.test(s)

export type DestPickerRow<T = unknown> =
  | { kind: 'typed'; typed: string }
  | { kind: 'choice'; path: string; item?: T }

/** Resolve which destination action applies for the currently highlighted row in dest-picker. */
export function resolveDestPickerRow<T>(
  rows: ReadonlyArray<DestPickerRow<T>>,
  at: number
): { action: 'resolve'; typed: string } | { action: 'pick'; path: string } | null {
  if (at < 0 || at >= rows.length) return null
  const row = rows[at]
  if (row.kind === 'typed') return { action: 'resolve', typed: row.typed }
  return { action: 'pick', path: row.path }
}

export interface HistorySearchSnapshot {
  hits: ReadonlyArray<unknown>
}

export interface HistoryViewSnapshot {
  search?: HistorySearchSnapshot
}

export const HISTORY_MAX_ENTRIES = 100
export const HISTORY_MAX_SEARCH_SNAPSHOTS = 3
export const HISTORY_MAX_SEARCH_HITS = 50_000

/**
 * Cap tab navigation history length (dropping oldest entries from the front while adjusting `historyIndex`)
 * and cap retained search snapshots by both count and total hit count (keeping the most recent snapshots,
 * while preserving the underlying path history entries themselves).
 */
export function trimTabHistory<V extends HistoryViewSnapshot | undefined>(
  history: string[],
  historyView: V[],
  historyIndex: number,
  opts?: { maxEntries?: number; maxSearchSnapshots?: number; maxSearchHits?: number }
): { historyIndex: number } {
  const maxEntries = opts?.maxEntries ?? HISTORY_MAX_ENTRIES
  const maxSnapshots = opts?.maxSearchSnapshots ?? HISTORY_MAX_SEARCH_SNAPSHOTS
  const maxHits = opts?.maxSearchHits ?? HISTORY_MAX_SEARCH_HITS

  if (history.length > maxEntries) {
    const cut = history.length - maxEntries
    history.splice(0, cut)
    historyView.splice(0, cut)
    historyIndex = Math.max(0, historyIndex - cut)
  }

  // Keep only the newest search snapshots (walking from newest to oldest) within count and hit budgets.
  let kept = 0
  let totalHits = 0
  for (let i = historyView.length - 1; i >= 0; i--) {
    const view = historyView[i]
    if (!view?.search) continue
    const hitCount = view.search.hits.length
    if (kept >= maxSnapshots || (kept > 0 && totalHits + hitCount > maxHits) || hitCount > maxHits) {
      delete view.search
    } else {
      kept++
      totalHits += hitCount
    }
  }

  return { historyIndex: Math.min(historyIndex, Math.max(0, history.length - 1)) }
}

export type EscapeAction =
  | 'stop-search'
  | 'clear-filter-only'
  | 'clear-filter-and-search'
  | 'exit-usage'
  | 'cancel-cut'
  | 'clear-selection'

/**
 * Decide the exact action for pressing Escape in the list or filter box:
 * 1) While a subfolder search is actively scanning -> stop scanning and keep results (2nd Esc exits search).
 * 2) In flat/label list mode (`searchKind === 'list'`) with a filter typed -> clear filter only (2nd Esc exits list).
 * 3) Otherwise if search or filter is active -> clear both.
 * 4) Usage mode -> exit usage mode.
 * 5) Cut clipboard active -> cancel cut.
 * 6) Otherwise -> clear selection.
 */
export function decideEscapeAction(state: {
  searchKind?: 'search' | 'list'
  searchRunning?: boolean
  filter: string
  usage: boolean
  hasCut: boolean
}): EscapeAction {
  if (state.searchRunning) return 'stop-search'
  if (state.searchKind === 'list' && state.filter) return 'clear-filter-only'
  if (state.searchKind || state.filter) return 'clear-filter-and-search'
  if (state.usage) return 'exit-usage'
  if (state.hasCut) return 'cancel-cut'
  return 'clear-selection'
}
