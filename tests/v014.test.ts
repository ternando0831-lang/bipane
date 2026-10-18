import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Entry } from '@shared/types'
import { clampTuning, DEFAULT_TUNING, mainTuning, sanitizeMainTuning, sanitizeSkipDirs, sanitizeTuning, TUNING } from '@shared/tuning'
import { setTimeSlack, timeOrder } from '@shared/compare'
import { sanitizePrefs } from '../src/renderer/src/prefs'
import { FOLDER_TYPE } from '@shared/rows'
import { formatDuration, rememberTypeNames, sortEntries, typeLabel } from '../src/renderer/src/format'
import { folderArg, jumpCategories, sanitizeJumpPlaces } from '../src/main/jumpitems'
import { groupsOf } from '../src/main/dupegroups'
import { Breaker, setNetLimits, DOWN_MS, LIST_DEADLINE_MS, ITEM_DEADLINE_MS } from '../src/main/netguard'
import { readEntry, touchedPaths } from '../src/renderer/src/journal'
import { frequentFolders, noteVisit, remapVisits, resetVisitsCache, score, visitScore } from '../src/renderer/src/frecency'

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

// ---- 高度な設定 (@shared/tuning) ----
test('tuning: a value is put in its range and on its step; junk takes the default', () => {
  assert.equal(clampTuning('tabMax', 9999), TUNING.tabMax.max)
  assert.equal(clampTuning('tabMax', 1), TUNING.tabMax.min)
  assert.equal(clampTuning('tabMax', 247), 250) // steps of 10 from 160
  assert.equal(clampTuning('doneToastS', 1.79), 1.8) // steps of 0.2 come out exact
  assert.equal(clampTuning('pollS', 2.3), 2.5)
  assert.equal(clampTuning('typeAheadMs', Number.NaN), 1000)
  assert.equal(clampTuning('typeAheadMs', '700' as unknown as number), 1000)
  const t = sanitizeTuning({ undoMax: 15, searchMax: 123456, nope: 1 })
  assert.equal(t.undoMax, 20)
  assert.equal(t.searchMax, 20000)
  assert.equal(t.recentMax, 10)
  assert.deepEqual(Object.keys(t).sort(), Object.keys(DEFAULT_TUNING).sort())
})

test('tuning: the archive password time can only be shortened (15 minutes at most)', () => {
  assert.equal(clampTuning('passwordMin', 60 * 24), 15)
  // the main process's own check, in its own units
  assert.equal(sanitizeMainTuning({ passwordIdleMs: 24 * 3600_000 }).passwordIdleMs, 15 * 60_000)
  assert.equal(sanitizeMainTuning({ passwordIdleMs: 3 * 60_000 }).passwordIdleMs, 3 * 60_000)
})

test('tuning: what the main process gets is in ms and checked again there', () => {
  const m = mainTuning({ ...DEFAULT_TUNING, netListS: 120, pollS: 2.5, mtimeSlackS: 0 }, ['node_modules'])
  assert.equal(m.netListMs, 120_000)
  assert.equal(m.pollMs, 2500)
  assert.equal(m.mtimeSlackMs, 0)
  const back = sanitizeMainTuning({ ...m, netItemMs: -5, thumbWorkers: 99 })
  assert.equal(back.netItemMs, TUNING.netItemS.min * 1000)
  assert.equal(back.thumbWorkers, 12)
  assert.deepEqual(back.skipDirs, ['node_modules'])
})

test('tuning: the skip list takes names only — no paths, no wildcards, no dot names, no duplicates', () => {
  assert.deepEqual(sanitizeSkipDirs([' node_modules ', 'C:\\Windows', 'a/b', '*.tmp', '..', '.', 'Node_Modules', '.git', 3]), ['node_modules', '.git'])
  assert.deepEqual(sanitizeSkipDirs('node_modules'), ['node_modules', '.git']) // (not a list: the defaults)
  assert.equal(sanitizeSkipDirs(Array.from({ length: 100 }, (_, i) => `d${i}`)).length, 64)
})

