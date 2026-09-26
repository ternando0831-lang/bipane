import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Entry } from '@shared/types'
import { fold, nameMatcher, setFoldKana, wildMatch } from '@shared/textmatch'
import { compileFilter } from '../src/renderer/src/filter'
import { isNetworkPath, noteDrives } from '../src/renderer/src/exists'
import { Breaker, Gate, NetDownError, netCall, serverOf, serverDown } from '../src/main/netguard'

const entry = (name: string): Entry =>
  ({ name, path: 'C:\\x\\' + name, isDir: false, isLink: false, hidden: false, system: false, size: 0, mtime: 0, birthtime: 0, ext: '', attrs: '', attr: 0, cloud: 0 }) as Entry

test('fold: hiragana = katakana, full = half width, case — only when on', () => {
  assert.equal(fold('ﾌｧｲﾙ'), fold('ファイル'))
  assert.equal(fold('ファイル'), fold('ふぁいる'))
  assert.equal(fold('ＡＢＣ１２３'), 'abc123')
  assert.equal(fold('ヴァイオリン'), 'ゔぁいおりん')
  assert.equal(fold('ラーメン'), 'らーめん', 'the long vowel mark stays')
  assert.equal(fold('Plain ASCII.TXT'), 'plain ascii.txt')
  assert.equal(fold('ファイル', false), 'ファイル', 'off: only the case')
  assert.equal(fold('ＡＢＣ', false), 'ａｂｃ')
})

test('nameMatcher: part of a name, or the whole with * ?; folded', () => {
  assert.ok(nameMatcher('ふぁいる')('新しいﾌｧｲﾙ.txt'))
  assert.ok(nameMatcher('*.JPG')('写真.jpg'))
  assert.ok(!nameMatcher('*.jpg')('写真.jpeg'))
  assert.ok(nameMatcher('IMG_????.*')('img_0001.cr3'))
  assert.ok(!nameMatcher('ファイル', false)('ﾌｧｲﾙ.txt'), 'off: katakana widths differ')
  assert.ok(!nameMatcher('  ')('anything'), 'nothing typed matches nothing')
})

test('the search through subfolders: a crafted wildcard stays fast (it froze the main process before)', () => {
  // search.ts turned * into .* in a RegExp: this took minutes against a long name of a's
  const match = nameMatcher('*a*a*a*a*a*a*a*a*b')
  const name = 'a'.repeat(200)
  const t0 = performance.now()
  assert.equal(match(name), false)
  const ms = performance.now() - t0
  assert.ok(ms < 200, `${ms.toFixed(0)} ms`)
  assert.ok(wildMatch(Array.from('*b'), Array.from('aab')))
})

test('the filter box: kana and width fold, and the setting turns it off', () => {
  const files = [entry('ﾌｧｲﾙ一覧.txt'), entry('ファイル.txt'), entry('ふぁいる.md'), entry('other.txt')]
  const m = compileFilter('ファイル')!
  assert.deepEqual(
    files.filter(m).map((e) => e.name),
    ['ﾌｧｲﾙ一覧.txt', 'ファイル.txt', 'ふぁいる.md']
  )
  assert.deepEqual(files.filter(compileFilter('*.MD')!).map((e) => e.name), ['ふぁいる.md'])
  setFoldKana(false)
  try {
    assert.deepEqual(files.filter(compileFilter('ファイル')!).map((e) => e.name), ['ファイル.txt'])
  } finally {
    setFoldKana(true)
  }
  assert.equal(files.filter(compileFilter('ファイル')!).length, 3, 'the cached names follow the setting back')
})

