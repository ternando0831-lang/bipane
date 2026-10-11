import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Entry } from '@shared/types'
import { setLang } from '@shared/i18n'
import { readEntry, touchedPaths } from '../src/renderer/src/journal'
import { rememberTypeNames, sortEntries } from '../src/renderer/src/format'
import { withoutRemoved, type JumpLaunch } from '../src/main/jumpitems'
import { shellFolder } from '../src/main/shellfolders'
import { otherWords } from '../src/renderer/src/palette'

const entry = (name: string, o: Partial<Entry> = {}): Entry => ({
  name,
  path: 'C:\\x\\' + name,
  isDir: false,
  isLink: false,
  hidden: false,
  size: 0,
  mtime: 0,
  birthtime: 0,
  ext: name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '',
  attrs: '',
  attr: 0,
  system: false,
  cloud: 0,
  ...o
})

// ---- 元に戻す: a conversion and a label are one step each, kept in the journal and read back ----
test('journal: 画像を変換 is kept and read back; a format or an item it does not know is not taken', () => {
  const raw = {
    id: 'c1',
    at: 1,
    label: 'x',
    kind: 'convert',
    items: [{ from: 'C:\\a.png', to: 'C:\\a.jpg', made: 5, size: 10 }, { from: 'C:\\b.png' }],
    format: 'jpeg',
    max: 0,
    quality: 90
  }
  const e = readEntry(raw)
  assert.deepEqual(e, { id: 'c1', at: 1, label: 'x', kind: 'convert', items: [{ from: 'C:\\a.png', to: 'C:\\a.jpg', made: 5, size: 10 }], format: 'jpeg', max: 0, quality: 90 })
  assert.deepEqual(touchedPaths(e!), ['C:\\a.png', 'C:\\a.jpg'])
  assert.equal(readEntry({ ...raw, format: 'gif' }), null)
  assert.equal(readEntry({ ...raw, items: [] }), null)
  assert.equal(readEntry({ ...raw, quality: 'high' }), null)
})

test('journal: a カラーラベル put on (or taken off) is kept with the colors before; an unknown color is not taken', () => {
  const e = readEntry({ id: 'l1', at: 1, label: 'x', kind: 'label', items: [['C:\\a', null], ['C:\\b', 'red'], ['C:\\c', 'pink'], [5, 'red']], color: 'blue' })
  assert.deepEqual(e, { id: 'l1', at: 1, label: 'x', kind: 'label', items: [['C:\\a', null], ['C:\\b', 'red']], color: 'blue' })
  // taking a label off is a step too
  assert.equal(readEntry({ id: 'l2', at: 1, label: 'x', kind: 'label', items: [['C:\\a', 'red']], color: null })?.kind, 'label')
  assert.equal(readEntry({ id: 'l3', at: 1, label: 'x', kind: 'label', items: [['C:\\a', 'red']], color: 'pink' }), null)
  assert.equal(readEntry({ id: 'l4', at: 1, label: 'x', kind: 'label', items: [], color: 'red' }), null)
})

// ---- 種類 sorts by the type's name, then the extension ----
test('L13: 種類 goes by the name the column shows (.txt and .log together), then by the extension', () => {
  // by the extension alone: .log, .md, .txt — the two text documents apart
  rememberTypeNames({ '.txt': 'Text Document', '.log': 'Text Document', '.md': 'Markdown File' })
  const list = ['b.txt', 'a.md', 'c.log'].map((n) => entry(n))
  assert.deepEqual(
    sortEntries(list, 'ext', true).map((e) => e.name),
    ['a.md', 'c.log', 'b.txt']
  )
  assert.deepEqual(
    sortEntries(list, 'ext', false).map((e) => e.name),
    ['b.txt', 'c.log', 'a.md']
  )
})

// ---- the jump list ----
const launch: JumpLaunch = { program: 'C:\\app.exe', baseArgs: [], iconPath: 'shell32.dll', iconIndex: 3 }
test('F7: what was taken off the jump list stays off; past what Windows shows, the recent ones give way first', () => {
  const places = { pinned: [{ name: 'A', path: 'C:\\A' }, { name: 'B', path: 'C:\\B' }], recent: ['C:\\r1', 'C:\\r2', 'C:\\r3\\'] }
  const kept = withoutRemoved(places, ['"C:\\B"', '"c:\\r3"'], 0, launch)
  assert.deepEqual(kept.pinned.map((f) => f.path), ['C:\\A'])
  assert.deepEqual(kept.recent, ['C:\\r1', 'C:\\r2'])
  const cut = withoutRemoved(places, [], 3, launch)
  assert.deepEqual(cut.pinned.map((f) => f.path), ['C:\\A', 'C:\\B'])
  assert.deepEqual(cut.recent, ['C:\\r1'])
})

// ---- shell: in the address bar ----
test('N24: shell: names are the folders they stand for; virtual ones and unknown names are not', () => {
  const env = (k: string): string => ({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming', SystemRoot: 'C:\\Windows' })[k] ?? ''
  const known = (k: string): string => ({ downloads: 'D:\\DL', home: 'C:\\Users\\u' })[k] ?? ''
  assert.equal(shellFolder('shell:startup', env, known), 'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup')
  assert.equal(shellFolder('SHELL:Downloads\\sub/x', env, known), 'D:\\DL\\sub\\x')
  assert.equal(shellFolder('shell:system', env, known), 'C:\\Windows\\System32')
  assert.equal(shellFolder('shell:onedrive', env, known), null) // (not set on this PC)
  assert.equal(shellFolder('shell:RecycleBinFolder', env, known), null)
  assert.equal(shellFolder('shell:::{645FF040-5081-101B-9F08-00AA002F954E}', env, known), null)
  assert.equal(shellFolder('C:\\shell:x', env, known), null)
})

// ---- the palette finds a built label by its parts in the other language ----
test('C17: a view or a sort is found by its parts in the other language', () => {
  setLang('ja')
  try {
    assert.deepEqual(otherWords('表示: 大アイコン'), ['View', 'Large icons'])
    setLang('en')
    assert.deepEqual(otherWords('Sort: Date modified'), ['並べ替え', '更新日時'])
  } finally {
    setLang('ja')
  }
})
