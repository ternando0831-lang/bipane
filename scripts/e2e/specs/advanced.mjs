// 高度な設定 (0.14): the page, a number changed there reaching the main window (the tabs' width) and the main process
// (its saved file), a reset to the default, 「動きを減らす」, and the skip list.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'advanced settings: page, numbers to both processes, reset'

export function setup() {
  return { dir: freshFolder('data', 'advanced') }
}
export const state = ({ dir }) => stateWith({ left: [dir] })

/** a number box on the page by its card title's text: set, then committed as a user would (change) */
const setNumber = (title, value) => `(() => {
  const card = [...document.querySelectorAll('.s-card')].find((c) => c.querySelector('.s-card-title')?.textContent === ${JSON.stringify(title)})
  const input = card?.querySelector('input[type=number]')
  if (!input) return 'no box'
  input.value = ${JSON.stringify(String(value))}
  input.dispatchEvent(new Event('change'))
  return input.value
})()`

export default async function (app, check) {
  const s = await app.settings('advanced')
  const shown = await s.waitFor(`(() => { const p = [...document.querySelectorAll('.s-page')].find((x) => !x.hidden); return p && p.dataset.id === 'advanced' ? p.querySelectorAll('.s-card').length : 0 })()`, 5000)
  check('the Advanced page opens with its cards', shown >= 20, `${shown} cards`)
  const groups = await s.evaluate(`[...document.querySelectorAll('.s-page[data-id=advanced] .s-group')].map((g) => g.textContent).join(' / ')`)
  check('…in its groups', groups.includes('ネットワーク') && groups.includes('設定の管理'), groups)

  // a number: the page clamps it to its range and step, the main window takes it at once
  const typed = await s.evaluate(setNumber('タブの幅', 333))
  check('the box puts the value on its step', typed === '330', typed)
  const tabMax = await app.waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--tab-max') === '330px' && document.querySelector('.tab').getBoundingClientRect().width`, 5000)
  check('the main window: the tabs are 330 px wide now', !!tabMax && Math.abs(tabMax - 330) < 2, String(tabMax))
  const reset = await s.waitFor(`(() => { const c = [...document.querySelectorAll('.s-card')].find((c) => c.querySelector('.s-card-title')?.textContent === 'タブの幅'); const b = c?.querySelector('.s-num-reset'); return b && !b.hidden ? 'shown' : '' })()`, 3000)
  check('a changed value gets its reset button', reset === 'shown')

  // the main process gets its share, and keeps it for the next start (the helper's worker count)
  await s.evaluate(setNumber('サムネイルを同時に作る数', 4))
  await s.evaluate(setNumber('一覧の応答を待つ時間', 120))
  const file = path.join(app.profile, 'tuning.json')
  let saved = null
  for (let i = 0; i < 30 && !saved; i++) {
    await sleep(200)
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'))
      if (j.thumbWorkers === 4 && j.netListMs === 120000) saved = j
    } catch {}
  }
  check('the main process saved its share (tuning.json)', !!saved, existsSync(file) ? readFileSync(file, 'utf8').slice(0, 160) : 'no file')

  // reset to the default from its button
  await s.evaluate(`[...document.querySelectorAll('.s-card')].find((c) => c.querySelector('.s-card-title')?.textContent === 'タブの幅').querySelector('.s-num-reset').click(); 1`)
  const back = await app.waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--tab-max') === '240px'`, 5000)
  check('reset: the tabs are 240 px again', !!back)

  // 動きを減らす
  await s.evaluate(`[...document.querySelectorAll('.s-card')].find((c) => c.querySelector('.s-card-title')?.textContent === 'このアプリだけ動きを減らす').querySelector('input').click(); 1`)
  const reduced = await app.waitFor(`document.documentElement.classList.contains('reduce-motion')`, 5000)
  check('reduce motion: the class is on the page', !!reduced)

  // the skip list: names only, Windows' own always
  await s.evaluate(`(() => { const i = document.querySelector('.s-skip-input'); i.value = 'node_modules, build, C:\\\\x, *.tmp'; i.dispatchEvent(new Event('change')); return 1 })()`)
  const skip = await s.waitFor(`document.querySelector('.s-skip-input').value === 'node_modules, build' && 'ok'`, 3000)
  check('the skip list keeps names only', skip === 'ok')

  // the search finds the box by its words
  await s.evaluate(`(() => { const i = document.getElementById('s-search'); i.value = 'パスワード'; i.dispatchEvent(new Event('input')); return 1 })()`)
  const hit = await s.waitFor(`[...document.querySelectorAll('.s-page[data-id=advanced] .s-card')].filter((c) => !c.classList.contains('miss')).map((c) => c.querySelector('.s-card-title').textContent).join('|')`, 3000)
  check('the settings search finds an advanced card', String(hit).includes('書庫のパスワードを覚えておく時間'), hit)
  s.page.close()
}
