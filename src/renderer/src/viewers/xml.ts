// Small helpers for the documents inside zip containers (docx / xlsx / pptx, OpenDocument, EPUB). What comes out of
// them only ever goes into elements the app makes, as text: the file's own markup is never put on the page.
import type { ZipPart } from '@shared/types'
import { api } from '../api'

/** Parts bigger than this are not handed to DOMParser (it blocks the page: 11 MB took 0.4 s, measured). */
export const DOM_MAX = 4 * 1024 * 1024
export const PART_MAX = 16 * 1024 * 1024

export function readParts(path: string, names: string[], maxBytes = PART_MAX): Promise<Record<string, ZipPart>> {
  return api.archive.readParts(path, names, maxBytes)
}

export function parseXml(text: string, type: DOMParserSupportedType = 'application/xml'): Document | null {
  if (text.length > DOM_MAX) return null
  const doc = new DOMParser().parseFromString(text, type)
  return doc.getElementsByTagName('parsererror').length ? null : doc
}

/** The element's children with this local name (namespaces ignored: prefixes differ between producers). */
export function kids(e: Element, name: string): Element[] {
  const out: Element[] = []
  for (const c of e.children) if (c.localName === name) out.push(c)
  return out
}
export function kid(e: Element, name: string): Element | null {
  for (const c of e.children) if (c.localName === name) return c
  return null
}
/** The first descendant with this local name. */
export function find(root: Document | Element, name: string): Element | null {
  const all = root.getElementsByTagName('*')
  for (const e of all) if (e.localName === name) return e
  return null
}
export function findAll(root: Document | Element, name: string): Element[] {
  const out: Element[] = []
  for (const e of root.getElementsByTagName('*')) if (e.localName === name) out.push(e)
  return out
}
/** An attribute by local name, whatever its prefix (w:val, r:id, table:number-columns-repeated…). */
export function attr(e: Element, name: string): string | null {
  for (const a of e.attributes) if (a.localName === name) return a.value
  return null
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
/** XML text as characters (for the regex readers). */
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, k: string) => {
    if (k[0] === '#') {
      const n = k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return ENTITIES[k.toLowerCase()] ?? m
  })
}

/**
 * Attributes of one start tag, under the name as written and under the local name:
 * `<sheet name="A" r:id="rId1"/>` → { name: 'A', 'r:id': 'rId1', id: 'rId1' }. An unprefixed attribute keeps the
 * local name for itself (`<p:sldId id="256" r:id="rId2"/>` gives id 256 whatever the order): read relationship ids
 * with `relId`.
 */
/**
 * The elements named `name` in `xml`, in order: the tag as written, its attributes and its body. `name` without a
 * prefix matches it under any prefix ('row' → <row>, <x:row>); with one ('w:p', 'text:(?:p|h)') exactly that.
 * Each closing tag is found with indexOf, and an element that never closes ends the scan (nothing after it can be
 * closed either): a `<x>[\s\S]*?</x>` regex looks from every opening tag to the end of the text, and a few KB of
 * unclosed tags in a crafted document froze the preview for minutes. A self-closing `<name …/>` comes with an empty
 * body. The same name nested in itself is not handled (none of the parts read this way nest). A start tag's
 * attributes stop at the next "<" as well as at ">": `[^>]*` ran from every unfinished `<si ` to the end of the text.
 */
export function* elements(xml: string, name: string): Generator<{ tag: string; attrs: string; body: string; whole: string; start: number }> {
  const open = new RegExp(`<(${name.includes(':') ? name : `(?:[\\w.-]+:)?${name}`})(?=[\\s/>])([^<>]*?)(/?)>`, 'g')
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    if (m[3]) {
      yield { tag: m[1], attrs: m[2], body: '', whole: m[0], start: m.index }
      continue
    }
    const close = `</${m[1]}>`
    const end = xml.indexOf(close, open.lastIndex)
    if (end < 0) return
    yield { tag: m[1], attrs: m[2], body: xml.slice(open.lastIndex, end), whole: xml.slice(m.index, end + close.length), start: m.index }
    open.lastIndex = end + close.length
  }
}

/** `xml` without the elements named `name` (found as `elements` finds them; one that never closes stays). */
export function withoutElements(xml: string, name: string): string {
  let out = ''
  let from = 0
  for (const m of elements(xml, name)) {
    out += xml.slice(from, m.start)
    from = m.start + m.whole.length
  }
  return from ? out + xml.slice(from) : xml
}

export function tagAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  const own = new Set<string>()
  // names are bounded: an unbounded `[\w.-]+` gave back one character at a time along an 80 KB word (quadratic)
  for (const m of tag.matchAll(/([\w.-]{1,64}:)?([\w.-]{1,64})\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    const v = unescapeXml(m[4] ?? m[5] ?? '')
    if (m[1]) {
      out[m[1] + m[2]] = v
      if (!own.has(m[2])) out[m[2]] = v
    } else {
      out[m[2]] = v
      own.add(m[2])
    }
  }
  return out
}

/** The relationship id of a tag (`r:id`, whatever the prefix is called). */
export function relId(a: Record<string, string>): string | undefined {
  for (const [k, v] of Object.entries(a)) if (/^[\w.-]+:id$/.test(k)) return v
  return undefined
}

/** A path inside the zip: `rel` against the folder of `base` ("word/document.xml" + "media/a.png"). */
export function resolvePart(base: string, rel: string): string {
  let r = rel
  try {
    r = decodeURIComponent(rel)
  } catch {
    /* as written */
  }
  r = r.replace(/[?#].*$/, '')
  const parts = r.startsWith('/') ? [] : base.split('/').slice(0, -1)
  for (const p of r.replace(/^\/+/, '').split('/')) {
    if (!p || p === '.') continue
    if (p === '..') parts.pop()
    else parts.push(p)
  }
  return parts.join('/')
}

/** Relationships (`_rels/*.rels`): id → the part it points at (external links left out). */
export function relationships(text: string | undefined, owner: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!text) return map
  for (const m of text.matchAll(/<Relationship\b[^<>]*>/g)) {
    const a = tagAttrs(m[0])
    if (!a['Id'] || !a['Target'] || a['TargetMode'] === 'External') continue
    map.set(a['Id'], resolvePart(owner, a['Target']))
  }
  return map
}
