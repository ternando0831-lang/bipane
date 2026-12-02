import { execFile } from 'node:child_process'
import { constants as fsConstants, promises as fs, watch as fsWatch, FSWatcher, type Stats } from 'node:fs'
import path from 'node:path'
import { app, shell, WebContents } from 'electron'
import type { ConflictInfo, ConflictPolicy, OpFailure, OpProgress, OpRequest, OpResultItem } from '@shared/types'
import { t } from '@shared/i18n'
import { timeOrder } from '@shared/compare'
import { isMtpPath, mtpIsProtectedRoot } from '@shared/mtp'
import { removeEmptyFolders, sameBytes } from './filetools'
import { describeError, isFixedDrive } from './listing'
import * as host from './shellhost'
import { misreadFolder, shellMisreads, system32 } from './winpaths'
import { isLeftover, partName } from './leftovers'
import { noteProgress } from './taskbar'
import { netCall, serverOf } from './netguard'

// ---- cancellable jobs (copy / move, archives, folder sizes) ----
interface Job {
  cancel: () => void
  /** writes files (copy / move / archives): quitting half-way would leave damaged ones behind */
  writes: boolean
}
const jobs = new Map<string, Job>()

/** Register a cancel hook for `id`; returns the unregister function. */
export function registerJob(id: string, onCancel: () => void, writes = false): () => void {
  const job: Job = { cancel: onCancel, writes }
  jobs.set(id, job)
  return () => {
    if (jobs.get(id) === job) jobs.delete(id)
  }
}

export function cancelOp(id: string): void {
  jobs.get(id)?.cancel()
}

/** How many jobs are writing files right now. */
export function writingJobs(): number {
  let n = 0
  for (const j of jobs.values()) if (j.writes) n++
  return n
}

/** Stop every writing job and wait (up to `timeoutMs`) until each has cleaned up after itself. */
export async function cancelWritingJobs(timeoutMs: number): Promise<void> {
  for (const j of jobs.values()) if (j.writes) j.cancel()
  const until = Date.now() + timeoutMs
  while (writingJobs() && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
}

/** Drive roots, UNC share roots and portable device / storage roots: never a valid target for delete. */
export function isRootPath(p: string): boolean {
  return /^[A-Za-z]:\\?$/.test(p) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(p) || mtpIsProtectedRoot(p)
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
}

/**
 * `a` and `b` are one item seen under two paths (C:\x and \\localhost\C$\x, a mapped drive and its UNC, a share and
 * its folder): the same volume and file ID. The paths alone do not tell — a move "onto itself" that way replaced the
 * file with a copy of itself and then deleted the original, losing both (R4). False when either is missing or the file
 * system gives no IDs (0).
 */
export async function sameItem(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([fs.lstat(a, { bigint: true }).catch(() => null), fs.lstat(b, { bigint: true }).catch(() => null)])
  return !!x && !!y && x.ino !== 0n && x.ino === y.ino && x.dev === y.dev
}

/** A rename of `from` to `to` would put it over another item: a different name that is taken — or the other spelling of
 *  the same name in a folder that tells case apart (WSL makes such folders), where a rename changing only the case
 *  silently replaced that other file (R4). */
export async function renameBlocked(from: string, to: string): Promise<boolean> {
  if (from.toLowerCase() !== to.toLowerCase()) return pathExists(to)
  if (from === to) return false
  const [x, y] = await Promise.all([fs.lstat(from, { bigint: true }).catch(() => null), fs.lstat(to, { bigint: true }).catch(() => null)])
  if (!y) return false
  if (x && x.ino !== 0n && y.ino !== 0n) return !(x.ino === y.ino && x.dev === y.dev)
  // File systems that report ino === 0n (e.g. some SMB/FAT/virtual shares): inspect actual directory entries so
  // case-only renames still succeed on case-insensitive FS while distinct siblings on case-sensitive FS stay blocked
  const want = path.basename(to)
  if (path.basename(from) === want) return false
  const names = await fs.readdir(path.dirname(to)).catch(() => null)
  return !!names && names.includes(want)
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p)
    return true
  } catch {
    return false
  }
}

/** The names already taken at `destDir`, with both sides' size and date for the conflict dialog to compare. An
 *  incoming item inside an archive is described from the archive (`statOf`). */
export async function checkConflicts(
  sources: string[],
  destDir: string,
  statOf?: (p: string) => Promise<ConflictInfo['src'] | null>
): Promise<ConflictInfo[]> {
  const side = (st: Stats): ConflictInfo['src'] => ({ isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs })
  const hits = await Promise.all(
    sources.map(async (src): Promise<ConflictInfo | null> => {
      const name = path.basename(src)
      let d: Stats
      try {
        d = await fs.lstat(path.join(destDir, name))
      } catch {
        return null
      }
      const s = await fs.lstat(src).catch(() => null)
      const inArchive = s ? null : await statOf?.(src)
      // two folders: how many of the files inside meet a file of their name (merged, each is replaced or kept by the
      // answer — the dialog said only that the folders would merge: R5)
      const inner = s?.isDirectory() && d.isDirectory() && !serverOf(src) && !serverOf(destDir) ? await sameInside(src, path.join(destDir, name)) : undefined
      return { name, src: s ? side(s) : (inArchive ?? { isDir: false, size: 0, mtime: 0 }), dest: side(d), ...(inner ? { inner } : {}) }
    })
  )
  return hits.filter((n): n is ConflictInfo => n !== null)
}

/** The files under `src` that `dest` has under the same names, folder by folder where both have the folder: counted for
 *  at most 2 seconds and 20,000 items (`more`: stopped there). Names only, nothing read. */
