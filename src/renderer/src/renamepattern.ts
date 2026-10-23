// まとめて名前を変更 → 連番: the pattern's placeholders — {name} the old name, {n} the number, {date} / {date:形式} the
// time a picture was taken (撮影日時, else its modified time). Pure (tests run it in Node).

/** the form {date} takes without one of its own: sorts by time and has no characters Windows refuses */
export const DATE_FORMAT = 'YYYYMMDD_HHmmss'

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** A time in the pattern's form: YYYY YY MM DD HH mm ss, anything else as written. */
export function formatStamp(ms: number, form = DATE_FORMAT): string {
  const d = new Date(ms)
  const parts: Record<string, string> = {
    YYYY: String(d.getFullYear()),
    YY: pad(d.getFullYear() % 100),
    MM: pad(d.getMonth() + 1),
    DD: pad(d.getDate()),
    HH: pad(d.getHours()),
    mm: pad(d.getMinutes()),
    ss: pad(d.getSeconds())
  }
  return form.replace(/YYYY|YY|MM|DD|HH|mm|ss/g, (k) => parts[k])
}

/** The pattern uses {date} (the dialog then reads the pictures' times). */
export const usesDate = (pattern: string): boolean => /\{date(?::[^}]*)?\}/.test(pattern)

/** The pattern numbers its items ({n}): its names differ already. */
export const usesNumber = (pattern: string): boolean => /\{n\}/.test(pattern)

/**
 * Names that came out the same — a name typed over the whole pattern, as Explorer's rename of several items is used,
 * or the {date} of two pictures taken in the same second — told apart as Explorer does: 「旅行 (1)」「旅行 (2)」…, in
 * the order given (every item of the same name gets one; the others stay as they are). `same(i)`: what makes item i's
 * name one with another's (its folder, the case folded). Typed so, every name was 「同じ名前が重複します」 and 変更 could
 * not be pressed (found 2026-10-23).
 */
export function numberAlike(names: readonly string[], same: (i: number) => string): string[] {
  const count = new Map<string, number>()
  for (let i = 0; i < names.length; i++) count.set(same(i), (count.get(same(i)) ?? 0) + 1)
  const next = new Map<string, number>()
  return names.map((name, i) => {
    const k = same(i)
    if ((count.get(k) ?? 0) < 2) return name
    const n = (next.get(k) ?? 0) + 1
    next.set(k, n)
    return `${name} (${n})`
  })
}

/**
 * One item's new name (without its extension). One pass, values as they are: a name holding "$&" or "{n}" stays as
 * written. {date} with no time (not read yet) stays as it is.
 */
export function expandSeqPattern(pattern: string, v: { base: string; num: string; date: number | null }): string {
  return pattern.replace(/\{(name|n|date)(?::([^}]*))?\}/g, (whole: string, k: string, form: string | undefined) => {
    if (k === 'name') return form === undefined ? v.base : whole
    if (k === 'n') return form === undefined ? v.num : whole
    return v.date === null ? whole : formatStamp(v.date, form || DATE_FORMAT)
  })
}
