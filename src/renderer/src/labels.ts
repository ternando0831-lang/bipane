import { t } from '@shared/i18n'

/**
 * カラーラベル: a colored mark on files and folders, kept by the app (Windows has no such thing for every file
 * system). Paths are matched case-insensitively and follow renames / moves (remapLabels), and a deleted item loses
 * its label. The navigation pane lists each color's items across all folders.
 */
export type LabelColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'gray'
export const LABEL_COLORS: LabelColor[] = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray']
export const LABEL_NAME: Record<LabelColor, string> = {
  red: t('赤'),
  orange: t('オレンジ'),
  yellow: t('黄'),
  green: t('緑'),
  blue: t('青'),
  purple: t('紫'),
  gray: t('グレー')
}
/** the swatch color (styles.css has the same values as --label-*) */
export const LABEL_HEX: Record<LabelColor, string> = {
  red: '#e5484d',
  orange: '#f76b15',
  yellow: '#e2b203',
  green: '#30a46c',
  blue: '#0090ff',
  purple: '#8e4ec6',
  gray: '#8b8d98'
}
export const LABELS_MAX = 20000

/** lower-cased path → the path as written and its color */
const labels = new Map<string, { path: string; color: LabelColor }>()
const listeners = new Set<() => void>()

export function onLabelsChanged(cb: () => void): void {
  listeners.add(cb)
}
function changed(): void {
  if (batching) {
    pendingChange = true
    return
  }
  for (const cb of listeners) cb()
}

export function labelOf(path: string): LabelColor | undefined {
  return labels.get(path.toLowerCase())?.color
}

/** Put `color` on every path (null takes the label off). */
export function setLabel(paths: string[], color: LabelColor | null): void {
  for (const p of paths) {
    const k = p.toLowerCase()
    if (color) {
      labels.delete(k) // re-insert: the newest stay when the cap trims the oldest
      labels.set(k, { path: p, color })
    } else labels.delete(k)
  }
  while (labels.size > LABELS_MAX) labels.delete(labels.keys().next().value as string)
  changed()
}

/** The color the selection shares, or null when they differ / have none (for the menu's check mark). */
export function commonLabel(paths: string[]): LabelColor | null {
  let c: LabelColor | null | undefined
  for (const p of paths) {
    const l = labelOf(p) ?? null
    if (c === undefined) c = l
    else if (c !== l) return null
  }
  return c ?? null
}

/** Every labelled path, as written. */
export function allLabeledPaths(): string[] {
  return [...labels.values()].map((v) => v.path)
}

/** Paths with `color`, as written. */
export function labeledPaths(color: LabelColor): string[] {
  return [...labels.values()].filter((v) => v.color === color).map((v) => v.path)
}
export function labelCounts(): Record<LabelColor, number> {
  const out = Object.fromEntries(LABEL_COLORS.map((c) => [c, 0])) as Record<LabelColor, number>
  for (const v of labels.values()) out[v.color]++
  return out
}

/** Renames / moves (format.ts `pathMapper`): labels on the items and everything inside them follow. All labels are
 *  re-keyed in one go, so two items that traded names (a ↔ b) trade labels too instead of one overwriting the other. */
export function remapLabels(map: (p: string) => string): void {
  const moved: Array<{ path: string; color: LabelColor }> = []
  for (const [k, v] of [...labels]) {
    const p = map(v.path)
    if (p === v.path) continue
    labels.delete(k)
    moved.push({ path: p, color: v.color })
  }
  for (const m of moved) labels.set(m.path.toLowerCase(), m)
  if (moved.length) changed()
}

/** The labels on these items and on anything inside them (kept with a delete, for its undo). */
export function labelsUnder(paths: string[]): Array<[string, LabelColor]> {
  if (!labels.size) return []
  const roots = new Set(paths.map((p) => p.toLowerCase().replace(/\\+$/, '')))
  const out: Array<[string, LabelColor]> = []
  for (const [k, v] of labels) {
    for (let at = k.length; at > 0; at = k.lastIndexOf('\\', at - 1)) {
      if (roots.has(k.slice(0, at))) {
        out.push([v.path, v.color])
        break
      }
    }
  }
  return out
}

/** Items that are gone (deleted, or found missing when listed): their labels go too, and those of anything inside
 *  them. One pass over the labels, each checked against the gone paths by its own ancestors (a thousand deleted
 *  items against twenty thousand labels used to be a thousand full passes). */
export function forgetLabels(paths: string[]): void {
  if (!paths.length || !labels.size) return
  const gone = new Set(paths.map((p) => p.toLowerCase().replace(/\\+$/, '')))
  let any = false
  for (const k of [...labels.keys()]) {
    for (let at = k.length; at > 0; at = k.lastIndexOf('\\', at - 1)) {
      if (gone.has(k.slice(0, at))) {
        labels.delete(k)
        any = true
        break
      }
    }
  }
  if (any) changed()
}

/** Run several label changes (a move of many items) with one notification at the end instead of one each. */
export function batchLabelChanges(fn: () => void): void {
  batching++
  try {
    fn()
  } finally {
    batching--
    if (!batching && pendingChange) {
      pendingChange = false
      changed()
    }
  }
}
let batching = 0
let pendingChange = false

/** Persisted form: [path, color] pairs, oldest first. */
export function exportLabels(): Array<[string, LabelColor]> {
  return [...labels.values()].map((v) => [v.path, v.color])
}
export function importLabels(v: unknown): void {
  labels.clear()
  if (!Array.isArray(v)) return
  for (const x of v.slice(-LABELS_MAX)) {
    if (!Array.isArray(x) || typeof x[0] !== 'string' || !LABEL_COLORS.includes(x[1])) continue
    labels.set(x[0].toLowerCase(), { path: x[0], color: x[1] as LabelColor })
  }
}
