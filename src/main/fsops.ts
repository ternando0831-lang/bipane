import { execFile } from 'node:child_process'
import { constants as fsConstants, promises as fs, watch as fsWatch, FSWatcher, type Stats } from 'node:fs'
import path from 'node:path'
import { shell, WebContents } from 'electron'
import type { ConflictInfo, ConflictPolicy, OpProgress, OpRequest, OpResultItem } from '@shared/types'
import { t } from '@shared/i18n'
import { describeError, isFixedDrive } from './listing'
import * as host from './shellhost'
import { system32 } from './winpaths'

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

/** Drive roots and UNC share roots: never a valid target for delete. */
export function isRootPath(p: string): boolean {
  return /^[A-Za-z]:\\?$/.test(p) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(p)
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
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
      return { name, src: s ? side(s) : (inArchive ?? { isDir: false, size: 0, mtime: 0 }), dest: side(d) }
    })
  )
  return hits.filter((n): n is ConflictInfo => n !== null)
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
  throw new Error(t('一意な名前を作れませんでした'))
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

/** `src` is newer than `dest` (「新しい方だけ上書き」). FAT keeps times to 2 seconds: closer than that is the same. */
function isNewer(src: Stats, dest: Stats): boolean {
  return src.mtimeMs > dest.mtimeMs + 2000
}

interface Ctx {
  state: { cancelled: boolean }
  policy: ConflictPolicy
  /** `n` items finished, `bytes` of them copied */
  tick: (n?: number, bytes?: number) => void
  /** bytes of the file being copied so far (`send` false: noted, not reported) */
  partial: (bytes: number, send?: boolean) => void
  /** items left alone on purpose (links) and items that failed, reported at the end */
  notes: string[]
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
      if (req.policy !== 'rename' && (await pathExists(target))) return 0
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
async function stagingFolder(destDir: string): Promise<string> {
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
    if (!wc.isDestroyed()) wc.send('fs:progress', { id: req.id, done: 0, total: 0, current: '', finished: false, ...p })
  }
  const results: OpResultItem[] = []
  const errors: string[] = []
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
    if (fromArchive.size && stager) {
      const first = [...fromArchive][0]
      staging = await stagingFolder(req.targets?.[first] ? path.dirname(req.targets[first]) : whereTo)
      send({ current: t('書庫から取り出しています…') })
      const staged = await stager.stage(req.sources, fromArchive, staging, stageCtl, errors, (done, total, current) => send({ done, total, current }), maxFile)
      if (!staged) {
        await dropStaging()
        send({ finished: true, cancelled: true, results, errors })
        return
      }
      for (const [i, p] of staged) sources[i] = p
    }
    const counts: Tally[] = []
    for (const s of sources) counts.push(await countFiles(s, state))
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
    const binReplaced = !!req.binReplaced && req.policy !== 'skip' && host.available() && !!whereTo && (await isFixedDrive(whereTo))
    const binned = new Map<string, { since: number; until: number }>()
    // targets this operation already produced: two sources with the same name (search hits from different
    // folders) must not land on one another — the second would silently replace the first
    const claimed = new Set<string>()
    let done = 0
    let bytesDone = 0
    let bytesCurrent = 0
    let current = ''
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
    report(true)

