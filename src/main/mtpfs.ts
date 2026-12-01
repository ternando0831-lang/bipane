// Portable devices (MTP / PTP / WPD) via exploreme-shell (Mtp.cs): listing, stat, open-to-temp, copy / move / delete /
// rename / mkdir / properties / open-in-Explorer for `mtp:\<deviceId>\...` virtual paths.
import { createHash } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WebContents } from 'electron'
import type { ConflictInfo, ConflictPolicy, DirListing, DriveInfo, FolderPeek, OpFailure, OpProgress, OpRequest, OpResultItem, StatInfo } from '@shared/types'
import { isMtpPath, mtpIsProtectedRoot, mtpParent, normalizeMtpPath, parseMtpPath } from '@shared/mtp'
import { extsOf, type Row } from '@shared/rows'
import { safeName } from '@shared/archives'
import { timeOrder } from '@shared/compare'
import { t } from '@shared/i18n'
import * as host from './shellhost'
import { describeError, typeNamesForExts } from './listing'
import { entriesFromRows, joinPrefix, peekRows } from './rows'
import { registerJob } from './fsops'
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
  const fileName = safeName(mtpBase(norm)) || 'file'
  const out = path.join(dir, fileName)
  const existing = await fs.stat(out).catch(() => null)
  if (existing && existing.size === st.size && Math.abs(existing.mtimeMs - st.mtime) < 2000) return out
  await fs.mkdir(dir, { recursive: true })
  const part = path.join(dir, partName())
  const run = host.callStream<{ bytes: number }>('mtpReadFile', { path: norm, dest: part, ...(maxBytes > 0 ? { maxBytes } : {}) }, () => undefined, 'mtpCancel')
  try {
    await run.result
    await fs.rename(part, out).catch(async () => {
      await fs.rm(out, { force: true }).catch(() => undefined)
      await fs.rename(part, out)
    })
  } catch (err) {
    await fs.rm(part, { force: true }).catch(() => undefined)
    throw err
  }
  return out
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
    destMap = new Map()
    for (const e of listing.entries) {
      destMap.set(e.name.toLowerCase(), { isDir: e.isDir, size: e.isDir ? 0 : e.size, mtime: e.mtime })
    }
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