async function sameInside(src: string, dest: string): Promise<{ same: number; more: boolean }> {
  const until = Date.now() + 2000
  let same = 0
  let seen = 0
  let more = false
  const walk = async (rel: string): Promise<void> => {
    let items: Array<{ name: string; isDirectory(): boolean }>
    try {
      items = await fs.readdir(path.join(src, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const it of items) {
      if (more) return
      if (++seen > 20_000 || Date.now() > until) {
        more = true
        return
      }
      const r = path.join(rel, it.name)
      const there = await fs.lstat(path.join(dest, r)).catch(() => null)
      if (!there) continue
      if (it.isDirectory()) {
        if (there.isDirectory()) await walk(r)
      } else if (!there.isDirectory()) same++
    }
  }
  await walk('')
  return { same, more }
}

/** `name (2)`, `name (3)`, … — extension kept for files, untouched for folders. */
export async function uniqueName(target: string, isDir = false): Promise<string> {
  const dir = path.dirname(target)
  const ext = isDir ? '' : path.extname(target)
  const base = path.basename(target, ext)
  for (let i = 2; i < 10_000; i++) {
    const cand = path.join(dir, `${base} (${i})${ext}`)
    if (!(await pathExists(cand))) return cand
  }
  throw new Error(t('使える名前を作れませんでした'))
}

/**
 * A copy into the folder the item is in, named as Explorer names it: "名前 - コピー", then "名前 - コピー (2)"… (" - Copy"
 * in English). Keep-both on a conflict stays "名前 (2)" (uniqueName), as Explorer's 「両方保持」 does.
 */
export async function copyName(target: string, isDir = false): Promise<string> {
  const dir = path.dirname(target)
  const ext = isDir ? '' : path.extname(target)
  const base = path.basename(target, ext) + t(' - コピー')
  for (let i = 1; i < 10_000; i++) {
    const cand = path.join(dir, `${base}${i === 1 ? '' : ` (${i})`}${ext}`)
    if (!(await pathExists(cand))) return cand
  }
  throw new Error(t('使える名前を作れませんでした'))
}

interface Tally {
  /** files and folders */
  n: number
  /** bytes in the files */
  bytes: number
}

async function countFiles(p: string, state?: { cancelled: boolean }): Promise<Tally> {
  try {
    const st = await fs.lstat(p)
    if (!st.isDirectory()) return { n: 1, bytes: st.isSymbolicLink() ? 0 : st.size }
    const kids = await fs.readdir(p)
    const out = { n: 1, bytes: 0 }
    for (const k of kids) {
      if (state?.cancelled) break // a huge tree or a slow share: 中止 must not wait for the count
      const c = await countFiles(path.join(p, k), state)
      out.n += c.n
      out.bytes += c.bytes
    }
    return out
  } catch {
    return { n: 1, bytes: 0 }
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** `src` is newer than `dest` (「新しい方だけ上書き」). FAT keeps times to 2 seconds: closer than that is the same —
 *  the one rule (@shared/compare) the conflict dialog and フォルダーの比較 go by too. */
function isNewer(src: Stats, dest: Stats): boolean {
  return timeOrder(src.mtimeMs, dest.mtimeMs) > 0
}

/** A refusal that trying again would meet again (a folder into itself, a file too big for the file system): reported,
 *  but not offered for a retry. */
function refusal(message: string): Error {
  return Object.assign(new Error(message), { refusal: true })
}
function isRefusal(err: unknown): boolean {
  return !!(err as { refusal?: boolean } | null)?.refusal
}

const POLICIES: ReadonlySet<string> = new Set<ConflictPolicy>(['overwrite', 'skip', 'rename', 'newer'])
/** What to do about a name taken for the request's source `i`: its own answer (項目ごとに選ぶ), else the request's */
function policyOf(req: OpRequest, i: number): ConflictPolicy {
  const p = req.policies?.[i]
  return typeof p === 'string' && POLICIES.has(p) ? p : req.policy
}

interface Ctx {
  state: { cancelled: boolean }
  policy: ConflictPolicy
  /** `n` items finished, `bytes` of them copied */
  tick: (n?: number, bytes?: number) => void
  /** bytes of the file being copied so far (`send` false: noted, not reported) */
  partial: (bytes: number, send?: boolean) => void
  /** what the progress shows below the bar for now (a file being verified); null: the item's own name again */
  status: (text: string | null) => void
  /** items left alone on purpose (links), reported at the end */
  notes: string[]
  /** items that failed (the rest went on), each with where it was going: a retry sends them again */
  failed: OpFailure[]
  /** the operation's own item being handled (a failure inside it names it: a retried move empties it) */
  top: string
  /** false: what fails inside cannot be sent again as it is (an item taken out of an archive, from a folder that is gone
   *  once the operation ends) */
  retryable: boolean
  /** コピーの検証: each file copied is read back and compared with its original */
  verify: boolean
  /** files that matched, and whether any was read through Windows' cache (no helper) */
  verified: { n: number; cached: boolean }
  /** the folder the operation's names are shown relative to */
  base: string
  /** stops the file being copied right now (the helper's copy), while one is */
  stopCurrent: (() => void) | null
  /** the largest file the destination's file system keeps (FAT32: 4 GB less a byte), and its name */
  maxFile: { bytes: number; fs: string }
  /** 上書きした側をごみ箱へ: a file replaced goes to the recycle bin first */
  binReplaced: boolean
  /** the files that did (resolved, lower-cased) and when */
  binned: Map<string, { since: number; until: number }>
}

const NO_LIMIT = { bytes: Infinity, fs: '' }
/** One answer within `ms`, else null (a share that stopped answering must not hold the operation up: the copy itself
 *  finds out). */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))])
}
function sameRoot(a: string, b: string): boolean {
  return path.parse(path.resolve(a)).root.toLowerCase() === path.parse(path.resolve(b)).root.toLowerCase()
}
/**
 * Bytes the operation will certainly add at its destination: what arrives under a name not taken there (a copy, or a
 * move from another drive). What replaces or merges into an item already there may need no room at all — a backup
 * copied over its older self — so it is not counted: the check must never stop a copy that would have fitted.
 */