test('prefs: 0.14 fields — the background behind the whole window by default, blur and frame strength checked', () => {
  const p = sanitizePrefs({ bgImage: 'C:\\x.jpg', bgBlur: 7, bgFrameOpacity: 0.33, tuning: { tabMin: 70 }, searchSkip: ['build'] })
  assert.equal(p.bgScope, 'window')
  assert.equal(p.bgBlur, 8)
  assert.equal(p.bgFrameOpacity, 0.35)
  assert.equal(p.tuning.tabMin, 70)
  assert.deepEqual(p.searchSkip, ['build'])
  assert.equal(sanitizePrefs({ bgFrameOpacity: -1 }).bgFrameOpacity, 0)
  assert.equal(sanitizePrefs({ bgScope: 'list' }).bgScope, 'list')
  assert.equal(sanitizePrefs({ bgScope: 'everywhere' }).bgScope, 'window')
  assert.equal(sanitizePrefs({}).reduceMotion, false)
})

// ---- B1: a file without an extension ----
test('B1: a file without an extension is 「ファイル」, not the folders\' type name', () => {
  // (Windows' name for it not known here — no '' key: Explorer's word)
  rememberTypeNames({ [FOLDER_TYPE]: 'ファイル フォルダー', '.txt': 'テキスト ドキュメント' })
  assert.equal(typeLabel(entry('x')), 'ファイル')
  assert.equal(typeLabel(entry('x.')), 'ファイル') // (not " ファイル")
  assert.equal(typeLabel(entry('a.txt')), 'テキスト ドキュメント')
  assert.equal(typeLabel(entry('dir', { isDir: true })), 'ファイル フォルダー')
})

// ---- E4: 寸法 / 長さ ----
test('E4: 長さ as Explorer writes it, hours always there', () => {
  assert.equal(formatDuration(0), '00:00:00')
  assert.equal(formatDuration(205_000), '00:03:25')
  assert.equal(formatDuration(3_725_400), '01:02:05')
})

test('E4: sorted by 寸法 (the pixels) or 長さ, the unknown after the rest either way', () => {
  const a = entry('a.jpg', { w: 4000, h: 3000 })
  const b = entry('b.jpg', { w: 1920, h: 1080 })
  const c = entry('c.jpg')
  const names = (es: Entry[]): string => es.map((e) => e.name).join(' ')
  assert.equal(names(sortEntries([c, a, b], 'dims', true)), 'b.jpg a.jpg c.jpg')
  assert.equal(names(sortEntries([c, a, b], 'dims', false)), 'a.jpg b.jpg c.jpg')
  const v1 = entry('1.mp4', { dur: 60_000 })
  const v2 = entry('2.mp4', { dur: 5_000 })
  assert.equal(names(sortEntries([v1, c, v2], 'duration', true)), '2.mp4 1.mp4 c.jpg')
})

// ---- 比較の時刻の差 ----
test('compare: the same-time tolerance can be set (and is put back)', () => {
  try {
    setTimeSlack(0)
    assert.equal(timeOrder(10_000, 9_000), 1)
    setTimeSlack(5000)
    assert.equal(timeOrder(10_000, 6_000), 0)
  } finally {
    setTimeSlack(2000)
  }
  assert.equal(timeOrder(10_000, 9_000), 0)
})

// ---- netguard: the limits from 高度な設定 ----
test('netguard: a server left alone for as long as the setting says; the defaults back after', () => {
  try {
    setNetLimits({ listMs: 5000, itemMs: 1000, downMs: 100 })
    const b = new Breaker()
    b.noAnswer(1000)
    assert.equal(b.allow(1050), 'no')
    assert.equal(b.allow(1101), 'probe')
  } finally {
    setNetLimits({ listMs: LIST_DEADLINE_MS, itemMs: ITEM_DEADLINE_MS, downMs: DOWN_MS })
  }
})

