// Regression tests for v0.20 reliability, performance, and UX fixes.
import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '@shared/i18n'
import {
  MtpExactPathCache,
  buildMtpDirCacheEntry,
  decideMtpRollbackAction,
  resolveMtpTarget,
  shouldTransferNewer,
  buildMtpResultMeta,
  shouldDeleteMtpRollbackLeftover,
  planMtpBatchDestination,
  recordMtpBatchSuccess,
  type MtpDirCacheEntry
} from '@shared/mtp-ops'
import { UNWRAPPED_MAX_BYTES, hasTempRoom, evictUnwrappedOrder } from '@shared/archive-limits'
import { A_DIRECTORY, A_HIDDEN, A_SYSTEM, TAG_SYMLINK, entriesFromBatch } from '@shared/rows'
import type { Entry, SearchBatch } from '@shared/types'
import { dateSlot, groupEntries, makeDateSlotter, nameSlot } from '../src/renderer/src/groups'
import { SelectionSet, inTray, remapPaths, setTray, settings, trayAdd, trayRemove } from '../src/renderer/src/state'
import { decideEscapeAction, looksLikePath, resolveDestPickerRow, trimTabHistory } from '../src/renderer/src/pane-logic'
import { resolveAllowInspect } from '../scripts/fuse-policy.mjs'

// ---- 1. MTP transfer planning & metadata (src/shared/mtp-ops.ts) ----

test('resolveMtpTarget: honors per-item explicit PC target when destDir is empty (Undo/Retry)', () => {
  const r = resolveMtpTarget('', 'D:\\Photos\\Vacation\\IMG_001.jpg', 'ignored.jpg')
  assert.equal(r.targetIsMtp, false)
  assert.equal(r.targetDir, 'D:\\Photos\\Vacation')
  assert.equal(r.targetNameWanted, 'IMG_001.jpg')
  assert.equal(r.targetPath, 'D:\\Photos\\Vacation\\IMG_001.jpg')
})

test('resolveMtpTarget: handles PC drive root target and sanitizes illegal Windows characters', () => {
  const root = resolveMtpTarget('', 'C:\\report.txt', 'x')
  assert.equal(root.targetDir, 'C:\\')
  assert.equal(root.targetPath, 'C:\\report.txt')

  const dirty = resolveMtpTarget('C:\\Dest', undefined, 'bad:name?.txt')
  assert.equal(dirty.targetIsMtp, false)
  assert.ok(!/[:?]/.test(dirty.targetNameWanted), `expected sanitized name, got ${dirty.targetNameWanted}`)
})

test('resolveMtpTarget: honors per-item explicit MTP target and destDir MTP target', () => {
  const explicit = resolveMtpTarget('', 'mtp:\\Phone\\Internal storage\\DCIM\\a.jpg', 'ignored')
  assert.equal(explicit.targetIsMtp, true)
  assert.equal(explicit.targetDir, 'mtp:\\Phone\\Internal storage\\DCIM')
  assert.equal(explicit.targetNameWanted, 'a.jpg')
  assert.equal(explicit.targetPath, 'mtp:\\Phone\\Internal storage\\DCIM\\a.jpg')

  const viaDest = resolveMtpTarget('mtp:\\Phone\\Internal storage\\Music', undefined, 'track:01.flac')
  assert.equal(viaDest.targetIsMtp, true)
  assert.equal(viaDest.targetNameWanted, 'track:01.flac') // MTP target keeps raw name
  assert.equal(viaDest.targetPath, 'mtp:\\Phone\\Internal storage\\Music\\track:01.flac')
})

test('shouldTransferNewer: respects skip, overwrite, and 2-second FAT/MTP tolerance', () => {
  assert.equal(shouldTransferNewer('skip', 10_000, 1_000), false)
  assert.equal(shouldTransferNewer('overwrite', 1_000, 10_000), true)
  // Within 2000ms tolerance -> treated as equal, not newer
  assert.equal(shouldTransferNewer('newer', 11_500, 10_000), false)
  assert.equal(shouldTransferNewer('newer', 12_000, 10_000), false)
  // Beyond 2000ms tolerance -> newer
  assert.equal(shouldTransferNewer('newer', 12_001, 10_000), true)
  assert.equal(shouldTransferNewer('newer', 5_000, 10_000), false)
})

