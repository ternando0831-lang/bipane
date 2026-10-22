// R5 (2026-10-21): the fifth look's changes a user meets — the navigation pane by the keyboard (F6), 上へ from a drive's
// top to the home page, a name taken answered item by item (and the files a folder merge meets counted), a rename onto a
// name taken offering "(2)", Ctrl+Z selecting what came back, and the drag out offering a move (the shell's own drag:
// Electron's offered copy and link only).
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { E2E_ROOT, REPO, freshFolder, ps, restoreBinned, sleep, stateWith } from '../harness.mjs'

export const title = 'navigation pane keys, up to home, conflicts per item, rename to "(2)", undo selects, drag out moves'

export function setup() {
  const root = freshFolder('data', 'r5')
  const src = path.join(root, 'src')
  const dst = path.join(root, 'dst')
  for (const d of [src, dst, path.join(src, 'F'), path.join(dst, 'F')]) mkdirSync(d, { recursive: true })
  writeFileSync(path.join(src, 'x.txt'), 'new-x')
  writeFileSync(path.join(src, 'y.txt'), 'new-y')
  writeFileSync(path.join(src, 'F', 'a.txt'), 'new-a')
  writeFileSync(path.join(src, 'F', 'b.txt'), 'new-b')
  writeFileSync(path.join(dst, 'x.txt'), 'old-x')
  writeFileSync(path.join(dst, 'y.txt'), 'old-y')
  writeFileSync(path.join(dst, 'F', 'a.txt'), 'old-a')
  // (dragged out at the end; no name of the other side: no question about it)
  writeFileSync(path.join(src, 'carry.txt'), 'dragged out')
  return { root, src, dst }
}
// (nothing to the user's recycle bin from what a copy replaces; Delete without a question)
export const state = ({ src, dst }) => stateWith({ left: [src], right: [dst], prefs: { binReplaced: false, confirmTrash: 'never' } })

const active = (sel) => `document.querySelector('.pane.active ${sel}')`
const names = (pane) => `[...document.querySelectorAll('.pane[data-index="${pane}"] .row .name')].map((n) => n.textContent).sort().join(',')`

/** The drop probe (native\test-tools\DropProbe.cs), built into the checks' tools folder once for each version of its
 *  source: the folder is every checkout's, so the name says which (a probe built before a change was used after it) */
function probeExe() {
  const source = path.join(REPO, 'native', 'test-tools', 'DropProbe.cs')
  const exe = path.join(E2E_ROOT, 'tools', `DropProbe-${createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 12)}.exe`)
  if (existsSync(exe)) return exe
  mkdirSync(path.dirname(exe), { recursive: true })
  const csc = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  execFileSync(csc, ['-nologo', '-target:winexe', '-platform:x64', `-out:${exe}`, source])
  return exe
}

/** Who is in front, and under the press and the drop of a real drag (screen pixels), said with the drag's result: a
 *  drop that went elsewhere says why (win\zorder.ps1) */
function windowsAt(app, probePid, points) {
  try {
    const at = points.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(';')
    const z = JSON.parse(ps('zorder.ps1', ['-Count', 3, '-At', at, '-Pids', [app.pid, probePid].filter(Boolean).join(',')]))
    const who = (w) => (!w ? 'none' : w.pid === app.pid ? 'Bipane' : w.pid === probePid ? 'probe' : `${w.exe}:${w.title.slice(0, 24)}`)
    const own = (pid, title) => z.mine.find((w) => w.pid === pid && w.title.includes(title))
    const main = own(app.pid, 'Bipane')
    const probe = probePid ? own(probePid, 'bipane-e2e-drop-probe') : null
    const said = [`fg=${who(z.fg)}`, `press=${who(z.at[0]?.w)}`, `drop=${who(z.at[1]?.w)}`, `Bipane z=${main?.z ?? '-'}`]
    if (probePid) said.push(probe ? `probe z=${probe.z}${probe.topmost ? ' topmost' : ' NOT topmost'}${probe.cloaked ? ' cloaked' : ''}` : 'probe: no window')
    said.push(`top: ${z.top.map(who).join(', ')}`)
    return said.join('; ')
  } catch (err) {
    return `zorder: ${String(err).slice(0, 120)}`
  }
}

