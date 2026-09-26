import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { OpFailure, OpRequest } from '@shared/types'
import { failureText, retryRequest, shownPath } from '../src/renderer/src/opreport'
import { removeEmptyFolders, sameBytes } from '../src/main/filetools'
import {
  addStep,
  conflictsAfter,
  fitEntry,
  journalRecords,
  parseJournal,
  readEntry,
  shrinkJournal,
  touchedPaths,
  trimJournal,
  JOURNAL_CHARS,
  JOURNAL_DAYS,
  JOURNAL_MAX,
  type JournalRecord
} from '../src/renderer/src/journal'
import type { UndoEntry } from '../src/renderer/src/undo'
import { underFolder } from '../src/renderer/src/format'

const fail = (src: string, dest: string, more: Partial<OpFailure> = {}): OpFailure => ({ src, dest, reason: 'in use', retry: true, ...more })
const req = (more: Partial<OpRequest> = {}): OpRequest => ({ id: 'a', kind: 'copy', sources: ['C:\\src\\a'], destDir: 'D:\\dst', policy: 'overwrite', ...more })

test('retryRequest: each failed item to where it was going; what cannot be retried stays out', () => {
  const r = retryRequest(
    req({ binReplaced: true, verify: true }),
    [fail('C:\\src\\a\\x.txt', 'D:\\dst\\a\\x.txt'), fail('C:\\src\\b', 'D:\\dst\\b', { retry: false }), fail('C:\\src\\c.bin', 'D:\\dst\\c.bin')],
    'b'
  )
  assert.ok(r)
  assert.equal(r.id, 'b')
  assert.equal(r.kind, 'copy')
  assert.deepEqual(r.sources, ['C:\\src\\a\\x.txt', 'C:\\src\\c.bin'])
  assert.deepEqual(r.targets, ['D:\\dst\\a\\x.txt', 'D:\\dst\\c.bin'])
  assert.equal(r.destDir, '', 'the targets say where')
  assert.equal(r.binReplaced, true)
  assert.equal(r.verify, true)
  assert.equal(r.pruneEmpty, undefined, 'a copy leaves its sources alone')
  assert.equal(retryRequest(req(), [fail('C:\\a', 'D:\\a', { retry: false })], 'c'), null, 'nothing worth another try')
  assert.equal(retryRequest(req(), [], 'c'), null)
})

test('retryRequest: into what the first try made — keep-both and skip merge there, newer stays newer', () => {
  // the first try created D:\dst\a (2) (keep both) and failed inside it: a retry with keep both would make "a (3)"
  assert.equal(retryRequest(req({ policy: 'rename' }), [fail('C:\\src\\a', 'D:\\dst\\a (2)')], 'x')?.policy, 'overwrite')
  // skip: the folder it had created is there now — skipped as a whole, nothing would be retried
  assert.equal(retryRequest(req({ policy: 'skip' }), [fail('C:\\src\\a', 'D:\\dst\\a')], 'x')?.policy, 'overwrite')
  assert.equal(retryRequest(req({ policy: 'newer' }), [fail('C:\\src\\a', 'D:\\dst\\a')], 'x')?.policy, 'newer')
  assert.equal(retryRequest(req({ policy: 'overwrite' }), [fail('C:\\src\\a', 'D:\\dst\\a')], 'x')?.policy, 'overwrite')
})

test('retryRequest: a move empties the folders its retried items were in, once each', () => {
  const r = retryRequest(
    req({ kind: 'move' }),
    [
      fail('C:\\src\\photos\\1.jpg', 'E:\\photos\\1.jpg', { top: 'C:\\src\\photos' }),
      fail('C:\\src\\photos\\2\\2.jpg', 'E:\\photos\\2\\2.jpg', { top: 'C:\\src\\photos' }),
      fail('C:\\src\\one.txt', 'E:\\one.txt')
    ],
    'm'
  )
  assert.deepEqual(r?.pruneEmpty, ['C:\\src\\photos'])
  assert.equal(r?.kind, 'move')
})

