import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { QaPin } from '@shared/types'
import { keepWhenUnshared, missingFromQa, pinKey, pinsFromQa, samePins, type Pin } from '../src/renderer/src/qapins'
import { loginArgs } from '../src/main/loginargs'

const qa = (path: string, name = '', fs = true): QaPin => ({ path, name, fs })

test('pinKey: case, slashes and a trailing backslash make no other folder; a drive root stays one', () => {
  assert.equal(pinKey('C:\\Users\\Teru\\'), 'c:\\users\\teru')
  assert.equal(pinKey('c:/users/teru'), 'c:\\users\\teru')
  assert.equal(pinKey('C:\\'), 'c:\\')
  assert.equal(pinKey('C:'), 'c:\\')
  assert.equal(pinKey('c:/'), 'c:\\')
  assert.equal(pinKey('\\\\srv\\share\\'), '\\\\srv\\share')
  assert.notEqual(pinKey('C:\\a'), pinKey('C:\\ab'))
})

test('pinsFromQa: folders on a disk in Explorer order and names; the Recycle Bin and a library left out', () => {
  const list = [
    qa('C:\\Users\\t\\OneDrive\\デスクトップ', 'デスクトップ'),
    qa('C:\\Users\\t\\Downloads', 'ダウンロード'),
    qa('::{645FF040-5081-101B-9F08-00AA002F954E}', 'ごみ箱', false),
    qa('::{031E4825-7B94-4dc3-B131-E946B44C8DD5}\\Documents.library-ms', 'ドキュメント', false),
    qa('\\\\nas\\photos', 'photos')
  ]
  assert.deepEqual(pinsFromQa(list, 100), [
    { path: 'C:\\Users\\t\\OneDrive\\デスクトップ', name: 'デスクトップ' },
    { path: 'C:\\Users\\t\\Downloads', name: 'ダウンロード' },
    { path: '\\\\nas\\photos', name: 'photos' }
  ])
})

test('pinsFromQa: each folder once (case, trailing backslash), a missing name from the path, at most max', () => {
  const list = [qa('C:\\Work', 'Work'), qa('c:\\work\\', 'work'), qa('D:\\', ''), qa('C:\\Projects\\', '  '), qa('C:\\x', 'x'), qa('C:\\y', 'y')]
  const out = pinsFromQa(list, 4)
  assert.deepEqual(
    out.map((p) => [p.path, p.name]),
    [
      ['C:\\Work', 'Work'],
      ['D:\\', 'D:'],
      ['C:\\Projects\\', 'Projects'],
      ['C:\\x', 'x']
    ]
  )
})

test('samePins: order, path and name all count', () => {
  const a: Pin[] = [
    { path: 'C:\\a', name: 'a' },
    { path: 'C:\\b', name: 'b' }
  ]
  assert.ok(samePins(a, a.map((p) => ({ ...p }))))
  assert.ok(!samePins(a, [a[1], a[0]]))
  assert.ok(!samePins(a, [a[0], { path: 'C:\\b', name: 'B' }]))
  assert.ok(!samePins(a, [a[0]]))
})

test('missingFromQa: what Quick Access lacks, in Explore Me order, each once, whatever the case', () => {
  const local: Pin[] = [
    { path: 'C:\\Users\\t\\Downloads', name: 'Downloads' },
    { path: 'D:\\Photos', name: '写真' },
    { path: 'd:\\photos\\', name: 'dup' },
    { path: 'C:\\Work', name: 'Work' }
  ]
  const have = [qa('c:\\users\\t\\downloads', 'ダウンロード'), qa('::{645FF040-5081-101B-9F08-00AA002F954E}', 'ごみ箱', false)]
  assert.deepEqual(
    missingFromQa(local, have).map((p) => p.path),
    ['D:\\Photos', 'C:\\Work']
  )
  assert.deepEqual(missingFromQa([], have), [])
})

test('keepWhenUnshared: the standard places go (the sidebar shows them anyway), the rest stay in order', () => {
  const pins: Pin[] = [
    { path: 'C:\\Users\\t\\OneDrive\\デスクトップ', name: 'デスクトップ' },
    { path: 'C:\\Work', name: 'Work' },
    { path: 'C:\\Users\\t\\Downloads\\', name: 'ダウンロード' },
    { path: 'D:\\Photos', name: '写真' }
  ]
  const places = ['C:\\Users\\t\\OneDrive\\デスクトップ', 'c:\\users\\t\\downloads', 'C:\\Users\\t\\Music']
  assert.deepEqual(
    keepWhenUnshared(pins, places).map((p) => p.name),
    ['Work', '写真']
  )
})

test('loginArgs: hidden start; a development run names the app folder; a profile of its own goes along; nothing quoted (Electron does)', () => {
  assert.deepEqual(loginArgs({ packaged: true, appPath: 'C:\\x\\resources\\app.asar', profile: null }), ['--background'])
  assert.deepEqual(loginArgs({ packaged: false, appPath: 'C:\\dev\\Explore me', profile: null }), ['C:\\dev\\Explore me', '--background'])
  assert.deepEqual(loginArgs({ packaged: true, appPath: '', profile: 'C:\\Users\\Te Ru\\p' }), ['--user-data-dir=C:\\Users\\Te Ru\\p', '--background'])
})
