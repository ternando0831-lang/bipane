import { t } from '@shared/i18n'
import { api } from './api'
import { alert, confirm } from './dialog'
import { baseName, isInsideOf, uid } from './format'
import { batchLabelChanges, forgetLabels, setLabel, type LabelColor } from './labels'
import { onOpCompleted, renameAll, runRequest, trashSilently } from './ops'

/**
 * Undo journal (Ctrl+Z / Ctrl+Y). Entries describe what happened so it can be reversed:
 * moves go back, copies and creations go to the recycle bin, renames are renamed back, and what went to the recycle
 * bin comes back out of it (the helper finds each item there by where it came from and when it went, and has Windows
 * restore it — Explorer's Ctrl+Z after a delete).
 */
/** `binned`: the file it replaced went to the recycle bin then (上書きした側をごみ箱へ): the undo brings it back */
type Moved = Array<{ from: string; to: string; overwrote: boolean; merged?: boolean; partial?: boolean; binned?: { since: number; until: number } }>
export type UndoEntry =
  | { kind: 'move'; items: Moved; label: string }
  | { kind: 'copy'; items: Moved; label: string }
  | { kind: 'rename'; items: Array<{ from: string; to: string }>; label: string }
  /** `at` / `size`: when it was made and its size then — a file changed since (edited, saved over) is not binned
   *  without asking */
  | { kind: 'create'; path: string; isDir: boolean; label: string; at?: number; size?: number; template?: string }
  /** a zip made / a folder extracted: undo bins it, redo runs the archiver again (it may land on a new name; `fresh`
   *  false: it went into a folder that was there by then — mixed with its files, it cannot be undone again) */
  | { kind: 'archive'; path: string; isDir: boolean; label: string; again: () => Promise<{ path: string; fresh: boolean } | null> }
  /** sent to the recycle bin between `since` and `until`; `labels`: the カラーラベル they (and what is inside them) had */
  | { kind: 'trash'; paths: string[]; since: number; until?: number; labels: Array<[string, LabelColor]>; label: string }

const LIMIT = 50
const undoStack: UndoEntry[] = []
const redoStack: UndoEntry[] = []
let busy = false

const pushListeners = new Set<(e: UndoEntry) => void>()
/** A step went on the journal (main.ts offers its 元に戻す for a moment). */
export function onUndoPushed(cb: (e: UndoEntry) => void): void {
  pushListeners.add(cb)
}
export function pushUndo(e: UndoEntry): void {
  undoStack.push(e)
  if (undoStack.length > LIMIT) undoStack.shift()
  redoStack.length = 0
  for (const cb of pushListeners) cb(e)
}
/** `e` is what Ctrl+Z would undo now (nothing was done or undone since it went on) */
export function isLatestUndo(e: UndoEntry): boolean {
  return undoStack[undoStack.length - 1] === e
}
export function undoLabel(): string | null {
  return undoStack[undoStack.length - 1]?.label ?? null
}
export function redoLabel(): string | null {
  return redoStack[redoStack.length - 1]?.label ?? null
}

// copy / move operations journal themselves through the completion bus
onOpCompleted((r) => {
  if (!r.journal || r.progress.error || !r.progress.results) return
  const items = r.progress.results
    .filter((x) => !x.skipped)
    .map((x) => ({
      from: x.src,
      to: x.dest,
      overwrote: x.overwrote,
      ...(x.merged ? { merged: true } : {}),
      ...(x.partial ? { partial: true } : {}),
      ...(x.binned ? { binned: x.binned } : {})
    }))
  if (!items.length) return
  const label =
    items.length === 1
      ? r.kind === 'copy'
        ? t('コピー: {name}', { name: baseName(items[0].from) })
        : t('移動: {name}', { name: baseName(items[0].from) })
      : r.kind === 'copy'
        ? t('コピー {n} 件', { n: items.length })
        : t('移動 {n} 件', { n: items.length })
  pushUndo({ kind: r.kind, items, label })
})

/**
 * done: it went through. cancelled: the user said no in a dialog, or nothing could be done yet — the entry goes back
 * on its stack, so the next Ctrl+Z does not skip to an older, unrelated step. gone: the items are not there any
 * more (already reported); the entry is dropped.
 */
type Outcome = 'done' | 'cancelled' | 'gone'

/** Reverse the latest entry. Resolves with the label on success, null when nothing was undone. */
export async function undo(): Promise<string | null> {
  return step(undoStack, redoStack, reverse)
}

