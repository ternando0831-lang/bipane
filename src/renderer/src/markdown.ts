/**
 * Small Markdown → DOM renderer for the preview pane. Builds elements with createElement / textContent
 * only (never innerHTML), so arbitrary files cannot inject markup. Covers the everyday subset: ATX
 * headings, paragraphs, emphasis, inline code, strike-through, links, images, fenced / indented code,
 * block quotes, rules, nested bullet / numbered / task lists and pipe tables.
 */

export interface MarkdownOptions {
  /** URL to load an image from (relative ones against the document's folder), or null to leave it out */
  resolve(href: string): string | null
  /** a link was clicked (in-page `#anchor` links are handled here and never reach this) */
  onLink(href: string): void
}

/** GitHub's heading anchors: lower case, punctuation dropped, spaces → '-' (Japanese letters stay). */
function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

// `_` emphasis only at word edges (snake_case_name stays plain, as in CommonMark); `*` works anywhere
// groups: 1-2 code, 3-4 image, 5-6 link, 7 <autolink>, 8 **strong**, 9 __strong__, 10 *em*, 11 _em_, 12 ~~strike~~, 13 bare URL
const INLINE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>|\*\*(?=\S)([\s\S]*?\S)\*\*|(?<![\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])|\*(?=\S)([\s\S]*?\S)\*|(?<![\p{L}\p{N}_])_(?=\S)([\s\S]*?\S)_(?![\p{L}\p{N}_])|~~(?=\S)([\s\S]*?\S)~~|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'")\]])/gu

function inline(text: string, into: HTMLElement, o: MarkdownOptions): void {
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0
    if (i > last) into.append(text.slice(last, i))
    if (m[1] !== undefined) into.append(el('code', 'md-code', m[2].trim()))
    else if (m[3] !== undefined) {
      const src = o.resolve(m[4])
      if (src) {
        const img = el('img', 'md-img')
        img.alt = m[3]
        img.src = src
        into.append(img)
      } else if (m[3]) into.append(`[${m[3]}]`)
    } else if (m[5] !== undefined) into.append(link(m[5], m[6], o))
    else if (m[7] !== undefined) into.append(link(m[7], m[7], o))
    else if (m[8] !== undefined || m[9] !== undefined) {
      const b = el('strong')
      inline(m[8] ?? m[9], b, o)
      into.append(b)
    } else if (m[10] !== undefined || m[11] !== undefined) {
      const em = el('em')
      inline(m[10] ?? m[11], em, o)
      into.append(em)
    } else if (m[12] !== undefined) {
      const s = el('s')
      inline(m[12], s, o)
      into.append(s)
    } else if (m[13] !== undefined) into.append(link(m[13], m[13], o))
    last = i + m[0].length
  }
  if (last < text.length) into.append(text.slice(last))
}

function link(label: string, href: string, o: MarkdownOptions): HTMLAnchorElement {
  const a = el('a', 'md-link')
  a.textContent = label
  a.href = '#'
  a.title = href
  a.addEventListener('click', (e) => {
    e.preventDefault()
    if (href.startsWith('#')) {
      // a table of contents: scroll to the heading inside the preview
      let want = href.slice(1)
      try {
        want = decodeURIComponent(want)
      } catch {
        /* keep as written */
      }
      const target = [...(a.closest('.md')?.querySelectorAll<HTMLElement>('[data-anchor]') ?? [])].find(
        (h) => h.dataset['anchor'] === slug(want) || h.dataset['anchor'] === want.toLowerCase()
      )
      target?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      return
    }
    o.onLink(href)
  })
  return a
}

interface ListItem {
  indent: number
  ordered: boolean
  /** the number an ordered list starts at */
  start: number
  text: string
  task: 'none' | 'todo' | 'done'
}

