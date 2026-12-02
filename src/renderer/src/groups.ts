// グループで表示 (Explorer's "Group by"): the list under headers — 今日 / 昨日 / 先週…, by kind, by size, by the first
// letter. Pure: the list comes in sorted, goes out reordered by group (each group keeps the sort inside it).
import type { Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { typeLabel } from './format'

export type GroupBy = 'name' | 'mtime' | 'ext' | 'size' | 'taken'

export interface Group {
  label: string
  /** index of its first item in the returned list */
  start: number
  count: number
}

interface Slot {
  /** groups in this order (dates newest first, sizes smallest first); equal ranks go by label */
  rank: number
  label: string
}

const collator = new Intl.Collator(['ja', 'en'], { numeric: true, sensitivity: 'base' })

/**
 * Pre-computed Explorer date slotter for a fixed `now` timestamp: computes the 7 calendar boundaries and static
 * labels once so grouping 100k entries allocates zero `Date` objects per recent entry.
 */
export function makeDateSlotter(now: number): (ms: number) => Slot {
  const today = new Date(now)
  const y0 = today.getFullYear()
  const m0 = today.getMonth()
  const day0 = today.getDate()
  const dow = today.getDay()
  const d0 = new Date(y0, m0, day0).getTime()
  const d1 = new Date(y0, m0, day0 - 1).getTime()
  const dWeek = new Date(y0, m0, day0 - dow).getTime()
  const dLastWeek = new Date(y0, m0, day0 - dow - 7).getTime()
  const monthStart = new Date(y0, m0, 1).getTime()
  const lastMonthStart = new Date(y0, m0 - 1, 1).getTime()
  const yearStart = new Date(y0, 0, 1).getTime()

  const sNone: Slot = { rank: 1e9, label: t('日付なし') }
  const sToday: Slot = { rank: 0, label: t('今日') }
  const sYesterday: Slot = { rank: 1, label: t('昨日') }
  const sWeek: Slot = { rank: 2, label: t('今週の前半') }
  const sLastWeek: Slot = { rank: 3, label: t('先週') }
  const sMonth: Slot = { rank: 4, label: t('今月の前半') }
  const sLastMonth: Slot = { rank: 5, label: t('先月') }
  const sYear: Slot = { rank: 6, label: t('今年の前半') }
  const byYear = new Map<number, Slot>()

  return (ms: number): Slot => {
    if (!ms || ms <= 0) return sNone
    if (ms >= d0) return sToday // (a date in the future too)
    if (ms >= d1) return sYesterday
    if (ms >= dWeek) return sWeek
    if (ms >= dLastWeek) return sLastWeek
    if (ms >= monthStart) return sMonth
    if (ms >= lastMonthStart) return sLastMonth
    if (ms >= yearStart) return sYear
    const y = new Date(ms).getFullYear()
    let slot = byYear.get(y)
    if (!slot) {
      slot = { rank: 100 + (y0 - y), label: t('{y} 年', { y }) }
      byYear.set(y, slot)
    }
    return slot
  }
}

/**
 * Explorer's date groups, from the start of today (local time); the week starts on Sunday, as Japanese Windows'.
 * Days are counted on the calendar: 24-hour steps put every boundary an hour off after the clocks change.
 */
export function dateSlot(ms: number, now: number): Slot {
  return makeDateSlotter(now)(ms)
}

/** Explorer's size groups. */
export function sizeSlot(e: Entry): Slot {
  if (e.isDir) return { rank: -1, label: t('フォルダー') }
  const s = e.size
  if (s === 0) return { rank: 0, label: t('空') }
  if (s < 16 * 1024) return { rank: 1, label: t('極小 (16 KB 未満)') }
  if (s < 1024 * 1024) return { rank: 2, label: t('小 (16 KB - 1 MB)') }
  if (s < 128 * 1024 * 1024) return { rank: 3, label: t('中 (1 - 128 MB)') }
  if (s < 1024 * 1024 * 1024) return { rank: 4, label: t('大 (128 MB - 1 GB)') }
  if (s < 4 * 1024 * 1024 * 1024) return { rank: 5, label: t('特大 (1 - 4 GB)') }
  return { rank: 6, label: t('巨大 (4 GB 超)') }
}

/** kana by the row of the syllabary they belong to (hiragana, after the voicing marks are taken apart) */
const KANA_ROWS: Array<[string, string]> = [
  ['あ', 'ぁあぃいぅうぇえぉおゔ'],
  ['か', 'かきくけこゕゖ'],
  ['さ', 'さしすせそ'],
  ['た', 'たちっつてと'],
  ['な', 'なにぬねの'],
  ['は', 'はひふへほ'],
  ['ま', 'まみむめも'],
  ['や', 'ゃやゅゆょよ'],
  ['ら', 'らりるれろ'],
  ['わ', 'ゎわゐゑをん']
]
const KANA_MAP = new Map<number, string>()
for (const [row, members] of KANA_ROWS) {
  for (let i = 0; i < members.length; i++) KANA_MAP.set(members.charCodeAt(i), row)
}

const SLOT_DIGITS: Slot = { rank: 0, label: '0 - 9' }
const ASCII_LETTERS: Slot[] = Array.from({ length: 26 }, (_, i) => ({ rank: 1, label: String.fromCharCode(65 + i) }))

/** The row (あ, か, さ…) of a kana: hiragana or katakana, full or half width, voiced or small; null for anything else. */
function kanaRow(c: string): string | null {
  // NFKC: half-width katakana → full width; NFD: が → か + the voicing mark
  let code = c.normalize('NFKC').normalize('NFD').charCodeAt(0)
  if (code >= 0x30a1 && code <= 0x30f6) code -= 0x60 // katakana → hiragana
  return KANA_MAP.get(code) ?? null
}

/**
 * The first letter, as a group: digits together, A–Z upper-cased (full-width letters too), kana by their row (あ／ア／ｱ
 * are one group, が goes with か), kanji together (their reading is not known here), anything else together.
 */
export function nameSlot(e: Entry): Slot {
  const cp = e.name.codePointAt(0)
  if (cp === undefined) return { rank: 4, label: t('その他の文字') }
  // ASCII fast path avoids NFKC/NFD allocations for the vast majority of filenames
  if (cp >= 0x30 && cp <= 0x39) return SLOT_DIGITS
  if (cp >= 0x41 && cp <= 0x5a) return ASCII_LETTERS[cp - 0x41]
  if (cp >= 0x61 && cp <= 0x7a) return ASCII_LETTERS[cp - 0x61]
  const c = String.fromCodePoint(cp).normalize('NFKC')
  const n0 = c.charCodeAt(0)
  if (n0 >= 0x30 && n0 <= 0x39) return SLOT_DIGITS
  if (n0 >= 0x41 && n0 <= 0x5a) return ASCII_LETTERS[n0 - 0x41]
  if (n0 >= 0x61 && n0 <= 0x7a) return ASCII_LETTERS[n0 - 0x61]
  const row = kanaRow(c)
  if (row) return { rank: 2, label: row }
  if (/^\p{Script=Han}/u.test(c)) return { rank: 3, label: t('漢字') }
  return { rank: 4, label: t('その他の文字') } // (not 「その他」: that one is the command bar's …, "More")
}

/** `sorted` put in group order (stable: the sort stays within each group), and the groups. */
export function groupEntries(sorted: Entry[], by: GroupBy, now = Date.now()): { list: Entry[]; groups: Group[] } {
  const dateOf = by === 'mtime' || by === 'taken' ? makeDateSlotter(now) : null
  const noTaken: Slot = by === 'taken' ? { rank: 1e9, label: t('撮影日時なし') } : SLOT_DIGITS
  const slotOf = (e: Entry): Slot => {
    switch (by) {
      case 'name':
        return nameSlot(e)
      case 'size':
        return sizeSlot(e)
      case 'ext':
        return { rank: e.isDir ? -1 : 0, label: typeLabel(e) }
      case 'mtime':
        return dateOf!(e.mtime)
      case 'taken':
        // not known yet (still being read) waits with the ones that have none
        return e.isDir || !e.taken ? noTaken : dateOf!(e.taken)
    }
  }
  const keyed = sorted.map((e, i) => ({ e, i, s: slotOf(e) }))
  // labels the collator calls equal but that differ (two type names that differ only in width or case) still keep
  // their groups whole: falling back to the list order there interleaved them and split each group into several
  const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  keyed.sort((a, b) => a.s.rank - b.s.rank || (a.s.label === b.s.label ? a.i - b.i : collator.compare(a.s.label, b.s.label) || byCode(a.s.label, b.s.label)))
  const list: Entry[] = new Array(keyed.length)
  const groups: Group[] = []
  keyed.forEach((k, i) => {
    list[i] = k.e
    const last = groups[groups.length - 1]
    if (last && last.label === k.s.label) last.count++
    else groups.push({ label: k.s.label, start: i, count: 1 })
  })
  return { list, groups }
}
