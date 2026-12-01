import { t } from '@shared/i18n'

/**
 * File calls on another computer — a UNC path, or a path on a mapped network drive — go through here. A share whose
 * server stopped answering (a VPN that dropped, a NAS asleep, a PC switched off) took 20–60 s per call, and each call
 * held one of the main process's four file threads (or one of the helper's) for all of it: the pins, the recent folders
 * and the tree asking about it filled them, and the address bar and every other file call of the app waited behind.
 *
 * So: at most two calls at a time per server and three for all servers together (this PC's own files always have a
 * thread), a deadline after which the caller gets "no answer" at once (the call itself runs on and keeps its place
 * until it ends), and a server that gave no answer is left alone for a while — calls to it fail at once — until one
 * call is let through to try it again.
 */

export const MAX_PER_SERVER = 2
export const MAX_NETWORK = 3
/** How long a server that gave no answer is left alone before one call tries it again. */
export const DOWN_MS = 30_000
/** A call that took this long and then failed was a server not answering: a missing file on a server that answers
 *  fails at once. */
export const HUNG_MS = 4_000
/** Deadlines: a listing may be slow and still fine (a big folder over a VPN: as long as the helper itself waits for
 *  one); a question about one item is not. A server that is off fails on its own after ~20 s (SMB's timeout) — the
 *  deadline is for one that took the connection and then says nothing. */
export const LIST_DEADLINE_MS = 60_000
export const ITEM_DEADLINE_MS = 15_000

/** 高度な設定 → ネットワーク (a VPN user may want longer, a LAN user shorter): the three above as in force */
const limits = { list: LIST_DEADLINE_MS, item: ITEM_DEADLINE_MS, down: DOWN_MS }
export function setNetLimits(l: { listMs: number; itemMs: number; downMs: number }): void {
  limits.list = l.listMs
  limits.item = l.itemMs
  limits.down = l.downMs
}
/** the deadline of a listing (and of the other calls that may take long: an archive's password check, its parts) */
export const listDeadline = (): number => limits.list

/** Error codes that say the server cannot be reached at all. */
const UNREACHABLE = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'EHOSTDOWN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETPATH'])

export class NetDownError extends Error {
  readonly code = 'EHOSTDOWN'
  constructor(readonly server: string) {
    super(t('{server} から応答がありません', { server }))
  }
}

/** Mapped network drives ("Z:"), from the last drive list the app read (fs:drives). */
const networkDrives = new Set<string>()

/** A drive list came in: remember which drives are mapped network drives (GetDriveType 4). */
/** The mapped network drives known now ("Z:"), for a worker that tells servers from this PC's own drives itself. */
export function mappedDrives(): string[] {
  return [...networkDrives]
}

export function noteDrives(drives: Array<{ path: string; type?: number }>): void {
  networkDrives.clear()
  for (const d of drives) if (d.type === 4 && /^[A-Za-z]:/.test(d.path)) networkDrives.add(d.path.slice(0, 2).toUpperCase())
}

/** A mapped network drive was just disconnected: stop treating its letter as a network share right away. */
export function forgetNetworkDrive(root: string): void {
  if (/^[A-Za-z]:/.test(root)) networkDrives.delete(root.slice(0, 2).toUpperCase())
}

/**
 * The server a path is on: `\\server` (lower case) for a UNC path — `\\?\UNC\server\…` too — and the drive (`Z:`)
 * for a mapped network drive; null for this PC's own files and for device paths (`\\.\…`, `\\?\C:\…`).
 */
export function serverOf(p: string, isNetworkDrive: (drive: string) => boolean = (d) => networkDrives.has(d)): string | null {
  if (typeof p !== 'string') return null
  let s = p.replace(/\//g, '\\')
  if (/^\\\\\?\\UNC\\/i.test(s)) s = '\\\\' + s.slice(8)
  else if (s.startsWith('\\\\?\\') || s.startsWith('\\\\.\\')) s = s.slice(4)
  if (s.startsWith('\\\\')) {
    const end = s.indexOf('\\', 2)
    const server = (end < 0 ? s.slice(2) : s.slice(2, end)).toLowerCase()
    return server ? '\\\\' + server : null
  }
  if (/^[A-Za-z]:/.test(s)) {
    const drive = s.slice(0, 2).toUpperCase()
    return isNetworkDrive(drive) ? drive : null
  }
  return null
}

/** Whether calls may go to one server. The clock is passed in (the tests). */
export class Breaker {
  private downUntil = 0
  private probing = false
  /** (`downMs` given: the tests' own; otherwise the setting's at the time it is needed) */
  constructor(private readonly downMs?: number) {}
  /** 'go': it answers (as far as is known); 'probe': it gave no answer, and this call is the one that tries it
   *  again; 'no': it is being left alone. */
  allow(now: number): 'go' | 'probe' | 'no' {
    if (this.downUntil === 0) return 'go'
    if (now < this.downUntil || this.probing) return 'no'
    this.probing = true
    return 'probe'
  }
  get down(): boolean {
    return this.downUntil !== 0
  }
  answered(): void {
    this.downUntil = 0
    this.probing = false
  }
  noAnswer(now: number): void {
    this.downUntil = now + (this.downMs ?? limits.down)
    this.probing = false
  }
}

/** At most `max` inside at once; the rest wait their turn. */
export class Gate {
  private inside = 0
  private readonly queue: Array<() => void> = []
  constructor(private readonly max: number) {}
  /** true once inside; false when `waitMs` passed first (it waited in line, and has left the line) */
  enter(waitMs = Infinity): Promise<boolean> {
    if (this.inside < this.max) {
      this.inside++
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined
      const take = (): void => {
        clearTimeout(timer)
        resolve(true)
      }
      this.queue.push(take)
      if (waitMs !== Infinity)
        timer = setTimeout(() => {
          const i = this.queue.indexOf(take)
          if (i < 0) return
          this.queue.splice(i, 1)
          resolve(false)
        }, Math.max(0, waitMs))
    })
  }
  leave(): void {
    const next = this.queue.shift()
    if (next) next() // the place passes straight on
    else this.inside--
  }
  get busy(): number {
    return this.inside
  }
}