export function renderMarkdown(src: string, o: MarkdownOptions): HTMLElement {
  const root = el('div', 'md')
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  let para: string[] = []
  const flushPara = (): void => {
    if (!para.length) return
    const p = el('p')
    inline(para.join(' '), p, o)
    root.append(p)
    para = []
  }
  const listRe = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/

  while (i < lines.length) {
    const line = lines[i]
    // fenced code
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*(\S*)/)
    if (fence) {
      flushPara()
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith(fence[1])) body.push(lines[i++])
      i++
      const pre = el('pre', 'md-pre')
      const code = el('code', undefined, body.join('\n'))
      if (fence[2]) code.dataset['lang'] = fence[2]
      pre.append(code)
      root.append(pre)
      continue
    }
    // closing #s need a space before them: "# C#" keeps its #
    const h = line.match(/^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/)
    if (h) {
      flushPara()
      const hx = el(`h${h[1].length}` as 'h1', 'md-h')
      inline(h[2], hx, o)
      hx.dataset['anchor'] = slug(hx.textContent ?? '')
      root.append(hx)
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara()
      root.append(el('hr', 'md-hr'))
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      flushPara()
      const body: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      const q = el('blockquote', 'md-quote')
      q.append(renderMarkdown(body.join('\n'), o))
      root.append(q)
      continue
    }
    // pipe table: header, separator, rows
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flushPara()
      const cells = (l: string): string[] =>
        l
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim())
      const table = el('table', 'md-table')
      const thead = el('thead')
      const tr = el('tr')
      for (const c of cells(line)) {
        const th = el('th')
        inline(c, th, o)
        tr.append(th)
      }
      thead.append(tr)
      table.append(thead)
      const tbody = el('tbody')
      i += 2
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const r = el('tr')
        for (const c of cells(lines[i])) {
          const td = el('td')
          inline(c, td, o)
          r.append(td)
        }
        tbody.append(r)
        i++
      }
      table.append(tbody)
      root.append(table)
      continue
    }
    // lists (nesting by indentation)
    if (listRe.test(line)) {
      flushPara()
      const items: ListItem[] = []
      while (i < lines.length) {
        const m = lines[i].match(listRe)
        if (!m) {
          // a continuation line indented under the previous item joins it
          if (items.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*$/.test(lines[i])) {
            items[items.length - 1].text += ' ' + lines[i].trim()
            i++
            continue
          }
          // a "loose" list: blank lines between items keep the list (and its numbering) going
          if (items.length && !lines[i].trim()) {
            let j = i
            while (j < lines.length && !lines[j].trim()) j++
            if (j < lines.length && listRe.test(lines[j])) {
              i = j
              continue
            }
          }
          break
        }
        items.push({
          indent: m[1].replace(/\t/g, '  ').length,
          ordered: /\d/.test(m[2]),
          start: /\d/.test(m[2]) ? parseInt(m[2], 10) : 1,
          text: m[4],
          task: m[3] ? (/x/i.test(m[3]) ? 'done' : 'todo') : 'none'
        })
        i++
      }
      root.append(buildList(items, 0, o).list)
      continue
    }
    // indented code (4 spaces / tab) when not inside a paragraph
    if (!para.length && /^( {4}|\t)/.test(line) && line.trim()) {
      const body: string[] = []
      while (i < lines.length && (/^( {4}|\t)/.test(lines[i]) || !lines[i].trim())) body.push(lines[i++].replace(/^( {4}|\t)/, ''))
      while (body.length && !body[body.length - 1].trim()) body.pop()
      const pre = el('pre', 'md-pre')
      pre.append(el('code', undefined, body.join('\n')))
      root.append(pre)
      continue
    }
    if (!line.trim()) {
      flushPara()
      i++
      continue
    }
    para.push(line.trim())
    i++
  }
  flushPara()
  return root
}

/** One list level starting at `from`; returns it and the index of the first item that does not belong to it. */
function buildList(items: ListItem[], from: number, o: MarkdownOptions): { list: HTMLElement; next: number } {
  const base = items[from].indent
  const list = el(items[from].ordered ? 'ol' : 'ul', 'md-list')
  if (items[from].ordered && items[from].start !== 1) list.setAttribute('start', String(items[from].start))
  let k = from
  while (k < items.length && items[k].indent >= base) {
    const it = items[k]
    if (it.indent > base) {
      // deeper: nest under the previous <li>; the sub-list says where it stopped (an item indented less than
      // the sub-list but more than this level starts another sub-list instead of being dropped)
      const sub = buildList(items, k, o)
      const li = list.lastElementChild ?? list.appendChild(el('li'))
      li.append(sub.list)
      k = sub.next
      continue
    }
    const li = el('li', it.task !== 'none' ? 'md-task' : undefined)
    if (it.task !== 'none') {
      const box = el('input')
      box.type = 'checkbox'
      box.checked = it.task === 'done'
      box.disabled = true
      li.append(box, ' ')
    }
    inline(it.text, li, o)
    list.append(li)
    k++
  }
  return { list, next: k }
}
