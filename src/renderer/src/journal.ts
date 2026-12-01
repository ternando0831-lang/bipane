// 操作の履歴: the steps the undo journal (undo.ts) took, kept across sessions — in localStorage under a key of its own
// (a full journal must never keep the app's own state from saving). The panel (history-panel.ts) lists them and undoes
// one, this session's or an earlier one's; Ctrl+Z keeps to this session's. Pure but for the storage at the end, and it
// knows undo.ts only by its types: main.ts connects the two.
import type { LabelColor } from './labels'
import type { PackFormat, PackLevel } from './pack-dialog'
import type { ArchiveRedo, UndoEntry } from './undo'
import { normalizePath, pathKey, topAmong } from './format'
import { tune } from './tune'

export type StepState = 'done' | 'undone' | 'gone'
export interface JournalRecord {
  /** the entry's own id */
  id: string
  /** when it was done */
  at: number
  /** the page load that did it: Ctrl+Z reaches only the current one's */
  session: string
  entry: UndoEntry
  state: StepState
  /** kept in part, being too big whole: listed, but not undone from the panel (Ctrl+Z still has it whole) */
  partial?: true
}

export const JOURNAL_MAX = 1000
/** the default of 高度な設定 → 操作の履歴を残す日数 (journalDays() is what is in force) */
export const JOURNAL_DAYS = 60
export const journalDays = (): number => tune.historyDays
/** characters of the stored JSON (localStorage counts UTF-16 units: about 1.5 MB) */
export const JOURNAL_CHARS = 750_000
/** one step's share at most (a move of 50,000 files): the rest of its list is left out and it is kept in part */
export const ENTRY_CHARS = 150_000
const DAY = 86_400_000

/** An entry small enough to keep: a long list cut down to what fits (and said to be partial). */
export function fitEntry(e: UndoEntry, max = ENTRY_CHARS): { entry: UndoEntry; partial: boolean } {
  const size = (x: unknown): number => JSON.stringify(x).length
  if (size(e) <= max) return { entry: e, partial: false }
  const cut = <T>(list: T[], other: number): T[] => {
    // as many as fit, each item measured once: "[" + items with commas + "]". Going down from an estimate one by one,
    // re-measuring the slice each time, held the page for 2 s on a step of tens of thousands of items (R4)
    const room = max - other
    let used = 2
    let n = 0
    for (; n < list.length; n++) {
      const next = used + size(list[n]) + (n ? 1 : 0)
      if (next > room) break
      used = next
    }
    return list.slice(0, n)
  }
  switch (e.kind) {
    case 'move':
    case 'copy':
    case 'rename': {
      const items = cut(e.items as unknown[], size({ ...e, items: [] }))
      return { entry: { ...e, items } as UndoEntry, partial: true }
    }
    case 'trash':
      return { entry: { ...e, labels: [], paths: cut(e.paths, size({ ...e, paths: [], labels: [] })) }, partial: true }
    case 'rotate':
      return { entry: { ...e, paths: cut(e.paths, size({ ...e, paths: [] })) }, partial: true }
    case 'convert':
      return { entry: { ...e, items: cut(e.items, size({ ...e, items: [] })) }, partial: true }
    case 'label':
      return { entry: { ...e, items: cut(e.items, size({ ...e, items: [] })) }, partial: true }
    default:
      return { entry: e, partial: true }
  }
}

/** Oldest first: nothing older than journalDays(), at most JOURNAL_MAX, and all of it within `maxChars`. */
export function trimJournal(records: JournalRecord[], now: number, maxChars = JOURNAL_CHARS): JournalRecord[] {
  let out = records.filter((r) => r.at >= now - journalDays() * DAY && r.at <= now + DAY).sort((a, b) => a.at - b.at)
  if (out.length > JOURNAL_MAX) out = out.slice(out.length - JOURNAL_MAX)
  const sizes = out.map((r) => JSON.stringify(r).length + 1)
  let total = sizes.reduce((a, b) => a + b, 20)
  let drop = 0
  while (drop < out.length && total > maxChars) total -= sizes[drop++]
  return out.slice(drop)
}

