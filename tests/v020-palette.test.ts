import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '@shared/i18n'
import { emptyQuerySections, type PaletteItem } from '../src/renderer/src/palette'

const it = (id: string, disabled = false): PaletteItem => ({ id, label: id, run: () => {} , disabled })

test('palette empty query: sections, order, cap, disabled excluded', () => {
  setLang('ja')
  const all: PaletteItem[] = [
    it('cmd:1'), it('cmd:2', true), it('cmd:3'), it('tab:a'), it('tab:b'),
    it('pin:c'), it('recent:d'), it('drive:g:'), it('ws:w')
  ]
  const sections = emptyQuerySections(all, [])
  assert.deepEqual(sections.map((s) => s.heading), ['タブ', 'ピン留めと最近のフォルダー', 'コマンド'])
  assert.equal(sections[0].items.length, 2)
  assert.equal(sections[1].items.length, 3)
  assert.equal(sections[2].items.length, 3)
  assert.ok(sections.every((s) => s.items.every((x) => !x.disabled)))

  const many = Array.from({ length: 30 }, (_, i) => it('cmd:' + i))
  const capped = emptyQuerySections(many, ['cmd:25', 'cmd:2'])
  assert.equal(capped.length, 1)
  assert.equal(capped[0].items.length, 12)
  assert.equal(capped[0].items[0].id, 'cmd:25')
})
