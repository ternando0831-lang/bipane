import { test } from 'node:test'
import assert from 'node:assert/strict'
import { archiveBase, extractDestProblem } from '@shared/archives'
import { internetZone, zoneOf } from '../src/main/zone'
import { localTarget } from '../src/renderer/src/mdlinks'
import { isShellFolder, isWinPath, shellMisreads } from '../src/main/winpaths'
import { failure } from '../src/main/sevenzip-text'
import { isLeftover, partName } from '../src/main/leftovers'

test('isLeftover: what this app leaves behind, not a person\'s own files (they are deleted for good)', () => {
  for (let i = 0; i < 20; i++) assert.ok(isLeftover(partName()), partName())
  // 0.13.0's names: "~em" + process id, time and 0–4 random characters in base 36
  assert.ok(isLeftover('~em' + (12345).toString(36) + Date.now().toString(36) + 'ab12' + '.part'))
  assert.ok(isLeftover('~em' + (4).toString(36) + Date.now().toString(36) + '.part'))
  assert.ok(isLeftover('~exploreme-Ab12xZ'))
  for (const n of ['~emma.part', '~embed.part', '~em.part', '~emails2024.part', 'x~em123456789.part', '~exploreme-ab', '~EM123456789A.part']) {
    assert.equal(isLeftover(n), false, n)
  }
})

test('7-Zip failure: an "ERROR: name : name" line is passed over, fast on a long crafted name', () => {
  assert.equal(failure({ out: [], err: ['ERROR: a.txt : a.txt', 'ERROR: Disk full'], rc: 2 }), 'Disk full')
  assert.equal(failure({ out: [], err: ['ERROR: a.txt : b.txt'], rc: 2 }), 'a.txt : b.txt')
  // (/^ERROR: (.+) : \1$/ tried every split of the line: 64 KB took 31 ms, 1 MB about 8 s)
  const name = 'x : '.repeat(100_000)
  const t0 = performance.now()
  failure({ out: [], err: ['ERROR: ' + name + 'y : ' + name + 'z'], rc: 2 })
  assert.ok(performance.now() - t0 < 200, `${(performance.now() - t0).toFixed(0)} ms`)
})

test('isWinPath: what the open / show / terminal calls take — a full path, never a URI or a relative name', () => {
  for (const p of ['C:\\', 'C:\\x\\a.txt', 'd:\\x', '\\\\srv', '\\\\srv\\share', '\\\\srv\\share\\a b\\c.exe', '\\\\?\\C:\\long\\x']) assert.ok(isWinPath(p), p)
  const bad: unknown[] = ['ms-settings:', 'search-ms:query=x', 'https://example.com/', 'file:///C:/x', 'C:x', 'x\\y', 'a.exe', '', 'C:\\a"b', 'C:\\a\nb', '\\\\', 3, null, ['C:\\x']]
  for (const p of bad) assert.equal(isWinPath(p), false, JSON.stringify(p))
  assert.ok(isShellFolder('shell:::{f874310e-b6b7-47dc-bc84-b9e6b38f5903}'))
  assert.equal(isShellFolder('shell:startup'), false)
  assert.equal(isShellFolder('shell:::{f874310e-b6b7-47dc-bc84-b9e6b38f5903} x'), false)
})

test('shellMisreads: names the shell takes for another item (it sent "x" to the bin for "x.")', () => {
  for (const p of ['C:\\d\\x.', 'C:\\d\\x ', 'C:\\d\\x. .', '\\\\srv\\s\\a.', 'C:\\d\\a*b', 'C:\\d\\a?']) assert.ok(shellMisreads(p), p)
  for (const p of ['C:\\d\\x', 'C:\\d\\x.txt', 'C:\\d\\.git', 'C:\\', 'C:\\d\\a b', '\\\\srv\\share']) assert.equal(shellMisreads(p), false, p)
})