export async function redo(): Promise<string | null> {
  return step(redoStack, undoStack, forward)
}

async function step(from: UndoEntry[], to: UndoEntry[], run: (e: UndoEntry) => Promise<Outcome>): Promise<string | null> {
  if (busy) return null
  const e = from.pop()
  if (!e) return null
  busy = true
  try {
    const r = await run(e).catch(async (err: unknown) => {
      await alert(t('処理できませんでした'), (err as Error).message)
      return 'cancelled' as const
    })
    if (r === 'done') {
      to.push(e)
      return e.label
    }
    if (r === 'cancelled') from.push(e)
    return null
  } finally {
    busy = false
  }
}

/** The files a copy / move replaced, back where they were out of the recycle bin (上書きした側をごみ箱へ). Returns what
 *  to tell about those that could not come back, or null. */
async function restoreReplaced(items: Moved): Promise<string | null> {
  const list = items.filter((i) => i.binned)
  if (!list.length) return null
  try {
    const r = await api.fs.restoreTrash(list.map((i) => ({ path: i.to, since: i.binned!.since, until: i.binned!.until })))
    const lost = list.length - r.restored.length
    return lost ? t('上書きされていた元のファイルのうち {n} 件は、ごみ箱から戻せませんでした', { n: lost }) : null
  } catch (err) {
    return (err as Error).message
  }
}

async function missingOf(paths: string[]): Promise<Set<string>> {
  const flags = await Promise.all(paths.map((p) => api.fs.exists(p)))
  return new Set(paths.filter((_, i) => !flags[i]))
}

/** Bin something this app created (a new folder / file / zip / extracted folder), asking first when a folder has
 *  content, or a new file was changed since it was made (`at`): the user may have put their own work in it since. */
async function binCreated(path: string, isDir: boolean, mustAsk: boolean, at?: number, size = 0): Promise<Outcome> {
  const st = await api.fs.stat(path)
  if (!st) {
    await alert(t('元に戻せませんでした'), t('作成した項目が見つかりません'))
    return 'gone'
  }
  if (isDir && mustAsk) {
    const listing = await api.fs.list(path)
    if (listing.entries.length && !(await confirm(t('フォルダーは空ではありません'), t('{name} の中身ごとごみ箱に移動しますか？', { name: baseName(path) }), t('ごみ箱へ'), true)))
      return 'cancelled'
  }
  if (!isDir && at !== undefined && (st.size !== size || st.mtime > at + 2000)) {
    if (!(await confirm(t('ファイルは作成後に変更されています'), t('{name} をごみ箱に移動しますか？', { name: baseName(path) }), t('ごみ箱へ'), true))) return 'cancelled'
  }
  return (await trashSilently([path])) ? 'done' : 'cancelled'
}

/** Undo of a delete: out of the recycle bin, back where they were; their labels come back with them. */
async function restoreTrashed(e: Extract<UndoEntry, { kind: 'trash' }>): Promise<Outcome> {
  let r: Awaited<ReturnType<typeof api.fs.restoreTrash>>
  try {
    r = await api.fs.restoreTrash(e.paths.map((p) => ({ path: p, since: e.since, ...(e.until !== undefined ? { until: e.until } : {}) })))
  } catch (err) {
    // (no helper: it would fail the same way on every Ctrl+Z and hide every step before it)
    await alert(t('元に戻せませんでした'), (err as Error).message)
    return 'gone'
  }
  const notes: string[] = []
  if (r.blocked.length) notes.push(t('元の場所に同じ名前の項目があるため {n} 件は戻していません', { n: r.blocked.length }))
  if (r.missing.length) notes.push(t('ごみ箱に見つからないため {n} 件は戻せません', { n: r.missing.length }))
  if (r.failed?.length) notes.push(t('ごみ箱から戻せなかった項目が {n} 件あります', { n: r.failed.length }))
  if (!r.restored.length) {
    await alert(t('元に戻せませんでした'), notes.join('\n') || t('ごみ箱に見つかりません'))
    return 'gone'
  }
  const back = e.labels.filter(([p]) => r.restored.some((x) => isInsideOf(p, x)))
  // one change for all of them (each setLabel saves and redraws both panes: 300 labels were 300 of those)
  batchLabelChanges(() => {
    for (const [p, color] of back) setLabel([p], color)
  })
  if (notes.length) void alert(t('元に戻しました'), notes.join('\n'))
  // what the redo sends to the bin again
  e.paths = r.restored
  e.labels = back
  return 'done'
}

