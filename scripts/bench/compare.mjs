// File Explorer, Files and Explore Me side by side, measured the same way: open a folder from the command line and
// time until the window's status bar shows its item count (native/test-tools/UiaBench.exe: read-only UI Automation,
// no keys or clicks). Only windows this run opened are closed. Results: scripts/bench/out/<label>.json and .md.
//
//   node scripts/bench/compare.mjs --uia C:\path\to\UiaBench.exe [--runs 5] [--label compare]
//
// "cold": the app was not running (Files and Explore Me); "warm": it was (File Explorer always is).
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureFixtures } from './fixtures.mjs'
import { kill, namedMemory, pidsOf, pidsWithArg, treeMemory } from './procs.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf('--' + name)
  return i >= 0 ? args[i + 1] : def
}
const uia = opt('uia', null)
const runs = Number(opt('runs', '5'))
const label = opt('label', 'compare')
/** --apps explorer,files,explore-me (default all): measure only these */
const apps = new Set(opt('apps', 'explorer,files,explore-me').split(','))
if (!uia) throw new Error('--uia <UiaBench.exe> is needed (build it from native/test-tools/UiaBench.cs)')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number' && x >= 0).sort((a, b) => a - b)
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null
}

/** One UiaBench call; its JSON line (the apps it starts may print their own logs to the same console). */
function measure(app, path, count) {
  const r = spawnSync(uia, ['open', app, path, String(count), '60000'], { encoding: 'utf8', timeout: 120_000 })
  const line = (r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('{"app"'))
  return line ? JSON.parse(line) : { app, path, ms: -1, error: (r.stderr || r.stdout || '').slice(0, 300) }
}
/** Close every window of File Explorer or Files that shows one of the benchmark's folders (never another one): one left
 *  open by a run that timed out made the next runs "find" the count at once. */
function closeOurs(app) {
  spawnSync(uia, ['closeall', app, 'System32', 'files-10k'], { timeout: 10_000 })
}

/** The test copy of Explore Me that UiaBench starts (development build or EM_EXE, with the profile-uia profile): found
 *  by its command line — never the user's own copy, which runs under the same name. */
function stopExploreMe() {
  for (const pid of pidsWithArg('profile-uia')) kill(pid)
}
function exploreMeMemory() {
  const tops = pidsWithArg('profile-uia')
  return tops.length ? treeMemory(tops[0]) : null
}

async function main() {
  const fixtures = await ensureFixtures()
  const folders = [
    ['System32', 'C:\\Windows\\System32', Number(opt('system32', '4819'))],
    ['10k files', fixtures['files-10k'], 10_000]
  ]
  const result = { label, when: new Date().toISOString(), runs, apps: {} }
  const note = (app, key, value) => {
    ;((result.apps[app] ??= {})[key] ??= []).push(value)
    console.log(app, key, value)
  }

  // File Explorer (always running: every open is warm)
  if (apps.has('explorer')) {
    closeOurs('explorer')
    await sleep(1500)
    for (const [name, path, count] of folders)
      for (let r = 0; r < runs; r++) {
        const m = measure('explorer', path, count)
        note('explorer', name, m.ms)
        await sleep(500)
        closeOurs('explorer')
        await sleep(1500)
      }
  }

  // Files: once from not running, then while it runs; memory with System32 open after 10 s
  if (apps.has('files')) {
    closeOurs('files')
    for (const pid of pidsOf('Files.exe')) kill(pid)
    await sleep(2000)
    {
      const m = measure('files', folders[0][1], folders[0][2])
      note('files', 'System32 (cold)', m.ms)
      await sleep(500)
      closeOurs('files')
      await sleep(3000)
    }
    result.apps.files.stillRunningAfterClose = pidsOf('Files.exe').length > 0
    for (const [name, path, count] of folders)
      for (let r = 0; r < runs; r++) {
        const m = measure('files', path, count)
        note('files', name, m.ms)
        await sleep(500)
        closeOurs('files')
        await sleep(1500)
      }
    for (const pid of pidsOf('Files.exe')) kill(pid)
    await sleep(2000)
    measure('files', folders[0][1], folders[0][2])
    await sleep(10_000)
    result.apps.files.memory = namedMemory('Files.exe')
    closeOurs('files')
  }

  // Explore Me (a profile of its own): once from not running, then new tabs in its window; memory as for Files
  if (apps.has('explore-me')) {
    stopExploreMe()
    await sleep(1500)
    {
      const m = measure('explore-me', folders[0][1], folders[0][2])
      note('explore-me', 'System32 (cold)', m.ms)
      await sleep(3000)
    }
    for (const [name, path, count] of folders)
      for (let r = 0; r < runs; r++) {
        const m = measure('explore-me', path, count)
        note('explore-me', name, m.ms)
        await sleep(1500)
      }
    stopExploreMe()
    await sleep(1500)
    measure('explore-me', folders[0][1], folders[0][2])
    await sleep(10_000)
    result.apps['explore-me'].memory = exploreMeMemory()
    stopExploreMe()
  }

  const outDir = join(repo, 'scripts', 'bench', 'out')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, `${label}.json`), JSON.stringify(result, null, 1))
  const a = { explorer: {}, files: {}, 'explore-me': {}, ...result.apps }
  const row = (what, key) => `| ${what} | ${median(a.explorer[key] ?? []) ?? '—'} | ${median(a.files[key] ?? []) ?? '—'} | ${median(a['explore-me'][key] ?? []) ?? '—'} |`
  const lines = [
    `# File Explorer, Files and Explore Me: ${label}`,
    '',
    `${result.when} · median of ${runs} (ms from the command line until the status bar shows the item count)`,
    '',
    '| | File Explorer | Files | Explore Me |',
    '| --- | --- | --- | --- |',
    row('System32, app not running', 'System32 (cold)'),
    row('System32, app running', 'System32'),
    row('10,000 files, app running', '10k files'),
    '',
    `Memory with System32 open (private working set MB): Files ${a.files.memory?.workingSetPrivateMB ?? '—'}, Explore Me ${a['explore-me'].memory?.workingSetPrivateMB ?? '—'}. Files kept running after its window closed: ${a.files.stillRunningAfterClose}`
  ]
  writeFileSync(join(outDir, `${label}.md`), lines.join('\n') + '\n')
  console.log('\n' + lines.join('\n'))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