    for (let i = 0; i < req.sources.length; i++) {
      if (state.cancelled) break
      const src = sources[i]
      /** what the result names: the item inside the archive, not where it was taken out to */
      const asked = req.sources[i]
      // an item taken out of an archive goes in from where it was taken out to: a move, whichever was asked
      const moving = req.kind === 'move' || fromArchive.has(i)
      const name = path.basename(src)
      current = name
      const base = { done, bytes: bytesDone }
      try {
        // a drive or a share has no name of its own: it would be copied onto the destination folder itself
        if (isRootPath(src) || !name) throw new Error(t('ドライブやネットワークの共有そのものはコピー・移動できません: {name}', { name: src }))
        let target = req.targets?.[i] ?? path.join(req.destDir, name)
        const st = await fs.lstat(src)
        const srcIsDir = st.isDirectory()
        if (moving && samePath(target, src)) {
          results.push({ src: asked, dest: target, overwrote: false, skipped: true })
          continue
        }
        if (srcIsDir && isInside(path.dirname(target), src)) {
          throw new Error(req.kind === 'copy' ? t('フォルダを自分自身の中にはコピーできません') : t('フォルダを自分自身の中には移動できません'))
        }
        let overwrote = false
        let merged = false
        const there = claimed.has(path.resolve(target).toLowerCase()) ? null : await fs.lstat(target).catch(() => null)
        if (claimed.has(path.resolve(target).toLowerCase())) {
          target = await uniqueName(target, srcIsDir)
        } else if (there) {
          if (!moving && samePath(target, src)) {
            // copying into its own folder: always make a sibling copy (Explorer's "- コピー")
            target = await uniqueName(target, srcIsDir)
          } else if (req.policy === 'skip') {
            results.push({ src: asked, dest: target, overwrote: false, skipped: true })
            continue
          } else if (req.policy === 'rename') {
            target = await uniqueName(target, srcIsDir)
          } else {
            // overwrite / newer: a file may replace a file and a folder may merge into a folder, nothing else
            if (there.isDirectory() !== srcIsDir) throw new Error(t('種類が異なる同名の項目があります'))
            // 新しい方だけ: an older (or the same) file stays; a folder merges and decides file by file
            if (req.policy === 'newer' && !srcIsDir && !isNewer(st, there)) {
              results.push({ src: asked, dest: target, overwrote: false, skipped: true })
              continue
            }
            overwrote = true
            merged = srcIsDir
          }
        }
        claimed.add(path.resolve(target).toLowerCase())
        ctx = { state, policy: req.policy, tick, partial, notes: errors, base: path.dirname(src), stopCurrent: null, maxFile, binReplaced, binned }
        const c = ctx
        if (fromArchive.has(i)) await moveOne(src, target, c, counts[i])
        else if (moving) await releaseWatches([src], () => moveOne(src, target, c, counts[i]))
        else await copyOne(src, target, c, false)
        // a folder moved to another drive that did not all go (中止 part-way, a file that failed) is partly still here:
        // what follows the move (labels, pins, tabs) must follow only what arrived, and its undo cannot move it back
        const inPart = req.kind === 'move' && !fromArchive.has(i) && srcIsDir && !merged && (await pathExists(src))
        const bin = binned.get(path.resolve(target).toLowerCase())
        results.push({
          src: asked,
          dest: target,
          overwrote,
          skipped: false,
          ...(merged ? { merged } : {}),
          ...(inPart ? { partial: true } : {}),
          ...(bin ? { binned: bin } : {})
        })
      } catch (err) {
        if (!state.cancelled) errors.push(`${name}: ${await explain(err, src)}`)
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
    send({ done, total, current: '', finished: true, cancelled: state.cancelled, results, errors, bytesDone: Math.min(bytesDone, bytesTotal), bytesTotal })
  } catch (err) {
    await dropStaging()
    send({ finished: true, error: describeError(err), results, errors })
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
    await fs.mkdir(target, { recursive: true })
    ctx.tick()
    for (const k of await fs.readdir(src)) {
      if (ctx.state.cancelled) return
      const from = path.join(src, k)
      try {
        await copyOne(from, path.join(target, k), ctx, deleteAfter)
      } catch (err) {
        if (ctx.state.cancelled) return
        ctx.notes.push(`${display(ctx, from)}: ${await explain(err, from)}`)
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
  if (st.size > ctx.maxFile.bytes) throw new Error(t('ファイルが大きすぎて、コピー先のファイル システム ({fs}) に置けません（上限 4 GB）', { fs: ctx.maxFile.fs }))
  await copyFileTo(src, target, !!existing, ctx)
  if (deleteAfter) await fs.unlink(src)
  ctx.tick(1, st.size)
}

/**
 * The name a replacement is written under before it takes the place of `target`: beside it (same volume, so the swap
 * is a rename) and short. Built from the target's name it went past Windows' 255 characters for a name when the
 * target's own was near that (a 240-character name could not be replaced at all).
 */
export function partPath(target: string): string {
  return path.join(path.dirname(target), `~em${process.pid.toString(36)}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.part`)
}

/**
 * One file's bytes. Replacing a file goes through a name beside it and a swap at the end: a cancel or a failure
 * half-way leaves the file that was there as it was, instead of neither of the two.
 */
async function copyFileTo(src: string, target: string, replacing: boolean, ctx: Ctx): Promise<void> {
  const into = replacing ? partPath(target) : target
  try {
    await copyBytes(src, into, ctx)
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

/** The helper copies with CopyFileEx (progress, stops mid-file); Node's copyFile when it is not there. */
async function copyBytes(src: string, dst: string, ctx: Ctx): Promise<void> {
  if (host.available()) {
    const run = host.callStream<null>(
      'copyFile',
      { src, dst, overwrite: false },
      (ev) => {
        const d = (ev as { done?: unknown } | null)?.done
        if (typeof d === 'number') ctx.partial(d)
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
 * Put `from` in place of `to` — with 上書きした側をごみ箱へ, `to` goes to the recycle bin first, and back out of it if
 * the swap then fails: the old file must never end up nowhere. A file the bin cannot take (a path too long for it, or
 * no helper) is replaced as before.
 */
async function swapIn(from: string, to: string, ctx: Ctx): Promise<void> {
  if (!ctx.binReplaced || to.length >= 260) return replaceFile(from, to)
  const since = Date.now()
  try {
    const r = await host.call<{ aborted?: boolean } | null>('trash', { paths: [to], silent: true }, 120_000)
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
  ctx.binned.set(path.resolve(to).toLowerCase(), { since, until })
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
  // one shell operation for the whole selection (per-item trashItem is slow for many files); it cannot take
  // paths beyond MAX_PATH, and a "too big for the recycle bin" warning may wait on the user → no timeout
  if (host.available() && paths.every((p) => p.length < 260)) {
    try {
      const r = await host.call<{ aborted?: boolean } | null>('trash', { paths, owner: host.ownerWindow() }, null)
      return !r?.aborted
    } catch (err) {
      if (!host.isHostFailure(err)) throw new Error(describeError(err))
    }
  }
  await eachPath(paths, (p) => shell.trashItem(p))
  return true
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
const POLL_MS = 1500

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

/** Whether `dir` answers within `ms`, asked on the thread pool. */
function answers(dir: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms)
    fs.stat(dir).then(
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
    return (await fs.stat(dir)).mtimeMs
  } catch {
    return -1
  }
}
function poll(): void {
  for (const rec of watchers.values()) {
    // one stat at a time per folder: on a share that stopped answering, a new one every 1.5 s piled up and took the
    // whole thread pool (4 threads) — every other file operation of the app waited behind them
    if (rec.suspended || rec.polling) continue
    rec.polling = true
    void statMtime(rec.dir).then((m) => {
      rec.polling = false
      if (rec.mtime !== m) {
        rec.mtime = m
        changed(rec)
      }
    })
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
      void statMtime(rec.dir).then((m) => (rec.mtime = m))
    }
    poller = setInterval(poll, POLL_MS)
  }
}

export function watchDir(dir: string, wc: WebContents): void {
  const key = dir.toLowerCase()
  const cur = watchers.get(key)
  if (cur) {
    cur.refs++
    cur.wc = wc // a reloaded renderer must keep receiving events
    return
  }
  const rec: WatchRec = { dir, w: null, refs: 1, timer: null, wc, mtime: -1, suspended: 0, opening: false, polling: false }
  watchers.set(key, rec)
  open(rec)
  if (!foreground) void statMtime(dir).then((m) => (rec.mtime = m))
}

export function unwatchDir(dir: string, force = false): void {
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
  const hit = [...watchers.values()].filter((rec) => {
    const d = path.resolve(rec.dir).toLowerCase()
    return roots.some((r) => d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
  })
  for (const rec of hit) {
    rec.suspended++
    close(rec)
  }
  try {
    return await fn()
  } finally {
    for (const rec of hit) {
      rec.suspended--
      if (watchers.get(rec.dir.toLowerCase()) !== rec) continue // unwatched meanwhile
      open(rec)
      changed(rec)
    }
  }
}
