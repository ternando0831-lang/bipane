// Closing a tab, measured on every animation frame (2026-10-10, the user: the tab-closing animation was still off):
// - the tab at the right end: ◀ ▶ ▾ came up for a moment (the closed tab hung 2 px past the strip) and every tab jumped
//   30 px right and back
// - Ctrl+W on a full row: the tabs right of the closed one closed up, then were pushed back right as all widened
// - the only tab: the home tab taking its place came up beside it, and the + jumped 240 px right and back
// - closed with the mouse: the others keep their widths while the pointer is on the row, and widen once it leaves
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'closing a tab: nothing jumps, nothing goes back and forth'

const NAMES = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf']

export function setup() {
  const dir = freshFolder('data', 'tabclose')
  for (const n of NAMES) mkdirSync(path.join(dir, n))
  return { dir }
}

/** `n` tabs in one pane, the current one `cur` */
function tabsState(dir, n, cur) {
  const s = stateWith({ left: NAMES.slice(0, n).map((x) => path.join(dir, x)) })
  s.panes[0].active = cur
  return s
}
export const state = ({ dir }) => tabsState(dir, 2, 1)

// each frame for `ms`: every tab (its name, left, width, opacity, closing or not), the + button, the arrows
const RECORDER = `
window.__rec = (ms) => new Promise((resolve) => {
  const bar = document.querySelector('.pane.active .tabbar')
  const strip = bar.querySelector('.tabstrip')
  const add = bar.querySelector('.tab-add')
  const frames = []
  const t0 = performance.now()
  const one = () => {
    frames.push({
      t: Math.round(performance.now() - t0),
      hover: bar.matches(':hover'),
      arrows: bar.classList.contains('overflow'),
      add: add.getBoundingClientRect().left,
      tabs: [...strip.querySelectorAll('.tab')].map((el) => {
        const r = el.getBoundingClientRect()
        return { k: el.querySelector('.tab-label').textContent, x: r.left, w: r.width, o: Number(getComputedStyle(el).opacity), gone: el.classList.contains('tab-leaving') }
      })
    })
    if (performance.now() - t0 < ms) requestAnimationFrame(one)
    else resolve(frames)
  }
  requestAnimationFrame(one)
})
1`

const tabAt = (k) => `[...document.querySelectorAll('.pane.active .tab')].find((t) => t.querySelector('.tab-label').textContent === ${JSON.stringify(k)})`
const centerOf = (app, expr) =>
  app.evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
const mouse = (app, type, at, button = 'none') => app.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button, clickCount: button === 'none' ? 0 : 1 })

/** A fresh strip of `n` tabs (the saved state written, the page's own save switched off, read again) */
async function fresh(app, dir, n, cur) {
  await app.evaluate(`localStorage.setItem('explore-me:state', ${JSON.stringify(JSON.stringify(tabsState(dir, n, cur)))}); Storage.prototype.setItem = function () {}; location.reload(); 1`)
  await sleep(800)
  await app.waitFor('!!window.explore && document.readyState === "complete" && document.querySelector("#app.ready")', 20_000)
  await app.waitFor(`document.querySelectorAll('.pane.active .tab').length === ${n}`, 10_000)
  // the pointer on the list, off the tab row
  const list = await centerOf(app, `document.querySelector('.pane.active .list') || document.querySelector('.pane.active .home')`)
  await mouse(app, 'mouseMoved', list)
  await sleep(600)
  await app.evaluate(RECORDER)
}

/** Record `ms` of frames while `act` runs */
async function record(app, act, ms = 1300) {
  await app.evaluate(`window.__recP = window.__rec(${ms}); 1`)
  await sleep(60)
  await act()
  return app.evaluate('window.__recP')
}

