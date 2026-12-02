// Pure MTP transfer planning & result-metadata helpers (Node/Electron-free so `npm test` tests them directly).
import { safeName } from './archives'
import { timeOrder } from './compare'
import { isMtpPath, mtpParent, normalizeMtpPath } from './mtp'
import type { ConflictPolicy, OpResultItem } from './types'

export interface ResolvedMtpTarget {
  targetDir: string
  targetNameWanted: string
  targetPath: string
  targetIsMtp: boolean
}

const mtpBaseOf = (p: string): string => {
  const n = normalizeMtpPath(p)
  const i = n.lastIndexOf('\\')
  return i >= 0 ? n.slice(i + 1) : n
}

const winBaseOf = (p: string): string => {
  const trimmed = p.replace(/[\\/]+$/, '')
  const i = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
  return i >= 0 ? trimmed.slice(i + 1) : trimmed
}

const winDirOf = (p: string): string => {
  const trimmed = p.replace(/[\\/]+$/, '')
  const i = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
  if (i < 0) return ''
  if (i === 2 && /^[A-Za-z]:/.test(trimmed)) return trimmed.slice(0, 3)
  return trimmed.slice(0, i)
}

const joinPath = (dir: string, name: string, mtp: boolean): string => {
  if (mtp) return normalizeMtpPath(dir) + '\\' + name
  if (!dir) return name
  return /[\\/]$/.test(dir) ? dir + name : dir + '\\' + name
}

/**
 * Resolve per-item destination directory, wanted name, full path, and whether that target lives on MTP.
 * Handles Undo / Redo / Retry requests where `destDir` is `''` and exact paths are given in `targets[i]`.
 */
export function resolveMtpTarget(
  destDir: string,
  explicitTarget: string | undefined,
  rawName: string
): ResolvedMtpTarget {
  if (explicitTarget) {
    const targetIsMtp = isMtpPath(explicitTarget)
    const targetDir = targetIsMtp ? (mtpParent(explicitTarget) ?? destDir) : winDirOf(explicitTarget)
    const rawWanted = targetIsMtp ? mtpBaseOf(explicitTarget) : winBaseOf(explicitTarget)
    const targetNameWanted = targetIsMtp ? rawWanted : safeName(rawWanted) || rawWanted
    const targetPath = joinPath(targetDir, targetNameWanted, targetIsMtp)
    return { targetDir, targetNameWanted, targetPath, targetIsMtp }
  }
  const targetIsMtp = isMtpPath(destDir)
  const targetNameWanted = targetIsMtp ? rawName : safeName(rawName) || rawName
  const targetPath = joinPath(destDir, targetNameWanted, targetIsMtp)
  return { targetDir: destDir, targetNameWanted, targetPath, targetIsMtp }
}

/** Whether a file with `srcMtime` should replace an existing file with `destMtime` under `policy`. */
export function shouldTransferNewer(policy: ConflictPolicy, srcMtime: number, destMtime: number): boolean {
  if (policy === 'skip') return false
  if (policy === 'newer') return timeOrder(srcMtime, destMtime) > 0
  return true
}

export interface MtpResultMetaInput {
  src: string
  dest: string
  overwrote: boolean
  isDir: boolean
  moving: boolean
  srcStillExists: boolean
  binned?: { since: number; until: number }
  after?: { size: number; mtime: number } | null
}

/** Build an `OpResultItem` matching `fsops.ts` contract (`merged` / `partial` / `binned` / `after`). */
export function buildMtpResultMeta(m: MtpResultMetaInput): OpResultItem {
  const merged = m.overwrote && m.isDir
  const partial = m.moving && m.isDir && !merged && m.srcStillExists
  return {
    src: m.src,
    dest: m.dest,
    overwrote: m.overwrote,
    skipped: false,
    ...(merged ? { merged: true } : {}),
    ...(partial ? { partial: true } : {}),
    ...(m.binned ? { binned: m.binned } : {}),
    ...(m.after ? { after: m.after } : {})
  }
}

