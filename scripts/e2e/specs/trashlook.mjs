// 0.16.1: the recycle bin page looks like the folders (the user: 「ほかの画面と雰囲気が全然違う」 — it was drawn with the
// history panel's parts). Two panes, the bin on the left beside a folder on the right: the selection's color (in the pane in
// use and in the other), the column header, the row's height and the status bar are the same on both sides; in dark, in
// light and over a background picture, with pictures of the window for the eye. Only this spec's own files go to the bin,
// and come back out at the end.
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, restoreBinned, sleep, stateWith } from '../harness.mjs'

export const title = 'the recycle bin page looks like a folder'
export const env = { EXPLOREME_TRASH_DRYRUN: '1' }

const BINNED = ['bipane-e2e-look-a.txt', 'bipane-e2e-look-b.txt']
let folder = ''
let live = null

export function setup() {
  folder = freshFolder('data', 'trashlook')
  for (const n of [...BINNED, 'notes.txt', 'readme.txt']) writeFileSync(path.join(folder, n), 'Bipane E2E: ' + n)
  mkdirSync(path.join(folder, 'photos'))
  const pic = path.join(freshFolder('data', 'trashlook-wall'), 'wall.jpg')
  copyFileSync('C:\\Windows\\Web\\Screen\\img100.jpg', pic)
  return { dir: folder, pic }
}

export const state = ({ dir }) => stateWith({ left: [dir], right: [dir], single: false, active: 0, prefs: { theme: 'dark', confirmTrash: 'never' } })

const L = '.pane[data-index="0"]'
const R = '.pane[data-index="1"]'
const centre = (selector, text = '') =>
  `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetParent && (${JSON.stringify(text)} === '' || x.textContent.includes(${JSON.stringify(text)}))); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + Math.min(30, b.width / 2)), y: Math.round(b.top + b.height / 2) } })()`
const rowNamed = (pane, name) =>
  `(() => { const r = [...document.querySelectorAll(${JSON.stringify(pane + ' .row')})].find((x) => x.offsetParent && x.querySelector('.name')?.textContent === ${JSON.stringify(name)}); if (!r) return null; const b = r.querySelector('.name').getBoundingClientRect(); return { x: Math.round(b.left + 20), y: Math.round(b.top + b.height / 2) } })()`
/** what a selected row, the column header and the status bar look like in a pane (`list`: the pane's list or the bin's) */
const lookOf = (pane, list) => `(() => {
  const css = (sel, ...props) => { const e = document.querySelector(sel); if (!e) return null; const s = getComputedStyle(e); return props.map((p) => s[p]).join(' ') }
  const row = document.querySelector(${JSON.stringify(list)} + ' .row.selected')
  return {
    sel: row ? getComputedStyle(row).backgroundColor : null,
    rowH: row ? Math.round(row.getBoundingClientRect().height) : 0,
    name: row ? css(${JSON.stringify(list)} + ' .row.selected .name', 'color', 'fontSize') : null,
    head: css(${JSON.stringify(list.replace(/ \.list$/, ''))} + ' .list-header', 'height', 'color', 'backgroundColor', 'backgroundImage'),
    status: css(${JSON.stringify(pane)} + ' .statusbar', 'display', 'height', 'color', 'backgroundColor')
  }
})()`

async function press(app, at, button = 'left') {
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button, clickCount: 1 })
}
async function pressWhere(app, expr, button = 'left') {
  const at = await app.waitFor(expr, 4000)
  if (at) await press(app, at, button)
  return !!at
}
/** the pointer off the rows (a hover colors the row under it) */
const away = (app) => app.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 })

