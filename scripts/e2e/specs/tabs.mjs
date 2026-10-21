// F7 タブの固定 (0.14): pinned from the tab's menu, at the left with its icon and the start of its name, not closed by Ctrl+W, kept by
// 他のタブを閉じる, and back at the next start although 起動時に開くもの is the home page.
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, launch, sleep, stateWith } from '../harness.mjs'

export const title = 'pinned tabs'

export function setup() {
  const dir = freshFolder('data', 'tabs')
  for (const n of ['one', 'two', 'three']) mkdirSync(path.join(dir, n))
  return { dir }
}

// (the first start brings these tabs back; the second one starts on the home page — set before it)
export const state = ({ dir }) => stateWith({ left: [path.join(dir, 'one'), path.join(dir, 'two'), path.join(dir, 'three')] })

/** right-click the tab whose title holds `name`, then click the menu item `label` */
async function tabMenu(app, name, label) {
  const at = await app.evaluate(`(() => { const t = [...document.querySelectorAll('.pane.active .tab')].find((x) => x.title.includes(${JSON.stringify(name)})); if (!t) return null; const b = t.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
  if (!at) return false
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'right', clickCount: 1 })
  const item = await app.waitFor(`(() => { const i = [...document.querySelectorAll('.menu-item, .flyout [role=menuitem]')].find((x) => x.textContent.includes(${JSON.stringify(label)})); if (!i) return null; const b = i.getBoundingClientRect(); return { x: b.left + 20, y: b.top + b.height / 2 } })()`, 3000)
  if (!item) return false
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: item.x, y: item.y, button: 'left', clickCount: 1 })
  return true
}

const tabsNow = `[...document.querySelectorAll('.pane.active .tab:not(.tab-leaving)')].map((t) => (t.classList.contains('pinned') ? '*' : '') + t.title.split('\\n')[0].split('\\\\').pop()).join(',')`

export default async function (app, check, { dir }) {
  await app.waitFor(`document.querySelectorAll('.pane.active .tab').length === 3`, 10_000)
  check('three tabs to start', (await app.evaluate(tabsNow)) === 'one,two,three', await app.evaluate(tabsNow))
  check('the menu pins the third tab', await tabMenu(app, 'three', 'タブを固定'))
  await sleep(400)
  check('a pinned tab goes to the left', (await app.evaluate(tabsNow)) === '*three,one,two', await app.evaluate(tabsNow))
  // (since R5, 2026-10-21: the icon and the start of the name — the icon alone could not tell folders apart)
  const pin = await app.evaluate(`(() => {
    const t = document.querySelector('.pane.active .tab.pinned')
    const l = t.querySelector('.tab-label')
    return { w: Math.round(t.getBoundingClientRect().width), label: Math.round(l.getBoundingClientRect().width), text: l.textContent, x: getComputedStyle(t.querySelector('.tab-close')).display }
  })()`)
  check('…its icon and the start of its name (narrower than a tab, no ×)', pin.w < 140 && pin.label > 0 && pin.label <= 80 && pin.text === 'three' && pin.x === 'none', JSON.stringify(pin))
  // Ctrl+W on it: it stays
  await app.evaluate(`[...document.querySelectorAll('.pane.active .tab')].find((t) => t.classList.contains('pinned')).click(); 1`)
  await sleep(200)
  await app.key('Ctrl+W')
  await sleep(500)
  check('Ctrl+W leaves a pinned tab', (await app.evaluate(tabsNow)).startsWith('*three'), await app.evaluate(tabsNow))
  // 他のタブを閉じる on "one": the pinned one stays too
  check('the menu closes the other tabs', await tabMenu(app, 'one', '他のタブを閉じる'))
  await sleep(600)
  check('…but not the pinned one', (await app.evaluate(tabsNow)) === '*three,one', await app.evaluate(tabsNow))

  // the next start (起動時に開くもの: home): the pinned tab first, then the home tab
  const s = await app.settings('startup')
  await s.evaluate(`window.explore.prefs.set({ startup: 'home' }); 1`)
  await app.waitFor(`true`, 500)
  await sleep(800)
  s.page.close()
  await app.close()
  const again = await launch({ name: 'tabs', keepProfile: true })
  try {
    await again.waitFor(`document.querySelectorAll('.pane.active .tab').length >= 2`, 10_000)
    const t2 = await again.evaluate(tabsNow)
    check('at the next start: the pinned tab, then home', t2.startsWith('*three,') && t2.split(',').length === 2, t2)
    const cur = await again.evaluate(`document.querySelector('.pane.active .tab.current')?.classList.contains('pinned')`)
    check('…and the home tab is the current one', cur === false, String(cur))
    const bad = again.logErrors()
    check('no errors in the second start\'s log', bad.length === 0, bad.slice(0, 2).join(' / '))
  } finally {
    await again.close()
  }
  void dir
}
