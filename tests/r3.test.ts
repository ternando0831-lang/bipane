import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Entry } from '@shared/types'
import { compileFilter } from '../src/renderer/src/filter'
import { dateSlot, nameSlot } from '../src/renderer/src/groups'
import { sortEntries } from '../src/renderer/src/format'
import { build, find, normParts, walk, type RawItem } from '../src/main/archivetree'

function entry(name: string, o: Partial<Entry> = {}): Entry {
  const dot = name.lastIndexOf('.')
  const isDir = o.isDir ?? false
  return {
    name,
    path: 'C:\\t\\' + name,
    isDir,
    isLink: false,
    hidden: false,
    size: 0,
    mtime: 0,
    birthtime: 0,
    ext: isDir || dot <= 0 ? '' : name.slice(dot).toLowerCase(),
    attrs: '',
    attr: 0,
    system: false,
    cloud: 0,
    ...o
  }
}
const NOW = new Date(2026, 8, 23, 12, 0, 0).getTime()
const names = (items: Entry[], q: string, now = NOW): string[] => items.filter(compileFilter(q, now) ?? (() => true)).map((e) => e.name)

test('filter: * and ? match as in Windows, and a pattern made to backtrack answers at once', () => {
  const items = [entry('photo.JPG'), entry('abc'), entry('ac'), entry('aXbYc'), entry('aXcYb')]
  assert.deepEqual(names(items, '*.jpg'), ['photo.JPG'])
  assert.deepEqual(names(items, 'a?c'), ['abc'])
  assert.deepEqual(names(items, 'a*b*c'), ['abc', 'aXbYc'], '* stands for nothing too')
  // a regex of `.*` pieces tried every split of the name: 1.4 s for this one (minutes for longer names)
  const long = [entry('a'.repeat(120))]
  const t0 = performance.now()
  assert.deepEqual(names(long, '*a*a*a*a*b'), [])
  const ms = performance.now() - t0
  assert.ok(ms < 300, `${ms.toFixed(0)} ms`)
})

test('filter: conditions typed with the IME on (full-width characters) are conditions', () => {
  const items = [entry('photo.jpg', { size: 20_000_000 }), entry('notes.txt', { size: 10 })]
  assert.deepEqual(names(items, '種類：画像'), ['photo.jpg'])
  assert.deepEqual(names(items, 'サイズ：＞１０ＭＢ'), ['photo.jpg'])
  assert.deepEqual(names(items, 'ｅｘｔ：ｔｘｔ'), ['notes.txt'])
})

test('filter: a date that does not exist is not rolled over into the next month', () => {
  const items = [entry('march2.txt', { mtime: new Date(2026, 2, 2, 12).getTime() })]
  assert.deepEqual(names(items, 'date:2026-03-02'), ['march2.txt'])
  assert.deepEqual(names(items, 'date:2026-02-30'), [], '2026-02-30 is no day (it used to mean March 2)')
  assert.deepEqual(names(items, 'date:2026-13'), [])
})

test('dates: days are calendar days where the clocks change (New York, the Sunday DST began)', () => {
  const tz = process.env['TZ']
  process.env['TZ'] = 'America/New_York'
  try {
    // Monday 9 March 2026, 00:30; Sunday the 8th had 23 hours
    const now = new Date(2026, 2, 9, 0, 30).getTime()
    const saturdayNight = new Date(2026, 2, 7, 23, 30).getTime()
    assert.notEqual(dateSlot(saturdayNight, now).label, '昨日', 'Saturday is not yesterday on Monday')
    assert.equal(dateSlot(new Date(2026, 2, 8, 0, 30).getTime(), now).label, '昨日')
    const items = [entry('sat.txt', { mtime: saturdayNight }), entry('sun.txt', { mtime: new Date(2026, 2, 8, 12).getTime() })]
    assert.deepEqual(names(items, 'date:昨日', now), ['sun.txt'])
  } finally {
    if (tz === undefined) delete process.env['TZ']
    else process.env['TZ'] = tz
  }
})

test('groups: by name, kana by their row whatever the script or width; digits, kanji and the rest together', () => {
  const label = (n: string): string => nameSlot(entry(n)).label
  assert.equal(label('あいう'), 'あ')
  assert.equal(label('アイウ'), 'あ', 'katakana with hiragana')
  assert.equal(label('ｱｲｳ'), 'あ', 'half-width katakana too')
  assert.equal(label('がっこう'), 'か', 'voiced with its row')
  assert.equal(label('ぱん'), 'は')
  assert.equal(label('漢字.txt'), '漢字')
  assert.equal(label('１２３'), '0 - 9')
  assert.equal(label('Ａbc'), 'A')
  assert.equal(label('★'), 'その他の文字')
})

test('sort: 撮影日時 newest first keeps the undated last', () => {
  const list = [entry('x', { taken: 0 }), entry('y', { taken: 200 }), entry('z', { taken: 100 })]
  assert.deepEqual(
    sortEntries(list, 'taken', false).map((e) => e.name),
    ['y', 'z', 'x']
  )
})

const item = (path: string, o: Partial<RawItem> = {}): RawItem => ({ path, isDir: false, size: 1, encrypted: false, link: false, ...o })

test('archive tree: implied folders, names Windows can hold, ".." left out, the first of two same names stays', () => {
  const root = build([
    item('docs/readme.txt', { size: 10, mtime: 1000 }),
    item('Docs/README.TXT', { size: 99 }),
    item('../evil.txt'),
    item('a/../../b.txt'),
    item('C:/x/y.txt', { mtime: 5000 }),
    item('bad:name?.txt'),
    item('con.txt'),
    item('./tar/x.txt'),
    item('docs/sub/', { isDir: true, mtime: 3000 }),
    item('README'),
    item('readme/inside.txt')
  ])
  assert.equal(find(root, ['docs', 'readme.txt'])?.size, 10, 'the first of the two stays')
  assert.equal(find(root, ['DOCS', 'Readme.TXT'])?.size, 10, 'found whatever the case')
  assert.equal(find(root, ['evil.txt']), null)
  assert.equal(find(root, ['b.txt']), null)
  assert.ok(find(root, ['x', 'y.txt']), 'a drive letter is dropped')
  assert.equal(find(root, ['x'])?.mtime, 5000, 'an implied folder is dated by what is in it')
  assert.equal(find(root, ['bad_name_.txt'])?.raw, 'bad:name?.txt', 'shown Windows-safe, asked for as stored')
  assert.ok(find(root, ['_con.txt']), 'a device name is not a name Windows can hold')
  assert.ok(find(root, ['tar', 'x.txt']))
  assert.equal(find(root, ['docs', 'sub'])?.isDir, true)
  assert.equal(find(root, ['README'])?.isDir, false, 'a file keeps its place: the folder of that name is left out')
  assert.equal(find(root, ['readme', 'inside.txt']), null)
  assert.deepEqual(
    walk(find(root, ['docs'])!)
      .map((n) => n.parts.join('/'))
      .sort(),
    ['docs', 'docs/readme.txt', 'docs/sub']
  )
})

test('archive tree: "\\" is a character in a name, not a separator', () => {
  assert.deepEqual(normParts('a\\b/c'), ['a\\b', 'c'])
  assert.equal(normParts('../x'), null)
  assert.deepEqual(normParts('/abs/x'), ['abs', 'x'])
  const root = build([item('a\\b/c.txt')])
  assert.ok(find(root, ['a_b', 'c.txt']))
})
