// クイック アクセスと共有 (設定 → 全般): how Windows' Quick Access pins and Explore Me's own pins turn into each other.
// Pure (no DOM, no api): the sharing itself is main.ts's, through api.qa.
import type { QaPin } from '@shared/types'

/** A pin as the sidebar and the home page show it (state.ts `Favorite`). */
export interface Pin {
  name: string
  path: string
}

/** One key per folder: case and a trailing backslash do not make another (a drive root keeps its own: "c:\"). */
export function pinKey(p: string): string {
  const s = p.replace(/\//g, '\\').toLowerCase()
  return /^[a-z]:\\?$/.test(s) ? s.slice(0, 2) + '\\' : s.replace(/\\+$/, '')
}

/** Quick Access's pins as the ones shown: the folders on a disk (not the Recycle Bin or a library), in Explorer's
 *  order and under Explorer's names, each once, at most `max`. */
export function pinsFromQa(list: QaPin[], max: number): Pin[] {
  const seen = new Set<string>()
  const out: Pin[] = []
  for (const q of list) {
    if (!q.fs || !q.path) continue
    const k = pinKey(q.path)
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ path: q.path, name: q.name.trim() || q.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || q.path })
    if (out.length >= max) break
  }
  return out
}

/** The same pins in the same order under the same names (nothing to redraw). */
export function samePins(a: Pin[], b: Pin[]): boolean {
  return a.length === b.length && a.every((x, i) => x.path === b[i].path && x.name === b[i].name)
}

/** Sharing starts: Explore Me's pins that Quick Access does not have yet, in their order (added at its end). */
export function missingFromQa(local: Pin[], qa: QaPin[]): Pin[] {
  const have = new Set(qa.map((q) => pinKey(q.path)))
  const out: Pin[] = []
  for (const p of local) {
    const k = pinKey(p.path)
    if (have.has(k)) continue
    have.add(k)
    out.push(p)
  }
  return out
}

/** Sharing stops: the pins stay Explore Me's own — without the standard places, which the sidebar shows on its own
 *  then (they would be there twice). */
export function keepWhenUnshared(pins: Pin[], places: string[]): Pin[] {
  const std = new Set(places.map(pinKey))
  return pins.filter((p) => !std.has(pinKey(p.path)))
}