export default async function (app, check, { dir, pic }) {
  live = app
  await app.waitFor(`document.querySelectorAll('${R} .row').length >= 5`, 15_000)
  const binned = await app.evaluate(`window.explore.fs.trash(${JSON.stringify(BINNED.map((n) => path.join(dir, n)))})`)
  check('the test files went to the recycle bin', binned === true)
  // the bin on the left (the navigation pane's row), narrowed to this spec's files
  await pressWhere(app, `(() => { const e = document.querySelector('.side-item[data-path="trash:"]'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + 30), y: Math.round(b.top + b.height / 2) } })()`)
  check('the left pane shows the bin', !!(await app.waitFor(`!!document.querySelector('${L}.on-trash.active')`, 8000)))
  await pressWhere(app, centre(`${L} .filter-input`))
  await app.type('bipane-e2e-look-')
  check('…narrowed to the test files', !!(await app.waitFor(`document.querySelectorAll('${L} .trash .row').length === 2`, 15_000)))

  /** both sides with an item selected, compared: in use on the left, then in use on the right */
  const compare = async (when) => {
    await pressWhere(app, rowNamed(`${L} .trash`, BINNED[0]))
    await pressWhere(app, rowNamed(R, 'notes.txt'))
    await pressWhere(app, rowNamed(`${L} .trash`, BINNED[0]))
    await away(app)
    await sleep(350)
    const binActive = await app.evaluate(lookOf(L, `${L} .trash .list`))
    const folderIdle = await app.evaluate(lookOf(R, `${R} > .list`))
    await pressWhere(app, rowNamed(R, 'notes.txt'))
    await away(app)
    await sleep(350)
    const folderActive = await app.evaluate(lookOf(R, `${R} > .list`))
    const binIdle = await app.evaluate(lookOf(L, `${L} .trash .list`))
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    check(`${when}: a selected item in use looks the same in the bin and in a folder`, binActive.sel && binActive.sel === folderActive.sel && binActive.rowH === folderActive.rowH && binActive.name === folderActive.name, `${JSON.stringify(binActive)} | ${JSON.stringify(folderActive)}`)
    check(`${when}: …and in the pane not in use`, binIdle.sel && binIdle.sel === folderIdle.sel, `${binIdle.sel} | ${folderIdle.sel}`)
    check(`${when}: the column header and the status bar are the folders’ own`, same(binActive.head, folderActive.head) && same(binActive.status, folderActive.status) && binActive.status?.startsWith('flex'), `${binActive.head} / ${folderActive.head} | ${binActive.status} / ${folderActive.status}`)
    // the bin's item selected again: the picture shows the bin in use
    await pressWhere(app, rowNamed(`${L} .trash`, BINNED[0]))
    await away(app)
    await sleep(400)
  }

  await compare('dark')
  // the command bar on the bin: its own two buttons, told apart from 削除 by their pictures; the two-pane ones out of the way
  const bar = await app.evaluate(`(() => {
    const b = (t) => [...document.querySelectorAll('#cmdbar button.cmd')].find((x) => x.offsetParent && x.title.startsWith(t))
    const path = (x) => x?.querySelector('svg path')?.getAttribute('d') ?? ''
    const del = b('削除'), empty = b('ごみ箱を空にする'), back = b('すべての項目を元の場所に戻す') ?? b('選んだ項目を元の場所に戻す')
    return { shown: !!empty && !!back, apart: !!del && path(del) !== path(empty), twoPane: [...document.querySelectorAll('#cmdbar button.cmd')].some((x) => x.offsetParent && x.title.startsWith('反対側へ')), compact: document.getElementById('cmdbar').classList.contains('compact'), label: back?.textContent ?? '' }
  })()`)
  check('the command bar on the bin: ごみ箱を空にする and 元の場所に戻す, apart from 削除; no two-pane buttons', bar.shown && bar.apart && !bar.twoPane, JSON.stringify(bar))
  app.screenshot('look-dark.png')

  const s = await app.settings('advanced')
  await s.evaluate(`window.explore.prefs.set({ theme: 'light' }); 1`)
  await app.waitFor(`document.documentElement.dataset.theme === 'light'`, 5000)
  await sleep(500)
  await compare('light')
  // (the page's own picture: the settings window stays in front of the main one; light and a picture need no Mica)
  await app.capture('look-light.png')

  await s.evaluate(`window.explore.prefs.set({ theme: 'dark', bgImage: ${JSON.stringify(pic)}, bgOpacity: 0.4 }); 1`)
  const bg = await app.waitFor(`document.documentElement.classList.contains('has-bg') && getComputedStyle(document.querySelector('${L} .trash .list')).backgroundImage.includes('url(')`, 10_000)
  check('a background picture shows through the bin’s list, as through a folder’s', !!bg, await app.evaluate(`getComputedStyle(document.querySelector('${L} .trash .list')).backgroundImage.slice(0, 80)`))
  await sleep(500)
  await compare('background picture')
  await app.capture('look-background.png')
  await s.evaluate(`window.explore.prefs.set({ bgImage: '' }); 1`)
  await s.page.close()

  const left = await restoreBinned(app, dir)
  check('the test files came back out of the bin', left === BINNED.length && !existsSync(dir), `${left} item(s)`)
  live = null
}

export async function teardown() {
  if (live && !live.exited && folder) await restoreBinned(live, folder)
  if (folder && existsSync(folder)) rmSync(folder, { recursive: true, force: true })
  if (folder) rmSync(path.join(path.dirname(folder), 'trashlook-wall'), { recursive: true, force: true })
}
