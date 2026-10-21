// R5 (2026-10-21): the fixes from the fifth look for hidden bugs, where they are pure enough to test here.
import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RestoreResult } from '@shared/types'
import { binAnswers, isRecycleBinName, restoreAnswers } from '@shared/trash'
import { shellMisreads } from '../src/main/winpaths'
import { joinPrefix } from '../src/main/rows'
import { shellFolder } from '../src/main/shellfolders'
import { jumpCategories, keepRemoved } from '../src/main/jumpitems'
import { noteVisit, remapVisits, resetVisitsCache, visitScore } from '../src/renderer/src/frecency'
import { pathKey, pathMapper, topAmong } from '../src/renderer/src/format'
import { retryRequest } from '../src/renderer/src/opreport'

test('retry: each failed item keeps the answer of its own item (項目ごとに選ぶ)', () => {
  const prev = {
    id: 'a',
    kind: 'copy' as const,
    sources: ['C:\\s\\Photos', 'C:\\s\\b.txt', 'C:\\s\\c.txt'],
    destDir: 'D:\\d',
    policy: 'overwrite' as const,
    policies: ['newer', 'overwrite', 'skip'] as Array<'newer' | 'overwrite' | 'skip'>
  }
  const r = retryRequest(
    prev,
    [
      { src: 'C:\\s\\Photos\\x.jpg', dest: 'D:\\d\\Photos\\x.jpg', reason: 'in use', retry: true, top: 'C:\\s\\Photos' },
      { src: 'C:\\s\\b.txt', dest: 'D:\\d\\b.txt', reason: 'in use', retry: true }
    ],
    'b'
  )
  assert.deepEqual(r?.policies, ['newer', 'overwrite'])
  // one way for all: none per item
  assert.equal(retryRequest({ ...prev, policies: undefined }, [{ src: 'C:\\s\\b.txt', dest: 'D:\\d\\b.txt', reason: 'x', retry: true }], 'c')?.policies, undefined)
})

test('pathMapper: a path with İ in it (two characters lower-cased) follows a rename whole', () => {
  const fix = pathMapper([{ from: 'C:\\Users\\me\\İzmir', to: 'C:\\Users\\me\\Trip' }])
  assert.equal(fix('C:\\Users\\me\\İzmir\\IMG_0001.jpg'), 'C:\\Users\\me\\Trip\\IMG_0001.jpg')
  assert.equal(fix('C:\\Users\\me\\İzmir\\sub\\a.txt'), 'C:\\Users\\me\\Trip\\sub\\a.txt')
  assert.equal(fix('C:\\Users\\me\\İzmir'), 'C:\\Users\\me\\Trip')
  const deep = pathMapper([{ from: 'C:\\İ\\a', to: 'D:\\b' }])
  assert.equal(deep('C:\\İ\\a\\x\\y.txt'), 'D:\\b\\x\\y.txt')
})

test('topAmong: the top a path is or is inside, by walking up its folders', () => {
  const tops = new Set(['C:\\Photos', 'D:\\', '\\\\nas\\share\\x'].map(pathKey))
  assert.equal(topAmong('C:\\Photos\\2024\\a.jpg', tops), 'c:\\photos')
  assert.equal(topAmong('c:\\photos', tops), 'c:\\photos')
  assert.equal(topAmong('C:\\Photos2\\a.jpg', tops), null)
  assert.equal(topAmong('D:\\any\\where.txt', tops), 'd:\\')
  assert.equal(topAmong('\\\\nas\\share\\x\\y\\z', tops), '\\\\nas\\share\\x')
  assert.equal(topAmong('\\\\nas\\share\\y', tops), null)
  assert.equal(topAmong('E:\\x', tops), null)
})

// ---- よく使うフォルダー ----
test('frequent folders: renumbered and swapped folders keep their own counts', () => {
  const data = new Map<string, string>()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k)
  }
  try {
    resetVisitsCache()
    const now = 1_000_000
    const visit = (p: string, n: number): void => {
      for (let i = 0; i < n; i++) noteVisit(p, now)
    }
    visit('C:\\P\\01', 5)
    visit('C:\\P\\02', 7)
    visit('C:\\P\\03', 9)
    // 01→02, 02→03, 03→04 in one go (a batch rename numbering them one up)
    const up: Record<string, string> = { 'c:\\p\\01': 'C:\\P\\02', 'c:\\p\\02': 'C:\\P\\03', 'c:\\p\\03': 'C:\\P\\04' }
    remapVisits((p) => up[p.toLowerCase()] ?? p)
    assert.deepEqual([2, 3, 4].map((n) => visitScore(`C:\\P\\0${n}`, now)), [5, 7, 9])
    // two swapped
    visit('C:\\S\\a', 5)
    visit('C:\\S\\b', 7)
    remapVisits((p) => (p === 'C:\\S\\a' ? 'C:\\S\\b' : p === 'C:\\S\\b' ? 'C:\\S\\a' : p))
    assert.deepEqual([visitScore('C:\\S\\b', now), visitScore('C:\\S\\a', now)], [5, 7])
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage
    resetVisitsCache()
  }
})