export default async function (app, check, { src, dst }) {
  await app.waitFor(`document.querySelectorAll('.pane[data-index="0"] .row').length === 4 && document.querySelectorAll('.pane[data-index="1"] .row').length === 3`, 15_000)
  await app.evaluate(`document.querySelector('.pane[data-index="0"] .list').focus(); 1`)

  // ---- the navigation pane by the keyboard ----
  await app.key('F6')
  const inNav = await app.waitFor(`document.activeElement?.closest('#sidebar') && document.activeElement.getAttribute('role') === 'treeitem' ? document.activeElement.textContent : null`, 3000)
  check('F6: the keyboard goes to a row of the navigation pane', !!inNav, String(inNav))
  await app.key('ArrowDown')
  const next = await app.evaluate(`document.activeElement?.closest('#sidebar') ? document.activeElement.textContent : null`)
  check('↓ there: the next row', !!next && next !== inNav, `${inNav} → ${next}`)
  await app.key('Escape')
  check('Esc: back to the list', await app.evaluate(`document.activeElement === document.querySelector('.pane.active .list')`))

  // ---- a name taken, item by item: x replaced, y kept, F merged (one of its files meets one) ----
  await app.evaluate(`document.querySelector('.pane[data-index="0"] .list').focus(); 1`)
  await app.key('Ctrl+A')
  await sleep(200)
  await app.key('Shift+F5')
  const asked = await app.waitFor(`[...document.querySelectorAll('.dialog .btn')].some((b) => b.textContent === '項目ごとに選ぶ…')`, 8000)
  check('a name taken: 項目ごとに選ぶ… is offered', !!asked)
  const merge = await app.evaluate(`[...document.querySelectorAll('.dialog .conflict-row')].find((r) => r.querySelector('.conflict-name').textContent === 'F')?.textContent ?? ''`)
  check('the folder: how many of its files meet one', merge.includes('同じ名前のファイル 1 個'), merge)
  await app.evaluate(`[...document.querySelectorAll('.dialog .btn')].find((b) => b.textContent === '項目ごとに選ぶ…').click(); 1`)
  const each = await app.waitFor(`document.querySelectorAll('.dialog.conflict-each select').length`, 5000)
  check('項目ごとに選ぶ: a choice for each of the three', each === 3, String(each))
  await app.evaluate(`(() => {
    for (const r of document.querySelectorAll('.dialog.conflict-each .conflict-row')) {
      const n = r.querySelector('.conflict-name').textContent
      r.querySelector('select').value = n === 'y.txt' ? 'skip' : 'overwrite'
    }
    document.querySelector('.dialog.conflict-each .btn.primary').click()
    return 1
  })()`)
  await app.waitFor(`!document.querySelector('.dialog')`, 10_000)
  await sleep(1500)
  const got = ['x.txt', 'y.txt', path.join('F', 'a.txt'), path.join('F', 'b.txt')].map((n) => (existsSync(path.join(dst, n)) ? readFileSync(path.join(dst, n), 'utf8') : '-'))
  check('each as chosen: x replaced, y kept, F merged', got.join(',') === 'new-x,old-y,new-a,new-b', got.join(','))

  // ---- a rename onto a name taken: "(2)" offered ----
  await app.evaluate(`document.querySelector('.pane[data-index="1"] .list').focus(); 1`)
  await app.waitFor(`document.querySelector('.pane[data-index="1"]').classList.contains('active')`, 3000)
  const xRow = await app.centerOf('.pane[data-index="1"] .row', 'x.txt')
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: xRow.x, y: xRow.y, button: 'left', clickCount: 1 })
  await sleep(300)
  await app.key('F2')
  const editing = await app.waitFor(`!!${active('.rename-input')}`, 3000)
  check('F2: the name is edited in its row', !!editing)
  await app.evaluate(`(() => { const i = ${active('.rename-input')}; i.value = 'y.txt'; i.dispatchEvent(new Event('input')); return 1 })()`)
  await app.key('Enter')
  const offer = await app.waitFor(`[...document.querySelectorAll('.dialog .btn')].find((b) => b.textContent.includes('y (2).txt'))?.textContent ?? null`, 5000)
  check('onto a name taken: 「y (2).txt」 is offered', !!offer, String(offer))
  if (offer) await app.evaluate(`[...document.querySelectorAll('.dialog .btn')].find((b) => b.textContent.includes('y (2).txt')).click(); 1`)
  await sleep(1200)
  check('…and taken: x.txt is y (2).txt', existsSync(path.join(dst, 'y (2).txt')) && !existsSync(path.join(dst, 'x.txt')))

  // ---- Ctrl+Z selects what came back ----
  await app.waitFor(`${names(1)}.includes('y.txt')`, 5000)
  const yRow = await app.centerOf('.pane[data-index="1"] .row', 'y.txt')
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: yRow.x, y: yRow.y, button: 'left', clickCount: 1 })
  await sleep(300)
  await app.key('Delete')
  const gone = await app.waitFor(`!${names(1)}.split(',').includes('y.txt')`, 8000)
  check('Delete: y.txt to the recycle bin', !!gone && !existsSync(path.join(dst, 'y.txt')))
  // (the undo toast's own button is not pressed: Ctrl+Z on the list)
  await app.evaluate(`document.querySelector('.pane[data-index="1"] .list').focus(); 1`)
  await app.key('Ctrl+Z')
  const picked = await app.waitFor(`(() => { const s = [...document.querySelectorAll('.pane[data-index="1"] .row.selected .name')].map((n) => n.textContent); return s.length === 1 && s[0] === 'y.txt' ? s[0] : null })()`, 10_000)
  check('Ctrl+Z: y.txt is back, and selected', !!picked && existsSync(path.join(dst, 'y.txt')))

  // ---- the drag out: the shell's own drag, which offers a move (from the left pane's folder, as it opened) ----
  await app.waitFor(`${names(0)}.split(',').includes('carry.txt')`, 5000)
  const win = await app.evaluate(`({ x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight, s: window.devicePixelRatio })`)
  // the probe over the right part of the window, kept on top (the drag starts at a row of the left pane)
  const pw = Math.round(360 * win.s)
  const ph = Math.round(260 * win.s)
  const px = Math.round((win.x + win.w) * win.s) - pw - Math.round(40 * win.s)
  const py = Math.round(win.y * win.s) + Math.round(160 * win.s)
  const said = path.join(app.dir, 'drop.txt')
  rmSync(said, { force: true })
  // the window in front before the probe comes over it: the test window, started in the background, was often under
  // another app's, and with the probe in front it could not be brought forward (EmWin.Front, win\win.cs)
  const fronted = app.front()
  const probe = spawn(probeExe(), [said, 'bipane-e2e-drop-probe', px, py, pw, ph], { stdio: 'ignore' })
  await sleep(1500)
  const from = await app.centerOf('.pane[data-index="0"] .row', 'carry.txt')
  check('the item to drag is on show', !!from)
  if (from) {
    const to = { x: (px + pw / 2) / win.s - win.x, y: (py + ph / 2) / win.s - win.y }
    const points = [from, to].map((p) => ({ x: (win.x + p.x) * win.s, y: (win.y + p.y) * win.s }))
    const before = windowsAt(app, probe.pid, points)
    const r = await app.mouse('drag', from.x, from.y, { toX: to.x, toY: to.y, holdMs: 500, dropPid: probe.pid })
    check('the drag ran', r === 'ok', r)
    const until = Date.now() + 8000
    while (!existsSync(said) && Date.now() < until) await sleep(200)
    const text = existsSync(said) ? readFileSync(said, 'utf8') : ''
    const allowed = Number(/allowed=(\d+)/.exec(text)?.[1] ?? -1)
    check('dropped outside: the drag offers a move (the shell\'s drag, not Electron\'s copy and link)', allowed >= 0 && (allowed & 2) !== 0, `allowed=${allowed}; front: ${fronted}; before: ${before}`)
    check('…the item it carried, and nothing gone from where it was (the probe copies nothing)', text.includes(path.join(src, 'carry.txt')) && existsSync(path.join(src, 'carry.txt')))
  }
  try {
    probe.kill()
  } catch {
    /* gone after the drop */
  }

  // ---- dropped on the navigation pane's ごみ箱: into the recycle bin (teardown takes it back out) ----
  await app.waitFor(`${names(0)}.split(',').includes('carry.txt')`, 5000)
  const carry = await app.centerOf('.pane[data-index="0"] .row', 'carry.txt')
  const bin = await app.centerOf('#sidebar .side-item', 'ごみ箱')
  check('the item and the navigation pane\'s ごみ箱 are on show', !!carry && !!bin)
  if (carry && bin) {
    const before = windowsAt(app, 0, [carry, bin].map((p) => ({ x: (win.x + p.x) * win.s, y: (win.y + p.y) * win.s })))
    const r = await app.mouse('drag', carry.x, carry.y, { toX: bin.x, toY: bin.y, holdMs: 300 })
    check('the drag to ごみ箱 ran', r === 'ok', r)
    const binned = await app.waitFor(`!${names(0)}.split(',').includes('carry.txt')`, 8000)
    check('dropped on ごみ箱: the file went to the recycle bin', !!binned && !existsSync(path.join(src, 'carry.txt')), `before: ${before}`)
    const listed = await app.evaluate(`window.explore.fs.trashList(${JSON.stringify(src)}, 50).then((l) => l.some((i) => i.path.endsWith('carry.txt')))`)
    check('…and is in it', !!listed)
  }

  // ---- 上へ from a drive's top: the home page ----
  await app.evaluate(`document.querySelector('.pane[data-index="0"] .list').focus(); 1`)
  await app.key('Ctrl+L')
  await app.waitFor(`document.activeElement?.tagName === 'INPUT'`, 3000)
  await app.evaluate(`(() => { const i = document.activeElement; i.value = 'C:\\\\'; i.dispatchEvent(new Event('input')); return 1 })()`)
  await app.key('Enter')
  const atC = await app.waitFor(`document.querySelectorAll('.pane[data-index="0"] .row').length > 4`, 10_000)
  check('C:\\ opened', !!atC)
  await app.evaluate(`document.querySelector('.pane[data-index="0"] .list').focus(); 1`)
  await app.key('Alt+ArrowUp')
  const home = await app.waitFor(`document.querySelector('.pane[data-index="0"]').classList.contains('on-home')`, 5000)
  check('Alt+↑ at C:\\: the home page', !!home)
}

export async function teardown(app) {
  await restoreBinned(app, path.join(E2E_ROOT, 'data', 'r5'))
}
