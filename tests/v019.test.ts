import './fake-page'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeApi, tick } from './fake-page'
import {
  isMtpPath,
  mtpDeviceName,
  mtpDeviceRoot,
  mtpIsDeviceRoot,
  mtpIsProtectedRoot,
  mtpIsStorageRoot,
  mtpParent,
  mtpVolumeOf,
  noteMtpDevices,
  parseMtpPath
} from '@shared/mtp'
import { baseName, breadcrumbs, normalizePath, parentOf, sameVolume, transferProblem, volumeOf } from '../src/renderer/src/format'
import { failure, onlyDamagedOrSymlink, onlyRefusedSymlinks } from '../src/main/sevenzip-text'
import { forgetNetworkDrive, NetDownError, netCall, noteDrives, serverDown, serverOf } from '../src/main/netguard'
import { addStep, clearJournal, forgetAllTrashed, forgetPurged, journalRecords } from '../src/renderer/src/journal'
import { formatSeqNum, numberAlike } from '../src/renderer/src/renamepattern'
import { parseNotebookJson } from '../src/renderer/src/viewers/textual'
import { setCompare, setupCompare, type CompareView } from '../src/renderer/src/comparemode'
import { existsCached, forgetExists } from '../src/renderer/src/exists'
import { driveMenu, ejectable, forgetEjectFor, probeEject } from '../src/renderer/src/eject'
import { dismissUndoToast, undoToast } from '../src/renderer/src/dialog'
import { iconFor } from '../src/renderer/src/icons'
import type { Entry } from '@shared/types'

// ---- 1. MTP virtual paths (src/shared/mtp.ts + format.ts) ----

test('MTP path parsing, parent, root protection, volume and breadcrumbs', () => {
  const devId = 'd_a1b2c3d4e5f6'
  const devRoot = mtpDeviceRoot(devId)
  const storage = `${devRoot}\\内部共有ストレージ`
  const sub = `${storage}\\DCIM\\Camera`
  const file = `${sub}\\IMG_001.jpg`

  assert.equal(isMtpPath(devRoot), true)
  assert.equal(isMtpPath('MTP:\\foo\\bar'), true)
  assert.equal(isMtpPath('C:\\Users\\me'), false)
  assert.equal(isMtpPath('\\\\server\\share'), false)

  assert.deepEqual(parseMtpPath(devRoot), { deviceId: devId, segments: [] })
  assert.deepEqual(parseMtpPath(storage), { deviceId: devId, segments: ['内部共有ストレージ'] })
  assert.deepEqual(parseMtpPath(file), { deviceId: devId, segments: ['内部共有ストレージ', 'DCIM', 'Camera', 'IMG_001.jpg'] })

  assert.equal(mtpIsDeviceRoot(devRoot), true)
  assert.equal(mtpIsStorageRoot(devRoot), false)
  assert.equal(mtpIsProtectedRoot(devRoot), true)

  assert.equal(mtpIsDeviceRoot(storage), false)
  assert.equal(mtpIsStorageRoot(storage), true)
  assert.equal(mtpIsProtectedRoot(storage), true)

  assert.equal(mtpIsProtectedRoot(sub), false)

  assert.equal(mtpParent(file), sub)
  assert.equal(mtpParent(sub), `${storage}\\DCIM`)
  assert.equal(mtpParent(storage), devRoot)
  assert.equal(mtpParent(devRoot), null)

  assert.equal(normalizePath(sub + '\\'), sub)
  assert.equal(parentOf(file), sub)
  assert.equal(parentOf(devRoot), null)

  noteMtpDevices([{ path: devRoot, label: 'Pixel 9', kind: 'portable' }])
  assert.equal(mtpDeviceName(devId), 'Pixel 9')
  assert.equal(baseName(devRoot), 'Pixel 9')
  assert.equal(baseName(storage), '内部共有ストレージ')
  assert.equal(baseName(file), 'IMG_001.jpg')

  const crumbs = breadcrumbs(sub)
  assert.deepEqual(
    crumbs.map((c) => c.label),
    ['Pixel 9', '内部共有ストレージ', 'DCIM', 'Camera']
  )
  assert.equal(crumbs[0].path, devRoot)
  assert.equal(crumbs[1].path, storage)
  assert.equal(crumbs[3].path, sub)

  assert.equal(mtpVolumeOf(file), `${storage}`.toLowerCase())
  assert.equal(volumeOf(file), mtpVolumeOf(file))
  assert.equal(sameVolume(file, storage), true)
  assert.equal(sameVolume(file, `${devRoot}\\SD カード\\photo.jpg`), false)
  assert.equal(sameVolume(file, 'C:\\temp\\a.jpg'), false)

  // transferProblem guards MTP device/storage roots
  assert.ok(transferProblem(['C:\\a.txt'], devRoot), 'cannot copy directly into device root')
  assert.equal(transferProblem(['C:\\a.txt'], storage), null, 'can copy into storage root')
  assert.ok(transferProblem([devRoot], 'C:\\dest'), 'cannot copy device root itself')
  assert.ok(transferProblem([storage], 'C:\\dest'), 'cannot move storage root itself')
})