// ---- the jump list ----
test('jump list: a folder taken off stays off after Windows forgets it, and comes back once opened again', () => {
  const a = '"C:\\a"'
  const b = '"C:\\b"'
  // taken off while a was the most recent
  let kept = keepRemoved([], [a], a)
  assert.deepEqual(kept.map((r) => r.arg), [a])
  // the next list: Windows names nothing any more — still off
  kept = keepRemoved(kept, [], a)
  assert.deepEqual(kept.map((r) => r.arg), [a])
  // another folder opened, then a again: back
  kept = keepRemoved(kept, [], b)
  assert.deepEqual(kept.map((r) => r.arg), [a])
  kept = keepRemoved(kept, [], a)
  assert.deepEqual(kept, [])
})

test('jump list: an item\'s description stays under 260 characters (Windows leaves a longer one out)', () => {
  const long = 'C:\\' + 'x'.repeat(300)
  const launch = { program: 'C:\\Bipane.exe', baseArgs: [], iconPath: 'shell32.dll', iconIndex: 3 }
  const [cat] = jumpCategories({ pinned: [], recent: [long] }, launch, { pinned: 'P', recent: 'R' })
  assert.ok(cat.items[0].description.length < 260, String(cat.items[0].description.length))
  assert.ok(cat.items[0].description.endsWith('xxx'))
})

test('shell: names are the table\'s own, not what every object has', () => {
  const env = (): string => 'C:\\env'
  const known = (): string => 'C:\\Users\\me\\Desktop'
  for (const s of ['shell:constructor', 'shell:__proto__', 'shell:toString', 'shell:hasOwnProperty']) assert.equal(shellFolder(s, env, known), null, s)
  assert.equal(shellFolder('shell:desktop', env, known), 'C:\\Users\\me\\Desktop')
})

// ---- paths ----
test('shellMisreads: a folder on the way ending in a dot is read without it by Windows too', () => {
  for (const p of ['C:\\d\\a.b.\\x.txt', '\\\\srv\\share\\v1.\\x.txt', 'C:\\d\\Acme Inc.\\sub\\report.docx']) assert.ok(shellMisreads(p), p)
  // (a space there stays; ".." is a step up; the drive and the server are not names)
  for (const p of ['C:\\d\\a \\x.txt', 'C:\\d\\..\\x.txt', 'C:\\x.txt', '\\\\srv\\share\\x.txt', 'C:\\d\\a.b\\x.txt']) assert.equal(shellMisreads(p), false, p)
})

test('joinPrefix: a share root and a server root', () => {
  assert.equal(joinPrefix('\\\\nas\\photos') + 'a.jpg', '\\\\nas\\photos\\a.jpg')
  assert.equal(joinPrefix('\\\\nas') + 'photos', '\\\\nas\\photos')
})

// ---- the recycle bin ----
test('address bar: the recycle bin by ゴミ箱 and ｺﾞﾐ箱 too, as by ごみ箱', () => {
  for (const s of ['ごみ箱', 'ゴミ箱', 'ｺﾞﾐ箱', 'ゴミ箱\\']) assert.ok(isRecycleBinName(s, true), s)
  assert.ok(!isRecycleBinName('ゴミ箱'), 'not passed in by another app')
  assert.ok(!isRecycleBinName('ゴミ箱2', true))
})

test('restore: two deletes of one path are told apart by the answer for each item', () => {
  const items = [{ path: 'C:\\w\\memo.txt' }, { path: 'C:\\w\\memo.txt' }, { path: 'C:\\w\\b.txt' }]
  // the helper put the first back; the second was in the way of it
  const r: RestoreResult = { restored: ['C:\\w\\memo.txt'], missing: [], blocked: ['C:\\w\\memo.txt'], failed: [], each: ['restored', 'blocked', 'missing'] }
  assert.deepEqual(restoreAnswers(items, r), ['restored', 'blocked', 'missing'])
  // an older helper (no answers per item): by path, as before
  const old: RestoreResult = { restored: ['c:\\w\\MEMO.txt'], missing: ['C:\\w\\b.txt'], blocked: [], failed: [] }
  assert.deepEqual(restoreAnswers(items, old), ['restored', 'restored', 'missing'])
  // answers that do not line up with what was asked are not used
  assert.deepEqual(binAnswers(items, ['deleted'], () => 'failed'), ['failed', 'failed', 'failed'])
})
