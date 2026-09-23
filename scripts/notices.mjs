// Writes build/THIRD_PARTY_NOTICES.txt: the license text of every third-party package that ships inside the app —
// what electron-builder packs from `dependencies` (electron-updater and its tree) and what the main bundle carries
// (yazl / yauzl and theirs). Electron's and Chromium's own licenses are copied next to the exe by electron-builder.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
/** bundled into out/main by electron-vite, so not in `dependencies` */
const BUNDLED = ['yazl', 'yauzl']

/** Node's lookup: node_modules next to the requiring package, then each folder above it. */
function resolveDir(name, fromDir) {
  let dir = fromDir
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name)
    if (existsSync(path.join(candidate, 'package.json'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir || !parent.startsWith(root)) return null
    dir = parent
  }
}

const seen = new Map() // dir → package.json
const queue = [...Object.keys(pkg.dependencies ?? {}), ...BUNDLED].map((name) => ({ name, from: root }))
while (queue.length) {
  const { name, from } = queue.shift()
  const dir = resolveDir(name, from)
  if (!dir) throw new Error(`cannot find ${name} (from ${from})`)
  if (seen.has(dir)) continue
  const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
  seen.set(dir, meta)
  for (const dep of Object.keys(meta.dependencies ?? {})) queue.push({ name: dep, from: dir })
}

function licenseText(dir) {
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i.test(f))
  return file ? readFileSync(path.join(dir, file), 'utf8').trim() : null
}

const entries = [...seen.entries()]
  .map(([dir, meta]) => ({ dir, meta }))
  .sort((a, b) => a.meta.name.localeCompare(b.meta.name) || a.meta.version.localeCompare(b.meta.version))
const lines = [
  'Explore Me — third-party software',
  '',
  'Explore Me includes the following packages. Each is distributed under its own license, reproduced below.',
  'Electron and Chromium: see LICENSE.electron.txt and LICENSES.chromium.html in the installation folder.',
  ''
]
const missing = []
for (const { dir, meta } of entries) {
  const license = typeof meta.license === 'string' ? meta.license : (meta.license?.type ?? 'see package')
  lines.push('='.repeat(78), `${meta.name} ${meta.version} (${license})`, meta.homepage || meta.repository?.url || '', '')
  const text = licenseText(dir)
  if (text) lines.push(text)
  else {
    missing.push(meta.name)
    lines.push(`License: ${license}. No license file is included in the package.`)
  }
  lines.push('')
}
// 7-Zip (7z-wasm): not a package in the app but two files of its own in resources\7z (package.json extraResources),
// under the LGPL + the unRAR restriction. The LGPL's full text ships next to them.
{
  const dir = path.join(root, 'node_modules', '7z-wasm')
  const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
  lines.push(
    '='.repeat(78),
    `7-Zip 24.09, as 7z-wasm ${meta.version} (GNU LGPL 2.1 + unRAR restriction)`,
    'https://www.7-zip.org/ / https://github.com/use-strict/7z-wasm',
    '',
    'Files: resources\\7z\\7zz.umd.js and resources\\7z\\7zz.wasm in the installation folder. Explore Me uses them',
    'only to extract archives (7z, rar, tar and others); they can be replaced with another build of the library.',
    'The full text of the GNU LGPL 2.1 is resources\\7z\\LGPL-2.1.txt. Source code: attached to each Explore Me',
    'release on https://github.com/ternando0831-lang/explore-me/releases (7z2409-src.7z: 7-Zip 24.09;',
    '7z-wasm-1.2.0-source.zip: the WebAssembly build, with its patch and build scripts). Also at',
    'https://github.com/ip7z/7zip and https://github.com/use-strict/7z-wasm.',
    'The RAR decoder comes from unRAR; its source code may not be used to develop a RAR (WinRAR) compatible',
    'archiver.',
    '',
    readFileSync(path.join(dir, 'License.txt'), 'utf8').trim(),
    '',
    readFileSync(path.join(dir, 'unRarLicense.txt'), 'utf8').trim(),
    ''
  )
}

const out = path.join(root, 'build', 'THIRD_PARTY_NOTICES.txt')
writeFileSync(out, lines.join('\r\n'), 'utf8')
console.log(`[notices] ${entries.length} packages → ${path.relative(root, out)}${missing.length ? `; no license file: ${missing.join(', ')}` : ''}`)
