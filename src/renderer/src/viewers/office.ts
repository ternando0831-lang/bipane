// Word / Excel / PowerPoint (Office Open XML) without Office: the text, headings, tables and slides read out of the
// zip. It is a look at the content, not a rendering of the layout.
import { t } from '@shared/i18n'
import { button, el, type ViewCtx } from './ctx'
import { attr, elements, find, kid, kids, parseXml, readParts, relationships, relId, tagAttrs, unescapeXml, withoutElements } from './xml'

// The parts are read with regexes when they are too big for DOMParser, and the text is the document's (untrusted): a
// tag's attributes are matched as `[^<>]*`, never `[^>]*` — the latter runs from every unfinished `<t ` to the end of
// the text (quadratic: a 1 MB sharedStrings.xml of `<si ` held the preview for a minute)

const TEXT_MAX = 300_000
export const SHEET_ROWS = 200
export const SHEET_COLS = 40

/** The part could not be read: say why and show Windows' thumbnail instead. */
function unreadable(ctx: ViewCtx, tooBig?: boolean): Promise<void> {
  return ctx.fallback(tooBig ? t('大きすぎるため中身は表示しません') : t('この文書を読み込めませんでした'))
}

// ---------- Word ----------

export async function docx(ctx: ViewCtx): Promise<void> {
  const parts = await readParts(ctx.e.path, ['word/document.xml', 'word/styles.xml'])
  if (!ctx.alive()) return
  const main = parts['word/document.xml']
  if (!main?.text) return unreadable(ctx, main?.tooBig)
  const page = el('div', 'pv-doc pv-page')
  const doc = parseXml(main.text)
  /** the text stopped at TEXT_MAX: said at the end (it stopped with nothing to tell) */
  let cut = false
  if (!doc) {
    // too big for DOMParser: the paragraphs' text only
    let length = 0 // (the page's textContent, rebuilt for every paragraph, made this quadratic)
    for (const m of elements(main.text, 'w:p')) {
      const s = [...m.body.matchAll(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>/g)].map((x) => unescapeXml(x[1])).join('')
      if (s) page.append(el('p', '', s))
      length += s.length
      if (length > TEXT_MAX) {
        cut = true
        break
      }
    }
  } else {
    const headings = headingStyles(parts['word/styles.xml']?.text)
    const body = find(doc, 'body')
    let budget = TEXT_MAX
    const block = (e: Element, into: HTMLElement): void => {
      if (budget <= 0) {
        cut = true
        return
      }
      if (e.localName === 'p') {
        const text = runText(e)
        const style = attr(kid(kid(e, 'pPr') ?? e, 'pStyle') ?? e, 'val') ?? ''
        const level = headings.get(style)
        const list = !!find(kid(e, 'pPr') ?? e, 'numPr')
        const p = el(level ? (`h${Math.min(level + 1, 6)}` as 'h3') : 'p', list ? 'li' : '', (list ? '• ' : '') + text)
        if (!text && !level) p.className = 'empty'
        into.append(p)
        budget -= text.length
      } else if (e.localName === 'tbl') {
        const table = el('table', 'pv-table')
        for (const tr of kids(e, 'tr')) {
          const row = el('tr')
          for (const tc of kids(tr, 'tc')) row.append(el('td', '', kids(tc, 'p').map(runText).join('\n')))
          table.append(row)
        }
        into.append(table)
        budget -= table.textContent!.length
      } else if (e.localName === 'sdt') {
        const content = kid(e, 'sdtContent')
        if (content) for (const c of content.children) block(c, into)
      }
    }
    if (body) for (const c of body.children) block(c, page)
  }
  if (!page.textContent!.trim()) return ctx.fallback(t('文字のない文書です'))
  if (cut) page.append(el('div', 'pv-more', t('… 文書の先頭だけを表示しています')))
  ctx.stage.append(page)
}

/** The text of a paragraph's runs: w:t, tabs and breaks (deleted revisions and field codes are other elements). */
function runText(p: Element): string {
  let s = ''
  for (const e of p.getElementsByTagName('*')) {
    if (e.localName === 't') s += e.textContent ?? ''
    else if (e.localName === 'tab') s += '\t'
    else if (e.localName === 'br' || e.localName === 'cr') s += '\n'
  }
  return s
}

