/**
 * Pure archive safety and cache-budget helpers (Electron-free so unit tests cover them directly).
 */

/** Total unwrapped tarball cache cap (bytes): 2 GB. */
export const UNWRAPPED_MAX_BYTES = 2 * 1024 ** 3

/**
 * Whether a drive with `free` available bytes can absorb `need` bytes while keeping at least `keepFree` bytes free.
 */
export function hasTempRoom(free: number, need: number, keepFree: number): boolean {
  if (!Number.isFinite(free) || !Number.isFinite(need) || !Number.isFinite(keepFree)) return true
  return free - Math.max(0, need) >= Math.max(0, keepFree)
}

export interface EvictableTree {
  key: string
  users: number
  unwrappedBytes: number
}

/**
 * Plan which cached archive trees to evict (oldest first, matching Map insertion order):
 * 1) Enforce entry count cap (`maxCount`), evicting oldest entries first (matching legacy `KEEP` semantics).
 * 2) Enforce total unwrapped tarball byte budget (`maxBytes`), evicting only idle (`users === 0`) unwrapped trees
 *    oldest-first, never evicting `protectKey` (the tree just opened).
 */
export function evictUnwrappedOrder(
  entries: ReadonlyArray<EvictableTree>,
  maxCount: number,
  maxBytes = UNWRAPPED_MAX_BYTES,
  protectKey?: string
): string[] {
  const drop = new Set<string>()
  let remaining = entries.length
  let totalBytes = 0
  for (const e of entries) totalBytes += Math.max(0, e.unwrappedBytes)

  for (const e of entries) {
    if (remaining <= maxCount) break
    drop.add(e.key)
    remaining--
    totalBytes -= Math.max(0, e.unwrappedBytes)
  }

  if (totalBytes > maxBytes) {
    for (const e of entries) {
      if (totalBytes <= maxBytes) break
      if (drop.has(e.key) || e.key === protectKey || e.users > 0 || e.unwrappedBytes <= 0) continue
      drop.add(e.key)
      totalBytes -= e.unwrappedBytes
    }
  }
  return [...drop]
}
