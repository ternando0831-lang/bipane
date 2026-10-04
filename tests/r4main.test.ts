import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Gate, NetDownError, netCall } from '../src/main/netguard'

const within = <T>(p: Promise<T>, ms: number): Promise<T | 'still waiting'> =>
  Promise.race([p, new Promise<'still waiting'>((r) => setTimeout(() => r('still waiting'), ms))])

test('netguard Gate: a wait with a limit gives up and leaves the line; the next place goes to the one behind it', async () => {
  const g = new Gate(1)
  assert.equal(await g.enter(), true)
  const late = g.enter(30)
  const behind = g.enter()
  assert.equal(await late, false)
  g.leave()
  assert.equal(await within(behind, 500), true)
})

test('netguard: a call waiting its turn behind calls to a silent server gets "no answer" by its own deadline', async () => {
  const never = (): Promise<never> => new Promise(() => undefined)
  const p = '\\\\r4-silent\\share\\x'
  void netCall(p, never, 200).catch(() => undefined)
  void netCall(p, never, 200).catch(() => undefined)
  const t0 = Date.now()
  const third = netCall(p, async () => 'answered', 200).then(
    (v) => v,
    (e: unknown) => e
  )
  const r = await within(third, 3000)
  assert.ok(r instanceof NetDownError, String(r))
  assert.ok(Date.now() - t0 < 1500)
})

test('filter: the conditions it could not read are told (they were looked for as names)', async () => {
  const { unreadableConditions } = await import('../src/renderer/src/filter')
  assert.deepEqual(unreadableConditions('size:大きい report date:昨日の朝'), ['size:大きい', 'date:昨日の朝'])
  assert.deepEqual(unreadableConditions('size:>10MB ext:jpg label:赤 kind:画像 date:今日'), [])
  assert.deepEqual(unreadableConditions('label:むらさき色 plain:text'), ['label:むらさき色'])
})
