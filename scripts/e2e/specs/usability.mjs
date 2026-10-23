// 使用感の改善 (2026-10-23, the user's choice: the keyboard's place, the rubber band in the icon views, mix-ups and dead
// ends, and the small ones). The heavier ones were seen to go wrong on the version before (the review's findings
// reproduced first, with a probe of their own), here they must not:
//   ⟳ in the other pane takes the keyboard along; Tab from the search box goes to the list; Quick Look closed by a click
//   outside it and a tab's menu closed with Esc leave the keyboard on the list; the wheel over the column header scrolls
//   the list; a tab switches on the press; a right drag let go elsewhere brings no menu; in 大アイコン a drag from beside
//   a picture draws the rectangle and a click there picks the item; まとめて名前を変更 numbers a name typed over the
//   pattern; パターンで選択 that matches nothing keeps the selection; a folder's total marks itself stale after a delete in
//   it; the recycle bin page selects the item after one put back, Esc clears its search words, Ctrl+PgDn stays in it;
//   a press on the home page's empty part lets go of the card.
// The DevTools protocol's mouse and keys only (nothing reaches another window); no clipboard. Only this spec's files go
// to the recycle bin, and they come back out at the end (restoreBinned).
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, restoreBinned, sleep, stateWith } from '../harness.mjs'

export const title = 'usability: the keyboard, the rubber band, mix-ups, the small ones'
export const env = { EXPLOREME_TRASH_DRYRUN: '1' }

const FILES = Array.from({ length: 40 }, (_, i) => `a${String(i + 1).padStart(2, '0')}.txt`)
const BINNED = Array.from({ length: 4 }, (_, i) => `bipane-e2e-use-${i + 1}.txt`)
let binFolder = ''
let sized = ''
let live = null

export function setup() {
  const dir = freshFolder('data', 'usability')
  for (const d of ['sub1', 'sub2']) mkdirSync(path.join(dir, d))
  for (const f of FILES) writeFileSync(path.join(dir, f), 'Bipane E2E: ' + f)
  sized = path.join(dir, 'sized')
  mkdirSync(sized)
  for (const f of ['b1.bin', 'b2.bin']) writeFileSync(path.join(sized, f), Buffer.alloc(200_000, 7))
  binFolder = freshFolder('data', 'usability-bin')
  for (const n of BINNED) writeFileSync(path.join(binFolder, n), 'Bipane E2E: ' + n)
  return { dir }
}

// two panes: the test folder on the left, its folder `sized` on the right (a delete there makes the left's total stale)
export const state = ({ dir }) => stateWith({ left: [dir], right: [path.join(dir, 'sized')], single: false, prefs: { confirmTrash: 'never' } })

const mouse = (app, type, x, y, more = {}) =>
  app.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more })
async function click(app, at, modifiers = 0, button = 'left') {
  const buttons = button === 'right' ? 2 : 1
  await mouse(app, 'mousePressed', at.x, at.y, { modifiers, button, buttons })
  await mouse(app, 'mouseReleased', at.x, at.y, { modifiers, button, buttons: 0 })
}
async function drag(app, a, b, { button = 'left' } = {}) {
  const buttons = button === 'right' ? 2 : 1
  await mouse(app, 'mousePressed', a.x, a.y, { button, buttons })
  for (let k = 1; k <= 6; k++) {
    await mouse(app, 'mouseMoved', Math.round(a.x + ((b.x - a.x) * k) / 6), Math.round(a.y + ((b.y - a.y) * k) / 6), { button, buttons })
    await sleep(30)
  }
  await mouse(app, 'mouseReleased', b.x, b.y, { button, buttons: 0 })
}
const centre = (selector, text = '') =>
  `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetParent && (${JSON.stringify(text)} === '' || x.textContent.includes(${JSON.stringify(text)}))); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()`
/** the middle of the name of the row named `name` in pane `n` (0 left, 1 right; 'active'), scrolled into view */
const rowIn = (n, name) =>
  `(() => { const p = ${n === 'active' ? `document.querySelector('.pane.active')` : `document.querySelectorAll('.pane')[${n}]`}; const r = [...p.querySelectorAll(':scope > .list .row')].find((x) => x.querySelector('.name')?.textContent === ${JSON.stringify(name)}); const e = r?.querySelector('.name'); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + Math.min(15, b.width / 2)), y: Math.round(b.top + b.height / 2) } })()`