test('buildMtpResultMeta: sets merged, partial, binned, and after consistently with fsops', () => {
  const merged = buildMtpResultMeta({
    src: 'C:\\a',
    dest: 'mtp:\\\\Phone\\Store\\a',
    overwrote: true,
    isDir: true,
    moving: true,
    srcStillExists: true
  })
  assert.equal(merged.merged, true)
  assert.equal(merged.partial, undefined)

  const partial = buildMtpResultMeta({
    src: 'C:\\a',
    dest: 'mtp:\\\\Phone\\Store\\a',
    overwrote: false,
    isDir: true,
    moving: true,
    srcStillExists: true
  })
  assert.equal(partial.merged, undefined)
  assert.equal(partial.partial, true)

  const fileWithBin = buildMtpResultMeta({
    src: 'mtp:\\\\Phone\\Store\\f.txt',
    dest: 'C:\\Dest\\f.txt',
    overwrote: true,
    isDir: false,
    moving: false,
    srcStillExists: true,
    binned: { since: 100, until: 200 },
    after: { size: 42, mtime: 999 }
  })
  assert.deepEqual(fileWithBin.binned, { since: 100, until: 200 })
  assert.deepEqual(fileWithBin.after, { size: 42, mtime: 999 })
  assert.equal(fileWithBin.merged, undefined)
  assert.equal(fileWithBin.partial, undefined)
})

test('shouldDeleteMtpRollbackLeftover: deletes case-differing partial transfer while protecting backup and siblings', () => {
  // Overwriting IMG_001.JPG with img_001.jpg leaves partial item named img_001.jpg (distinct parsing ID) -> delete
  assert.equal(shouldDeleteMtpRollbackLeftover('::{dev}\\o99', '::{dev}\\o10', 'img_001.jpg', 'img_001.jpg'), true)
  // Same-case partial transfer -> delete
  assert.equal(shouldDeleteMtpRollbackLeftover('::{dev}\\o99', '::{dev}\\o10', 'IMG_001.JPG', 'IMG_001.JPG'), true)
  // Same parsing ID as backup object -> NEVER delete
  assert.equal(shouldDeleteMtpRollbackLeftover('::{dev}\\o10', '::{dev}\\o10', 'img_001.jpg', 'img_001.jpg'), false)
  // Distinct-case sibling resolved via case-insensitive fallback on case-sensitive device -> NEVER delete
  assert.equal(shouldDeleteMtpRollbackLeftover('::{dev}\\o55', '::{dev}\\o10', 'Photo.jpg', 'photo.jpg'), false)
  // Missing parsing ID or name -> NEVER delete
  assert.equal(shouldDeleteMtpRollbackLeftover('', '::{dev}\\o10', 'img_001.jpg', 'img_001.jpg'), false)
})

test('decideMtpRollbackAction: preserves moved file when completed or when source is already gone', () => {
  // Completed despite late Cancel race -> keep new file, remove backup
  assert.equal(
    decideMtpRollbackAction({ completed: true, move: true, srcStillExists: false, hasValidLeftover: true }),
    'keep-new-delete-backup'
  )
  // Move threw/cancelled after source disappeared while new file landed at dest -> NEVER delete sole remaining copy
  assert.equal(
    decideMtpRollbackAction({ completed: false, move: true, srcStillExists: false, hasValidLeftover: true }),
    'keep-new-delete-backup'
  )
  // Move cancelled midway while source is positively confirmed intact -> delete partial leftover and restore backup
  assert.equal(
    decideMtpRollbackAction({ completed: false, move: true, srcStillExists: true, hasValidLeftover: true }),
    'delete-leftover-restore-backup'
  )
  // Copy cancelled midway -> source is always intact -> delete partial leftover and restore backup
  assert.equal(
    decideMtpRollbackAction({ completed: false, move: false, srcStillExists: true, hasValidLeftover: true }),
    'delete-leftover-restore-backup'
  )
  // Cancelled right after backup rename (no leftover created) -> restore backup only
  assert.equal(
    decideMtpRollbackAction({ completed: false, move: true, srcStillExists: true, hasValidLeftover: false }),
    'restore-backup-only'
  )
})