// ---- 2. 7-Zip rc=2 error classification (sevenzip-text.ts) ----

test('7-Zip onlyRefusedSymlinks and onlyDamagedOrSymlink reject System ERROR, Open ERROR, crashes, and empty stderr', () => {
  assert.equal(onlyRefusedSymlinks(['ERROR: Cannot create symbolic link : Operation not permitted : /d/a*b']), true)
  assert.equal(onlyRefusedSymlinks(['ERROR: Cannot create symbolic link : EPERM : /d/link', 'Sub items Errors: 1']), true)

  assert.equal(onlyRefusedSymlinks([]), false)
  assert.equal(onlyRefusedSymlinks(['Sub items Errors: 1']), false)
  assert.equal(onlyRefusedSymlinks(['System ERROR:', 'No space left on device']), false)
  assert.equal(onlyRefusedSymlinks(['Open ERROR: Cannot open the file as archive']), false)
  assert.equal(onlyRefusedSymlinks(['7-Zip exited (1)']), false)
  assert.equal(onlyRefusedSymlinks(['ERROR: Cannot create symbolic link : x', 'System ERROR: Access is denied']), false)

  assert.equal(onlyDamagedOrSymlink(['ERROR: CRC Failed : docs/a.txt']), true)
  assert.equal(onlyDamagedOrSymlink(['ERROR: Cannot create symbolic link : l', 'ERROR: Data Error : docs/b.txt']), true)
  assert.equal(onlyDamagedOrSymlink(['ERROR: CRC Failed : docs/a.txt', 'System ERROR: Disk full']), false)
  assert.equal(onlyDamagedOrSymlink(['System ERROR: Disk full']), false)
  assert.equal(onlyDamagedOrSymlink([]), false)

  assert.equal(failure({ rc: 2, out: [], err: ['System ERROR: Access is denied'] }), 'Access is denied')
})

// ---- 3. Network guard (netguard.ts): ENETPATH, forgetNetworkDrive, post-deadline race ----

test('netguard: ENETPATH trips breaker immediately for both thrown errors and failed-result codes', async () => {
  const p1 = '\\\\v019-enetpath-throw\\share\\a'
  await assert.rejects(
    netCall(p1, async () => {
      throw Object.assign(new Error('network path not found'), { code: 'ENETPATH' })
    })
  )
  assert.equal(serverDown(p1), true)
  await assert.rejects(netCall(p1, async () => 'ok'), NetDownError)

  const p2 = '\\\\v019-enetpath-result\\share\\b'
  const res = await netCall(
    p2,
    async () => ({ error: 'not found', errorCode: 'ENETPATH' }),
    5000,
    (r) => (r.error ? r.errorCode || true : false)
  )
  assert.equal(res.errorCode, 'ENETPATH')
  assert.equal(serverDown(p2), true)
})

