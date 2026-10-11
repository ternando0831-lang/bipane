// The small rough edges found in daily use (2026-10-10/11): the keyboard staying with the list, where the selection
// goes after a delete and with Ctrl+Shift, menus in submenus, Quick Look over the items picked, the home page's preview,
// the address bar's case and shell: names, the history behind 戻る, and the settings window's search.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, restoreBinned, sleep, stateWith } from '../harness.mjs'

export const title = 'focus, selection after delete, submenus, Quick Look over picks, home preview, address bar, settings search'

export function setup() {
  const dir = freshFolder('data', 'roughedges')
  for (let i = 1; i <= 30; i++) writeFileSync(path.join(dir, `f${String(i).padStart(2, '0')}.txt`), `file ${i}\n`)
  mkdirSync(path.join(dir, 'sub1'))
  writeFileSync(path.join(dir, 'sub1', 'inner.txt'), 'inner\n')
  return { dir }
}

export const state = ({ dir }) => ({
  ...stateWith({ left: [dir], right: ['home:'], single: false, preview: true, prefs: { confirmTrash: 'never' } }),
  recent: [dir]
})

const M = { alt: 1, ctrl: 2, shift: 8 }
async function click(app, at, { button = 'left', modifiers = 0, count = 1 } = {}) {
  await app.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, modifiers })
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button, clickCount: count, modifiers })
}
/** The middle of an item's row — the list is virtual: rows out of sight are not there, so it is brought into sight first
 *  (by its place in the list, the files being f01… in order after the folder) */
async function rowAt(app, name) {
  const at = await app.centerOf('.pane.active .row', name)
  if (at) return at
  await app.evaluate(`(() => { const l = document.querySelector('.pane.active .list'); l.scrollTop = 0; return 1 })()`)
  await sleep(250)
  return app.centerOf('.pane.active .row', name)
}
// (rows are placed by position and kept by path: their order in the DOM is not the list's — sorted to compare)
const selected = `[...document.querySelectorAll('.pane.active .row.selected .name')].map((n) => n.textContent).sort().join(',')`
const lastCrumb = `document.querySelector('.pane.active .crumb.last')?.dataset.path ?? ''`

