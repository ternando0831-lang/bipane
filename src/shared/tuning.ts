// 高度な設定: the numbers behind the app's behaviour that a user may want to move — each with its default, its range and
// its unit. Pure data: the settings window builds its page from it, the main window applies the values (main.ts
// `applyTuning`), and the main process gets its share over `app:setTuning` (checked again there with sanitizeTuning).
// Limits that guard against crafted files (archive bombs, huge images) or the memory are not here, on purpose.

export type TuningGroup = 'timing' | 'memory' | 'search' | 'preview' | 'speed' | 'network' | 'compare' | 'archive' | 'look'
export type TuningUnit = 'ms' | 's' | 'px' | '%' | 'items' | 'photos' | 'days' | 'times' | 'KB' | 'min' | 'jobs'

export interface TuningSpec {
  group: TuningGroup
  def: number
  min: number
  max: number
  step: number
  unit: TuningUnit
  /** 0 is shown as 「自動」 (the app chooses) */
  auto?: boolean
  /** the change shows at the next start (the helper process reads it when it starts) */
  restart?: boolean
}

export const TUNING = {
  // 見た目
  tabMax: { group: 'look', def: 240, min: 160, max: 400, step: 10, unit: 'px' },
  tabMin: { group: 'look', def: 100, min: 60, max: 240, step: 10, unit: 'px' },
  driveWarn: { group: 'look', def: 90, min: 50, max: 99, step: 1, unit: '%' },
  // 操作のタイミング
  typeAheadMs: { group: 'timing', def: 1000, min: 300, max: 3000, step: 100, unit: 'ms' },
  renameClickMs: { group: 'timing', def: 550, min: 300, max: 2000, step: 50, unit: 'ms' },
  dragHoverMs: { group: 'timing', def: 700, min: 200, max: 3000, step: 100, unit: 'ms' },
  undoToastS: { group: 'timing', def: 8, min: 3, max: 60, step: 1, unit: 's' },
  doneToastS: { group: 'timing', def: 1.8, min: 1, max: 15, step: 0.2, unit: 's' },
  // 記録と上限
  recentMax: { group: 'memory', def: 10, min: 5, max: 50, step: 1, unit: 'items' },
  historyDays: { group: 'memory', def: 60, min: 7, max: 365, step: 1, unit: 'days' },
  undoMax: { group: 'memory', def: 50, min: 10, max: 500, step: 10, unit: 'times' },
  closedTabsMax: { group: 'memory', def: 20, min: 5, max: 100, step: 5, unit: 'items' },
  // 検索
  searchMax: { group: 'search', def: 5000, min: 500, max: 20000, step: 500, unit: 'items' },
  liveSearchMs: { group: 'search', def: 350, min: 100, max: 2000, step: 50, unit: 'ms' },
  // プレビュー
  textPreviewKB: { group: 'preview', def: 64, min: 16, max: 1024, step: 16, unit: 'KB' },
  qlPrefetch: { group: 'preview', def: 1, min: 0, max: 3, step: 1, unit: 'photos' },
  // 速さ
  thumbWorkers: { group: 'speed', def: 0, min: 0, max: 12, step: 1, unit: 'jobs', auto: true, restart: true },
  dirSizeJobs: { group: 'speed', def: 3, min: 1, max: 8, step: 1, unit: 'jobs' },
  // ネットワーク
  netListS: { group: 'network', def: 60, min: 10, max: 300, step: 5, unit: 's' },
  netItemS: { group: 'network', def: 15, min: 5, max: 120, step: 5, unit: 's' },
  netDownS: { group: 'network', def: 30, min: 5, max: 300, step: 5, unit: 's' },
  pollS: { group: 'speed', def: 1.5, min: 1, max: 30, step: 0.5, unit: 's' },
  // フォルダーの比較・新しい方だけ上書き
  mtimeSlackS: { group: 'compare', def: 2, min: 0, max: 10, step: 1, unit: 's' },
  // 書庫 (shorter only: a password kept longer is a password lying around longer)
  passwordMin: { group: 'archive', def: 15, min: 1, max: 15, step: 1, unit: 'min' }
} as const satisfies Record<string, TuningSpec>

