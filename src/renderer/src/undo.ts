import { t } from '@shared/i18n'
import { api } from './api'
import { alert, confirm } from './dialog'
import { baseName, uid } from './format'
import { onOpCompleted, renameAll, runRequest, trashSilently } from './ops'

/**
 * Undo journal (Ctrl+Z / Ctrl+Y). Entries describe what happened so it can be reversed:
 * moves go back, copies and creations go to the recycle bin, renames are renamed back.
 * The recycle bin itself is not undoable (no restore API), so `trash` never journals.
 */
type Moved = Array<{ from: string; to: string; overwrote: boolean; merged?: boolean }>
export type UndoEntry =
  | { kind: 'move'; items: Moved; label: string }
  | { kind: 'copy'; items: Moved; label: string }
  | { kind: 'rename'; items: Array<{ from: string; to: string }>; label: string }
  | { kind: 'create'; path: string; isDir: boolean; label: string }
  /** a zip made / a folder extracted: undo bins it, redo runs the archiver again (it may land on a new name) */
  | { kind: 'archive'; path: string; isDir: boolean; label: string; again: () => Promise<string | null> }

const LIMIT = 50
const undoStack: UndoEntry[] = []
const redoStack: UndoEntry[] = []
let busy = false

export function pushUndo(e: UndoEntry): void {
  undoStack.push(e)
  if (undoStack.length > LIMIT) undoStack.shift()
  redoStack.length = 0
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
    .map((x) => ({ from: x.src, to: x.dest, overwrote: x.overwrote, ...(x.merged ? { merged: true } : {}) }))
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

async function missingOf(paths: string[]): Promise<Set<string>> {
  const flags = await Promise.all(paths.map((p) => api.fs.exists(p)))
  return new Set(paths.filter((_, i) => !flags[i]))
}

/** Bin something this app created (a new folder / file / zip / extracted folder), asking first when a folder has
 *  content: the user may have put their own files in it since. */
async function binCreated(path: string, isDir: boolean, mustAsk: boolean): Promise<Outcome> {
  if (!(await api.fs.exists(path))) {
    await alert(t('元に戻せませんでした'), t('作成した項目が見つかりません'))
    return 'gone'
  }
  if (isDir && mustAsk) {
    const listing = await api.fs.list(path)
    if (listing.entries.length && !(await confirm(t('フォルダーは空ではありません'), t('{name} の中身ごとごみ箱に移動しますか？', { name: baseName(path) }), t('ごみ箱へ'), true)))
      return 'cancelled'
  }
  return (await trashSilently([path])) ? 'done' : 'cancelled'
}

async function reverse(e: UndoEntry): Promise<Outcome> {
  switch (e.kind) {
    case 'move': {
      // a folder merged into an existing one now also holds what was there before: moving it back would take
      // those along, so it stays
      const merged = e.items.filter((i) => i.merged)
      const missing = await missingOf(e.items.filter((i) => !i.merged).map((i) => i.to))
      const live = e.items.filter((i) => !i.merged && !missing.has(i.to))
      if (!live.length) {
        await alert(t('元に戻せませんでした'), merged.length ? t('既存のフォルダーと統合した移動は元に戻せません') : t('移動したファイルが見つかりません'))
        return 'gone'
      }
      const r = await runRequest(
        { id: uid(), kind: 'move', sources: live.map((i) => i.to), targets: live.map((i) => i.from), destDir: '', policy: 'skip' },
        t('元に戻す: {label}', { label: e.label }),
        false
      )
      if (r.error || r.cancelled) return 'cancelled'
      const notes: string[] = []
      const blocked = r.results?.filter((x) => x.skipped).length ?? 0
      if (blocked) notes.push(t('元の場所に同じ名前の項目があるため {n} 件は戻していません', { n: blocked }))
      const overwrote = e.items.filter((i) => i.overwrote && !i.merged).length
      if (overwrote) notes.push(t('上書きされていた {n} 件の元のファイルは戻せません', { n: overwrote }))
      if (merged.length) notes.push(t('既存のフォルダーと統合した {n} 件は移動先に残しました', { n: merged.length }))
      if (notes.length) void alert(t('元に戻しました'), notes.join('\n'))
      return 'done'
    }
    case 'copy': {
      const fresh = e.items.filter((i) => !i.overwrote).map((i) => i.to)
      const skipped = e.items.length - fresh.length
      const missing = await missingOf(fresh)
      const live = fresh.filter((p) => !missing.has(p))
      if (!live.length && !skipped) {
        await alert(t('元に戻せませんでした'), t('コピーしたファイルが見つかりません'))
        return 'gone'
      }
      if (!(await trashSilently(live))) return 'cancelled'
      if (skipped) void alert(t('元に戻しました'), t('上書きでコピーした {n} 件は元のファイルに戻せないため残しました', { n: skipped }))
      return 'done'
    }
    case 'create':
      return binCreated(e.path, e.isDir, true)
    case 'archive':
      return binCreated(e.path, e.isDir, true)
    case 'rename':
      return renameSteps(
        e.items.map((i) => ({ from: i.to, to: i.from })),
        t('元に戻せませんでした')
      )
  }
}

async function forward(e: UndoEntry): Promise<Outcome> {
  switch (e.kind) {
    case 'move':
    case 'copy': {
      const items = e.items.filter((i) => !i.merged)
      if (!items.length) return 'gone'
      const r = await runRequest(
        { id: uid(), kind: e.kind, sources: items.map((i) => i.from), targets: items.map((i) => i.to), destDir: '', policy: 'skip' },
        t('やり直す: {label}', { label: e.label }),
        false
      )
      return !r.error && !r.cancelled ? 'done' : 'cancelled'
    }
    case 'create': {
      try {
        if (e.isDir) await api.fs.mkdir(e.path)
        else await api.fs.createFile(e.path)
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
      e.path = out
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
