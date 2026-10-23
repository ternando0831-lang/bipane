// 範囲選択 and Space (2026-10-23, the user: 「ごみ箱で範囲選択できるようにしてください」「フォルダを選択時にスペースを押して
// もプレビューされないようにしてください」「範囲選択が無限に下にいけてしまう」).
//
// Space on a folder selects it and opens no クイックルック; on a file it opens, and ← → walk the files alone (among the
// items picked too). The rubber band of a folder's list (詳細), held past the bottom of the list: the list scrolls to its
// end and no further, the rows from the press down to the last one selected; a press that does not move scrolls
// nothing; Esc takes the rectangle back. On the recycle bin page a drag selects too — from a row as well (with two panes
// its columns fill the list: nowhere else to start one), Ctrl turning over what it touches. The mouse is the DevTools
// protocol's (no real input: nothing reaches another window). Only this spec's own files go to the recycle bin, and they
// come back out at the end (restoreBinned).
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, restoreBinned, sleep, stateWith } from '../harness.mjs'

export const title = 'range selection and Space'
export const env = { EXPLOREME_TRASH_DRYRUN: '1' }

const DIRS = ['dirA', 'dirB', 'dirC']
const FILES = Array.from({ length: 150 }, (_, i) => `f${String(i + 1).padStart(3, '0')}.txt`)
const BINNED = Array.from({ length: 12 }, (_, i) => `bipane-e2e-sel-${String(i + 1).padStart(2, '0')}.txt`)
let binFolder = ''
let live = null

export function setup() {
  const dir = freshFolder('data', 'selection')
  for (const d of DIRS) mkdirSync(path.join(dir, d))
  for (const f of FILES) writeFileSync(path.join(dir, f), 'Bipane E2E: ' + f)
  binFolder = freshFolder('data', 'selection-bin')
  for (const n of BINNED) writeFileSync(path.join(binFolder, n), 'Bipane E2E: ' + n)
  return { dir }
}

export const state = ({ dir }) => stateWith({ left: [dir], prefs: { confirmTrash: 'never' } })

const LIST = `document.querySelector('.pane.active > .list')`
const selCount = (scope = '.pane.active') =>
  `(() => { const s = document.querySelector(${JSON.stringify(scope + ' .statusbar .sb-text .sel')})?.textContent ?? ''; const m = s.replace(/,/g, '').match(/(\\d+) 個の項目を選択/); return m ? Number(m[1]) : 0 })()`
const selectedNames = `[...document.querySelectorAll('.pane.active > .list .row.selected .name')].map((n) => n.textContent).sort().join(',')`
const qlOpen = `!!document.querySelector('.ql-overlay')?.isConnected`
const qlState = `(() => { const o = document.querySelector('.ql-overlay'); return o?.isConnected ? (o.querySelector('.ql-name')?.textContent ?? '') + ' ' + (o.querySelector('.ql-counter')?.textContent ?? '') : 'closed' })()`
/** the middle of the name of the row named `name` in the folder's list, scrolled into view */
const rowAt = (name, scope = '.pane.active > .list') =>
  `(() => { const r = [...document.querySelectorAll(${JSON.stringify(scope + ' .row')})].find((x) => x.querySelector('.name')?.textContent === ${JSON.stringify(name)}); const e = r?.querySelector('.name'); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + Math.min(20, b.width / 2)), y: Math.round(b.top + b.height / 2) } })()`

const mouse = (app, type, x, y, more = {}) =>
  app.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more })
async function click(app, at, modifiers = 0) {
  await mouse(app, 'mousePressed', at.x, at.y, { modifiers })
  await mouse(app, 'mouseReleased', at.x, at.y, { modifiers })
}
/** a drag from `a` to `b` in a few steps (the button held), released there unless `hold` */
async function drag(app, a, b, { modifiers = 0, hold = false } = {}) {
  await mouse(app, 'mousePressed', a.x, a.y, { modifiers })
  for (let k = 1; k <= 6; k++) {
    await mouse(app, 'mouseMoved', Math.round(a.x + ((b.x - a.x) * k) / 6), Math.round(a.y + ((b.y - a.y) * k) / 6), { modifiers })
    await sleep(30)
  }
  if (!hold) await mouse(app, 'mouseReleased', b.x, b.y, { modifiers })
}
/** wait until `expr`'s value has not changed for `stillMs` (or `ms` passed); the last value */
async function settle(app, expr, stillMs = 800, ms = 15_000) {
  const until = Date.now() + ms
  let v = await app.evaluate(expr)
  let since = Date.now()
  while (Date.now() < until) {
    await sleep(100)
    const n = await app.evaluate(expr)
    if (n !== v) {
      v = n
      since = Date.now()
    } else if (Date.now() - since >= stillMs) break
  }
  return v
}

