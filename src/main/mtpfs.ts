// Portable devices (MTP / PTP / WPD) via exploreme-shell (Mtp.cs): listing, stat, open-to-temp, copy / move / delete /
// rename / mkdir / properties / open-in-Explorer for `mtp:\<deviceId>\...` virtual paths.
import { createHash } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WebContents } from 'electron'
import type { ConflictInfo, ConflictPolicy, DirListing, DriveInfo, FolderPeek, OpFailure, OpProgress, OpRequest, OpResultItem, StatInfo } from '@shared/types'
import { isMtpPath, mtpIsProtectedRoot, mtpParent, normalizeMtpPath, parseMtpPath } from '@shared/mtp'
import {
  buildMtpDirCacheEntry,
  buildMtpResultMeta,
  planMtpBatchDestination,
  recordMtpBatchSuccess,
  resolveMtpTarget,
  shouldTransferNewer,
  type MtpDirCacheEntry
} from '@shared/mtp-ops'
import { extsOf, type Row } from '@shared/rows'
import { safeName } from '@shared/archives'
import { t } from '@shared/i18n'
import * as host from './shellhost'
import { describeError, isFixedDrive, typeNamesForExts } from './listing'
import { entriesFromRows, joinPrefix, peekRows } from './rows'
import { registerJob, swapFileIn } from './fsops'
import { noteProgress } from './taskbar'
import { openInExplorer } from './shellx'
import { archiveSources, stageArchiveItems } from './archivefs'
import { partName } from './leftovers'

const KEEP_FREE = Number(process.env['EXPLOREME_KEEP_FREE']) || 512 * 1024 * 1024

const hash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16)
const mtpBase = (p: string): string => {
  const n = normalizeMtpPath(p)
  const i = n.lastIndexOf('\\')
  return i >= 0 ? n.slice(i + 1) : n
}
const mtpJoin = (dir: string, name: string): string => normalizeMtpPath(dir) + '\\' + name

function policyOf(req: OpRequest, i: number): ConflictPolicy {
  return req.policies?.[i] ?? req.policy
}

/** Enumerate connected portable devices (MTP / PTP / WPD) shown under Windows' "This PC". */
export async function listMtpDevices(): Promise<DriveInfo[]> {
  if (!host.available()) return []
  try {
    const raw = await host.call<Array<{ path: string; label: string; desc?: string; total: number; free: number; ready?: boolean }>>('mtpDevices', {}, 8_000)
    if (!Array.isArray(raw)) return []
    return raw.map((d) => ({
      path: d.path,
      label: d.label || t('ポータブル デバイス'),
      desc: d.desc || '',
      total: Number(d.total) || 0,
      free: Number(d.free) || 0,
      kind: 'portable' as const,
      ready: d.ready !== false
    }))
  } catch {
    return []
  }
}

export async function listMtpDirForPage(mtpPath: string): Promise<DirListing> {
  const norm = normalizeMtpPath(mtpPath)
  if (!host.available()) return { path: norm, entries: [], error: t('補助プロセスが動いていないためデバイスを開けません') }
  try {
    const r = await host.call<{ entries: Row[] }>('mtpList', { path: norm, dirsOnly: false }, 30_000)
    const types = await typeNamesForExts(extsOf(r.entries))
    return { path: norm, entries: [], rows: r.entries, prefix: joinPrefix(norm), types }
  } catch (err) {
    const code = (err as { code?: string }).code
    return { path: norm, entries: [], error: describeError(err), ...(code === 'EACCES' ? { denied: true } : {}) }
  }
}

export async function listMtpDir(mtpPath: string): Promise<DirListing> {
  const norm = normalizeMtpPath(mtpPath)
  if (!host.available()) return { path: norm, entries: [], error: t('補助プロセスが動いていないためデバイスを開けません') }
  try {
    const r = await host.call<{ entries: Row[] }>('mtpList', { path: norm, dirsOnly: false }, 30_000)
    const entries = entriesFromRows(norm, r.entries)
    const types = await typeNamesForExts(extsOf(r.entries))
    return { path: norm, entries, types }
  } catch (err) {
    const code = (err as { code?: string }).code
    return { path: norm, entries: [], error: describeError(err), ...(code === 'EACCES' ? { denied: true } : {}) }
  }
}