async function reverse(e: UndoEntry): Promise<Outcome> {
  switch (e.kind) {
    case 'move': {
      // a folder merged into an existing one now also holds what was there before: moving it back would take
      // those along, so it stays. So does one that moved only in part (the rest of it is still at the origin)
      const merged = e.items.filter((i) => i.merged)
      const partial = e.items.filter((i) => i.partial)
      const missing = await missingOf(e.items.filter((i) => !i.merged && !i.partial).map((i) => i.to))
      const live = e.items.filter((i) => !i.merged && !i.partial && !missing.has(i.to))
      if (!live.length) {
        await alert(
          t('元に戻せませんでした'),
          merged.length
            ? t('既存のフォルダーと統合した移動は元に戻せません')
            : partial.length
              ? t('途中までしか移動できなかったフォルダーは元に戻せません')
              : t('移動したファイルが見つかりません')
        )
        return 'gone'
      }
      const r = await runRequest(
        { id: uid(), kind: 'move', sources: live.map((i) => i.to), targets: live.map((i) => i.from), destDir: '', policy: 'skip' },
        t('元に戻す: {label}', { label: e.label }),
        false
      )
      if (r.error || r.cancelled) return 'cancelled'
      const notes: string[] = []
      const blockedPaths = new Set((r.results ?? []).filter((x) => x.skipped).map((x) => x.src.toLowerCase()))
      const blocked = blockedPaths.size
      if (blocked) notes.push(t('元の場所に同じ名前の項目があるため {n} 件は戻していません', { n: blocked }))
      // those stay where they were moved to: the entry (and a redo) is about the rest
      if (blocked) e.items = e.items.filter((i) => i.merged || i.partial || !blockedPaths.has(i.to.toLowerCase()))
      // the files they replaced, back out of the recycle bin into the places they left free
      const lost = await restoreReplaced(live.filter((i) => i.overwrote && i.binned && !blockedPaths.has(i.to.toLowerCase())))
      if (lost) notes.push(lost)
      const overwrote = e.items.filter((i) => i.overwrote && !i.merged && !i.binned).length
      if (overwrote) notes.push(t('上書きされていた {n} 件の元のファイルは戻せません', { n: overwrote }))
      if (merged.length) notes.push(t('既存のフォルダーと統合した {n} 件は移動先に残しました', { n: merged.length }))
      if (partial.length) notes.push(t('途中までしか移動できなかった {n} 件は移動先に残しました', { n: partial.length }))
      if (notes.length) void alert(t('元に戻しました'), notes.join('\n'))
      return 'done'
    }
    case 'copy': {
      // a copy that replaced a file whose old self went to the bin: the copy goes to the bin too, and the old one
      // comes back out of it (found by when it went in — not the copy that just followed it)
      const back = e.items.filter((i) => i.overwrote && i.binned && !i.merged)
      const fresh = e.items.filter((i) => !i.overwrote).map((i) => i.to)
      const skipped = e.items.length - fresh.length - back.length
      const missing = await missingOf([...fresh, ...back.map((i) => i.to)])
      const live = fresh.filter((p) => !missing.has(p))
      const liveBack = back.filter((i) => !missing.has(i.to))
      if (!live.length && !liveBack.length && !skipped) {
        await alert(t('元に戻せませんでした'), t('コピーしたファイルが見つかりません'))
        return 'gone'
      }
      if (!(await trashSilently([...live, ...liveBack.map((i) => i.to)]))) return 'cancelled'
      const notes: string[] = []
      const lost = await restoreReplaced(liveBack)
      if (lost) notes.push(lost)
      if (skipped) notes.push(t('上書きでコピーした {n} 件は元のファイルに戻せないため残しました', { n: skipped }))
      if (notes.length) void alert(t('元に戻しました'), notes.join('\n'))
      return 'done'
    }
    case 'create':
      return binCreated(e.path, e.isDir, true, e.at, e.size)
    case 'archive':
      return binCreated(e.path, e.isDir, true)
    case 'trash':
      return restoreTrashed(e)
    case 'rename': {
      const back = e.items.map((i) => ({ from: i.to, to: i.from }))
      const stale = await renameStale(back)
      if (stale) {
        await alert(t('元に戻せませんでした'), stale)
        return 'gone'
      }
      return renameSteps(back, t('元に戻せませんでした'))
    }
  }
}

