import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Entry } from '@shared/types'
import { compareLists, timeOrder, MTIME_SLACK_MS, type CompareMark } from '@shared/compare'
import { companionKinds, photoGroups, withoutCompanions } from '../src/renderer/src/companions'
import { compileFilter, usesLabels } from '../src/renderer/src/filter'
import type { LabelColor } from '../src/renderer/src/labels'
import { expandSeqPattern, formatStamp } from '../src/renderer/src/renamepattern'

const file = (name: string, mtime: number, size = 1, dir = 'C:\\a\\'): Entry =>
  ({ name, path: dir + name, isDir: false, isLink: false, hidden: false, size, mtime, birthtime: 0, ext: name.slice(name.lastIndexOf('.')).toLowerCase(), attrs: '', attr: 0, system: false, cloud: 0 }) as Entry
const folder = (name: string, mtime = 0, dir = 'C:\\a\\'): Entry => ({ ...file(name, mtime, 0, dir), isDir: true, ext: '' })
const marks = (m: Map<string, CompareMark>): Record<string, CompareMark> => Object.fromEntries(m)

test('timeOrder: newer only when more than 2 seconds apart (FAT keeps times to 2 seconds)', () => {
  assert.equal(MTIME_SLACK_MS, 2000)
  assert.equal(timeOrder(10_000, 8_000), 0, 'exactly 2 seconds: the same time')
  assert.equal(timeOrder(10_000, 8_001), 0, '1999 ms')
  assert.equal(timeOrder(10_001, 8_000), 1, '2001 ms: newer')
  assert.equal(timeOrder(8_000, 10_001), -1)
  assert.equal(timeOrder(5, 5), 0)
})

test('compareLists: each side marks its own items against the other', () => {
  const left = [file('a.txt', 10_001, 5), file('only-left.txt', 0), folder('D', 1), file('X', 0), file('s.bin', 50_000, 1), file('n.txt', 0), file('same.txt', 7, 3)]
  const right = [file('A.TXT', 8_000, 9), file('only-right.txt', 0), folder('d', 999_999), folder('x'), file('s.bin', 51_999, 2), file('n.txt', 2_001), file('same.txt', 1_999, 3)]
  const r = compareLists(left, right)
  assert.deepEqual(marks(r.left.marks), {
    'a.txt': 'newer', // 2001 ms newer: the size does not matter then
    'only-left.txt': 'only',
    d: 'same', // two folders: the same by name, what is inside them is not compared
    x: 'kind', // a file here, a folder there
    's.bin': 'size', // 1999 ms apart is the same time: the size tells them apart
    'n.txt': 'older',
    'same.txt': 'same'
  })
  assert.deepEqual(marks(r.right.marks), { 'a.txt': 'older', 'only-right.txt': 'only', d: 'same', x: 'kind', 's.bin': 'size', 'n.txt': 'newer', 'same.txt': 'same' })
  assert.deepEqual(r.left.counts, { same: 2, only: 1, newer: 1, older: 1, size: 1, kind: 1, form: 0 })
  assert.deepEqual(r.right.counts, { same: 2, only: 1, newer: 1, older: 1, size: 1, kind: 1, form: 0 })
})

test('compareLists: a name from a Mac (NFD) is marked as written another way, not as on one side only', () => {
  const nfc = 'が.txt'.normalize('NFC')
  const nfd = 'が.txt'.normalize('NFD')
  assert.notEqual(nfc, nfd)
  const r = compareLists([file(nfc, 0)], [file(nfd, 0)])
  assert.deepEqual(marks(r.left.marks), { [nfc]: 'form' })
  assert.deepEqual(marks(r.right.marks), { [nfd]: 'form' })
  // with the same spelling there too, that one is the partner and the other is on its side only
  const both = compareLists([file(nfc, 0)], [file(nfc, 0), file(nfd, 0)])
  assert.deepEqual(marks(both.left.marks), { [nfc]: 'same' })
  assert.deepEqual(marks(both.right.marks), { [nfc]: 'same', [nfd]: 'only' })
})

test('compareLists: empty sides', () => {
  const r = compareLists([], [file('a', 0)])
  assert.equal(r.left.marks.size, 0)
  assert.deepEqual(marks(r.right.marks), { a: 'only' })
})

