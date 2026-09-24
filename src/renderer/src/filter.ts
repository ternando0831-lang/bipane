// The filter box: what used to be "the name contains this" also takes wildcards and a few conditions, like
// Explorer's search box — `*.jpg`, `ext:png`, `kind:画像`, `size:>10MB`, `date:今日` / `date:>2024-01-01`. Every term
// must hold. Windows names cannot contain * ? " : so none of this can mean a real name. Pure (tests run it in Node).
import type { Entry } from '@shared/types'
import { formatKind } from '@shared/formats'

export type Matcher = (e: Entry) => boolean

const DAY = 86_400_000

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

/** A named span of days (today, 今週…) as [from, to) ms, or a date "2024-01-31" / "2024/1/31" as that day. */
function dateRange(word: string, now: number): [number, number] | null {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const d0 = today.getTime()
  const w = word.toLowerCase()
  const weekStart = d0 - today.getDay() * DAY
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime()
  const yearStart = new Date(today.getFullYear(), 0, 1).getTime()
  switch (w) {
    case 'today':
    case '今日':
      return [d0, d0 + DAY]
    case 'yesterday':
    case '昨日':
      return [d0 - DAY, d0]
    case 'thisweek':
    case '今週':
      return [weekStart, weekStart + 7 * DAY]
    case 'lastweek':
    case '先週':
      return [weekStart - 7 * DAY, weekStart]
    case 'thismonth':
    case '今月':
      return [monthStart, new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime()]
    case 'lastmonth':
    case '先月':
      return [new Date(today.getFullYear(), today.getMonth() - 1, 1).getTime(), monthStart]
    case 'thisyear':
    case '今年':
      return [yearStart, new Date(today.getFullYear() + 1, 0, 1).getTime()]
    case 'lastyear':
    case '昨年':
    case '去年':
      return [new Date(today.getFullYear() - 1, 0, 1).getTime(), yearStart]
  }
  const m = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/.exec(word)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  if (m[3] === undefined) return [new Date(y, mo, 1).getTime(), new Date(y, mo + 1, 1).getTime()] // a month
  const from = new Date(y, mo, Number(m[3])).getTime()
  return [from, from + DAY]
}

/** `*` and `?` as in Windows: the whole name must match. */
function globMatcher(pattern: string): Matcher {
  const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'is')
  return (e) => re.test(e.name)
}

/** One term → a matcher. */
function term(raw: string, now: number): Matcher {
  const colon = raw.indexOf(':')
  if (colon > 0) {
    const key = raw.slice(0, colon).toLowerCase()
    const arg = raw.slice(colon + 1)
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
    }
  }
  if (/[*?]/.test(raw)) return globMatcher(raw)
  const q = raw.toLowerCase()
  return (e) => e.name.toLowerCase().includes(q)
}

/**
 * The filter box's text as a test for each item, or null when it is empty. Terms are separated by spaces (a term in
 * "double quotes" may hold spaces); all of them must hold. A condition that makes no sense ("size:big") is taken as
 * text to find in the names, as the plain filter always did.
 */
export function compileFilter(query: string, now = Date.now()): Matcher | null {
  const terms = [...query.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean)
  if (!terms.length) return null
  const tests = terms.map((x) => term(x, now))
  return (e) => tests.every((f) => f(e))
}
