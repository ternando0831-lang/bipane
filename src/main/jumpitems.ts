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

/** The categories for Electron's setJumpList (empty ones left out: Windows refuses a category without items) */
export function jumpCategories(places: JumpPlaces, launch: JumpLaunch, names: { pinned: string; recent: string }): JumpCategory[] {
  const item = (title: string, p: string): JumpItem => ({
    type: 'task',
    title,
    description: p,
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
