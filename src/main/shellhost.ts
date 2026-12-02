import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * The resident Windows helper (`native/exploreme-shell`, C#): directory listing, shell icons / thumbnails, the shell
 * context menu, property sheets, the clipboard and the recycle bin through Win32 / COM directly.
 * One process, newline-delimited JSON over stdio. When it cannot start (or keeps crashing) every caller falls
 * back to its Node implementation, so the app still works without it.
 */

interface Pending {
  op: string
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout | null
  /** progress lines ({"id":n,"ev":…}) before the answer */
  onEvent?: (ev: unknown) => void
  /** the helper process it was sent to (its end fails only its own requests) */
  proc: ChildProcess
}

/** Ops that show a modal dialog owned by the app's window: Windows disables the window while it is up. (emptyTrash:
 *  Windows' own progress and error windows, owned by the app's — left out, a helper gone meanwhile left the window
 *  disabled: R5) */
const MODAL_OPS = new Set(['openWith', 'trash', 'emptyTrash', 'menu', 'share', 'driveEject', 'netMap', 'netDisconnectDialog'])

/** The shell menus' theme (the app's): sent again to a helper started anew, which came up in Windows' own (R5). */
let menuDark: boolean | null = null
export function setMenuTheme(dark: boolean): void {
  menuDark = dark
  void call('theme', { dark }).catch(() => undefined)
}
const exitListeners = new Set<(hadModal: boolean) => void>()
/** The helper went away (crashed, or killed); `hadModal`: a dialog of it that disabled the app's window was up. */
export function onExit(fn: (hadModal: boolean) => void): void {
  exitListeners.add(fn)
}
const notifyListeners = new Set<(name: string) => void>()
/** Unsolicited push notifications from the helper (e.g. "drivesChanged" from WPD / This PC watcher). */
export function onNotify(fn: (name: string) => void): () => void {
  notifyListeners.add(fn)
  return () => notifyListeners.delete(fn)
}

/** Error from the helper, carrying a Node-style code (ENOENT, EACCES, …) for `describeError`. */
export class HostError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

let child: ChildProcess | null = null
let ready: Promise<boolean> | null = null
let seq = 0
const pending = new Map<number, Pending>()
/** crash timestamps: three within a minute and the helper stays off for this session */
const crashes: number[] = []
let disabled = false

/** 高度な設定 → サムネイルを作る作業の数 (0: the helper chooses, half the processors, 3–6). The helper reads it when it
 *  starts: index.ts gives the saved value before the first start, and a change shows at the next one. */
let thumbWorkers = 0
export function setThumbWorkers(n: number): void {
  thumbWorkers = n
}

function exePath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'exploreme-shell.exe')
  // development: a test build can run next to a running copy of the app, whose own exe is locked
  return process.env['EXPLOREME_SHELL_EXE'] || path.join(app.getAppPath(), 'resources', 'exploreme-shell.exe')
}

function onLine(line: string): void {
  let m: { id?: number; ok?: boolean; r?: unknown; code?: string; e?: string; ev?: unknown; notify?: string }
  try {
    m = JSON.parse(line)
  } catch {
    console.error('[exploreme-shell] bad line', line.slice(0, 200))
    return
  }
  if (typeof m.notify === 'string') {
    for (const fn of notifyListeners) {
      try {
        fn(m.notify)
      } catch (err) {
        console.error('[exploreme-shell] notify handler', err)
      }
    }
    return
  }
  if (m.id === undefined) return
  const p = pending.get(m.id)
  if (!p) return
  if (m.ev !== undefined) {
    // progress of a request still running (copyFile): not its answer
    try {
      p.onEvent?.(m.ev)
    } catch (err) {
      console.error('[exploreme-shell] event handler', err)
    }
    return
  }
  pending.delete(m.id)
  if (p.timer) clearTimeout(p.timer)
  if (m.ok) p.resolve(m.r)
  else p.reject(new HostError(m.code ?? 'EFAIL', m.e ?? 'exploreme-shell error'))
}