export async function listMtpSubdirs(mtpPath: string): Promise<string[]> {
  if (!host.available()) return []
  const r = await host.call<{ entries: Row[] }>('mtpList', { path: normalizeMtpPath(mtpPath), dirsOnly: true }, 20_000)
  return r.entries.map((row) => row[0])
}

export async function peekMtpDir(mtpPath: string, max: number, showHidden: boolean): Promise<FolderPeek> {
  const norm = normalizeMtpPath(mtpPath)
  if (!host.available()) return { path: norm, entries: [], total: 0, error: t('補助プロセスが動いていないためデバイスを開けません') }
  try {
    const r = await host.call<{ entries: Row[] }>('mtpList', { path: norm, dirsOnly: false }, 20_000)
    return { path: norm, ...peekRows(norm, r.entries, max, showHidden) }
  } catch (err) {
    const code = (err as { code?: string }).code
    return { path: norm, entries: [], total: 0, error: describeError(err), ...(code === 'EACCES' ? { denied: true } : {}) }
  }
}

export async function statMtp(mtpPath: string): Promise<StatInfo | null> {
  if (!host.available()) return null
  try {
    const r = await host.call<{ isDir: boolean; size: number; mtime: number; birthtime: number }>('mtpStat', { path: normalizeMtpPath(mtpPath) }, 15_000)
    return { isDir: !!r.isDir, size: Number(r.size) || 0, mtime: Number(r.mtime) || 0, birthtime: Number(r.birthtime) || 0 }
  } catch {
    return null
  }
}

export async function existsMtp(mtpPath: string): Promise<boolean> {
  return (await statMtp(mtpPath)) !== null
}

export async function mkdirMtp(fullPath: string): Promise<void> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため実行できません'))
  const norm = normalizeMtpPath(fullPath)
  const parent = mtpParent(norm)
  const name = mtpBase(norm)
  if (!parent || !name || mtpIsProtectedRoot(norm)) throw new Error(t('この場所にはフォルダーを作成できません'))
  await host.call('mtpMkdir', { parent, name, owner: host.ownerWindow() }, 30_000)
}

export async function renameMtp(from: string, to: string): Promise<void> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため実行できません'))
  const normFrom = normalizeMtpPath(from)
  const normTo = normalizeMtpPath(to)
  const newName = mtpBase(normTo)
  if (!newName || mtpIsProtectedRoot(normFrom)) throw new Error(t('この項目は名前を変更できません'))
  if (normFrom.toLowerCase() !== normTo.toLowerCase() && (await existsMtp(normTo))) {
    throw Object.assign(new Error('exists'), { code: 'EEXIST' })
  }
  await host.call('mtpRename', { from: normFrom, name: newName, owner: host.ownerWindow() }, 30_000)
}

export async function deleteMtp(paths: string[]): Promise<void> {
  if (!paths.length) return
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため実行できません'))
  const norm = paths.map(normalizeMtpPath)
  for (const p of norm) {
    if (mtpIsProtectedRoot(p)) throw new Error(t('デバイスやストレージそのものは削除できません'))
  }
  await host.call('mtpDelete', { paths: norm, owner: host.ownerWindow() }, null)
}

export async function openMtpProperties(paths: string[]): Promise<void> {
  if (!paths.length || !host.available()) return
  await host.call('mtpProps', { paths: paths.map(normalizeMtpPath) }, null)
}

export async function openMtpInExplorer(mtpPath: string): Promise<void> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため実行できません'))
  const parsing = await host.call<string>('mtpParsingName', { path: normalizeMtpPath(mtpPath) }, 15_000)
  if (!parsing) throw new Error(t('開けない場所です'))
  await openInExplorer(parsing)
}

async function checkTempRoom(needBytes: number): Promise<void> {
  const st = await fs.statfs(os.tmpdir()).catch(() => null)
  if (!st) return
  const free = st.bavail * st.bsize
  if (free - needBytes < KEEP_FREE) {
    throw Object.assign(new Error(t('一時フォルダーの空き容量が足りません')), { code: 'ENOSPC' })
  }
}