test('mapped network drives count as network paths once the drive list says so', () => {
  noteDrives([])
  assert.ok(isNetworkPath('\\\\nas\\photos'))
  assert.ok(!isNetworkPath('Z:\\photos'))
  noteDrives([
    { path: 'C:\\', label: '', total: 0, free: 0, type: 3 },
    { path: 'Z:\\', label: '', total: 0, free: 0, type: 4 }
  ])
  assert.ok(isNetworkPath('z:\\photos'))
  assert.ok(!isNetworkPath('C:\\Users'))
  assert.ok(!isNetworkPath('\\\\?\\C:\\a very\\long path'), 'a long local path is this PC')
  assert.ok(isNetworkPath('\\\\?\\UNC\\nas\\share'))
  assert.ok(isNetworkPath('\\\\?\\Z:\\photos'), 'a long path on a mapped drive')
  assert.ok(!isNetworkPath('\\\\.\\pipe\\x'))
  noteDrives([])
})

test('netguard serverOf: UNC, long UNC, mapped drives; not this PC', () => {
  const net = (d: string): boolean => d === 'Z:'
  assert.equal(serverOf('\\\\NAS\\share\\a.txt', net), '\\\\nas')
  assert.equal(serverOf('\\\\?\\UNC\\nas\\share\\x', net), '\\\\nas')
  assert.equal(serverOf('//nas/share', net), '\\\\nas')
  assert.equal(serverOf('\\\\nas', net), '\\\\nas')
  assert.equal(serverOf('z:\\x', net), 'Z:')
  assert.equal(serverOf('C:\\x', net), null)
  assert.equal(serverOf('\\\\?\\C:\\very\\long', net), null)
  assert.equal(serverOf('\\\\.\\pipe\\x', net), null)
})

test('netguard Breaker: left alone after no answer, then one call tries again', () => {
  const b = new Breaker(1000)
  assert.equal(b.allow(0), 'go')
  b.noAnswer(100)
  assert.equal(b.allow(500), 'no')
  assert.equal(b.allow(1100), 'probe')
  assert.equal(b.allow(1100), 'no', 'one probe at a time')
  b.answered()
  assert.equal(b.allow(1200), 'go')
  b.noAnswer(2000)
  assert.equal(b.allow(3000), 'probe')
  b.noAnswer(3000)
  assert.equal(b.allow(3500), 'no', 'a probe that got no answer starts the wait again')
})

test('netguard Gate: at most n inside, the rest in turn', async () => {
  const g = new Gate(2)
  const order: number[] = []
  await g.enter()
  await g.enter()
  const third = g.enter().then(() => order.push(3))
  const fourth = g.enter().then(() => order.push(4))
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(order, [])
  g.leave()
  await third
  g.leave()
  await fourth
  assert.deepEqual(order, [3, 4])
  assert.equal(g.busy, 2)
})

test('netguard netCall: local calls just run; a server past its deadline is left alone', async () => {
  assert.equal(await netCall('C:\\x', async () => 42, 10), 42)
  const hang = (): Promise<never> => new Promise(() => undefined)
  await assert.rejects(netCall('\\\\guard-test\\share', hang, 30), NetDownError)
  assert.ok(serverDown('\\\\guard-test\\other'))
  const t0 = Date.now()
  await assert.rejects(netCall('\\\\guard-test\\share\\file', async () => 1, 5000), NetDownError)
  assert.ok(Date.now() - t0 < 50, 'refused at once while it is left alone')
  // another server is not held up by that one
  assert.equal(await netCall('\\\\guard-other\\share', async () => 'ok', 1000), 'ok')
})

test('netguard netCall: a fast "cannot reach" is no answer too; a fast UNKNOWN (a share name typo) is not', async () => {
  const fail = (code: string) => async (): Promise<never> => {
    throw Object.assign(new Error(code), { code })
  }
  await assert.rejects(netCall('\\\\refusing\\share', fail('ECONNREFUSED'), 1000))
  assert.ok(serverDown('\\\\refusing\\share'), 'refused at once: left alone')
  await assert.rejects(netCall('\\\\typo-server\\shre', fail('UNKNOWN'), 1000))
  assert.ok(!serverDown('\\\\typo-server\\share'), 'the right share on the same server is still asked')
  await assert.rejects(netCall('\\\\answering\\share\\missing.txt', fail('ENOENT'), 1000))
  assert.ok(!serverDown('\\\\answering\\share'))
})
