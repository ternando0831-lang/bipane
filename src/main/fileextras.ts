// Smaller file operations the helper answers: putting deleted items back from the recycle bin (undo of a delete),
// Windows' own 「新規作成」 kinds, the 撮影日時 of pictures, and a file's SHA-256 (in Node: cancellable, streamed).
import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { MediaProps, NewFileType, PurgeResult, RestoreResult, TrashItem } from '@shared/types'
import { isMtpPath } from '@shared/mtp'
import { t } from '@shared/i18n'
import * as host from './shellhost'
import { registerJob } from './fsops'
import { serverOf } from './netguard'

/**
 * Undo of a delete: each item back where it was, from the recycle bin (`since` / `until`: when the delete began and
 * ended — the bin's record of that delete lies between them, not a later one of the same path). Asked 5000 at a time.
 */
export async function restoreTrash(items: Array<{ path: string; since: number; until?: number }>): Promise<RestoreResult> {
  const list = (Array.isArray(items) ? items : [])
    .filter((i) => i && typeof i.path === 'string' && typeof i.since === 'number')
    .map((i) => ({ path: i.path, since: i.since, ...(typeof i.until === 'number' ? { until: i.until } : {}) }))
  const out: RestoreResult = { restored: [], missing: [], blocked: [], failed: [], each: [] }
  if (!list.length) return out
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため、ごみ箱から戻せません'))
  for (let i = 0; i < list.length; i += 5000) {
    let r: RestoreResult
    try {
      r = await host.call<RestoreResult>('restoreTrash', { items: list.slice(i, i + 5000) }, 120_000)
    } catch (err) {
      if (host.isHostFailure(err)) throw new Error(t('補助プロセスが動いていないため、ごみ箱から戻せません'))
      throw err
    }
    out.restored.push(...r.restored)
    out.missing.push(...r.missing)
    out.blocked.push(...r.blocked)
    out.failed.push(...r.failed)
    // (one answer per item asked, chunk by chunk; an older helper without them: none at all)
    if (out.each && Array.isArray(r.each) && r.each.length === Math.min(5000, list.length - i)) out.each.push(...r.each)
    else delete out.each
  }
  return out
}

/**
 * このフォルダーで削除した項目: what the recycle bin holds from `folder` and below it, newest first, at most `max` — read
 * by the helper from the bin's own records on that drive (TrashList.cs). A network folder has no bin (and asking its
 * server would wait on it): none.
 */
export async function trashList(folder: string, max: number): Promise<TrashItem[]> {
  if (typeof folder !== 'string' || !/^[A-Za-z]:\\/.test(folder) || serverOf(folder)) return []
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため、ごみ箱を読めません'))
  // (one past the page's 5,000: it tells there were more)
  const n = Math.min(5001, Math.max(1, Math.floor(Number(max) || 0)))
  try {
    const r = await host.call<TrashItem[]>('trashList', { folder, max: n }, 60_000)
    return Array.isArray(r) ? r : []
  } catch (err) {
    if (host.isHostFailure(err)) throw new Error(t('補助プロセスが動いていないため、ごみ箱を読めません'))
    throw err
  }
}

/**
 * ごみ箱 → 完全に削除: these items out of the recycle bin for good (found as for a restore, by where they were and when
 * they went): the bin's own pair of files of each ($R…, $I…) deleted by the helper — the page asked first.
 */
export async function purgeTrash(items: Array<{ path: string; since: number; until?: number }>): Promise<PurgeResult> {
  const list = (Array.isArray(items) ? items : [])
    .filter((i) => i && typeof i.path === 'string' && typeof i.since === 'number')
    .map((i) => ({ path: i.path, since: i.since, ...(typeof i.until === 'number' ? { until: i.until } : {}) }))
  const out: PurgeResult = { deleted: [], missing: [], failed: [], each: [] }
  if (!list.length) return out
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため、ごみ箱を操作できません'))
  for (let i = 0; i < list.length; i += 5000) {
    let r: PurgeResult
    try {
      r = await host.call<PurgeResult>('purgeTrash', { items: list.slice(i, i + 5000), owner: host.ownerWindow() }, null)
    } catch (err) {
      if (host.isHostFailure(err)) throw new Error(t('補助プロセスが動いていないため、ごみ箱を操作できません'))
      throw err
    }
    out.deleted.push(...r.deleted)
    out.missing.push(...r.missing)
    out.failed.push(...r.failed)
    if (out.each && Array.isArray(r.each) && r.each.length === Math.min(5000, list.length - i)) out.each.push(...r.each)
    else delete out.each
  }
  return out
}