test('netguard: forgetNetworkDrive removes disconnected letter from serverOf immediately', () => {
  noteDrives([
    { path: 'C:\\', type: 3 },
    { path: 'Z:\\', type: 4 }
  ])
  assert.equal(serverOf('Z:\\folder\\a.txt'), 'Z:')
  forgetNetworkDrive('Z:\\')
  assert.equal(serverOf('Z:\\folder\\a.txt'), null)
})

test('netguard: late resolution after deadline timeout does not reset breaker back to healthy', async () => {
  const p = '\\\\v019-late-resolve\\share\\x'
  let resolveLate!: (v: string) => void
  const latePromise = new Promise<string>((r) => {
    resolveLate = r
  })
  // deadline clamps to at least 1000ms for the call itself; verify breaker stays down after late resolve
  const call = netCall(p, () => latePromise, 50)
  await assert.rejects(call, NetDownError)
  assert.equal(serverDown(p), true)

  resolveLate('too late')
  await tick(20)
  assert.equal(serverDown(p), true, 'late settlement must not overwrite breaker state after timeout')
})

// ---- 4. Journal purge/empty sync (journal.ts) ----

test('journal: forgetPurged and forgetAllTrashed mark purged/emptied trash entries gone', () => {
  clearJournal()
  const now = Date.now()
  addStep({ id: 't1', at: now, label: 'del 2', kind: 'trash', paths: ['C:\\a.txt', 'C:\\b.txt'], since: now, until: now + 50, labels: [] }, 's1')
  addStep({ id: 't2', at: now + 10, label: 'del 1', kind: 'trash', paths: ['C:\\c.txt'], since: now + 10, until: now + 60, labels: [] }, 's1')
  addStep({ id: 'm1', at: now + 20, label: 'move', kind: 'move', items: [{ from: 'C:\\x', to: 'C:\\y', overwrote: false }] }, 's1')

  // Purging one file of a 2-file trash step shrinks it; purging the second marks it 'gone'
  forgetPurged([{ path: 'C:\\a.txt', deleted: now + 10 }])
  let t1 = journalRecords().find((r) => r.id === 't1')!
  assert.equal(t1.state, 'done')
  assert.deepEqual(t1.entry.kind === 'trash' ? t1.entry.paths : [], ['C:\\b.txt'])

  forgetPurged([{ path: 'C:\\b.txt', deleted: now + 20 }])
  t1 = journalRecords().find((r) => r.id === 't1')!
  assert.equal(t1.state, 'gone')

  // Emptying bin marks remaining active trash steps 'gone', leaving move steps untouched
  forgetAllTrashed()
  const t2 = journalRecords().find((r) => r.id === 't2')!
  const m1 = journalRecords().find((r) => r.id === 'm1')!
  assert.equal(t2.state, 'gone')
  assert.equal(m1.state, 'done')
  clearJournal()
})

// ---- 5. Batch rename fixes (renamepattern.ts) ----

test('formatSeqNum handles zero and negative numbers without producing "0-1"', () => {
  assert.equal(formatSeqNum(0, 2), '00')
  assert.equal(formatSeqNum(0, 1), '0')
  assert.equal(formatSeqNum(-1, 3), '-001')
  assert.equal(formatSeqNum(-12, 2), '-12')
  assert.equal(formatSeqNum(Number.NaN, 2), '00')
})

