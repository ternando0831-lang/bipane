import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { liftSingle } from '../src/main/filetools'
import { compareVersions, notesBetween } from '../src/renderer/src/whatsnew'

// 書庫のスマート展開: what an archive put in its new folder, brought up beside it when it is one item
function scratch(): string {
  return mkdtempSync(path.join(tmpdir(), 'bipane-lift-'))
}

test('smart extract: photos.zip holding photos\\ comes out as photos\\, not photos\\photos\\', async () => {
  const root = scratch()
  try {
    const folder = path.join(root, 'photos')
    mkdirSync(path.join(folder, 'photos', 'trip'), { recursive: true })
    writeFileSync(path.join(folder, 'photos', 'a.jpg'), 'a')
    const r = await liftSingle(folder)
    assert.deepEqual(r, { path: path.join(root, 'photos'), isDir: true })
    assert.deepEqual(readdirSync(root), ['photos'])
    assert.deepEqual(readdirSync(path.join(root, 'photos')).sort(), ['a.jpg', 'trip'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('smart extract: a lone file comes out as the file, the folder made for it goes', async () => {
  const root = scratch()
  try {
    const folder = path.join(root, 'report.pdf')
    mkdirSync(folder)
    writeFileSync(path.join(folder, 'report.pdf'), 'pdf')
    const other = path.join(root, 'notes')
    mkdirSync(other)
    writeFileSync(path.join(other, 'only.txt'), 'x')
    assert.deepEqual(await liftSingle(folder), { path: path.join(root, 'report.pdf'), isDir: false })
    assert.deepEqual(await liftSingle(other), { path: path.join(root, 'only.txt'), isDir: false })
    assert.equal(existsSync(other), false)
    assert.deepEqual(readdirSync(root).sort(), ['only.txt', 'report.pdf'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('smart extract: nothing is replaced — an item of the name beside it keeps the folder; two items stay put', async () => {
  const root = scratch()
  try {
    writeFileSync(path.join(root, 'readme.txt'), 'mine')
    const folder = path.join(root, 'pack')
    mkdirSync(folder)
    writeFileSync(path.join(folder, 'readme.txt'), 'theirs')
    assert.deepEqual(await liftSingle(folder), { path: folder, isDir: true })
    assert.deepEqual(readdirSync(folder), ['readme.txt'])
    const two = path.join(root, 'two')
    mkdirSync(two)
    writeFileSync(path.join(two, 'a'), '1')
    writeFileSync(path.join(two, 'b'), '2')
    assert.deepEqual(await liftSingle(two), { path: two, isDir: true })
    assert.deepEqual(readdirSync(two).sort(), ['a', 'b'])
    const empty = path.join(root, 'empty')
    mkdirSync(empty)
    assert.deepEqual(await liftSingle(empty), { path: empty, isDir: true })
    assert.equal(existsSync(empty), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('smart extract: the watches are let go of around the moves (the caller is told which folder)', async () => {
  const root = scratch()
  try {
    const folder = path.join(root, 'x')
    mkdirSync(path.join(folder, 'y'), { recursive: true })
    const seen: string[][] = []
    const r = await liftSingle(folder, async (paths, fn) => {
      seen.push(paths)
      return fn()
    })
    assert.deepEqual(seen, [[folder]])
    assert.equal(r.path, path.join(root, 'y'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// 新しい点: offered for the versions after the one last seen, up to this one
test('whats new: versions compare by their numbers, and the notes come for the versions in between', () => {
  assert.equal(compareVersions('0.12.0', '0.11.2'), 1)
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1)
  assert.equal(compareVersions('1.0', '1.0.0'), 0)
  assert.deepEqual(
    notesBetween('0.11.0', '0.12.0').map((n) => n.version),
    ['0.12.0']
  )
  assert.deepEqual(notesBetween('0.12.0', '0.12.0'), [])
  // (a build of 0.11 running with notes for 0.12 already written: nothing yet)
  assert.deepEqual(notesBetween('0.10.2', '0.11.0'), [])
})
