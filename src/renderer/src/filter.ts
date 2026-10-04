// The filter box: what used to be "the name contains this" also takes wildcards and a few conditions, like
// Explorer's search box — `*.jpg`, `ext:png`, `kind:画像`, `size:>10MB`, `date:今日` / `date:>2024-01-01`,
// `label:赤` (カラーラベル). Every term must hold. Windows names cannot contain * ? " : so none of this can mean a real
// name. Pure (tests run it in Node): the labels come in as `labelOf`.
import type { Entry } from '@shared/types'
import { formatKind } from '@shared/formats'
import { fold, foldKana, wildMatch } from '@shared/textmatch'
import type { LabelColor } from './labels'

export type Matcher = (e: Entry) => boolean
/** an item's カラーラベル (labels.ts labelOf) */
export type LabelOf = (path: string) => LabelColor | undefined

/** label: words (English and Japanese, compared as fold does with kana folding on) → a color, or none / any */
const LABEL_WORDS: Array<{ words: string[]; value: LabelColor | 'none' | 'any' }> = [
  { words: ['red', '赤', 'あか', 'レッド'], value: 'red' },
  { words: ['orange', 'オレンジ', '橙', 'だいだい'], value: 'orange' },
  { words: ['yellow', '黄', '黄色', 'きいろ', 'イエロー'], value: 'yellow' },
  { words: ['green', '緑', 'みどり', 'グリーン'], value: 'green' },
  { words: ['blue', '青', 'あお', 'ブルー'], value: 'blue' },
  { words: ['purple', '紫', 'むらさき', 'パープル'], value: 'purple' },
  { words: ['gray', 'grey', 'グレー', 'グレイ', '灰色', '灰', 'はいいろ'], value: 'gray' },
  { words: ['none', 'no', 'なし', '無し'], value: 'none' },
  { words: ['any', 'yes', 'あり', '有り'], value: 'any' }
]
let labelWords: Map<string, LabelColor | 'none' | 'any'> | null = null
function labelWord(w: string): LabelColor | 'none' | 'any' | undefined {
  // (folded the same way whatever the setting says: ｸﾞﾚｰ and ぐれー are grey either way)
  labelWords ??= new Map(LABEL_WORDS.flatMap((x) => x.words.map((k) => [fold(k, true), x.value] as const)))
  return labelWords.get(fold(w.trim(), true))
}
const LABEL_KEYS = new Set(['label', 'ラベル'])

/** An entry's name as it is compared (textmatch.ts fold), kept per entry: the filter tests every row on each key. */
const folded = new WeakMap<Entry, { on: boolean; name: string }>()
export function foldedName(e: Entry): string {
  const on = foldKana()
  const hit = folded.get(e)
  if (hit && hit.on === on) return hit.name
  const name = fold(e.name, on)
  folded.set(e, { on, name })
  return name
}

/** kind: words (English and Japanese) → what they cover */
const KINDS: Array<{ words: string[]; test: (e: Entry) => boolean }> = [
  { words: ['folder', 'フォルダー', 'フォルダ'], test: (e) => e.isDir },
  { words: ['picture', 'image', 'photo', '画像', '写真'], test: (e) => !e.isDir && formatKind(e.ext) === 'image' },
  { words: ['video', 'movie', '動画', 'ビデオ'], test: (e) => !e.isDir && (formatKind(e.ext) === 'video' || (formatKind(e.ext) === 'media' && isVideoLike(e.ext))) },
  { words: ['music', 'audio', 'sound', '音楽', 'オーディオ'], test: (e) => !e.isDir && (formatKind(e.ext) === 'audio' || (formatKind(e.ext) === 'media' && !isVideoLike(e.ext))) },
  { words: ['document', 'doc', '文書', 'ドキュメント'], test: (e) => !e.isDir && ['pdf', 'office', 'odf', 'epub', 'rtf', 'markdown'].includes(formatKind(e.ext) ?? '') },
  { words: ['archive', 'zip', '書庫', '圧縮'], test: (e) => !e.isDir && formatKind(e.ext) === 'archive' },
  { words: ['program', 'app', 'exe', 'プログラム', 'アプリ'], test: (e) => !e.isDir && formatKind(e.ext) === 'exe' }
]
const VIDEO_LIKE = new Set(['.avi', '.wmv', '.asf', '.flv', '.f4v', '.mpg', '.mpeg', '.mpe', '.m1v', '.m2v', '.vob', '.m2ts', '.m2t', '.tp', '.trp', '.divx', '.rm', '.rmvb', '.dv', '.mxf', '.wtv', '.dvr-ms'])
function isVideoLike(ext: string): boolean {
  return VIDEO_LIKE.has(ext)
}