test('numberAlike disambiguates photo groups whose companion sidecars collide', () => {
  // A.jpg + A.xmp and B.heic + B.xmp both renamed to 旅行 would collide on 旅行.xmp; C.png does not collide
  const names = ['旅行', '旅行', '旅行']
  const keys = [
    ['c:\\p\\旅行.jpg', 'c:\\p\\旅行.xmp'],
    ['c:\\p\\旅行.heic', 'c:\\p\\旅行.xmp'],
    ['c:\\p\\旅行.png']
  ]
  assert.deepEqual(
    numberAlike(names, (i) => keys[i]),
    ['旅行 (1)', '旅行 (2)', '旅行']
  )

  // Transitive chain across 3 pairs
  const chainKeys = [
    ['c:\\p\\x.jpg', 'c:\\p\\x.xmp'],
    ['c:\\p\\x.heic', 'c:\\p\\x.xmp'],
    ['c:\\p\\x.heic', 'c:\\p\\x.cr3']
  ]
  assert.deepEqual(
    numberAlike(['x', 'x', 'x'], (i) => chainKeys[i]),
    ['x (1)', 'x (2)', 'x (3)']
  )
})

// ---- 6. Malformed .ipynb validation (viewers/textual.ts) ----

test('parseNotebookJson rejects non-object / missing-cells payloads and filters malformed cells', () => {
  assert.equal(parseNotebookJson('null'), null)
  assert.equal(parseNotebookJson('"hello"'), null)
  assert.equal(parseNotebookJson('42'), null)
  assert.equal(parseNotebookJson('[]'), null)
  assert.equal(parseNotebookJson('{}'), null)
  assert.equal(parseNotebookJson('{"cells":"bad"}'), null)

  const ok = parseNotebookJson(
    JSON.stringify({
      metadata: { kernelspec: { display_name: 123 } },
      cells: [null, 'bad', [], { cell_type: 'code', source: ['print(1)', 99 as unknown as string] }]
    })
  )
  assert.ok(ok)
  assert.equal(ok.kernel, undefined)
  assert.equal(ok.cells.length, 1)
})

// ---- 7. Compare mode ignores search/flat/label tabs (comparemode.ts) ----

test('comparemode disables marks when either pane is showing search / flat / label results', () => {
  const mkEntry = (name: string): Entry => ({
    name,
    path: `C:\\d\\${name}`,
    isDir: false,
    size: 10,
    mtime: 1000,
    birthtime: 1000,
    ext: '.txt',
    hidden: false,
    system: false,
    isLink: false,
    attrs: '',
    attr: 0,
    cloud: 0
  })
  const mkPane = (entries: Entry[], search: object | null = null) => {
    let last: CompareView | null = null
    return {
      isPage: false,
      tab: { loading: false, error: null, search, entries },
      setCompare(v: CompareView | null) {
        last = v
      },
      get last() {
        return last
      }
    }
  }
  const left = mkPane([mkEntry('a.txt')], { id: 's1', query: 'a', hits: [] })
  const right = mkPane([mkEntry('a.txt')], null)
  setupCompare(() => [left as never, right as never], () => true)

  setCompare(true)
  assert.equal(left.last, null, 'search tab must not be compared')
  assert.equal(right.last, null)

  left.tab.search = null
  setCompare(true)
  assert.ok(left.last !== null, 'normal folders are compared')
  assert.ok(right.last !== null)
  setCompare(false)
})

// ---- 8. exists.ts generation guard ----

test('exists: forgetExists invalidates in-flight check so stale result does not pollute cache', async () => {
  let calls = 0
  let resolveFirst!: (v: boolean) => void
  fakeApi.fs.exists = () => {
    calls++
    if (calls === 1) {
      return new Promise<boolean>((r) => {
        resolveFirst = r
      })
    }
    return Promise.resolve(true)
  }
  const p = 'C:\\v019-exists-test'
  forgetExists()
  const first = existsCached(p)
  forgetExists()
  resolveFirst(false)
  assert.equal(await first, false)
  // Stale response from before forgetExists must NOT be cached: next call asks IPC again and gets true
  assert.equal(await existsCached(p), true)
  assert.equal(calls, 2)
})

// ---- 9. eject.ts type-aware key and non-caching on error ----

