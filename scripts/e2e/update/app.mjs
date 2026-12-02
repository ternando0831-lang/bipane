// The update end to end, in the packaged app (2026-10-15): a test copy of this build (BipaneTest: an appId,
// registration, update cache and profile of its own) finds a new version on a feed on 127.0.0.1, downloads it and
// installs it — into the copy that runs while another copy is the registered one: at a quit and at 再起動して更新. And
// Electron's own end when Windows ends the session: it does not reach electron-updater's quit hook, so nothing is
// installed on the way out (also before the change), and the next run's quit installs it. The new version is
// build.mjs's stand-in (1.0.2), which says where it went. The user's Bipane, its profile and registration are not touched.
//
//   node scripts/e2e/update/build.mjs && node scripts/e2e/update/app.mjs [--no-pack] [--cases E2,E3,E4]
//
// Builds (electron-vite) and packs this working tree first (--no-pack: the last pack again). The app's window comes up
// four times: it waits until the PC has been idle for 90 s (CLAUDE.md, 動作確認の手順). Exit code 0 / 1 / 2 (not idle).
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { E2E_ROOT, launch, REPO, sleep, waitUntilIdle } from '../harness.mjs'
import { kill } from '../../bench/procs.mjs'
import { builder, ROOT, TEST_APP } from './build.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const GUID = '2af4a3c7-a925-5d7e-a72f-9699939594d0' // BipaneTest's (the appId's UUID v5); Bipane's is 677587b8-…
const REG = 'C:\\Windows\\System32\\reg.exe'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const KEY_I = `HKCU\\Software\\${GUID}`
const KEY_U = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${GUID}`
const ONE = path.join(ROOT, 'Copy One')
const TWO = path.join(ROOT, 'CopyTwo')
const DEF = path.join(process.env.LOCALAPPDATA, 'Programs', 'BipaneTest')
const LNK = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'BipaneTest.lnk')
const CACHE = path.join(process.env.LOCALAPPDATA, 'bipane-insttest-updater')
const LOG = path.join(ROOT, 'launch.log')
const V1 = path.join(ROOT, 'out-v1', 'BipaneTest-Setup-1.0.1.exe')
const V2 = path.join(ROOT, 'out-v2', 'BipaneTest-Setup-1.0.2.exe')
const PACK = path.join(ROOT, 'pack', 'win-unpacked')
const FEED = path.join(ROOT, 'feed')
const PORT = 8765

let fails = 0
function check(name, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `   (${detail})`}`)
  if (!ok) fails++
}
async function until(fn, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = fn()
    if (v) return v
    await sleep(250)
  }
  return null
}

/** An installer with these arguments as they are (/D= last, unquoted), and the folder the app says it runs from */
function run(exe, argline, dir) {
  const env = { ...process.env }
  delete env.EXPLOREME_UPDATE_DIR
  if (dir) env.EXPLOREME_UPDATE_DIR = dir
  spawnSync(exe, [argline], { windowsVerbatimArguments: true, env, stdio: 'ignore', timeout: 120_000 })
}
function regValue(key, name) {
  try {
    const out = execFileSync(REG, ['query', key, '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const m = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.*)`))
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}
function regDelete(key) {
  try {
    execFileSync(REG, ['delete', key, '/f'], { stdio: 'ignore' })
  } catch {
    /* not there */
  }
}
/** This test's installers, uninstallers and copies still running ("id name path" lines) */
function holders() {
  const out = execFileSync(
    POWERSHELL,
    [
      '-NoProfile',
      '-Command',
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'BipaneTest*' -or $_.Name -like 'old-uninstaller*' -or $_.Name -like 'Un_*' -or ($_.ExecutablePath -like '*bipane-e2e*') -or ($_.ExecutablePath -like '*bipane-insttest*') } | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.Name, $_.ExecutablePath }"
    ],
    { encoding: 'utf8' }
  )
  return out.trim()
}
/** Until the installer (and what it started) has ended: it keeps the copy's folder as its current directory */
async function installerGone(ms = 60_000) {
  return !!(await until(() => holders() === '', ms))
}
function reset() {
  for (const d of [ONE, TWO, DEF, CACHE]) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
    } catch (err) {
      console.log(`  could not remove ${d}; still running:\n${holders() || '  (none of this test\'s)'}`)
      throw err
    }
  }
  regDelete(KEY_I)
  regDelete(KEY_U)
  rmSync(LNK, { force: true })
  rmSync(LOG, { force: true })
}
const marker = (d) => (existsSync(path.join(d, 'marker.txt')) ? readFileSync(path.join(d, 'marker.txt'), 'utf8').trim() : existsSync(d) ? 'empty' : '-')
const born = (d) => (existsSync(d) ? statSync(d).birthtimeMs : 0)