const UNIT: Record<string, number> = { b: 1, kb: 1024, k: 1024, mb: 1024 ** 2, m: 1024 ** 2, gb: 1024 ** 3, g: 1024 ** 3, tb: 1024 ** 4 }

/** "10MB", "1.5 GB", "500" → bytes; NaN when it is not a size. */
function parseSize(s: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]?b?)?$/i.exec(s.trim())
  if (!m) return NaN
  return Number(m[1]) * (UNIT[(m[2] || 'b').toLowerCase()] ?? NaN)
}

/** A comparison "<op><value>" (op one of > >= < <= =, or none: =). */
function splitOp(s: string): { op: string; value: string } {
  const m = /^(>=|<=|>|<|=)?(.*)$/.exec(s)!
  return { op: m[1] ?? '=', value: m[2] }
}

function compare(op: string, a: number, b: number): boolean {
  switch (op) {
    case '>':
      return a > b
    case '>=':
      return a >= b
    case '<':
      return a < b
    case '<=':
      return a <= b
    default:
      return a === b
  }
}

/**
 * A named span of days (today, 今週…) as [from, to) ms, or a date "2024-01-31" / "2024/1/31" as that day. Days are
 * counted on the calendar, not as 24 hours: the day the clocks change is 23 or 25 hours long, and 24-hour steps put
 * the boundaries an hour off from then on. A date that does not exist (2024-13-45, 2024-02-30) is no date.
 */
function dateRange(word: string, now: number): [number, number] | null {
  const today = new Date(now)
  const y0 = today.getFullYear()
  const m0 = today.getMonth()
  const dd = today.getDate()
  const day = (offset: number): number => new Date(y0, m0, dd + offset).getTime()
  const d0 = day(0)
  const w = word.toLowerCase()
  const dow = today.getDay()
  const monthStart = new Date(y0, m0, 1).getTime()
  const yearStart = new Date(y0, 0, 1).getTime()
  switch (w) {
    case 'today':
    case '今日':
      return [d0, day(1)]
    case 'yesterday':
    case '昨日':
      return [day(-1), d0]
    case 'thisweek':
    case '今週':
      return [day(-dow), day(7 - dow)]
    case 'lastweek':
    case '先週':
      return [day(-dow - 7), day(-dow)]
    case 'thismonth':
    case '今月':
      return [monthStart, new Date(y0, m0 + 1, 1).getTime()]
    case 'lastmonth':
    case '先月':
      return [new Date(y0, m0 - 1, 1).getTime(), monthStart]
    case 'thisyear':
    case '今年':
      return [yearStart, new Date(y0 + 1, 0, 1).getTime()]
    case 'lastyear':
    case '昨年':
    case '去年':
      return [new Date(y0 - 1, 0, 1).getTime(), yearStart]
  }
  const m = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/.exec(word)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  if (mo < 0 || mo > 11) return null
  if (m[3] === undefined) return [new Date(y, mo, 1).getTime(), new Date(y, mo + 1, 1).getTime()] // a month
  const d = Number(m[3])
  const from = new Date(y, mo, d)
  if (from.getFullYear() !== y || from.getMonth() !== mo || from.getDate() !== d) return null // rolled over: no such day
  return [from.getTime(), new Date(y, mo, d + 1).getTime()]
}

/** `*` and `?` as in Windows: the whole name must match (textmatch.ts wildMatch, folded as fold does). */
function globMatcher(pattern: string): Matcher {
  const p = Array.from(fold(pattern))
  return (e) => wildMatch(p, Array.from(foldedName(e)))
}

/** the conditions' keys: a term with one of them that could not be read is looked for as text (and said: below) */
const CONDITION_KEYS = new Set(['ext', '拡張子', 'kind', '種類', 'size', 'サイズ', 'date', 'modified', '日付', '更新日時', 'label', 'ラベル'])

