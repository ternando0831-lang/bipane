import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathMapper } from '../src/renderer/src/format'
import { archiveBase, safeName } from '@shared/archives'

test('pathMapper: a rotation maps every path to where its own item went, not along the chain', () => {
  const map = pathMapper([
    { from: 'C:\\a\\01.jpg', to: 'C:\\a\\02.jpg' },
    { from: 'C:\\a\\02.jpg', to: 'C:\\a\\03.jpg' },
    { from: 'C:\\a\\03.jpg', to: 'C:\\a\\04.jpg' }
  ])
  assert.equal(map('C:\\a\\01.jpg'), 'C:\\a\\02.jpg')
  assert.equal(map('C:\\a\\02.jpg'), 'C:\\a\\03.jpg')
  assert.equal(map('C:\\a\\03.jpg'), 'C:\\a\\04.jpg')
})

test('pathMapper: a swap trades the two', () => {
  const map = pathMapper([
    { from: 'D:\\x\\a', to: 'D:\\x\\b' },
    { from: 'D:\\x\\b', to: 'D:\\x\\a' }
  ])
  assert.equal(map('D:\\x\\a'), 'D:\\x\\b')
  assert.equal(map('D:\\x\\b'), 'D:\\x\\a')
})

test('pathMapper: what is inside a moved folder follows it; the deepest pair wins; case does not matter', () => {
  const map = pathMapper([
    { from: 'C:\\Photos', to: 'E:\\Archive\\Photos' },
    { from: 'C:\\Photos\\2024', to: 'E:\\2024' }
  ])
  assert.equal(map('c:\\photos\\trip\\a.jpg'), 'E:\\Archive\\Photos\\trip\\a.jpg')
  assert.equal(map('C:\\Photos\\2024\\b.jpg'), 'E:\\2024\\b.jpg')
  assert.equal(map('C:\\Photos2\\c.jpg'), 'C:\\Photos2\\c.jpg', 'a folder whose name only starts the same is not inside')
  assert.equal(map('home:'), 'home:')
})

test('safeName: names Windows cannot hold, and long runs of dots are quick', () => {
  assert.equal(safeName('a:b?.txt'), 'a_b_.txt')
  assert.equal(safeName('dir\\evil'), 'dir_evil')
  assert.equal(safeName('name. . '), 'name')
  assert.equal(safeName('...'), '_')
  assert.equal(safeName('CON.txt'), '_CON.txt')
  assert.equal(safeName('ok.txt'), 'ok.txt')
  const t0 = performance.now()
  safeName('.'.repeat(60_000) + 'a')
  safeName(' '.repeat(60_000) + 'a')
  assert.ok(performance.now() - t0 < 200, 'a 60 KB run of dots must not take long')
})

test('archiveBase: the folder an archive extracts into', () => {
  assert.equal(archiveBase('photos.tar.gz'), 'photos')
  assert.equal(archiveBase('notes.7z'), 'notes')
  assert.equal(archiveBase('noext'), 'noext')
})