// ---- E3: the jump list ----
test('E3: the jump list takes full paths only, each folder once, and quotes them without a trailing backslash', () => {
  const p = sanitizeJumpPlaces({
    pinned: [{ name: 'Work', path: 'C:\\Work' }, { name: 'x', path: 'ms-settings:' }, { path: 'relative\\dir' }, { name: '', path: '\\\\nas\\share' }],
    recent: ['C:\\work', 'D:\\', 'C:\\Users\\me\\Downloads', 'C:\\with"quote']
  })
  assert.deepEqual(p.pinned, [
    { name: 'Work', path: 'C:\\Work' },
    { name: 'share', path: '\\\\nas\\share' }
  ])
  assert.deepEqual(p.recent, ['D:\\', 'C:\\Users\\me\\Downloads'])
  assert.equal(folderArg('D:\\'), '"D:"')
  assert.equal(folderArg('C:\\a b\\'), '"C:\\a b"')
  const cats = jumpCategories({ pinned: [], recent: ['C:\\x'] }, { program: 'C:\\app.exe', baseArgs: ['"C:\\dev"'], iconPath: 'shell32.dll', iconIndex: 3 }, { pinned: 'P', recent: 'R' })
  assert.equal(cats.length, 1)
  assert.equal(cats[0].name, 'R')
  assert.equal(cats[0].items[0].args, '"C:\\dev" "C:\\x"')
})

// ---- F6: duplicates' sieve ----
test('F6: only groups of two or more are kept, in the order they came', () => {
  const g = groupsOf([3, 1, 3, 2, 1, 5], (n) => String(n))
  assert.deepEqual(g, [[3, 3], [1, 1]])
})

// ---- F4: rotate in the journal ----
test('F4: a turn is kept in the journal and read back; anything else of that kind is not taken', () => {
  const e = readEntry({ id: 'r1', at: 1, label: 'x', kind: 'rotate', paths: ['C:\\a.jpg', 5], cw: true })
  assert.deepEqual(e, { id: 'r1', at: 1, label: 'x', kind: 'rotate', paths: ['C:\\a.jpg'], cw: true })
  assert.deepEqual(touchedPaths(e!), ['C:\\a.jpg'])
  assert.equal(readEntry({ id: 'r2', at: 1, label: 'x', kind: 'rotate', paths: ['C:\\a.jpg'] }), null)
  assert.equal(readEntry({ id: 'r3', at: 1, label: 'x', kind: 'rotate', paths: [], cw: false }), null)
})

// ---- F8: folders used often ----
test('F8: visits count, weigh less as they age, follow a rename, and the least used go past 500', () => {
  const data = new Map<string, string>()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k)
  }
  try {
    resetVisitsCache()
    const day = 86_400_000
    const now = 100 * day
    noteVisit('C:\\Old', now - 28 * day)
    noteVisit('C:\\Old', now - 28 * day)
    noteVisit('C:\\Old', now - 28 * day)
    noteVisit('C:\\New', now)
    noteVisit('C:\\New', now)
    // three visits four weeks ago count as 3 × ¼; two today as 2
    assert.equal(Math.round(score({ path: '', n: 3, at: now - 28 * day }, now) * 100) / 100, 0.75)
    assert.deepEqual(frequentFolders(5, now).map((v) => v.path), ['C:\\New', 'C:\\Old'])
    remapVisits((p) => p.replace('C:\\New', 'D:\\Moved'))
    assert.equal(visitScore('d:\\moved', now), 2)
    assert.equal(visitScore('C:\\New', now), 0)
    // stored and read back
    resetVisitsCache()
    assert.deepEqual(frequentFolders(5, now).map((v) => v.path), ['D:\\Moved', 'C:\\Old'])
    for (let i = 0; i < 520; i++) noteVisit(`E:\\f${i}`, now)
    assert.equal(frequentFolders(1000, now).length, 500)
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage
    resetVisitsCache()
  }
})