test('eject: cache key includes drive type, errors are not cached as false, and portable device gets Explorer menu', async () => {
  forgetEjectFor(['E:\\'])
  let calls = 0
  let shouldThrow = true
  fakeApi.shell.canEject = async () => {
    calls++
    if (shouldThrow) throw new Error('helper restarting')
    return true
  }
  const removable = { path: 'E:\\', label: 'USB', total: 100, free: 50, type: 2 }
  assert.equal(await probeEject([removable]), false)
  assert.equal(ejectable(removable), false)
  assert.equal(calls, 1)

  // Transient error must NOT have been cached: next probe retries and succeeds
  shouldThrow = false
  assert.equal(await probeEject([removable]), true)
  assert.equal(ejectable(removable), true)
  assert.equal(calls, 2)

  // Cached hit for same path + same type + same label
  assert.equal(await probeEject([removable]), false)
  assert.equal(calls, 2)

  // Reused drive letter with different type (5 = disc) does not hit removable cache
  const disc = { path: 'E:\\', label: 'USB', total: 100, free: 0, type: 5 }
  assert.equal(await probeEject([disc]), true)
  assert.equal(ejectable(disc), true)
  assert.equal(calls, 3)

  // Portable device is never probed for eject and offers "エクスプローラーで開く"
  const phone = { path: 'mtp:\\dev1', label: 'Pixel', total: 0, free: 0, kind: 'portable' as const }
  assert.equal(await probeEject([phone]), false)
  assert.equal(calls, 3)
  assert.equal(ejectable(phone), false)
  const menu = driveMenu(phone)
  assert.ok(menu && menu.length === 1)

  forgetEjectFor(['E:\\'])
  assert.equal(ejectable(removable), false)
})

// ---- 10. dialog.ts undoToast double-click and stale mouseleave ----

test('undoToast: action fires at most once and stale mouseleave does not dismiss newer toast', () => {
  try {
    let count = 0
    undoToast('first', () => count++, 60_000)
    const stack = document.getElementById('toasts')!
    const firstToast = stack.querySelector('.toast.undo')!
    const btn = firstToast.querySelector('button')!
    btn.click()
    btn.click()
    assert.equal(count, 1, 'undo action must only fire once')

    // Create a second toast, then fire mouseleave on the dismissed first toast
    let secondCount = 0
    undoToast('second', () => secondCount++, 60_000)
    const listeners = (firstToast as unknown as { listeners: Record<string, Array<(e: unknown) => void>> }).listeners
    for (const fn of listeners['mouseleave'] ?? []) fn({})
    assert.ok(stack.querySelector('.toast.undo'), 'second undo toast stays active')
    assert.equal(secondCount, 0)
  } finally {
    dismissUndoToast(true)
  }
})

// ---- 11. icons.ts pending cache cleanup on rejection ----

test('icons: rejected icon IPC cleans pending entry so later request retries', async () => {
  let calls = 0
  fakeApi.icon = {
    get: async () => {
      calls++
      if (calls === 1) throw new Error('ipc closed')
      return 'data:image/png;base64,AAAA'
    }
  }
  const entry: Entry = {
    name: 'v019-retry-icon.exe',
    path: 'C:\\v019-retry-icon.exe',
    isDir: false,
    size: 100,
    mtime: 12345,
    birthtime: 12345,
    ext: '.exe',
    hidden: false,
    system: false,
    isLink: false,
    attrs: '',
    attr: 0,
    cloud: 0
  }
  let url1 = ''
  iconFor(entry, 16, (u) => (url1 = u))
  await tick(10)
  assert.equal(calls, 1)
  assert.equal(url1, '')

  let url2 = ''
  iconFor(entry, 16, (u) => (url2 = u))
  await tick(10)
  assert.equal(calls, 2, 'second request retries after first failure')
  assert.equal(url2, 'data:image/png;base64,AAAA')
})
