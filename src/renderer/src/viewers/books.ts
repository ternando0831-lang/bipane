// OpenDocument (LibreOffice: odt / ods / odp) and EPUB: the text, tables, slides, the book's title and cover,
// read out of the zip. Like office.ts, a look at the content rather than a rendering of the layout.
import { t } from '@shared/i18n'
import { el, type ViewCtx } from './ctx'
import { SHEET_COLS, SHEET_ROWS, showSheets, type Sheet } from './office'
import { attr, elements, find, findAll, kids, parseXml, readParts, resolvePart, unescapeXml } from './xml'

const TEXT_MAX = 300_000

/** The text of an OpenDocument paragraph: runs of spaces (text:s), tabs and line breaks are elements there. */
function odfText(e: Element): string {
  let s = ''
  for (const n of e.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) s += n.nodeValue ?? ''
    else if (n.nodeType === Node.ELEMENT_NODE) {
      const c = n as Element
      if (c.localName === 's') s += ' '.repeat(Math.min(Number(attr(c, 'c') ?? 1) || 1, 200))
      else if (c.localName === 'tab') s += '\t'
      else if (c.localName === 'line-break') s += '\n'
      else if (c.localName === 'note' || c.localName === 'annotation') continue
      else s += odfText(c)
    }
  }
  return s
}

export async function odf(ctx: ViewCtx): Promise<void> {
  const parts = await readParts(ctx.e.path, ['content.xml', 'Thumbnails/thumbnail.png'])
  if (!ctx.alive()) return
  const content = parts['content.xml']
  if (!content?.text) return ctx.fallback(content?.tooBig ? t('大きすぎるため中身は表示しません') : t('この文書を読み込めませんでした'))
  const doc = parseXml(content.text)
  if (!doc) {
    // too big for DOMParser: the paragraphs' text only
    const page = el('div', 'pv-doc pv-page')
    let length = 0 // (the page's textContent, rebuilt for every paragraph, made this quadratic)
    for (const m of elements(content.text, 'text:(?:p|h)')) {
      const s = unescapeXml(m.body.replace(/<[^<>]+>/g, '')) // (not [^>]+: from every "<" to the end when none closes)
      if (s.trim()) page.append(el('p', '', s))
      length += s.length
      if (length > TEXT_MAX) {
        page.append(el('div', 'pv-more', t('… 文書の先頭だけを表示しています')))
        break
      }
    }
    return void ctx.stage.append(page)
  }
  const sheet = find(doc, 'spreadsheet')
  if (sheet) return showSheets(ctx, odsSheets(sheet))
  const pres = find(doc, 'presentation')
  const page = el('div', 'pv-doc pv-page' + (pres ? ' pv-slides' : ''))
  const thumb = parts['Thumbnails/thumbnail.png']?.dataUrl
  if (pres && thumb) {
    const img = el('img', 'pv-doc-cover')
    img.src = thumb
    img.alt = ''
    page.append(img)
  }
  if (pres) {
    const slides = kids(pres, 'page')
    ctx.row(t('スライド'), String(slides.length))
    slides.slice(0, 100).forEach((s, i) => {
      const sec = el('section', 'pv-slide')
      sec.append(el('h4', '', attr(s, 'name')?.replace(/^page(\d+)$/, (_m, n: string) => t('スライド {n}', { n })) ?? t('スライド {n}', { n: i + 1 })))
      for (const p of findAll(s, 'p')) {
        const txt = odfText(p)
        if (txt.trim()) sec.append(el('p', '', txt))
      }
      page.append(sec)
    })
  } else {
    const body = find(doc, 'text')
    let budget = TEXT_MAX
    let cut = false
    const block = (e: Element, into: HTMLElement): void => {
      if (budget <= 0) {
        cut = true
        return
      }
      switch (e.localName) {
        case 'h': {
          const level = Number(attr(e, 'outline-level') ?? 1) || 1
          const txt = odfText(e)
          into.append(el(`h${Math.min(level + 1, 6)}` as 'h3', '', txt))
          budget -= txt.length
          break
        }
        case 'p': {
          const txt = odfText(e)
          into.append(el('p', txt ? '' : 'empty', txt))
          budget -= txt.length
          break
        }
        case 'list':
          for (const item of kids(e, 'list-item')) for (const c of item.children) block(c, into)
          break
        case 'section':
          for (const c of e.children) block(c, into)
          break
        case 'table': {
          const table = el('table', 'pv-table')
          for (const row of findAll(e, 'table-row').slice(0, SHEET_ROWS)) {
            const tr = el('tr')
            for (const cell of kids(row, 'table-cell')) tr.append(el('td', '', kids(cell, 'p').map(odfText).join('\n')))
            table.append(tr)
          }
          into.append(table)
          budget -= table.textContent!.length
          break
        }
      }
    }
    if (body) for (const c of body.children) block(c, page)
    // (stopped at TEXT_MAX: said, as for Word)
    if (cut) page.append(el('div', 'pv-more', t('… 文書の先頭だけを表示しています')))
  }
  if (!page.textContent!.trim() && !thumb) return ctx.fallback(t('文字のない文書です'))
  ctx.stage.append(page)
}

/** The sheets of an .ods: rows and cells repeat by count (a sheet often ends in a million empty rows), so both stop
 *  at what the table shows. */