/**
 * Why these renames can no longer be done at all (null when they can): the items are gone, or another item has taken
 * a name meanwhile. Such an entry is dropped — kept, it would fail the same way on every Ctrl+Z and hide every step
 * before it. (A file in use is a reason to try again later, not this.)
 */
async function renameStale(pairs: Array<{ from: string; to: string }>): Promise<string | null> {
  const froms = new Set(pairs.map((p) => p.from.toLowerCase()))
  const missing = await missingOf(pairs.map((p) => p.from))
  if (missing.size === pairs.length) return t('名前を変更した項目が見つかりません')
  // one of them gone (deleted, or renamed elsewhere): the rest cannot be put back as a whole either — in a chain
  // (01→02→03) the names depend on each other — and trying again would fail the same way every time
  if (missing.size) return t('名前を変更した項目のうち {n} 件が見つかりません', { n: missing.size })
  for (const p of pairs) {
    if (froms.has(p.to.toLowerCase()) || p.to.toLowerCase() === p.from.toLowerCase()) continue // part of a rotation
    if (await api.fs.exists(p.to)) return t('「{name}」という名前は別の項目が使っています', { name: baseName(p.to) })
  }
  return null
}

async function forward(e: UndoEntry): Promise<Outcome> {
  switch (e.kind) {
    case 'move':
    case 'copy': {
      const items = e.items.filter((i) => !i.merged && !i.partial)
      if (!items.length) return 'gone'
      const r = await runRequest(
        { id: uid(), kind: e.kind, sources: items.map((i) => i.from), targets: items.map((i) => i.to), destDir: '', policy: 'skip' },
        t('やり直す: {label}', { label: e.label }),
        false
      )
      if (r.error || r.cancelled) return 'cancelled'
      // something of that name was there by now and was left alone: it is not this app's, and the next undo must
      // not bin (or move away) what the redo did not put there
      const skipped = new Set((r.results ?? []).filter((x) => x.skipped).map((x) => x.src.toLowerCase()))
      if (skipped.size) {
        e.items = e.items.filter((i) => i.merged || i.partial || !skipped.has(i.from.toLowerCase()))
        void alert(t('やり直しました'), t('同じ名前の項目が既にあるため {n} 件はやり直していません', { n: skipped.size }))
      }
      return e.items.some((i) => !i.merged && !i.partial) ? 'done' : 'gone'
    }
    case 'trash': {
      const live = (await Promise.all(e.paths.map(async (p) => ((await api.fs.exists(p)) ? p : null)))).filter((p): p is string => !!p)
      if (!live.length) return 'gone'
      const since = Date.now()
      if (!(await trashSilently(live))) return 'cancelled'
      forgetLabels(live)
      e.paths = live
      e.since = since
      e.until = Date.now()
      return 'done'
    }
    case 'create': {
      try {
        if (e.isDir) await api.fs.mkdir(e.path)
        else if (e.template) await api.fs.createFromTemplate(e.template, e.path)
        else await api.fs.createFile(e.path)
        if (!e.isDir) {
          e.at = Date.now()
          e.size = (await api.fs.stat(e.path))?.size ?? 0
        }
        return 'done'
      } catch (err) {
        await alert(t('やり直せませんでした'), (err as Error).message)
        return 'gone'
      }
    }
    case 'archive': {
      // an empty file / folder under the archive's name would look like the real thing: run the archiver again
      const out = await e.again()
      if (!out) return 'cancelled'
      if (!out.fresh) return 'gone' // done, but into what was there: binning it would take those files along
      e.path = out.path
      return 'done'
    }
    case 'rename':
      return renameSteps(e.items, t('やり直せませんでした'))
  }
}

async function renameSteps(pairs: Array<{ from: string; to: string }>, failTitle: string): Promise<Outcome> {
  try {
    await renameAll(pairs)
    return 'done'
  } catch (err) {
    const done = (err as { done?: unknown[] }).done?.length ?? 0
    await alert(failTitle, (done ? t('{done} / {total} 件まで完了\n', { done, total: pairs.length }) : '') + (err as Error).message)
    // nothing moved: the same step can be tried again later; half done: the entry no longer describes the files
    return done ? 'gone' : 'cancelled'
  }
}
