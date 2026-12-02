import type { ConflictInfo, ConflictPolicy, OpProgress, OpRequest } from '@shared/types'
import { t } from '@shared/i18n'
import { archiveBase } from '@shared/archives'
import { api } from './api'
import { inArchive, readOnlyNotice, readOnlyPlace } from './archives'
import { alert, confirm, conflict, infoToast, modal, passwordPrompt, ProgressToast } from './dialog'
import { PACK_EXT, type PackFormat, type PackLevel } from './pack-dialog'
import { baseName, isSamePath, parentOf, uid } from './format'
import { failureText, retryRequest, shownPath } from './opreport'
import { forgetSize, staleSizes } from './dirsize'
import { forgetVisitsUnder } from './frecency'
import { confirmsTrash, settings } from './state'

const toasts = new Map<string, ProgressToast>()
const waiters = new Map<string, (p: OpProgress) => void>()

/** Completed copy / move operations (successful or partial) — for undo and the tray. */
export interface OpCompleted {
  kind: 'copy' | 'move'
  destDir: string
  progress: OpProgress
  /** false for operations that are themselves an undo / redo (must not be journaled again) */
  journal: boolean
}
const completedListeners = new Set<(r: OpCompleted) => void>()
export function onOpCompleted(cb: (r: OpCompleted) => void): () => void {
  completedListeners.add(cb)
  return () => completedListeners.delete(cb)
}

/** Items changed their paths outside a copy / move (renames, and their undo / redo): pins and the tray follow. All
 *  pairs of one operation come together (a rotation 01 → 02 → 03 is one mapping, format.ts `pathMapper`). */
type Pairs = Array<{ from: string; to: string }>
const renameListeners = new Set<(pairs: Pairs) => void>()
export function onRenamed(cb: (pairs: Pairs) => void): void {
  renameListeners.add(cb)
}
export function notifyRenamed(pairs: Pairs): void {
  if (!pairs.length) return
  for (const cb of renameListeners) cb(pairs)
}

/**
 * Files about to be moved or deleted must not be held open (a playing video in the preview locks its file:
 * "使用中"). Called once the user has confirmed, so cancelling a dialog leaves the player alone; `after`
 * tells the holder whether the operation went through.
 */
interface FileHolder {
  release(): void
  /** the operation did not go through: play it again */
  resume(): void
  /** it went through: play it again if its file is still there */
  present(): void
}
let holder: FileHolder = { release: () => undefined, resume: () => undefined, present: () => undefined }
export function setFileHolder(h: FileHolder): void {
  holder = h
}
async function whileReleased<T>(run: () => Promise<T>, ok: (r: T) => boolean): Promise<T> {
  holder.release()
  let r: T | undefined
  try {
    r = await run()
    return r
  } finally {
    // failed: the file is where it was. Done: it may have been another file that went (a drop from Explorer, a delete of
    // the item next to it) — the player comes back when its own file is still there (it stayed an empty player)
    if (r === undefined || !ok(r)) holder.resume()
    else holder.present()
  }
}

api.fs.onProgress((p) => {
  toasts.get(p.id)?.update(p.done, p.total, p.current.includes('\\') ? baseName(p.current) : p.current, p.bytesDone, p.bytesTotal)
  if (p.finished) {
    const toast = toasts.get(p.id)
    if (toast) {
      const failed = (p.failed?.length ?? 0) + (p.errors?.length ?? 0)
      if (p.error) toast.finish(t('エラー: {msg}', { msg: p.error }), true)
      // (nothing was written: the password is asked for next, and it starts over)
      else if (p.needPassword) toast.finish(t('パスワードが必要です'))
      else if (p.cancelled) toast.finish(failed ? t('中止しました（{n} 件失敗）', { n: failed }) : t('中止しました'))
      else if (failed) toast.finish(t('完了（{n} 件失敗）', { n: failed }), true)
      else if (p.verified) toast.finish(t('完了（{n} 件を検証済み）', { n: p.verified }))
      else if (p.verifySkipped) toast.finish(t('完了（ポータブル デバイスのため検証を省略）'))
      else if (p.macJunk) toast.finish(t('完了（Mac 用の付属ファイル {n} 件を除きました）', { n: p.macJunk }))
      else toast.finish(t('完了'), false, true)
    }
    const resolve = waiters.get(p.id)
    forget(p.id)
    resolve?.(p)
  }
})