/** The case seen on 2026-10-15 (installers.ps1's TwoCopies): One lost its registration, Two was installed and registered
 *  later. Then the packaged app over the stand-in in One, reading its updates from the feed. */
function twoCopies() {
  reset()
  run(V1, `/S /currentuser /D=${ONE}`)
  regDelete(KEY_I)
  regDelete(KEY_U)
  run(V1, `/S /currentuser /D=${TWO}`)
  cpSync(PACK, ONE, { recursive: true, force: true })
  writeFileSync(path.join(ONE, 'resources', 'app-update.yml'), `provider: generic\nurl: http://127.0.0.1:${PORT}/\nupdaterCacheDirName: bipane-insttest-updater\n`)
}

/** latest.yml naming 9.9.9 = build.mjs's 1.0.2 installer, on 127.0.0.1 only (no blockmap: a whole download) */
function serveFeed() {
  rmSync(FEED, { recursive: true, force: true })
  mkdirSync(FEED, { recursive: true })
  const name = path.basename(V2)
  copyFileSync(V2, path.join(FEED, name))
  const buf = readFileSync(V2)
  const sha512 = createHash('sha512').update(buf).digest('base64')
  writeFileSync(
    path.join(FEED, 'latest.yml'),
    `version: 9.9.9\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${buf.length}\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '${new Date().toISOString()}'\n`
  )
  const server = http.createServer((req, res) => {
    const file = path.join(FEED, path.basename(decodeURIComponent(new URL(req.url, 'http://feed').pathname)))
    if (!existsSync(file)) {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Length': statSync(file).size })
    createReadStream(file).pipe(res)
  })
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)))
}

/** The test copy in One, started, told to look for an update, and the version it got ready (null: none in 2 min) */
async function startAndGetReady(name, port) {
  const app = await launch({ name, exe: path.join(ONE, 'BipaneTest.exe'), port })
  await app.evaluate('window.explore.app.checkForUpdates().then(() => 1)')
  const ready = await app.waitFor('window.explore.app.updateState().then((s) => (s.status === "ready" ? s.version : null))', 120_000)
  return { app, ready }
}

