// The test instance for the GUI checks (run.mjs): the app — the dev build, or a packaged Bipane.exe given in APP_EXE —
// started with a profile of its own and a debugging port, and driven over the DevTools protocol. The user's own Bipane
// (its profile, its window, its single-instance lock, its tabs and settings) is not touched.
//
// Rules learned the hard way (CLAUDE.md, 動作確認の手順): wait until the PC is idle before a window that takes the
// keyboard comes up; keep the test window painting when another window covers it; give every wait a deadline; close the
// app normally (a killed app loses its last few seconds of localStorage); put back what a check sent to the recycle bin.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, sleep } from '../bench/cdp.mjs'
import { kill } from '../bench/procs.mjs'

export { sleep }
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO = path.resolve(HERE, '..', '..')
/** Every check's folders and profiles live under here (not under the session scratchpad: Windows' temp clean-up and
 *  the end of a session took the scripts and the data with them) */
export const E2E_ROOT = path.join(process.env.TEMP ?? 'C:\\Windows\\Temp', 'bipane-e2e')
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

/** Run one of the PowerShell helpers in win\ with these arguments; its output, trimmed. */
export function ps(script, args = []) {
  return execFileSync(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'win', script), ...args.map(String)], {
    encoding: 'utf8',
    timeout: 60_000
  }).trim()
}

export const idleMs = () => Number(ps('idle.ps1'))

/** Wait until nobody has touched the keyboard or the mouse for `needMs`; false when that did not happen in `giveUpMs`. */
export async function waitUntilIdle(needMs = 90_000, giveUpMs = 40 * 60_000, say = console.log) {
  const until = Date.now() + giveUpMs
  let told = false
  for (;;) {
    const idle = idleMs()
    if (idle >= needMs) return true
    if (Date.now() > until) return false
    if (!told) say(`waiting for the PC to be idle for ${needMs / 1000} s …`)
    told = true
    await sleep(Math.max(5_000, needMs - idle))
  }
}

const FLAGS = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']
/** the main window's title ends so ("<folder> — Bipane"); the settings window's is "設定 - Bipane" */
const MAIN_TITLE = '— Bipane'

/**
 * Start a test instance. `name` names its folder under E2E_ROOT (profile, log, screenshots). `state` is written to the
 * profile's saved state before the page reads it (the tabs, the panes, the preferences — the shape of state.ts's save);
 * `port` the debugging port.
 */
