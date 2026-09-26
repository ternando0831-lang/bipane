// Explore Me benchmark over the DevTools port: startup, opening big folders, memory, and whether the app stays quick
// while servers do not answer. Results: scripts/bench/out/<label>.json and .md.
//
//   node scripts/bench/bench.mjs [--label before] [--runs 5] [--exe "C:\...\Explore Me.exe"] [--port 9333]
//
// Without --exe it runs the development build (node_modules\electron\dist\electron.exe with this folder; run
// `npx electron-vite build` first). A profile of its own (%TEMP%\explore-me-bench\profile) keeps the user's tabs and
// settings out of it. Nothing of the user's is closed: the app is started and stopped by process id.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, sleep } from './cdp.mjs'
import { BENCH_ROOT, ensureFixtures } from './fixtures.mjs'
import { kill, treeMemory } from './procs.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf('--' + name)
  return i >= 0 ? args[i + 1] : def
}
const label = opt('label', 'run')
const runs = Number(opt('runs', '5'))
const port = Number(opt('port', '9333'))
const exe = opt('exe', null)
const profile = join(BENCH_ROOT, 'profile')
const SYSTEM32 = 'C:\\Windows\\System32'
// TEST-NET addresses: never routed, so these shares never answer
const UNREACHABLE = '\\\\192.0.2.1\\x'
const DEAD_RECENT = ['\\\\192.0.2.1\\a', '\\\\192.0.2.2\\b', '\\\\192.0.2.3\\c', '\\\\192.0.2.4\\d', '\\\\198.51.100.1\\e']

const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null
}
const p90 = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)] : null
}

function launch() {
  const cmd = exe ?? join(repo, 'node_modules', 'electron', 'dist', 'electron.exe')
  const argv = [...(exe ? [] : [repo]), `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`]
  const t0 = Date.now()
  const child = spawn(cmd, argv, { stdio: 'ignore', detached: false })
  child.on('error', (err) => console.error('launch failed:', err.message))
  return { child, t0 }
}

/** Connect and wait for em:boot. The page may load again right after the first connection (then the question is
 *  lost with it): connect again until the answer is a time. */
async function bootAndConnect(t0) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const c = await connect(port)
    const at = await c
      .evaluate(
        `new Promise((r) => { const f = () => { const m = performance.getEntriesByName('em:boot')[0]; if (m) r(performance.timeOrigin + m.startTime); else setTimeout(f, 10) }; f() })`
      )
      .catch(() => undefined)
    if (typeof at === 'number') return { c, bootMs: Math.round(at - t0) }
    c.close()
    await sleep(200)
  }
  throw new Error('no em:boot mark')
}

/** How long a main-process file call takes right now (a stat of C:\Windows through the app's own IPC): it waits
 *  whenever the main process's file threads are all held by calls to a server that does not answer. */
async function ipcMs(c) {
  return c.evaluate(`(async () => { const t = performance.now(); await window.explore.fs.stat('C:\\\\Windows'); return Math.round(performance.now() - t) })()`)
}

const norm = (p) => p.toLowerCase().replace(/[\\/]+$/, '')

/**
 * Type `path` into the active pane's address bar and press Enter; resolves with the time from Enter until its rows were
 * on the screen (em:listed for that folder), in the page's own clock. `wait` false: return as soon as Enter is sent.
 */
async function openPath(c, path, wait = true, timeoutMs = 120_000) {
  await c.evaluate(
    `(() => { window.__benchT0 = null; const h = (e) => { if (e.key === 'Enter') { window.__benchT0 = performance.now(); removeEventListener('keydown', h, true) } }; addEventListener('keydown', h, true); window.__benchSince = performance.now(); return true })()`
  )
  await c.key('Ctrl+L')
  await c.type(path)
  await c.key('Enter')
  if (!wait) return null
  return c.evaluate(`new Promise((resolve) => {
    const want = ${JSON.stringify(norm(path))}
    const until = performance.now() + ${timeoutMs}
    const f = () => {
      const m = performance.getEntriesByName('em:listed').find((x) => x.startTime >= window.__benchSince && x.detail && x.detail.path.toLowerCase().replace(/[\\\\/]+$/, '') === want)
      if (m && window.__benchT0 !== null) resolve({ ms: Math.round(m.startTime - window.__benchT0), n: m.detail.n })
      else if (performance.now() > until) resolve({ ms: null, n: null })
      else setTimeout(f, 5)
    }
    f()
  })`)
}

/** Start the app, run `fn` with the connection, stop it. */
async function session(fn) {
  const { child, t0 } = launch()
  const { c, bootMs } = await bootAndConnect(t0)
  try {
    return await fn(c, bootMs, child.pid)
  } finally {
    c.close()
    kill(child.pid)
    await sleep(1500)
  }
}

