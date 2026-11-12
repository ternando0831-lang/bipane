// Going away, measured on every animation frame (2026-11-12): a dialog, a menu and the command palette came in with a
// fade and went in one frame; a toast coming or going made the others in the stack jump by its height.
// - the real element is out of the page at once (the keys, the focus and every selector see it gone, as before); a copy
//   of it fades where it was, with no empty frame in between, and is gone itself within a quarter of a second
// - the toasts make room and close up over several frames, one way only
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'going away: dialogs, menus and the palette fade; the toasts do not jump'

export function setup() {
  const dir = freshFolder('data', 'leave')
  mkdirSync(path.join(dir, 'pinned'))
  mkdirSync(path.join(dir, 'other'))
  writeFileSync(path.join(dir, 'pinned', 'a.txt'), 'a')
  return { dir }
}
export const state = ({ dir }) => stateWith({ left: [{ path: path.join(dir, 'pinned'), view: 'details', pinned: true }, path.join(dir, 'other')] })

// each frame for `ms`: how many of `sel` are in the page, and its copy on the way out (its opacity, what its field says)
const RECORDER = `
window.__lv = (sel, ms) => new Promise((resolve) => {
  const frames = []
  const t0 = performance.now()
  const one = () => {
    const copies = [...(document.getElementById('leaving')?.shadowRoot?.querySelectorAll(sel) ?? [])]
    frames.push({
      t: Math.round(performance.now() - t0),
      live: document.querySelectorAll(sel).length,
      copy: copies.length,
      o: copies.length ? Number(getComputedStyle(copies[0]).opacity) : null,
      val: copies[0]?.querySelector('input')?.value ?? null,
      w: copies.length ? Math.round(copies[0].firstElementChild?.getBoundingClientRect().width ?? copies[0].getBoundingClientRect().width) : null
    })
    if (performance.now() - t0 < ms) requestAnimationFrame(one)
    else resolve(frames)
  }
  requestAnimationFrame(one)
})
window.__toasts = (ms) => new Promise((resolve) => {
  const frames = []
  const t0 = performance.now()
  const one = () => {
    frames.push({
      t: Math.round(performance.now() - t0),
      toasts: [...document.querySelectorAll('#toasts > .toast')].map((el) => {
        const r = el.getBoundingClientRect()
        return { k: el.textContent, b: r.bottom, h: r.height, o: Number(getComputedStyle(el).opacity), gone: el.classList.contains('leaving') }
      })
    })
    if (performance.now() - t0 < ms) requestAnimationFrame(one)
    else resolve(frames)
  }
  requestAnimationFrame(one)
})
1`

const onList = `document.activeElement === document.querySelector('.pane.active .list')`

/** Record while `act` closes the thing that matches `sel`, and say how it went */
async function closing(app, check, what, sel, act) {
  const width = await app.evaluate(`Math.round((document.querySelector(${JSON.stringify(sel)})?.firstElementChild ?? document.querySelector(${JSON.stringify(sel)}))?.getBoundingClientRect().width ?? 0)`)
  await app.evaluate(`window.__lvP = window.__lv(${JSON.stringify(sel)}, 700); 1`)
  await sleep(80)
  await act()
  const frames = await app.evaluate('window.__lvP')
  const first = frames.findIndex((f) => f.live === 0)
  const after = first < 0 ? [] : frames.slice(first)
  const fading = after.filter((f) => f.copy > 0)
  const os = fading.map((f) => f.o)
  check(`${what}: was open, and is out of the page once closed`, frames[0]?.live > 0 && first > 0 && after.every((f) => f.live === 0), `first frame without it: ${first}`)
  check(`${what}: its copy is there in that very frame (no empty frame)`, after[0]?.copy > 0)
  check(`${what}: the copy fades over frames, never brighter again`, os.filter((o) => o > 0.02 && o < 0.98).length >= 2 && os.every((o, i) => i === 0 || o <= os[i - 1] + 0.001), os.map((o) => o.toFixed(2)).join(' '))
  check(`${what}: the copy looks like it (the same width)`, fading.length > 0 && fading.every((f) => Math.abs(f.w - width) <= 1), `${width} vs ${[...new Set(fading.map((f) => f.w))].join(',')}`)
  const last = fading[fading.length - 1]
  check(`${what}: the copy is gone within 250 ms`, fading.length > 0 && frames[frames.length - 1].copy === 0 && last.t - after[0].t <= 250, fading.length ? `${last.t - after[0].t} ms` : '')
  return fading
}

const span = (xs) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0)
function turnsBack(xs) {
  let dir = 0
  for (let i = 1; i < xs.length; i++) {
    const d = xs[i] - xs[i - 1]
    if (Math.abs(d) <= 0.5) continue
    if (dir && Math.sign(d) !== dir) return true
    dir = Math.sign(d)
  }
  return false
}
/** the values strictly between the first and the last (the steps of a move) */
const between = (xs) => new Set(xs.filter((x) => Math.abs(x - xs[0]) > 0.5 && Math.abs(x - xs[xs.length - 1]) > 0.5).map((x) => Math.round(x))).size