export default async function (app, check, { dir }) {
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length >= 20`, 15_000)
  await app.evaluate(`document.querySelector('.pane.active .list').focus(); 1`)

  // ---- B1: typed in the filter, ↓ takes the first match (it took the second) ----
  await app.key('Ctrl+E')
  await app.type('f2')
  await sleep(300)
  await app.key('ArrowDown')
  await sleep(200)
  check('B1: filter, then ↓ selects the first match', (await app.evaluate(selected)) === 'f20.txt', await app.evaluate(selected))
  await app.key('Escape') // (the list's Esc clears the filter)
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length >= 30`, 5000)

  // ---- A1: a click on a column header leaves the keyboard with the list ----
  const head = await app.centerOf('.pane.active .list-header .col-mtime')
  await click(app, head)
  await sleep(300)
  const focus = await app.evaluate(`(() => { const a = document.activeElement; return a?.classList.contains('list') && !!a.closest('.pane.active') })()`)
  check('A1: after sorting by a header, the list has the keyboard', !!focus, await app.evaluate(`document.activeElement?.className ?? ''`))
  await click(app, await app.centerOf('.pane.active .list-header .col-name'))
  await sleep(300)
  // (sorted by name again, ascending: the header's mark says which way — the rows' order in the DOM is not the list's)
  const desc = `!!document.querySelector('.pane.active .list-header .col-name.sorted.desc')`
  if (await app.evaluate(desc)) await click(app, await app.centerOf('.pane.active .list-header .col-name'))
  check('(setup) sorted by name, ascending', await app.waitFor(`!!document.querySelector('.pane.active .list-header .col-name.sorted:not(.desc)')`, 3000))

  // ---- L21: Ctrl+Shift+click adds a range to what is picked ----
  await click(app, await rowAt(app, 'f01.txt'))
  await click(app, await rowAt(app, 'f05.txt'), { modifiers: M.ctrl })
  await click(app, await rowAt(app, 'f07.txt'), { modifiers: M.ctrl | M.shift })
  await sleep(200)
  check('L21: Ctrl+Shift+click adds the range (f01 kept)', (await app.evaluate(selected)) === 'f01.txt,f05.txt,f06.txt,f07.txt', await app.evaluate(selected))

  // ---- G6: Space over several picked walks those only, and they stay picked ----
  await click(app, await rowAt(app, 'f10.txt'))
  await click(app, await rowAt(app, 'f12.txt'), { modifiers: M.ctrl }) // (the cursor on f12)
  await sleep(200)
  const picks = await app.evaluate(selected)
  await app.key(' ')
  const counter = await app.waitFor(`document.querySelector('.ql-counter')?.textContent || null`, 5000)
  await app.key('ArrowLeft')
  await sleep(300)
  const title1 = await app.evaluate(`document.querySelector('.ql-name')?.textContent ?? ''`)
  await app.key('Escape')
  await sleep(400)
  check('G6: Quick Look walks the two picked (x / 2)', picks === 'f10.txt,f12.txt' && /\/ 2$/.test(counter ?? '') && title1 === 'f10.txt', `${picks} | ${counter} | ${title1}`)
  check('G6: closed, both stay picked', (await app.evaluate(selected)) === 'f10.txt,f12.txt', await app.evaluate(selected))

  // ---- B2: a range deleted downwards: the next one is the item right after it ----
  await click(app, await rowAt(app, 'f03.txt'))
  await click(app, await rowAt(app, 'f05.txt'), { modifiers: M.shift })
  await app.key('Delete')
  await app.waitFor(`![...document.querySelectorAll('.pane.active .row .name')].some((n) => n.textContent === 'f04.txt')`, 10_000)
  await sleep(500)
  check('B2: after deleting f03–f05, f06 is picked', (await app.evaluate(selected)) === 'f06.txt', await app.evaluate(selected))

  // ---- N22: the address bar: a path typed in lower case comes out as the folder spells it ----
  await app.key('Ctrl+L')
  await sleep(200)
  await app.evaluate(`(() => { const i = document.querySelector('.pane.active .path-input'); i.value = ''; return 1 })()`)
  await app.type(path.join(dir, 'sub1').toLowerCase())
  await app.key('Enter')
  await app.waitFor(`(${lastCrumb}).toLowerCase().endsWith('sub1')`, 8000)
  check('N22: a path typed in lower case shows as it is spelled', (await app.evaluate(lastCrumb)) === path.join(dir, 'sub1'), await app.evaluate(lastCrumb))
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length === 1`, 5000)

  // ---- C3 / I2: the empty part's menu fits the window, 表示 opens beside it (sub1 has one item: room below it) ----
  const empty = await app.evaluate(`(() => { const l = document.querySelector('.pane.active .list').getBoundingClientRect(); const rows = [...document.querySelectorAll('.pane.active .row')].map((r) => r.getBoundingClientRect().bottom); const below = Math.max(l.top, ...rows) + 8; return below < l.bottom - 8 ? { x: l.left + 40, y: (below + l.bottom) / 2 } : null })()`)
  if (!empty) check('C3: an empty part of the list to right-click', false, 'none below the rows')
  else {
    await click(app, empty, { button: 'right' })
    const menu = await app.waitFor(`(() => { const m = document.querySelector('.menu'); return m ? { h: Math.round(m.getBoundingClientRect().height), wh: innerHeight } : null })()`, 3000)
    check('C3: the menu fits in the window', !!menu && menu.h < menu.wh, JSON.stringify(menu))
    await sleep(150) // (the menu takes keys from the task after it opened)
    const view = await app.centerOf('.menu .menu-item', '表示')
    if (view) {
      await app.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: view.x, y: view.y })
      const sub = await app.waitFor(`document.querySelectorAll('.menu').length >= 2`, 2000)
      check('I2: 表示 › opens its submenu on hover', !!sub)
    } else check('I2: the menu has 表示 ›', false)
    await app.key('Escape')
    await app.key('Escape')
    await sleep(300)
    const back = await app.evaluate(`!!document.activeElement?.closest('.pane.active')`)
    check('A3: the menu closed, the keyboard is back with the pane', back)
  }

  // ---- N24: shell: names in the address bar ----
  await app.key('Ctrl+L')
  await sleep(200)
  await app.evaluate(`(() => { const i = document.querySelector('.pane.active .path-input'); i.value = ''; return 1 })()`)
  await app.type('shell:windows')
  await app.key('Enter')
  const win = await app.waitFor(`(${lastCrumb}).toLowerCase() === 'c:\\\\windows' ? ${lastCrumb} : null`, 8000)
  check('N24: shell:windows opens the Windows folder', !!win, await app.evaluate(lastCrumb))

  // ---- I11: 戻る's right click lists the steps behind ----
  const backBtn = await app.centerOf('.pane.active [data-tool=back]')
  await click(app, backBtn, { button: 'right' })
  const steps = await app.waitFor(`[...document.querySelectorAll('.menu .menu-label')].map((l) => l.textContent).join('|') || null`, 3000)
  check('I11: 戻る lists where it goes back to', !!steps && steps.includes('sub1') && steps.includes('roughedges'), steps ?? '')
  // (a menu takes keys from the task after it opened — the press that opened it must not close it: a key sent within
  // a few ms of it showing went past it)
  await sleep(150)
  await app.key('Escape')
  await sleep(200)
  check('I11: one Esc closes it', (await app.evaluate(`document.querySelectorAll('.menu').length`)) === 0)

  // ---- G8: the home page: a card picked shows in the preview ----
  await app.key('Tab') // (to the other pane: the home page)
  await sleep(400)
  // (by its name: sub1's card holds "roughedges" too, in the folder it is in)
  const card = await app.evaluate(`(() => {
    const c = [...document.querySelectorAll('.pane.active .hcard')].find((x) => x.querySelector('.hcard-name')?.textContent === 'roughedges')
    if (!c) return null
    c.scrollIntoView({ block: 'nearest' })
    const b = c.getBoundingClientRect()
    return { x: b.left + Math.min(40, b.width / 2), y: b.top + b.height / 2 }
  })()`)
  if (!card) check('G8: the recent folder on the home page', false, await app.evaluate(`[...document.querySelectorAll('.pane.active .hcard .hcard-name')].map((n) => n.textContent).join('|')`))
  else {
    await click(app, card)
    const shown = await app.waitFor(`document.querySelector('#preview .pv-name')?.textContent === 'roughedges'`, 5000)
    check('G8: a home card picked shows in the preview', !!shown, await app.evaluate(`document.querySelector('#preview .pv-name')?.textContent ?? ''`))
  }

  // ---- J1 / J2: the settings window's search ----
  const s = await app.settings()
  const find = async (text) => {
    await s.evaluate(`(() => { const i = document.getElementById('s-search'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); return 1 })()`)
    await sleep(150)
    return s.evaluate(`[...document.querySelectorAll('#s-content .s-page:not([hidden]) [data-search]:not(.miss)')].filter((c) => c.offsetParent).map((c) => c.querySelector('.s-card-title')?.textContent ?? c.className).join('|')`)
  }
  const two = await find('2画面')
  check('J1: 「2画面」 finds 起動時の画面', two.includes('起動時の画面'), two)
  const both = await find('ダーク テーマ')
  check('J1: words in any order (「ダーク テーマ」)', both.includes('テーマ'), both)
  const auto = await find('自動起動')
  check('J2: 「自動起動」 finds サインイン時に起動する (with 常駐 off)', auto.includes('サインイン時に起動する'), auto)
  const key = await find('Ctrl+G')
  check('J1: a shortcut is found by its key', key.length > 0, key)
  await s.evaluate('window.close(); 1').catch(() => undefined)
  s.page.close()
  await sleep(300)
}

export async function teardown(app) {
  const n = await restoreBinned(app, path.join(process.env.TEMP ?? '', 'bipane-e2e', 'data', 'roughedges'))
  console.log(`(put back ${n} item(s) from the recycle bin)`)
}
