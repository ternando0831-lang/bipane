// A key held down, told from a new press of it (the keys where only the press counts: Space for クイックルック, Delete,
// the labels…). No imports: the tests read it.

/** keys that came down and have not been let go (code → when one last came down) */
const down = new Map<string, number>()
if (typeof addEventListener === 'function') {
  addEventListener('keyup', (e) => down.delete(e.code || e.key), true)
  addEventListener('blur', () => down.clear())
}

/**
 * This keydown is the key held down, not a new press — by `repeat`, or because the key came down before and has not been
 * let go since: with `repeat` alone, holding Space still opened and closed クイックルック over and over for the user
 * (2026-10-07). Every keydown that asks counts as one come down. A press whose let-go was never seen (another window had
 * the keys) is taken as new after 1.5 s.
 */
export function isHeld(e: KeyboardEvent): boolean {
  const k = e.code || e.key
  const before = down.get(k)
  down.set(k, e.timeStamp)
  return e.repeat || (before !== undefined && e.timeStamp - before < 1500)
}
