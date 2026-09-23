// Renders build/icon.svg (and build/icon-small.svg for the tiny sizes) into build/icon.ico + build/icon.png.
// Run with Electron so Chromium does the SVG rasterizing: `npx electron scripts/make-icon.cjs`
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const dir = path.join(__dirname, '..', 'build')
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const SMALL_MAX = 24 // up to this size the simplified drawing reads better

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await win.loadURL('about:blank')
  const big = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8')
  const small = fs.readFileSync(path.join(dir, 'icon-small.svg'), 'utf8')
  const pngs = await win.webContents.executeJavaScript(`(async () => {
    const load = (svg) => new Promise((res, rej) => {
      const img = new Image()
      img.onload = () => res(img)
      img.onerror = rej
      img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)))
    })
    const big = await load(${JSON.stringify(big)})
    const small = await load(${JSON.stringify(small)})
    const out = []
    for (const s of ${JSON.stringify(SIZES)}) {
      const c = document.createElement('canvas')
      c.width = c.height = s
      const g = c.getContext('2d')
      g.imageSmoothingQuality = 'high'
      g.drawImage(s <= ${SMALL_MAX} ? small : big, 0, 0, s, s)
      out.push(c.toDataURL('image/png').split(',')[1])
    }
    return out
  })()`)
  const bufs = pngs.map((b) => Buffer.from(b, 'base64'))
  // ICO: 6-byte header, 16-byte directory entry per image, then the PNG streams
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(bufs.length, 4)
  const entries = []
  let offset = 6 + 16 * bufs.length
  bufs.forEach((b, i) => {
    const s = SIZES[i]
    const e = Buffer.alloc(16)
    e.writeUInt8(s >= 256 ? 0 : s, 0)
    e.writeUInt8(s >= 256 ? 0 : s, 1)
    e.writeUInt8(0, 2)
    e.writeUInt8(0, 3)
    e.writeUInt16LE(1, 4)
    e.writeUInt16LE(32, 6)
    e.writeUInt32LE(b.length, 8)
    e.writeUInt32LE(offset, 12)
    offset += b.length
    entries.push(e)
  })
  fs.writeFileSync(path.join(dir, 'icon.ico'), Buffer.concat([header, ...entries, ...bufs]))
  fs.writeFileSync(path.join(dir, 'icon.png'), bufs[SIZES.indexOf(256)])
  for (const s of [16, 24, 32, 48]) fs.writeFileSync(path.join(dir, `icon-${s}.png`), bufs[SIZES.indexOf(s)])
  console.log('wrote icon.ico', SIZES.join(','))
  app.quit()
})