/** Deduplicate concurrent extractions of the same MTP item (double-click twice / Enter held). */
const openingNow = new Map<string, Promise<string>>()

/** Extract an MTP file to `%TEMP%\exploreme-open\mtp-<hash>\<name>` so the default app or preview can open it. */
export async function takeOutMtpToOpen(mtpPath: string, maxBytes = 0): Promise<string> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため開けません'))
  const norm = normalizeMtpPath(mtpPath)
  const st = await statMtp(norm)
  if (!st) throw Object.assign(new Error('not found'), { code: 'ENOENT' })
  if (st.isDir) throw new Error(t('フォルダーです'))
  if (maxBytes > 0 && st.size > maxBytes) {
    throw new Error(t('サイズが大きすぎるため一時展開できません'))
  }
  await checkTempRoom(st.size)
  const dir = path.join(os.tmpdir(), 'exploreme-open', 'mtp-' + hash(`${norm.toLowerCase()}|${st.size}|${st.mtime}`))
  const running = openingNow.get(dir)
  if (running) return running
  const run = (async (): Promise<string> => {
    const fileName = safeName(mtpBase(norm)) || 'file'
    const out = path.join(dir, fileName)
    const existing = await fs.stat(out).catch(() => null)
    if (existing && existing.size === st.size && Math.abs(existing.mtimeMs - st.mtime) < 2000) return out
    await fs.mkdir(dir, { recursive: true })
    const part = path.join(dir, partName())
    const stream = host.callStream<{ bytes: number }>('mtpReadFile', { path: norm, dest: part, ...(maxBytes > 0 ? { maxBytes } : {}) }, () => undefined, 'mtpCancel')
    try {
      await stream.result
      await fs.chmod(out, 0o666).catch(() => undefined)
      await fs.rename(part, out).catch(async () => {
        await fs.rm(out, { force: true }).catch(() => undefined)
        await fs.rename(part, out)
      })
      // Read-only so external editors warn / prompt "Save As" instead of silently writing edits that vanish on temp sweep
      await fs.chmod(out, 0o444).catch(() => undefined)
    } catch (err) {
      await fs.rm(part, { force: true }).catch(() => undefined)
      throw err
    }
    return out
  })()
  openingNow.set(dir, run)
  try {
    return await run
  } finally {
    openingNow.delete(dir)
  }
}

/** Read the beginning bytes of an MTP file for preview (cleaned up immediately after reading). */
export async function readMtpHeadBytes(mtpPath: string, maxBytes: number): Promise<{ buf: Buffer; truncated: boolean }> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため開けません'))
  const norm = normalizeMtpPath(mtpPath)
  const want = Math.max(1, Math.min(Number.isFinite(maxBytes) ? maxBytes : 64 * 1024, 1024 * 1024))
  const st = await statMtp(norm)
  if (!st || st.isDir) throw Object.assign(new Error('not found'), { code: 'ENOENT' })
  const tmp = path.join(os.tmpdir(), 'exploreme-open', `head-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`)
  await fs.mkdir(path.dirname(tmp), { recursive: true })
  try {
    const run = host.callStream<{ bytes: number }>('mtpReadFile', { path: norm, dest: tmp, maxBytes: want }, () => undefined, 'mtpCancel')
    await run.result
    const buf = await fs.readFile(tmp)
    return { buf, truncated: st.size > buf.length }
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
  }
}

// ---- conflict checking & copy / move ----

async function statSide(p: string): Promise<ConflictInfo['src'] | null> {
  if (isMtpPath(p)) {
    const st = await statMtp(p)
    return st ? { isDir: st.isDir, size: st.isDir ? 0 : st.size, mtime: st.mtime } : null
  }
  const st: Stats | null = await fs.lstat(p).catch(() => null)
  return st ? { isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs } : null
}

export async function checkMtpConflicts(sources: string[], destDir: string): Promise<ConflictInfo[]> {
  const destIsMtp = isMtpPath(destDir)
  let destMap: Map<string, ConflictInfo['dest']> | null = null
  if (destIsMtp) {
    const listing = await listMtpDir(destDir)
    destMap = buildMtpDirCacheEntry(listing).info
  }
  const hits = await Promise.all(
    sources.map(async (src): Promise<ConflictInfo | null> => {
      const name = isMtpPath(src) ? mtpBase(src) : path.basename(src)
      if (!name) return null
      const dest = destIsMtp ? (destMap?.get(name.toLowerCase()) ?? null) : await statSide(path.join(destDir, name))
      if (!dest) return null
      const s = (await statSide(src)) ?? { isDir: false, size: 0, mtime: 0 }
      return { name, src: s, dest }
    })
  )
  return hits.filter((x): x is ConflictInfo => x !== null)
}