test('planMtpBatchDestination + recordMtpBatchSuccess: prevents same-batch overwrites and keeps dirCache in sync', () => {
  const claimed = new Set<string>()
  const destCache: MtpDirCacheEntry = { names: new Set(), info: new Map() }
  const srcParentCache: MtpDirCacheEntry = {
    names: new Set(['img.jpg']),
    info: new Map([['img.jpg', { isDir: false, size: 100, mtime: 5000 }]])
  }

  // Item 1 from folder A -> MTP destination (no conflict)
  const p1 = planMtpBatchDestination({
    normSrc: 'c:\\a\\img.jpg',
    normTarget: 'mtp:\\phone\\store\\dcim\\img.jpg',
    targetNameWanted: 'img.jpg',
    srcIsDir: false,
    srcMtime: 5000,
    moving: false,
    policy: 'overwrite',
    claimed,
    destNames: destCache.names,
    existing: destCache.info.get('img.jpg') ?? null
  })
  assert.deepEqual(p1, { action: 'transfer', finalName: 'img.jpg', overwrite: false, existingDirNewer: false })

  recordMtpBatchSuccess({
    claimed,
    finalNormTarget: 'mtp:\\phone\\store\\dcim\\img.jpg',
    destCache,
    finalName: 'img.jpg',
    targetIsMtp: true,
    landedMeta: { isDir: false, size: 100, mtime: 5000 },
    removedSource: false
  })
  assert.equal(destCache.names.has('img.jpg'), true)
  assert.deepEqual(destCache.info.get('img.jpg'), { isDir: false, size: 100, mtime: 5000 })

  // Item 2 from folder B with same name in the SAME batch -> must auto-rename to "img (2).jpg" instead of overwriting item 1
  const p2 = planMtpBatchDestination({
    normSrc: 'c:\\b\\img.jpg',
    normTarget: 'mtp:\\phone\\store\\dcim\\img.jpg',
    targetNameWanted: 'img.jpg',
    srcIsDir: false,
    srcMtime: 6000,
    moving: false,
    policy: 'overwrite',
    claimed,
    destNames: destCache.names,
    existing: null
  })
  assert.deepEqual(p2, { action: 'transfer', finalName: 'img (2).jpg', overwrite: false, existingDirNewer: false })

  // Same protection holds for PC destination with default overwrite policy
  const pcClaimed = new Set<string>(['c:\\dest\\img.jpg'])
  const pcCache: MtpDirCacheEntry = { names: new Set(['img.jpg', 'img (2).jpg']), info: new Map() }
  const p3 = planMtpBatchDestination({
    normSrc: 'mtp:\\phone\\store\\b\\img.jpg',
    normTarget: 'c:\\dest\\img.jpg',
    targetNameWanted: 'img.jpg',
    srcIsDir: false,
    srcMtime: 7000,
    moving: true,
    policy: 'overwrite',
    claimed: pcClaimed,
    destNames: pcCache.names,
    existing: null
  })
  assert.deepEqual(p3, { action: 'transfer', finalName: 'img (3).jpg', overwrite: false, existingDirNewer: false })

  // Moving from a cached MTP source folder removes the moved item from srcParentCache
  recordMtpBatchSuccess({
    claimed: pcClaimed,
    finalNormTarget: 'c:\\dest\\img (3).jpg',
    destCache: pcCache,
    finalName: 'img (3).jpg',
    targetIsMtp: false,
    landedMeta: { isDir: false, size: 100, mtime: 7000 },
    srcParentCache,
    srcBaseName: 'img.jpg',
    removedSource: true
  })
  assert.equal(srcParentCache.names.has('img.jpg'), false)
  assert.equal(srcParentCache.info.has('img.jpg'), false)
})

