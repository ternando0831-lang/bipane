// The app starts, lists a folder, opens a file's preview, switches views, and its settings window comes up.
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'start, list, preview, settings'

export function setup() {
  const dir = freshFolder('data', 'smoke')
  mkdirSync(path.join(dir, 'sub'))
  writeFileSync(path.join(dir, 'hello.txt'), 'hello from the smoke test\n')
  writeFileSync(path.join(dir, 'readme.md'), '# Title\n\nSome *text*.\n')
  return { dir }
}

export const state = ({ dir }) => stateWith({ left: [dir], preview: true })

export default async function (app, check, { dir }) {
  const listed = await app.waitFor(`[...document.querySelectorAll('.row')].filter((r) => r.offsetParent).map((r) => r.textContent).join('|')`, 15_000)
  check('the folder is listed', !!listed && listed.includes('hello.txt') && listed.includes('sub'), listed?.slice(0, 120))

  const at = await app.centerOf('.row', 'hello.txt')
  await app.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 })
  await app.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 })
  const text = await app.waitFor(`document.querySelector('#preview')?.textContent.includes('hello from the smoke test')`, 10_000)
  check('the preview shows the text file', !!text)

  await app.key('Ctrl+Shift+2')
  const mode = await app.waitFor(`document.querySelector('.pane.active .list.mode-large') ? 'large' : ''`, 3000)
  check('Ctrl+Shift+2 switches to large icons', mode === 'large', mode)
  await app.key('Ctrl+Shift+6')

  const s = await app.settings()
  const cards = await s.evaluate(`document.querySelectorAll('#s-content .s-card').length`)
  check('the settings window opens with its cards', cards > 3, `${cards} cards`)
  await s.evaluate('window.close(); 1').catch(() => undefined)
  s.page.close()
  await sleep(300)
  void dir
}