export async function launch({ name, state, port = 9333, exe = process.env.APP_EXE, args = [], env = {}, keepProfile = false }) {
  const dir = path.join(E2E_ROOT, name)
  const profile = path.join(dir, 'profile')
  // (keepProfile: a second start on what the first one saved — what comes back at a start is the point)
  if (!keepProfile) rmSync(profile, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const logPath = path.join(dir, 'app-err.txt')
  const log = openSync(logPath, 'w')
  const electron = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe')
  const child = spawn(exe || electron, [...(exe ? [] : [REPO]), `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, ...FLAGS, ...args], {
    stdio: ['ignore', log, log],
    env: { ...process.env, ...env }
  })
  let exited = false
  child.on('exit', () => (exited = true))
  const app = {
    dir,
    profile,
    pid: child.pid,
    child,
    get exited() {
      return exited
    }
  }
  try {
    app.page = await connect(port, 'index.html', 30_000)
  } catch (err) {
    kill(child.pid)
    throw err
  }
  Object.assign(app, pageHelpers(app.page))
  await app.waitFor('!!window.explore && document.readyState === "complete"', 20_000)
  if (state) {
    // written, then the page's own save switched off so its unload does not put the old state back, then read again
    await app.page.evaluate(
      `localStorage.setItem('explore-me:state', ${JSON.stringify(JSON.stringify(state))}); Storage.prototype.setItem = function () {}; location.reload(); 1`
    )
    await sleep(800)
    await app.waitFor('!!window.explore && document.readyState === "complete" && document.querySelector("#app.ready")', 20_000)
  }
  await app.page.send('Runtime.enable')

  /** The settings window, opened (on `section`) and connected. */
  app.settings = async (section = '') => {
    await app.page.evaluate(`window.explore.prefs.openWindow(${JSON.stringify(section)}); 1`)
    const s = await connect(port, 'settings.html', 15_000)
    const h = pageHelpers(s)
    await h.waitFor('document.readyState === "complete" && !!document.querySelector("#s-content .s-card")', 10_000)
    return { page: s, ...h }
  }
  /** A screenshot of the page as Chromium draws it (no Mica: that is Windows' part) */
  app.capture = async (file) => {
    const shot = await app.page.send('Page.captureScreenshot', { format: 'png' })
    const out = path.join(dir, file)
    writeFileSync(out, Buffer.from(shot.result.data, 'base64'))
    return out
  }
  /** A screenshot of the window as the screen shows it (Mica, the caption buttons). The main window by its title's
   *  "— Bipane" (the settings window is "設定 - Bipane": it was taken instead while it was in front) */
  app.screenshot = (file, title = MAIN_TITLE) => {
    const out = path.join(dir, file)
    const r = ps('shot.ps1', ['-ProcessId', child.pid, '-Out', out, '-Title', title])
    return r === 'saved' ? out : null
  }
  /** Real mouse input at page coordinates (see win\mouse.ps1): "ok", or why nothing was pressed ("COVERED …": another
   *  app's window under the press or the drop; `dropPid`, the process whose window must be under the drop instead) */
  app.mouse = async (action, x, y, more = {}) => {
    const scale = await app.page.evaluate('window.devicePixelRatio')
    const a = ['-ProcessId', child.pid, '-Action', action, '-X', x, '-Y', y, '-Scale', scale, '-Title', MAIN_TITLE]
    if (more.toX !== undefined) a.push('-ToX', more.toX, '-ToY', more.toY)
    if (more.holdMs) a.push('-HoldMs', more.holdMs)
    if (more.dropPid) a.push('-DropPid', more.dropPid)
    return ps('mouse.ps1', a)
  }
  /** The window to the foreground, no input (see win\mouse.ps1 and EmWin.Front in win\win.cs): "ok", "ok from <the app
   *  that was in front>" or "NOT_FRONT …" */
  app.front = () => ps('mouse.ps1', ['-ProcessId', child.pid, '-Action', 'front', '-Title', MAIN_TITLE])
  /** Real key presses ("ctrl+shift+2") from Windows (see win\keys.ps1) */
  app.keys = (...combos) => ps('keys.ps1', ['-ProcessId', child.pid, '-Title', MAIN_TITLE, '-Combo', combos.join(',')])
  /** The middle of the first element matching `selector` (whose text holds `text`), scrolled into view; null if none */
  app.centerOf = (selector, text) =>
    app.page.evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.offsetParent && (${JSON.stringify(text ?? '')} === '' || e.textContent.includes(${JSON.stringify(text ?? '')})))
      if (!el) return null
      el.scrollIntoView({ block: 'nearest' })
      const b = el.getBoundingClientRect()
      return { x: b.left + Math.min(40, b.width / 2), y: b.top + b.height / 2 }
    })()`)
  /** Lines of the app's log that mean something went wrong (renderer errors are forwarded to it) */
  app.logErrors = () =>
    readFileSync(logPath, 'utf8')
      .split('\n')
      .filter((l) => /\[renderer\]|uncaught|unhandled|\[load failed\]/i.test(l))
  /** Close the app the way a user does, so it saves; killed only when it does not go in `ms` */
  app.close = async (ms = 10_000) => {
    if (exited) return app.page.close()
    try {
      await app.page.evaluate('window.explore.win.close(); 1')
    } catch {
      /* the page went first */
    }
    const until = Date.now() + ms
    while (!exited && Date.now() < until) await sleep(200)
    if (!exited) kill(child.pid)
    app.page.close()
  }
  return app
}

/** evaluate / waitFor / key / type / click on a connected page */
function pageHelpers(page) {
  return {
    evaluate: (expr) => page.evaluate(expr),
    /** The first truthy value of `expr` within `ms`, or null */
    async waitFor(expr, ms = 10_000) {
      const until = Date.now() + ms
      while (Date.now() < until) {
        try {
          const v = await page.evaluate(expr)
          if (v) return v
        } catch {
          /* the page is between loads */
        }
        await sleep(100)
      }
      return null
    },
    key: (combo) => page.key(combo),
    type: (text) => page.type(text),
    click: (selector, index = 0) => page.click(selector, index)
  }
}

/** A clean folder for a check's files */
export function freshFolder(...parts) {
  const dir = path.join(E2E_ROOT, ...parts)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * Take what a check sent to the recycle bin from `folder` back out for good (purge, not restore: restoring can leave
 * an orphan $I record behind when the shell only removes $R), then prove the folder is gone from the bin. Removing
 * the test folder first keeps the purge from putting anything back (CLAUDE.md: no test leftovers in the user's bin).
 */
export async function restoreBinned(app, folder) {
  const items = await app.evaluate(`window.explore.fs.trashList(${JSON.stringify(folder)}, 500)`)
  rmSync(folder, { recursive: true, force: true })
  if (!items?.length) return 0
  const refs = items.map((i) => ({ path: i.path, since: i.deleted - 2000, until: i.deleted + 2000 }))
  for (let attempt = 0; attempt < 3; attempt++) {
    await app.evaluate(`window.explore.fs.purgeTrash(${JSON.stringify(refs)})`)
    await sleep(150)
    const left = await app.evaluate(`window.explore.fs.trashList(${JSON.stringify(folder)}, 500)`)
    if (!left?.length) return items.length
  }
  const left = await app.evaluate(`window.explore.fs.trashList(${JSON.stringify(folder)}, 500)`)
  throw new Error(`e2e: ${left?.length ?? '?'} recycle-bin item(s) from ${folder} survived purge`)
}

/** Test leftovers: orphan $I records in any drive's bin whose original path is under `root`. */
export function orphanTrashWithin(root) {
  const found = []
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const base = `${letter}:\\$Recycle.Bin`
    let sids = []
    try { sids = readdirSync(base) } catch { continue }
    for (const sid of sids) {
      const dir = path.join(base, sid)
      let names = []
      try { names = readdirSync(dir) } catch { continue }
      const rs = new Set(names.filter((n) => n.startsWith('$R')).map((n) => n.slice(2).toLowerCase()))
      for (const n of names) {
        if (!n.startsWith('$I') || rs.has(n.slice(2).toLowerCase())) continue
        try {
          const b = readFileSync(path.join(dir, n))
          const ver = b.readBigInt64LE(0)
          let original = ''
          if (ver === 2n) { const c = b.readInt32LE(24); original = b.subarray(28, 28 + c * 2).toString('utf16le') }
          else if (ver === 1n) original = b.subarray(24, 24 + 520).toString('utf16le')
          original = original.split('\0')[0]
          if (original.toLowerCase().startsWith(root.toLowerCase())) found.push(original)
        } catch { }
      }
    }
  }
  return found
}

/** The saved state for a test instance: preferences on top of what the app would start with, and one or two panes */
export function stateWith({ prefs = {}, left = [], right = [], single = right.length === 0, preview = false, active = 0 }) {
  const tabs = (paths) => paths.map((p) => (typeof p === 'string' ? { path: p, view: 'details' } : p))
  return {
    // the test PC hides extensions (Explorer's setting): rows found by name need them shown
    extensions: 'show',
    startup: 'restore',
    whatsNew: false,
    autoUpdate: false,
    ...prefs,
    preview,
    single,
    activePane: active,
    panes: [
      { tabs: tabs(left), active: 0 },
      { tabs: tabs(right), active: 0 }
    ]
  }
}
