// 0.16 ごみ箱: the recycle bin as a page in a tab. Opened by another app's `shell:RecycleBinFolder` (a second start of the
// app, as MacOS's Dock hands it over; and a first start), by the address bar and by the navigation pane. Its items from
// every drive, filtered by its box; 元の場所に戻す, 完全に削除 and ごみ箱を空にする, each asked first; the keyboard stays on
// the page when an item leaves it, a delete in the other pane shows on it at once, and so does one made outside the app
// when the window comes back. Nothing is emptied in a test run
// (EXPLOREME_TRASH_DRYRUN: the helper only says what it would do); only this spec's own files go to the bin, and what is
// left of them comes back out at the end (restoreBinned), as CLAUDE.md asks.
import { spawn } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, launch, REPO, restoreBinned, sleep, stateWith } from '../harness.mjs'

export const title = 'the recycle bin page'
export const env = { EXPLOREME_TRASH_DRYRUN: '1' }

const NAMES = ['bipane-e2e-trash-a.txt', 'bipane-e2e-trash-b.txt', 'bipane-e2e-trash-c.txt']
/** deleted later, with the app's own Delete in the other pane */
const LATE = 'bipane-e2e-trash-d.txt'
let folder = ''
/** the instance open now (the second start replaces the first): what the teardown cleans up with */
let live = null

export function setup() {
  folder = freshFolder('data', 'trash')
  for (const n of [...NAMES, LATE]) writeFileSync(path.join(folder, n), 'Bipane E2E: ' + n)
  return { dir: folder }
}

// (one pane; the right one has the test folder for when there are two. Delete with no question: Explorer's setting is
// the user's)
export const state = ({ dir }) => stateWith({ left: [dir], right: [dir], single: true, prefs: { confirmTrash: 'never' } })

const onTrash = `!!document.querySelector('.pane.active.on-trash .trash')`
/** the test files on the recycle bin page of a pane */
const namesOn = (pane) =>
  `[...document.querySelectorAll(${JSON.stringify(pane + ' .trash .hist-row .hist-title')})].map((x) => x.textContent).filter((n) => n.startsWith('bipane-e2e-trash-')).sort().join(',')`
const shownNames = namesOn('.pane.active')
/** the middle of `sel` in the row named `name` (the row itself for ''), scrolled into view */
const inRow = (name, sel) =>
  `(() => { const r = [...document.querySelectorAll('.pane.active .trash .hist-row')].find((x) => x.querySelector('.hist-title')?.textContent === ${JSON.stringify(name)}); const e = r && (${JSON.stringify(sel)} ? r.querySelector(${JSON.stringify(sel)}) : r.querySelector('.hist-main')); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()`
const centre = (selector, text = '') =>
  `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetParent && (${JSON.stringify(text)} === '' || x.textContent.includes(${JSON.stringify(text)}))); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + Math.min(20, b.width / 2)), y: Math.round(b.top + b.height / 2) } })()`
/** what is in the bin from the test folder (the helper's own list) */
const inBin = (app) => app.evaluate(`window.explore.fs.trashList(${JSON.stringify(folder)}, 50).then((l) => l.map((i) => i.path.split('\\\\').pop()).sort().join(','))`)

async function press(app, at, button = 'left') {
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button, clickCount: 1 })
}
async function pressWhere(app, expr, button = 'left') {
  const at = await app.waitFor(expr, 4000)
  if (at) await press(app, at, button)
  return !!at
}