// ---- what a stored value must look like (it may be from an older version, or damaged) ----
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 33_000
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const COLORS = new Set(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'])
const STATES = new Set(['done', 'undone', 'gone'])

function span(v: unknown): { since: number; until: number } | undefined {
  const s = v as { since?: unknown; until?: unknown } | null
  return s && isNum(s.since) && isNum(s.until) ? { since: s.since, until: s.until } : undefined
}
function moved(v: unknown): Extract<UndoEntry, { kind: 'move' }>['items'][number] | null {
  const i = v as Record<string, unknown> | null
  if (!i || !isStr(i['from']) || !isStr(i['to'])) return null
  const binned = span(i['binned'])
  const after = i['after'] as { size?: unknown; mtime?: unknown } | undefined
  return {
    from: i['from'],
    to: i['to'],
    overwrote: i['overwrote'] === true,
    ...(i['merged'] === true ? { merged: true } : {}),
    ...(i['partial'] === true ? { partial: true } : {}),
    ...(binned ? { binned } : {}),
    ...(after && isNum(after.size) && isNum(after.mtime) ? { after: { size: after.size, mtime: after.mtime } } : {})
  }
}

/** The entry as it was stored, checked field by field; null when it is not one. */
export function readEntry(v: unknown): UndoEntry | null {
  const e = v as Record<string, unknown> | null
  if (!e || typeof e !== 'object' || !isStr(e['id']) || !isNum(e['at']) || typeof e['label'] !== 'string') return null
  const base = { id: e['id'], at: e['at'], label: e['label'] }
  const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter(isStr) : [])
  switch (e['kind']) {
    case 'move':
    case 'copy': {
      const items = (Array.isArray(e['items']) ? e['items'] : []).map(moved).filter((x): x is NonNullable<typeof x> => !!x)
      if (!items.length) return null
      return { ...base, kind: e['kind'], items, ...(isNum(e['verified']) ? { verified: e['verified'] } : {}) }
    }
    case 'rename': {
      const items = (Array.isArray(e['items']) ? e['items'] : [])
        .map((x) => x as { from?: unknown; to?: unknown } | null)
        .filter((x): x is { from: string; to: string } => !!x && isStr(x.from) && isStr(x.to))
        .map((x) => ({ from: x.from, to: x.to }))
      return items.length ? { ...base, kind: 'rename', items } : null
    }
    case 'create':
      if (!isStr(e['path']) || typeof e['isDir'] !== 'boolean') return null
      return {
        ...base,
        kind: 'create',
        path: e['path'],
        isDir: e['isDir'],
        ...(isNum(e['size']) ? { size: e['size'] } : {}),
        ...(isNum(e['made']) ? { made: e['made'] } : {}),
        ...(isStr(e['template']) ? { template: e['template'] } : {})
      }
    case 'archive': {
      if (!isStr(e['path']) || typeof e['isDir'] !== 'boolean') return null
      const r = e['redo'] as Record<string, unknown> | null
      const packable = !!r && strs(r['sources']).length > 0 && isStr(r['dir'])
      const redo: ArchiveRedo | null =
        r?.['op'] === 'zip' && packable
          ? { op: 'zip' as const, sources: strs(r['sources']), dir: r['dir'] as string, oneIsDir: r['oneIsDir'] === true }
          : r?.['op'] === 'pack' && packable && ['zip', '7z', 'tar', 'tgz'].includes(r['format'] as string)
            ? {
                op: 'pack' as const,
                sources: strs(r['sources']),
                dir: r['dir'] as string,
                oneIsDir: r['oneIsDir'] === true,
                format: r['format'] as PackFormat,
                level: ([1, 5, 9].includes(r['level'] as number) ? r['level'] : 5) as PackLevel,
                ...(isStr(r['name']) ? { name: r['name'] } : {}),
                ...(r['locked'] === true ? { locked: true } : {}),
                ...(r['encryptNames'] === false ? { encryptNames: false } : {})
              }
            : r?.['op'] === 'unzip' && isStr(r['zip']) && isStr(r['destDir'])
              ? { op: 'unzip' as const, zip: r['zip'], destDir: r['destDir'] }
              : null
      return redo ? { ...base, kind: 'archive', path: e['path'], isDir: e['isDir'], redo } : null
    }
    case 'trash': {
      const paths = strs(e['paths'])
      if (!paths.length || !isNum(e['since'])) return null
      const labels = (Array.isArray(e['labels']) ? e['labels'] : []).filter(
        (x): x is [string, LabelColor] => Array.isArray(x) && isStr(x[0]) && COLORS.has(x[1] as string)
      )
      return { ...base, kind: 'trash', paths, since: e['since'], ...(isNum(e['until']) ? { until: e['until'] } : {}), labels: labels.map(([p, c]) => [p, c]) }
    }
    case 'rotate': {
      const paths = strs(e['paths'])
      return paths.length && typeof e['cw'] === 'boolean' ? { ...base, kind: 'rotate', paths, cw: e['cw'] } : null
    }
    case 'convert': {
      const items = (Array.isArray(e['items']) ? e['items'] : [])
        .map((x) => x as { from?: unknown; to?: unknown; made?: unknown; size?: unknown } | null)
        .filter((x): x is { from: string; to: string; made: number; size: number } => !!x && isStr(x.from) && isStr(x.to) && isNum(x.made) && isNum(x.size))
        .map((x) => ({ from: x.from, to: x.to, made: x.made, size: x.size }))
      const format = e['format'] === 'png' ? 'png' : e['format'] === 'jpeg' ? 'jpeg' : null
      if (!items.length || !format || !isNum(e['max']) || !isNum(e['quality'])) return null
      return { ...base, kind: 'convert', items, format, max: e['max'], quality: e['quality'] }
    }
    case 'label': {
      const color = (c: unknown): LabelColor | null | undefined => (c === null ? null : COLORS.has(c as string) ? (c as LabelColor) : undefined)
      const items = (Array.isArray(e['items']) ? e['items'] : [])
        .filter((x): x is [string, unknown] => Array.isArray(x) && isStr(x[0]) && color(x[1]) !== undefined)
        .map(([p, c]): [string, LabelColor | null] => [p, color(c) as LabelColor | null])
      const to = color(e['color'])
      return items.length && to !== undefined ? { ...base, kind: 'label', items, color: to } : null
    }
    default:
      return null
  }
}

