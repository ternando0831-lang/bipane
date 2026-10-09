// E1 特大アイコン・並べて表示 and E4 寸法・長さ (0.14): the layouts by their keys, their cells' sizes, a tile's lines;
// the two columns read from Windows' properties (a picture's pixels, a sound's length).
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, sleep, stateWith } from '../harness.mjs'

export const title = 'extra large icons, tiles, the size and length columns'

/** a WAV of `seconds` of silence (8 kHz, 8-bit mono) */
function wav(seconds) {
  const n = 8000 * seconds
  const b = Buffer.alloc(44 + n, 0x80)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24)
  b.writeUInt32LE(8000, 28)
  b.writeUInt16LE(1, 32)
  b.writeUInt16LE(8, 34)
  b.write('data', 36)
  b.writeUInt32LE(n, 40)
  return b
}

export function setup() {
  const dir = freshFolder('data', 'views')
  copyFileSync('C:\\Windows\\Web\\Screen\\img100.jpg', path.join(dir, 'photo.jpg'))
  writeFileSync(path.join(dir, 'sound.wav'), wav(3))
  writeFileSync(path.join(dir, 'note.txt'), 'hello')
  mkdirSync(path.join(dir, 'folder'))
  return { dir }
}

export const state = ({ dir }) => ({
  ...stateWith({ left: [dir] }),
  columns: { visible: ['name', 'mtime', 'dims', 'duration'], widths: {} }
})

const cell = (name, col) => `(() => {
  const r = [...document.querySelectorAll('.pane.active .row')].find((x) => x.querySelector('.name')?.textContent.startsWith(${JSON.stringify(name)}))
  return r?.querySelector('.col-${col}')?.textContent ?? null
})()`

export default async function (app, check) {
  await app.waitFor(`document.querySelectorAll('.pane.active .row').length >= 4`, 15_000)
  // ---- E4: the columns fill in from Windows' properties ----
  const dims = await app.waitFor(cell('photo', 'dims'), 15_000)
  check('寸法: the picture\'s pixels', dims === '3840 x 2160', String(dims))
  const len = await app.waitFor(cell('sound', 'duration'), 15_000)
  check('長さ: the sound\'s length', len === '00:00:03', String(len))
  const none = await app.evaluate(cell('note', 'dims'))
  check('a text file has neither', none === '', JSON.stringify(none))
  const head = await app.evaluate(`[...document.querySelectorAll('.pane.active .list-header .hcell, .pane.active .list-header [data-key]')].map((h) => h.textContent.trim()).join('|')`)
  check('the headers say 寸法 and 長さ', head.includes('寸法') && head.includes('長さ'), head)

  // ---- E1: extra large icons (Ctrl+Shift+1) ----
  await app.key('Ctrl+Shift+1')
  const xl = await app.waitFor(`(() => { const l = document.querySelector('.pane.active .list'); if (!l?.classList.contains('mode-xlarge')) return null; const r = l.querySelector('.row'); const t = r?.querySelector('.thumb'); return r && t ? [Math.round(r.getBoundingClientRect().height), Math.round(t.getBoundingClientRect().width)] : null })()`, 5000)
  check('Ctrl+Shift+1: extra large icons, 256 px pictures', !!xl && xl[1] === 256 && xl[0] === 308, JSON.stringify(xl))
  const thumb = await app.waitFor(`[...document.querySelectorAll('.pane.active .row')].some((r) => r.textContent.includes('photo') && r.querySelector('img.thumb-img'))`, 15_000)
  check('…with the photo\'s thumbnail', !!thumb)
  await sleep(500)
  await app.capture('xlarge.png')

  // ---- E1: tiles (Ctrl+Shift+7) ----
  await app.key('Ctrl+Shift+7')
  const tile = await app.waitFor(`(() => { const l = document.querySelector('.pane.active .list'); if (!l?.classList.contains('mode-tiles')) return null; const r = [...l.querySelectorAll('.row')].find((x) => x.textContent.includes('note')); return r ? [...r.querySelectorAll('.tile-sub')].map((s) => s.textContent).join('|') : null })()`, 5000)
  check('Ctrl+Shift+7: tiles, with the kind and the size under the name', !!tile && tile.split('|').length === 2, String(tile))
  const folderTile = await app.evaluate(`(() => { const r = [...document.querySelectorAll('.pane.active .row')].find((x) => x.textContent.startsWith('folder')); return r ? r.querySelectorAll('.tile-sub').length : -1 })()`)
  check('…a folder: its kind only', folderTile === 1, String(folderTile))
  await app.capture('tiles.png')

  // Ctrl+wheel from tiles goes on from 詳細 (tiles is not one of its steps)
  await app.key('Ctrl+Shift+6')
  const back = await app.waitFor(`document.querySelector('.pane.active .list')?.classList.contains('mode-details')`, 3000)
  check('Ctrl+Shift+6: details again', !!back)
}