/**
 * The terms that name a condition but whose value it could not read ("size:大きい", "date:昨日の朝"): they were looked
 * for as text in the names, and a list with nothing in it gave no hint why (R4). In the order typed.
 */
export function unreadableConditions(query: string, now = Date.now()): string[] {
  const out: string[] = []
  // (any color for label: a word that is a color reads, whatever the item has)
  for (const x of splitTerms(query)) term(x, now, () => 'red', (r) => out.push(r))
  return out
}

/** One term → a matcher. `asText`: told when a condition's value could not be read and it went to the text search. */
function term(raw: string, now: number, labelOf?: LabelOf, asText?: (raw: string) => void): Matcher {
  // the condition is read in its NFKC form: typed with the IME on, `種類：画像` / `サイズ：＞１０ＭＢ` come with full-width
  // characters (the Japanese keys cannot even be typed with it off). Text to find in names is taken as it is
  const norm = raw.normalize('NFKC')
  const colon = norm.indexOf(':')
  if (colon > 0) {
    const key = norm.slice(0, colon).toLowerCase()
    const arg = norm.slice(colon + 1)
    switch (key) {
      case 'ext':
      case '拡張子': {
        const exts = arg
          .split(/[,;|]/)
          .map((x) => x.trim().toLowerCase())
          .filter(Boolean)
          .map((x) => (x.startsWith('.') ? x : '.' + x))
        return (e) => !e.isDir && exts.includes(e.ext)
      }
      case 'kind':
      case '種類': {
        const k = KINDS.find((x) => x.words.includes(arg.toLowerCase()))
        if (k) return k.test
        break
      }
      case 'size':
      case 'サイズ': {
        const { op, value } = splitOp(arg)
        const n = parseSize(value)
        // a folder has no size here (its total is only known once computed)
        if (Number.isFinite(n)) return (e) => !e.isDir && compare(op, e.size, n)
        break
      }
      case 'date':
      case 'modified':
      case '日付':
      case '更新日時': {
        const { op, value } = splitOp(arg)
        const r = dateRange(value, now)
        if (!r) break
        const [from, to] = r
        if (op === '>') return (e) => e.mtime >= to
        if (op === '>=') return (e) => e.mtime >= from
        if (op === '<') return (e) => e.mtime < from
        if (op === '<=') return (e) => e.mtime < to
        return (e) => e.mtime >= from && e.mtime < to
      }
      case 'label':
      case 'ラベル': {
        // one color or several (label:red,blue), none / any; a word that is no color leaves it as text
        const want = arg.split(/[,;|]/).filter((x) => x.trim()).map(labelWord)
        if (!want.length || want.some((x) => x === undefined)) break
        const set = new Set(want)
        return (e) => {
          const c = labelOf?.(e.path)
          return c ? set.has(c) || set.has('any') : set.has('none')
        }
      }
    }
    if (CONDITION_KEYS.has(key)) asText?.(raw)
  }
  if (/[*?]/.test(raw)) return globMatcher(raw)
  const q = fold(raw)
  return (e) => foldedName(e).includes(q)
}

/**
 * The filter box's text as a test for each item, or null when it is empty. Terms are separated by spaces (a term in
 * "double quotes" may hold spaces); all of them must hold. A condition that makes no sense ("size:big") is taken as
 * text to find in the names, as the plain filter always did.
 */
export function compileFilter(query: string, now = Date.now(), labelOf?: LabelOf): Matcher | null {
  const terms = splitTerms(query)
  if (!terms.length) return null
  const tests = terms.map((x) => term(x, now, labelOf))
  return (e) => tests.every((f) => f(e))
}

/** The terms: separated by spaces, a term in "double quotes" may hold spaces. */
function splitTerms(query: string): string[] {
  return [...query.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean)
}

/** The query has a label: condition (a label put on or taken off changes what it lets through). */
export function usesLabels(query: string): boolean {
  return splitTerms(query).some((x) => {
    const n = x.normalize('NFKC')
    const colon = n.indexOf(':')
    return colon > 0 && LABEL_KEYS.has(n.slice(0, colon).toLowerCase())
  })
}