/** Copy / move where either a source or the destination is an MTP path (`mtp:\...`). */
export async function runMtpOp(req: OpRequest, wc: WebContents): Promise<void> {
  const state = { cancelled: false }
  let stopCurrent: (() => void) | null = null
  const unregister = registerJob(
    req.id,
    () => {
      state.cancelled = true
      stopCurrent?.()
    },
    true
  )
  const send = (p: Partial<OpProgress>): void => {
    const msg: OpProgress = { id: req.id, done: 0, total: 0, current: '', finished: false, ...p }
    noteProgress(msg)
    if (!wc.isDestroyed()) wc.send('fs:progress', msg)
  }
  const results: OpResultItem[] = []
  const errors: string[] = []
  const failed: OpFailure[] = []
  let staging: string | null = null
  const dropStaging = async (): Promise<void> => {
    const s = staging
    staging = null
    if (s) await fs.rm(s, { recursive: true, force: true }).catch(() => undefined)
  }

  try {
    if (!host.available()) throw new Error(t('補助プロセスが動いていないためデバイスとの転送ができません'))
    if (req.destDir && isMtpPath(req.destDir)) {
      const parsed = parseMtpPath(req.destDir)
      if (!parsed || parsed.segments.length === 0) throw new Error(t('デバイスの直下にはコピーできません。内部ストレージなどを開いてください'))
    }

    // If any source is inside a local archive, stage it into %TEMP% first before transferring to MTP.
    const sources = [...req.sources]
    const localIdxs = sources.map((s, i) => (isMtpPath(s) ? -1 : i)).filter((i) => i >= 0)
    const fromArchive = localIdxs.length ? await archiveSources(req.sources) : new Set<number>()
    const skippedArchive = new Set<number>()
    if (fromArchive.size) {
      staging = await fs.mkdtemp(path.join(os.tmpdir(), 'exploreme-mtp-stage-'))
      send({ current: t('書庫から取り出しています…') })
      const stageCtl: { cancelled: boolean; stop?: () => void } = { cancelled: false }
      stopCurrent = () => {
        stageCtl.cancelled = true
        stageCtl.stop?.()
      }
      const staged = await stageArchiveItems(req.sources, fromArchive, staging, stageCtl, errors, (done, total, current) => send({ done, total, current }), { bytes: Infinity, fs: '' })
      stopCurrent = null
      if (!staged || state.cancelled) {
        await dropStaging()
        send({ finished: true, cancelled: true, results, errors, failed })
        return
      }
      for (const i of fromArchive) {
        const p = staged.get(i)
        if (p) sources[i] = p
        else skippedArchive.add(i)
      }
    }

    // Per-destination-directory caches (supports `req.targets` with empty `req.destDir` for Undo / Redo / Retry)
    const dirCache = new Map<string, MtpDirCacheEntry>()
    const claimed = new Set<string>()
    const getDirMeta = async (dir: string, dirIsMtp: boolean): Promise<MtpDirCacheEntry> => {
      const key = (dirIsMtp ? normalizeMtpPath(dir) : path.resolve(dir)).toLowerCase()
      const hit = dirCache.get(key)
      if (hit) return hit
      const names = new Set<string>()
      const info = new Map<string, ConflictInfo['dest']>()
      if (dirIsMtp) {
        const l = await listMtpDir(dir)
        const entry = buildMtpDirCacheEntry(l)
        dirCache.set(key, entry)
        return entry
      } else if (dir) {
        const list = await fs.readdir(dir).catch(() => [] as string[])
        for (const n of list) names.add(n.toLowerCase())
      }
      const entry = { names, info }
      dirCache.set(key, entry)
      return entry
    }

    // Cache `binReplaced` per local `targetDir` (NEVER drive-letter root, to stay safe on folder-mounted USB drives)
    const binReplacedCache = new Map<string, boolean>()
    const binReplacedFor = async (dir: string): Promise<boolean> => {
      if (!req.binReplaced || !host.available() || !dir) return false
      const key = path.resolve(dir).toLowerCase()
      const hit = binReplacedCache.get(key)
      if (hit !== undefined) return hit
      const fixed = await isFixedDrive(dir).catch(() => false)
      binReplacedCache.set(key, fixed)
      return fixed
    }
    const binned = new Map<string, { since: number; until: number }>()

    const total = sources.length
    let done = 0
    send({ done: 0, total, current: '' })

    const transferFileItem = async (
      src: string,
      srcIsMtp: boolean,
      sStat: { isDir: boolean; size: number; mtime: number },
      targetDir: string,
      targetPath: string,
      targetIsMtp: boolean,
      finalName: string,
      rawName: string,
      moving: boolean,
      overwrite: boolean
    ): Promise<void> => {
      if (srcIsMtp && !targetIsMtp && !sStat.isDir) {
        if (sStat.size > 0) {
          const st = await fs.statfs(targetDir).catch(() => null)
          if (st && sStat.size > st.bavail * st.bsize) {
            throw new Error(t('コピー先の空き容量が足りません'))
          }
        }
        const part = path.join(targetDir, partName())
        const streamRun = host.callStream<{ bytes: number }>(
          'mtpReadFile',
          { path: normalizeMtpPath(src), dest: part },
          (ev) => {
            const b = Number((ev as { done?: number })?.done) || 0
            send({ done, total, current: finalName, bytesDone: b, bytesTotal: sStat.size })
          },
          'mtpCancel'
        )
        stopCurrent = streamRun.cancel
        try {
          try {
            await streamRun.result
          } finally {
            stopCurrent = null
          }
          if (state.cancelled) {
            await fs.rm(part, { force: true }).catch(() => undefined)
            throw Object.assign(new Error('cancelled'), { code: 'ECANCELED' })
          }
          if (overwrite) {
            await swapFileIn(part, targetPath, { binReplaced: await binReplacedFor(targetDir), binned })
          } else {
            await fs.rename(part, targetPath)
          }
        } catch (err) {
          await fs.rm(part, { force: true }).catch(() => undefined)
          throw err
        }
        if (moving) await deleteMtp([src])
        return
      }
      // PC -> MTP, MTP -> MTP, or MTP -> PC folder: Shell IFileOperation with progress & cancel
      const newNameArg = finalName !== rawName ? finalName : ''
      const run = host.callStream<null>(
        'mtpTransfer',
        {
          src: srcIsMtp ? normalizeMtpPath(src) : src,
          dstDir: targetIsMtp ? normalizeMtpPath(targetDir) : targetDir,
          newName: newNameArg,
          move: moving,
          overwrite,
          owner: host.ownerWindow()
        },
        (ev) => {
          const e = ev as { workDone?: number; workTotal?: number }
          if (e?.workTotal && e.workTotal > 0) {
            send({ done, total, current: finalName, bytesDone: e.workDone ?? 0, bytesTotal: e.workTotal })
          }
        },
        'mtpCancel'
      )
      stopCurrent = run.cancel
      try {
        await run.result
      } finally {
        stopCurrent = null
      }
    }

    /** List direct children of a local or MTP directory for file-by-file `newer` folder merging. */
    const listSide = async (dir: string, dirIsMtp: boolean): Promise<Array<{ name: string; path: string; isDir: boolean; isLink: boolean; size: number; mtime: number }>> => {
      if (dirIsMtp) {
        const l = await listMtpDir(dir)
        if (l.error) throw new Error(l.error)
        return l.entries.map((e) => ({ name: e.name, path: e.path, isDir: e.isDir, isLink: e.isLink, size: e.size, mtime: e.mtime }))
      }
      const names = await fs.readdir(dir)
      const out: Array<{ name: string; path: string; isDir: boolean; isLink: boolean; size: number; mtime: number }> = []
      for (const name of names) {
        const p = path.join(dir, name)
        const st = await fs.lstat(p).catch(() => null)
        if (!st) continue
        out.push({ name, path: p, isDir: st.isDirectory(), isLink: st.isSymbolicLink(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs })
      }
      return out
    }

    /** Recursively merge `srcDir` into existing `dstDir` under `policy: 'newer'`, comparing mtime file by file. */
    const mergeFolderNewer = async (srcDir: string, srcIsMtp: boolean, dstDir: string, dstIsMtp: boolean, moving: boolean): Promise<boolean> => {
      const srcItems = await listSide(srcDir, srcIsMtp)
      const dstItems = await listSide(dstDir, dstIsMtp)
      const dstByLower = new Map(dstItems.map((e) => [e.name.toLowerCase(), e]))
      let allMoved = true
      for (const item of srcItems) {
        if (state.cancelled) throw Object.assign(new Error('cancelled'), { code: 'ECANCELED' })
        if (item.isLink) {
          allMoved = false
          continue
        }
        const safeChild = dstIsMtp ? item.name : safeName(item.name) || item.name
        const ex = dstByLower.get(safeChild.toLowerCase()) ?? null
        const childDst = dstIsMtp ? mtpJoin(dstDir, safeChild) : path.join(dstDir, safeChild)
        if (item.isDir) {
          if (ex && !ex.isDir) throw Object.assign(new Error(t('種類が異なる同名の項目があります')), { noRetry: true })
          if (!ex) {
            if (dstIsMtp) await mkdirMtp(childDst)
            else await fs.mkdir(childDst, { recursive: true })
          }
          const subMoved = await mergeFolderNewer(item.path, srcIsMtp, childDst, dstIsMtp, moving)
          if (!subMoved) allMoved = false
        } else {
          if (ex && ex.isDir) throw Object.assign(new Error(t('種類が異なる同名の項目があります')), { noRetry: true })
          if (ex && !shouldTransferNewer('newer', item.mtime, ex.mtime)) {
            allMoved = false
            continue
          }
          send({ done, total, current: safeChild })
          await transferFileItem(item.path, srcIsMtp, item, dstDir, childDst, dstIsMtp, safeChild, item.name, moving, !!ex)
        }
      }
      if (moving && allMoved && !state.cancelled) {
        if (srcIsMtp) await deleteMtp([srcDir]).catch(() => (allMoved = false))
        else await fs.rmdir(srcDir).catch(() => (allMoved = false))
      }
      return allMoved
    }

    for (let i = 0; i < sources.length; i++) {
      if (state.cancelled) break
      if (skippedArchive.has(i)) {
        done++
        continue
      }
      const src = sources[i]
      const asked = req.sources[i]
      const srcIsMtp = isMtpPath(src)
      const moving = req.kind === 'move' && !fromArchive.has(i)
      const policy = policyOf(req, i)
      const rawName = srcIsMtp ? mtpBase(src) : path.basename(src)

      const resolved = resolveMtpTarget(req.destDir, req.targets?.[i], rawName)
      const { targetDir, targetNameWanted, targetIsMtp } = resolved
      let targetPath = resolved.targetPath
      send({ done, total, current: targetNameWanted })

      try {
        if ((srcIsMtp && mtpIsProtectedRoot(src)) || !rawName) {
          throw Object.assign(new Error(t('デバイスやストレージそのものはコピー・移動できません: {name}', { name: asked })), { noRetry: true })
        }
        if (targetIsMtp) {
          const parsed = parseMtpPath(targetDir)
          if (!parsed || parsed.segments.length === 0) {
            throw Object.assign(new Error(t('デバイスの直下にはコピーできません。内部ストレージなどを開いてください')), { noRetry: true })
          }
        }
        const sStat = await statSide(src)
        if (!sStat) throw Object.assign(new Error(t('パスが見つかりません')), { code: 'ENOENT' })

        // Guard against self-transfer and transferring a folder into itself / a descendant
        const normSrc = srcIsMtp ? normalizeMtpPath(src).toLowerCase() : path.resolve(src).toLowerCase()
        const normTargetDir = targetIsMtp ? normalizeMtpPath(targetDir).toLowerCase() : path.resolve(targetDir).toLowerCase()
        const normTarget = targetIsMtp ? normalizeMtpPath(targetPath).toLowerCase() : path.resolve(targetPath).toLowerCase()
        if (sStat.isDir && (normTargetDir === normSrc || normTargetDir.startsWith(normSrc + '\\'))) {
          throw Object.assign(
            new Error(moving ? t('フォルダーを自分自身の中には移動できません') : t('フォルダーを自分自身の中にはコピーできません')),
            { noRetry: true }
          )
        }
        const destCache = await getDirMeta(targetDir, targetIsMtp)
        const existing =
          normSrc === normTarget || claimed.has(normTarget)
            ? null
            : targetIsMtp
              ? (destCache.info.get(targetNameWanted.toLowerCase()) ?? null)
              : await statSide(targetPath)
        let plan: ReturnType<typeof planMtpBatchDestination>
        try {
          plan = planMtpBatchDestination({
            normSrc,
            normTarget,
            targetNameWanted,
            srcIsDir: sStat.isDir,
            srcMtime: sStat.mtime,
            moving,
            policy,
            claimed,
            destNames: destCache.names,
            existing
          })
        } catch {
          throw new Error(t('使える名前を作れませんでした'))
        }
        if (plan.action === 'skip') {
          results.push({ src: asked, dest: targetPath, overwrote: false, skipped: true })
          done++
          continue
        }
        if (plan.action === 'type-mismatch') {
          throw Object.assign(new Error(t('種類が異なる同名の項目があります')), { noRetry: true })
        }
        const finalName = plan.finalName
        const overwrite = plan.overwrite
        const existingDirNewer = plan.existingDirNewer
        if (finalName !== targetNameWanted) {
          targetPath = targetIsMtp ? mtpJoin(targetDir, finalName) : path.join(targetDir, finalName)
        }

        if (existingDirNewer) {
          await mergeFolderNewer(src, srcIsMtp, targetPath, targetIsMtp, moving)
        } else {
          await transferFileItem(src, srcIsMtp, sStat, targetDir, targetPath, targetIsMtp, finalName, rawName, moving, overwrite)
        }

        const afterStat = await statSide(targetPath)
        const srcStillExists = moving && sStat.isDir ? (await statSide(src)) !== null : false
        const finalNormTarget = targetIsMtp ? normalizeMtpPath(targetPath).toLowerCase() : path.resolve(targetPath).toLowerCase()
        const srcParentKey = moving
          ? srcIsMtp
            ? (() => {
                const p = mtpParent(src)
                return p ? normalizeMtpPath(p).toLowerCase() : ''
              })()
            : path.resolve(path.dirname(src)).toLowerCase()
          : ''
        recordMtpBatchSuccess({
          claimed,
          finalNormTarget,
          destCache,
          finalName,
          targetIsMtp,
          landedMeta: afterStat ?? { isDir: sStat.isDir, size: sStat.isDir ? 0 : sStat.size, mtime: sStat.mtime },
          srcParentCache: srcParentKey ? dirCache.get(srcParentKey) : undefined,
          srcBaseName: rawName,
          removedSource: moving && !srcStillExists
        })
        const bin = !targetIsMtp ? binned.get(path.resolve(targetPath).toLowerCase()) : undefined
        results.push(
          buildMtpResultMeta({
            src: asked,
            dest: targetPath,
            overwrote: overwrite,
            isDir: sStat.isDir,
            moving,
            srcStillExists,
            binned: bin,
            after: afterStat ? { size: afterStat.isDir ? 0 : afterStat.size, mtime: afterStat.mtime } : null
          })
        )
        done++
        send({ done, total, current: finalName })
      } catch (err) {
        if (state.cancelled || (err as { code?: string }).code === 'ECANCELED') {
          state.cancelled = true
          break
        }
        failed.push({
          src: asked,
          dest: targetPath,
          reason: describeError(err),
          retry: !(err as { noRetry?: boolean }).noRetry
        })
        done++
      }
    }

    await dropStaging()
    const verifySkipped = !!req.verify && results.some((r) => !r.skipped)
    send({ done, total, current: '', finished: true, cancelled: state.cancelled, results, errors, failed, ...(verifySkipped ? { verifySkipped: true } : {}) })
  } catch (err) {
    await dropStaging()
    send({ finished: true, error: describeError(err), results, errors, failed })
  } finally {
    unregister()
  }
}