export default async function (app, check) {
  await app.waitFor(`document.querySelectorAll('.pane.active .tab').length === 2`, 15_000)
  await app.evaluate(`document.querySelector('.pane.active .list').focus(); 1`)
  await app.evaluate(RECORDER)
  await sleep(500) // (the layer's style sheets)
  check('the layer for the copies is there', await app.evaluate(`!!document.getElementById('leaving')?.shadowRoot`))

  // ---- the command palette ----
  await app.key('Ctrl+K')
  await app.waitFor(`!!document.querySelector('.pal-input')`, 3000)
  await sleep(300)
  await closing(app, check, 'palette', '.pal-overlay', () => app.key('Escape'))
  check('palette: the keyboard is back on the list', await app.evaluate(onList))

  // ---- a dialog, with something typed into it ----
  await app.key('Ctrl+K')
  await app.waitFor(`!!document.querySelector('.pal-input')`, 3000)
  await app.type('パターンで選択')
  await sleep(200)
  await app.key('Enter')
  check('dialog: it opened', !!(await app.waitFor(`!!document.querySelector('.dialog input')`, 3000)))
  await app.type('*.typed')
  await sleep(300)
  const dlg = await closing(app, check, 'dialog', '.overlay', () => app.key('Escape'))
  check('dialog: the copy keeps what was typed', dlg.length > 0 && dlg.every((f) => f.val === '*.typed'), [...new Set(dlg.map((f) => f.val))].join(','))
  check('dialog: the keyboard is back on the list', await app.evaluate(onList))

  // ---- a menu (the empty part of the list) ----
  const empty = await app.evaluate(`(() => { const l = document.querySelector('.pane.active .list').getBoundingClientRect(); return { x: Math.round(l.left + 60), y: Math.round(l.bottom - 60) } })()`)
  await app.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: empty.x, y: empty.y })
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: empty.x, y: empty.y, button: 'right', clickCount: 1 })
  check('menu: it opened', !!(await app.waitFor(`!!document.querySelector('.menu')`, 3000)))
  await sleep(300)
  await closing(app, check, 'menu', '.menu', () => app.key('Escape'))
  check('menu: the keyboard is back on the list', await app.evaluate(onList))

  // ---- toasts: one that stays 3 s (Ctrl+W on the pinned tab), then one under it that goes first (Ctrl+Z, nothing to undo) ----
  await app.evaluate(`document.querySelector('.pane.active .tab.pinned')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); 1`)
  await sleep(400)
  await app.evaluate(`document.querySelector('.pane.active .list').focus(); 1`)
  await app.key('Ctrl+W')
  const up = await app.waitFor(`document.querySelectorAll('#toasts > .toast').length === 1`, 3000)
  check('toasts: the first one came up', !!up)
  await sleep(400)
  await app.evaluate(`window.__tP = window.__toasts(3600); 1`)
  await sleep(80)
  await app.key('Ctrl+Z')
  const frames = await app.evaluate('window.__tP')
  const keys = [...new Set(frames.flatMap((f) => f.toasts.map((t) => t.k)))]
  check('toasts: two of them were up together', keys.length === 2 && frames.some((f) => f.toasts.length === 2), keys.join(' | '))
  if (keys.length === 2) {
    const older = frames[0].toasts[0]?.k
    const newer = keys.find((k) => k !== older)
    const olderB = frames.map((f) => f.toasts.find((t) => t.k === older)).filter(Boolean)
    const arrive = frames.findIndex((f) => f.toasts.some((t) => t.k === newer))
    const leaveAt = frames.findIndex((f) => f.toasts.some((t) => t.k === newer && t.gone))
    const goneAt = frames.findIndex((f, i) => i > arrive && !f.toasts.some((t) => t.k === newer))
    check('toasts: the newer one went first, the older one stayed', leaveAt > arrive && goneAt > leaveAt && frames[goneAt].toasts.some((t) => t.k === older))
    // making room: from the frame before the newer one came to where the older one rests above it
    const rise = frames.slice(Math.max(0, arrive - 1), leaveAt).map((f) => f.toasts.find((t) => t.k === older)?.b).filter((b) => b !== undefined)
    check('toasts: the older one makes room over frames', span(rise) > 20 && between(rise) >= 2 && !turnsBack(rise), `${span(rise).toFixed(0)} px in ${between(rise)} steps`)
    // closing up: while the newer one folds away under it
    const fall = frames.slice(leaveAt - 1, goneAt + 2).map((f) => f.toasts.find((t) => t.k === older)?.b).filter((b) => b !== undefined)
    check('toasts: it closes up over frames when the one under it goes', span(fall) > 20 && between(fall) >= 2 && !turnsBack(fall), `${span(fall).toFixed(0)} px in ${between(fall)} steps`)
    check('toasts: it ends where it began', Math.abs(fall[fall.length - 1] - olderB[0].b) < 1, `${olderB[0].b.toFixed(1)} → ${fall[fall.length - 1]?.toFixed(1)}`)
    const fade = frames.slice(leaveAt, goneAt).map((f) => f.toasts.find((t) => t.k === newer).o)
    check('toasts: the one going fades', fade.length >= 2 && fade[fade.length - 1] < 0.2 && fade.every((o, i) => i === 0 || o <= fade[i - 1] + 0.001), fade.map((o) => o.toFixed(2)).join(' '))
  }
  await app.waitFor(`document.querySelectorAll('#toasts > .toast').length === 0`, 5000)
  check('toasts: none is left over', (await app.evaluate(`document.querySelectorAll('#toasts > .toast').length`)) === 0)
}