const breakers = new Map<string, Breaker>()
const gates = new Map<string, Gate>()
const allServers = new Gate(MAX_NETWORK)

/** Whether `p` is on a server that is being left alone now (it gave no answer a moment ago). */
export function serverDown(p: string): boolean {
  const s = serverOf(p)
  return !!s && !!breakers.get(s)?.down
}

function breakerFor(server: string): Breaker {
  let b = breakers.get(server)
  if (!b) breakers.set(server, (b = new Breaker()))
  return b
}
function gateFor(server: string): Gate {
  let g = gates.get(server)
  if (!g) gates.set(server, (g = new Gate(MAX_PER_SERVER)))
  return g
}

/**
 * Run `fn`, a file call about `p`. For this PC's own files it just runs. On a server: in turn (see above), throwing
 * NetDownError at once while the server is left alone, and when `deadlineMs` passes without an answer. `failed`: for
 * calls that report a failure in their result instead of throwing (a listing's `error`).
 */
export async function netCall<T>(p: string, fn: () => Promise<T>, deadlineMs = limits.item, failed?: (r: T) => boolean | string): Promise<T> {
  const server = serverOf(p)
  if (!server) return fn()
  const b = breakerFor(server)
  const asked = Date.now()
  const ticket = b.allow(asked)
  if (ticket === 'no') throw new NetDownError(server)
  // the deadline counts from the call, the wait for a turn included: behind calls to a server that went silent, the line
  // only moved once those ended — tens of seconds, also after the server was given up on (R4)
  const left = (): number => deadlineMs - (Date.now() - asked)
  const g = gateFor(server)
  const noTurn = (): never => {
    if (ticket === 'probe') b.noAnswer(Date.now()) // (the one let through to try it again never got to)
    throw new NetDownError(server)
  }
  if (!(await g.enter(left()))) noTurn()
  if (!(await allServers.enter(left()))) {
    g.leave()
    noTurn()
  }
  // given up on while this call waited its turn: not this one's to try
  if (ticket === 'go' && b.down) {
    allServers.leave()
    g.leave()
    throw new NetDownError(server)
  }
  const started = Date.now()
  // no answer: a failure that took long (a missing file on a server that answers fails at once), or one that says the
  // server cannot be reached however fast it came. Not UNKNOWN: Node gives it for "no such share" (a typo) as well as
  // for "no such server" — taking it as no answer would cut off the whole server over a typo — and Windows remembers a
  // server that did not answer, failing further calls at once for a while (they hold no thread then)
  const slowFailure = (code?: unknown): boolean =>
    UNREACHABLE.has(String(code)) || (Date.now() - started >= HUNG_MS && code !== 'EACCES' && code !== 'EPERM')
  const failedResult = (r: T): boolean => {
    const f = failed?.(r)
    if (!f) return false
    return slowFailure(typeof f === 'string' ? f : undefined)
  }
  const run = fn()
  let timedOut = false
  let settled = false
  // the call keeps its place until it really ends, even after the caller was told "no answer": the threads it holds
  // are held until then — but once the deadline tripped the breaker, late settlement must not overwrite breaker state
  void run
    .then(
      (r) => {
        settled = true
        if (timedOut) return
        if (failedResult(r)) b.noAnswer(Date.now())
        else b.answered()
      },
      (err: NodeJS.ErrnoException) => {
        settled = true
        if (timedOut) return
        if (slowFailure(err?.code)) b.noAnswer(Date.now())
        else b.answered()
      }
    )
    .finally(() => {
      allServers.leave()
      g.leave()
    })
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        if (settled) return
        timedOut = true
        b.noAnswer(Date.now())
        reject(new NetDownError(server))
      },
      // (what is left of it after the wait: at least a moment for the call itself)
      Math.max(left(), 1000)
    )
  })
  try {
    return await Promise.race([run, deadline])
  } finally {
    clearTimeout(timer)
  }
}
