/**
 * How names are matched against what was typed — the filter box, typing to jump to a name, the command palette and the
 * search through subfolders all use the same rules.
 */

/** 設定 → 操作「ひらがなとカタカナ、全角と半角を区別しない」(on unless turned off). */
let folding = true

export function setFoldKana(on: boolean): void {
  folding = on
}
export function foldKana(): boolean {
  return folding
}

/**
 * A name as it is compared: lower case, and — with the setting on — NFKC (full-width ＡＢＣ１２３ and half-width ｶﾀｶﾅ
 * become ABC123 and カタカナ) and katakana as hiragana, so ﾌｧｲﾙ, ファイル and ふぁいる find one another. Only for
 * comparing: what is shown is never changed. `on` defaults to the setting.
 */
export function fold(s: string, on = folding): string {
  // most names are plain ASCII: only the case to fold
  if (!on || /^[\x00-\x7f]*$/.test(s)) return s.toLowerCase()
  const n = s.normalize('NFKC').toLowerCase()
  let out = ''
  for (const ch of n) {
    const c = ch.codePointAt(0)!
    // ァ..ヶ → ぁ..ゖ, ヽヾ → ゝゞ (ヷ..ヺ have no hiragana and stay)
    out += (c >= 0x30a1 && c <= 0x30f6) || c === 0x30fd || c === 0x30fe ? String.fromCodePoint(c - 0x60) : ch
  }
  return out
}

/**
 * `*` and `?` as in Windows: the whole name must match. Both are arrays of characters (code points), already folded.
 * Matched by walking both and going back only to the last `*` — a regex made of `.*` pieces backtracks through every
 * split of the name (`*a*a*a*a*a*a*b` against a long name of a's ran for minutes).
 */
export function wildMatch(p: string[], s: string[]): boolean {
  let i = 0 // in the pattern
  let j = 0 // in the name
  let star = -1 // the last * seen
  let mark = 0 // where in the name that * began to stand for characters
  while (j < s.length) {
    if (i < p.length && (p[i] === '?' || (p[i] !== '*' && p[i] === s[j]))) {
      i++
      j++
    } else if (i < p.length && p[i] === '*') {
      star = i++
      mark = j
    } else if (star >= 0) {
      i = star + 1
      j = ++mark
    } else return false
  }
  while (i < p.length && p[i] === '*') i++
  return i === p.length
}

/**
 * What was typed as a test of a name: the whole name with `*` / `?`, a part of it without. Folded both sides (see
 * fold); `on` defaults to the setting.
 */
export function nameMatcher(query: string, on = folding): (name: string) => boolean {
  const q = fold(query.trim(), on)
  if (!q) return () => false
  if (/[*?]/.test(q)) {
    const p = Array.from(q)
    return (name) => wildMatch(p, Array.from(fold(name, on)))
  }
  return (name) => fold(name, on).includes(q)
}
