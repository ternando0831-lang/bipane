// E2 (0.14): files held over a folder while dragging open it, and the drop lands inside. Real mouse input (Windows'
// own drag and drop: CDP's synthetic events do not start one).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'spring-loaded folders while dragging'

export function setup() {
  const dir = freshFolder('data', 'drag')
  mkdirSync(path.join(dir, 'inbox'))
  writeFileSync(path.join(dir, 'letter.txt'), 'to file away')
  return { dir }
}
export const state = ({ dir }) => stateWith({ left: [dir] })

export default async function (app, check, { dir }) {
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length === 2`, 15_000)
  const from = await app.centerOf('.pane.active .row', 'letter.txt')
  const to = await app.centerOf('.pane.active .row', 'inbox')
  const r = await app.mouse('drag', from.x, from.y, { toX: to.x, toY: to.y, holdMs: 1600 })
  check('the drag ran', r === 'ok', r)
  const opened = await app.waitFor(`document.querySelector('.pane.active .crumb:last-of-type, .pane.active .crumb[data-path]:last-child')?.textContent.includes('inbox') || [...document.querySelectorAll('.pane.active .crumb')].some((c) => c.textContent === 'inbox')`, 5000)
  check('held over the folder: it opened', !!opened)
  await sleep(1000)
  check('dropped there: the file is inside the folder now', existsSync(path.join(dir, 'inbox', 'letter.txt')) && !existsSync(path.join(dir, 'letter.txt')))
}