function start(): Promise<boolean> {
  if (disabled) return Promise.resolve(false)
  if (ready) return ready
  const exe = exePath()
  if (!existsSync(exe)) {
    console.error('[exploreme-shell] missing', exe)
    giveUp()
    return Promise.resolve(false)
  }
  ready = new Promise<boolean>((resolve) => {
    let settled = false
    const settle = (ok: boolean): void => {
      if (!settled) {
        settled = true
        resolve(ok)
      }
    }
    // (a count set for measuring in the environment wins over the setting)
    const env = thumbWorkers > 0 && !process.env['EXPLOREME_THUMB_WORKERS'] ? { ...process.env, EXPLOREME_THUMB_WORKERS: String(thumbWorkers) } : process.env
    const c = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env })
    child = c
    /** the start of a line still coming in — this process's own: a line cut off by its end must not be glued in
     *  front of the next process's "ready" */
    let parts: string[] = []
    c.on('error', (err) => {
      console.error('[exploreme-shell] spawn failed', err.message)
      giveUp()
      settle(false)
    })
    c.stderr?.on('data', (d: Buffer) => console.error(String(d).trimEnd()))
    // writing to a helper that just died must not surface as an uncaught EPIPE; its exit rejects the callers
    c.stdin?.on('error', (err) => console.error('[exploreme-shell] stdin', err.message))
    // a string decoder: a pipe chunk can end in the middle of a multi-byte character (Japanese names), which a
    // per-chunk toString('utf8') would turn into U+FFFD in one random entry of a big listing
    c.stdout?.setEncoding('utf8')
    c.stdout?.on('data', (d: string) => {
      // a big answer (a folder of 100,000 items is one 8 MB line) comes in many chunks: look for the line end in the
      // new chunk only and join the pieces once, instead of re-joining and re-scanning everything each time
      let i = d.indexOf('\n')
      if (i < 0) {
        parts.push(d)
        return
      }
      let line = parts.length ? parts.join('') + d.slice(0, i) : d.slice(0, i)
      parts = []
      for (;;) {
        if (!settled && line.startsWith('{"ready"')) {
          settle(true)
          if (menuDark !== null) void call('theme', { dark: menuDark }).catch(() => undefined)
        } else onLine(line)
        const from = i + 1
        i = d.indexOf('\n', from)
        if (i < 0) {
          if (from < d.length) parts.push(d.slice(from))
          break
        }
        line = d.slice(from, i)
      }
    })
    let ended = false
    /** The callers still waiting on this process are failed — after what it wrote before it ended has been read:
     *  'exit' can come before the last of stdout, and an answer written just before a crash (a trash that did happen)
     *  was thrown away and the work done again by the fallback. 'close' comes once the pipes are drained. */
    const failWaiting = (code: number | null): void => {
      if (ended) return
      ended = true
      let hadModal = false
      for (const [id, p] of pending) {
        if (p.proc !== c) continue
        if (p.timer) clearTimeout(p.timer)
        if (MODAL_OPS.has(p.op)) hadModal = true
        p.reject(new HostError('EHOST', `exploreme-shell exited (${code})`))
        pending.delete(id)
      }
      for (const fn of exitListeners) fn(hadModal)
    }
    c.on('exit', (code) => {
      if (child === c) {
        child = null
        ready = null
      }
      // (a pipe held open by something else must not keep the callers waiting forever)
      const late = setTimeout(() => failWaiting(code), 1000)
      c.once('close', () => {
        clearTimeout(late)
        failWaiting(code)
      })
      settle(false)
      if (quitting) return
      const now = Date.now()
      crashes.push(now)
      while (crashes.length && now - crashes[0] > 60_000) crashes.shift()
      console.error(`[exploreme-shell] exited with ${code}`)
      if (crashes.length >= 3) {
        console.error('[exploreme-shell] crashing repeatedly: falling back to the Node implementations')
        giveUp()
      }
    })
    // a helper that never says "ready" is as good as none: stop it (its exit counts as a crash), so the next call
    // starts a fresh one instead of every call failing against a half-started process for the whole session
    setTimeout(() => {
      if (settled) return
      console.error('[exploreme-shell] no ready signal in 8s')
      settle(false)
      c.kill()
    }, 8000)
  })
  return ready
}