/** A job is over (finished, or its IPC failed and nothing will ever come for it). */
function forget(id: string): void {
  toasts.delete(id)
  waiters.delete(id)
  // after the finishing touches (undo journal, refresh, the failures dialog) that run once the waiter resolves
  if (!toasts.size && idleWaiters.length) setTimeout(flushIdle, 0)
}

/** The items a job could not handle as they were, with the reason for each (first 12). */
function showNotes(title: string, errors: string[] | undefined): void {
  if (!errors?.length) return
  void alert(title, errors.slice(0, 12).join('\n') + (errors.length > 12 ? '\n' + t('…他 {n} 件', { n: errors.length - 12 }) : ''))
}

const idleWaiters: (() => void)[] = []
function flushIdle(): void {
  if (toasts.size) return
  for (const cb of idleWaiters.splice(0)) cb()
}
/** Run `cb` once no copy / move / archive job is running (now when none is). A reload in the middle of one would
 *  lose its progress, its cancel button and the conflict questions still to come. Returns whether it waits. */
export function whenOpsIdle(cb: () => void): boolean {
  if (!toasts.size) {
    cb()
    return false
  }
  idleWaiters.push(cb)
  return true
}

/** Run a copy / move request with a progress toast; resolves with the final progress message. */
export async function runRequest(req: OpRequest, title: string, journal = true): Promise<OpProgress> {
  // (after a moment, as a delete's: a small copy flashed it before the 元に戻す toast took its place)
  const toast = new ProgressToast(title, () => api.fs.cancel(req.id), 600)
  toasts.set(req.id, toast)
  const done = new Promise<OpProgress>((res) => waiters.set(req.id, res))
  let result: OpProgress
  try {
    await api.fs.run(req)
    result = await done
  } catch (e) {
    // the IPC itself failed: nothing will ever arrive on fs:progress for this id
    forget(req.id)
    toast.finish(t('エラー: {msg}', { msg: (e as Error).message }), true)
    throw e
  }
  // it stopped as a whole (no room at the destination…): the toast alone says that too briefly
  if (result.error) void alert(req.kind === 'copy' ? t('コピーできませんでした') : t('移動できませんでした'), result.error)
  // what failed on the way, and what was left alone: one report at the end, with a retry
  else if (!result.cancelled) void reportOutcome(req, result, journal)
  for (const cb of completedListeners) cb({ kind: req.kind, destDir: req.destDir, progress: result, journal })
  return result
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * The end of a copy / move that did not all go: which items failed and why, what else was left alone (a link), and a
 * retry of the failed ones once their cause is gone (a program closed, room made, the network back) — each sent again
 * to where it was going. Explorer stops at each failure and asks; here the rest goes on, and this comes once.
 */
async function reportOutcome(req: OpRequest, r: OpProgress, journal: boolean): Promise<void> {
  const failed = r.failed ?? []
  const notes = r.errors ?? []
  if (!failed.length && !notes.length) return
  // names under the folder the items came from (one folder: the usual case), else whole paths
  const parents = new Set(req.sources.map((s) => (parentOf(s) ?? '').toLowerCase()))
  const base = parents.size === 1 ? parentOf(req.sources[0]) : null
  // (not for 元に戻す / やり直す's own runs, `journal` off: their step keeps the failed items, and Ctrl+Z / Ctrl+Y tries
  // them again with its own rules — a retry from here went unrecorded, as an overwrite without the bin: R5)
  const retry = journal ? retryRequest(req, failed, uid()) : null
  const n = failed.length
  const v = await modal({
    title: n
      ? req.kind === 'copy'
        ? t('{n} 個の項目をコピーできませんでした', { n: n.toLocaleString() })
        : t('{n} 個の項目を移動できませんでした', { n: n.toLocaleString() })
      : t('一部の項目を処理できませんでした'),
    wide: true,
    body: (c) => {
      if (n) {
        c.append(
          h(
            'p',
            'dialog-text',
            retry
              ? t('ほかの項目は処理しました。原因（使用中のファイル、空き容量、ネットワークなど）を取り除いてから［再試行］を押すと、失敗した項目だけをもう一度処理します。')
              : !journal && failed.some((f) => f.retry)
                ? t('ほかの項目は処理しました。原因（使用中のファイル、空き容量、ネットワークなど）を取り除いてから、もう一度「元に戻す」（Ctrl+Z）か「やり直す」（Ctrl+Y）を押すと、失敗した項目だけをもう一度処理します。')
                : t('ほかの項目は処理しました。次の項目は、そのままでは処理できません。')
          )
        )
        const ul = h('ul', 'dialog-list failure-list')
        for (const f of failed.slice(0, 12)) {
          const li = h('li', 'failure-row')
          li.title = f.src
          li.append(h('span', 'failure-name', shownPath(f.src, base)), h('span', 'failure-reason', f.reason))
          ul.append(li)
        }
        if (n > 12) ul.append(h('li', 'muted', t('…他 {n} 件', { n: n - 12 })))
        c.append(ul)
      }
      if (notes.length) {
        if (n) c.append(h('p', 'dialog-text failure-more', t('そのほか、次の項目はそのままでは処理していません:')))
        const ul = h('ul', 'dialog-list')
        for (const x of notes.slice(0, 8)) ul.append(h('li', '', x))
        if (notes.length > 8) ul.append(h('li', 'muted', t('…他 {n} 件', { n: notes.length - 8 })))
        c.append(ul)
      }
      if (r.verified)
        c.append(
          h(
            'p',
            'dialog-note',
            t('処理したファイルのうち {n} 件は、読み直して元のファイルと一致しました。', { n: r.verified }) +
              (r.verifyCached ? t('（補助プロセスが動いていないため、Windows のキャッシュを通して読みました）') : '')
          )
        )
      // the list for a note or a support request: whole paths, one line each
      const copy = h('button', 'btn-link', t('一覧をコピー'))
      copy.addEventListener('click', () => {
        void api.shell.copyText(failureText(failed, notes)).then(() => (copy.textContent = t('コピーしました')))
      })
      c.append(copy)
    },
    buttons: [...(retry ? [{ label: t('再試行'), value: 'retry', primary: true }] : []), { label: t('閉じる'), value: 'close', primary: !retry }],
    // (it comes when the copy ends, maybe long after it was started: an Enter typed for something else must not retry)
    passive: true
  })
  if (v !== 'retry' || !retry) return
  const title = req.kind === 'copy' ? t('コピーの再試行: {n} 項目', { n: retry.sources.length }) : t('移動の再試行: {n} 項目', { n: retry.sources.length })
  const run = async (): Promise<boolean> => {
    try {
      const again = await runRequest(retry, title, journal)
      return !again.error && !again.cancelled
    } catch {
      return false // (its toast said why)
    }
  }
  await (req.kind === 'move' ? whileReleased(run, (ok) => ok) : run())
}

/** Wait for a main-side job that reports on `fs:progress` (archives) with a toast. */
async function runJob(id: string, title: string, start: () => Promise<void>): Promise<OpProgress> {
  const toast = new ProgressToast(title, () => api.fs.cancel(id))
  toasts.set(id, toast)
  const done = new Promise<OpProgress>((res) => waiters.set(id, res))
  let result: OpProgress
  try {
    await start()
    result = await done
  } catch (e) {
    forget(id)
    toast.finish(t('エラー: {msg}', { msg: (e as Error).message }), true)
    throw e
  }
  // left out, renamed or damaged items: the toast only counts them, the reasons are here
  showNotes(t('次の項目は、そのままでは処理できませんでした'), result.errors)
  // a job that failed outright says so in a dialog too, as a copy or a move does: the toast's 6 seconds passed unseen,
  // and nothing seemed to have happened (a zip into a folder that refuses it, a damaged archive)
  if (result.error && !result.cancelled && !result.needPassword) void alert(t('できませんでした: {title}', { title }), result.error)
  return result
}

const stripExt = (name: string): string => {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(0, i) : name
}

async function uniquePath(dir: string, base: string, ext: string): Promise<string> {
  const at = dir.endsWith('\\') ? dir : dir + '\\' // a drive's root already ends in one ("D:\")
  let cand = `${at}${base}${ext}`
  for (let i = 2; await api.fs.exists(cand); i++) cand = `${at}${base} (${i})${ext}`
  return cand
}

/** The name an archive of `sources` gets by default: one item's own (a folder's whole: "v1.2" stays "v1.2", as Explorer
 *  names it), several items' folder's — or, at a drive's root, its letter ("D:" is no file name). */
export function packBase(sources: string[], dir: string, oneIsDir: boolean): string {
  const folderName = baseName(dir).replace(/:$/, '')
  return sources.length === 1 ? (oneIsDir ? baseName(sources[0]) : stripExt(baseName(sources[0]))) : folderName || 'archive'
}

export interface PackOptions {
  format: PackFormat
  level?: PackLevel
  /** the name without the extension (default: packBase) */
  name?: string
  /** 7z only (kept nowhere) */
  password?: string
  encryptNames?: boolean
}

/**
 * 圧縮: `sources` into an archive in `dir`, never over another file (the next free name). Resolves with its path, or
 * null when it was not made.
 */
export async function compressPaths(sources: string[], dir: string, oneIsDir: boolean, opts: PackOptions): Promise<string | null> {
  if (!sources.length) return null
  const out = await uniquePath(dir, opts.name ?? packBase(sources, dir, oneIsDir), PACK_EXT[opts.format])
  const id = uid()
  try {
    const r = await runJob(id, t('圧縮: {n} 項目 → {name}', { n: sources.length, name: baseName(out) }), () =>
      api.archive.create({ id, sources, out, format: opts.format, level: opts.level, password: opts.password, encryptNames: opts.encryptNames })
    )
    // the main process takes the next free name if this one was taken meanwhile
    return !r.error && !r.cancelled ? (r.results?.[0]?.dest ?? out) : null
  } catch {
    return null
  }
}

/** 圧縮して zip にする: one item → `<name>.zip`, several → `<folder>.zip`. */
export function zipPaths(sources: string[], dir: string, oneIsDir = false): Promise<string | null> {
  return compressPaths(sources, dir, oneIsDir, { format: 'zip' })
}

/**
 * The archive's password, asked for until it opens it (the main process tries it, then keeps it for a while — never
 * this page). False when the user gave up.
 */
export function unlockArchive(file: string): Promise<boolean> {
  return passwordPrompt(
    t('パスワードの入力'),
    t('「{name}」はパスワードで保護されています。', { name: baseName(file) }),
    async (password) => {
      try {
        const r = await api.archive.unlock(file, password)
        return r.ok ? null : 'wrong' in r ? t('パスワードが違います') : r.error
      } catch (e) {
        return (e as Error).message
      }
    },
    // (where it goes: asked whether it is written down somewhere — R4)
    t('パスワードは保存しません。アプリを閉じるか、{min} 分使わないと忘れます。', { min: settings.tuning.passwordMin })
  )
}

/** Before items inside an archive are taken out (opened, copied): the password, when some of them need one and none is
 *  kept. False when it was asked for and not given (nothing goes then). */
export async function ensureArchivePassword(paths: string[]): Promise<boolean> {
  if (!paths.some(inArchive)) return true
  const file = await api.archive.passwordNeeded(paths).catch(() => null)
  return !file || unlockArchive(file)
}

/**
 * 展開: into `destDir\<zip name>\`; an existing folder asks overwrite / keep both / skip. Resolves with the folder
 * and whether it is new (extracting over an existing folder mixes with what was there: not something to undo).
 * A password-protected archive: the main process writes nothing without its password — it is asked for, and the
 * extraction starts over with it.
 */
export async function unzipInto(zip: string, destDir: string): Promise<{ folder: string; fresh: boolean; isDir: boolean } | null> {
  const base = archiveBase(baseName(zip)) // "photos.tar.gz" → photos
  let folder = `${destDir.endsWith('\\') ? destDir : destDir + '\\'}${base}`
  let overwrite = false
  if (await api.fs.exists(folder)) {
    // what each answer does, said: Enter overwrote files in it with no word that they would not go to the recycle bin
    // nor come back with 元に戻す, and スキップ did what キャンセル did. The safe one is the default now
    const c = await modal({
      title: t('同じ名前のフォルダーがあります'),
      body: (b) =>
        b.append(
          h('p', 'dialog-text', t('「{name}」は既にあります。', { name: base })),
          h('p', 'dialog-note', t('［中に展開］は、同じ名前のファイルを置き換えます（置き換えたファイルはごみ箱に入らず、元に戻せません）。'))
        ),
      buttons: [
        { label: t('別の名前で展開'), value: 'rename', primary: true },
        { label: t('中に展開'), value: 'overwrite', danger: true },
        { label: t('キャンセル'), value: 'cancel' }
      ]
    })
    if (c === 'rename') folder = await uniquePath(destDir, base, '')
    else if (c === 'overwrite') overwrite = true
    else return null
  }
  for (let tries = 0; tries < 3; tries++) {
    const id = uid()
    let r: OpProgress
    try {
      r = await runJob(id, t('展開: {name}', { name: baseName(zip) }), () => api.archive.unzip({ id, zip, destDir: folder, overwrite }))
    } catch {
      return null
    }
    if (!r.needPassword) {
      if (r.error || r.cancelled) return null
      // 書庫のスマート展開: one folder (or file) inside — it comes up beside the archive, not in a folder of its name. Only
      // out of a folder made just now (into one that was there, it mixed with what was there)
      if (!overwrite && settings.smartExtract) {
        const up = await api.archive.lift(folder).catch(() => null)
        if (up) return { folder: up.path, fresh: true, isDir: up.isDir }
      }
      return { folder, fresh: !overwrite, isDir: true }
    }
    if (!(await unlockArchive(r.needPassword))) return null
  }
  return null
}

/** Move to the recycle bin without asking (undo of a copy / creation: the bin keeps it recoverable). */
export async function trashSilently(paths: string[]): Promise<boolean> {
  if (!paths.length) return true
  // (a long one says so, as a delete does: undoing a big copy showed nothing until it was through, and the next Ctrl+Z
  // only said the step before was still on its way)
  const done = whileDeleting(deleteLabel(paths, false))
  try {
    return await api.fs.trash(paths) // false: cancelled in Windows' own confirmation, nothing to report
  } catch (e) {
    done()
    await alert(t('削除できませんでした'), (e as Error).message)
    return false
  } finally {
    done()
  }
}

/** 上書きした側をごみ箱へ is on, but `dir` has no recycle bin to keep what is replaced (a USB stick, a share): said
 *  before replacing anything there. A failed question counts as having one (the note is a courtesy, not a gate). */
async function binless(dir: string): Promise<boolean> {
  if (!settings.binReplaced) return false
  return !(await api.fs.hasRecycleBin(dir).catch(() => true))
}

/** Copy or move `sources` into `destDir`, asking about conflicts — unless `given` says what to do with them (フォルダー
 *  の比較 sends the newer items with 新しい方だけ上書き). Resolves when the operation finished. `landed`: told where the
 *  items are now (貼り付け selects them, as Explorer does). */
export async function copyOrMove(
  kind: 'copy' | 'move',
  sources: string[],
  destDir: string,
  given?: ConflictPolicy,
  landed?: (paths: string[]) => void
): Promise<boolean> {
  if (!sources.length) return false
  // an archive shown as a folder takes nothing in; out of one a move is a copy (the archive keeps its items)
  if (readOnlyPlace(destDir)) {
    readOnlyNotice()
    return false
  }
  if (kind === 'move' && sources.some(inArchive)) kind = 'copy'
  // password-protected items among them (or inside the folders among them): the password first
  if (!(await ensureArchivePassword(sources))) return false
  let policy: ConflictPolicy = 'overwrite'
  /** 項目ごとに選ぶ: each source's own answer (parallel to `sources`) */
  let policies: ConflictPolicy[] | undefined
  // copying into the folder the items already live in: make "name (2)" copies, don't ask about overwriting itself
  const intoOwnDir = kind === 'copy' && sources.every((s) => isSamePath(parentOf(s) ?? '', destDir))
  if (intoOwnDir) policy = 'rename'
  else if (given) {
    policy = given
    // フォルダーの比較's 新しい方を反対側へ replaces without a question — where nothing it replaces can be got back, one
    if (given === 'newer') {
      if (!settings.binReplaced) {
        const go = await confirm(
          t('上書きの確認'),
          t('上書きしたファイルをごみ箱に移す設定がオフのため、上書きされる古いファイルは戻せません。続けますか？'),
          t('上書き'),
          true
        )
        if (!go) return false
      } else if (await binless(destDir)) {
        const dest = baseName(destDir) || destDir
        const go = await confirm(t('上書きの確認'), t('{dest} のドライブにはごみ箱がないため、上書きされる古いファイルは戻せません。続けますか？', { dest }), t('上書き'), true)
        if (!go) return false
      }
    }
  } else {
    let conflicts: ConflictInfo[]
    try {
      conflicts = await api.fs.checkConflicts(sources, destDir)
    } catch (e) {
      await alert(t('確認できませんでした'), (e as Error).message)
      return false
    }
    if (conflicts.length) {
      const note = (await binless(destDir)) ? t('このドライブにはごみ箱がないため、上書きした古いファイルは戻せません。') : ''
      const c = await conflict(conflicts, destDir, note)
      if (!c) return false
      policy = c.policy
      const each = c.each
      if (each) policies = sources.map((s) => each.get(baseName(s).toLowerCase()) ?? c.policy)
    }
  }
  const dest = baseName(destDir) || destDir
  const title = kind === 'copy' ? t('コピー: {n} 項目 → {dest}', { n: sources.length, dest }) : t('移動: {n} 項目 → {dest}', { n: sources.length, dest })
  const run = async (): Promise<boolean> => {
    try {
      const result = await runRequest({ id: uid(), kind, sources, destDir, policy, ...(policies ? { policies } : {}), binReplaced: settings.binReplaced, verify: settings.verifyCopies }, title)
      if (landed) landed((result.results ?? []).filter((x) => !x.skipped).map((x) => x.dest))
      return !result.error && !result.cancelled
    } catch {
      return false
    } finally {
      // the folder totals counted before are from before now (a folder not on show — a drop on a folder's row — tells
      // no watcher)
      if (kind === 'move') for (const s of sources) forgetSize(s)
      staleSizes([destDir, ...(kind === 'move' ? sources.map((s) => parentOf(s) ?? s) : [])])
    }
  }
  return kind === 'move' ? whileReleased(run, (ok) => ok) : run()
}

/** The question before the recycle bin. `more`: a line after it (クイックルック says what goes along, and that it asks
 *  once). */
export function askTrash(paths: string[], more = ''): Promise<boolean> {
  const message = paths.length === 1 ? t('「{name}」をごみ箱に移動しますか？', { name: baseName(paths[0]) }) : t('{n} 個の項目をごみ箱に移動しますか？', { n: paths.length.toLocaleString() })
  return confirm(t('ごみ箱に移動'), more ? message + '\n' + more : message, t('ごみ箱へ'))
}
/** The question before deleting for good (always asked). */
export function askRemovePermanent(paths: string[], more = ''): Promise<boolean> {
  const message =
    paths.length === 1
      ? t('「{name}」を完全に削除します。この操作は元に戻せません。', { name: baseName(paths[0]) })
      : t('{n} 個の項目を完全に削除します。この操作は元に戻せません。', { n: paths.length.toLocaleString() })
  return confirm(t('完全に削除'), more ? message + '\n' + more : message, t('完全に削除'), true)
}

/**
 * A delete that takes a while says so: after a moment, a toast with a sweeping bar until it is through (a folder of tens
 * of thousands of files went with nothing on screen, and Delete pressed again did nothing — it looked stuck). No 中止:
 * Windows' operation cannot be stopped from outside. Gone when it ends: the list and the 元に戻す toast tell the rest.
 */
function whileDeleting(label: string): () => void {
  let toast: ProgressToast | null = null
  const timer = window.setTimeout(() => {
    toast = new ProgressToast(label, null)
    toast.busy(t('しばらくお待ちください…'))
  }, 600)
  return () => {
    clearTimeout(timer)
    toast?.dismiss()
  }
}
const deleteLabel = (paths: string[], permanent: boolean): string => {
  const one = paths.length === 1 ? baseName(paths[0]) : null
  if (permanent) return one ? t('「{name}」を完全に削除しています', { name: one }) : t('{n} 個の項目を完全に削除しています', { n: paths.length })
  return one ? t('「{name}」をごみ箱に移動しています', { name: one }) : t('{n} 個の項目をごみ箱に移動しています', { n: paths.length })
}

/** To the recycle bin. `ask`: 設定 → 操作 can switch the question off; クイックルック asks once while it is up. */
export async function trash(paths: string[], ask = confirmsTrash()): Promise<boolean> {
  if (!paths.length) return false
  if (ask && !(await askTrash(paths))) return false
  return whileReleased(async () => {
    const done = whileDeleting(deleteLabel(paths, false))
    try {
      // false: cancelled in Windows' own confirmation (too big for the bin) — no error, and the watcher shows
      // whatever went before the cancel
      return await api.fs.trash(paths)
    } catch (e) {
      done()
      await alert(t('削除できませんでした'), (e as Error).message)
      return false
    } finally {
      done()
      gone(paths)
    }
  }, (ok) => ok)
}

/** Items deleted (some of them, maybe): what was counted for them goes, and the folders they were in count again. */
function gone(paths: string[]): void {
  for (const p of paths) {
    forgetSize(p)
    forgetVisitsUnder(p)
  }
  staleSizes(paths.map((p) => parentOf(p) ?? p))
}

/** Delete for good. `ask` false only when the question was asked already (always asked before this). */
export async function removePermanent(paths: string[], ask = true): Promise<boolean> {
  if (!paths.length) return false
  if (ask && !(await askRemovePermanent(paths))) return false
  return whileReleased(async () => {
    const done = whileDeleting(deleteLabel(paths, true))
    try {
      await api.fs.remove(paths)
      return true
    } catch (e) {
      done()
      await alert(t('削除できませんでした'), (e as Error).message)
      return false
    } finally {
      done()
      gone(paths)
    }
  }, (ok) => ok)
}

/** Rename several items as one step. Names that rotate (a → b while b → a, renumbering 01 → 02 → 03) go through
 *  temporary names first. Resolves with the pairs that went through; throws with those attached on a failure. */
export async function renameAll(pairs: Array<{ from: string; to: string }>): Promise<void> {
  const done: Array<{ from: string; to: string }> = []
  const froms = new Set(pairs.map((p) => p.from.toLowerCase()))
  const rotates = pairs.some((p) => froms.has(p.to.toLowerCase()) && p.to.toLowerCase() !== p.from.toLowerCase())
  // a rotation goes through temporary names: closing the window half-way would leave them — closing asks first
  const busy = rotates ? uid() : null
  if (busy) api.fs.busy(busy, true)
  try {
    if (rotates) {
      const tmp = pairs.map((p) => ({ ...p, via: `${p.from}.__tmp_${uid()}` }))
      const parked: typeof tmp = []
      try {
        for (const p of tmp) {
          await api.fs.rename(p.from, p.via)
          parked.push(p)
        }
      } catch (err) {
        // put back what was parked before giving up
        for (const p of parked.reverse()) await api.fs.rename(p.via, p.from).catch(() => undefined)
        throw err
      }
      for (let i = 0; i < tmp.length; i++) {
        try {
          await api.fs.rename(tmp[i].via, tmp[i].to)
        } catch (err) {
          // back to where it all started. The ones already renamed step back to their temporary names first: their
          // own names may be taken by those (01 → 02 done, 02 failing: 02 is 01 now). Then every temporary name goes
          // back to its own. One that cannot step back stays renamed (and is reported as done)
          const kept: typeof tmp = []
          for (const p of tmp.slice(0, i).reverse()) {
            try {
              await api.fs.rename(p.to, p.via)
            } catch {
              kept.push(p)
            }
          }
          for (const p of tmp) if (!kept.includes(p)) await api.fs.rename(p.via, p.from).catch(() => undefined)
          done.push(...kept)
          throw err
        }
      }
      done.push(...tmp)
    } else {
      for (const p of pairs) {
        await api.fs.rename(p.from, p.to)
        done.push(p)
      }
    }
  } catch (err) {
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), { done })
  } finally {
    if (busy) api.fs.busy(busy, false)
    notifyRenamed(done.map((p) => ({ from: p.from, to: p.to })))
  }
}