async function main() {
  mkdirSync(profile, { recursive: true })
  const fixtures = await ensureFixtures()
  const folders = [
    ['System32', SYSTEM32],
    ['10k files', fixtures['files-10k']],
    ['100k files', fixtures['files-100k']]
  ]
  const result = { label, when: new Date().toISOString(), exe: exe ?? 'dev build', runs, boot: [], open: {}, memory: null, network: null, deadRecent: null }
  for (const [name] of folders) result.open[name] = []

  // one start that is not counted: the first start after a build pays for the disk cache and V8's code cache
  await session(async () => {})

  // startup and opening folders
  for (let r = 0; r < runs; r++) {
    await session(async (c, bootMs) => {
      result.boot.push(bootMs)
      await sleep(500)
      for (const [name, path] of folders) {
        await openPath(c, 'C:\\') // from somewhere else each time (the same folder again is not a new listing)
        await sleep(300)
        const o = await openPath(c, path)
        result.open[name].push(o.ms)
        console.log(`run ${r + 1}: ${name} ${o.ms} ms (${o.n} items)`)
        await sleep(300)
      }
    })
  }

  // memory: at Home after 10 s, then with System32 on the left and the 10k folder on the right after 10 s more
  await session(async (c, _boot, pid) => {
    await sleep(10_000)
    const home = treeMemory(pid)
    await c.key('Alt+1')
    await openPath(c, SYSTEM32)
    await c.key('Alt+2')
    await openPath(c, fixtures['files-10k'])
    await sleep(10_000)
    result.memory = { home, twoFolders: treeMemory(pid) }
    console.log('memory', JSON.stringify(result.memory))
  })

  // a share that never answers in the left pane; meanwhile the right pane opens System32
  await session(async (c) => {
    await c.key('Alt+2')
    await openPath(c, 'C:\\')
    const alone = await openPath(c, SYSTEM32)
    await c.key('Alt+1')
    const sent = Date.now()
    await openPath(c, UNREACHABLE, false)
    await c.key('Alt+2')
    await openPath(c, 'C:\\')
    const during = await openPath(c, SYSTEM32)
    let worstPage = 0
    let worstIpc = 0
    for (let i = 0; i < 20; i++) {
      const t = Date.now()
      await c.evaluate('1')
      worstPage = Math.max(worstPage, Date.now() - t)
      worstIpc = Math.max(worstIpc, await ipcMs(c))
      await sleep(100)
    }
    // the answer is the share's pane saying so, or a dialog (Windows remembers a failed server for a while: then the
    // address bar is told at once that the path is not there)
    const answer = await c.evaluate(`new Promise((resolve) => {
      const until = performance.now() + 90000
      const f = () => {
        const m = performance.getEntriesByName('em:listed').find((x) => x.detail && x.detail.path.startsWith('\\\\\\\\192.0.2.1'))
        if (m) resolve('listing'); else if (document.querySelector('[role=dialog]')) resolve('dialog'); else if (performance.now() > until) resolve(null); else setTimeout(f, 50)
      }
      f()
    })`)
    const gaveUp = answer ? Date.now() - sent : null
    if (answer === 'dialog') await c.key('Escape')
    result.network = { system32Alone: alone.ms, system32WhileShareHangs: during.ms, worstPageMs: worstPage, worstIpcMs: worstIpc, shareGaveUpAfterMs: gaveUp, shareAnsweredBy: answer }
    console.log('network', JSON.stringify(result.network))
  })

  // recent folders on servers that do not answer: every folder opened asks whether they still exist
  await session(async (c) => {
    await c.evaluate(`(() => {
      const s = JSON.parse(localStorage.getItem('explore-me:state') || '{}')
      s.recent = ${JSON.stringify(DEAD_RECENT)}
      localStorage.setItem('explore-me:state', JSON.stringify(s))
      Storage.prototype.setItem = function () {} // (the page saves its own state as it unloads: not this time)
      setTimeout(() => location.reload(), 50)
      return true
    })()`)
    await sleep(1500)
    const { c: c2 } = await bootAndConnect(Date.now())
    const opens = []
    const ipc = []
    for (let i = 0; i < 5; i++) {
      await openPath(c2, 'C:\\')
      const o = await openPath(c2, SYSTEM32, true, 60_000)
      opens.push(o.ms)
      ipc.push(await ipcMs(c2))
    }
    c2.close()
    result.deadRecent = { system32: opens, ipc }
    console.log('dead recent', JSON.stringify(result.deadRecent))
  })

  const outDir = join(repo, 'scripts', 'bench', 'out')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, `${label}.json`), JSON.stringify(result, null, 1))
  const n = result.network
  const d = result.deadRecent
  const lines = [
    `# Explore Me benchmark: ${label}`,
    '',
    `${result.when} · ${result.exe} · ${runs} runs (median / p90, ms)`,
    '',
    '| | median | p90 |',
    '| --- | --- | --- |',
    `| start until the window is ready | ${median(result.boot)} | ${p90(result.boot)} |`,
    ...folders.map(([name]) => `| open ${name} | ${median(result.open[name])} | ${p90(result.open[name])} |`),
    '',
    `Memory (private working set / private bytes, MB): at Home ${result.memory.home.workingSetPrivateMB} / ${result.memory.home.privateBytesMB}; with System32 and 10k files open ${result.memory.twoFolders.workingSetPrivateMB} / ${result.memory.twoFolders.privateBytesMB} (${result.memory.twoFolders.processes} processes)`,
    '',
    `While the left pane waits on ${UNREACHABLE}: System32 in the right pane ${n.system32WhileShareHangs} ms (alone ${n.system32Alone} ms); slowest page answer ${n.worstPageMs} ms, slowest main-process file call ${n.worstIpcMs} ms; the share gave up after ${n.shareGaveUpAfterMs ?? '(not within 90 s)'} ms${n.shareAnsweredBy ? ` (${n.shareAnsweredBy}; the first try of a server takes ~15–20 s, then Windows answers at once for a while)` : ''}`,
    '',
    `With 5 recent folders on servers that do not answer: System32 from the address bar ${d.system32.join(' / ')} ms; main-process file call after each ${d.ipc.join(' / ')} ms`
  ]
  writeFileSync(join(outDir, `${label}.md`), lines.join('\n') + '\n')
  console.log('\n' + lines.join('\n'))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
