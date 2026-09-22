/**
 * Small Markdown → DOM renderer for the preview pane. Builds elements with createElement / textContent
 * only (never innerHTML), so arbitrary files cannot inject markup. Covers the everyday subset: ATX
 * headings, paragraphs, emphasis, inline code, strike-through, links, images, fenced / indented code,
 * block quotes, rules, nested bullet / numbered / task lists and pipe tables.
 */

export interface MarkdownOptions {
  /** resolve a relative image / link target against the document's folder */
  resolve(href: string): string
  /** a link was clicked */
  onLink(href: string): void
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>|(\*\*|__)(?=\S)([\s\S]*?\S)\8|(\*|_)(?=\S)([\s\S]*?\S)\10|~~(?=\S)([\s\S]*?\S)~~|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'")\]])/g

function inline(text: string, into: HTMLElement, o: MarkdownOptions): void {
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0
    if (i > last) into.append(text.slice(last, i))
    if (m[1] !== undefined) into.append(el('code', 'md-code', m[2].trim()))
    else if (m[3] !== undefined) {
      const img = el('img', 'md-img')
      img.alt = m[3]
      img.src = /^[a-z]+:/i.test(m[4]) ? m[4] : o.resolve(m[4])
      into.append(img)
    } else if (m[5] !== undefined) into.append(link(m[5], m[6], o))
    else if (m[7] !== undefined) into.append(link(m[7], m[7], o))
    else if (m[8] !== undefined) {
      const b = el('strong')
      inline(m[9], b, o)
      into.append(b)
    } else if (m[10] !== undefined) {
      const em = el('em')
      inline(m[11], em, o)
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
    o.onLink(href)
  })
  return a
}

interface ListItem {
  indent: number
  ordered: boolean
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
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/)
    if (h) {
      flushPara()
      const hx = el(`h${h[1].length}` as 'h1', 'md-h')
      inline(h[2], hx, o)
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
          break
        }
        items.push({
          indent: m[1].replace(/\t/g, '  ').length,
          ordered: /\d/.test(m[2]),
          text: m[4],
          task: m[3] ? (/x/i.test(m[3]) ? 'done' : 'todo') : 'none'
        })
        i++
      }
      root.append(buildList(items, 0, o))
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

function buildList(items: ListItem[], from: number, o: MarkdownOptions): HTMLElement {
  const base = items[from].indent
  const list = el(items[from].ordered ? 'ol' : 'ul', 'md-list')
  let k = from
  while (k < items.length && items[k].indent >= base) {
    const it = items[k]
    if (it.indent > base) {
      // deeper: nest under the previous <li>
      const sub = buildList(items, k, o)
      const li = list.lastElementChild ?? list.appendChild(el('li'))
      li.append(sub)
      while (k < items.length && items[k].indent > base) k++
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
  return list
}
