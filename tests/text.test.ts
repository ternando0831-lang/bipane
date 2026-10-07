import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdown } from '../src/renderer/src/markdown'
import { elements } from '../src/renderer/src/viewers/xml'
import { sanitizePrefs, DEFAULT_PREFS } from '../src/renderer/src/prefs'
import { setLang, t } from '@shared/i18n'

const o = { resolve: () => null, onLink: () => undefined }
type Stub = { tag: string; children: unknown[]; textContent: string }

test('markdown: headings, closing #s only after a space', () => {
  const root = renderMarkdown('# C#\n## Title ##\n####### seven', o) as unknown as Stub
  const [h1, h2, p] = root.children as Stub[]
  assert.equal(h1.tag, 'h1')
  assert.equal((h1.children as string[]).join(''), 'C#')
  assert.equal(h2.tag, 'h2')
  assert.equal((h2.children as string[]).join(''), 'Title')
  assert.equal(p.tag, 'p', 'seven #s is not a heading')
})

test('markdown: a table line followed by a long run of spaces is not read as a separator the slow way', () => {
  // the separator's pattern let two runs of spaces split the line in every way: 36 s for 256 KB of spaces
  const t0 = performance.now()
  renderMarkdown('| a |\n' + ' '.repeat(100_000), o)
  const ms = performance.now() - t0
  assert.ok(ms < 1500, `${ms.toFixed(0)} ms`)
})

test('markdown: crafted files stay fast (they froze the window for seconds before)', () => {
  const cases = ['# a' + ' '.repeat(200_000) + 'b', '*a '.repeat(80_000), '[a '.repeat(80_000), '>'.repeat(200_000), '`a '.repeat(80_000)]
  for (const text of cases) {
    const t0 = performance.now()
    renderMarkdown(text, o)
    const ms = performance.now() - t0
    assert.ok(ms < 1500, `${text.slice(0, 12)}…: ${ms.toFixed(0)} ms`)
  }
})

test('markdown: one long run of backticks stays fast (each place in the run was tried as an opening)', () => {
  // 64 K backticks took 1.6 s and each doubling 4 times as long: a 256 KB .md froze the window for about 26 s
  for (const text of ['a ' + '`'.repeat(200_000), 'a ' + '`'.repeat(200_000) + ' b']) {
    const t0 = performance.now()
    renderMarkdown(text, o)
    const ms = performance.now() - t0
    assert.ok(ms < 1500, `${ms.toFixed(0)} ms`)
  }
})

test('markdown: code spans still pair runs of the same length', () => {
  const codes = (text: string): string[] => {
    const p = (renderMarkdown(text, o) as unknown as Stub).children[0] as Stub
    return (p.children as Array<Stub | string>).filter((c): c is Stub => typeof c !== 'string' && c.tag === 'code').map((c) => c.textContent)
  }
  assert.deepEqual(codes('a `b` c'), ['b'])
  assert.deepEqual(codes('a `` b`c `` d'), ['b`c'])
  assert.deepEqual(codes('`a``b`'), ['a``b'])
  assert.deepEqual(codes('x ```y``` z'), ['y'])
  assert.deepEqual(codes('a ``b` c'), [], 'runs of different lengths do not pair')
})

test('xml elements: tags with and without a prefix, self-closing ones, and no look-alikes', () => {
  const xml = '<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"/></row><rowBreaks/><x:row r="2"></x:row></sheetData>'
  const rows = [...elements(xml, 'row')]
  assert.deepEqual(
    rows.map((r) => [r.tag, r.attrs.trim()]),
    [
      ['row', 'r="1"'],
      ['x:row', 'r="2"']
    ]
  )
  assert.deepEqual(
    [...elements(rows[0].body, 'c')].map((c) => c.body),
    ['<v>1</v>', '']
  )
})

test('xml elements: unclosed tags end the scan at once', () => {
  const bad = '<a:p>'.repeat(200_000)
  const t0 = performance.now()
  assert.equal([...elements(bad, 'a:p')].length, 0)
  assert.ok(performance.now() - t0 < 200)
})

test('prefs: whatever was saved, the result is well-formed', () => {
  assert.deepEqual(sanitizePrefs(null), DEFAULT_PREFS)
  const p = sanitizePrefs({ theme: 'purple', startup: 'folder', startupFolder: 42, keymap: { copy: 'Ctrl+C', '../x': 'A', paste: 5 }, features: { tray: false } })
  assert.equal(p.theme, 'system')
  assert.equal(p.startup, 'folder')
  assert.equal(p.startupFolder, '')
  assert.deepEqual(p.keymap, { copy: 'Ctrl+C' })
  assert.equal(p.features.tray, false)
  assert.equal(p.features.palette, true)
})

test('i18n: a value is put in once (a list named "{n}" stays that)', () => {
  setLang('en')
  try {
    // an English phrase written as a function: substituting again afterwards turned "{n}" into the count
    const s = t('{query}: {n} 件（Esc で戻る）', { query: '{n}', n: 5 })
    assert.ok(s.startsWith('{n}: 5'), s)
  } finally {
    setLang('ja')
  }
})