/** The records stored (a JSON text), each checked, then trimmed; whatever is not a record is left out. */
export function parseJournal(raw: string | null, now: number): JournalRecord[] {
  let v: unknown
  try {
    v = raw ? JSON.parse(raw) : null
  } catch {
    return []
  }
  const list = (v as { records?: unknown } | null)?.records
  if (!Array.isArray(list)) return []
  const out: JournalRecord[] = []
  const seen = new Set<string>()
  for (const x of list) {
    const r = x as Record<string, unknown> | null
    if (!r || !isStr(r['session']) || !STATES.has(r['state'] as string)) continue
    const entry = readEntry(r['entry'])
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    out.push({ id: entry.id, at: entry.at, session: r['session'], entry, state: r['state'] as StepState, ...(r['partial'] === true ? { partial: true } : {}) })
  }
  return trimJournal(out, now)
}

/** Every path a step touched: where its items were and where they went. */
export function touchedPaths(e: UndoEntry): string[] {
  switch (e.kind) {
    case 'move':
    case 'copy':
    case 'rename':
      return e.items.flatMap((i) => [i.from, i.to])
    case 'create':
    case 'archive':
      return [e.path]
    case 'trash':
    case 'rotate':
      return e.paths
    case 'convert':
      return e.items.flatMap((i) => [i.from, i.to])
    case 'label':
      return e.items.map(([p]) => p)
  }
}

const key = (p: string): string => normalizePath(p).toLowerCase()
/** the path and every folder above it ("c:\a\b" → c:\a\b, c:\a, c:\) */
function withAncestors(p: string): string[] {
  const out = [p]
  for (let at = p.lastIndexOf('\\'); at > 0; at = p.lastIndexOf('\\', at - 1)) {
    const up = p.slice(0, at)
    out.push(/^[a-z]:$/.test(up) ? up + '\\' : up)
  }
  return out
}

/**
 * The steps done after `target` that touched the same items — the same path, one inside the other, or the other way
 * round (case aside) — and are still done. Undoing `target` out of turn would work against them: its items are not
 * where it left them (moved on, renamed), or the later step's are not (moved away from under it).
 */
export function conflictsAfter(target: JournalRecord, records: readonly JournalRecord[]): JournalRecord[] {
  const mine = new Set(touchedPaths(target.entry).map(key))
  // every folder above one of mine (a later step on c:\a touches c:\a\b of mine)
  const above = new Set<string>()
  for (const p of mine) for (const a of withAncestors(p)) above.add(a)
  return records.filter(
    (r) =>
      r.id !== target.id &&
      r.at >= target.at &&
      r.state === 'done' &&
      touchedPaths(r.entry).some((p) => {
        const k = key(p)
        return above.has(k) || withAncestors(k).some((a) => mine.has(a))
      })
  )
}

// ---- storage (the page's localStorage) ----
const STORE = 'explore-me:journal'
let records: JournalRecord[] | null = null
/** how much the journal may take: less once the app's own state needed its room (shrinkJournal) */
let cap = JOURNAL_CHARS
const changeListeners = new Set<() => void>()

/** The panel redraws when a step is added or changes. */
export function onJournalChanged(cb: () => void): () => void {
  changeListeners.add(cb)
  return () => changeListeners.delete(cb)
}

function all(): JournalRecord[] {
  if (!records) {
    try {
      records = parseJournal(localStorage.getItem(STORE), Date.now())
    } catch {
      records = [] // (no storage: this session's steps only)
    }
  }
  return records
}

