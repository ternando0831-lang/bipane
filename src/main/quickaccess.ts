import { watch, promises as fs, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { t } from '@shared/i18n'
import type { QaPin } from '@shared/types'
import * as shellhost from './shellhost'
import { netCall } from './netguard'

/**
 * Windows' Quick Access (クイック アクセス): the pinned folders of Explorer's navigation pane — and of every app's Open /
 * Save dialogs — shared with Explore Me's pins (設定 → 全般). Read and changed by the helper (QuickAccess.cs: the
 * shell's own verbs, as the Files app does it). Windows rewrites one jump-list file whenever the pins change (and when
 * its frequent folders do): watched here, so a pin made in Explorer shows up in Explore Me at once.
 */

/** (lower case: compared with the name reported, lowered) */
const JUMP_LIST = 'f01b4d95cf55d32a.automaticdestinations-ms'
/** the helper's shell calls: a server that does not answer must not hold a pin or the list for long */
const TIMEOUT_MS = 10_000

/** sharing is on (the page watches the pins) */
let sharing = false
/** the pinned paths (lower case) while sharing, read when first needed; dropped whenever the pins may have changed */
let pinCache: string[] | null = null

const key = (p: string): string => p.replace(/[\\/]+$/, '').toLowerCase()

export async function qaList(): Promise<QaPin[]> {
  const list = await shellhost.call<QaPin[]>('qaList', {}, TIMEOUT_MS)
  const out = Array.isArray(list) ? list.filter((x) => x && typeof x.path === 'string' && typeof x.name === 'string') : []
  if (sharing) pinCache = out.filter((x) => x.fs).map((x) => key(x.path))
  return out
}

/** Changes to the pins, one at a time: "pintohome" is a toggle, and two pins of one folder at once (a move followed
 *  twice) could both find it unpinned — the second taking the first one's pin off. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

/** Pin a folder (at the end, as Explorer does); true once Quick Access has it. A folder on a server that does not
 *  answer is refused before the shell is asked (it would wait on the server). */
export async function qaPin(p: string): Promise<boolean> {
  const st = await netCall(p, () => fs.stat(p))
  if (!st.isDirectory()) throw new Error(t('フォルダーではありません'))
  return inTurn(() => {
    pinCache = null
    return shellhost.call<boolean>('qaPin', { path: p }, TIMEOUT_MS)
  })
}

/** Take a pin off; true once it is gone (also when it was not there). */
export function qaUnpin(p: string): Promise<boolean> {
  return inTurn(() => {
    pinCache = null
    return shellhost.call<boolean>('qaUnpin', { path: p }, TIMEOUT_MS)
  })
}

/**
 * Whether renaming `p` goes through the shell: while sharing, when it or a folder in it is pinned. Only the shell's own
 * rename takes a pin along, in its place (a pin inside it too); after Node's the pin stays on the old path, and no
 * change notice sent afterwards moves it (measured 2026-09-27).
 */
export async function renameThroughShell(p: string): Promise<boolean> {
  if (!sharing || !shellhost.available()) return false
  if (!pinCache) await qaList().catch(() => undefined)
  const k = key(p)
  return !!pinCache?.some((x) => x === k || x.startsWith(k + '\\'))
}

/** The shell's rename (no window: a clash is refused, never merged). */
export function shellRename(from: string, to: string): Promise<void> {
  return inTurn(() => {
    pinCache = null
    return shellhost.call<void>('shellRename', { from, to }, 30_000)
  })
}

// ---- the watch ----
let watcher: FSWatcher | null = null
let timer: NodeJS.Timeout | null = null
let notify: (() => void) | null = null

/** Watch the pins while sharing is on; `changed` is called (a little after the last write) when they may have changed. */
export function watchQuickAccess(on: boolean, changed: () => void): void {
  notify = changed
  sharing = on
  pinCache = null
  if (!on) return stopWatch()
  if (watcher) return
  const dir = path.join(process.env['APPDATA'] ?? '', 'Microsoft', 'Windows', 'Recent', 'AutomaticDestinations')
  try {
    watcher = watch(dir, { persistent: false }, (_ev, name) => {
      if (!name || name.toLowerCase() !== JUMP_LIST) return
      pinCache = null
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        notify?.()
      }, 300)
    })
    watcher.on('error', () => stopWatch()) // (the page also reads the pins again when the window comes back)
  } catch (err) {
    console.error('[quickaccess] watch', err instanceof Error ? err.message : err)
    watcher = null
  }
}

function stopWatch(): void {
  watcher?.close()
  watcher = null
  if (timer) clearTimeout(timer)
  timer = null
}
