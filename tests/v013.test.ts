import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import type { DirListing, Entry, ThumbRequest, ThumbResult } from '@shared/types'
import { extOf, extsOf, FOLDER_TYPE } from '@shared/rows'
import { entriesFromRows, joinPrefix, peekEntries, peekRows, type Row } from '../src/main/rows'
import { listFolder } from '../src/renderer/src/listfolder'
import { isHeld } from '../src/renderer/src/held'
import { listedThumb, rankThumbs, shellThumb } from '../src/renderer/src/thumbs'

// ---- rows → entries without path.join / path.extname per row ----
const NAMES = ['a.txt', 'A.TXT', '.gitignore', '.a.b', 'a.', 'a..', '...', '..a', '.a.', 'noext', 'archive.tar.gz', 'x .jpg', '写真 1.JPG', '.']

test('extOf answers as path.extname does for bare names', () => {
  for (const n of [...NAMES, '..']) assert.equal(extOf(n), path.win32.extname(n), n)
})

test('entries: paths as path.join makes them, from a drive root, a folder, a share and a path with .. in it', () => {
  for (const dir of ['C:\\', 'C:\\Users\\me', '\\\\server\\share', '\\\\server\\share\\x', 'C:\\a\\..\\b', 'C:']) {
    const rows: Row[] = NAMES.filter((n) => n !== '.').map((n) => [n, 0x20, 1, 2, 3, 0])
    const es = entriesFromRows(dir, rows)
    es.forEach((e, i) => {
      assert.equal(e.path, path.join(dir, rows[i][0]), `${dir} + ${rows[i][0]}`)
      assert.equal(e.ext, path.extname(rows[i][0]).toLowerCase())
    })
    assert.equal(joinPrefix(dir) + 'x', path.join(dir, 'x'))
  }
})

test('entries: a server root lists its shares as \\\\server\\share (path.join makes it a share root: \\\\server\\x\\)', () => {
  for (const server of ['\\\\nas', '\\\\wsl.localhost', '\\\\nas\\']) {
    const [share] = entriesFromRows(server, [['photos', 0x10, 0, 5, 6, 0]])
    const root = server.replace(/\\$/, '')
    assert.equal(share.path, root + '\\photos', server)
    assert.equal(joinPrefix(server) + 'photos', root + '\\photos', server)
  }
})

test('entries: folders have no extension, attributes become the flags as before', () => {
  const [d, h, s, link] = entriesFromRows('C:\\x', [
    ['folder.v2', 0x10, 0, 5, 6, 0],
    ['hid.txt', 0x2 | 0x1, 10, 5, 6, 0],
    ['sys.dat', 0x2 | 0x4 | 0x20, 10, 5, 6, 0],
    ['junction', 0x10 | 0x400, 0, 5, 6, 0xa0000003]
  ])
  assert.equal(d.isDir, true)
  assert.equal(d.ext, '')
  assert.deepEqual([h.hidden, h.system, h.attrs], [true, false, 'RH'])
  assert.deepEqual([s.hidden, s.system, s.attrs], [true, true, 'HSA'])
  assert.equal(link.isLink, true)
})

test('a listing sent as rows becomes the same entries in the page; one sent with entries stays as it is', async () => {
  const dir = 'C:\\Users\\me\\Pictures'
  const rows: Row[] = [
    ['trip', 0x10, 0, 5, 6, 0],
    ['IMG_0001.JPG', 0x20, 123, 5, 6, 0],
    ['.hidden', 0x2, 1, 5, 6, 0]
  ]
  const w = (globalThis as unknown as { window: { explore: Record<string, unknown> } }).window
  const sentRows: DirListing = { path: dir, entries: [], rows, prefix: joinPrefix(dir), types: { '.jpg': 'JPG ファイル' } }
  w.explore.fs = { list: async () => structuredClone(sentRows) }
  const r = await listFolder(dir)
  assert.deepEqual(r.entries, entriesFromRows(dir, rows))
  assert.equal(r.rows, undefined)
  assert.deepEqual(r.types, { '.jpg': 'JPG ファイル' })
  const asEntries: DirListing = { path: dir, entries: entriesFromRows(dir, rows) }
  w.explore.fs = { list: async () => asEntries }
  assert.equal((await listFolder(dir)).entries, asEntries.entries)
  // the type names asked for are those of the extensions Windows sees (.hidden is one, as in Explorer), the folders' apart
  assert.deepEqual([...extsOf(rows)].sort(), ['.hidden', '.jpg', FOLDER_TYPE].sort())
})

