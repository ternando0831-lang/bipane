import { test } from 'node:test'
import assert from 'node:assert/strict'
import { archiveBase, extractDestProblem } from '@shared/archives'
import { internetZone, zoneOf } from '../src/main/zone'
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