/**
 * Decision rule mirrored by `native/exploreme-shell/Mtp.cs` during single-file overwrite rollback:
 * delete the resolved candidate at `bakOrigPath` ONLY when it is a genuinely distinct object from the renamed
 * backup (`leftoverParsing !== backupParsing`) AND its exact ordinal display name matches the incoming `targetName`
 * (covering case-differing overwrites like `IMG_001.JPG` <- `img_001.jpg` without deleting a distinct-case sibling).
 */
export function shouldDeleteMtpRollbackLeftover(
  leftoverParsing: string | null | undefined,
  backupParsing: string | null | undefined,
  leftoverName: string | null | undefined,
  targetName: string
): boolean {
  if (!leftoverParsing || !leftoverName) return false
  if (leftoverParsing === backupParsing) return false
  return leftoverName === targetName
}

export type MtpRollbackAction =
  | 'keep-new-delete-backup'
  | 'delete-leftover-restore-backup'
  | 'restore-backup-only'

/**
 * Overwrite rollback decision mirrored by `native/exploreme-shell/Mtp.cs`:
 * - If `completed` (`hr >= 0 && firstError === 0 && !aborted`), keep the new file and delete backup even if Cancel raced.
 * - If a `move` failed/aborted AFTER the source disappeared while a valid distinct item landed at destination,
 *   NEVER delete the only remaining copy: keep the new file and delete the old backup instead.
 * - Otherwise delete any valid partial leftover (only when copy, or move with confirmed surviving source) and restore backup.
 */
export function decideMtpRollbackAction(input: {
  completed: boolean
  move: boolean
  srcStillExists: boolean
  hasValidLeftover: boolean
}): MtpRollbackAction {
  if (input.completed) return 'keep-new-delete-backup'
  if (input.move && !input.srcStillExists && input.hasValidLeftover) return 'keep-new-delete-backup'
  if (input.hasValidLeftover && (!input.move || input.srcStillExists)) return 'delete-leftover-restore-backup'
  return 'restore-backup-only'
}

/** Pick a non-colliding sibling name ("name (2).ext", ...) against `takenLower` without mutating it. */
export function pickUniqueMtpName(name: string, isDir: boolean, takenLower: ReadonlySet<string>): string {
  const dot = isDir ? -1 : name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot) : ''
  const base = ext ? name.slice(0, -ext.length) : name
  for (let i = 2; i < 10_000; i++) {
    const cand = `${base} (${i})${ext}`
    if (!takenLower.has(cand.toLowerCase())) return cand
  }
  throw new Error('NO_UNIQUE_NAME')
}

export interface MtpBatchPlanInput {
  normSrc: string
  normTarget: string
  targetNameWanted: string
  srcIsDir: boolean
  srcMtime: number
  moving: boolean
  policy: ConflictPolicy
  claimed: ReadonlySet<string>
  destNames: ReadonlySet<string>
  existing: { isDir: boolean; size: number; mtime: number } | null
}

export type MtpBatchPlan =
  | { action: 'skip' }
  | { action: 'type-mismatch' }
  | { action: 'transfer'; finalName: string; overwrite: boolean; existingDirNewer: boolean }

/**
 * Decide destination name & conflict action for one item in an MTP transfer batch, matching `fsops.ts` `claimed`
 * semantics so two same-named files from different source folders (tray / search / flat view) never overwrite each
 * other in the same batch.
 */
export function planMtpBatchDestination(input: MtpBatchPlanInput): MtpBatchPlan {
  const { normSrc, normTarget, targetNameWanted, srcIsDir, srcMtime, moving, policy, claimed, destNames, existing } = input
  if (normSrc === normTarget) {
    if (moving) return { action: 'skip' }
    return {
      action: 'transfer',
      finalName: pickUniqueMtpName(targetNameWanted, srcIsDir, destNames),
      overwrite: false,
      existingDirNewer: false
    }
  }
  if (claimed.has(normTarget)) {
    return {
      action: 'transfer',
      finalName: pickUniqueMtpName(targetNameWanted, srcIsDir, destNames),
      overwrite: false,
      existingDirNewer: false
    }
  }
  if (existing) {
    if (policy === 'skip') return { action: 'skip' }
    if (policy === 'rename') {
      return {
        action: 'transfer',
        finalName: pickUniqueMtpName(targetNameWanted, srcIsDir, destNames),
        overwrite: false,
        existingDirNewer: false
      }
    }
    if (srcIsDir !== existing.isDir) return { action: 'type-mismatch' }
    if (policy === 'newer' && !srcIsDir && !existing.isDir && timeOrder(srcMtime, existing.mtime) <= 0) {
      return { action: 'skip' }
    }
    return {
      action: 'transfer',
      finalName: targetNameWanted,
      overwrite: true,
      existingDirNewer: policy === 'newer' && srcIsDir && existing.isDir
    }
  }
  return {
    action: 'transfer',
    finalName: targetNameWanted,
    overwrite: false,
    existingDirNewer: false
  }
}