test('localTarget: a picture loads from the document\'s own drive or share only', () => {
  const dir = 'C:\\docs\\repo'
  assert.equal(localTarget(dir, 'img/a.png', true), 'C:\\docs\\repo\\img\\a.png')
  assert.equal(localTarget(dir, '/a.png', true), 'C:\\a.png')
  assert.equal(localTarget(dir, 'C:/other/a.png', true), 'C:/other/a.png'.replace(/\//g, '\\'))
  assert.equal(localTarget(dir, 'c:\\x.png', true), 'c:\\x.png')
  for (const href of ['Z:\\x.png', 'D:/x.png', 'file:///Z:/x.png', '\\\\srv\\s\\x.png', '//srv/s/x.png', 'file://srv/s/x.png', 'ms-x:y']) {
    assert.equal(localTarget(dir, href, true), null, href)
  }
  // on a share: its own tree only, never a drive of this PC
  assert.equal(localTarget('\\\\srv\\share\\docs', 'C:\\x.png', true), null)
  assert.equal(localTarget('\\\\srv\\share\\docs', '/x.png', true), '\\\\srv\\share\\x.png')
  // a link (clicked, it only selects the file in the list) may still name another drive
  assert.equal(localTarget(dir, 'D:\\setup.exe'), 'D:\\setup.exe')
})
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('zoneOf: the stream as it is when small, the zone alone when crafted big, null without one', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bipane-zone-'))
  try {
    const small = path.join(dir, 'small.zip')
    const big = path.join(dir, 'big.zip')
    const none = path.join(dir, 'none.zip')
    for (const f of [small, big, none]) writeFileSync(f, 'PK')
    const real = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/a.zip\r\n'
    writeFileSync(small + ':Zone.Identifier', real)
    writeFileSync(big + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n' + '\r\n'.repeat(200_000))
    assert.equal(await zoneOf(small), real)
    assert.equal(await zoneOf(big), '[ZoneTransfer]\r\nZoneId=3\r\n')
    assert.equal(await zoneOf(none), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('internetZone: reads the zone as Windows does, and fast on a crafted stream', () => {
  assert.equal(internetZone('[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://example.com/\r\n'), 3)
  assert.equal(internetZone('[ZoneTransfer]\nzoneid = 4\n'), 4)
  assert.equal(internetZone('[ZoneTransfer]\r\nZoneId=2\r\n'), null)
  assert.equal(internetZone('ZoneId=3x\r\nNotZoneId=3'), null)
  // (the regex it replaces: 80 KB of line breaks took 2.5 s, 4 times as long for each doubling)
  const t0 = performance.now()
  assert.equal(internetZone('\r\n'.repeat(32_768) + ' '.repeat(1000)), null)
  assert.ok(performance.now() - t0 < 200)
})

test('archiveBase: an archive named with dots only never names "." or ".." (it extracted into the folder above)', () => {
  // "...zip" gave "..": ここに展開 → Downloads\.. (always there) → 上書き wrote the archive's tree into the home folder
  for (const name of ['...zip', '..zip', '....zip', '...7z', '...tar.gz', '.. .zip', ' .zip']) {
    const base = archiveBase(name)
    assert.ok(base !== '.' && base !== '..' && base.trim() !== '', `${name} → ${JSON.stringify(base)}`)
    assert.ok(!/[. ]$/.test(base), `${name} → ${JSON.stringify(base)} (Windows drops a trailing dot or space)`)
  }
  assert.equal(archiveBase('a..zip'), 'a')
})

test('archiveBase: ordinary names as before', () => {
  assert.equal(archiveBase('photos.tar.gz'), 'photos')
  assert.equal(archiveBase('notes.7z'), 'notes')
  assert.equal(archiveBase('.hidden.zip'), '.hidden')
  assert.equal(archiveBase('v1.2.zip'), 'v1.2')
  assert.equal(archiveBase('noext'), 'noext')
})

test('extractDestProblem: a destination with "." / ".." parts or a trailing dot or space is refused', () => {
  for (const d of ['C:\\Users\\u\\Downloads\\..', 'C:\\dl\\.', 'C:\\dl\\..\\x', '\\\\srv\\share\\..', 'C:\\dl\\a.', 'C:\\dl\\a ', 'C:/dl/../x', 'dl\\x']) {
    assert.ok(extractDestProblem(d), d)
  }
  for (const d of ['C:\\', 'C:\\dl\\photos', '\\\\srv\\share\\x', 'D:\\a.b\\c', 'C:\\dl\\.hidden']) {
    assert.equal(extractDestProblem(d), false, d)
  }
})
