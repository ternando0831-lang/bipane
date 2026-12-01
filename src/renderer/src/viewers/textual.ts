// Text formats shown laid out rather than as source: CSV / TSV as a table, JSON indented, Jupyter notebooks as cells,
// RTF as its text, HTML as the page (in a sandbox that runs nothing and loads nothing). Each has 整形 ↔ ソース.
import { t } from '@shared/i18n'
import { api } from '../api'
import { renderMarkdown } from '../markdown'
import { el, type ViewCtx } from './ctx'

/** The encoding in the details, when it is not UTF-8. */
function encodingRow(ctx: ViewCtx, r: { encoding: string }): void {
  if (r.encoding && r.encoding !== 'UTF-8') ctx.row(t('文字コード'), r.encoding)
}

/**
 * The file's text, or null (binary / unreadable) — `ctx` already shows why. `announce` false: a viewer that may still
 * hand the file on to the plain text view (JSON, notebooks) adds the encoding row itself once it keeps the file —
 * the text view adds its own, and there would be two.
 */
async function readText(ctx: ViewCtx, max: number, announce = true): Promise<{ text: string; truncated: boolean; encoding: string } | null> {
  try {
    const r = await api.fs.readHead(ctx.e.path, max)
    if (!ctx.alive()) return null
    if (r.binary) {
      await ctx.fallback(t('バイナリファイル'))
      return null
    }
    if (announce) encodingRow(ctx, r)
    return r
  } catch {
    if (ctx.alive()) ctx.stage.append(el('div', 'pv-empty', t('読み込めませんでした')))
    return null
  }
}

function source(text: string): HTMLPreElement {
  const pre = el('pre', 'pv-text', text)
  pre.hidden = true
  return pre
}

// ---------- CSV / TSV ----------

const CSV_ROWS = 1000

/** RFC 4180 with the delimiter guessed from the first lines (tab / comma / semicolon). */
function parseCsv(text: string, delim: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === delim) {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      if (rows.length >= CSV_ROWS) return rows
    } else cell += c
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

export async function csv(ctx: ViewCtx): Promise<void> {
  const r = await readText(ctx, 256 * 1024)
  if (!r) return
  const text = r.text.replace(/^﻿/, '')
  let delim = ctx.e.ext === '.csv' ? ',' : '\t'
  if (ctx.e.ext === '.csv') {
    const head = text.split(/\r?\n/, 5).join('\n')
    const count = (ch: string): number => head.split(ch).length
    if (count(';') > count(',') && count(';') > count('\t')) delim = ';'
    else if (count('\t') > count(',')) delim = '\t'
  }
  // a truncated read ends mid-row: drop the last one
  const rows = parseCsv(text, delim)
  if (r.truncated && rows.length > 1) rows.pop()
  const width = Math.min(60, Math.max(1, ...rows.map((x) => x.length)))
  const tbl = el('table', 'pv-table pv-sheet')
  const body = el('tbody')
  rows.forEach((cells, i) => {
    const tr = el('tr')
    tr.append(el('th', '', String(i + 1)))
    for (let c = 0; c < width; c++) {
      const v = cells[c] ?? ''
      tr.append(el('td', /^-?[\d,.]+%?$/.test(v) ? 'num' : '', v))
    }
    body.append(tr)
  })
  tbl.append(body)
  const view = el('div', 'pv-doc pv-sheet-grid')
  view.append(tbl)
  if (r.truncated || rows.length >= CSV_ROWS) view.append(el('div', 'pv-more', t('… 先頭 {n} 行のみ表示', { n: rows.length })))
  ctx.row(t('行'), r.truncated ? t('{n} 行以上', { n: rows.length }) : String(rows.length))
  const src = source(r.text)
  ctx.stage.append(view, src)
  ctx.toggle(view, src)
}

// ---------- JSON ----------

/**
 * Whether the indented text would be unreasonable: objects / arrays nesting more than `maxDepth` levels (a deep value
 * overflows the stack), or indentation alone passing `maxIndent` characters — every value is written on a line of
 * its own indented by its depth, so 1 MB of `[[[…]]]` 63 deep became 63 MB. Walked with a stack of its own.
 */
function tooDeepToIndent(value: unknown, maxDepth: number, maxIndent: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 0]]
  let indent = 0
  while (stack.length) {
    const [v, d] = stack.pop()!
    indent += 2 * d
    if (indent > maxIndent) return true
    if (!v || typeof v !== 'object') continue
    if (d >= maxDepth) return true
    for (const x of Array.isArray(v) ? v : Object.values(v)) stack.push([x, d + 1])
  }
  return false
}