const where = `(() => { const panes = [...document.querySelectorAll('.pane')]; const a = document.activeElement; return { active: panes.indexOf(document.querySelector('.pane.active')), focusPane: panes.indexOf(a?.closest?.('.pane')), focus: a === document.body ? 'body' : (a?.className || a?.tagName || '') } })()`
const onList = `document.activeElement === document.querySelector('.pane.active > .list')`
const selCount = `(() => { const s = document.querySelector('.pane.active .statusbar .sb-text .sel')?.textContent ?? ''; const m = s.replace(/,/g, '').match(/(\\d+) 個の項目を選択/); return m ? Number(m[1]) : 0 })()`
const selectedNames = `[...document.querySelectorAll('.pane.active > .list .row.selected .name')].map((n) => n.textContent).sort().join(',')`

export default async function (app, check, { dir }) {
  live = app
  check('two panes, listed', !!(await app.waitFor(`document.querySelectorAll('.pane').length === 2 && document.querySelectorAll('.pane')[0].querySelectorAll('.row').length >= 20 && document.querySelectorAll('.pane')[1].querySelectorAll('.row').length >= 2`, 15_000)))

  // ---- ⟳ in the other pane: the keyboard goes along ----
  const a01 = await app.waitFor(rowIn(0, 'a01.txt'), 5000)
  if (a01) await click(app, a01)
  await sleep(300)
  const refresh = await app.evaluate(`(() => { const b = document.querySelectorAll('.pane')[1].querySelector('[data-tool="refresh"]'); const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
  await click(app, refresh)
  await sleep(500)
  const afterRefresh = await app.evaluate(where)
  check('⟳ in the other pane takes the keyboard along (the highlight and the keys agree)', afterRefresh.active === 1 && afterRefresh.focusPane === 1, JSON.stringify(afterRefresh))
  // back to the left pane for what follows
  if (a01) await click(app, await app.evaluate(rowIn(0, 'a01.txt')))
  await sleep(300)

  // ---- Tab from the search box: to the list, no search of the subfolders ----
  const box = await app.evaluate(centre('.pane.active .filter-input'))
  await click(app, box)
  await sleep(200)
  await app.type('a0')
  await sleep(400)
  const ph0 = await app.evaluate(`document.querySelector('.pane.active .filter-input').placeholder`)
  await app.key('Tab')
  await sleep(300)
  const tabbed = await app.evaluate(onList)
  const ph1 = await app.evaluate(`document.querySelector('.pane.active .filter-input').placeholder`)
  check('Tab from the search box goes to the list, and the box stays a filter', tabbed && ph0 === ph1, `${await app.evaluate(where).then((w) => w.focus)}; "${ph0}" → "${ph1}"`)
  await app.key('Escape') // (the list's Esc: the filter goes)
  await app.waitFor(`document.querySelector('.pane.active .filter-input').value === ''`, 3000)
  await sleep(300)

  // ---- Quick Look closed by a click outside it: the keyboard stays with the list ----
  const a02 = await app.evaluate(rowIn('active', 'a02.txt'))
  if (a02) await click(app, a02)
  await sleep(300)
  await app.key(' ')
  await app.waitFor(`!!document.querySelector('.ql-overlay')?.isConnected`, 5000)
  await sleep(400)
  await click(app, { x: 8, y: 300 })
  await sleep(500)
  const qlGone = await app.evaluate(`!document.querySelector('.ql-overlay')?.isConnected`)
  await app.key('ArrowDown')
  await sleep(300)
  const cur = await app.evaluate(`document.querySelector('.pane.active > .list .row.cursor .name')?.textContent ?? ''`)
  check('Quick Look closed by a click outside it leaves the keyboard on the list (↓ moves on)', qlGone && cur === 'a03.txt', `${JSON.stringify(await app.evaluate(where))}; cursor ${cur}`)

  // ---- a tab's menu closed with Esc: the keyboard stays with the list ----
  const tabAt = await app.evaluate(centre('.pane.active .tab'))
  await click(app, tabAt, 0, 'right')
  const menued = await app.waitFor(`!!document.querySelector('.menu')`, 3000)
  await sleep(200)
  await app.key('Escape')
  await sleep(400)
  check('a tab’s menu closed with Esc leaves the keyboard on the list', !!menued && (await app.evaluate(onList)), JSON.stringify(await app.evaluate(where)))

  // ---- the wheel over the column header scrolls the list ----
  await app.evaluate(`document.querySelector('.pane.active > .list').scrollTop = 0; 1`)
  const head = await app.evaluate(centre('.pane.active .list-header .col-name'))
  await app.page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: head.x, y: head.y, deltaX: 0, deltaY: 240 })
  await sleep(500)
  const scrolled = await app.evaluate(`document.querySelector('.pane.active > .list').scrollTop`)
  check('the wheel over the column header scrolls the list', scrolled > 0, String(scrolled))
  await app.evaluate(`document.querySelector('.pane.active > .list').scrollTop = 0; 1`)

  // ---- a tab switches on the press ----
  await app.key('Ctrl+T')
  await app.waitFor(`document.querySelectorAll('.pane.active .tab').length === 2`, 4000)
  await sleep(600)
  const first = await app.evaluate(`(() => { const t = document.querySelectorAll('.pane.active .tab')[0]; const r = t.getBoundingClientRect(); return { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) } })()`)
  await mouse(app, 'mousePressed', first.x, first.y)
  await sleep(300)
  const onPress = await app.evaluate(`[...document.querySelectorAll('.pane.active .tab')].findIndex((t) => t.classList.contains('current'))`)
  await mouse(app, 'mouseReleased', first.x, first.y)
  await sleep(300)
  check('a tab switches when it is pressed', onPress === 0, String(onPress))
  await app.key('Ctrl+Tab')
  await sleep(300)
  await app.key('Ctrl+W') // (the home tab made above)
  await app.waitFor(`document.querySelectorAll('.pane.active .tab').length === 1`, 4000)
  await sleep(500)

  // ---- a right drag let go elsewhere: no menu there; a right click: its menu ----
  const r5 = await app.evaluate(rowIn('active', 'a05.txt'))
  const r9 = await app.evaluate(rowIn('active', 'a09.txt'))
  await drag(app, r5, r9, { button: 'right' })
  await sleep(500)
  const dragMenu = await app.evaluate(`!!document.querySelector('.menu')`)
  if (dragMenu) await app.key('Escape')
  await click(app, r9, 0, 'right')
  const clickMenu = await app.waitFor(`!!document.querySelector('.menu')`, 3000)
  await app.key('Escape')
  await sleep(300)
  check('a right drag let go elsewhere brings no menu; a right click still does', !dragMenu && !!clickMenu, `drag: ${dragMenu}, click: ${clickMenu}`)

  // ---- 大アイコン: a drag from beside a picture draws the rectangle; a click there picks the item ----
  await app.evaluate(`document.querySelector('.pane.active > .list').focus(); 1`)
  await app.key('Ctrl+Shift+2')
  await sleep(1200)
  // a01's cell and the one below it in the same column (whatever the number of columns): a straight drag down beside
  // their pictures touches those two only
  const cells = await app.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.pane.active > .list .row')]
    const a = rows.find((x) => x.querySelector('.name')?.textContent === 'a01.txt')
    if (!a) return null
    const ab = a.getBoundingClientRect()
    const below = rows.filter((r) => { const b = r.getBoundingClientRect(); return Math.abs(b.left - ab.left) < 2 && b.top > ab.top + 10 }).sort((p, q) => p.getBoundingClientRect().top - q.getBoundingClientRect().top)[0]
    if (!below) return null
    const at = (r) => { const rb = r.getBoundingClientRect(), tb = r.querySelector('.thumb').getBoundingClientRect(); return { x: Math.round(rb.left + 4), y: Math.round(tb.top + tb.height / 2), beside: Math.round(tb.left - rb.left), name: r.querySelector('.name').textContent } }
    return { a: at(a), b: at(below) }
  })()`)
  check('(大アイコン: the cells have room beside the picture)', !!cells && cells.a.beside >= 6, JSON.stringify(cells))
  if (cells) {
    await drag(app, cells.a, cells.b)
    await sleep(400)
    const marq = await app.evaluate(selectedNames)
    check('in 大アイコン a drag from beside a picture selects the items it crosses', marq === [cells.a.name, cells.b.name].sort().join(','), marq)
    await click(app, cells.b)
    await sleep(400)
    check('…and a click beside a picture picks that item', (await app.evaluate(selectedNames)) === cells.b.name, await app.evaluate(selectedNames))
  }
  await app.key('Ctrl+Shift+6')
  await sleep(800)

  // ---- まとめて名前を変更: a name typed over the pattern is numbered as Explorer numbers it ----
  await app.evaluate(`document.querySelector('.pane.active > .list').focus(); 1`)
  const r4 = await app.evaluate(rowIn('active', 'a04.txt'))
  if (r4) await click(app, r4)
  const r6 = await app.evaluate(rowIn('active', 'a06.txt'))
  if (r6) await click(app, r6, 8)
  await sleep(300)
  await app.key('F2')
  await app.waitFor(`!!document.querySelector('.dialog .rn-preview')`, 4000)
  await sleep(500)
  await app.type('Trip')
  await sleep(500)
  const rn = await app.evaluate(`({ summary: document.querySelector('.dialog .rn-summary')?.textContent ?? '', ok: !document.querySelector('.dialog .btn.primary')?.disabled, names: [...document.querySelectorAll('.dialog .rn-row .rn-new')].map((n) => n.textContent).join(',') })`)
  check('まとめて名前を変更: a name typed over the pattern becomes 「Trip (1)」「Trip (2)」…, and 変更 can be pressed', rn.ok && rn.names === 'Trip (1).txt,Trip (2).txt,Trip (3).txt', JSON.stringify(rn))
  await app.key('Escape') // (nothing renamed)
  await app.waitFor(`!document.querySelector('.dialog')`, 3000)
  await sleep(300)

  // ---- パターンで選択 that matches nothing: the selection stays ----
  const before = await app.evaluate(selCount)
  await app.key('Ctrl+K')
  await app.waitFor(`!!document.querySelector('.pal-input')`, 3000)
  await app.type('パターンで選択')
  await sleep(400)
  await app.key('Enter')
  const asked = await app.waitFor(`!!document.querySelector('.dialog input')`, 4000)
  await app.evaluate(`(() => { const i = document.querySelector('.dialog input'); i.value = ''; return 1 })()`)
  await app.type('*.zzz')
  await app.key('Enter')
  await app.waitFor(`!document.querySelector('.dialog')`, 3000)
  await sleep(500)
  check('パターンで選択 that matches nothing leaves the selection as it was', !!asked && before === 3 && (await app.evaluate(selCount)) === 3, `${before} → ${await app.evaluate(selCount)}`)

  // ---- a folder's total: stale after a delete in it (the right pane shows it), said in its cell and the status bar ----
  const sizedRow = await app.waitFor(rowIn(0, 'sized'), 3000)
  if (sizedRow) await click(app, sizedRow)
  await sleep(300)
  await app.key('Alt+S')
  const counted = await app.waitFor(`(() => { const r = [...document.querySelectorAll('.pane')[0].querySelectorAll('.row')].find((x) => x.querySelector('.name')?.textContent === 'sized'); const c = r?.querySelector('.col-size'); return c && /KB|MB/.test(c.textContent) && !c.textContent.includes('…') ? c.textContent : null })()`, 10_000)
  const b1 = await app.waitFor(rowIn(1, 'b1.bin'), 3000)
  if (b1) await click(app, b1)
  await sleep(300)
  await app.key('Delete')
  const stale = await app.waitFor(`(() => { const r = [...document.querySelectorAll('.pane')[0].querySelectorAll('.row')].find((x) => x.querySelector('.name')?.textContent === 'sized'); const c = r?.querySelector('.col-size.stale'); return c ? c.title : null })()`, 10_000)
  check('a folder’s total, after a delete in it, is marked in its cell (with a tooltip)', !!counted && !!stale, `${counted} / ${stale}`)
  if (sizedRow) await click(app, await app.evaluate(rowIn(0, 'sized')))
  await sleep(400)
  const status = await app.evaluate(`document.querySelectorAll('.pane')[0].querySelector('.statusbar .sb-text .sel')?.textContent ?? ''`)
  check('…and in the status bar', status.includes('その後に変更あり'), status)

  // ---- the recycle bin page: the item after one put back is selected; Esc takes the words; Ctrl+PgDn stays ----
  const binned = await app.evaluate(`window.explore.fs.trash(${JSON.stringify(BINNED.map((n) => path.join(binFolder, n)))})`)
  check('(the test files went to the recycle bin)', binned === true)
  await app.evaluate(`document.querySelector('.pane.active > .list').focus(); 1`)
  await app.key('Ctrl+L')
  await app.waitFor(`document.activeElement?.tagName === 'INPUT'`, 3000)
  await app.type('shell:RecycleBinFolder')
  await app.key('Enter')
  await app.waitFor(`!!document.querySelector('.pane.active.on-trash .trash')`, 8000)
  await click(app, await app.evaluate(centre('.pane.active .filter-input')))
  await app.type('bipane-e2e-use-')
  const T = '.pane.active .trash .list'
  await app.waitFor(`[...document.querySelectorAll('${T} .row .name')].filter((n) => n.textContent.startsWith('bipane-e2e-use-')).length === ${BINNED.length}`, 15_000)
  await click(app, await app.evaluate(centre('.pane.active .trash .list-header .col-name')))
  await app.waitFor(`!!document.querySelector('.pane.active .trash .list-header .col-name.sorted:not(.desc)')`, 3000)
  await sleep(300)
  const tsel = `[...document.querySelectorAll('${T} .row.selected .name')].map((n) => n.textContent).join(',')`
  const firstRow = await app.evaluate(`(() => { const r = [...document.querySelectorAll('${T} .row')].find((x) => x.querySelector('.name')?.textContent === ${JSON.stringify(BINNED[0])}); const b = r.querySelector('.name').getBoundingClientRect(); return { x: Math.round(b.left + 15), y: Math.round(b.top + b.height / 2) } })()`)
  await click(app, firstRow)
  await sleep(300)
  await click(app, await app.evaluate(centre('#cmdbar button.cmd', '元の場所に戻す')))
  const putBack = await app.waitFor(`![...document.querySelectorAll('${T} .row .name')].some((n) => n.textContent === ${JSON.stringify(BINNED[0])})`, 10_000)
  await sleep(500)
  const label = await app.evaluate(`[...document.querySelectorAll('#cmdbar button.cmd')].find((b) => b.textContent.includes('元の場所に戻す'))?.textContent ?? ''`)
  check('on the recycle bin page, the item after one put back is selected, and the button still puts back what is selected', !!putBack && (await app.evaluate(tsel)) === BINNED[1] && !label.includes('すべて'), `${await app.evaluate(tsel)} / ${label}`)
  await app.evaluate(`document.querySelector('${T}').focus(); 1`)
  const tabsBefore = await app.evaluate(`[...document.querySelectorAll('.pane.active .tab')].findIndex((t) => t.classList.contains('current'))`)
  await app.key('Ctrl+PageDown')
  await sleep(300)
  const tabsAfter = await app.evaluate(`[...document.querySelectorAll('.pane.active .tab')].findIndex((t) => t.classList.contains('current'))`)
  await app.key('Escape')
  await sleep(400)
  const words = await app.evaluate(`document.querySelector('.pane.active .filter-input').value`)
  check('…Ctrl+PgDn there stays on the page’s tab, and Esc takes the search box’s words', tabsBefore === tabsAfter && words === '', `tab ${tabsBefore} → ${tabsAfter}; words "${words}"`)
  const left = await restoreBinned(app, binFolder)
  check('(the test files came back out of the bin)', left >= BINNED.length - 1 && !existsSync(binFolder), `${left} item(s)`)

  // ---- the home page: a press on its empty part lets go of the card ----
  await app.key('Ctrl+T')
  await app.waitFor(`!!document.querySelector('.pane.active.on-home .hcard')`, 6000)
  await sleep(800)
  await click(app, await app.evaluate(centre('.pane.active .hcard')))
  await sleep(300)
  const picked = await app.evaluate(`!!document.querySelector('.pane.active .hcard.selected')`)
  // (a spot of the page with nothing on it: looked for, the page's cards and headings being the user's)
  const blank = await app.evaluate(`(() => {
    const h = document.querySelector('.pane.active .home'), b = h.getBoundingClientRect()
    for (let y = b.bottom - 12; y > b.top + 10; y -= 16)
      for (let x = b.right - 24; x > b.left + 10; x -= 24) {
        const e = document.elementFromPoint(x, y)
        if (e && h.contains(e) && !e.closest('.hcard, button, a, input')) return { x: Math.round(x), y: Math.round(y) }
      }
    return null
  })()`)
  if (blank) await click(app, blank)
  await sleep(300)
  check('a press on the home page’s empty part lets go of the card picked', picked && !!blank && !(await app.evaluate(`!!document.querySelector('.pane.active .hcard.selected')`)), `picked ${picked}, blank ${JSON.stringify(blank)}`)

  // the deleted b1.bin back out of the bin (into its folder, which the right pane still shows: not removed under it)
  check('(the file deleted in the test folder came back out of the bin)', (await putBackSized(app)) === 0)
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* (a pane may still hold it: freshFolder clears it next time) */
  }
}

/** what of `sized` is in the bin put back where it was; how many are left there */
async function putBackSized(app) {
  const list = () => app.evaluate(`window.explore.fs.trashList(${JSON.stringify(sized)}, 50)`)
  const items = (await list()) ?? []
  if (items.length) await app.evaluate(`window.explore.fs.restoreTrash(${JSON.stringify(items.map((i) => ({ path: i.path, since: i.deleted - 2000, until: i.deleted + 2000 })))})`)
  return ((await list()) ?? []).length
}

export async function teardown() {
  if (live && !live.exited) {
    if (binFolder && existsSync(binFolder)) await restoreBinned(live, binFolder)
    if (sized) await putBackSized(live).catch(() => 0)
  }
  if (binFolder && existsSync(binFolder)) rmSync(binFolder, { recursive: true, force: true })
}