const span = (xs) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0)
/** a tab's edge over the frames it is on the strip */
const edge = (frames, k, f) => frames.map((fr) => fr.tabs.find((t) => t.k === k)).filter(Boolean).map(f)
/** where a list of positions turns back (moving more than half a pixel one way, then the other) */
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
/** the tabs that stay: none turns back (their left edges, their right edges) */
function oneWay(frames, closed) {
  const keys = [...new Set(frames.flatMap((f) => f.tabs.map((t) => t.k)))].filter((k) => !closed.includes(k))
  const bad = keys.filter((k) => turnsBack(edge(frames, k, (t) => t.x)) || turnsBack(edge(frames, k, (t) => t.x + t.w)))
  return { ok: bad.length === 0, detail: bad.length ? `turned back: ${bad.join(', ')}` : '' }
}
/** the closed tab's left edge while it can still be seen */
const closedDrift = (frames, k) => span(edge(frames, k, (t) => (t.gone && t.o > 0.05 ? t.x : null)).filter((x) => x !== null))

/** Afterwards: no closed tab left, nothing held or moving, the tabs sharing the row evenly */
async function settled(app) {
  await sleep(400)
  return app.evaluate(`(() => {
    const tabs = [...document.querySelectorAll('.pane.active .tabstrip > *')]
    const widths = tabs.filter((t) => !t.classList.contains('pinned')).map((t) => t.getBoundingClientRect().width)
    return {
      ok: !tabs.some((t) => t.classList.contains('tab-leaving') || t.getAttribute('style') || t.getAnimations().length) && Math.max(...widths) - Math.min(...widths) < 0.5,
      detail: tabs.map((t) => t.querySelector('.tab-label').textContent + ' ' + Math.round(t.getBoundingClientRect().width) + (t.getAttribute('style') ? ' [' + t.getAttribute('style') + ']' : '') + (t.getAnimations().length ? ' (moving)' : '')).join(', ')
    }
  })()`)
}