export async function json(ctx: ViewCtx): Promise<boolean> {
  const r = await readText(ctx, 1024 * 1024, false)
  if (!r) return true
  let value: unknown
  try {
    if (r.truncated) throw new Error('partial')
    value = JSON.parse(r.text.replace(/^﻿/, ''))
  } catch {
    return false // JSON with comments, a partial read: plain text
  }
  encodingRow(ctx, r)
  // indenting grows with the depth of every value ("[[[[…]]]]" of 8 KB became 32 MB) and very deep values overflow
  // the stack: past a sane depth or size the text is shown as it is
  const indentable = !tooDeepToIndent(value, 64, Math.max(3 * r.text.length, 2_000_000))
  const pretty = el('pre', 'pv-text', indentable ? JSON.stringify(value, null, 2) : r.text)
  const src = source(r.text)
  ctx.stage.append(pretty, src)
  ctx.toggle(pretty, src)
  return true
}

// ---------- Jupyter ----------

interface NbCell {
  cell_type?: unknown
  source?: unknown
  execution_count?: unknown
  outputs?: unknown
}
const joined = (s: unknown): string =>
  Array.isArray(s) ? s.filter((x): x is string => typeof x === 'string').join('') : typeof s === 'string' ? s : ''

export function parseNotebookJson(text: string): { cells: NbCell[]; kernel?: string } | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const nb = raw as { cells?: unknown; metadata?: unknown }
  if (!Array.isArray(nb.cells)) return null
  const meta = nb.metadata && typeof nb.metadata === 'object' ? (nb.metadata as { kernelspec?: unknown }) : null
  const ks = meta?.kernelspec && typeof meta.kernelspec === 'object' ? (meta.kernelspec as { display_name?: unknown }) : null
  const kernel = typeof ks?.display_name === 'string' && ks.display_name ? ks.display_name : undefined
  return { cells: nb.cells.filter((c): c is NbCell => !!c && typeof c === 'object' && !Array.isArray(c)), kernel }
}

