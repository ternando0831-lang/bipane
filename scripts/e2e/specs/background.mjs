// 背景の画像 behind the whole window (0.14): the frame and the panels show it; 「一覧とホームだけ」 as before; a blur is
// made once as a picture of its own; high contrast shows none (not checked here: needs Windows' setting).
import { copyFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'background picture behind the whole window, its scope and blur'

export function setup() {
  const dir = freshFolder('data', 'background')
  const pic = path.join(dir, 'wall.jpg')
  copyFileSync('C:\\Windows\\Web\\Screen\\img100.jpg', pic)
  return { dir, pic }
}

export const state = ({ dir, pic }) => stateWith({ left: [dir], right: [dir], single: false, preview: true, prefs: { bgImage: pic, bgOpacity: 0.4, theme: 'dark' } })

const bgOf = (sel) => `getComputedStyle(document.querySelector(${JSON.stringify(sel)})).backgroundImage`

export default async function (app, check) {
  await app.waitFor(`document.documentElement.classList.contains('has-bg')`, 10_000)
  const cls = await app.evaluate(`document.documentElement.className`)
  check('the whole window is the default scope', /\bbg-window\b/.test(cls), cls)
  for (const [name, sel] of [
    ['the frame (body)', 'body'],
    ['the navigation', '#sidebar'],
    ['the list', '.pane.active .list'],
    ['the status bar', '.pane.active .statusbar'],
    ['the preview', '#preview']
  ]) {
    const bg = await app.evaluate(bgOf(sel))
    check(`${name} shows the picture`, typeof bg === 'string' && bg.includes('wall.jpg'), String(bg).slice(0, 90))
  }
  // the list and the frame show one picture fixed to the window: the list's layer is `fixed`
  const attach = await app.evaluate(`getComputedStyle(document.querySelector('.pane.active .list')).backgroundAttachment`)
  check('fixed to the window', String(attach).includes('fixed'), attach)
  app.screenshot('window-dark.png')

  // 「一覧とホームだけ」 (before 0.14): the frame and the navigation go plain
  const s = await app.settings('advanced')
  await s.evaluate(`window.explore.prefs.set({ bgScope: 'list' }); 1`)
  const plain = await app.waitFor(`!document.documentElement.classList.contains('bg-window') && !${bgOf('body')}.includes('wall.jpg')`, 5000)
  check('lists and Home only: the frame is plain again', !!plain)
  const stillList = await app.evaluate(bgOf('.pane.active .list'))
  check('…and the lists keep the picture', String(stillList).includes('wall.jpg'))
  await s.evaluate(`window.explore.prefs.set({ bgScope: 'window', bgBlur: 12, bgFrameOpacity: 0.6 }); 1`)
  const blurred = await app.waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--bg-image').startsWith('url("data:image/webp')`, 15_000)
  check('a blur makes a picture of its own (once)', !!blurred)
  const veils = await app.evaluate(`[getComputedStyle(document.documentElement).getPropertyValue('--bg-veil'), getComputedStyle(document.documentElement).getPropertyValue('--bg-veil-frame')].join('|')`)
  check('the frame has a strength of its own', veils === '60%|40%', veils)
  await sleep(400)
  app.screenshot('window-dark-blur.png')
  // light theme as well (no Mica: the picture is still there)
  await s.evaluate(`window.explore.prefs.set({ theme: 'light', bgBlur: 0 }); 1`)
  await app.waitFor(`document.documentElement.dataset.theme === 'light'`, 5000)
  await sleep(600)
  const light = await app.evaluate(bgOf('body'))
  check('light theme: the frame shows it too', String(light).includes('wall.jpg'), String(light).slice(0, 60))
  app.screenshot('window-light.png')
  // none: everything as before
  await s.evaluate(`window.explore.prefs.set({ bgImage: '' }); 1`)
  const none = await app.waitFor(`!document.documentElement.classList.contains('has-bg') && !document.documentElement.classList.contains('bg-window')`, 5000)
  check('no picture: nothing left of it', !!none)
  s.page.close()
}
