// GUI checks on a test instance (harness.mjs): each spec in specs\ starts the app with a profile of its own, drives it
// over the DevTools protocol (and real mouse / keys where it must), and says PASS / FAIL per check.
//
//   npm run e2e                     every spec (waits until the PC has been idle for 90 s)
//   npm run e2e -- smoke background  only these specs
//   npm run e2e -- --now            do not wait for the PC to be idle (only when nobody is using it)
//   APP_EXE=dist\win-unpacked\Bipane.exe npm run e2e   the packaged build instead of the dev one
//
// Build first (npx electron-vite build). Exit code: 0 all passed, 1 a check failed, 2 not started (PC in use).
// Profiles, logs and screenshots: %TEMP%\bipane-e2e\<spec>.
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launch, waitUntilIdle } from './harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const now = argv.includes('--now')
const wanted = argv.filter((a) => !a.startsWith('--'))
const all = readdirSync(path.join(HERE, 'specs'))
  .filter((f) => f.endsWith('.mjs'))
  .map((f) => f.slice(0, -4))
  .sort()
const specs = wanted.length ? wanted : all
for (const s of specs) if (!all.includes(s)) {
  console.error(`no spec "${s}" (have: ${all.join(', ')})`)
  process.exit(2)
}

if (!now && !(await waitUntilIdle())) {
  console.log('the PC stayed in use: not started')
  process.exit(2)
}

const results = []
for (const name of specs) {
  const spec = await import(pathToFileURL(path.join(HERE, 'specs', name + '.mjs')).href)
  console.log(`\n== ${name}${spec.title ? ' — ' + spec.title : ''}`)
  const check = (label, ok, detail = '') => {
    results.push({ spec: name, label, ok: !!ok })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`)
  }
  let app = null
  try {
    const ctx = spec.setup ? await spec.setup() : {}
    app = await launch({ name, state: spec.state?.(ctx), args: spec.args ?? [], env: spec.env ?? {} })
    await spec.default(app, check, ctx)
  } catch (err) {
    check('the spec ran to its end', false, err?.stack ?? String(err))
  } finally {
    if (app) {
      try {
        await spec.teardown?.(app)
      } catch (err) {
        check('teardown', false, String(err))
      }
      await app.close()
      const bad = app.logErrors()
      check('no errors in the app log', bad.length === 0, bad.slice(0, 3).join(' / '))
    }
  }
}

// after every spec: no orphan $I records from test folders may be left in any drive's recycle bin
{
  let orphans = []
  try { orphans = orphanTrashWithin((await import('./harness.mjs')).E2E_ROOT) } catch (err) { console.error('orphan smoke failed', err) }
  const ok = orphans.length === 0
  results.push({ spec: 'e2e', label: 'no test $I records left in the recycle bin', ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  no test $I records left in the recycle bin${orphans.length ? '  — ' + orphans.slice(0, 5).join(', ') : ''}`)
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? ` — failed: ${failed.map((f) => `${f.spec}: ${f.label}`).join('; ')}` : ''}`)
process.exit(failed.length ? 1 : 0)
