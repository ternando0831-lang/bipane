// Unit tests: tests/*.test.ts, bundled with esbuild (it comes with vite: the `@shared` alias and TypeScript are
// taken care of) into node_modules/.cache, then run by Node's own test runner. Only pure modules are tested — the
// ones that need Electron or a page stay with the manual checks in CLAUDE.md.
import { build } from 'esbuild'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testDir = path.join(root, 'tests')
const out = path.join(root, 'node_modules', '.cache', 'explore-me-tests')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const only = process.argv.slice(2)
const entries = readdirSync(testDir)
  .filter((f) => f.endsWith('.test.ts') && (!only.length || only.some((o) => f.includes(o))))
  .map((f) => path.join(testDir, f))
if (!entries.length) {
  console.error('no tests found')
  process.exit(1)
}
await build({
  entryPoints: entries,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outdir: out,
  outExtension: { '.js': '.mjs' },
  alias: { '@shared': path.join(root, 'src', 'shared') },
  // (yauzl is CommonJS that requires Node's own modules: bundled into ESM that fails — Node loads it as it is; esbuild
  // bundles the 7-Zip worker for its test, and is a native binary)
  external: ['electron', 'yauzl', 'esbuild'],
  logLevel: 'warning'
})
const files = readdirSync(out)
  .filter((f) => f.endsWith('.mjs'))
  .map((f) => path.join(out, f))
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' })
process.exit(r.status ?? 1)