if (!process.argv.includes('--no-pack')) {
  console.log('building and packing this working tree as BipaneTest …')
  execFileSync(process.execPath, [path.join(REPO, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], { cwd: REPO, stdio: 'ignore' })
  rmSync(path.join(ROOT, 'pack'), { recursive: true, force: true })
  builder(['--win', 'dir', '--publish', 'never', ...TEST_APP, `-c.directories.output=${path.join(ROOT, 'pack')}`], path.join(ROOT, 'build-pack.log'), {
    BIPANE_ALLOW_INSPECT: '1'
  })
}
if (!existsSync(path.join(PACK, 'BipaneTest.exe')) || !existsSync(V2)) {
  console.error('missing the pack or the installers: run build.mjs (and this without --no-pack) first')
  process.exit(1)
}

// --cases E3,E4: only those (E4 needs E3's state)
const cases = process.argv.includes('--cases') ? process.argv[process.argv.indexOf('--cases') + 1].split(',') : null
const want = (c) => !cases || cases.includes(c)

const server = await serveFeed()
let app = null
try {
  if (!(await waitUntilIdle())) {
    console.log('the PC did not become idle: not started')
    process.exitCode = 2
  } else {
    let ready

    if (want('E1')) {
      console.log('E1 a quit with the update downloaded: it goes into the copy that runs (One), not the registered one (Two)')
      twoCopies()
      const twoBorn = born(TWO)
      ;({ app, ready } = await startAndGetReady('update-quit', 9351))
      check('found and downloaded', ready === '9.9.9', ready)
      await app.close(20_000)
      check('One got the new version', !!(await until(() => marker(ONE) === '1.0.2', 90_000)), marker(ONE))
      check('Two left as it was', marker(TWO) === '1.0.1' && born(TWO) === twoBorn, marker(TWO))
      check('registration points at One', regValue(KEY_I, 'InstallLocation') === ONE, regValue(KEY_I, 'InstallLocation'))
      check('the installer ended', await installerGone(), holders())
    }

    if (want('E2')) {
      console.log("E2 再起動して更新: into One, and One starts afterwards (the start menu's shortcut is Two's)")
      twoCopies()
      const twoBorn = born(TWO)
      ;({ app, ready } = await startAndGetReady('update-restart', 9352))
      check('found and downloaded', ready === '9.9.9', ready)
      await app.evaluate('window.explore.app.installUpdate(), 1').catch(() => undefined)
      await until(() => app.exited, 20_000)
      app.page.close()
      const started = await until(() => existsSync(LOG) && readFileSync(LOG, 'utf8').trim(), 90_000)
      check('One got the new version', marker(ONE) === '1.0.2', marker(ONE))
      check('Two left as it was', marker(TWO) === '1.0.1' && born(TWO) === twoBorn, marker(TWO))
      check('One started afterwards', !!started && started.includes(path.join(ONE, 'BipaneTest.exe')), started)
      check('the installer ended', await installerGone(), holders())
    }

    if (want('E3')) {
      // (Electron's behaviour, not this change's: it passed before the change too, with the reasons 0x80000000, 0x1 and
      // 0 — Electron ended without its quit event, and electron-updater's quit hook logged nothing; 2026-10-15)
      console.log('E3 Windows ends the session with the update downloaded: Electron ends, no installer on the way out')
      twoCopies()
      ;({ app, ready } = await startAndGetReady('update-session-end', 9353))
      check('found and downloaded', ready === '9.9.9', ready)
      const lparam = process.argv.includes('--lparam') ? process.argv[process.argv.indexOf('--lparam') + 1] : '0x80000000'
      const said = execFileSync(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'endsession.ps1'), '-ProcessId', String(app.pid), '-LParam', lparam], { encoding: 'utf8' }).trim()
      console.log(`  sent the session's end: ${said}`)
      await until(() => app.exited, 5_000)
      console.log(`  ${app.exited ? 'the app ended by itself' : 'the app still running: closed'}`)
      if (!app.exited) await app.close(20_000) // (Windows would have ended it: the quit is what matters)
      else app.page.close()
      await sleep(15_000)
      // (an app from before the change installs into the registered copy, Two)
      check('no installer ran', holders() === '' && marker(ONE) === '1.0.1' && marker(TWO) === '1.0.1', `One ${marker(ONE)}, Two ${marker(TWO)} ${holders()}`)
      check('the app still in One', statSync(path.join(ONE, 'BipaneTest.exe')).size > 1_000_000, statSync(path.join(ONE, 'BipaneTest.exe')).size)
      check('registration still Two', regValue(KEY_I, 'InstallLocation') === TWO, regValue(KEY_I, 'InstallLocation'))
    }

    if (want('E4')) {
      console.log('E4 the next run after E3: the update installs at its quit')
      ;({ app, ready } = await startAndGetReady('update-next-run', 9354))
      check('ready again', ready === '9.9.9', ready)
      await app.close(20_000)
      check('One got the new version', !!(await until(() => marker(ONE) === '1.0.2', 90_000)), marker(ONE))
      check('the installer ended', await installerGone(), holders())
    }
    app = null
  }
} finally {
  if (app && !app.exited) kill(app.pid)
  server.close()
  await sleep(1000)
  reset()
  // each run's log (the updater's lines: "[update] …") kept next to the installers, the profiles removed
  for (const n of ['update-quit', 'update-restart', 'update-session-end', 'update-next-run']) {
    const log = path.join(E2E_ROOT, n, 'app-err.txt')
    if (existsSync(log)) copyFileSync(log, path.join(ROOT, `${n}.log`))
    rmSync(path.join(E2E_ROOT, n), { recursive: true, force: true })
  }
}
console.log(`fails: ${fails}`)
if (!process.exitCode) process.exitCode = fails ? 1 : 0