export default async function (app, check, { dir }) {
  // 1. two tabs at full width, Ctrl+W on the second (at the right end)
  await fresh(app, dir, 2, 1)
  let frames = await record(app, () => app.key('Ctrl+W'))
  check('the right end, Ctrl+W: ◀ ▶ ▾ never come up', !frames.some((f) => f.arrows))
  check('…the tab left of it does not move', span(edge(frames, 'alpha', (t) => t.x)) < 0.5, `${span(edge(frames, 'alpha', (t) => t.x)).toFixed(1)} px`)
  check('…the + only moves left', !turnsBack(frames.map((f) => f.add)))
  let end = await settled(app)
  check('…then nothing is left over', end.ok, end.detail)

  // 2. the same with the ×, the pointer staying on the row a while
  await fresh(app, dir, 2, 0)
  const x2 = await centerOf(app, `${tabAt('bravo')}?.querySelector('.tab-close')`)
  frames = await record(app, async () => {
    await mouse(app, 'mouseMoved', { x: x2.x - 30, y: x2.y })
    await mouse(app, 'mouseMoved', x2)
    await sleep(30)
    await mouse(app, 'mousePressed', x2, 'left')
    await mouse(app, 'mouseReleased', x2, 'left')
    await sleep(500)
    await mouse(app, 'mouseMoved', { x: x2.x, y: x2.y + 120 })
  })
  check('the right end, ×: ◀ ▶ ▾ never come up', !frames.some((f) => f.arrows))
  check('…the tab left of it does not move', span(edge(frames, 'alpha', (t) => t.x)) < 0.5, `${span(edge(frames, 'alpha', (t) => t.x)).toFixed(1)} px`)
  end = await settled(app)
  check('…then nothing is left over', end.ok, end.detail)

  // 3. seven tabs sharing the row, Ctrl+W on the second
  await fresh(app, dir, 7, 1)
  const w7 = await app.evaluate(`${tabAt('alpha')}.getBoundingClientRect().width`)
  check('seven tabs share the row (narrower than 240)', w7 < 236, `${w7.toFixed(1)} px`)
  frames = await record(app, () => app.key('Ctrl+W'))
  let way = oneWay(frames, ['bravo'])
  check('a full row, Ctrl+W on the second: no tab goes back and forth', way.ok, way.detail)
  check('…the closed tab does not drift while it can be seen', closedDrift(frames, 'bravo') < 0.5, `${closedDrift(frames, 'bravo').toFixed(1)} px`)
  check('…◀ ▶ ▾ never come up', !frames.some((f) => f.arrows))
  check('…the + does not move', span(frames.map((f) => f.add)) < 1, `${span(frames.map((f) => f.add)).toFixed(1)} px`)
  end = await settled(app)
  check('…then the six share the row evenly, nothing left over', end.ok, end.detail)

  // 4. the last of the seven
  await fresh(app, dir, 7, 6)
  frames = await record(app, () => app.key('Ctrl+W'))
  way = oneWay(frames, ['golf'])
  check('a full row, Ctrl+W on the last: no tab goes back and forth', way.ok, way.detail)
  check('…it fades where it stands', closedDrift(frames, 'golf') < 0.5, `${closedDrift(frames, 'golf').toFixed(1)} px`)
  check('…◀ ▶ ▾ never come up, the + does not move', !frames.some((f) => f.arrows) && span(frames.map((f) => f.add)) < 1, `${span(frames.map((f) => f.add)).toFixed(1)} px`)
  end = await settled(app)
  check('…then nothing is left over', end.ok, end.detail)

  // 4b. the same with a long frame right after the press (the PC busy): the fade began late while the next step was
  // timed from the press, and the tabs left of it widened while it could be seen (2026-10-11: 6 times in 10, 140 px)
  await fresh(app, dir, 7, 6)
  frames = await record(app, async () => {
    await app.key('Ctrl+W')
    await app.evaluate(`(() => { const t = performance.now(); while (performance.now() - t < 120) {} return 1 })()`)
  })
  check('…after a long frame too, it fades where it stands', closedDrift(frames, 'golf') < 0.5, `${closedDrift(frames, 'golf').toFixed(1)} px`)
  end = await settled(app)
  check('…then nothing is left over', end.ok, end.detail)

  // 5. the × of the fourth, with the mouse: widths kept while the pointer is on the row, widened once it leaves
  await fresh(app, dir, 7, 0)
  const x4 = await centerOf(app, `${tabAt('delta')}?.querySelector('.tab-close')`)
  frames = await record(
    app,
    async () => {
      await mouse(app, 'mouseMoved', { x: x4.x - 30, y: x4.y })
      await mouse(app, 'mouseMoved', x4)
      await sleep(30)
      await mouse(app, 'mousePressed', x4, 'left')
      await mouse(app, 'mouseReleased', x4, 'left')
      await sleep(700)
      await mouse(app, 'mouseMoved', { x: x4.x, y: x4.y + 120 })
    },
    1500
  )
  check('the × on a full row: the closed tab does not drift while it can be seen', closedDrift(frames, 'delta') < 0.5, `${closedDrift(frames, 'delta').toFixed(1)} px`)
  const onRow = frames.filter((f) => f.hover && f.t > 400)
  const keptW = onRow.flatMap((f) => f.tabs.filter((t) => !t.gone).map((t) => t.w))
  check('…while the pointer is on the row, the others keep their widths', onRow.length > 5 && span(keptW) < 0.5, `${onRow.length} frames, widths ${span(keptW).toFixed(1)} px apart`)
  const last = frames[frames.length - 1].tabs.map((t) => t.w)
  check('…once it leaves, they widen', last.length === 6 && Math.min(...last) > w7 + 5, last.map((w) => w.toFixed(0)).join(' '))
  end = await settled(app)
  check('…then nothing is left over', end.ok, end.detail)

  // 6. the only tab: a home tab takes its place at once
  await fresh(app, dir, 1, 0)
  frames = await record(app, () => app.key('Ctrl+W'))
  check('the only tab: the home tab takes its place at once', !frames.some((f) => f.tabs.length > 1) && span(frames.map((f) => f.add)) < 1, `+ moved ${span(frames.map((f) => f.add)).toFixed(1)} px`)
  const home = await app.evaluate(`document.querySelectorAll('.pane.active .tab').length === 1 && document.querySelector('.pane.active').classList.contains('on-home')`)
  check('…and it is the home page', home === true, String(home))

  // 7. Ctrl+W three times, 300 ms apart (each one stopping the last where it was)
  await fresh(app, dir, 7, 1)
  frames = await record(
    app,
    async () => {
      for (let i = 0; i < 3; i++) {
        await app.key('Ctrl+W')
        await sleep(300)
      }
    },
    2200
  )
  check('Ctrl+W three times: ◀ ▶ ▾ never come up', !frames.some((f) => f.arrows))
  end = await settled(app)
  check('…then nothing is left over', end.ok, end.detail)
}
