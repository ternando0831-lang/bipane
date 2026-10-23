// B2 (found in the 2026-10-07 audit): the preview of a PDF came up blank in a test profile — its frame there, nothing in
// it. Here: a small PDF previewed, its frame's own page looked at over the DevTools protocol (the PDF viewer is a guest
// page of its own), and the window photographed.
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { freshFolder, ps, sleep, stateWith } from '../harness.mjs'

export const title = 'PDF preview'

/** A one-page PDF saying "Bipane PDF" (offsets computed, as a reader checks them) */
function pdf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  const text = 'BT /F1 24 Tf 40 100 Td (Bipane PDF) Tj ET'
  objs[3] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`
  let out = '%PDF-1.4\n'
  const at = []
  objs.forEach((o, i) => {
    at.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

export function setup() {
  const dir = freshFolder('data', 'pdf')
  writeFileSync(path.join(dir, 'doc.pdf'), pdf(), 'latin1')
  return { dir }
}
export const state = ({ dir }) => stateWith({ left: [dir], preview: true })

export default async function (app, check) {
  await app.waitFor(`[...document.querySelectorAll('.row')].some((r) => r.textContent.includes('doc.pdf'))`, 15_000)
  const at = await app.centerOf('.row', 'doc.pdf')
  for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
  const src = await app.waitFor(`(() => { const f = document.querySelector('#preview iframe, #preview embed'); return f ? (f.src || f.getAttribute('src') || f.tagName) : null })()`, 10_000)
  check('the preview has its PDF frame', !!src, String(src))
  const box = await app.evaluate(`(() => { const f = document.querySelector('#preview iframe, #preview embed'); if (!f) return null; const b = f.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), getComputedStyle(f).visibility, getComputedStyle(f).display] })()`)
  check('…of a real size, shown', !!box && box[0] > 100 && box[1] > 100 && box[2] === 'visible' && box[3] !== 'none', JSON.stringify(box))
  await sleep(3000)
  // the PDF viewer's own page (a guest): its text, once it has drawn
  const targets = await (await fetch(`http://127.0.0.1:9333/json`)).json()
  const viewer = targets.find((x) => /pdf|chrome-extension/i.test(x.url) && x.type !== 'page')
  check('the PDF viewer is running (a target of its own)', !!viewer, targets.map((x) => `${x.type}:${x.url.slice(0, 60)}`).join(' | '))
  // B2: the page is drawn — the viewer's frame is not the plain gray of an empty one. Measured on the window: some
  // pixels in the preview are the page's white. (The window to the front first: a window started from the runner may
  // come up under the one in front, and the screen there is that window's — 2026-10-23, Claude's window was measured)
  const front = app.front()
  const out = app.screenshot('pdf-window.png')
  const white = out ? ps('white-share.ps1', ['-File', out, '-Left', '0.78', '-Top', '0.15', '-Right', '0.98', '-Bottom', '0.8']) : '0'
  check('B2: the PDF page is drawn (white in the preview)', Number(white) > 0.02, `white share ${white}; front: ${front}`)
  await app.capture('pdf-page.png')
}