test('buildMtpDirCacheEntry throws on listing error instead of returning an empty directory cache', () => {
  assert.throws(
    () => buildMtpDirCacheEntry({ entries: [], error: 'device disconnected' }),
    /device disconnected/
  )
  const ok = buildMtpDirCacheEntry({
    entries: [
      { name: 'Photo.JPG', isDir: false, size: 1234, mtime: 5000 },
      { name: 'Sub', isDir: true, size: 999, mtime: 6000 }
    ]
  })
  assert.equal(ok.names.has('photo.jpg'), true)
  assert.deepEqual(ok.info.get('photo.jpg'), { isDir: false, size: 1234, mtime: 5000 })
  assert.deepEqual(ok.info.get('sub'), { isDir: true, size: 0, mtime: 6000 })
})

test('MtpExactPathCache never short-circuits case-differing siblings and cleans up on eviction/invalidation', () => {
  const cache = new MtpExactPathCache(2)
  cache.set('mtp:\\d_abc\\Store\\notes.txt', '::{dev}\\o1')
  // Different-case sibling Notes.txt is NOT cached -> must return undefined (forcing live enumeration), never o1!
  assert.equal(cache.getExact('mtp:\\d_abc\\Store\\Notes.txt'), undefined)
  // Device ID casing is normalized, while file segment remains case-sensitive
  assert.equal(cache.getExact('mtp:\\D_ABC\\Store\\notes.txt'), '::{dev}\\o1')

  // Eviction: insert Notes.txt and other.txt (max=2 evicts notes.txt)
  cache.set('mtp:\\d_abc\\Store\\Notes.txt', '::{dev}\\o2')
  cache.set('mtp:\\d_abc\\Store\\other.txt', '::{dev}\\o3')
  assert.equal(cache.size, 2)
  assert.equal(cache.getExact('mtp:\\d_abc\\Store\\notes.txt'), undefined)
  assert.equal(cache.getExact('mtp:\\d_abc\\Store\\Notes.txt'), '::{dev}\\o2')

  // InvalidateUnder removes subtree cleanly (case-insensitive prefix)
  cache.invalidateUnder('mtp:\\d_abc\\store')
  assert.equal(cache.size, 0)
})

// ---- 2. Archive cache & temp-space limits (src/shared/archive-limits.ts) ----

test('hasTempRoom: enforces KEEP_FREE headroom boundary accurately', () => {
  const KEEP = 64 * 1024 * 1024
  assert.equal(hasTempRoom(KEEP + 1000, 1000, KEEP), true)
  assert.equal(hasTempRoom(KEEP + 999, 1000, KEEP), false)
  assert.equal(hasTempRoom(0, 0, 0), true)
  assert.equal(hasTempRoom(NaN, 100, KEEP), true)
})

test('evictUnwrappedOrder: enforces count cap and 2GB byte budget while protecting active & current trees', () => {
  const GB = 1024 ** 3
  assert.equal(UNWRAPPED_MAX_BYTES, 2 * GB)
  const drop = evictUnwrappedOrder(
    [
      { key: 'a', users: 1, unwrappedBytes: 1.2 * GB }, // active: must not be evicted for bytes
      { key: 'b', users: 0, unwrappedBytes: 1.0 * GB }, // idle oldest: evicted
      { key: 'c', users: 0, unwrappedBytes: 0.9 * GB }, // idle next: evicted to drop below 2GB (1.2 + 0.5 <= 2)
      { key: 'd', users: 0, unwrappedBytes: 0.5 * GB } // protectKey: never evicted
    ],
    10,
    2 * GB,
    'd'
  )
  assert.deepEqual(drop, ['b', 'c'])

  // Count cap evicts oldest regardless of unwrappedBytes
  const countDrop = evictUnwrappedOrder(
    [
      { key: 'k1', users: 0, unwrappedBytes: 0 },
      { key: 'k2', users: 0, unwrappedBytes: 0 },
      { key: 'k3', users: 0, unwrappedBytes: 0 }
    ],
    2
  )
  assert.deepEqual(countDrop, ['k1'])
})