/** Style id → heading level. Japanese Word names its heading styles "1", "2"…: go by the style's name. */
function headingStyles(styles: string | undefined): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 1; i <= 9; i++) map.set(`Heading${i}`, i)
  map.set('Title', 1)
  if (!styles) return map
  for (const m of elements(styles, 'w:style')) {
    const id = tagAttrs('<w:style' + m.attrs + '>')['styleId']
    const name = /<w:name\s+w:val="([^"]*)"/.exec(m.body)?.[1]?.toLowerCase() ?? ''
    const h = /^heading (\d)$/.exec(name)
    if (id && h) map.set(id, Number(h[1]))
    else if (id && name === 'title') map.set(id, 1)
  }
  return map
}

// ---------- Excel ----------

export interface Sheet {
  name: string
  /** rows to show: [row number, cells by column index] */
  load(): Promise<Array<[number, string[]]> | 'tooBig' | null>
}

export async function xlsx(ctx: ViewCtx): Promise<void> {
  const parts = await readParts(ctx.e.path, ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml'])
  if (!ctx.alive()) return
  const wb = parts['xl/workbook.xml']?.text
  if (!wb) return unreadable(ctx, parts['xl/workbook.xml']?.tooBig)
  const rels = relationships(parts['xl/_rels/workbook.xml.rels']?.text, 'xl/workbook.xml')
  const strings = sharedStrings(parts['xl/sharedStrings.xml']?.text)
  const dates = dateStyles(parts['xl/styles.xml']?.text)
  const date1904 = /<(\w+:)?workbookPr\b[^<>]*date1904="(1|true)"/.test(wb)
  const sheets: Sheet[] = []
  for (const m of wb.matchAll(/<(\w+:)?sheet\b[^<>]*>/g)) {
    const a = tagAttrs(m[0])
    const target = rels.get(relId(a) ?? '')
    if (!target || a['state'] === 'hidden' || a['state'] === 'veryHidden') continue
    sheets.push({
      name: a['name'] ?? '',
      load: async () => {
        const r = await readParts(ctx.e.path, [target])
        const p = r[target]
        if (p?.tooBig) return 'tooBig'
        return p?.text ? sheetRows(p.text, strings, dates, date1904) : null
      }
    })
  }
  if (parts['xl/sharedStrings.xml']?.tooBig) ctx.row(t('注意'), t('文字列の表が大きすぎるため一部を表示できません'))
  showSheets(ctx, sheets)
}

/** Sheets as a table with tabs underneath (like Excel), each read when its tab is chosen. */
export function showSheets(ctx: ViewCtx, sheets: Sheet[]): void {
  if (!sheets.length) return void ctx.fallback(t('シートがありません'))
  ctx.row(t('シート'), String(sheets.length))
  const wrap = el('div', 'pv-doc pv-sheets')
  const grid = el('div', 'pv-sheet-grid')
  const tabs = el('div', 'pv-sheet-tabs')
  wrap.append(grid, tabs)
  ctx.stage.append(wrap)
  let seq = 0
  const show = async (i: number): Promise<void> => {
    const my = ++seq
    for (const [j, b] of [...tabs.children].entries()) b.classList.toggle('on', j === i)
    grid.replaceChildren(el('div', 'pv-empty', t('読み込み中…')))
    const rows = await sheets[i].load()
    if (!ctx.alive() || my !== seq) return
    if (rows === 'tooBig') return void grid.replaceChildren(el('div', 'pv-empty', t('大きすぎるため中身は表示しません')))
    if (!rows || !rows.length) return void grid.replaceChildren(el('div', 'pv-empty', t('空のシートです')))
    grid.replaceChildren(table(rows))
    // read up to a limit: said (a sheet of 5,000 rows ended at 200 with nothing to tell there was more)
    const cut = rows.length >= SHEET_ROWS
    const wide = rows.some(([, cells]) => cells.length >= SHEET_COLS)
    if (cut || wide)
      grid.append(
        el(
          'div',
          'pv-more',
          cut && wide
            ? t('… 先頭 {rows} 行・{cols} 列までを表示しています', { rows: SHEET_ROWS, cols: SHEET_COLS })
            : cut
              ? t('… 先頭 {rows} 行までを表示しています', { rows: SHEET_ROWS })
              : t('… {cols} 列目までを表示しています', { cols: SHEET_COLS })
        )
      )
  }
  // a sheet that cannot be read (the file changed or went away, a damaged part) says so instead of 読み込み中… forever
  // (only the sheet still asked for: a sheet left for another that then failed wrote over the other's table: R5)
  const open = (i: number): void => {
    const shown = show(i)
    const my = seq // (show takes its turn before it waits)
    void shown.catch(() => {
      if (ctx.alive() && seq === my) grid.replaceChildren(el('div', 'pv-empty', t('読み込めませんでした')))
    })
  }
  if (sheets.length > 1) sheets.forEach((s, i) => tabs.append(button(s.name, () => open(i), 'pv-sheet-tab')))
  else tabs.remove()
  open(0)
}

function colName(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

function table(rows: Array<[number, string[]]>): HTMLTableElement {
  const width = Math.min(SHEET_COLS, Math.max(1, ...rows.map(([, c]) => c.length)))
  const tbl = el('table', 'pv-table pv-sheet')
  const head = el('tr')
  head.append(el('th'))
  for (let c = 0; c < width; c++) head.append(el('th', '', colName(c)))
  const thead = el('thead')
  thead.append(head)
  const body = el('tbody')
  for (const [n, cells] of rows) {
    const tr = el('tr')
    tr.append(el('th', '', String(n)))
    for (let c = 0; c < width; c++) {
      const v = cells[c] ?? ''
      const td = el('td', /^-?[\d,.]+%?$/.test(v) ? 'num' : '', v)
      tr.append(td)
    }
    body.append(tr)
  }
  tbl.append(thead, body)
  return tbl
}

/** xl/sharedStrings.xml by regex (it can run to tens of MB). Phonetic guides (<rPh>, furigana) are not the text. */
function sharedStrings(xml: string | undefined): string[] {
  const out: string[] = []
  if (!xml) return out
  for (const m of elements(xml, 'si')) {
    const body = withoutElements(m.body, 'rPh')
    let s = ''
    for (const x of body.matchAll(/<(\w+:)?t(?:\s[^<>]*)?>([^<]*)<\/(\w+:)?t>/g)) s += x[2]
    out.push(unescapeXml(s))
  }
  return out
}

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

/** Style index → whether its number format shows a date or time (and whether it has a time part). */
function dateStyles(xml: string | undefined): Map<number, 'date' | 'datetime' | 'time'> {
  const map = new Map<number, 'date' | 'datetime' | 'time'>()
  if (!xml) return map
  const custom = new Map<number, string>()
  for (const m of xml.matchAll(/<(\w+:)?numFmt\b[^<>]*>/g)) {
    const a = tagAttrs(m[0])
    custom.set(Number(a['numFmtId']), a['formatCode'] ?? '')
  }
  const xfs = elements(xml, 'cellXfs').next().value?.body ?? ''
  let i = 0
  for (const m of xfs.matchAll(/<(\w+:)?xf\b[^<>]*>/g)) {
    const id = Number(tagAttrs(m[0])['numFmtId'] ?? 0)
    const code = custom.get(id)
    let kind: 'date' | 'datetime' | 'time' | null = null
    if (code !== undefined) {
      // quoted text, escapes, colors and conditions out; [h] (elapsed hours) is a time
      // (a bracket stops at the next "[" too: `[[[[…` with no "]" read to the end from every one of them)
      const bare = code.replace(/"[^"]*"|\\.|\[(?![hms]\])[^\][]*\]/gi, '')
      const d = /[yd]|(^|[^h])m{3,}/i.test(bare) || /[年月日]/.test(code)
      const tm = /[hs]|AM\/PM/i.test(bare)
      if (/[ymdhs]/i.test(bare) && !/^[#0,.%E+\-\s?/]*$/.test(bare)) kind = d && tm ? 'datetime' : tm ? 'time' : 'date'
    } else if (BUILTIN_DATE.has(id)) kind = id >= 18 && id <= 21 ? 'time' : id === 22 ? 'datetime' : id >= 45 && id <= 47 ? 'time' : 'date'
    if (kind) map.set(i, kind)
    i++
  }
  return map
}

const pad = (n: number): string => String(n).padStart(2, '0')
function serialDate(v: number, kind: 'date' | 'datetime' | 'time', date1904: boolean): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30) // 1900 system: Excel's fictitious Feb 29 1900 included
  const d = new Date(epoch + Math.round(v * 86400) * 1000)
  const date = `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}`
  const time = `${d.getUTCHours()}:${pad(d.getUTCMinutes())}${d.getUTCSeconds() ? ':' + pad(d.getUTCSeconds()) : ''}`
  return kind === 'date' ? date : kind === 'time' ? time : `${date} ${time}`
}

/** The first rows of a worksheet part, by regex (sheets run to hundreds of MB; only the start is needed). */
function sheetRows(xml: string, strings: string[], dates: Map<number, 'date' | 'datetime' | 'time'>, date1904: boolean): Array<[number, string[]]> {
  const rows: Array<[number, string[]]> = []
  let last = 0
  for (const m of elements(xml, 'row')) {
    const n = Number(tagAttrs('<r ' + m.attrs + '>')['r']) || last + 1
    last = n
    const cells: string[] = []
    let col = 0
    for (const c of elements(m.body, 'c')) {
      const a = tagAttrs('<c ' + c.attrs + '>')
      const ref = /^([A-Z]+)/.exec(a['r'] ?? '')?.[1]
      if (ref) col = [...ref].reduce((s, ch) => s * 26 + ch.charCodeAt(0) - 64, 0) - 1
      if (col >= SHEET_COLS) continue
      const inner = c.body
      const v = /<(\w+:)?v>([^<]*)<\/(\w+:)?v>/.exec(inner)?.[2]
      let s = ''
      switch (a['t']) {
        case 's':
          s = strings[Number(v)] ?? ''
          break
        case 'inlineStr':
          s = unescapeXml([...inner.matchAll(/<(\w+:)?t(?:\s[^<>]*)?>([^<]*)<\/(\w+:)?t>/g)].map((x) => x[2]).join(''))
          break
        case 'b':
          s = v === '1' ? 'TRUE' : 'FALSE'
          break
        case 'str':
        case 'e':
          s = unescapeXml(v ?? '')
          break
        default:
          if (v !== undefined && v !== '') {
            const num = Number(v)
            const kind = dates.get(Number(a['s'] ?? 0))
            s = Number.isFinite(num) ? (kind ? serialDate(num, kind, date1904) : String(Number(num.toPrecision(15)))) : unescapeXml(v)
          }
      }
      cells[col] = s
      col++
    }
    if (cells.some((x) => x)) rows.push([n, Array.from(cells, (x) => x ?? '')])
    if (rows.length >= SHEET_ROWS) break
  }
  return rows
}

// ---------- PowerPoint ----------

export async function pptx(ctx: ViewCtx): Promise<void> {
  const parts = await readParts(ctx.e.path, ['ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels', 'docProps/thumbnail.jpeg'])
  if (!ctx.alive()) return
  const pres = parts['ppt/presentation.xml']?.text
  if (!pres) return unreadable(ctx, parts['ppt/presentation.xml']?.tooBig)
  const rels = relationships(parts['ppt/_rels/presentation.xml.rels']?.text, 'ppt/presentation.xml')
  const order = [...pres.matchAll(/<(\w+:)?sldId\b[^<>]*>/g)].map((m) => rels.get(relId(tagAttrs(m[0])) ?? '')).filter((x): x is string => !!x)
  ctx.row(t('スライド'), String(order.length))
  const shown = order.slice(0, 100)
  const slides = shown.length ? await readParts(ctx.e.path, shown, 4 * 1024 * 1024) : {}
  if (!ctx.alive()) return
  const page = el('div', 'pv-doc pv-page pv-slides')
  const thumb = parts['docProps/thumbnail.jpeg']?.dataUrl
  if (thumb) {
    const img = el('img', 'pv-doc-cover')
    img.src = thumb
    img.alt = ''
    page.append(img)
  }
  shown.forEach((name, i) => {
    const xml = slides[name]?.text ?? ''
    const sec = el('section', 'pv-slide')
    sec.append(el('h4', '', t('スライド {n}', { n: i + 1 })))
    for (const p of elements(xml, 'a:p')) {
      // runs (<a:t>, also with xml:space and other attributes) and line breaks, in order
      let s = ''
      for (const r of p.body.matchAll(/<a:t(?:\s[^<>]*)?>([^<]*)<\/a:t>|<a:br\b[^<>]*\/>/g)) s += r[1] === undefined ? '\n' : unescapeXml(r[1])
      if (s.trim()) sec.append(el('p', '', s))
    }
    page.append(sec)
  })
  if (order.length > shown.length) page.append(el('div', 'pv-more', t('…他 {n} 枚', { n: order.length - shown.length })))
  ctx.stage.append(page)
}
