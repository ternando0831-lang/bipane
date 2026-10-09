// 0.14's operations, through the command palette as a user runs them: F3 パターンで選択, F2 新しいフォルダーにまとめる,
// F4 画像を回転 (a JPEG's tag; a PNG's pixels) and its undo, 画像を変換, F5 ブロックの解除, F6 中身が同じファイル (the main
// process's sieve), B3 a server that is not there.
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, ps, restoreBinned, sleep, stateWith } from '../harness.mjs'

export const title = 'select by pattern, new folder from selection, rotate, convert, unblock, duplicates'

export function setup() {
  const dir = freshFolder('data', 'ops')
  for (const n of ['a.txt', 'b.txt', 'c.log']) writeFileSync(path.join(dir, n), n)
  copyFileSync('C:\\Windows\\Web\\Screen\\img105.jpg', path.join(dir, 'plain.jpg'))
  ps('oriented-jpeg.ps1', ['-Src', 'C:\\Windows\\Web\\Screen\\img105.jpg', '-Out', path.join(dir, 'tagged.jpg'), '-Orientation', '1'])
  // the internet's mark, as a browser leaves it
  writeFileSync(path.join(dir, 'download.txt'), 'from the web')
  writeFileSync(path.join(dir, 'download.txt') + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n')
  // duplicates: two the same, one of the same size but other bytes
  const dupes = freshFolder('data', 'ops-dupes')
  const blob = Buffer.alloc(200_000, 7)
  writeFileSync(path.join(dupes, 'one.bin'), blob)
  writeFileSync(path.join(dupes, 'two.bin'), blob)
  const other = Buffer.from(blob)
  other[150_000] = 8
  writeFileSync(path.join(dupes, 'three.bin'), other)
  return { dir, dupes }
}

export const state = ({ dir }) => ({ ...stateWith({ left: [dir] }), columns: { visible: ['name', 'mtime', 'dims'], widths: {} } })

async function runCommand(app, label) {
  await app.key('Ctrl+K')
  await app.waitFor(`!!document.querySelector('.pal-input')`, 3000)
  await app.type(label)
  await sleep(200)
  await app.key('Enter')
}
const selectedNames = `[...document.querySelectorAll('.pane.active .row.selected .name')].map((n) => n.textContent).sort().join(',')`
const dimsOf = (name) => `(() => { const r = [...document.querySelectorAll('.pane.active .row')].find((x) => x.querySelector('.name')?.textContent.startsWith(${JSON.stringify(name)})); return r?.querySelector('.col-dims')?.textContent || null })()`

export default async function (app, check, { dir, dupes }) {
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length >= 6`, 15_000)
  await app.evaluate(`document.querySelector('.pane.active .list').focus(); 1`)

  // ---- F3: パターンで選択 ----
  await runCommand(app, 'パターンで選択')
  const asked = await app.waitFor(`!!document.querySelector('.dialog input')`, 3000)
  check('F3: the pattern is asked for', !!asked)
  await app.type('*.txt')
  await app.key('Enter')
  const sel = await app.waitFor(`(${selectedNames}) || null`, 3000)
  check('F3: *.txt selects the text files', sel === 'a.txt,b.txt,download.txt', String(sel))

  // ---- F2: 新しいフォルダーにまとめる (a.txt and b.txt: select them by pattern first) ----
  await runCommand(app, 'パターンで選択')
  await app.waitFor(`!!document.querySelector('.dialog input')`, 3000)
  await app.evaluate(`(() => { const i = document.querySelector('.dialog input'); i.value = ''; return 1 })()`)
  await app.type('?.txt')
  await app.key('Enter')
  await app.waitFor(`(${selectedNames}) === 'a.txt,b.txt'`, 3000)
  await runCommand(app, '選択した項目を新しいフォルダーにまとめる')
  const editing = await app.waitFor(`!!document.querySelector('.pane.active .row.editing .rename-input')`, 10_000)
  check('F2: a new folder, its name being edited', !!editing)
  await app.key('Escape')
  await sleep(500)
  const made = readdirSync(dir).find((n) => !n.includes('.') && n !== 'download.txt')
  const inside = made ? readdirSync(path.join(dir, made)).sort().join(',') : ''
  check('F2: the two files moved into it', inside === 'a.txt,b.txt', `${made}: ${inside}`)
  // undo twice: the files back, then the folder to the recycle bin
  await app.key('Ctrl+Z')
  await sleep(1200)
  await app.key('Ctrl+Z')
  await sleep(1200)
  check('F2: Ctrl+Z ×2 puts things back', existsSync(path.join(dir, 'a.txt')) && existsSync(path.join(dir, 'b.txt')) && !(made && existsSync(path.join(dir, made))))

  // ---- F4: rotate — the tagged JPEG by its tag (the bytes stay but for the tag), a plain one by its pixels ----
  const before = readFileSync(path.join(dir, 'tagged.jpg'))
  const r1 = await app.evaluate(`window.explore.shell.rotateImage(${JSON.stringify(path.join(dir, 'tagged.jpg'))}, true).then((r) => r.how, (e) => 'error: ' + e.message)`)
  const after = readFileSync(path.join(dir, 'tagged.jpg'))
  let diff = 0
  for (let i = 0; i < Math.min(before.length, after.length); i++) if (before[i] !== after[i]) diff++
  check('F4: a JPEG with a tag turns by its tag (lossless)', r1 === 'tag' && before.length === after.length && diff <= 2, `${r1}, ${diff} bytes changed`)
  // the list's 寸法 swaps for the plain one (pixels turned)
  await app.waitFor(dimsOf('plain'), 10_000)
  const d0 = await app.evaluate(dimsOf('plain'))
  const at = await app.centerOf('.pane.active .row', 'plain')
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
  await sleep(300)
  await runCommand(app, '右に回転')
  const turned = await app.waitFor(`(() => { const d = ${dimsOf('plain')}; return d && d !== ${JSON.stringify(d0)} ? d : null })()`, 15_000)
  const [w0, h0] = String(d0).split(' x ')
  check('F4: a plain JPEG turns by its pixels (寸法 swaps)', turned === `${h0} x ${w0}`, `${d0} → ${turned}`)
  await app.key('Ctrl+Z')
  const unturned = await app.waitFor(`(() => { const d = ${dimsOf('plain')}; return d === ${JSON.stringify(d0)} ? d : null })()`, 15_000)
  check('F4: Ctrl+Z turns it back', unturned === d0, String(unturned))
  // convert: a PNG copy at most 64 px
  const conv = await app.evaluate(`window.explore.shell.convertImage({ path: ${JSON.stringify(path.join(dir, 'plain.jpg'))}, dest: ${JSON.stringify(path.join(dir, 'small.png'))}, format: 'png', max: 64, quality: 90 }).then((r) => r.w + 'x' + r.h, (e) => 'error: ' + e.message)`)
  check('画像を変換: a PNG of at most 64 px', /^(64x\d+|\d+x64)$/.test(conv) && existsSync(path.join(dir, 'small.png')), conv)
  const again = await app.evaluate(`window.explore.shell.convertImage({ path: ${JSON.stringify(path.join(dir, 'plain.jpg'))}, dest: ${JSON.stringify(path.join(dir, 'small.png'))}, format: 'png', max: 64, quality: 90 }).then(() => 'made', (e) => e.message)`)
  check('画像を変換: never over an existing file', again !== 'made', again)

  // ---- F5: unblock — the mark goes, the date stays ----
  const dl = path.join(dir, 'download.txt')
  const m0 = statSync(dl).mtimeMs
  const ub = await app.evaluate(`window.explore.fs.unblock([${JSON.stringify(dl)}, ${JSON.stringify(path.join(dir, 'c.log'))}])`)
  check('F5: the marked file is unblocked, the other left alone', ub?.unblocked === 1 && ub?.failed === 0, JSON.stringify(ub))
  check('F5: no Zone.Identifier any more, the date unchanged', !existsSync(dl + ':Zone.Identifier') && Math.abs(statSync(dl).mtimeMs - m0) < 1000)

  // ---- F6: duplicates (the main process's three sieves) ----
  const found = await app.evaluate(`window.explore.fs.findDuplicates({ id: 'e2e-dupes', root: ${JSON.stringify(dupes)}, recursive: true, includeHidden: false, minSize: 1 })`)
  const g = found?.groups?.map((x) => x.paths.map((p) => path.basename(p)).sort().join('+')).join('|')
  check('F6: the two identical files, not the one that differs in one byte', g === 'one.bin+two.bin', JSON.stringify(g))
  // the dialog opens from the palette (closed without doing anything)
  await runCommand(app, '中身が同じファイルを探す')
  const dlg = await app.waitFor(`document.querySelector('.dialog')?.textContent.includes('サブフォルダーも探す')`, 3000)
  check('F6: its dialog opens from the palette', !!dlg)
  await app.key('Escape')

  // ---- B3: a server that is not there is said as such ----
  const nohost = await app.evaluate(`window.explore.fs.list('\\\\\\\\bipane-e2e-no-such-host\\\\share').then((r) => r.error || 'listed', (e) => e.message)`)
  check('B3: a server not reached is not "パスが見つかりません"', typeof nohost === 'string' && !nohost.includes('パスが見つかりません'), String(nohost))
}

export async function teardown(app) {
  // what went to the recycle bin (F2's folder) comes back out and goes with the folder
  await restoreBinned(app, path.join(process.env.TEMP, 'bipane-e2e', 'data', 'ops'))
}