// ---- 3. SearchBatch grouped raw row decoding (src/shared/rows.ts) ----

test('entriesFromBatch: decodes grouped raw rows and preserves legacy hits', () => {
  const legacy: Entry = {
    name: 'old.txt',
    path: 'C:\\old.txt',
    isDir: false,
    isLink: false,
    hidden: false,
    system: false,
    size: 10,
    mtime: 1000,
    birthtime: 900,
    ext: '.txt',
    attrs: '',
    attr: 0,
    cloud: 0
  }
  const batch: SearchBatch = {
    id: 's1',
    hits: [legacy],
    groups: [
      {
        prefix: 'C:\\Sub\\',
        rows: [
          ['photo.JPG', 0x20, 4096, 2000, 1500, 0],
          ['linkdir', A_DIRECTORY | A_HIDDEN, 0, 3000, 2500, TAG_SYMLINK],
          ['sys.bin', A_HIDDEN | A_SYSTEM, 12, 4000, 3500, 0]
        ]
      }
    ]
  }
  const out = entriesFromBatch(batch)
  assert.equal(out.length, 4)
  assert.equal(out[0].path, 'C:\\old.txt')
  assert.equal(out[1].path, 'C:\\Sub\\photo.JPG')
  assert.equal(out[1].ext, '.jpg')
  assert.equal(out[1].size, 4096)
  assert.equal(out[2].isDir, true)
  assert.equal(out[2].isLink, true)
  assert.equal(out[2].hidden, true)
  assert.equal(out[2].system, false)
  assert.equal(out[3].system, true)

  // Legacy-only batch returns original array without extra copy
  const plain: SearchBatch = { id: 's2', hits: [legacy] }
  assert.equal(entriesFromBatch(plain), plain.hits)
})

// ---- 4. Grouping optimizations (src/renderer/src/groups.ts) ----

test('makeDateSlotter matches dateSlot across all 8 date boundaries', () => {
  // Wednesday 2026-07-15 14:30 local time
  const now = new Date(2026, 6, 15, 14, 30, 0).getTime()
  const slotter = makeDateSlotter(now)
  const samples = [
    new Date(2026, 6, 16, 0, 0, 0).getTime(), // future
    new Date(2026, 6, 15, 0, 0, 0).getTime(), // today start
    new Date(2026, 6, 15, 23, 59, 59).getTime(), // today end
    new Date(2026, 6, 14, 23, 59, 59).getTime(), // yesterday
    new Date(2026, 6, 13, 12, 0, 0).getTime(), // earlier this week (Mon)
    new Date(2026, 6, 8, 12, 0, 0).getTime(), // last week
    new Date(2026, 6, 1, 12, 0, 0).getTime(), // earlier this month
    new Date(2026, 2, 10, 12, 0, 0).getTime(), // earlier this year
    new Date(2025, 11, 31, 23, 59, 59).getTime() // older
  ]
  for (const ms of samples) {
    assert.deepEqual(slotter(ms), dateSlot(ms, now), `mismatch for ${new Date(ms).toISOString()}`)
  }
})

test('nameSlot handles ASCII, kana voiced rows, and surrogate-pair emoji', () => {
  const mk = (name: string): Entry => ({
    name,
    path: 'C:\\' + name,
    isDir: false,
    isLink: false,
    hidden: false,
    system: false,
    size: 0,
    mtime: 0,
    birthtime: 0,
    ext: '',
    attrs: '',
    attr: 0,
    cloud: 0
  })
  assert.equal(nameSlot(mk('apple.txt')).label, 'A')
  assert.equal(nameSlot(mk('zebra.txt')).label, 'Z')
  assert.equal(nameSlot(mk('2026.log')).label, '0 - 9')
  assert.equal(nameSlot(mk('がっこう.txt')).label, 'か')
  assert.equal(nameSlot(mk('パン.txt')).label, 'は')
  // Emoji surrogate pair (U+1F680): codePointAt(0) reads full code point rather than half surrogate
  const emoji = nameSlot(mk('🚀launch.txt'))
  assert.equal(emoji.rank, 4)
  assert.equal(emoji.label, t('その他の文字'))
  // groupEntries preserves all items
  const grouped = groupEntries([mk('b.txt'), mk('a.txt'), mk('が.txt')], 'name')
  assert.equal(grouped.list.length, 3)
  assert.equal(grouped.groups.length, 3)
})

