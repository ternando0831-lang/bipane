// よく使うフォルダー (F8, 0.14): how often and how lately each folder was opened, so the command palette can offer the
// ones used most and rank them first when a few letters are typed (Ctrl+G opens it on them). In this page's storage
// under a key of its own; at most 500 folders, the least used going first. Pure but for the storage (the tests read it).

const KEY = 'explore-me:visits'
const MAX = 500
/** a visit counts half after this long */
const HALF_LIFE_MS = 14 * 86_400_000

export interface Visit {
  path: string
  /** visits counted */
  n: number
  /** the last one (ms) */
  at: number
}

let visits: Map<string, Visit> | null = null

function load(): Map<string, Visit> {
  if (visits) return visits
  visits = new Map()
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    if (Array.isArray(v))
      for (const x of v.slice(0, MAX)) {
        const r = x as Partial<Visit> | null
        if (r && typeof r.path === 'string' && r.path && typeof r.n === 'number' && typeof r.at === 'number' && Number.isFinite(r.n) && Number.isFinite(r.at))
          visits.set(r.path.toLowerCase(), { path: r.path, n: Math.max(1, Math.min(1e6, r.n)), at: r.at })
      }
  } catch {
    /* none kept: fine */
  }
  return visits
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...load().values()]))
  } catch {
    /* full: not kept this time */
  }
}

/** How much a folder counts now: its visits, each weighing less as it grows older (by the last one) */
export function score(v: Visit, now = Date.now()): number {
  return v.n * Math.pow(0.5, Math.max(0, now - v.at) / HALF_LIFE_MS)
}

export function noteVisit(path: string, now = Date.now()): void {
  const m = load()
  const k = path.toLowerCase()
  const v = m.get(k)
  m.delete(k)
  m.set(k, { path, n: (v?.n ?? 0) + 1, at: now })
  if (m.size > MAX) {
    // the least worth keeping goes
    let worst: string | null = null
    let low = Infinity
    for (const [key, x] of m) {
      const s = score(x, now)
      if (s < low) {
        low = s
        worst = key
      }
    }
    if (worst) m.delete(worst)
  }
  save()
}

/** The folders used most, best first */
export function frequentFolders(limit: number, now = Date.now()): Visit[] {
  return [...load().values()].sort((a, b) => score(b, now) - score(a, now)).slice(0, limit)
}

export function visitScore(path: string, now = Date.now()): number {
  const v = load().get(path.toLowerCase())
  return v ? score(v, now) : 0
}

/** Renamed / moved: the counts go with the folders (format.ts pathMapper) */
export function remapVisits(map: (p: string) => string): void {
  const m = load()
  // all the moves gathered first, then made: one at a time, 01→02 put its count where 02's was, and 02→03 then took
  // that one along (renumbered folders, two swapped: the counts were lost — R5, as state.ts rekey was in R4)
  const moved: Array<[string, Visit]> = []
  for (const [k, v] of m) {
    const to = map(v.path)
    if (to !== v.path) moved.push([k, { ...v, path: to }])
  }
  if (!moved.length) return
  for (const [k] of moved) m.delete(k)
  for (const [, v] of moved) m.set(v.path.toLowerCase(), v)
  save()
}

/** Gone folders are forgotten (pruneRecent's check) */
export function forgetVisit(path: string): void {
  if (load().delete(path.toLowerCase())) save()
}

/** Deleted: the folder and every folder in it (they would lead to an error from Ctrl+G for weeks) */
export function forgetVisitsUnder(path: string): void {
  const k = path.toLowerCase().replace(/\\+$/, '')
  const m = load()
  let changed = false
  for (const key of [...m.keys()])
    if (key === k || key.startsWith(k + '\\')) {
      m.delete(key)
      changed = true
    }
  if (changed) save()
}

/** (the tests: start from what is stored now) */
export function resetVisitsCache(): void {
  visits = null
}