// ---- a key held down: once, whether its repeats say so or come as fresh presses ----
test('isHeld: the first press counts; its repeats do not, flagged or not; a press never let go counts again after 1.5 s', () => {
  const key = (code: string, timeStamp: number, repeat = false): KeyboardEvent => ({ code, key: ' ', timeStamp, repeat }) as unknown as KeyboardEvent
  assert.equal(isHeld(key('Space', 1000)), false)
  assert.equal(isHeld(key('Space', 1500, true)), true) // a repeat that says so
  assert.equal(isHeld(key('Space', 1533)), true) // a repeat that came as a fresh press (no let-go between)
  assert.equal(isHeld(key('Space', 1566)), true)
  assert.equal(isHeld(key('KeyZ', 1570)), false) // another key is its own
  assert.equal(isHeld(key('Space', 4000)), false) // the let-go was missed (another window): new after 1.5 s
})

// ---- the preview's look into a folder ----
function folderRows(n: number): Row[] {
  const rows: Row[] = []
  for (let i = 0; i < n; i++) rows.push([`file ${i}.txt`, 0x20, i, 0, 0, 0])
  rows.push(['zeta', 0x10, 0, 0, 0, 0], ['Alpha', 0x10, 0, 0, 0, 0], ['hidden dir', 0x10 | 0x2, 0, 0, 0, 0])
  rows.push(['desktop.ini', 0x2 | 0x4 | 0x20, 1, 0, 0, 0], ['.secret', 0x2, 1, 0, 0, 0])
  // NTFS order: upper-cased code units
  return rows.sort((a, b) => (a[0].toUpperCase() < b[0].toUpperCase() ? -1 : 1))
}

test('peek: the first items in the list order (folders first, numbers as numbers), and the count', () => {
  const rows = folderRows(5000)
  const r = peekRows('C:\\big', rows, 200, false)
  assert.equal(r.total, 5002) // 5000 files, 2 folders; not the hidden ones nor desktop.ini
  assert.equal(r.entries.length, 200)
  assert.deepEqual(r.entries.slice(0, 4).map((e) => e.name), ['Alpha', 'zeta', 'file 0.txt', 'file 1.txt'])
  assert.equal(r.entries[11].name, 'file 9.txt') // not "file 10.txt" (numbers as numbers)
  assert.equal(r.entries[12].name, 'file 10.txt')
  assert.equal(r.entries[199].name, 'file 197.txt')
  assert.equal(r.entries[0].path, 'C:\\big\\Alpha')
  // the same as sorting everything and taking the first 200
  const all = peekEntries(entriesFromRows('C:\\big', rows), 200, false)
  assert.equal(all.total, r.total)
  assert.deepEqual(r.entries.map((e) => e.name), all.entries.map((e) => e.name))
})

test('peek: hidden items only when shown, protected OS files never; small folders whole; max 0 counts only', () => {
  const rows = folderRows(3)
  const shown = peekRows('C:\\f', rows, 200, true)
  assert.equal(shown.total, 7) // 3 files, 3 folders (one hidden), .secret
  assert.ok(shown.entries.some((e) => e.name === 'hidden dir'))
  assert.ok(!shown.entries.some((e) => e.name === 'desktop.ini'))
  assert.equal(peekRows('C:\\f', rows, 200, false).total, 5)
  const none = peekRows('C:\\f', rows, 0, false)
  assert.deepEqual([none.total, none.entries.length], [5, 0])
})

