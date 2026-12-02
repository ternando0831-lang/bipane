// Lists UI text that has no English entry, and English entries nothing uses any more.
//   node scripts/i18n-check.mjs          → report
//   node scripts/i18n-check.mjs --strict → also exit 1 when something is missing (for CI / before a release)
// Keys are the Japanese originals passed to t('…') / t("…") (first argument, a plain literal) and the
// data-i18n / data-i18n-title / data-i18n-placeholder attributes in index.html.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|html)$/.test(name)) out.push(p)
  }
  return out
}

// load the English table by bundling it (TypeScript, split over several files)
const js = buildSync({ entryPoints: [join(root, 'src/shared/locales/en.ts')], bundle: true, format: 'cjs', write: false, platform: 'node' }).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'exports', 'require', js)(mod, mod.exports, () => ({}))
const en = mod.exports.en
const known = new Set(Object.keys(en))

// the same key translated differently in two area files: the later one silently wins
{
  const areas = ['common', 'pane', 'renderer', 'page', 'main', 'features', 'settings', 'v014', 'v015', 'v016', 'v017', 'v018', 'v019', 'v020']
  const seen = new Map()
  for (const a of areas) {
    const src = readFileSync(join(root, `src/shared/locales/en/${a}.ts`), 'utf8')
    const out = buildSync({ stdin: { contents: src, loader: 'ts', resolveDir: join(root, 'src/shared/locales/en') }, bundle: true, format: 'cjs', write: false, platform: 'node' }).outputFiles[0].text
    const m = { exports: {} }
    new Function('module', 'exports', 'require', out)(m, m.exports, () => ({}))
    for (const [k, v] of Object.entries(m.exports[a] ?? {})) {
      const s = typeof v === 'function' ? v.toString() : v
      if (seen.has(k) && seen.get(k).s !== s) console.log(`conflict ${JSON.stringify(k)}  ${seen.get(k).a}: ${JSON.stringify(seen.get(k).s)}  ${a}: ${JSON.stringify(s)}`)
      else if (!seen.has(k)) seen.set(k, { a, s })
    }
  }
}

const used = new Map() // key → first place it is used
const unquote = (q, s) => (q === '`' ? s : s.replace(/\\(['"\\])/g, '$1').replace(/\\n/g, '\n'))
for (const file of walk(join(root, 'src'))) {
  if (file.includes('locales') || file.endsWith('i18n.ts')) continue
  const src = readFileSync(file, 'utf8')
  const rel = file.slice(root.length + 1)
  const note = (key, idx) => {
    if (!used.has(key)) used.set(key, `${rel}:${src.slice(0, idx).split('\n').length}`)
  }
  if (file.endsWith('.ts')) {
    // t('…'), t("…"), t(`…`) without ${} — the first argument only
    const re = /\bt\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g
    for (let m; (m = re.exec(src)); ) {
      if (m[1] === '`' && m[2].includes('${')) {
        console.warn(`! ${rel}:${src.slice(0, m.index).split('\n').length} t() with a template literal — use {vars} instead`)
        continue
      }
      note(unquote(m[1], m[2]), m.index)
    }
    // the command list keeps its label keys in `key:` fields (translated where the palette builds its items)
    if (file.endsWith('commands.ts')) {
      for (const m of src.matchAll(/\bkey:\s*'([^']+)'/g)) note(m[1], m.index)
    }
  } else {
    const re = /data-i18n(?:-title|-placeholder|-aria)?="([^"]*)"/g
    for (let m; (m = re.exec(src)); ) note(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'), m.index)
    // data-i18n with no value: the element's own text is the key
    const re2 = /<(\w+)[^>]*\sdata-i18n(?=[\s>])[^>]*>([^<]*)</g
    for (let m; (m = re2.exec(src)); ) note(m[2].trim().replace(/&amp;/g, '&'), m.index)
  }
}

const missing = [...used].filter(([k]) => !known.has(k))
const unused = [...known].filter((k) => !used.has(k))
for (const [k, where] of missing) console.log(`missing  ${JSON.stringify(k)}  (${where})`)
for (const k of unused) console.log(`unused   ${JSON.stringify(k)}`)
console.log(`${used.size} keys used, ${known.size} translated, ${missing.length} missing, ${unused.length} unused`)
if (process.argv.includes('--strict') && missing.length) process.exit(1)
