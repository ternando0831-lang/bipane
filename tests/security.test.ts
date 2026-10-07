import { test } from 'node:test'
import assert from 'node:assert/strict'
import { archiveBase, extractDestProblem } from '@shared/archives'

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
