// Motion kept small (WinUI's durations, a few pixels or a width): one place to ask whether to animate at all.
// Windows' 「アニメーション効果」 off reaches the page as prefers-reduced-motion (styles.css stops the CSS ones).

/** WinUI's decelerate curve (styles.css `--ease`) */
export const EASE = 'cubic-bezier(0, 0, 0, 1)'

export function motionOk(): boolean {
  return !matchMedia('(prefers-reduced-motion: reduce)').matches
}