export type TuningKey = keyof typeof TUNING
export type Tuning = Record<TuningKey, number>
export const TUNING_KEYS = Object.keys(TUNING) as TuningKey[]
export const DEFAULT_TUNING = Object.fromEntries(TUNING_KEYS.map((k) => [k, TUNING[k].def])) as Tuning

/** One value put in its range and on its step (a number from a file, a hand-edited profile, another window). */
export function clampTuning(k: TuningKey, v: unknown): number {
  const s: TuningSpec = TUNING[k]
  if (typeof v !== 'number' || !Number.isFinite(v)) return s.def
  const stepped = Math.round((Math.min(s.max, Math.max(s.min, v)) - s.min) / s.step) * s.step + s.min
  // (steps of 0.2 or 0.5 come out as 1.7999999…)
  return Math.min(s.max, Math.round(stepped * 1000) / 1000)
}

export function sanitizeTuning(raw: unknown): Tuning {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return Object.fromEntries(TUNING_KEYS.map((k) => [k, k in r ? clampTuning(k, r[k]) : TUNING[k].def])) as Tuning
}

/** What the main process uses (sent over `app:setTuning`), in its own units. (The search cap and the text preview's
 *  size travel with each request instead: the main process clamps them there.) */
export interface MainTuning {
  skipDirs: string[]
  netListMs: number
  netItemMs: number
  netDownMs: number
  pollMs: number
  mtimeSlackMs: number
  passwordIdleMs: number
  thumbWorkers: number
}

export function mainTuning(t: Tuning, skipDirs: string[]): MainTuning {
  return {
    skipDirs,
    netListMs: t.netListS * 1000,
    netItemMs: t.netItemS * 1000,
    netDownMs: t.netDownS * 1000,
    pollMs: Math.round(t.pollS * 1000),
    mtimeSlackMs: t.mtimeSlackS * 1000,
    passwordIdleMs: t.passwordMin * 60_000,
    thumbWorkers: t.thumbWorkers
  }
}

/** The main process's check of what a page sent: every value back in its range (in the main process's units) */
export function sanitizeMainTuning(raw: unknown): MainTuning {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const scaled = (k: TuningKey, v: unknown, scale: number): number => clampTuning(k, typeof v === 'number' ? v / scale : NaN) * scale
  return {
    skipDirs: sanitizeSkipDirs(r['skipDirs']),
    netListMs: scaled('netListS', r['netListMs'], 1000),
    netItemMs: scaled('netItemS', r['netItemMs'], 1000),
    netDownMs: scaled('netDownS', r['netDownMs'], 1000),
    pollMs: Math.round(scaled('pollS', r['pollMs'], 1000)),
    mtimeSlackMs: scaled('mtimeSlackS', r['mtimeSlackMs'], 1000),
    passwordIdleMs: scaled('passwordMin', r['passwordIdleMs'], 60_000),
    thumbWorkers: clampTuning('thumbWorkers', r['thumbWorkers'])
  }
}

/** The folders a search that walks the tree never goes into (as Windows names them, any case) */
export const DEFAULT_SKIP_DIRS = ['node_modules', '.git']
/** …and these always, whatever the list says: Windows' own */
export const FORCED_SKIP_DIRS = ['$recycle.bin', 'system volume information', 'windows.old']

/** A user's list (from the settings window or a file): names only, no paths, no wildcards, at most 64 of 80 chars */
export function sanitizeSkipDirs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SKIP_DIRS]
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string') continue
    const n = v.trim()
    if (!n || n.length > 80 || /[\\/:*?"<>|]/.test(n) || n === '.' || n === '..') continue
    if (!out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n)
    if (out.length >= 64) break
  }
  return out
}