// ---- 5. Tray O(1) sync & SelectionSet versioning (src/renderer/src/state.ts) ----

test('setTray / trayAdd / trayRemove / remapPaths keep inTray O(1) index synchronized', () => {
  const saved = settings.tray.slice()
  try {
    setTray([])
    assert.equal(inTray('C:\\Foo\\a.txt'), false)
    assert.equal(trayAdd(['C:\\Foo\\a.txt', 'C:\\Foo\\b.txt']), 2)
    assert.equal(inTray('c:\\foo\\A.TXT'), true)

    // Simulate TrayPanel.clear() + undoToast restore
    const snapshot = settings.tray.slice()
    setTray([])
    assert.equal(inTray('C:\\Foo\\a.txt'), false)
    setTray(snapshot)
    assert.equal(inTray('C:\\Foo\\a.txt'), true)
    assert.equal(inTray('C:\\Foo\\b.txt'), true)

    // Rename tracking
    remapPaths((p) => (p.toLowerCase() === 'c:\\foo\\a.txt' ? 'C:\\Bar\\a-renamed.txt' : p))
    assert.equal(inTray('C:\\Foo\\a.txt'), false)
    assert.equal(inTray('C:\\Bar\\a-renamed.txt'), true)

    trayRemove(['C:\\Bar\\a-renamed.txt'])
    assert.equal(inTray('C:\\Bar\\a-renamed.txt'), false)
  } finally {
    setTray(saved)
  }
})

test('SelectionSet increments version on replace, add, delete, and clear without spurious bumps', () => {
  const sel = new SelectionSet(['a', 'b'])
  const v0 = sel.ver
  sel.add('a') // duplicate: no version bump
  assert.equal(sel.ver, v0)
  sel.add('c')
  assert.equal(sel.ver, v0 + 1)
  sel.replace(['x', 'y'])
  const vAfterReplace = sel.ver
  assert.ok(vAfterReplace > v0 + 1)
  assert.deepEqual([...sel], ['x', 'y'])
  assert.equal(sel.delete('missing'), false)
  assert.equal(sel.ver, vAfterReplace)
  assert.equal(sel.delete('x'), true)
  assert.equal(sel.ver, vAfterReplace + 1)
  sel.clear()
  const vAfterClear = sel.ver
  assert.equal(vAfterClear, vAfterReplace + 2)
  sel.clear() // already empty: no bump
  assert.equal(sel.ver, vAfterClear)
})

// ---- 6. Pane pure logic (src/renderer/src/pane-logic.ts) ----

test('trimTabHistory caps history at 100 entries and search snapshots at 3 / 50k hits while keeping paths', () => {
  const history = Array.from({ length: 120 }, (_, i) => `C:\\dir${i}`)
  const historyView: Array<{ search?: { hits: number[] } } | undefined> = Array.from({ length: 120 }, () => ({}))
  // Put 5 search snapshots at original indices 30, 50, 105, 110, 115
  historyView[30] = { search: { hits: [1, 2] } }
  historyView[50] = { search: { hits: [1, 2, 3] } }
  historyView[105] = { search: { hits: new Array(20_000).fill(0) } }
  historyView[110] = { search: { hits: new Array(20_000).fill(0) } }
  historyView[115] = { search: { hits: new Array(20_000).fill(0) } }
  const { historyIndex } = trimTabHistory(history, historyView, 119)
  assert.equal(history.length, 100)
  assert.equal(historyView.length, 100)
  assert.equal(history[0], 'C:\\dir20')
  assert.equal(historyIndex, 99)
  // Path at original 105 (now 85) survives, but its 20k search snapshot is dropped to stay under 50k total hits
  assert.equal(history[85], 'C:\\dir105')
  assert.equal(historyView[85]?.search, undefined)
  assert.ok(historyView[90]?.search)
  assert.ok(historyView[95]?.search)
  // Original 50 (now 30) fits within the 3-snapshot / 50k-hit budget; original 30 (now 10) exceeds the 3-snapshot cap
  assert.ok(historyView[30]?.search)
  assert.equal(historyView[10]?.search, undefined)
})