// ---- what the clipboard holds, for the list and the command bar (Explorer: cut items are drawn faded until pasted,
// and 貼り付け is off when there is nothing to paste) ----
let cutPaths = new Set<string>()
let clipHasFiles = false
/** a picture or text there instead of files: Ctrl+V makes a file of it (0.14), so 貼り付け is on for it too — the
 *  command bar's button stayed off while Ctrl+V worked */
let clipHasOther = false
const clipListeners = new Set<() => void>()
/** Called when the cut items or "anything to paste" changed: redraw what shows them. */
export function onClipboardState(cb: () => void): void {
  clipListeners.add(cb)
}
function setClip(paths: string[], cut: boolean, other = false): void {
  const next = new Set(cut ? paths.map((p) => p.toLowerCase()) : [])
  const same = next.size === cutPaths.size && [...next].every((p) => cutPaths.has(p)) && clipHasFiles === paths.length > 0 && clipHasOther === other
  cutPaths = next
  clipHasFiles = paths.length > 0
  clipHasOther = other
  if (!same) for (const cb of clipListeners) cb()
}
/** The item is waiting on the clipboard to be moved (cut). */
export function isCut(path: string): boolean {
  return cutPaths.size > 0 && cutPaths.has(path.toLowerCase())
}
/** Items cut and not pasted yet. */
export function hasCut(): boolean {
  return cutPaths.size > 0
}
/** Esc after Ctrl+X: the cut is called off — the clipboard emptied, when it still holds that cut (something copied
 *  since in another program is left alone). */