// ---- thumbnails: a few at a time, the rows on screen first ----
interface Sent {
  req: ThumbRequest
  answer: (r: ThumbResult) => void
}
const sent: Sent[] = []
const cancelled: string[][] = []
const w = (globalThis as unknown as { window: { explore: Record<string, unknown> } }).window
w.explore.thumb = {
  get: (req: ThumbRequest) => new Promise<ThumbResult>((answer) => sent.push({ req, answer })),
  cancel: async (keys: string[]) => void cancelled.push(keys)
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const pic = (name: string, isDir = false): Entry => ({
  name,
  path: `C:\\pics\\${name}`,
  isDir,
  isLink: false,
  hidden: false,
  system: false,
  size: 10,
  mtime: 1,
  birthtime: 1,
  ext: isDir ? '' : '.jpg',
  attrs: '',
  attr: 0,
  cloud: 0
})
const keyOf = (e: Entry, px = 160): string => `${e.path.toLowerCase()}|${e.mtime}|${e.size}|${px}`

test('thumbnails: sent in the order the pane ranks them, eight files at a time, the next as one comes back', async () => {
  sent.length = 0
  const files = Array.from({ length: 20 }, (_, i) => pic(`p${i}.jpg`))
  const got: string[] = []
  for (const f of files) shellThumb(f, 160, 'pane0', (url) => got.push(`${f.name}=${url}`))
  // the pane ranks them: rows on screen (p10…p19) first, then the ones below (p0…p9)
  rankThumbs('pane0', [...files.slice(10), ...files.slice(0, 10)].map((f) => keyOf(f)))
  await tick()
  assert.deepEqual(sent.map((s) => s.req.path.slice(8)), ['p10.jpg', 'p11.jpg', 'p12.jpg', 'p13.jpg', 'p14.jpg', 'p15.jpg', 'p16.jpg', 'p17.jpg'])
  sent[0].answer({ url: 'data:a' })
  await tick()
  assert.equal(sent.length, 9)
  assert.equal(sent[8].req.path.slice(8), 'p18.jpg')
  assert.deepEqual(got, ['p10.jpg=data:a'])
  // what comes back is remembered: asked again, it is there at once — and the preview finds it as its stand-in
  assert.equal(shellThumb(files[10], 160, 'pane0', () => undefined), 'data:a')
  assert.equal(listedThumb(files[10]), 'data:a')
  assert.equal(listedThumb(files[11]), null)
  // scrolled: only p0…p3 still on screen — the ones sent for other rows are withdrawn from the helper
  rankThumbs('pane0', files.slice(0, 4).map((f) => keyOf(f)))
  assert.deepEqual(cancelled.at(-1)?.map((k) => k.split('|')[0].slice(8)).sort(), ['p11.jpg', 'p12.jpg', 'p13.jpg', 'p14.jpg', 'p15.jpg', 'p16.jpg', 'p17.jpg', 'p18.jpg'])
  // their places are free once the helper lets go of them: the rows now on screen go out, in order
  for (const s of sent.slice(1, 9)) s.answer({ cancelled: true })
  await tick()
  assert.deepEqual(sent.slice(9).map((s) => s.req.path.slice(8)), ['p0.jpg', 'p1.jpg', 'p2.jpg', 'p3.jpg'])
  for (const s of sent.slice(9)) s.answer({ none: true })
  await tick()
})

test('thumbnails: folders have their own lane; a request both panes want stays until neither does', async () => {
  sent.length = 0
  cancelled.length = 0
  const files = Array.from({ length: 10 }, (_, i) => pic(`q${i}.jpg`))
  const dirs = Array.from({ length: 3 }, (_, i) => pic(`album ${i}`, true))
  for (const f of [...files, ...dirs]) shellThumb(f, 160, 'pane0', () => undefined)
  rankThumbs('pane0', [...files, ...dirs].map((f) => keyOf(f)))
  await tick()
  // eight files and all three folders: the files filling their lane do not hold the folders back
  assert.equal(sent.filter((s) => !s.req.folder).length, 8)
  assert.equal(sent.filter((s) => s.req.folder).length, 3)
  // the other pane shows the same folder: pane 0 scrolling away keeps q0 for pane 1
  shellThumb(files[0], 160, 'pane1', () => undefined)
  rankThumbs('pane1', [keyOf(files[0])])
  rankThumbs('pane0', [])
  const dropped = cancelled.flat()
  assert.ok(!dropped.includes(keyOf(files[0])))
  assert.ok(dropped.includes(keyOf(files[1])))
  rankThumbs('pane1', [])
  assert.ok(cancelled.flat().includes(keyOf(files[0])))
  for (const s of sent) s.answer({ cancelled: true })
  await tick()
})