test('decideEscapeAction implements 2-step Escape for running searches and filtered list modes', () => {
  assert.equal(
    decideEscapeAction({ searchKind: 'search', searchRunning: true, filter: '', usage: false, hasCut: false }),
    'stop-search'
  )
  assert.equal(
    decideEscapeAction({ searchKind: 'list', searchRunning: true, filter: 'abc', usage: false, hasCut: false }),
    'stop-search'
  )
  // Flat/label list with filter -> 1st Esc clears filter only; 2nd Esc clears search/list
  assert.equal(
    decideEscapeAction({ searchKind: 'list', searchRunning: false, filter: 'jpg', usage: false, hasCut: false }),
    'clear-filter-only'
  )
  assert.equal(
    decideEscapeAction({ searchKind: 'list', searchRunning: false, filter: '', usage: false, hasCut: false }),
    'clear-filter-and-search'
  )
  assert.equal(
    decideEscapeAction({ searchKind: 'search', searchRunning: false, filter: '', usage: false, hasCut: false }),
    'clear-filter-and-search'
  )
  assert.equal(decideEscapeAction({ filter: '', usage: true, hasCut: true }), 'exit-usage')
  assert.equal(decideEscapeAction({ filter: '', usage: false, hasCut: true }), 'cancel-cut')
  assert.equal(decideEscapeAction({ filter: '', usage: false, hasCut: false }), 'clear-selection')
})

test('resolveDestPickerRow and looksLikePath honor highlighted row instead of hijacking to typed path', () => {
  assert.equal(looksLikePath('D:\\Backup'), true)
  assert.equal(looksLikePath('\\\\nas\\share'), true)
  assert.equal(looksLikePath('%USERPROFILE%\\Desktop'), true)
  assert.equal(looksLikePath('photos'), false)

  const rows = [
    { kind: 'typed' as const, typed: 'D:\\TypedPath' },
    { kind: 'choice' as const, path: 'C:\\Users\\terua\\Desktop' }
  ]
  assert.deepEqual(resolveDestPickerRow(rows, 0), { action: 'resolve', typed: 'D:\\TypedPath' })
  assert.deepEqual(resolveDestPickerRow(rows, 1), { action: 'pick', path: 'C:\\Users\\terua\\Desktop' })
  assert.equal(resolveDestPickerRow(rows, -1), null)
  assert.equal(resolveDestPickerRow(rows, 2), null)
})

// ---- 7. Electron Fuses policy (scripts/after-pack.mjs) ----

test('resolveAllowInspect: handles Windows --dir empty targets, release nsis targets, and explicit env overrides', () => {
  // Windows electron-builder --win --dir yields empty targets[]
  assert.equal(resolveAllowInspect([], {}), true)
  assert.equal(resolveAllowInspect([{ name: 'dir' }], {}), true)
  // Release installer builds (nsis / portable) disable CLI inspect arguments
  assert.equal(resolveAllowInspect([{ name: 'nsis' }], {}), false)
  assert.equal(resolveAllowInspect([{ name: 'portable' }], {}), false)
  // Explicit env overrides take precedence in both directions
  assert.equal(resolveAllowInspect([{ name: 'nsis' }], { BIPANE_ALLOW_INSPECT: '1' }), true)
  assert.equal(resolveAllowInspect([], { BIPANE_ALLOW_INSPECT: '0' }), false)
  // Defensive fallback when targets is missing
  assert.equal(resolveAllowInspect(undefined, {}), false)
})