function save(): void {
  const list = trimJournal(all(), Date.now(), cap)
  records = list
  for (const limit of [cap, cap / 4]) {
    try {
      localStorage.setItem(STORE, JSON.stringify({ v: 1, records: limit === cap ? list : trimJournal(list, Date.now(), limit) }))
      break
    } catch {
      /* the storage is full: keep less (the app's own state must still fit) — and after that, keep it in memory only */
    }
  }
  for (const cb of changeListeners) cb()
}

/**
 * The app's own state (main.ts persist) could not be saved for want of room: the history gives up its oldest steps
 * first — down to an eighth of its size, and the next time all of them — before a single label or view is left out.
 * From then on it keeps to the smaller size. True when it freed anything.
 */
export function shrinkJournal(): boolean {
  const list = all()
  if (!list.length) return false
  const small = JOURNAL_CHARS / 8
  records = cap > small ? trimJournal(list, Date.now(), small) : []
  cap = small
  try {
    if (records.length) localStorage.setItem(STORE, JSON.stringify({ v: 1, records }))
    else localStorage.removeItem(STORE)
  } catch {
    records = []
    try {
      localStorage.removeItem(STORE)
    } catch {
      /* no storage at all */
    }
  }
  for (const cb of changeListeners) cb()
  return true
}

/** Every step kept, oldest first. */
export function journalRecords(): readonly JournalRecord[] {
  return all()
}

/** A copy of the entry to keep: the live one goes on changing (its paths after an undo, a redo's new times). */
function stored(e: UndoEntry): { entry: UndoEntry; partial: boolean } {
  // (half of what the history may take now: once the page's storage ran full that is an eighth of the usual, and a step
  // cut to the usual share would not fit at all — keeping it then dropped every other step with it: R4)
  const fit = fitEntry(e, Math.min(ENTRY_CHARS, Math.floor(cap / 2)))
  return { entry: JSON.parse(JSON.stringify(fit.entry)) as UndoEntry, partial: fit.partial }
}

export function addStep(e: UndoEntry, session: string): void {
  const { entry, partial } = stored(e)
  all().push({ id: e.id, at: e.at, session, entry, state: 'done', ...(partial ? { partial: true } : {}) })
  save()
}

/** The step was undone, done again or found gone: its record says so, with the entry as it is now. */
export function setStepState(e: UndoEntry, state: StepState): void {
  const r = all().find((x) => x.id === e.id)
  if (!r) return
  const { entry, partial } = stored(e)
  // (a step whose items all fell away — left where they were, names taken — keeps saying what it was about: an entry
  // with no items is one the panel cannot describe, and one a later session would drop)
  if (readEntry(entry)) {
    r.entry = entry
    if (partial) r.partial = true
  }
  r.state = state
  save()
}

/**
 * An item came back out of the recycle bin from 「このフォルダーで削除した項目」: the delete it went with no longer has it
 * to bring back — taken out of that step (the step undone in full once none is left), so the panel does not offer to
 * undo it again only to say it could not (R4). `deleted`: when it went in (the bin's record). All of them in one go,
 * saved once: one at a time, the whole journal was written for each (1,000 items put back: 0.9 s of that — R5).
 */
export function forgetRestored(items: ReadonlyArray<{ path: string; deleted: number }>, finalState: 'undone' | 'gone' = 'undone'): void {
  if (!items.length) return
  let any = false
  for (const r of all()) {
    const e = r.entry
    if (e.kind !== 'trash' || r.state !== 'done') continue
    // its window, with a moment either side (the bin's time and the app's are read apart)
    const gone = new Set(items.filter((x) => x.deleted >= e.since - 2000 && x.deleted <= (e.until ?? e.since) + 2000).map((x) => pathKey(x.path)))
    if (!gone.size) continue
    const left = e.paths.filter((x) => !gone.has(pathKey(x)))
    if (left.length === e.paths.length) continue
    any = true
    if (left.length) r.entry = { ...e, paths: left, labels: e.labels.filter(([x]) => !topAmong(x, gone)) }
    else r.state = finalState
  }
  if (any) save()
}

/** Items permanently purged from the recycle bin: remove them from active trash steps (marking empty ones 'gone'). */
export function forgetPurged(items: ReadonlyArray<{ path: string; deleted: number }>): void {
  forgetRestored(items, 'gone')
}

/** The recycle bin was emptied: mark every remaining active trash step as 'gone' so History stays accurate. */
export function forgetAllTrashed(): void {
  let any = false
  for (const r of all()) {
    if (r.entry.kind === 'trash' && r.state === 'done') {
      r.state = 'gone'
      any = true
    }
  }
  if (any) save()
}

export function clearJournal(): void {
  records = []
  save()
}
