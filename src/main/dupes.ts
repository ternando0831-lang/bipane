// 中身が同じファイルを探す (F6, 0.14): files whose contents are the same, in a folder (and its subfolders). The walk, the
// sieves and the reading run in dupes-worker.ts (see there why not here); this side lists the folders it asks for and
// passes its progress on to the page. Cancellable (fs.cancel with its id).
import { Worker } from 'node:worker_threads'
import type { WebContents } from 'electron'
import type { DupeProgress, DupeRequest, DupeResult } from '@shared/types'
import { A_DIRECTORY, A_HIDDEN, A_SYSTEM, cloudState, TAG_MOUNT_POINT, TAG_SYMLINK } from '@shared/rows'
import { describeError, listRaw } from './listing'
import { joinPrefix } from './rows'
import { listDeadline, mappedDrives, netCall } from './netguard'
import { t } from '@shared/i18n'
import { skipDirNames } from './search'
import { registerJob } from './fsops'
import type { DupeItem, DupeJob, DupeMessage, DupeReply } from './dupes-worker'
import workerPath from './dupes-worker?modulePath'

/** A folder's items, as much of each as the worker looks at; null when it could not be listed */
async function itemsOf(dir: string): Promise<DupeItem[] | null> {
  const res = await netCall(dir, () => listRaw(dir), listDeadline(), (r) => (r.error && !r.denied ? r.errorCode || true : false)).catch(() => null)
  if (!res || res.error) return null
  if (res.rows) {
    const prefix = res.prefix ?? joinPrefix(dir)
    return res.rows.map((r) => {
      const [name, attr, size, mtime, , tag] = r
      const hidden = (attr & A_HIDDEN) !== 0
      return {
        path: prefix + name,
        name,
        isDir: (attr & A_DIRECTORY) !== 0,
        size,
        mtime,
        hidden,
        system: hidden && (attr & A_SYSTEM) !== 0,
        isLink: tag === TAG_MOUNT_POINT || tag === TAG_SYMLINK,
        cloud: cloudState(attr, tag)
      }
    })
  }
  return res.entries.map((e) => ({
    path: e.path,
    name: e.name,
    isDir: e.isDir,
    size: e.size,
    mtime: e.mtime,
    hidden: e.hidden,
    system: e.system,
    isLink: e.isLink,
    cloud: e.cloud
  }))
}

export function findDuplicates(req: DupeRequest, wc: WebContents): Promise<DupeResult> {
  const job: DupeJob = {
    root: req.root,
    recursive: req.recursive,
    includeHidden: req.includeHidden,
    minSize: req.minSize,
    skip: skipDirNames(),
    stallMs: listDeadline(),
    mapped: mappedDrives()
  }
  const w = new Worker(workerPath, { workerData: job })
  const tell = (m: DupeReply): void => {
    try {
      w.postMessage(m)
    } catch {
      // (it has ended)
    }
  }
  const done = registerJob(req.id, () => tell({ type: 'cancel' }))
  return new Promise<DupeResult>((resolve, reject) => {
    w.on('message', (m: DupeMessage) => {
      if (m.type === 'list') void itemsOf(m.dir).then((items) => tell({ type: 'listed', seq: m.seq, items }))
      else if (m.type === 'progress') {
        const p: DupeProgress = { id: req.id, phase: m.phase, done: m.done, total: m.total }
        if (!wc.isDestroyed()) wc.send('dupes:progress', p)
      } else if (m.type === 'done') resolve(m.result)
    })
    w.on('error', (err) => reject(new Error(describeError(err))))
    // (in the user's words: it showed "the search ended (1)" — R5)
    w.on('exit', (code) => reject(new Error(t('検索が途中で終わりました（{code}）', { code: String(code) }))))
  }).finally(() => {
    done()
    void w.terminate()
  })
}
