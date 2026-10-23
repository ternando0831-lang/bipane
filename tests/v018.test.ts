import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { numberAlike, usesNumber } from '../src/renderer/src/renamepattern'

// ---- まとめて名前を変更: a name typed over the pattern, as in Explorer (2026-10-23) ----
const folderOf = (paths: string[]) => (i: number, names: string[]) => (paths[i].slice(0, paths[i].lastIndexOf('\\') + 1) + names[i]).toLowerCase()

test('the same name for several is numbered as Explorer numbers it, in the order given', () => {
  const names = ['旅行', '旅行', '旅行']
  const at = folderOf(['C:\\p\\a.jpg', 'C:\\p\\b.jpg', 'C:\\p\\c.jpg'])
  assert.deepEqual(
    numberAlike(names, (i) => at(i, names)),
    ['旅行 (1)', '旅行 (2)', '旅行 (3)']
  )
})

test('only the names that would be one are numbered: another name, another folder, another case of one are not alike', () => {
  const names = ['Trip', 'Trip', 'Other', 'trip', 'Trip']
  const paths = ['C:\\p\\1.jpg', 'C:\\p\\2.jpg', 'C:\\p\\3.jpg', 'C:\\p\\4.jpg', 'D:\\q\\5.jpg']
  const at = folderOf(paths)
  // (Windows' names are one whatever their case: Trip and trip in one folder are numbered together)
  assert.deepEqual(numberAlike(names, (i) => at(i, names)), ['Trip (1)', 'Trip (2)', 'Other', 'trip (3)', 'Trip'])
})

test('a pattern with {n} numbers its items itself; {name}, {date} and plain words do not', () => {
  assert.ok(usesNumber('{name} {n}'))
  assert.ok(usesNumber('IMG_{n}'))
  assert.ok(!usesNumber('{name}'))
  assert.ok(!usesNumber('{date:YYYYMMDD}'))
  assert.ok(!usesNumber('旅行'))
  assert.ok(!usesNumber('{n:3}'))
})