export async function notebook(ctx: ViewCtx): Promise<boolean> {
  const r = await readText(ctx, 1024 * 1024, false)
  if (!r) return true
  if (r.truncated) return false
  const parsed = parseNotebookJson(r.text)
  if (!parsed) return false
  encodingRow(ctx, r)
  const { cells, kernel } = parsed
  if (kernel) ctx.row(t('カーネル'), kernel)
  ctx.row(t('セル'), String(cells.length))
  const page = el('div', 'pv-doc pv-page pv-nb')
  for (const c of cells.slice(0, 300)) {
    const src = joined(c.source)
    if (c.cell_type === 'markdown') {
      // images only as data: (attachments and links to files are not loaded)
      page.append(renderMarkdown(src, { resolve: (h) => (/^data:image\//i.test(h) ? h : null), onLink: (h) => void (/^https?:\/\//i.test(h) && window.open(h)) }))
      continue
    }
    const box = el('div', 'pv-nb-cell')
    const execCount = typeof c.execution_count === 'number' && Number.isFinite(c.execution_count) ? `[${c.execution_count}]` : '[ ]'
    box.append(el('div', 'pv-nb-in', execCount), el('pre', 'pv-nb-code', src))
    page.append(box)
    const outputs = Array.isArray(c.outputs) ? c.outputs : []
    for (const rawOut of outputs) {
      if (!rawOut || typeof rawOut !== 'object' || Array.isArray(rawOut)) continue
      const o = rawOut as { text?: unknown; data?: unknown }
      const data = o.data && typeof o.data === 'object' && !Array.isArray(o.data) ? (o.data as Record<string, unknown>) : null
      const png = joined(data?.['image/png']).replace(/\s+/g, '')
      if (png) {
        const img = el('img', 'pv-nb-img')
        img.src = 'data:image/png;base64,' + png
        img.alt = ''
        page.append(img)
        continue
      }
      const text = joined(o.text) || joined(data?.['text/plain'])
      if (text) page.append(el('pre', 'pv-nb-out', text.length > 20_000 ? text.slice(0, 20_000) + '\n…' : text))
    }
  }
  const src = source(r.text)
  ctx.stage.append(page, src)
  ctx.toggle(page, src)
  return true
}

// ---------- RTF ----------

/** Destinations that hold no body text (fonts, colors, styles, pictures, document info…). */
const SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'filetbl', 'revtbl'])
const CODEPAGES: Record<string, string> = { '932': 'shift_jis', '936': 'gbk', '949': 'euc-kr', '950': 'big5', '1250': 'windows-1250', '1251': 'windows-1251', '1252': 'windows-1252', '1253': 'windows-1253', '1254': 'windows-1254', '1255': 'windows-1255', '1256': 'windows-1256', '1257': 'windows-1257', '1258': 'windows-1258', '874': 'windows-874', '65001': 'utf-8' }

/** The text of an RTF document: \'hh bytes decoded in its code page (Shift_JIS for Japanese), \uN as characters. */
export function rtfText(src: string): string {
  let out = ''
  let bytes: number[] = []
  let decoder = new TextDecoder('windows-1252')
  // double-byte code pages: a lead byte written as \'83 may have its trail byte written as a plain character ("A")
  let isLead: ((b: number) => boolean) | null = null
  let awaitingTrail = false
  const push = (b: number): void => {
    bytes.push(b)
    awaitingTrail = !awaitingTrail && !!isLead?.(b)
  }
  const flush = (): void => {
    if (bytes.length) out += decoder.decode(new Uint8Array(bytes))
    bytes = []
    awaitingTrail = false
  }
  const stack: Array<{ skip: boolean; uc: number }> = []
  let skip = false
  let uc = 1
  let pendingSkip = 0 // characters to drop after a \uN (its ANSI stand-in)
  for (let i = 0; i < src.length && out.length < 500_000; i++) {
    const c = src[i]
    if (c === '{') {
      stack.push({ skip, uc })
    } else if (c === '}') {
      flush()
      const s = stack.pop()
      if (s) ({ skip, uc } = s)
    } else if (c === '\\') {
      const n = src[i + 1]
      if (n === "'") {
        const b = parseInt(src.slice(i + 2, i + 4), 16)
        i += 3
        if (pendingSkip > 0) pendingSkip--
        else if (!skip && Number.isFinite(b)) push(b)
        continue
      }
      if (n === '*') {
        skip = true
        i++
        continue
      }
      if (n === '\\' || n === '{' || n === '}') {
        flush()
        if (!skip) out += n
        i++
        continue
      }
      if (n === '~') {
        flush()
        if (!skip) out += ' '
        i++
        continue
      }
      if (n === '\n' || n === '\r') {
        flush()
        if (!skip) out += '\n'
        i++
        continue
      }
      const m = /^([a-z]{1,32})(-?\d{1,10})? ?/i.exec(src.slice(i + 1, i + 45))
      if (!m) {
        i++ // \- \_ and other symbols
        continue
      }
      i += m[0].length
      const word = m[1]
      const arg = m[2] === undefined ? null : Number(m[2])
      if (SKIP.has(word)) skip = true
      else if (word === 'ansicpg' && arg !== null && CODEPAGES[String(arg)]) {
        flush()
        decoder = new TextDecoder(CODEPAGES[String(arg)])
        isLead = arg === 932 ? (b) => (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc) : arg === 936 || arg === 949 || arg === 950 ? (b) => b >= 0x81 && b <= 0xfe : null
      } else if (word === 'uc' && arg !== null) uc = arg
      else if (word === 'u' && arg !== null) {
        flush()
        if (!skip) out += String.fromCharCode(arg < 0 ? arg + 65536 : arg)
        pendingSkip = uc
      } else if (!skip) {
        if (word === 'par' || word === 'line' || word === 'sect' || word === 'page') {
          flush()
          out += '\n'
        } else if (word === 'tab' || word === 'cell') {
          flush()
          out += '\t'
        } else if (word === 'row') {
          flush()
          out += '\n'
        } else if (word === 'emdash' || word === 'endash') {
          flush()
          out += word === 'emdash' ? '—' : '–'
        } else if (word === 'bullet') {
          flush()
          out += '•'
        }
      }
    } else if (c === '\n' || c === '\r') {
      continue
    } else {
      if (pendingSkip > 0) {
        pendingSkip--
        continue
      }
      if (!skip && awaitingTrail && c.charCodeAt(0) < 0x80) {
        push(c.charCodeAt(0))
        continue
      }
      if (!skip) {
        flush()
        out += c
      }
    }
  }
  flush()
  return out.replace(/\n{3,}/g, '\n\n').trim()
}

export async function rtf(ctx: ViewCtx): Promise<void> {
  const r = await readText(ctx, 1024 * 1024)
  if (!r) return
  const text = rtfText(r.text)
  const view = el('pre', 'pv-text pv-prose', text || t('（文字がありません）'))
  const src = source(r.text)
  ctx.stage.append(view, src)
  if (r.truncated) ctx.stage.append(el('div', 'pv-more', t('… 先頭 1 MB のみ表示')))
  ctx.toggle(view, src)
}

// ---------- HTML ----------

/**
 * The page itself, in an iframe with every sandbox restriction on (no scripts, forms, popups, navigation of the app,
 * not even its own origin) and a policy in front of the file's own markup that loads nothing at all — no web
 * resource, no local file, no network share (measured: nothing is requested). Links do not go anywhere.
 */
export async function html(ctx: ViewCtx): Promise<void> {
  const r = await readText(ctx, 1024 * 1024)
  if (!r) return
  const frame = el('iframe', 'pv-html')
  frame.setAttribute('sandbox', '')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.tabIndex = -1
  frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">` + r.text
  const src = source(r.text)
  ctx.stage.append(frame, src)
  ctx.toggle(frame, src)
}