let quitting = false

/** Whether the shell helper process is still alive and worth draining briefly on quit. */
export function needsHelperShutdown(): boolean {
  const c = child
  return !!c && c.exitCode === null && c.signalCode === null
}

/**
 * Mark quitting (suppressing exit crash accounting), close stdin so the helper exits cleanly, and wait briefly
 * (up to `timeoutMs`, default 300 ms) so it releases its exe lock (auto-update) while still letting user-opened
 * property sheets outlive the app past the timeout.
 */
export function shutdownHelper(timeoutMs = 300): Promise<void> {
  quitting = true
  const c = child
  c?.stdin?.end()
  if (!c || c.exitCode !== null || c.signalCode !== null || timeoutMs <= 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(tm)
      c.off('exit', finish)
      resolve()
    }
    const tm = setTimeout(finish, timeoutMs)
    c.once('exit', finish)
  })
}

/** The app window's handle (decimal), passed as the owner of dialogs the helper shows so they come up in front. */
let owner = '0'
export function setOwnerWindow(hwnd: string): void {
  owner = hwnd
}
export function ownerWindow(): string {
  return owner
}

/** Start the helper early so the first listing does not pay for the process start. */
export function warmUp(): void {
  void start()
}

/** True when the helper is running (or can still be started). */
export function available(): boolean {
  return !disabled
}

/** The helper is given up on for this session (its exe missing — a virus scanner may take it —, it would not start, or
 *  it kept crashing): the page says so once, instead of thumbnails and type names going plain with nothing said. */
const downListeners = new Set<() => void>()
export function onGiveUp(fn: () => void): void {
  downListeners.add(fn)
}
function giveUp(): void {
  if (disabled) return
  disabled = true
  for (const fn of downListeners) fn()
}

/**
 * Send one request. `timeoutMs = null` for operations that wait on the user (menus, dialogs).
 * Rejects with `HostError('EHOST')` when the helper is unavailable — callers then use their fallback.
 */
export async function call<T>(op: string, args: Record<string, unknown> = {}, timeoutMs: number | null = 15_000): Promise<T> {
  return send<T>(op, args, timeoutMs)
}

async function send<T>(op: string, args: Record<string, unknown>, timeoutMs: number | null, onEvent?: (ev: unknown) => void, onId?: (id: number) => void): Promise<T> {
  if (!(await start()) || !child?.stdin) throw new HostError('EHOST', 'exploreme-shell unavailable')
  const proc = child
  const id = ++seq
  return new Promise<T>((resolve, reject) => {
    const timer =
      timeoutMs === null
        ? null
        : setTimeout(() => {
            pending.delete(id)
            reject(new HostError('ETIMEDOUT', `${op} timed out`))
          }, timeoutMs)
    pending.set(id, { op, resolve: resolve as (v: unknown) => void, reject, timer, onEvent, proc })
    proc.stdin!.write(JSON.stringify({ ...args, id, op }) + '\n')
    onId?.(id)
  })
}

/**
 * A request that reports progress on the way (`onEvent`) and can be stopped: `cancel()` sends `cancelOp` with the
 * request's id as its `target` (e.g. copyFile / copyCancel). No timeout: it runs as long as the work does.
 */
export function callStream<T>(op: string, args: Record<string, unknown>, onEvent: (ev: unknown) => void, cancelOp: string): { result: Promise<T>; cancel(): void } {
  let id: number | null = null
  let stop = false
  const cancel = (): void => {
    stop = true
    if (id !== null) void send(cancelOp, { target: id }, 5000).catch(() => undefined)
  }
  const result = send<T>(op, args, null, onEvent, (n) => {
    id = n
    if (stop) cancel() // asked before the request went out
  })
  return { result, cancel }
}

/** The helper could not run the request at all (not an ordinary file-system error): use the fallback. */
export function isHostFailure(err: unknown): boolean {
  return err instanceof HostError && err.code === 'EHOST'
}
