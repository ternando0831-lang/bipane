import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { probeItem, type ProbeItem } from '../src/main/probe'

const item = (path: string, size: number, encrypted: boolean, block?: number, isDir = false): ProbeItem => ({
  path,
  isDir,
  size,
  encrypted,
  ...(block !== undefined ? { block } : {})
})

test('probeItem: nothing to try when no file needs a password (folders and empty files do not count)', () => {
  assert.equal(probeItem([]), undefined)
  assert.equal(probeItem([item('a.txt', 10, false), item('b.txt', 20, false)]), undefined)
  assert.equal(probeItem([item('d', 0, true, undefined, true), item('empty.txt', 0, true)]), undefined)
})

test('probeItem: without solid blocks, the first encrypted file', () => {
  const items = [item('plain.txt', 5, false), item('big.bin', 900, true), item('small.txt', 3, true)]
  assert.equal(probeItem(items)?.path, 'big.bin')
})

test('probeItem: in a solid 7z, the smallest file a block starts with (not one in the middle of a block)', () => {
  const items = [
    item('a/1.bin', 800, true, 0),
    item('a/2.txt', 1, true, 0), // in the middle of block 0: everything before it would be decoded first
    item('b/1.txt', 50, true, 1),
    item('b/2.txt', 2, true, 1),
    item('c/1.txt', 70, true, 2)
  ]
  assert.equal(probeItem(items)?.path, 'b/1.txt')
})

test('probeItem: a block that starts with a file needing no password does not count; ties keep the first', () => {
  const items = [
    item('x/plain.txt', 1, false, 0),
    item('x/secret.txt', 1, true, 0),
    item('y/a.txt', 40, true, 1),
    item('z/b.txt', 40, true, 2)
  ]
  assert.equal(probeItem(items)?.path, 'y/a.txt')
})

test('probeItem: encrypted files only in the middle of blocks → the first of them', () => {
  const items = [item('p/open.txt', 9, false, 0), item('p/locked.txt', 30, true, 0), item('q/open.txt', 9, false, 1), item('q/locked.txt', 4, true, 1)]
  assert.equal(probeItem(items)?.path, 'p/locked.txt')
})
