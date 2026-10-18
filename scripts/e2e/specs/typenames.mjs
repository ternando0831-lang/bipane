// The 種類 column against Explorer's own (Shell.Application, win\typenames.ps1) in a folder holding a subfolder, a file
// without an extension, one whose name ends in a dot, a text file, names that start with a dot and one with a space
// after its dot. 0.13 showed the folders' 「ファイル フォルダー」 for the file without an extension (the folders'
// type-name key was '' — that file's too); 0.14 showed the app's own 「ファイル」 / "File", not Windows' name; up to
// 0.16.2 a name that starts with a dot (.env) was 「ファイル」, where Explorer takes the rest for the extension
// (「ENV ファイル」). Read in the Japanese UI, then in the English one (where Windows' name and the app's own differ).
import { existsSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { E2E_ROOT, freshFolder, ps, sleep, stateWith } from '../harness.mjs'

export const title = '種類 of a file without an extension and of dot names, as Explorer has it'

const DIR = path.join(E2E_ROOT, 'data', 'typenames')
// a name ending in a dot is reached only through \\?\ (Windows drops the dot from an ordinary path: x. would be x)
const DOTTED = '\\\\?\\' + path.join(DIR, 'x.')
const DOT_NAMES = ['.env', '.gitignore', '.zzqq', 'a.b c', '.txt', '.bat', 'a.bat']
const NAMES = ['sub', 'x', 'x.', 'a.txt', ...DOT_NAMES]
// the icons: a file named ".txt" is a text file's to Windows (and ".bat" a batch file's); "x" keeps the plain one.
// The page remembered type icons by path.extname's extension, and ".txt", ".bat" and "x" shared one
const SAME_ICON = [['.txt', 'a.txt'], ['.bat', 'a.bat']]
const OTHER_ICON = [['x', '.txt'], ['x', '.bat']]

function removeDotted() {
  if (existsSync(DOTTED)) unlinkSync(DOTTED)
}

export function setup() {
  removeDotted()
  const dir = freshFolder('data', 'typenames')
  mkdirSync(path.join(dir, 'sub'))
  writeFileSync(path.join(dir, 'x'), 'hello')
  writeFileSync(DOTTED, 'hello')
  writeFileSync(path.join(dir, 'a.txt'), 'text\n')
  for (const n of DOT_NAMES) writeFileSync(path.join(dir, n), n.endsWith('.bat') ? 'rem test\r\n' : 'a')
  return { dir }
}

export const state = ({ dir }) => stateWith({ prefs: { lang: 'ja' }, left: [dir] })

/** name → the 種類 cell of the active pane's rows, once all the names are listed */
const readTypes = (app) =>
  app.waitFor(
    `(() => {
      const out = {}
      for (const r of document.querySelectorAll('.pane.active .list .row')) {
        const n = r.querySelector('.col-name .name')?.textContent
        const k = r.querySelector('.col-ext')?.textContent
        if (n && k) out[n] = k
      }
      return ${JSON.stringify(NAMES)}.every((n) => n in out) ? out : null
    })()`,
    15_000
  )

/** name → the icon (img src) of the active pane's rows, once every listed name has its Windows icon (not the
 *  page's stand-in drawing, an svg) */
const readIcons = (app) =>
  app.waitFor(
    `(() => {
      const out = {}
      for (const r of document.querySelectorAll('.pane.active .list .row')) {
        const n = r.querySelector('.col-name .name')?.textContent
        const src = r.querySelector('.col-name img')?.src
        if (n && src && !src.startsWith('data:image/svg')) out[n] = src
      }
      return ${JSON.stringify(NAMES.filter((n) => n !== 'sub'))}.every((n) => n in out) ? out : null
    })()`,
    15_000
  )

export default async function (app, check, { dir }) {
  const byName = {}
  for (const [n, k] of JSON.parse(ps('typenames.ps1', ['-Folder', dir]))) (byName[n] ??= []).push(k)
  // the shell names "x." as "x" (it drops the trailing dot from the path): "x" comes twice, x. one of them — both files
  // without an extension for Windows, so both of one type
  const xs = byName.x ?? []
  const others = NAMES.filter((n) => n !== 'x' && n !== 'x.')
  check('Explorer lists all the items ("x." as a second "x")', others.every((n) => byName[n]?.length === 1) && xs.length === 2, JSON.stringify(byName))
  check('Explorer: x and x. are of one type', xs[0] === xs[1], xs.join(' / '))
  const explorer = { x: xs[0], 'x.': xs[1] }
  for (const n of others) explorer[n] = byName[n]?.[0]
  check('Explorer: the file without an extension is not a folder', !!explorer.x && explorer.x !== explorer.sub, `x=${explorer.x} sub=${explorer.sub}`)
  // what the dot names are here for: Explorer gives a name that starts with a dot a type of its own
  check('Explorer: .zzqq is a type of its own, not 「ファイル」', !!explorer['.zzqq'] && explorer['.zzqq'] !== explorer.x, `.zzqq=${explorer['.zzqq']}`)

  for (const lang of ['ja', 'en']) {
    if (lang === 'en') {
      // the language is read from the saved state when the page loads (lang.ts); the page's own save is switched off
      // so its unload does not put the old one back
      await app.evaluate(
        `(() => { const s = JSON.parse(localStorage.getItem('explore-me:state')); s.lang = 'en'; localStorage.setItem('explore-me:state', JSON.stringify(s)); Storage.prototype.setItem = function () {}; location.reload(); return 1 })()`
      )
      await sleep(800)
      await app.waitFor('!!window.explore && document.readyState === "complete" && document.querySelector("#app.ready")', 20_000)
    }
    const shown = await readTypes(app)
    const uiLang = await app.evaluate('document.documentElement.lang')
    check(`[${lang}] the page is in that language`, uiLang === lang, uiLang)
    check(`[${lang}] all the items are listed`, !!shown, JSON.stringify(shown))
    if (!shown) continue
    for (const n of NAMES) check(`[${lang}] 種類 of "${n}" is Explorer's`, shown[n] === explorer[n], `shown ${shown[n]} / Explorer ${explorer[n]}`)
    check(`[${lang}] the file without an extension is not 「ファイル フォルダー」`, shown.x !== shown.sub, `x=${shown.x} sub=${shown.sub}`)
    if (lang !== 'ja') continue
    const icons = await readIcons(app)
    check('the files have their Windows icons', !!icons, icons ? `${Object.keys(icons).length} icons` : 'still drawing')
    if (!icons) continue
    const short = (s) => (s ? `${s.length} chars, …${s.slice(-12)}` : 'none')
    for (const [a, b] of SAME_ICON) check(`icon of "${a}" is that of "${b}"`, icons[a] === icons[b], `${short(icons[a])} / ${short(icons[b])}`)
    for (const [a, b] of OTHER_ICON) check(`icon of "${a}" is not that of "${b}"`, icons[a] !== icons[b], `${short(icons[a])} / ${short(icons[b])}`)
  }
}

export function teardown() {
  removeDotted()
  rmSync(DIR, { recursive: true, force: true })
}