function uniqueNameFromSet(name: string, isDir: boolean, takenLower: Set<string>): string {
  const ext = isDir ? '' : path.extname(name)
  const base = ext ? name.slice(0, -ext.length) : name
  for (let i = 2; i < 10_000; i++) {
    const cand = `${base} (${i})${ext}`
    if (!takenLower.has(cand.toLowerCase())) {
      takenLower.add(cand.toLowerCase())
      return cand
    }
  }
  throw new Error(t('使える名前を作れませんでした'))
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
    const destIsMtp = isMtpPath(req.destDir)
    if (destIsMtp) {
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

    // Destination existing names map (for conflict policies & unique renaming)
    const destNames = new Set<string>()
    const destInfo = new Map<string, ConflictInfo['dest']>()
    if (destIsMtp) {
      const l = await listMtpDir(req.destDir)
      for (const e of l.entries) {
        destNames.add(e.name.toLowerCase())
        destInfo.set(e.name.toLowerCase(), { isDir: e.isDir, size: e.isDir ? 0 : e.size, mtime: e.mtime })
      }
    } else if (req.destDir) {
      const names = await fs.readdir(req.destDir).catch(() => [] as string[])
      for (const n of names) destNames.add(n.toLowerCase())
    }

    const total = sources.length
    let done = 0
    send({ done: 0, total, current: '' })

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
      const name = destIsMtp ? rawName : safeName(rawName) || rawName
      send({ done, total, current: name })

      const targetDir = req.targets?.[i] ? (isMtpPath(req.targets[i]) ? mtpParent(req.targets[i]) ?? req.destDir : path.dirname(req.targets[i])) : req.destDir
      const targetNameWanted = req.targets?.[i] ? (isMtpPath(req.targets[i]) ? mtpBase(req.targets[i]) : path.basename(req.targets[i])) : name
      let targetPath = isMtpPath(targetDir) ? mtpJoin(targetDir, targetNameWanted) : path.join(targetDir, targetNameWanted)

      try {
        if ((srcIsMtp && mtpIsProtectedRoot(src)) || !rawName) {
          throw Object.assign(new Error(t('デバイスやストレージそのものはコピー・移動できません: {name}', { name: asked })), { noRetry: true })
        }
        const sStat = await statSide(src)
        if (!sStat) throw Object.assign(new Error(t('パスが見つかりません')), { code: 'ENOENT' })

        // Guard against self-transfer and transferring a folder into itself / a descendant
        const normSrc = srcIsMtp ? normalizeMtpPath(src).toLowerCase() : path.resolve(src).toLowerCase()
        const normTargetDir = isMtpPath(targetDir) ? normalizeMtpPath(targetDir).toLowerCase() : path.resolve(targetDir).toLowerCase()
        const normTarget = isMtpPath(targetPath) ? normalizeMtpPath(targetPath).toLowerCase() : path.resolve(targetPath).toLowerCase()
        if (sStat.isDir && (normTargetDir === normSrc || normTargetDir.startsWith(normSrc + '\\'))) {
          throw Object.assign(
            new Error(moving ? t('フォルダーを自分自身の中には移動できません') : t('フォルダーを自分自身の中にはコピーできません')),
            { noRetry: true }
          )
        }
        let finalName = targetNameWanted
        let overwrite = false
        if (normSrc === normTarget) {
          if (moving) {
            results.push({ src: asked, dest: targetPath, overwrote: false, skipped: true })
            done++
            continue
          }
          // Copying onto itself: pick a unique sibling name, NEVER overwrite/delete the source itself
          finalName = uniqueNameFromSet(targetNameWanted, sStat.isDir, destNames)
          targetPath = isMtpPath(targetDir) ? mtpJoin(targetDir, finalName) : path.join(targetDir, finalName)
        } else {
          // Check destination conflict
          const existing = destIsMtp ? (destInfo.get(finalName.toLowerCase()) ?? null) : await statSide(targetPath)
          if (existing) {
            if (policy === 'skip') {
              results.push({ src: asked, dest: targetPath, overwrote: false, skipped: true })
              done++
              continue
            }
            if (policy === 'rename') {
              finalName = uniqueNameFromSet(targetNameWanted, sStat.isDir, destNames)
              targetPath = isMtpPath(targetDir) ? mtpJoin(targetDir, finalName) : path.join(targetDir, finalName)
            } else {
              // overwrite / newer: refuse file <-> folder type mismatch (matching fsops.ts)
              if (sStat.isDir !== existing.isDir) {
                throw Object.assign(new Error(t('種類が異なる同名の項目があります')), { noRetry: true })
              }
              if (policy === 'newer' && !sStat.isDir && !existing.isDir && timeOrder(sStat.mtime, existing.mtime) <= 0) {
                results.push({ src: asked, dest: targetPath, overwrote: false, skipped: true })
                done++
                continue
              }
              overwrite = true
            }
          } else {
            destNames.add(finalName.toLowerCase())
          }
        }

        // Fast path: MTP -> PC single file uses streaming BHID_Stream read with exact byte progress
        if (srcIsMtp && !destIsMtp && !sStat.isDir) {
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
              break
            }
            if (overwrite) await fs.rm(targetPath, { force: true }).catch(() => undefined)
            await fs.rename(part, targetPath)
          } catch (err) {
            await fs.rm(part, { force: true }).catch(() => undefined)
            throw err
          }
          if (moving) await deleteMtp([src])
        } else {
          // PC -> MTP, MTP -> MTP, or MTP -> PC folder: Shell IFileOperation with progress & cancel
          const newNameArg = finalName !== rawName ? finalName : ''
          const run = host.callStream<null>(
            'mtpTransfer',
            {
              src: srcIsMtp ? normalizeMtpPath(src) : src,
              dstDir: isMtpPath(targetDir) ? normalizeMtpPath(targetDir) : targetDir,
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
        results.push({ src: asked, dest: targetPath, overwrote: overwrite, skipped: false })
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
    send({ done, total, current: '', finished: true, cancelled: state.cancelled, results, errors, failed })
  } catch (err) {
    await dropStaging()
    send({ finished: true, error: describeError(err), results, errors, failed })
  } finally {
    unregister()
  }
}
