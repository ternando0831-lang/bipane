import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Entry } from '@shared/types'
import { compileFilter } from '../src/renderer/src/filter'
import { dateSlot, groupEntries, sizeSlot } from '../src/renderer/src/groups'
import { sortEntries } from '../src/renderer/src/format'

const DAY = 86_400_000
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

// a Wednesday noon, local time
const NOW = new Date(2026, 8, 23, 12, 0, 0).getTime()

test('filter: words, wildcards, conditions', () => {
  const items = [
    entry('IMG_001.JPG', { size: 3_000_000, mtime: NOW - 1000 }),
    entry('notes.txt', { size: 200, mtime: NOW - 40 * DAY }),
    entry('movie.mp4', { size: 900_000_000, mtime: NOW - 2 * DAY }),
    entry('Docs', { isDir: true, mtime: NOW })
  ]
  const names = (q: string): string[] => items.filter(compileFilter(q, NOW) ?? (() => true)).map((e) => e.name)
  assert.equal(compileFilter('  ', NOW), null)
  assert.deepEqual(names('note'), ['notes.txt'])
  assert.deepEqual(names('*.jpg'), ['IMG_001.JPG'], 'wildcards match the whole name, any case')
  assert.deepEqual(names('img_???.*'), ['IMG_001.JPG'])
  assert.deepEqual(names('ext:txt,mp4'), ['notes.txt', 'movie.mp4'])
  assert.deepEqual(names('kind:画像'), ['IMG_001.JPG'])
  assert.deepEqual(names('kind:folder'), ['Docs'])
  assert.deepEqual(names('size:>100MB'), ['movie.mp4'])
  assert.deepEqual(names('size:<=1KB'), ['notes.txt'])
  assert.deepEqual(names('date:今日'), ['IMG_001.JPG', 'Docs'])
  assert.deepEqual(names('date:<今月'), ['notes.txt'])
  assert.deepEqual(names('kind:video size:>1MB'), ['movie.mp4'], 'every term must hold')
  assert.deepEqual(names('size:big'), [], 'a condition that makes no sense is a name search')
})

test('groups: Explorer’s date groups from a fixed day', () => {
  assert.equal(dateSlot(NOW - 1000, NOW).label, '今日')
  assert.equal(dateSlot(NOW - DAY, NOW).label, '昨日')
  assert.equal(dateSlot(NOW - 2 * DAY, NOW).label, '今週の前半') // Monday (the week starts on Sunday)
  assert.equal(dateSlot(NOW - 8 * DAY, NOW).label, '先週')
  assert.equal(dateSlot(new Date(2026, 7, 10).getTime(), NOW).label, '先月')
  assert.equal(dateSlot(new Date(2026, 1, 1).getTime(), NOW).label, '今年の前半')
  assert.equal(dateSlot(new Date(2023, 5, 1).getTime(), NOW).label, '2023 年')
  assert.equal(dateSlot(0, NOW).label, '日付なし')
})

test('groups: sizes, and the list reordered by group with the sort kept inside', () => {
  assert.equal(sizeSlot(entry('a', { size: 0 })).label, '空')
  assert.equal(sizeSlot(entry('a', { size: 5 * 1024 ** 3 })).label, '巨大 (4 GB 超)')
  const list = sortEntries(
    [
      entry('b.txt', { mtime: NOW - 40 * DAY }),
      entry('a.txt', { mtime: NOW - 1000 }),
      entry('c.txt', { mtime: NOW - 2000 }),
      entry('d.txt', { mtime: new Date(2020, 0, 1).getTime() })
    ],
    'name',
    true
  )
  const g = groupEntries(list, 'mtime', NOW)
  assert.deepEqual(
    g.groups.map((x) => [x.label, x.start, x.count]),
    [
      ['今日', 0, 2],
      ['先月', 2, 1],
      ['2020 年', 3, 1]
    ]
  )
  assert.deepEqual(
    g.list.map((e) => e.name),
    ['a.txt', 'c.txt', 'b.txt', 'd.txt'],
    'by name within 今日'
  )
})

test('sort: 撮影日時 — the ones without a date go last either way up', () => {
  const list = [entry('x', { taken: 0 }), entry('y', { taken: 200 }), entry('z', { taken: 100 })]
  assert.deepEqual(
    sortEntries(list, 'taken', true).map((e) => e.name),
    ['z', 'y', 'x']
  )
})