async function bytesNeeded(req: OpRequest, counts: Tally[], fromArchive: Set<number>): Promise<number> {
  const each = await Promise.all(
    req.sources.map(async (src, i) => {
      if (fromArchive.has(i)) return 0 // taken out already (its room was asked for then); what is left is a rename
      const target = req.targets?.[i] ?? path.join(req.destDir, path.basename(src))
      if (req.kind === 'move' && sameRoot(src, target)) return 0 // a rename
      if (policyOf(req, i) !== 'rename' && (await pathExists(target))) return 0
      return counts[i].bytes
    })
  )
  return each.reduce((a, b) => a + b, 0)
}
/** FAT32 (and older FAT) keeps no file of 4 GB or more; exFAT and NTFS have no such limit worth checking. */
async function fileLimit(dir: string): Promise<{ bytes: number; fs: string }> {
  if (!host.available()) return NO_LIMIT
  const fsName = await within(host.call<string>('volumeFs', { path: dir.endsWith('\\') ? dir : dir + '\\' }, 5000), 3000)
  return fsName && /^FAT(12|16|32)?$/i.test(fsName) ? { bytes: 0xffffffff, fs: fsName } : NO_LIMIT
}
function sizeText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${i ? v.toFixed(v < 10 ? 1 : 0) : v} ${units[i]}`
}

/** 書庫をフォルダーのように (archivefs.ts, handed in by index.ts: it reads archives through modules that use this one). */
export interface ArchiveStager {
  /** which sources are items inside an archive (no file of their own) */
  which(sources: string[]): Promise<Set<number>>
  /** those taken out into `staging`: index → where each is now; null when cancelled */
  stage(
    sources: string[],
    which: Set<number>,
    staging: string,
    ctl: { cancelled: boolean; stop?: () => void },
    notes: string[],
    progress: (done: number, total: number, current: string) => void,
    maxFile: { bytes: number; fs: string }
  ): Promise<Map<number, string> | null>
}
let stager: ArchiveStager | null = null
export function setArchiveStager(s: ArchiveStager): void {
  stager = s
}
/**
 * A folder for items taken out of an archive, inside the destination (hidden): putting them in place is then a rename,
 * and they already have the destination's permissions — a file moved in from %TEMP% would keep %TEMP%'s (only its
 * owner may read it), which in a shared folder locks the others out.
 */
/**
 * What a run of this app that ended abruptly (killed, a crash, a power cut) left in a folder it was writing to: its
 * hidden staging folders (~exploreme-…) and the files a replacement is written to before the swap (~exploreme-….part;
 * ~em….part before 0.13.1), a day old or more (leftovers.ts). Swept when this app next writes there — nothing else has
 * these names; %TEMP% has its own sweep (R4).
 */
export async function sweepLeftovers(dir: string): Promise<void> {
  const before = Date.now() - 86_400_000
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch {
    return
  }
  for (const n of names) {
    if (!isLeftover(n)) continue
    const p = path.join(dir, n)
    const st = await fs.lstat(p).catch(() => null)
    if (!st || st.isSymbolicLink() || st.mtimeMs > before) continue
    await fs.rm(p, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function stagingFolder(destDir: string): Promise<string> {
  await sweepLeftovers(destDir)
  const dir = await fs.mkdtemp(path.join(destDir, '~exploreme-'))
  await new Promise<void>((resolve) => execFile(system32('attrib.exe'), ['+h', dir], { windowsHide: true, timeout: 3000 }, () => resolve()))
  return dir
}

export async function runOp(req: OpRequest, wc: WebContents): Promise<void> {
  const state = { cancelled: false }
  const stageCtl: { cancelled: boolean; stop?: () => void } = { cancelled: false }
  let ctx: Ctx | null = null
  const unregister = registerJob(
    req.id,
    () => {
      state.cancelled = true
      stageCtl.cancelled = true
      stageCtl.stop?.()
      ctx?.stopCurrent?.() // a big file stops where it is, not when it is done
    },
    true
  )
  const send = (p: Partial<OpProgress>): void => {
    const msg: OpProgress = { id: req.id, done: 0, total: 0, current: '', finished: false, ...p }
    noteProgress(msg) // (the taskbar button too)
    if (!wc.isDestroyed()) wc.send('fs:progress', msg)
  }
  const results: OpResultItem[] = []
  const errors: string[] = []
  const failed: OpFailure[] = []
  const verified = { n: 0, cached: false }
  /** what the end reports besides the results (also when it stopped as a whole: what failed before that) */
  const outcome = (): Partial<OpProgress> => ({
    results,
    errors,
    failed,
    ...(req.verify ? { verified: verified.n, ...(verified.cached ? { verifyCached: true } : {}) } : {})
  })
  let staging: string | null = null
  // (gone before the end is announced: the destination is listed again then, and the folder may be in it)
  const dropStaging = async (): Promise<void> => {
    const s = staging
    staging = null
    if (s) await fs.rm(s, { recursive: true, force: true }).catch(() => undefined)
  }
  try {
    send({ current: t('項目を数えています…') })
    // where things go: the destination — or, for an undo / redo (a target named for each item, no destination), the
    // folder of the first target (they come from one operation: one folder, or at least one drive)
    const whereTo = req.destDir || (req.targets?.length ? path.dirname(req.targets[0]) : '')
    const maxFile = whereTo ? await fileLimit(whereTo) : NO_LIMIT
    // items inside an archive (書庫をフォルダーのように): taken out first, into a folder on the destination's drive; from
    // there each goes in as a move — a rename — would, with the same questions answered. The archive stays as it was
    const sources = [...req.sources]
    const fromArchive = stager ? await stager.which(req.sources) : new Set<number>()
    const archiveSkipped = new Set<number>()
    if (fromArchive.size && stager) {
      const first = [...fromArchive][0]
      staging = await stagingFolder(req.targets?.[first] ? path.dirname(req.targets[first]) : whereTo)
      send({ current: t('書庫から取り出しています…') })
      const notesBefore = errors.length
      const staged = await stager.stage(req.sources, fromArchive, staging, stageCtl, errors, (done, total, current) => send({ done, total, current }), maxFile)
      if (!staged) {
        await dropStaging()
        send({ finished: true, cancelled: true, ...outcome() })
        return
      }
      for (const i of fromArchive) {
        const p = staged.get(i)
        if (p) sources[i] = p
        else {
          archiveSkipped.add(i)
          if (errors.length === notesBefore) errors.push(`${path.basename(req.sources[i])}: ${t('書庫から取り出せませんでした')}`)
        }
      }
    }
    const counts: Tally[] = []
    for (let i = 0; i < sources.length; i++) counts.push(archiveSkipped.has(i) ? { n: 0, bytes: 0 } : await countFiles(sources[i], state))
    const total = counts.reduce((a, b) => a + b.n, 0)
    const bytesTotal = counts.reduce((a, b) => a + b.bytes, 0)
    // room at the destination, asked before anything is written: a copy that cannot fit used to fail at its end, on a
    // half-written file, after all the waiting
    if (!state.cancelled && whereTo) {
      const need = await bytesNeeded(req, counts, fromArchive)
      const st = need > 0 ? await within(fs.statfs(whereTo), 3000) : null
      const free = st ? st.bavail * st.bsize : null
      if (free !== null && need > free)
        throw new Error(t('コピー先の空き容量が足りません（必要: {need}、空き: {free}）', { need: sizeText(need), free: sizeText(free) }))
    }
    // 上書きした側をごみ箱へ: only where a recycle bin keeps what goes in (a fixed disk)
    const binReplaced = !!req.binReplaced && req.sources.some((_, i) => policyOf(req, i) !== 'skip') && host.available() && !!whereTo && (await isFixedDrive(whereTo))
    const binned = new Map<string, { since: number; until: number }>()
    // targets this operation already produced: two sources with the same name (search hits from different
    // folders) must not land on one another — the second would silently replace the first
    const claimed = new Set<string>()
    let done = 0
    let bytesDone = 0
    let bytesCurrent = 0
    let current = ''
    /** the name of the item being handled (what `current` goes back to after a note such as 検証しています) */
    let itemName = ''
    let lastSent = 0
    const report = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastSent < 150) return
      lastSent = now
      send({ done, total, current, bytesDone: Math.min(bytesDone + bytesCurrent, bytesTotal), bytesTotal })
    }
    const tick = (n = 1, bytes = 0): void => {
      done += n
      bytesDone += bytes
      bytesCurrent = 0
      report(done >= total)
    }
    const partial = (b: number, sendNow = true): void => {
      bytesCurrent = b
      if (sendNow) report()
    }
    const status = (text: string | null): void => {
      current = text ?? itemName
      report()
    }
    report(true)

    for (let i = 0; i < req.sources.length; i++) {
      if (state.cancelled) break
      if (archiveSkipped.has(i)) continue
      const src = sources[i]
      /** what the result names: the item inside the archive, not where it was taken out to */
      const asked = req.sources[i]
      // an item taken out of an archive goes in from where it was taken out to: a move, whichever was asked
      const moving = req.kind === 'move' || fromArchive.has(i)
      const policy = policyOf(req, i)
      const name = path.basename(src)
      current = itemName = name
      const base = { done, bytes: bytesDone }
      /** where it was going (a failure names it: a retry sends it there) */
      let target = req.targets?.[i] ?? (name ? path.join(req.destDir, name) : '')
      try {
        // a drive or a share has no name of its own: it would be copied onto the destination folder itself
        if (isRootPath(src) || !name) throw refusal(t('ドライブやネットワークの共有そのものはコピー・移動できません: {name}', { name: src }))
        const st = await fs.lstat(src)
        const srcIsDir = st.isDirectory()
        if (moving && samePath(target, src)) {
          results.push({ src: asked, dest: target, overwrote: false, skipped: true })
          continue
        }
        if (srcIsDir && isInside(path.dirname(target), src)) {
          throw refusal(req.kind === 'copy' ? t('フォルダーを自分自身の中にはコピーできません') : t('フォルダーを自分自身の中には移動できません'))
        }
        let overwrote = false
        let merged = false
        const there = claimed.has(path.resolve(target).toLowerCase()) ? null : await fs.lstat(target).catch(() => null)
        // the item itself under another path (a share of this PC, a mapped drive and its UNC): a move is already there,
        // a copy makes a sibling — never "replace it with itself"
        const itself = !!there && !samePath(target, src) && (await sameItem(src, target))
        if (moving && itself) {
          results.push({ src: asked, dest: target, overwrote: false, skipped: true })
          continue
        }
        if (claimed.has(path.resolve(target).toLowerCase())) {
          target = await uniqueName(target, srcIsDir)
        } else if (there) {
          if (!moving && (itself || samePath(target, src))) {
            // copying into its own folder: always a sibling copy, named as Explorer names it ("名前 - コピー"; it was
            // "名前 (2)", the keep-both name — the user's choice to follow Explorer, 2026-10-04)
            target = await copyName(target, srcIsDir)
          } else if (policy === 'skip') {
            results.push({ src: asked, dest: target, overwrote: false, skipped: true })
            continue
          } else if (policy === 'rename') {
            target = await uniqueName(target, srcIsDir)
          } else {
            // overwrite / newer: a file may replace a file and a folder may merge into a folder, nothing else
            if (there.isDirectory() !== srcIsDir) throw refusal(t('種類が異なる同名の項目があります'))
            // 新しい方だけ: an older (or the same) file stays; a folder merges and decides file by file
            if (policy === 'newer' && !srcIsDir && !isNewer(st, there)) {
              results.push({ src: asked, dest: target, overwrote: false, skipped: true })
              continue
            }
            overwrote = true
            merged = srcIsDir
          }
        }
        claimed.add(path.resolve(target).toLowerCase())
        ctx = {
          state,
          policy,
          tick,
          partial,
          status,
          notes: errors,
          failed,
          top: src,
          retryable: !fromArchive.has(i),
          verify: !!req.verify && !fromArchive.has(i), // (taken out of an archive: the archiver checked what it wrote)
          verified,
          base: path.dirname(src),
          stopCurrent: null,
          maxFile,
          binReplaced,
          binned
        }
        const c = ctx
        const finalTarget = target
        if (fromArchive.has(i)) await moveOne(src, finalTarget, c, counts[i])
        else if (moving) await releaseWatches([src], () => moveOne(src, finalTarget, c, counts[i]))
        else await copyOne(src, finalTarget, c, false)
        // a folder moved to another drive that did not all go (中止 part-way, a file that failed) is partly still here:
        // what follows the move (labels, pins, tabs) must follow only what arrived, and its undo cannot move it back
        const inPart = req.kind === 'move' && !fromArchive.has(i) && srcIsDir && !merged && (await pathExists(src))
        const bin = binned.get(path.resolve(target).toLowerCase())
        // as it arrived: the undo of a copy asks before binning what was changed after this
        const now = await fs.lstat(target).catch(() => null)
        results.push({
          src: asked,
          dest: target,
          overwrote,
          skipped: false,
          ...(merged ? { merged } : {}),
          ...(inPart ? { partial: true } : {}),
          ...(bin ? { binned: bin } : {}),
          ...(now ? { after: { size: now.isDirectory() ? 0 : now.size, mtime: now.mtimeMs } } : {})
        })
      } catch (err) {
        if (!state.cancelled)
          failed.push({
            src: asked,
            dest: target,
            reason: await explain(err, src),
            retry: !isRefusal(err) && !!target,
            ...((err as NodeJS.ErrnoException).code === 'EVERIFY' ? { mismatch: true } : {})
          })
      } finally {
        // keep the bar honest even when a source failed half-way
        if (done < base.done + counts[i].n) {
          done = base.done + counts[i].n
          bytesDone = base.bytes + counts[i].bytes
          bytesCurrent = 0
          report(true)
        }
      }
    }
    await dropStaging()
    // a retry of a move: the folders its items came out of go, now that they are empty (as the move would have left them)
    if (req.kind === 'move' && req.pruneEmpty?.length && !state.cancelled)
      for (const dir of req.pruneEmpty) if (typeof dir === 'string' && !isRootPath(dir)) await releaseWatches([dir], () => removeEmptyFolders(dir))
    send({ done, total, current: '', finished: true, cancelled: state.cancelled, ...outcome(), bytesDone: Math.min(bytesDone, bytesTotal), bytesTotal })
    // (it replaced files there: what an earlier run that ended abruptly left in their place goes now, in the background)
    if (whereTo && results.some((r) => r.overwrote)) void sweepLeftovers(whereTo)
  } catch (err) {
    await dropStaging()
    send({ finished: true, error: describeError(err), ...outcome() })
  } finally {
    await dropStaging()
    unregister()
  }
}

/** An item's name for a message: where it is under the operation's folder ("photos\2024\a.jpg"). */
function display(ctx: Ctx, p: string): string {
  return path.relative(ctx.base, p) || path.basename(p)
}

/**
 * What went wrong with `p`, and when a file is in use, which program has it open (Restart Manager). The error's own
 * paths are asked about too: replacing a file fails on the file being replaced (a rename's `dest`), not on the one
 * coming in — an Excel sheet open under the name being overwritten.
 */
export async function explain(err: unknown, p: string): Promise<string> {
  const msg = describeError(err)
  const e = err as (NodeJS.ErrnoException & { dest?: string }) | null
  const code = e?.code
  if ((code === 'EBUSY' || code === 'EPERM') && host.available()) {
    const paths = [...new Set([p, e?.path, e?.dest].filter((x): x is string => typeof x === 'string' && !!x && !/\.part$/i.test(x)))]
    try {
      const who = await host.call<Array<{ app: string }>>('whoLocks', { paths }, 5000)
      const apps = [...new Set(who.map((w) => w.app).filter(Boolean))]
      if (apps.length) return msg + t('（{apps} が使用中）', { apps: apps.join(t('、')) })
    } catch {
      /* no answer: the plain message */
    }
  }
  return msg
}

/**
 * Copy `src` → `target`. With `deleteAfter` (cross-device or merge move) each file is removed as soon as
 * its copy succeeded and directories are removed only when they end up empty, so a skipped or failed file
 * always survives at its origin. Symlinks / junctions are skipped (never followed). One item that fails is reported
 * and the rest of the folder carries on (a locked desktop.ini must not end the copy of everything after it).
 */
async function copyOne(src: string, target: string, ctx: Ctx, deleteAfter: boolean): Promise<void> {
  const st = await fs.lstat(src)
  if (st.isSymbolicLink()) {
    // never followed (a junction loop, or a link into a huge tree); say so instead of reporting a full success
    ctx.notes.push(t('{name}: シンボリック リンク／ジャンクションはコピーしません', { name: display(ctx, src) }))
    ctx.tick()
    return
  }
  if (st.isDirectory()) {
    // merging into a folder: a file (or a link) of this name there is not merged into, nor replaced (runOp makes the same
    // check for the items asked for; this is it one level down)
    const there = await fs.lstat(target).catch(() => null)
    if (there && !there.isDirectory()) throw refusal(t('種類が異なる同名の項目があります'))
    await fs.mkdir(target, { recursive: true })
    ctx.tick()
    for (const k of await fs.readdir(src)) {
      if (ctx.state.cancelled) return
      const from = path.join(src, k)
      const to = path.join(target, k)
      try {
        await copyOne(from, to, ctx, deleteAfter)
      } catch (err) {
        if (ctx.state.cancelled) return
        ctx.failed.push({
          src: from,
          dest: to,
          reason: await explain(err, from),
          retry: ctx.retryable && !isRefusal(err),
          top: ctx.top,
          ...((err as NodeJS.ErrnoException).code === 'EVERIFY' ? { mismatch: true } : {})
        })
      }
    }
    if (deleteAfter) await fs.rmdir(src).catch(() => undefined) // stays if anything was skipped
    return
  }
  const existing = await fs.lstat(target).catch(() => null)
  if (existing && (ctx.policy === 'skip' || (ctx.policy === 'newer' && !isNewer(st, existing)))) {
    ctx.tick(1, st.size)
    return
  }
  // a folder (or a link) of this name where the file goes, inside a folder being merged: it is not replaced by the file
  // — the swap would send that folder, with everything in it, to the recycle bin (R4)
  if (existing && !existing.isFile()) throw refusal(t('種類が異なる同名の項目があります'))
  // the file itself under another path: nothing to do (replacing it with its copy, then removing the original, lost it)
  if (existing && (await sameItem(src, target))) {
    ctx.tick(1, st.size)
    return
  }
  if (deleteAfter) {
    // same device: a rename is instant and atomic (another drive's refuses with EXDEV before touching anything; the
    // file it would replace goes to the bin only when the swap can happen here)
    try {
      if (existing) await (sameRoot(src, target) ? swapIn(src, target, ctx) : replaceFile(src, target))
      else await fs.rename(src, target)
      ctx.tick(1, st.size)
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    }
  }
  // (left out at once, with a note, instead of failing once 4 GB of it were written)
  if (st.size > ctx.maxFile.bytes) throw refusal(t('ファイルが大きすぎて、コピー先のファイル システム（{fs}）に置けません（上限 4 GB）', { fs: ctx.maxFile.fs }))
  // (with コピーの検証 the original of a move goes only once its copy was read back the same)
  await copyFileTo(src, target, !!existing, ctx, st.size)
  if (deleteAfter) await fs.unlink(src)
  ctx.tick(1, st.size)
}

/**
 * The name a replacement is written under before it takes the place of `target`: beside it (same volume, so the swap
 * is a rename) and short. Built from the target's name it went past Windows' 255 characters for a name when the
 * target's own was near that (a 240-character name could not be replaced at all).
 */
export function partPath(target: string): string {
  return path.join(path.dirname(target), partName())
}

/**
 * One file's bytes. Replacing a file goes through a name beside it and a swap at the end: a cancel or a failure
 * half-way leaves the file that was there as it was, instead of neither of the two. With コピーの検証 the copy is read
 * back before it takes the old file's place: one that does not match is removed and the old file stays.
 */
async function copyFileTo(src: string, target: string, replacing: boolean, ctx: Ctx, size: number): Promise<void> {
  const into = replacing ? partPath(target) : target
  try {
    await copyBytes(src, into, ctx)
    if (ctx.verify) await verifyCopy(src, into, ctx, size)
    if (replacing) await swapIn(into, target, ctx)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    // what this copy wrote (never the file it replaces; nor one that turned up under the name meanwhile)
    if (code !== 'EEXIST') await fs.rm(into, { force: true }).catch(() => undefined)
    // the old file stays until the new one is complete: for that moment both need room. Say so — the old one is kept
    if (replacing && code === 'ENOSPC') throw new Error(t('ディスクの空き容量が足りません（上書きでは、新しいファイルが書き終わるまで古いファイルも残すため、両方の容量が要ります）'))
    throw err
  }
}

/** The helper copies with CopyFileEx (progress, stops mid-file); Node's copyFile when it is not there. With コピーの
 *  検証 the copy is half of the file's work on the bar (reading it back is the other half). */
async function copyBytes(src: string, dst: string, ctx: Ctx): Promise<void> {
  if (host.available()) {
    const run = host.callStream<null>(
      'copyFile',
      { src, dst, overwrite: false },
      (ev) => {
        const d = (ev as { done?: unknown } | null)?.done
        if (typeof d === 'number') ctx.partial(ctx.verify ? d / 2 : d)
      },
      'copyCancel'
    )
    ctx.stopCurrent = run.cancel
    // 中止 pressed while this file was being looked at (before there was a copy to stop): stop it now
    if (ctx.state.cancelled) run.cancel()
    try {
      await run.result
      return
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
      // the helper went away mid-file: what it wrote is incomplete; start over below
      await fs.rm(dst, { force: true }).catch(() => undefined)
    } finally {
      ctx.stopCurrent = null
      // back to 0 without a report: sent now, the bar would dip by this file until tick() adds it to the done bytes
      ctx.partial(0, false)
    }
  }
  await fs.copyFile(src, dst, fsConstants.COPYFILE_EXCL)
}

/**
 * コピーの検証: the copy read back and compared with its original, byte for byte — by the helper past Windows' cache
 * (what the disk gives back, not what the copy left in memory), else through the cache. A copy that differs is an
 * error (EVERIFY: the caller removes it, and a replaced file stays); one that matched is counted.
 */
async function verifyCopy(src: string, dst: string, ctx: Ctx, size: number): Promise<void> {
  await injectFault(src, dst)
  // (the copy's half of the bar stays filled: the note below it goes out with the progress)
  ctx.partial(size / 2, false)
  ctx.status(t('検証しています: {name}', { name: path.basename(src) }))
  let r: { same: boolean; cached: boolean }
  try {
    r = await compareCopy(src, dst, (d) => ctx.partial(size / 2 + d / 2), ctx)
  } finally {
    ctx.status(null)
  }
  if (!r.same) throw Object.assign(new Error(t('コピーしたファイルが元のファイルと一致しません（読み直して比べました）')), { code: 'EVERIFY' })
  ctx.verified.n++
  if (r.cached) ctx.verified.cached = true
}

async function compareCopy(src: string, dst: string, onDone: (bytes: number) => void, ctx: Ctx): Promise<{ same: boolean; cached: boolean }> {
  if (host.available()) {
    const run = host.callStream<{ same?: boolean; cached?: boolean } | null>(
      'verifyFile',
      { src, dst },
      (ev) => {
        const d = (ev as { done?: unknown } | null)?.done
        if (typeof d === 'number') onDone(d)
      },
      'verifyCancel'
    )
    ctx.stopCurrent = run.cancel
    if (ctx.state.cancelled) run.cancel()
    try {
      const r = await run.result
      return { same: !!r?.same, cached: !!r?.cached }
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
    } finally {
      ctx.stopCurrent = null
    }
  }
  return { same: await sameBytes(src, dst, onDone, () => ctx.state.cancelled), cached: true }
}

/** 開発時だけ: with EXPLOREME_VERIFY_FAULT=<part of a name> (or *) the first copy of each such file gets one byte
 *  changed before it is read back — a mismatch to try the report and its retry on (the retry's copy is left alone). */
const faulted = new Set<string>()
async function injectFault(src: string, dst: string): Promise<void> {
  const want = process.env['EXPLOREME_VERIFY_FAULT']
  if (!want || app.isPackaged) return
  const key = src.toLowerCase()
  if (faulted.has(key) || !(want === '*' || path.basename(key).includes(want.toLowerCase()))) return
  faulted.add(key)
  const fh = await fs.open(dst, 'r+')
  try {
    const { size } = await fh.stat()
    if (!size) return
    const at = Math.floor(size / 2)
    const b = Buffer.alloc(1)
    await fh.read(b, 0, 1, at)
    b[0] ^= 0xff
    await fh.write(b, 0, 1, at)
  } finally {
    await fh.close()
  }
}

/**
 * Put `from` in place of `to` — with 上書きした側をごみ箱へ (`opts.binReplaced`), `to` goes to the recycle bin first,
 * and back out of it if the swap then fails: the old file must never end up nowhere. A missing `to`, a path too long
 * for the bin, a name the shell misreads, or no helper falls through to `replaceFile`.
 */
export async function swapFileIn(
  from: string,
  to: string,
  opts: { binReplaced: boolean; binned?: Map<string, { since: number; until: number }> }
): Promise<void> {
  // only a file is replaced: the recycle bin would take a folder whole (callers check; this is the last guard)
  const was = await fs.lstat(to).catch(() => null)
  if (!was) return replaceFile(from, to)
  if (!was.isFile()) throw refusal(t('種類が異なる同名の項目があります'))
  // (a name the shell reads as another — "x." — is replaced outright: the bin would get the other one)
  if (!opts.binReplaced || to.length >= 260 || shellMisreads(to)) return replaceFile(from, to)
  const since = Date.now()
  try {
    // no deadline: it shows nothing to wait on, and it goes on after a deadline — a full recycle bin making room took
    // longer than one, the copy gave up and removed its new file, and then the old one went to the bin too: the place
    // was left empty (R4)
    const r = await host.call<{ aborted?: boolean } | null>('trash', { paths: [to], silent: true }, null)
    if (r?.aborted) return replaceFile(from, to) // (it stayed where it was)
  } catch (err) {
    if (host.isHostFailure(err)) return replaceFile(from, to)
    throw err // in use, no permission: the replace would stop on the same
  }
  const until = Date.now()
  try {
    await fs.rename(from, to)
  } catch (err) {
    await host.call('restoreTrash', { items: [{ path: to, since, until }] }, 120_000).catch(() => undefined)
    throw err
  }
  opts.binned?.set(path.resolve(to).toLowerCase(), { since, until })
}

function swapIn(from: string, to: string, ctx: Ctx): Promise<void> {
  return swapFileIn(from, to, { binReplaced: ctx.binReplaced, binned: ctx.binned })
}

/** Put `from` in place of `to`. A read-only `to` refuses to be replaced: lift that first (Explorer's "replace"
 *  does the same); if the swap still fails, `to` is left as it was. */
export async function replaceFile(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EPERM' && code !== 'EACCES') throw err
    const st = await fs.stat(to)
    if (st.mode & 0o200) throw err // not the read-only attribute: in use, or no permission
    await fs.chmod(to, 0o666)
    try {
      await fs.rename(from, to)
    } catch (err2) {
      await fs.chmod(to, 0o444).catch(() => undefined)
      throw err2
    }
  }
}

async function moveOne(src: string, target: string, ctx: Ctx, tally: Tally): Promise<void> {
  const st = await fs.lstat(src)
  const existing = await fs.lstat(target).catch(() => null)
  if (!existing || !st.isDirectory()) {
    // new name, or file over file (rename replaces the target atomically on Windows)
    try {
      if (existing) await (sameRoot(src, target) ? swapIn(src, target, ctx) : replaceFile(src, target))
      else await fs.rename(src, target)
      ctx.tick(tally.n, tally.bytes)
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
      // a link (a junction) to another drive: copied, it is nothing (links are never followed) and stays where it was —
      // the move was taken as done, and the pins, labels and tabs on it followed it to a place that is not there (R5)
      if (st.isSymbolicLink()) throw refusal(t('シンボリック リンク／ジャンクションは別のドライブへ移動できません'))
    }
  }
  // directory merge, or cross-device: copy + delete-as-you-go
  await copyOne(src, target, ctx, true)
}

function assertDeletable(p: string): void {
  if (isRootPath(p)) throw new Error(t('ドライブのルートは削除できません'))
}

async function eachPath(paths: string[], fn: (p: string) => Promise<void>): Promise<void> {
  const errors: string[] = []
  for (const p of paths) {
    try {
      assertDeletable(p)
      await fn(p)
    } catch (err) {
      errors.push(`${path.basename(p)}: ${await explain(err, p)}`)
    }
  }
  if (errors.length) throw new Error(t('{n} 件を削除できませんでした\n{list}', { n: errors.length, list: errors.slice(0, 8).join('\n') }))
}

/** false: the user cancelled Windows' own confirmation — not an error (items done before that are in the bin). */
export async function trashPaths(paths: string[]): Promise<boolean> {
  for (const p of paths) assertDeletable(p)
  return releaseWatches(paths, () => trashNow(paths))
}
async function trashNow(paths: string[]): Promise<boolean> {
  // "x." / "x ": both ways to the bin are the shell's, which would take "x" instead (shellMisreads). Nothing goes then:
  // the item can be renamed (Node's rename reaches it) or deleted for good
  const odd = paths.find(shellMisreads)
  const folder = odd ? misreadFolder(odd) : null
  if (odd && folder)
    throw new Error(
      t('「{name}」は、フォルダー「{folder}」の名前の終わりが「.」のため、ごみ箱に入れられません。フォルダーの名前を変えるか、完全に削除してください', { name: path.basename(odd), folder })
    )
  if (odd) throw new Error(t('「{name}」は、名前の終わりが「.」か空白のため、ごみ箱に入れられません。名前を変えるか、完全に削除してください', { name: path.basename(odd) }))
  // one shell operation for the whole selection (per-item trashItem is slow for many files); it cannot take
  // paths beyond MAX_PATH, and a "too big for the recycle bin" warning may wait on the user → no timeout
  if (host.available() && paths.every((p) => p.length < 260)) {
    try {
      const r = await host.call<{ aborted?: boolean } | null>('trash', { paths, owner: host.ownerWindow() }, null)
      return !r?.aborted
    } catch (err) {
      if (!host.isHostFailure(err)) throw new Error(await trashFailure(err, paths))
    }
  }
  await eachPath(paths, (p) => shell.trashItem(p))
  return true
}

/**
 * Why the selection did not go to the recycle bin, as a delete for good, a move or a rename say it: which item (when
 * one was chosen) and which program holds a file open. It said 「ファイルが使用中です」 only — which file, and what to
 * close, were left to guess.
 */
async function trashFailure(err: unknown, paths: string[]): Promise<string> {
  const msg = describeError(err)
  const code = (err as NodeJS.ErrnoException | null)?.code
  const head = paths.length === 1 ? `${path.basename(paths[0])}: ${msg}` : msg
  if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') return head
  try {
    const who = await host.call<Array<{ app: string }>>('whoLocks', { paths: paths.slice(0, 64) }, 5000)
    const apps = [...new Set(who.map((w) => w.app).filter(Boolean))]
    if (apps.length) return head + t('（{apps} が使用中）', { apps: apps.join(t('、')) })
  } catch {
    /* no answer: the plain message */
  }
  return head
}

export function removePaths(paths: string[]): Promise<void> {
  return releaseWatches(paths, () => eachPath(paths, (p) => fs.rm(p, { recursive: true, force: true, maxRetries: 2 })))
}

// ---- directory watching (one watcher per path, refcounted) ----
//
// A watch holds a handle on the folder, and NTFS refuses to rename or move a folder while anything below it is
// open: showing D:\photos\2024\trip in one pane would block renaming D:\photos in the other pane, in Explorer, or
// ejecting the USB stick. So handles are held only while the window is in front (the user acts through the app,
// and the app's own renames / moves / deletes close the watches in their way first — `releaseWatches`). While the
// window is in the background the folders are polled instead: a folder's last-write time changes whenever an item
// in it is added, removed or renamed, and a stat holds nothing open.
interface WatchRec {
  dir: string
  w: FSWatcher | null
  refs: number
  timer: NodeJS.Timeout | null
  wc: WebContents
  /** last seen folder mtime while polling */
  mtime: number
  /** held off by an operation on this folder or above it */
  suspended: number
  /** checking that the folder answers before watching it */
  opening: boolean
  /** a poll's stat is still out (a share that stopped answering takes ~20 s to fail) */
  polling: boolean
}
const watchers = new Map<string, WatchRec>()
const changeListeners = new Set<(dir: string) => void>()
let foreground = true
let poller: NodeJS.Timeout | null = null
/** how often a folder is looked at while the window is in the background (高度な設定 → ネットワーク; 1.5 s by default) */
let pollMs = 1500
export function setPollInterval(ms: number): void {
  if (ms === pollMs) return
  pollMs = ms
  // (a poller running already takes the new pace)
  if (poller) {
    clearInterval(poller)
    poller = setInterval(poll, pollMs)
  }
}

/** Main-side subscribers (e.g. folder-size cache invalidation). */
export function onDirChanged(fn: (dir: string) => void): void {
  changeListeners.add(fn)
}

function changed(rec: WatchRec): void {
  if (rec.timer) clearTimeout(rec.timer)
  rec.timer = setTimeout(() => {
    rec.timer = null
    for (const fn of changeListeners) fn(rec.dir)
    if (!rec.wc.isDestroyed()) rec.wc.send('fs:changed', rec.dir)
  }, 250)
}

/** Whether `dir` answers within `ms`, asked on the thread pool — on a server through netCall (in turn, and not at all
 *  while it is left alone): each time the window came to the front a new stat went to a share that had stopped
 *  answering, and the thread pool filled with them (R5). */
function answers(dir: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    // (`ms` is when this stops waiting, not netCall's deadline: past that a server is left alone for a while, and a NAS
    // waking up would be cut off by a 2-second look)
    const timer = setTimeout(() => resolve(false), ms)
    netCall(dir, () => fs.stat(dir)).then(
      () => (clearTimeout(timer), resolve(true)),
      () => (clearTimeout(timer), resolve(false))
    )
  })
}

/**
 * Start watching. fs.watch opens the folder on the main thread: on a share whose server stopped answering (a VPN
 * that dropped, a NAS asleep) that froze the whole app for ~20 s every time the window came to the front. A stat on
 * the thread pool goes first; a folder that does not answer in time is not watched (its pane cannot list it either).
 */
function open(rec: WatchRec): void {
  if (rec.w || rec.opening || !foreground || rec.suspended) return
  rec.opening = true
  void answers(rec.dir, 2000).then((ok) => {
    rec.opening = false
    if (!ok || rec.w || !foreground || rec.suspended || watchers.get(rec.dir.toLowerCase()) !== rec) return
    try {
      const w = fsWatch(rec.dir, { persistent: false }, () => changed(rec))
      w.on('error', () => {
        // the folder went away (deleted, drive removed): stop holding it; the pane finds out on its next listing
        w.close()
        if (rec.w === w) rec.w = null
        changed(rec)
      })
      rec.w = w
    } catch {
      /* unwatchable (e.g. drive root without permission) */
    }
  })
}
function close(rec: WatchRec): void {
  rec.w?.close()
  rec.w = null
}

async function statMtime(dir: string): Promise<number> {
  try {
    return (await netCall(dir, () => fs.stat(dir))).mtimeMs
  } catch {
    return -1
  }
}
/** The folder's time looked at again, one stat at a time per folder (`changed` when it moved on). Going to the back
 *  each time took one more — every Alt+Tab, with no turn kept (R5). */
function refreshMtime(rec: WatchRec, report: boolean): void {
  if (rec.polling) return
  rec.polling = true
  void statMtime(rec.dir).then((m) => {
    rec.polling = false
    if (rec.mtime !== m) {
      rec.mtime = m
      if (report) changed(rec)
    }
  })
}
function poll(): void {
  for (const rec of watchers.values()) {
    // one stat at a time per folder: on a share that stopped answering, a new one every 1.5 s piled up and took the
    // whole thread pool (4 threads) — every other file operation of the app waited behind them
    if (rec.suspended) continue
    refreshMtime(rec, true)
  }
}

/** The window came to the front / went to the back (see above). */
export function setWatchForeground(on: boolean): void {
  if (foreground === on) return
  foreground = on
  if (on) {
    if (poller) clearInterval(poller)
    poller = null
    for (const rec of watchers.values()) {
      open(rec)
      changed(rec) // catch up with what polling cannot see (a file growing in place)
    }
  } else {
    for (const rec of watchers.values()) {
      close(rec)
      refreshMtime(rec, false)
    }
    if (!hidden) poller = setInterval(poll, pollMs)
  }
}

let hidden = false
/** 常駐: the window is hidden in the notification area — nobody sees the lists, so no polling either (a stat of every
 *  folder shown, every 1.5 s, all day). Shown again, every folder is caught up with. */
export function setWatchHidden(on: boolean): void {
  if (hidden === on) return
  hidden = on
  if (on) {
    if (poller) clearInterval(poller)
    poller = null
    return
  }
  if (foreground) return // (it came back in front: the watches are open again already)
  for (const rec of watchers.values()) changed(rec)
  poller ??= setInterval(poll, pollMs)
}

/** Active root lists suspended by releaseWatches so watchers opened mid-operation stay closed until release ends. */
const suspendedRoots: string[][] = []
function underRoots(dir: string, roots: string[]): boolean {
  const d = path.resolve(dir).toLowerCase()
  return roots.some((r) => d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
}

export function watchDir(dir: string, wc: WebContents): void {
  if (isMtpPath(dir)) return
  const key = dir.toLowerCase()
  const cur = watchers.get(key)
  if (cur) {
    cur.refs++
    cur.wc = wc // a reloaded renderer must keep receiving events
    return
  }
  let susp = 0
  for (const roots of suspendedRoots) if (underRoots(dir, roots)) susp++
  const rec: WatchRec = { dir, w: null, refs: 1, timer: null, wc, mtime: -1, suspended: susp, opening: false, polling: false }
  watchers.set(key, rec)
  if (!susp) {
    open(rec)
    if (!foreground) refreshMtime(rec, false)
  }
}

export function unwatchDir(dir: string, force = false): void {
  if (isMtpPath(dir)) return
  const key = dir.toLowerCase()
  const cur = watchers.get(key)
  if (!cur) return
  cur.refs--
  if (cur.refs <= 0 || force) {
    if (cur.timer) clearTimeout(cur.timer)
    close(cur)
    watchers.delete(key)
  }
}

/** Drop every watcher (renderer reloaded: its refcounts are gone). */
export function closeAllWatchers(): void {
  for (const rec of watchers.values()) {
    if (rec.timer) clearTimeout(rec.timer)
    close(rec)
  }
  watchers.clear()
}

/**
 * Let go of every watch on `paths` or below them for the duration of `fn` (renaming / moving / deleting a folder
 * that one of the panes shows the inside of), then pick them up again where the folders still exist.
 */
export async function releaseWatches<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const roots = paths.map((p) => path.resolve(p).toLowerCase())
  suspendedRoots.push(roots)
  const hit = new Set<WatchRec>()
  for (const rec of watchers.values()) {
    if (underRoots(rec.dir, roots)) {
      hit.add(rec)
      rec.suspended++
      close(rec)
    }
  }
  try {
    return await fn()
  } finally {
    const idx = suspendedRoots.indexOf(roots)
    if (idx >= 0) suspendedRoots.splice(idx, 1)
    // Include watchers registered while suspended under these roots
    for (const rec of watchers.values()) {
      if (underRoots(rec.dir, roots)) hit.add(rec)
    }
    for (const rec of hit) {
      rec.suspended = Math.max(0, rec.suspended - 1)
      if (watchers.get(rec.dir.toLowerCase()) !== rec) continue // unwatched meanwhile
      if (rec.suspended === 0) {
        open(rec)
        changed(rec)
      }
    }
  }
}
