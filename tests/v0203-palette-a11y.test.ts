import './fake-page'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '@shared/i18n'
import { openPalette } from '../src/renderer/src/palette'

type El = {
  children: El[]
  getAttribute(n: string): string | null
  setAttribute(n: string, v: string): void
  id: string
  value: string
  addEventListener(t: string, f: (e: unknown) => void): void
}

test('palette empty query: role=group wrappers, aria-labels, sequential option ids', () => {
  setLang('ja')
  const items = [
    { id: 'tab:a', label: 'A', run: () => {} },
    { id: 'tab:b', label: 'B', run: () => {} },
    { id: 'recent:c', label: 'C', run: () => {} },
    { id: 'cmd:x', label: 'X', run: () => {} },
    { id: 'cmd:y', label: 'Y', run: () => {} },
    { id: 'cmd:z', label: 'Z', run: () => {} }
  ]
  openPalette({ items: () => items, pathItem: () => null } as never, '')
  const doc = (globalThis as any).document as any
  const list = doc.getElementById('pal-list') as El
  const groups = list.children.filter((c) => c.getAttribute('role') === 'group')
  assert.deepEqual(groups.map((g) => g.getAttribute('aria-label')), ['タブ', 'ピン留めと最近のフォルダー', 'コマンド'])
  assert.equal(groups.length, 3)
  assert.equal(groups[0].children.filter((c) => c.getAttribute('role') === 'option').length, 2)
  assert.equal(groups[1].children.filter((c) => c.getAttribute('role') === 'option').length, 1)
  assert.equal(groups[2].children.filter((c) => c.getAttribute('role') === 'option').length, 3)
  // fake-page's selector handles class/id/tag; walk children for options instead
  const walk = (n: El): El[] => n.children.flatMap((c) => [c, ...walk(c)])
  const options = walk(list).filter((c) => c.getAttribute('role') === 'option')
  assert.equal(options.length, 6)
  assert.deepEqual(options.map((o) => o.id), options.map((_, i) => `pal-opt-${i}`))
  // typing switches to the flat search list: no groups, options directly under the listbox
  const input = doc.querySelector('.pal-input') as El & { dispatch(t: string, e?: unknown): void }
  input.value = 'x'
  input.dispatch('input')
  assert.equal(list.children.filter((c) => c.getAttribute('role') === 'group').length, 0)
  assert.ok(walk(list).filter((c) => c.getAttribute('role') === 'option').length > 0)
})
