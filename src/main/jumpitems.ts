// The taskbar's jump list (E3, 0.14): the pinned folders and the recent ones under the app's button, as Explorer has
// them under its own. Each opens in this app (a second start hands the folder to the running one). Pure: index.ts gives
// the result to app.setJumpList, the tests read it.
import { isWinPath } from './winpaths'

export interface JumpPlaces {
  pinned: Array<{ name: string; path: string }>
  recent: string[]
}

/** what each list shows at most (Windows shows about ten per category before cutting) */
export const JUMP_MAX = 10

export interface JumpLaunch {
  /** the exe to run: this one */
  program: string
  /** before the folder: the app folder of a development run */
  baseArgs: string[]
  /** a folder's icon (shell32.dll's) */
  iconPath: string
  iconIndex: number
}

/** What the page sent, shaped: full Windows paths only (no URI, nothing relative, no quote), names cut short */
export function sanitizeJumpPlaces(raw: unknown): JumpPlaces {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pinned: JumpPlaces['pinned'] = []
  for (const f of Array.isArray(r['pinned']) ? r['pinned'] : []) {
    const p = (f as { path?: unknown })?.path
    const n = (f as { name?: unknown })?.name
    if (!isWinPath(p) || pinned.length >= JUMP_MAX) continue
    pinned.push({ path: p, name: typeof n === 'string' && n.trim() ? n.trim().slice(0, 120) : tail(p) })
  }
  const recent: string[] = []
  const pinnedKeys = new Set(pinned.map((f) => f.path.toLowerCase()))
  for (const p of Array.isArray(r['recent']) ? r['recent'] : []) {
    if (!isWinPath(p) || recent.length >= JUMP_MAX || pinnedKeys.has(p.toLowerCase())) continue
    recent.push(p)
  }
  return { pinned, recent }
}

const tail = (p: string): string => p.replace(/\\+$/, '').split('\\').pop() || p

/** A folder as one argument: quoted, without a trailing backslash (`"C:\"` would escape its own closing quote) */
export function folderArg(p: string): string {
  const bare = p.replace(/\\+$/, '')
  return `"${bare}"`
}

export interface JumpItem {
  type: 'task'
  title: string
  description: string
  program: string
  args: string
  iconPath: string
  iconIndex: number
}
export interface JumpCategory {
  type: 'custom'
  name: string
  items: JumpItem[]
}

/**
 * What the list may hold now: none of the folders the user took off it (「この一覧から削除」 — given again, Windows
 * leaves the whole category out, and the next list brought them back), and no more than Windows shows (`max`, its
 * 「ジャンプ リストに表示する最近使った項目の数」): the recent ones give way first.
 */
export function withoutRemoved(places: JumpPlaces, removedArgs: string[], max: number, launch: JumpLaunch): JumpPlaces {
  const gone = new Set(removedArgs.map((a) => a.trim().toLowerCase()))
  const keep = (p: string): boolean => !gone.has([...launch.baseArgs, folderArg(p)].join(' ').toLowerCase())
  const pinned = places.pinned.filter((f) => keep(f.path))
  let recent = places.recent.filter(keep)
  if (max > 0) recent = recent.slice(0, Math.max(0, max - pinned.length))
  return { pinned: max > 0 ? pinned.slice(0, max) : pinned, recent }
}

/** A folder the user took off the list, kept here: Windows names it only up to the next list set, and the one after
 *  brought it back (R5). `otherFirst`: another folder has been the most recent since — once it is the most recent
 *  again, it was opened again, and it may show again (as Explorer brings an item back when it is used). */
export interface RemovedJump {
  arg: string
  otherFirst: boolean
}
/** what is kept of them at most */
export const REMOVED_MAX = 200

/** The folders kept off the list now: those kept before, with the ones Windows names now (`fresh`, its args), less one
 *  opened again; `firstArg` is the most recent folder's (null when none). */
export function keepRemoved(kept: readonly RemovedJump[], fresh: readonly string[], firstArg: string | null): RemovedJump[] {
  const key = (a: string): string => a.trim().toLowerCase()
  const first = firstArg === null ? null : key(firstArg)
  const out = new Map<string, RemovedJump>()
  for (const r of kept) {
    const k = key(r.arg)
    const otherFirst = r.otherFirst || (first !== null && first !== k)
    if (first === k && r.otherFirst) continue // opened again
    out.set(k, { arg: r.arg, otherFirst })
  }
  for (const a of fresh) if (!out.has(key(a))) out.set(key(a), { arg: a, otherFirst: first !== null && first !== key(a) })
  return [...out.values()].slice(-REMOVED_MAX)
}

/** The categories for Electron's setJumpList (empty ones left out: Windows refuses a category without items) */
export function jumpCategories(places: JumpPlaces, launch: JumpLaunch, names: { pinned: string; recent: string }): JumpCategory[] {
  const item = (title: string, p: string): JumpItem => ({
    type: 'task',
    title,
    // (at most 260 characters, or Windows leaves the item out — Electron's documentation; a long path's end is what
    // tells it apart: R5)
    description: p.length < 260 ? p : '…' + p.slice(p.length - 258),
    program: launch.program,
    args: [...launch.baseArgs, folderArg(p)].join(' '),
    iconPath: launch.iconPath,
    iconIndex: launch.iconIndex
  })
  const out: JumpCategory[] = []
  if (places.pinned.length) out.push({ type: 'custom', name: names.pinned, items: places.pinned.map((f) => item(f.name, f.path)) })
  if (places.recent.length) out.push({ type: 'custom', name: names.recent, items: places.recent.map((p) => item(tail(p), p)) })
  return out
}