function odsSheets(root: Element): Sheet[] {
  return kids(root, 'table').map((tbl) => ({
    name: attr(tbl, 'name') ?? '',
    load: async () => {
      const rows: Array<[number, string[]]> = []
      let n = 0
      for (const row of findAll(tbl, 'table-row')) {
        const times = Math.min(Number(attr(row, 'number-rows-repeated') ?? 1) || 1, SHEET_ROWS)
        const cells: string[] = []
        for (const cell of row.children) {
          if (cell.localName !== 'table-cell' && cell.localName !== 'covered-table-cell') continue
          const reps = Math.min(Number(attr(cell, 'number-columns-repeated') ?? 1) || 1, SHEET_COLS)
          const txt = kids(cell, 'p').map(odfText).join('\n')
          for (let r = 0; r < reps && cells.length < SHEET_COLS; r++) cells.push(txt)
        }
        for (let r = 0; r < times; r++) {
          n++
          if (cells.some((x) => x)) rows.push([n, cells])
        }
        if (rows.length >= SHEET_ROWS || n > 100_000) break
      }
      return rows.slice(0, SHEET_ROWS)
    }
  }))
}

// ---------- EPUB ----------

export async function epub(ctx: ViewCtx): Promise<void> {
  const c = await readParts(ctx.e.path, ['META-INF/container.xml'])
  if (!ctx.alive()) return
  const opfPath = /full-path="([^"]+)"/.exec(c['META-INF/container.xml']?.text ?? '')?.[1]
  if (!opfPath) return ctx.fallback(t('この文書を読み込めませんでした'))
  const o = await readParts(ctx.e.path, [unescapeXml(opfPath)])
  if (!ctx.alive()) return
  const opf = parseXml(o[unescapeXml(opfPath)]?.text ?? '')
  if (!opf) return ctx.fallback(t('この文書を読み込めませんでした'))
  const base = unescapeXml(opfPath)
  const meta = (name: string): string[] => findAll(opf, name).map((e) => (e.textContent ?? '').trim()).filter(Boolean)
  const title = meta('title')[0]
  const authors = meta('creator')
  if (title) ctx.row(t('題名'), title)
  if (authors.length) ctx.row(t('著者'), authors.join(', '))
  const publisher = meta('publisher')[0]
  if (publisher) ctx.row(t('出版社'), publisher)
  const items = new Map<string, { href: string; type: string; props: string }>()
  for (const it of findAll(opf, 'item')) {
    const id = attr(it, 'id')
    const href = attr(it, 'href')
    if (id && href) items.set(id, { href: resolvePart(base, href), type: attr(it, 'media-type') ?? '', props: attr(it, 'properties') ?? '' })
  }
  // the cover: EPUB 3 marks the item, EPUB 2 names it in a <meta name="cover">
  const coverId =
    [...items.entries()].find(([, v]) => /\bcover-image\b/.test(v.props))?.[0] ??
    findAll(opf, 'meta').find((m) => attr(m, 'name') === 'cover')?.getAttribute('content') ??
    undefined
  const cover = coverId ? items.get(coverId) : undefined
  const spine = findAll(opf, 'itemref')
    .map((r) => items.get(attr(r, 'idref') ?? ''))
    .filter((x): x is { href: string; type: string; props: string } => !!x && /html/.test(x.type))
  const chapters = spine.slice(0, 4).map((x) => x.href)
  const wanted = [...(cover && /^image\//.test(cover.type) ? [cover.href] : []), ...chapters]
  const parts = wanted.length ? await readParts(ctx.e.path, wanted, 4 * 1024 * 1024) : {}
  if (!ctx.alive()) return
  const page = el('div', 'pv-doc pv-page pv-book')
  const coverUrl = cover ? parts[cover.href]?.dataUrl : undefined
  if (coverUrl) {
    const img = el('img', 'pv-doc-cover')
    img.src = coverUrl
    img.alt = ''
    page.append(img)
  }
  if (title) page.append(el('h2', '', title))
  if (authors.length) page.append(el('div', 'pv-book-author', authors.join(', ')))
  let budget = 30_000
  for (const href of chapters) {
    const x = parts[href]?.text
    if (!x || budget <= 0) continue
    const d = parseXml(x, 'application/xhtml+xml') ?? parseXml(x, 'text/html')
    const body = d && find(d, 'body')
    if (!body) continue
    for (const b of body.getElementsByTagName('*')) {
      const tag = b.localName
      if (!/^(h[1-6]|p|li|blockquote|pre|dt|dd)$/.test(tag)) continue
      // counted with the block it is in — any of them up the tree, not only its parent: "blockquote > div > blockquote …"
      // read the whole text once per level (2,400 levels of a 4 MB chapter took 2.5 s; 12 chapters are read)
      if (b.parentElement?.closest('p, li, blockquote, dt, dd')) continue
      const txt = (b.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!txt) continue
      page.append(el(/^h[1-6]$/.test(tag) ? 'h4' : 'p', '', txt))
      budget -= txt.length
      if (budget <= 0) break
    }
  }
  if (budget <= 0 || spine.length > chapters.length) page.append(el('div', 'pv-more', t('… 冒頭のみ表示')))
  ctx.stage.append(page)
}