export default async function (app, check, { dir }) {
  live = app
  check('the folder is listed', !!(await app.waitFor(`document.querySelectorAll('.pane.active > .list .row').length >= 10 && ${LIST}.scrollHeight > ${LIST}.clientHeight * 2`, 15_000)))

  // ---- Space on a folder: selected, no クイックルック ----
  const atA = await app.waitFor(rowAt('dirA'), 5000)
  if (atA) await click(app, atA)
  await sleep(300)
  await app.key('Ctrl+ArrowDown') // the keyboard to dirB, nothing else selected
  await sleep(200)
  await app.key(' ')
  await sleep(700)
  check('Space on a folder opens no クイックルック', !(await app.evaluate(qlOpen)), await app.evaluate(qlState))
  if (await app.evaluate(qlOpen)) {
    await app.key('Escape')
    await app.waitFor(`!(${qlOpen})`, 3000)
  }
  check('…and selects it, as Explorer does', (await app.evaluate(selectedNames)) === 'dirB', await app.evaluate(selectedNames))
  await app.key(' ')
  await sleep(500)
  check('…pressed again, it stays as it is', !(await app.evaluate(qlOpen)) && (await app.evaluate(selectedNames)) === 'dirB', `${await app.evaluate(qlState)} / ${await app.evaluate(selectedNames)}`)
  // (a viewer left open would take the next clicks and keys: closed before the next part)
  if (await app.evaluate(qlOpen)) {
    await app.key('Escape')
    await app.waitFor(`!(${qlOpen})`, 3000)
  }

  // ---- Space on a file: クイックルック, ← → among the files only ----
  const at1 = await app.waitFor(rowAt('f001.txt'), 5000)
  if (at1) await click(app, at1)
  await sleep(300)
  await app.key(' ')
  const opened = await app.waitFor(qlOpen, 5000)
  check('Space on a file opens クイックルック', !!opened, await app.evaluate(qlState))
  check('…counting the files alone', (await app.evaluate(qlState)) === `f001.txt 1 / ${FILES.length}`, await app.evaluate(qlState))
  await app.key('ArrowLeft')
  await sleep(500)
  check('…← from the first file goes to no folder', (await app.evaluate(qlState)) === `f001.txt 1 / ${FILES.length}`, await app.evaluate(qlState))
  await app.key('ArrowRight')
  await app.waitFor(`(${qlState}).startsWith('f002.txt')`, 3000)
  check('…→ goes to the next file', (await app.evaluate(qlState)) === `f002.txt 2 / ${FILES.length}`, await app.evaluate(qlState))
  await app.key('Escape')
  await app.waitFor(`!(${qlOpen})`, 3000)

  // the items picked: a folder and two files — Space on a file walks those two
  await app.key('Home')
  await sleep(200)
  const pick = []
  for (const n of ['dirA', 'f001.txt', 'f002.txt']) pick.push(await app.waitFor(rowAt(n), 3000))
  if (pick.every(Boolean)) {
    await click(app, pick[0])
    await click(app, pick[1], 2)
    await click(app, pick[2], 2)
  }
  await sleep(300)
  await app.key(' ')
  await app.waitFor(qlOpen, 5000)
  const pickedStart = await app.evaluate(qlState)
  await app.key('ArrowLeft')
  await sleep(400)
  await app.key('ArrowLeft')
  await sleep(400)
  check('among the items picked, クイックルック walks the files alone', pickedStart === 'f002.txt 2 / 2' && (await app.evaluate(qlState)) === 'f001.txt 1 / 2', `${pickedStart} → ${await app.evaluate(qlState)}`)
  await app.key('Escape')
  await app.waitFor(`!(${qlOpen})`, 3000)
  check('…and they stay picked', (await app.evaluate(selCount())) === 3, String(await app.evaluate(selCount())))

  // ---- the rubber band, held past the bottom of the list ----
  await app.key('Escape')
  await app.evaluate(`${LIST}.scrollTop = 0; 1`)
  await sleep(300)
  const g = await app.evaluate(`(() => {
    const list = ${LIST}
    const b = list.getBoundingClientRect()
    const right = Math.max(...[...list.querySelectorAll('.row')].map((r) => r.getBoundingClientRect().right))
    const rows = [...list.querySelectorAll('.row')].sort((p, q) => p.getBoundingClientRect().top - q.getBoundingClientRect().top)
    const third = rows[2].getBoundingClientRect()
    return { left: Math.round(b.left), top: Math.round(b.top), bottom: Math.round(b.top + list.clientHeight), x: Math.round(right + 30), maxX: Math.round(b.left + list.clientWidth - 10), y3: Math.round(third.top + third.height / 2), height: list.scrollHeight, client: list.clientHeight }
  })()`)
  const room = g.x < g.maxX
  check('(the list has an empty part right of its rows to start from)', room, JSON.stringify(g))
  if (room) {
    const total = DIRS.length + FILES.length
    await drag(app, { x: g.x, y: g.y3 }, { x: g.x, y: g.bottom + 20 }, { hold: true })
    const top = await settle(app, `${LIST}.scrollTop`)
    const after = await app.evaluate(`({ top: ${LIST}.scrollTop, height: ${LIST}.scrollHeight, box: !!document.querySelector('.marquee') })`)
    check('held past the bottom, the list scrolls to its end and no further', after.box && top <= g.height - g.client + 1 && top >= g.height - g.client - 40 && after.height <= g.height + 1, `${JSON.stringify(after)} (end ${g.height - g.client}, content ${g.height})`)
    check('…the rows from the press to the last one selected', (await app.evaluate(selCount())) === total - 2, `${await app.evaluate(selCount())} of ${total - 2}`)
    await mouse(app, 'mouseReleased', g.x, g.bottom + 20)
    await sleep(300)
    check('…let go, the rectangle goes and the list is its own length again', !(await app.evaluate(`!!document.querySelector('.marquee')`)) && (await app.evaluate(`${LIST}.scrollHeight`)) === g.height, String(await app.evaluate(`${LIST}.scrollHeight`)))

    // Esc takes the rectangle back
    await app.evaluate(`${LIST}.scrollTop = 0; 1`)
    await sleep(300)
    await drag(app, { x: g.x, y: g.y3 }, { x: g.x, y: g.y3 + 150 }, { hold: true })
    const during = await app.evaluate(selCount())
    await app.key('Escape')
    await sleep(200)
    await mouse(app, 'mouseReleased', g.x, g.y3 + 150)
    await sleep(300)
    check('Esc takes the rectangle back', during >= 5 && (await app.evaluate(selCount())) === 0 && !(await app.evaluate(`!!document.querySelector('.marquee')`)), `${during} → ${await app.evaluate(selCount())}`)

    // a press near the bottom edge that does not move: a click — the list does not scroll under it
    await app.evaluate(`${LIST}.scrollTop = 0; 1`)
    await sleep(300)
    await mouse(app, 'mousePressed', g.x, g.bottom - 8)
    await sleep(800)
    const still = await app.evaluate(`${LIST}.scrollTop`)
    await mouse(app, 'mouseReleased', g.x, g.bottom - 8)
    await sleep(200)
    check('a press near the bottom that does not move scrolls nothing and selects nothing', still === 0 && (await app.evaluate(selCount())) === 0, `scrollTop ${still}, ${await app.evaluate(selCount())} selected`)
  }

  // ---- the recycle bin page: a drag from a row selects ----
  const binned = await app.evaluate(`window.explore.fs.trash(${JSON.stringify(BINNED.map((n) => path.join(binFolder, n)))})`)
  check('the test files went to the recycle bin', binned === true && BINNED.every((n) => !existsSync(path.join(binFolder, n))), String(binned))
  await app.key('Ctrl+L')
  await app.waitFor(`document.activeElement?.tagName === 'INPUT'`, 3000)
  await app.type('shell:RecycleBinFolder')
  await app.key('Enter')
  const onTrash = await app.waitFor(`!!document.querySelector('.pane.active.on-trash .trash')`, 8000)
  check('the recycle bin page', !!onTrash)
  const box = await app.waitFor(`(() => { const e = document.querySelector('.pane.active .filter-input'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + 20), y: Math.round(b.top + b.height / 2) } })()`, 3000)
  if (box) await click(app, box)
  await app.type('bipane-e2e-sel-')
  const TROWS = `.pane.active .trash .list`
  const listed = await app.waitFor(`[...document.querySelectorAll('${TROWS} .row .name')].filter((n) => n.textContent.startsWith('bipane-e2e-sel-')).length === ${BINNED.length}`, 15_000)
  check('…lists the test files', !!listed)
  // by name, a to z (the 名前 header)
  const head = await app.evaluate(`(() => { const e = document.querySelector('.pane.active .trash .list-header .col-name'); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + 20), y: Math.round(b.top + b.height / 2) } })()`)
  await click(app, head)
  await app.waitFor(`!!document.querySelector('.pane.active .trash .list-header .col-name.sorted:not(.desc)')`, 3000)
  await sleep(300)
  const trashSel = `[...document.querySelectorAll('${TROWS} .row.selected .name')].map((n) => n.textContent.slice(-6, -4)).sort().join(',')`
  const at = async (n) => app.waitFor(rowAt(BINNED[n - 1], TROWS), 3000)
  const [r3, r8] = [await at(3), await at(8)]
  if (r3 && r8) await drag(app, r3, r8)
  await sleep(300)
  check('on the recycle bin page a drag from a row selects the rows it crosses', (await app.evaluate(trashSel)) === '03,04,05,06,07,08', await app.evaluate(trashSel))
  check('…and the status bar says so', (await app.evaluate(selCount())) === 6, String(await app.evaluate(selCount())))
  const [r10, r11] = [await at(10), await at(11)]
  if (r10 && r11) await drag(app, r10, r11, { modifiers: 2 })
  await sleep(300)
  check('…Ctrl adds what it crosses', (await app.evaluate(trashSel)) === '03,04,05,06,07,08,10,11', await app.evaluate(trashSel))
  const [r5, r6] = [await at(5), await at(6)]
  if (r5 && r6) await drag(app, r5, r6, { modifiers: 2 })
  await sleep(300)
  check('…and turns over what was selected', (await app.evaluate(trashSel)) === '03,04,07,08,10,11', await app.evaluate(trashSel))
  // Shift+click after a re-sort ranges from the item clicked (it ranged from whatever came to sit in its row: 06–10)
  const r3b = await at(3)
  if (r3b) await click(app, r3b)
  await click(app, head) // 名前 again: z to a
  await app.waitFor(`!!document.querySelector('.pane.active .trash .list-header .col-name.sorted.desc')`, 3000)
  await sleep(300)
  const r6b = await at(6)
  if (r6b) await click(app, r6b, 8)
  await sleep(300)
  check('…after a re-sort, Shift+click ranges from the item clicked', (await app.evaluate(trashSel)) === '03,04,05,06', await app.evaluate(trashSel))
  // Space selects the keyboard's item alone (as on a folder in a folder's list); again, it stays
  await app.key('Ctrl+ArrowUp') // (z to a: from 06 up to 07, nothing else changed)
  await sleep(200)
  await app.key(' ')
  await sleep(300)
  const spaced = await app.evaluate(trashSel)
  await app.key(' ')
  await sleep(300)
  check('…Space selects the keyboard’s item alone, and again leaves it so', spaced === '07' && (await app.evaluate(trashSel)) === '07', `${spaced} → ${await app.evaluate(trashSel)}`)
  const r1 = await at(1)
  if (r1) await click(app, r1)
  await sleep(300)
  check('…a click still selects the one row', (await app.evaluate(trashSel)) === '01', await app.evaluate(trashSel))

  // this spec's files out of the bin
  const left = await restoreBinned(app, binFolder)
  check('the test files came back out of the bin', left === BINNED.length && !existsSync(binFolder), `${left} item(s)`)
  rmSync(dir, { recursive: true, force: true })
}

export async function teardown() {
  // (stopped part-way: the files out of the bin with the instance still open, else the folder at least)
  if (live && !live.exited && binFolder && existsSync(binFolder)) await restoreBinned(live, binFolder)
  if (binFolder && existsSync(binFolder)) rmSync(binFolder, { recursive: true, force: true })
}