/** ごみ箱を空にする: every drive's bin, with Windows' progress for a big one (the page asked first). */
export async function emptyTrash(): Promise<{ ok: boolean; dryRun?: boolean; error?: string }> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため、ごみ箱を操作できません'))
  try {
    return await host.call<{ ok: boolean; dryRun?: boolean; error?: string }>('emptyTrash', { owner: host.ownerWindow() }, null)
  } catch (err) {
    if (host.isHostFailure(err)) throw new Error(t('補助プロセスが動いていないため、ごみ箱を操作できません'))
    throw err
  }
}

let newTypes: { at: number; list: NewFileType[] } | null = null
/** The kinds Explorer's 「新規作成」 offers (kept for a minute: an Office install adds some). */
export async function newFileTypes(): Promise<NewFileType[]> {
  if (newTypes && Date.now() - newTypes.at < 60_000) return newTypes.list
  if (!host.available()) return []
  try {
    const list = await host.call<NewFileType[]>('shellNewList', {}, 15_000)
    newTypes = { at: Date.now(), list: Array.isArray(list) ? list : [] }
    return newTypes.list
  } catch {
    return []
  }
}

/** A new file of that kind (Windows' template for it) at `p`, which must not exist yet. */
export async function createFromTemplate(ext: string, p: string): Promise<void> {
  if (isMtpPath(p)) throw new Error(t('ポータブル デバイス上では新しいファイルを直接作成できません'))
  if (typeof ext !== 'string' || !/^\.[^\\/:*?"<>|]{1,40}$/.test(ext)) throw new Error(t('対応していない形式です'))
  if (host.available()) {
    try {
      await host.call('shellNewCreate', { ext, path: p }, 30_000)
      return
    } catch (err) {
      if (!host.isHostFailure(err)) throw err
    }
  }
  await fs.writeFile(p, '', { flag: 'wx' }) // no helper: an empty file of that name
}

/**
 * 撮影日時 (ms), 寸法 (px) and 長さ (ms) per path, 0 for what there is none of; online-only files are answered from
 * what Windows has cached. null when the request was withdrawn (photoDatesCancel with its `key`: the folder was left).
 * Rejects when it could not be read at all (no helper, a timeout) — the caller must not remember "none" for those.
 */
export async function photoDates(paths: string[], key?: string): Promise<MediaProps[] | null> {
  const list = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string').slice(0, 2000)
  if (!list.length) return []
  if (!host.available()) throw new Error('photoDates: helper unavailable')
  const r = await host.call<Array<{ path: string } & Partial<MediaProps>> | { cancelled: true }>(
    'photoDates',
    { paths: list, ...(typeof key === 'string' && key ? { key } : {}) },
    120_000
  )
  if (!Array.isArray(r)) return null
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  const by = new Map(r.map((x) => [x.path.toLowerCase(), { taken: num(x.taken), w: num(x.w), h: num(x.h), dur: num(x.dur) }]))
  return list.map((p) => by.get(p.toLowerCase()) ?? { taken: 0, w: 0, h: 0, dur: 0 })
}

/** Withdraw the photoDates requests made with these keys (still queued, or the rest of the one being read). */
export async function photoDatesCancel(keys: string[]): Promise<void> {
  const list = (Array.isArray(keys) ? keys : []).filter((k) => typeof k === 'string' && k)
  if (!list.length || !host.available()) return
  await host.call('photoDatesCancel', { keys: list }, 5000).catch(() => undefined)
}

/** SHA-256 of a file, hex. `fs.cancel(id)` stops it (rejects). */
export async function hashFile(req: { id: string; path: string }): Promise<string> {
  if (isMtpPath(req.path)) throw new Error(t('ポータブル デバイス上ではハッシュを計算できません'))
  const h = createHash('sha256')
  const rs = createReadStream(req.path, { highWaterMark: 1024 * 1024 })
  const off = registerJob(req.id, () => rs.destroy(new Error(t('中止しました'))))
  try {
    await pipeline(rs, h)
    return h.digest('hex')
  } finally {
    off()
  }
}