export async function cancelCut(): Promise<void> {
  try {
    const clip = await api.shell.readFiles()
    const same = clip.cut && clip.paths.length === cutPaths.size && clip.paths.every((p) => cutPaths.has(p.toLowerCase()))
    if (same) await api.shell.clearClipboard()
    setClip(same ? [] : clip.paths, same ? false : clip.cut)
  } catch {
    /* unreadable: leave it */
  }
}
export function canPaste(): boolean {
  return clipHasFiles || clipHasOther
}
/** Look at the clipboard again (the window came back: another program may have put something else there). */
export async function checkClipboard(): Promise<void> {
  try {
    const clip = await api.shell.readFiles()
    const other = clip.paths.length ? false : !!(await api.shell.clipKind().catch(() => null))
    setClip(clip.paths, clip.cut, other)
  } catch {
    /* unreadable: leave it */
  }
}

export async function copyToClipboard(paths: string[], cut: boolean): Promise<void> {
  try {
    await api.shell.copyFiles(paths, cut)
    setClip(paths, cut)
  } catch (e) {
    await alert(t('クリップボードに入れられませんでした'), (e as Error).message)
  }
}

/** `noFiles`: what to do when the clipboard holds no files (a picture or text: the list makes a file of it — F1) */
export async function pasteInto(destDir: string, landed?: (paths: string[]) => void, noFiles?: () => Promise<boolean>): Promise<boolean> {
  if (readOnlyPlace(destDir)) {
    readOnlyNotice()
    return false
  }
  let clip: { paths: string[]; cut: boolean }
  try {
    clip = await api.shell.readFiles()
  } catch (e) {
    await alert(t('クリップボードを読めませんでした'), (e as Error).message)
    return false
  }
  setClip(clip.paths, clip.cut, clip.paths.length ? false : clipHasOther)
  // cut, then pasted back where the items are (a change of mind): nothing to do — as in Explorer, no question. Every
  // item came up in 「同じ名前の項目があります」 with the same size and date on both sides, and the cut was gone after
  if (clip.cut && clip.paths.length && clip.paths.every((p) => isSamePath(parentOf(p) ?? '', destDir))) return false
  if (!clip.paths.length) {
    if (noFiles) return noFiles()
    // (a picture or text copied: nothing happened, and nothing said why — R4)
    infoToast(t('クリップボードに貼り付けられるファイルがありません'), 2500)
    return false
  }
  const ok = await copyOrMove(clip.cut ? 'move' : 'copy', clip.paths, destDir, undefined, landed)
  // a cut is one-shot: the moved files must not be pasted (and fail) a second time
  if (ok && clip.cut) {
    await api.shell.clearClipboard().catch(() => undefined)
    setClip([], false)
  }
  return ok
}