export default async function (app, check, { dir }) {
  live = app
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length >= 3`, 15_000)
  const binned = await app.evaluate(`window.explore.fs.trash(${JSON.stringify(NAMES.map((n) => path.join(dir, n)))})`)
  check('the test files went to the recycle bin', binned === true && NAMES.every((n) => !existsSync(path.join(dir, n))), String(binned))
  const tabsBefore = await app.evaluate(`document.querySelectorAll('.pane.active .tab').length`)

  // ---- another app hands over shell:RecycleBinFolder: a second start of the app, as MacOS's Dock does ----
  const exe = process.env.APP_EXE
  const second = spawn(exe || path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe'), [...(exe ? [] : [REPO]), `--user-data-dir=${app.profile}`, 'shell:RecycleBinFolder'], { stdio: 'ignore' })
  second.on('error', () => undefined)
  const opened = await app.waitFor(onTrash, 15_000)
  check('a second start with shell:RecycleBinFolder opens the recycle bin page', !!opened)
  check('…in a tab of its own, named ごみ箱', (await app.evaluate(`document.querySelectorAll('.pane.active .tab').length`)) === tabsBefore + 1 && (await app.evaluate(`document.title`)).startsWith('ごみ箱'), await app.evaluate(`document.title`))
  check('…and the navigation pane marks its row', !!(await app.evaluate(`document.querySelector('.side-item.current[data-path="trash:"]')`)))

  // ---- the items, filtered by the page's own box (the user's other items stay out of the checks and the picture) ----
  check('the filter box takes the keyboard', await pressWhere(app, centre('.pane.active .trash-filter')))
  await app.type('bipane-e2e-trash-')
  const listed = await app.waitFor(`(${shownNames}) === ${JSON.stringify(NAMES.join(','))}`, 15_000)
  check('the test files are listed, with where they were', !!listed && (await app.evaluate(`[...document.querySelectorAll('.pane.active .trash .hist-row .hist-detail')].some((d) => d.textContent.includes(${JSON.stringify(dir)}))`)), await app.evaluate(shownNames))
  await sleep(400)
  // pictures for the report: the page, and the navigation pane's row (Chromium leaves Mica's parts empty: they are
  // filled with the page's own color for the picture alone)
  await app.evaluate(`document.documentElement.style.background = getComputedStyle(document.querySelector('.pane.active .trash')).backgroundColor; 1`)
  await sleep(200)
  const clipOf = (sel, maxH) =>
    app.evaluate(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), width: Math.round(b.width), height: Math.round(Math.min(b.height, ${maxH})), scale: 1 } })()`)
  for (const [sel, maxH, file] of [
    ['.pane.active', 420, 'trash-page.png'],
    ['#sidebar .side-group', 120, 'trash-sidebar.png']
  ]) {
    const pic = await app.page.send('Page.captureScreenshot', { format: 'png', clip: await clipOf(sel, maxH) })
    writeFileSync(path.join(app.dir, file), Buffer.from(pic.result.data, 'base64'))
  }
  await app.evaluate(`document.documentElement.style.background = ''; 1`)

  // ---- 元の場所に戻す: a back where it was ----
  check('the row’s button puts an item back', await pressWhere(app, inRow(NAMES[0], '.hist-acts .btn')))
  const back = await app.waitFor(`(${shownNames}) === ${JSON.stringify(NAMES.slice(1).join(','))}`, 10_000)
  check('…it is back in its folder and off the page', !!back && existsSync(path.join(dir, NAMES[0])), await app.evaluate(shownNames))
  // (its row went: the keyboard on a row still there, not lost to the page — the list was read again in between)
  await sleep(600)
  const keyOn = `document.activeElement?.closest('.pane.active .trash .hist-row') ? 'row' : document.activeElement?.tagName ?? ''`
  check('…and the keyboard stays on the list', (await app.evaluate(keyOn)) === 'row', await app.evaluate(keyOn))

  // ---- 完全に削除 from the row's menu, asked first: b gone for good ----
  check('the row’s menu', await pressWhere(app, inRow(NAMES[1], ''), 'right'))
  check('…has 完全に削除', await pressWhere(app, centre('.menu-item', '完全に削除')))
  const asked = await app.waitFor(`[...document.querySelectorAll('.dialog .btn')].some((b) => b.textContent === '完全に削除')`, 4000)
  check('…which asks first', !!asked)
  await pressWhere(app, `(() => { const b = [...document.querySelectorAll('.dialog .btn')].find((x) => x.textContent === '完全に削除'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
  const purged = await app.waitFor(`(${shownNames}) === ${JSON.stringify(NAMES[2])}`, 10_000)
  check('…and deletes it from the bin for good', !!purged && !existsSync(path.join(dir, NAMES[1])) && !(await inBin(app)).includes(NAMES[1]), await inBin(app))

  // ---- ごみ箱を空にする, asked first; a test run empties nothing ----
  check('ごみ箱を空にする', await pressWhere(app, centre('.pane.active .trash-empty')))
  const emptyAsked = await app.waitFor(`[...document.querySelectorAll('.dialog .btn')].some((b) => b.textContent === 'ごみ箱を空にする')`, 4000)
  check('…asks first, saying how much goes', !!emptyAsked && (await app.evaluate(`document.querySelector('.dialog')?.textContent.includes('元に戻せません') ?? false`)))
  await pressWhere(app, `(() => { const b = [...document.querySelectorAll('.dialog .btn')].find((x) => x.textContent === 'ごみ箱を空にする'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
  const said = await app.waitFor(`document.getElementById('toasts')?.textContent.includes('試験の実行のため') ?? false`, 8000)
  check('…and in a test run says it emptied nothing', !!said && (await inBin(app)).includes(NAMES[2]), await inBin(app))

  // ---- the address bar: shell:RecycleBinFolder on a new tab; Backspace goes back ----
  await app.key('Ctrl+T')
  await app.waitFor(`!!document.querySelector('.pane.active.on-home')`, 5000)
  await app.key('Ctrl+L')
  await app.waitFor(`document.activeElement?.classList.contains('path-input') || document.activeElement?.tagName === 'INPUT'`, 3000)
  await app.type('shell:RecycleBinFolder')
  await app.key('Enter')
  check('the address bar opens it by its shell name', !!(await app.waitFor(onTrash, 8000)))
  await sleep(500)
  // (the keyboard on a row's tick: Backspace in the filter box would only take its last letter)
  await app.evaluate(`document.querySelector('.pane.active .trash .hist-pick')?.focus(); 1`)
  await app.key('Backspace')
  check('…and Backspace goes back to where it came from', !!(await app.waitFor(`!!document.querySelector('.pane.active.on-home')`, 5000)))

  // ---- the navigation pane's row ----
  check('the navigation pane opens it', await pressWhere(app, `(() => { const e = document.querySelector('.side-item[data-path="trash:"]'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + 30), y: Math.round(b.top + b.height / 2) } })()`))
  check('…in place', !!(await app.waitFor(onTrash, 8000)))

  // ---- a delete in the other pane (the app's own, with the Delete key) shows on the page at once, with no F5 ----
  await app.key('Ctrl+Shift+D')
  const rowD = `(() => { const r = [...document.querySelectorAll('.pane:not(.active) .row')].find((x) => x.querySelector('.name')?.textContent === ${JSON.stringify(LATE)}); if (!r) return null; const b = r.getBoundingClientRect(); return { x: Math.round(b.left + 40), y: Math.round(b.top + b.height / 2) } })()`
  const twoPanes = await app.waitFor(`document.getElementById('panes').classList.contains('single') ? null : ${rowD}`, 8000)
  // (the second pane grows in: its rows are pressed where they are once it has)
  await sleep(800)
  const atD = twoPanes && (await app.evaluate(rowD))
  check('(two panes: the other shows the test folder)', !!atD)
  if (atD) {
    await press(app, atD)
    await sleep(300)
    await app.key('Delete')
    const binnedD = await app.waitFor(`(${namesOn('.pane:not(.active)')}).includes(${JSON.stringify(LATE)})`, 10_000)
    check('a delete in the other pane shows on the recycle bin page at once', !!binnedD && !existsSync(path.join(dir, LATE)), await app.evaluate(namesOn('.pane:not(.active)')))
  }
  // (one pane again: the page's pane is the one in use)
  await app.key('Ctrl+Shift+D')
  await app.waitFor(`document.getElementById('panes').classList.contains('single') && ${onTrash}`, 5000)

  // ---- back in the window from another app, the bin is read again: an item deleted outside the app shows (here the
  // helper's own delete, which is no step of the app; the window told it has the focus) ----
  await app.evaluate(`window.explore.fs.trash([${JSON.stringify(path.join(dir, NAMES[0]))}])`)
  await sleep(3500) // (a read that just ended stands for 3 s)
  const outside = await app.evaluate(shownNames)
  await app.evaluate(`window.dispatchEvent(new Event('focus')); 1`)
  const readAgain = await app.waitFor(`(${shownNames}).includes(${JSON.stringify(NAMES[0])})`, 8000)
  check('back in the window, the page reads the bin again', !outside.includes(NAMES[0]) && !!readAgain, `${outside} → ${await app.evaluate(shownNames)}`)

  // what is left of this spec's files comes out of the bin, and the folder goes
  const left = await restoreBinned(app, dir)
  check('the test files left in the bin came back out', left >= 1 && !existsSync(dir), `${left} item(s)`)

  // ---- a first start with shell:RecycleBinFolder (the app was not running): its page on show ----
  await app.close()
  const again = await launch({ name: 'trash', keepProfile: true, args: ['shell:RecycleBinFolder'], env })
  live = again
  try {
    check('a first start with shell:RecycleBinFolder shows the recycle bin page', !!(await again.waitFor(onTrash, 15_000)))
    const bad = again.logErrors()
    check('no errors in the second instance’s log', bad.length === 0, bad.slice(0, 3).join(' / '))
  } finally {
    await again.close()
    live = null
  }
}

export async function teardown() {
  // (the spec stopped part-way: its files out of the bin with the instance still open, else the folder at least)
  if (live && !live.exited && folder) await restoreBinned(live, folder)
  if (folder && existsSync(folder)) rmSync(folder, { recursive: true, force: true })
}