test('photoGroups: a picture with its raw file, sidecars and Live Photo video', () => {
  const d = 'C:\\p\\'
  const items = [
    file('IMG_0001.JPG', 0, 1, d),
    file('IMG_0001.CR3', 0, 1, d),
    file('IMG_0001.xmp', 0, 1, d),
    file('img_0001.cr3.xmp', 0, 1, d), // darktable's name, another case
    file('IMG_0002.HEIC', 0, 1, d),
    file('IMG_0002.MOV', 0, 1, d),
    file('IMG_0002.AAE', 0, 1, d),
    file('DSC_0003.NEF', 0, 1, d),
    file('DSC_0003.xmp', 0, 1, d),
    file('DSC_0004.NEF', 0, 1, d),
    file('DSC_0004.MOV', 0, 1, d), // a raw file is never a Live Photo
    file('IMG_0005.JPG', 0, 1, d),
    file('IMG_0005.HEIC', 0, 1, d), // two pictures: no group
    file('IMG_0005.CR3', 0, 1, d),
    file('X.CR2', 0, 1, d),
    file('X.DNG', 0, 1, d), // two raw files and no picture: no group
    folder('IMG_0006.JPG', 0, d),
    file('IMG_0006.CR3', 0, 1, d), // a folder is no picture
    file('IMG_0001.JPG', 0, 1, 'C:\\other\\') // another folder: its own
  ]
  const g = photoGroups(items)
  const names = (xs: Entry[] | undefined): string[] => (xs ?? []).map((x) => x.name).sort()
  assert.deepEqual(names(g.companionsOf.get('c:\\p\\img_0001.jpg')), ['IMG_0001.CR3', 'IMG_0001.xmp', 'img_0001.cr3.xmp'])
  assert.deepEqual(names(g.companionsOf.get('c:\\p\\img_0002.heic')), ['IMG_0002.AAE', 'IMG_0002.MOV'])
  assert.deepEqual(names(g.companionsOf.get('c:\\p\\dsc_0003.nef')), ['DSC_0003.xmp'])
  assert.equal(g.companionsOf.get('c:\\p\\dsc_0004.nef'), undefined)
  assert.equal(g.companionsOf.size, 3)
  assert.equal(g.primaryOf.get('c:\\p\\img_0001.cr3')?.name, 'IMG_0001.JPG')
  assert.equal(g.primaryOf.has('c:\\p\\img_0005.cr3'), false)
  assert.equal(g.primaryOf.has('c:\\p\\img_0006.cr3'), false)
  assert.equal(g.primaryOf.has('c:\\other\\img_0001.jpg'), false)
  // クイックルック walks the pictures: the companions are not stops of their own
  assert.deepEqual(
    withoutCompanions(items, g).map((x) => x.name),
    ['IMG_0001.JPG', 'IMG_0002.HEIC', 'DSC_0003.NEF', 'DSC_0004.NEF', 'DSC_0004.MOV', 'IMG_0005.JPG', 'IMG_0005.HEIC', 'IMG_0005.CR3', 'X.CR2', 'X.DNG', 'IMG_0006.JPG', 'IMG_0006.CR3', 'IMG_0001.JPG']
  )
  assert.deepEqual(companionKinds(g.companionsOf.get('c:\\p\\img_0001.jpg')!), ['raw'])
  assert.deepEqual(companionKinds(g.companionsOf.get('c:\\p\\img_0002.heic')!), ['video'])
  assert.deepEqual(companionKinds(g.companionsOf.get('c:\\p\\dsc_0003.nef')!), [])
})

test('label: / ラベル: in the filter box', () => {
  const colors: Record<string, LabelColor> = { 'C:\\a\\r.jpg': 'red', 'C:\\a\\g.jpg': 'gray', 'C:\\a\\b.jpg': 'blue' }
  const labelOf = (p: string): LabelColor | undefined => colors[p]
  const items = ['r.jpg', 'g.jpg', 'b.jpg', 'none.jpg', 'label-red.txt'].map((n) => file(n, 0))
  const pick = (q: string): string[] => items.filter(compileFilter(q, 0, labelOf)!).map((e) => e.name)
  assert.deepEqual(pick('label:red'), ['r.jpg'])
  assert.deepEqual(pick('ラベル:赤'), ['r.jpg'])
  assert.deepEqual(pick('ラベル：あか'), ['r.jpg'], 'typed with the IME on')
  assert.deepEqual(pick('label:ｸﾞﾚｰ'), ['g.jpg'], 'half-width katakana')
  assert.deepEqual(pick('label:grey'), ['g.jpg'])
  assert.deepEqual(pick('label:red,blue'), ['r.jpg', 'b.jpg'])
  assert.deepEqual(pick('label:none'), ['none.jpg', 'label-red.txt'])
  assert.deepEqual(pick('ラベル:なし'), ['none.jpg', 'label-red.txt'])
  assert.deepEqual(pick('label:any'), ['r.jpg', 'g.jpg', 'b.jpg'])
  assert.deepEqual(pick('ラベル:あり'), ['r.jpg', 'g.jpg', 'b.jpg'])
  assert.deepEqual(pick('*.jpg label:any'), ['r.jpg', 'g.jpg', 'b.jpg'])
  // a word that is no color: text to find in the names, as any condition that makes no sense
  assert.deepEqual(pick('label-red'), ['label-red.txt'])
  assert.equal(usesLabels('*.jpg label:red'), true)
  assert.equal(usesLabels('ラベル：赤'), true)
  assert.equal(usesLabels('labels.txt'), false)
  assert.equal(usesLabels(''), false)
})

test('連番の {date}: the time a picture was taken, in the form asked for', () => {
  const at = new Date(2026, 8, 27, 7, 5, 9).getTime()
  assert.equal(formatStamp(at, 'YYYYMMDD_HHmmss'), '20260927_070509')
  assert.equal(formatStamp(at, 'YY-MM-DD HH.mm'), '26-09-27 07.05')
  assert.equal(expandSeqPattern('{date}', { base: 'IMG_1', num: '1', date: at }), '20260927_070509')
  assert.equal(expandSeqPattern('{date:YYYY-MM-DD}_{n}', { base: 'IMG_1', num: '03', date: at }), '2026-09-27_03')
  assert.equal(expandSeqPattern('{name} {n}', { base: 'a$&b', num: '1', date: at }), 'a$&b 1', 'values go in as they are')
  assert.equal(expandSeqPattern('{name}_{date}', { base: 'x', num: '1', date: null }), 'x_{date}', 'no date yet: left as written')
})
