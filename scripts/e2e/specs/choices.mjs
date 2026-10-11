// The user's choices of 2026-10-11: the pane that comes back from one pane to two shows the tab it had (it went to its
// home tab), Space on a Live Photo's video shows the video (it showed the picture; ← → still step over it), and with
// extensions hidden the rename box holds the name without its extension, which goes back on (as in Explorer).
import { copyFileSync, existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'the right pane keeps its tab, a Live Photo video on its own, rename without the hidden extension'

export function setup() {
  const dir = freshFolder('data', 'choices')
  const pics = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Web', 'Screen')
  copyFileSync(path.join(pics, 'img100.jpg'), path.join(dir, 'IMG_0001.JPG'))
  copyFileSync(path.join(pics, 'img101.jpg'), path.join(dir, 'IMG_0002.JPG'))
  // (what the video holds does not matter here: which file is on show does)
  writeFileSync(path.join(dir, 'IMG_0001.MOV'), Buffer.alloc(4096, 1))
  // (three more files: under 6 in 10 pictures and videos, the folder opens in 詳細 — the keys below are for a list)
  for (const n of ['z1', 'z2', 'z3']) writeFileSync(path.join(dir, `${n}.txt`), `${n}\n`)
  const right = freshFolder('data', 'choices-right')
  writeFileSync(path.join(right, 'right.txt'), 'right\n')
  return { dir, right }
}

export const state = ({ dir, right }) => stateWith({ left: [dir], right: [right], single: false })

const second = `document.querySelectorAll('.pane')[1]`
const rightPath = `(${second}.querySelector('.crumb.last')?.dataset.path ?? '')`
const rightTabs = `${second}.querySelectorAll('.tab:not(.tab-leaving)').length`
const cursor = `(document.querySelector('.pane.active .row.cursor .name')?.textContent ?? '')`
const shown = `(document.querySelector('.ql-name')?.textContent ?? '')`
const counter = `(document.querySelector('.ql-counter')?.textContent ?? '')`

export default async function (app, check, { dir, right }) {
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length >= 6 && ${rightPath} !== ''`, 15_000)

  // ---- one pane, then two again: the right pane shows the tab it had ----
  check('(setup) the right pane on its folder', (await app.evaluate(rightPath)) === right, await app.evaluate(rightPath))
  await app.key('Ctrl+Shift+D')
  check('one pane', !!(await app.waitFor(`document.getElementById('panes').classList.contains('single')`, 3000)))
  await sleep(500)
  await app.key('Ctrl+Shift+D')
  check('two panes', !!(await app.waitFor(`!document.getElementById('panes').classList.contains('single')`, 3000)))
  await sleep(600)
  check('the right pane shows its folder again (not the home page)', (await app.evaluate(rightPath)) === right, await app.evaluate(rightPath))
  check('…and has no home tab added', (await app.evaluate(rightTabs)) === 1, String(await app.evaluate(rightTabs)))

  // ---- a Live Photo's video: Space on it shows it; ← → step over it ----
  await app.evaluate(`document.querySelector('.pane.active .list').focus(); 1`)
  await app.key('Home')
  await app.key('ArrowDown')
  await sleep(200)
  check('(setup) the cursor on the video', (await app.evaluate(cursor)) === 'IMG_0001.MOV', await app.evaluate(cursor))
  await app.key(' ')
  await app.waitFor(`!!document.querySelector('.ql-name')`, 5000)
  await sleep(300)
  check('Space on the video shows the video', (await app.evaluate(shown)) === 'IMG_0001.MOV', await app.evaluate(shown))
  check('…with its picture\'s number (1 / 5: the video is no stop)', (await app.evaluate(counter)) === '1 / 5', await app.evaluate(counter))
  check('…and the list\'s cursor stays on it', (await app.evaluate(cursor)) === 'IMG_0001.MOV', await app.evaluate(cursor))
  await app.key('ArrowRight')
  await sleep(300)
  check('→ goes on to the next picture', (await app.evaluate(shown)) === 'IMG_0002.JPG' && (await app.evaluate(counter)) === '2 / 5', `${await app.evaluate(shown)} ${await app.evaluate(counter)}`)
  await app.key('ArrowLeft')
  await sleep(300)
  check('← from there steps over the video', (await app.evaluate(shown)) === 'IMG_0001.JPG' && (await app.evaluate(counter)) === '1 / 5', `${await app.evaluate(shown)} ${await app.evaluate(counter)}`)
  await app.key('Escape')
  await sleep(400)
  await app.key('ArrowDown') // (from IMG_0001.JPG, where the viewer left the cursor)
  await sleep(200)
  await app.key(' ')
  await app.waitFor(`(${shown}) === 'IMG_0001.MOV'`, 5000)
  await app.key('ArrowLeft')
  await sleep(300)
  check('← from the video: its picture', (await app.evaluate(shown)) === 'IMG_0001.JPG', await app.evaluate(shown))
  await app.key('Escape')
  await sleep(400)

  // ---- extensions hidden: the rename box holds the name without it, and it goes back on ----
  const s = await app.settings()
  await s.evaluate(`window.explore.prefs.set({ extensions: 'hide' }); 1`)
  await s.evaluate('window.close(); 1').catch(() => undefined)
  s.page.close()
  await app.waitFor(`[...document.querySelectorAll('.pane.active .row .name')].some((n) => n.textContent === 'z3')`, 5000)
  await sleep(300)
  await app.evaluate(`document.querySelector('.pane.active .list').focus(); 1`)
  await app.key('End')
  await sleep(200)
  check('(setup) the cursor on z3 (shown without .txt)', (await app.evaluate(cursor)) === 'z3', await app.evaluate(cursor))
  await app.key('F2')
  const box = await app.waitFor(`(() => { const i = document.querySelector('.pane.active .rename-input'); return i ? { v: i.value, a: i.selectionStart, b: i.selectionEnd } : null })()`, 3000)
  check('the box holds the name without the extension, all of it picked', !!box && box.v === 'z3' && box.a === 0 && box.b === 2, JSON.stringify(box))
  await app.type('renamed')
  await app.key('Enter')
  const done = await app.waitFor(`[...document.querySelectorAll('.pane.active .row .name')].some((n) => n.textContent === 'renamed')`, 5000)
  await sleep(300)
  check('renamed: the extension went back on (renamed.txt)', !!done && existsSync(path.join(dir, 'renamed.txt')) && !existsSync(path.join(dir, 'z3.txt')), [existsSync(path.join(dir, 'renamed.txt')), existsSync(path.join(dir, 'z3.txt'))].join(' '))
}