export interface MtpDirCacheEntry {
  names: Set<string>
  info: Map<string, { isDir: boolean; size: number; mtime: number }>
}

/**
 * Build a destination directory cache entry from an MTP listing result.
 * Throws if `listing.error` is present so listing failures/timeouts are NEVER treated as an empty directory.
 */
export function buildMtpDirCacheEntry(listing: {
  entries: ReadonlyArray<{ name: string; isDir: boolean; size: number; mtime: number }>
  error?: string
}): MtpDirCacheEntry {
  if (listing.error) throw new Error(listing.error)
  const names = new Set<string>()
  const info = new Map<string, { isDir: boolean; size: number; mtime: number }>()
  for (const e of listing.entries) {
    const key = e.name.toLowerCase()
    names.add(key)
    info.set(key, { isDir: e.isDir, size: e.isDir ? 0 : e.size, mtime: e.mtime })
  }
  return { names, info }
}

/**
 * Exact-ordinal bounded LRU path cache mirroring `native/exploreme-shell/Mtp.cs`:
 * - Only returns exact ordinal hits (never short-circuits a missing sibling like `Notes.txt` onto `notes.txt`).
 * - Evicts oldest entries beyond `max` and removes invalidated subtrees from both lookup and order structures.
 */
export class MtpExactPathCache {
  private map = new Map<string, string>()
  constructor(private readonly max = 5000) {}

  private normKey(p: string): string {
    const n = normalizeMtpPath(p)
    const rest = n.slice(5)
    const slash = rest.indexOf('\\')
    if (slash < 0) return 'mtp:\\' + rest.toLowerCase()
    return 'mtp:\\' + rest.slice(0, slash).toLowerCase() + rest.slice(slash)
  }

  set(mtpPath: string, parsing: string): void {
    if (!mtpPath || !parsing) return
    const key = this.normKey(mtpPath)
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, parsing)
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }

  getExact(mtpPath: string): string | undefined {
    return this.map.get(this.normKey(mtpPath))
  }

  invalidateUnder(mtpPath: string): void {
    const key = this.normKey(mtpPath).toLowerCase()
    const pref = key + '\\'
    for (const k of [...this.map.keys()]) {
      const lk = k.toLowerCase()
      if (lk === key || lk.startsWith(pref)) this.map.delete(k)
    }
  }

  get size(): number {
    return this.map.size
  }
}

/** Update per-batch `dirCache` and `claimed` after an item succeeds (records landed item & removes moved-away source). */
export function recordMtpBatchSuccess(opts: {
  claimed: Set<string>
  finalNormTarget: string
  destCache: MtpDirCacheEntry
  finalName: string
  targetIsMtp: boolean
  landedMeta: { isDir: boolean; size: number; mtime: number }
  srcParentCache?: MtpDirCacheEntry
  srcBaseName?: string
  removedSource: boolean
}): void {
  opts.claimed.add(opts.finalNormTarget)
  const lowerDest = opts.finalName.toLowerCase()
  opts.destCache.names.add(lowerDest)
  if (opts.targetIsMtp) opts.destCache.info.set(lowerDest, opts.landedMeta)
  if (opts.removedSource && opts.srcParentCache && opts.srcBaseName) {
    const lowerSrc = opts.srcBaseName.toLowerCase()
    opts.srcParentCache.names.delete(lowerSrc)
    opts.srcParentCache.info.delete(lowerSrc)
  }
}
