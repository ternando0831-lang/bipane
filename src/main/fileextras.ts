// Smaller file operations the helper answers: putting deleted items back from the recycle bin (undo of a delete),
// Windows' own 「新規作成」 kinds, the 撮影日時 of pictures, and a file's SHA-256 (in Node: cancellable, streamed).
import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { NewFileType, RestoreResult } from '@shared/types'
import { t } from '@shared/i18n'
import * as host from './shellhost'
import { registerJob } from './fsops'

/** Undo of a delete: each item back where it was, from the recycle bin (`since`: when it was sent there). */
export async function restoreTrash(items: Array<{ path: string; since: number }>): Promise<RestoreResult> {
  const list = (Array.isArray(items) ? items : [])
    .filter((i) => i && typeof i.path === 'string' && typeof i.since === 'number')
    .slice(0, 5000)
  if (!list.length) return { restored: [], missing: [], blocked: [], failed: [] }
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため、ごみ箱から戻せません'))
  try {
    return await host.call<RestoreResult>('restoreTrash', { items: list }, 120_000)
  } catch (err) {
    if (host.isHostFailure(err)) throw new Error(t('補助プロセスが動いていないため、ごみ箱から戻せません'))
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

/** 撮影日時 (ms) per path, 0 when there is none; online-only files are answered from what Windows has cached. */
export async function photoDates(paths: string[]): Promise<number[]> {
  const list = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string').slice(0, 2000)
  if (!list.length || !host.available()) return list.map(() => 0)
  try {
    const r = await host.call<Array<{ path: string; taken: number }>>('photoDates', { paths: list }, 120_000)
    const by = new Map(r.map((x) => [x.path.toLowerCase(), x.taken]))
    return list.map((p) => by.get(p.toLowerCase()) ?? 0)
  } catch {
    return list.map(() => 0)
  }
}

/** SHA-256 of a file, hex. `fs.cancel(id)` stops it (rejects). */
export async function hashFile(req: { id: string; path: string }): Promise<string> {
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
