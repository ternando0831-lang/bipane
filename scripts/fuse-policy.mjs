/**
 * Pure Electron Fuses inspect-flag policy shared by `scripts/after-pack.mjs` and unit tests.
 * - `BIPANE_ALLOW_INSPECT=1` / `0` always takes precedence.
 * - On Windows, `electron-builder --win --dir` drops `DIR_TARGET` inside `WinPackager.createTargets()`,
 *   so `context.targets` is `[]` (or only `{ name: 'dir' }`). Release builds (`nsis`, `portable`, etc.)
 *   always carry non-dir targets and therefore resolve to `false`.
 */
export function resolveAllowInspect(targets, env = process.env) {
  if (env.BIPANE_ALLOW_INSPECT === '1') return true
  if (env.BIPANE_ALLOW_INSPECT === '0') return false
  if (!Array.isArray(targets)) return false
  return targets.length === 0 || targets.every((t) => t?.name === 'dir')
}