test('shownPath: under the operation folder, else the whole path', () => {
  assert.equal(shownPath('C:\\src\\photos\\2024\\a.jpg', 'C:\\src'), 'photos\\2024\\a.jpg')
  assert.equal(shownPath('c:\\SRC\\a.jpg', 'C:\\src\\'), 'a.jpg', 'case and a trailing separator aside')
  assert.equal(shownPath('C:\\srcx\\a.jpg', 'C:\\src'), 'C:\\srcx\\a.jpg', 'a sibling folder with a longer name is not inside')
  assert.equal(shownPath('D:\\a.jpg', 'D:\\'), 'a.jpg', 'a drive root')
  assert.equal(shownPath('C:\\src', 'C:\\src'), 'C:\\src')
  assert.equal(shownPath('C:\\x\\a', null), 'C:\\x\\a')
})

test('failureText: whole paths, one line each, then the notes', () => {
  assert.equal(failureText([fail('C:\\a.txt', 'D:\\a.txt')], ['link: left out']), 'C:\\a.txt → D:\\a.txt: in use\r\nlink: left out')
})

function tmp(): string {
  return mkdtempSync(path.join(tmpdir(), 'em-v07-'))
}

test('sameBytes: equal files, one byte off, another size, empty files', async () => {
  const d = tmp()
  try {
    const big = Buffer.alloc(3 * 1024 * 1024 + 17, 7) // more than one chunk, not a whole number of them
    const a = path.join(d, 'a')
    const b = path.join(d, 'b')
    writeFileSync(a, big)
    writeFileSync(b, big)
    assert.equal(await sameBytes(a, b), true)
    const off = Buffer.from(big)
    off[2 * 1024 * 1024 + 5] ^= 1
    writeFileSync(b, off)
    assert.equal(await sameBytes(a, b), false, 'one bit in the third chunk')
    writeFileSync(b, big.subarray(0, big.length - 1))
    assert.equal(await sameBytes(a, b), false, 'one byte shorter')
    writeFileSync(a, '')
    writeFileSync(b, '')
    assert.equal(await sameBytes(a, b), true)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('sameBytes: stopped half-way rejects; progress counts up to the size', async () => {
  const d = tmp()
  try {
    const data = Buffer.alloc(2 * 1024 * 1024 + 3, 1)
    writeFileSync(path.join(d, 'a'), data)
    writeFileSync(path.join(d, 'b'), data)
    const seen: number[] = []
    assert.equal(await sameBytes(path.join(d, 'a'), path.join(d, 'b'), (n) => seen.push(n)), true)
    assert.equal(seen[seen.length - 1], data.length)
    let calls = 0
    await assert.rejects(
      sameBytes(path.join(d, 'a'), path.join(d, 'b'), undefined, () => ++calls > 1),
      (e: NodeJS.ErrnoException) => e.code === 'ECANCELED'
    )
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('removeEmptyFolders: empty folders go, a folder with anything left stays; links are content, never followed', async () => {
  const d = tmp()
  try {
    const top = path.join(d, 'moved')
    mkdirSync(path.join(top, 'a', 'b', 'c'), { recursive: true })
    mkdirSync(path.join(top, 'kept'), { recursive: true })
    writeFileSync(path.join(top, 'kept', 'still-here.txt'), 'x')
    await removeEmptyFolders(top)
    assert.equal(existsSync(path.join(top, 'a')), false, 'the empty branch went')
    assert.equal(existsSync(path.join(top, 'kept', 'still-here.txt')), true)
    assert.equal(existsSync(top), true, 'not empty: stays')

    rmSync(path.join(top, 'kept'), { recursive: true })
    const outside = path.join(d, 'outside')
    mkdirSync(path.join(outside, 'empty-inside'), { recursive: true })
    symlinkSync(outside, path.join(top, 'link'), 'junction')
    await removeEmptyFolders(top)
    assert.equal(existsSync(path.join(outside, 'empty-inside')), true, 'the junction was not followed')
    assert.equal(existsSync(top), true, 'the junction counts as content')

    rmSync(path.join(top, 'link'))
    await removeEmptyFolders(top)
    assert.equal(existsSync(top), false, 'empty at last: gone')
    await removeEmptyFolders(path.join(d, 'not-there')) // (nothing to do, no error)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

// ---- 操作の履歴 (journal.ts) ----
const NOW = Date.UTC(2026, 8, 26, 12)
let seq = 0
const moveEntry = (from: string, to: string, at = NOW): UndoEntry => ({ id: 'e' + ++seq, at, label: 'x', kind: 'move', items: [{ from, to, overwrote: false }] })
const rec = (entry: UndoEntry, state: JournalRecord['state'] = 'done'): JournalRecord => ({ id: entry.id, at: entry.at, session: 's1', entry, state })

test('journal: what is stored comes back the same, kind by kind', () => {
  const entries: UndoEntry[] = [
    {
      id: 'm',
      at: NOW,
      label: 'm',
      kind: 'move',
      items: [{ from: 'C:\\a\\x', to: 'D:\\x', overwrote: true, binned: { since: 1, until: 2 }, after: { size: 3, mtime: 4 } }],
      verified: 1
    },
    { id: 'c', at: NOW, label: 'c', kind: 'copy', items: [{ from: 'C:\\a\\y', to: 'D:\\y', overwrote: false, merged: true, partial: true }] },
    { id: 'r', at: NOW, label: 'r', kind: 'rename', items: [{ from: 'C:\\a\\1', to: 'C:\\a\\2' }] },
    { id: 'n', at: NOW, label: 'n', kind: 'create', path: 'C:\\a\\new.txt', isDir: false, made: NOW, size: 0, template: '.txt' },
    { id: 'z', at: NOW, label: 'z', kind: 'archive', path: 'C:\\a\\a.zip', isDir: false, redo: { op: 'zip', sources: ['C:\\a\\p'], dir: 'C:\\a', oneIsDir: true } },
    { id: 'u', at: NOW, label: 'u', kind: 'archive', path: 'C:\\a\\a', isDir: true, redo: { op: 'unzip', zip: 'C:\\a\\a.zip', destDir: 'C:\\a' } },
    { id: 't', at: NOW, label: 't', kind: 'trash', paths: ['C:\\a\\old'], since: 5, until: 6, labels: [['C:\\a\\old\\f', 'red']] }
  ]
  const raw = JSON.stringify({ v: 1, records: entries.map((e) => rec(e)) })
  const back = parseJournal(raw, NOW)
  assert.deepEqual(
    back.map((r) => r.entry),
    entries
  )
})

test('journal: a damaged or foreign store gives what can be read, never an error', () => {
  assert.deepEqual(parseJournal(null, NOW), [])
  assert.deepEqual(parseJournal('{not json', NOW), [])
  assert.deepEqual(parseJournal('[1,2,3]', NOW), [])
  assert.deepEqual(parseJournal(JSON.stringify({ records: 'x' }), NOW), [])
  const good = moveEntry('C:\\a', 'D:\\a')
  const records = [
    rec(good),
    { ...rec(moveEntry('C:\\b', 'D:\\b')), state: 'maybe' }, // not a state
    { ...rec(moveEntry('C:\\c', 'D:\\c')), session: 7 }, // not a session
    rec({ id: 'x1', at: NOW, label: 'x', kind: 'move', items: [] } as UndoEntry), // nothing in it
    rec({ id: 'x2', at: NOW, label: 'x', kind: 'teleport' } as unknown as UndoEntry), // not a kind
    rec({ id: 'x3', at: NOW, label: 'x', kind: 'trash', paths: ['C:\\q'] } as unknown as UndoEntry), // no time
    // an archive step from before its redo was data (a function, which JSON drops)
    rec({ id: 'x4', at: NOW, label: 'x', kind: 'archive', path: 'C:\\a.zip', isDir: false } as unknown as UndoEntry),
    rec(good), // the same id twice
    null,
    'text'
  ]
  const back = parseJournal(JSON.stringify({ v: 1, records }), NOW)
  assert.deepEqual(
    back.map((r) => r.id),
    [good.id]
  )
  // a label of a color that is not one: left out, the rest kept
  const t1 = readEntry({ id: 't', at: NOW, label: '', kind: 'trash', paths: ['C:\\x', 5], since: 1, labels: [['C:\\x', 'pink'], ['C:\\x\\y', 'blue']] })
  assert.deepEqual(t1 && t1.kind === 'trash' ? [t1.paths, t1.labels] : null, [['C:\\x'], [['C:\\x\\y', 'blue']]])
})

test('journal trim: 60 days, the newest 1000, and within the size — oldest go first', () => {
  const day = 86_400_000
  const old = rec(moveEntry('C:\\old', 'D:\\old', NOW - (JOURNAL_DAYS + 1) * day))
  const recent = rec(moveEntry('C:\\new', 'D:\\new', NOW - day))
  const future = rec(moveEntry('C:\\f', 'D:\\f', NOW + 3 * day)) // a clock that was wrong
  assert.deepEqual(
    trimJournal([recent, old, future], NOW).map((r) => r.id),
    [recent.id]
  )
  const many = Array.from({ length: JOURNAL_MAX + 5 }, (_, i) => rec(moveEntry('C:\\' + i, 'D:\\' + i, NOW - (JOURNAL_MAX + 5 - i) * 1000)))
  const kept = trimJournal(many.slice().reverse(), NOW)
  assert.equal(kept.length, JOURNAL_MAX)
  assert.equal(kept[0].id, many[5].id, 'the five oldest went')
  assert.equal(kept[kept.length - 1].id, many[many.length - 1].id, 'oldest first, newest last')
  const small = trimJournal(many, NOW, 2000)
  assert.ok(JSON.stringify(small).length <= 2000 && small.length > 0 && small[small.length - 1].id === many[many.length - 1].id)
})

test('journal: a step too big to keep whole keeps what fits, and says so', () => {
  const items = Array.from({ length: 5000 }, (_, i) => ({ from: `C:\\src\\${'f'.repeat(40)}${i}`, to: `D:\\dst\\${'f'.repeat(40)}${i}`, overwrote: false }))
  const big: UndoEntry = { id: 'b', at: NOW, label: 'b', kind: 'move', items }
  const fit = fitEntry(big, 100_000)
  assert.equal(fit.partial, true)
  assert.ok(JSON.stringify(fit.entry).length <= 100_000)
  assert.ok(fit.entry.kind === 'move' && fit.entry.items.length > 100 && fit.entry.items[0].from === items[0].from)
  const small = moveEntry('C:\\a', 'D:\\a')
  assert.deepEqual(fitEntry(small), { entry: small, partial: false })
  const trash: UndoEntry = { id: 't', at: NOW, label: 't', kind: 'trash', paths: items.map((i) => i.from), since: 1, labels: [['C:\\x', 'red']] }
  const t2 = fitEntry(trash, 50_000)
  assert.ok(t2.partial && t2.entry.kind === 'trash' && t2.entry.labels.length === 0 && JSON.stringify(t2.entry).length <= 50_000)
})

test('journal conflicts: a later step on the same item, inside it or above it — not a neighbour with a longer name', () => {
  const target = rec(moveEntry('C:\\work\\report', 'D:\\archive\\report', NOW))
  const later = (from: string, to: string, state: JournalRecord['state'] = 'done', at = NOW + 1000): JournalRecord => rec(moveEntry(from, to, at), state)
  const renamed = later('D:\\archive\\report', 'D:\\archive\\report-2024')
  const inside = later('D:\\archive\\report\\a.txt', 'E:\\a.txt')
  const above = later('D:\\ARCHIVE', 'E:\\archive') // (case aside)
  const neighbour = later('D:\\archive\\reports', 'E:\\reports')
  const undone = later('D:\\archive\\report', 'F:\\report', 'undone')
  const before = later('D:\\archive\\report', 'G:\\report', 'done', NOW - 1000)
  const intoOld = later('E:\\x.txt', 'C:\\work\\report\\x.txt') // put into where it came from
  const all = [target, renamed, inside, above, neighbour, undone, before, intoOld]
  assert.deepEqual(
    conflictsAfter(target, all).map((r) => r.id),
    [renamed.id, inside.id, above.id, intoOld.id]
  )
  const root = rec(moveEntry('C:\\a', 'D:\\', NOW))
  assert.deepEqual(
    conflictsAfter(root, [root, later('D:\\', 'E:\\x')]).length,
    1,
    'a drive root relates to what is on it'
  )
})

test('journal storage: when the page storage is full, the history gives way to the app state, never the other way', () => {
  // a storage with a quota, like the page's (it refuses a write that would go past it)
  const data = new Map<string, string>()
  const quota = 1_000_000
  const used = (except: string): number => [...data].reduce((n, [k, v]) => n + (k === except ? 0 : k.length + v.length), 0)
  const store = {
    getItem: (k: string): string | null => data.get(k) ?? null,
    setItem: (k: string, v: string): void => {
      if (used(k) + k.length + v.length > quota) throw new Error('QuotaExceededError')
      data.set(k, v)
    },
    removeItem: (k: string): void => void data.delete(k)
  }
  ;(globalThis as { localStorage?: unknown }).localStorage = store
  try {
    const now = Date.now()
    const items = Array.from({ length: 300 }, (_, i) => ({ from: `C:\\src\\${'x'.repeat(60)}${i}`, to: `D:\\dst\\${'x'.repeat(60)}${i}`, overwrote: false }))
    for (let i = 0; i < 20; i++) addStep({ id: 'big' + i, at: now - (20 - i) * 1000, label: 'l', kind: 'move', items }, 's')
    const journalSize = data.get('explore-me:journal')?.length ?? 0
    assert.ok(journalSize > JOURNAL_CHARS / 2, `the journal took its room: ${journalSize}`)
    // the app's own state that no longer fits beside it
    const state = 'y'.repeat(quota - journalSize + 1000)
    assert.throws(() => store.setItem('explore-me:state', state))
    assert.equal(shrinkJournal(), true)
    store.setItem('explore-me:state', state) // (fits now)
    const kept = journalRecords()
    assert.ok(kept.length > 0 && kept.length < 20, `${kept.length} kept`)
    assert.equal(kept[kept.length - 1].id, 'big19', 'the newest steps stay')
    // the next step keeps to the smaller size: the state still fits
    addStep({ id: 'next', at: now, label: 'l', kind: 'move', items }, 's')
    assert.ok(used('') <= quota)
    assert.equal(data.get('explore-me:state'), state)
    // full again: this time the history goes altogether
    assert.equal(shrinkJournal(), true)
    assert.equal(journalRecords().length, 0)
    assert.equal(data.has('explore-me:journal'), false)
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

test('journal: every path a step touched', () => {
  assert.deepEqual(touchedPaths(moveEntry('C:\\a', 'D:\\a')), ['C:\\a', 'D:\\a'])
  assert.deepEqual(touchedPaths({ id: 'c', at: 0, label: '', kind: 'create', path: 'C:\\n', isDir: true }), ['C:\\n'])
  assert.deepEqual(touchedPaths({ id: 't', at: 0, label: '', kind: 'trash', paths: ['C:\\p', 'C:\\q'], since: 0, labels: [] }), ['C:\\p', 'C:\\q'])
})

test('underFolder: in the folder, or anywhere below it; not the folder itself, nor a neighbour with a longer name', () => {
  assert.equal(underFolder('C:\\a\\x.txt', 'C:\\a', false), true)
  assert.equal(underFolder('C:\\a\\sub\\x.txt', 'C:\\a', false), false)
  assert.equal(underFolder('C:\\a\\sub\\x.txt', 'C:\\a', true), true)
  assert.equal(underFolder('C:\\ab\\x.txt', 'C:\\a', true), false)
  assert.equal(underFolder('C:\\a', 'C:\\a', true), false)
  assert.equal(underFolder('c:\\A\\x', 'C:\\a\\', false), true, 'case and a trailing separator aside')
  assert.equal(underFolder('C:\\x.txt', 'C:\\', false), true, 'a drive root')
  assert.equal(underFolder('C:\\d\\x.txt', 'C:\\', true), true)
})
