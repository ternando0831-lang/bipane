import { t } from '@shared/i18n'
import { isMtpPath } from '@shared/mtp'
import type { StatInfo } from '@shared/types'
import { api } from './api'
import { alert, confirm } from './dialog'
import { baseName, parentOf, pathKey, topAmong, uid } from './format'
import type { StepState } from './journal'
import { batchLabelChanges, forgetLabels, LABEL_NAME, labelOf, labelsUnder, setLabel, type LabelColor } from './labels'
import { listFolder } from './listfolder'
import { compressPaths, onOpCompleted, removePermanent, renameAll, runRequest, trashSilently, unzipInto } from './ops'
import { askNewPassword, PACK_EXT, type PackFormat, type PackLevel } from './pack-dialog'
import { settings } from './state'
import { tune } from './tune'

/**
 * Undo journal (Ctrl+Z / Ctrl+Y). Entries describe what happened so it can be reversed:
 * moves go back, copies and creations go to the recycle bin, renames are renamed back, and what went to the recycle
 * bin comes back out of it (the helper finds each item there by where it came from and when it went, and has Windows
 * restore it — Explorer's Ctrl+Z after a delete). Every entry is plain data: 操作の履歴 (journal.ts) keeps it across
 * sessions, and its panel undoes one from there.
 */
/** `binned`: the file it replaced went to the recycle bin then (上書きした側をごみ箱へ): the undo brings it back.
 *  `after`: what arrived, as it was when the operation ended (the undo of a copy asks before binning what changed) */
type Moved = Array<{
  from: string
  to: string
  overwrote: boolean
  merged?: boolean
  partial?: boolean
  binned?: { since: number; until: number }
  after?: { size: number; mtime: number }
}>
/** how to make an archive / extract it again (a redo): the archiver runs again (it may land on a new name). `zip` is
 *  圧縮して zip にする (and what journals before v0.9.0 hold); `pack` その他の形式で圧縮 — `locked`: it had a password, which
 *  is kept nowhere: the redo asks for one again */
export type ArchiveRedo =
  | { op: 'zip'; sources: string[]; dir: string; oneIsDir: boolean }
  | { op: 'pack'; sources: string[]; dir: string; oneIsDir: boolean; format: PackFormat; level: PackLevel; name?: string; locked?: boolean; encryptNames?: boolean }
  | { op: 'unzip'; zip: string; destDir: string }
/** every entry: its own id, when it was done, and what it is called in menus and toasts */
type Common = { id: string; at: number; label: string }
export type UndoEntry = Common &
  (
    | /** `verified`: files that were read back and matched (コピーの検証), said in the 元に戻す toast */
    { kind: 'move'; items: Moved; verified?: number; verifySkipped?: boolean; stopped?: boolean }
    | { kind: 'copy'; items: Moved; verified?: number; verifySkipped?: boolean; stopped?: boolean }
    | { kind: 'rename'; items: Array<{ from: string; to: string }> }
    /** `made` / `size`: when it was made and its size then — a file changed since (edited, saved over) is not binned
     *  without asking */
    | { kind: 'create'; path: string; isDir: boolean; made?: number; size?: number; template?: string }
    /** a zip made / a folder extracted: undo bins it, redo runs the archiver again (`fresh` false: it went into a folder
     *  that was there by then — mixed with its files, it cannot be undone again) */
    | { kind: 'archive'; path: string; isDir: boolean; redo: ArchiveRedo }
    /** sent to the recycle bin between `since` and `until`; `labels`: the カラーラベル they (and what is inside them) had */
    | { kind: 'trash'; paths: string[]; since: number; until?: number; labels: Array<[string, LabelColor]> }
    /** pictures given a quarter turn (F4, 0.14): undone by the turn back */
    | { kind: 'rotate'; paths: string[]; cw: boolean }
    /** pictures converted (画像を変換, F4): the copies made — binned by the undo, made again by the redo. One step for
     *  them all (one per picture filled the undo list, and pushed out what came before) */
    | { kind: 'convert'; items: Array<{ from: string; to: string; made: number; size: number }>; format: 'jpeg' | 'png'; max: number; quality: number }
    /** カラーラベル put on or taken off: each item with the color it had before (Ctrl+Z after a label put on by mistake
     *  undid the delete before it instead) */
    | { kind: 'label'; items: Array<[string, LabelColor | null]>; color: LabelColor | null }
  )
/** An entry as a step makes it: the id and the time are given when it goes on. */
export type NewUndo = UndoEntry extends infer E ? (E extends unknown ? Omit<E, 'id' | 'at'> : never) : never

const undoStack: UndoEntry[] = []
const redoStack: UndoEntry[] = []
let busy = false
/** steps put on so far: a step that took long (an undo moving many files) sees what was done meanwhile */
let pushed = 0

const pushListeners = new Set<(e: UndoEntry) => void>()
/** A step went on the journal (main.ts offers its 元に戻す for a moment, and 操作の履歴 keeps it). */
export function onUndoPushed(cb: (e: UndoEntry) => void): void {
  pushListeners.add(cb)
}
const stepListeners = new Set<(e: UndoEntry, state: StepState) => void>()
/** A step was undone, done again, or found gone (its items are not there any more): 操作の履歴 follows. */
export function onUndoStepped(cb: (e: UndoEntry, state: StepState) => void): void {
  stepListeners.add(cb)
}
function stepped(e: UndoEntry, state: StepState): void {
  for (const cb of stepListeners) cb(e, state)
}

export function pushUndo(fresh: NewUndo): UndoEntry {
  const e = { ...fresh, id: uid(), at: Date.now() } as UndoEntry
  undoStack.push(e)
  // (高度な設定 → Ctrl+Z で戻せる回数)
  while (undoStack.length > tune.undoMax) undoStack.shift()
  redoStack.length = 0
  pushed++
  for (const cb of pushListeners) cb(e)
  return e
}
/** `e` is what Ctrl+Z would undo now (nothing was done or undone since it went on) */
export function isLatestUndo(e: UndoEntry): boolean {
  return undoStack[undoStack.length - 1] === e
}
export function undoLabel(): string | null {
  return undoStack[undoStack.length - 1]?.label ?? null
}
/** a step is being undone or done again right now (the next Ctrl+Z waits for nothing: it is not taken) */
export function undoBusy(): boolean {
  return busy
}
export function redoLabel(): string | null {
  return redoStack[redoStack.length - 1]?.label ?? null
}
/** This session's entry of that id, while Ctrl+Z still has it (whole: the journal may keep a big one only in part). */
export function liveEntry(id: string): UndoEntry | null {
  return undoStack.find((e) => e.id === id) ?? null
}

/**
 * Items put back out of the recycle bin by hand (the recycle bin page, 「このフォルダーで削除した項目」): the deletes on
 * Ctrl+Z's stack no longer have them to bring back — a step left with none leaves it. Only the journal knew: the next
 * Ctrl+Z went for them, said they were not in the bin, and the press was spent (R5). `deleted`: the bin's record.
 */
export function forgetPutBack(items: ReadonlyArray<{ path: string; deleted: number }>): void {
  for (let i = undoStack.length - 1; i >= 0; i--) {
    const e = undoStack[i]
    if (e.kind !== 'trash') continue
    const gone = new Set(items.filter((x) => x.deleted >= e.since - 2000 && x.deleted <= (e.until ?? e.since) + 2000).map((x) => pathKey(x.path)))
    if (!gone.size) continue
    const left = e.paths.filter((p) => !gone.has(pathKey(p)))
    if (left.length === e.paths.length) continue
    if (left.length) {
      e.paths = left
      e.labels = e.labels.filter(([p]) => !topAmong(p, gone))
    } else undoStack.splice(i, 1)
  }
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
      ...(x.binned ? { binned: x.binned } : {}),
      ...(x.after ? { after: x.after } : {})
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
  // (`stopped`: 中止 pressed part-way — the 元に戻す toast says so, not "コピーしました" as if it had gone through)
  pushUndo({
    kind: r.kind,
    items,
    label,
    ...(r.progress.verified ? { verified: r.progress.verified } : {}),
    ...(r.progress.verifySkipped ? { verifySkipped: true } : {}),
    ...(r.progress.cancelled ? { stopped: true } : {})
  })
})

/**
 * done: it went through. cancelled: the user said no in a dialog, or nothing could be done yet — the entry goes back
 * on its stack, so the next Ctrl+Z does not skip to an older, unrelated step. gone: the items are not there any
 * more (already reported); the entry is dropped.
 */
export type Outcome = 'done' | 'cancelled' | 'gone'

/** Reverse the latest entry. Resolves with the label on success, null when nothing was undone. */
export async function undo(): Promise<string | null> {
  const e = undoStack[undoStack.length - 1]
  const done = (await step(undoStack, redoStack, reverse, 'undone')) === 'done'
  landed = done && e ? landedBy(e, true) : []
  return done ? (e?.label ?? null) : null
}

export async function redo(): Promise<string | null> {
  const e = redoStack[redoStack.length - 1]
  const done = (await step(redoStack, undoStack, forward, 'done')) === 'done'
  landed = done && e ? landedBy(e, false) : []
  return done ? (e?.label ?? null) : null
}
let landed: string[] = []
/** The items the last Ctrl+Z / Ctrl+Y left in place (what came back, or was made again): the list selects them, as
 *  Explorer does — what came back was there unselected among the rest (R5). Empty when the step removed what it did */
export function steppedPaths(): string[] {
  return landed
}
function landedBy(e: UndoEntry, undone: boolean): string[] {
  switch (e.kind) {
    case 'move':
    case 'rename':
      return e.items.map((i) => (undone ? i.from : i.to))
    case 'copy':
      return undone ? [] : e.items.map((i) => i.to)
    case 'create':
    case 'archive':
      return undone ? [] : [e.path]
    case 'trash':
      return undone ? e.paths : []
    case 'rotate':
      return e.paths
    case 'convert':
      return e.items.map((i) => (undone ? i.from : i.to))
    case 'label':
      return e.items.map(([p]) => p)
  }
}

/** null: another step is running, or there is none to take */
async function step(from: UndoEntry[], to: UndoEntry[], run: (e: UndoEntry) => Promise<Outcome>, doneState: StepState): Promise<Outcome | null> {
  if (busy) return null
  const e = from.pop()
  if (!e) return null
  busy = true
  const before = pushed
  try {
    const r = await run(e).catch(async (err: unknown) => {
      await alert(t('処理できませんでした'), (err as Error).message)
      return 'cancelled' as const
    })
    // steps done while this one ran (a long undo, and a copy made meanwhile): they cleared the redos, and they are
    // newer than this one — it goes under them on the undo stack, and not back among the redos
    const since = pushed - before
    const put = (stack: UndoEntry[]): void => {
      if (stack === redoStack && since) return
      if (stack === undoStack && since) stack.splice(Math.max(0, stack.length - since), 0, e)
      else stack.push(e)
    }
    if (r === 'done') {
      put(to)
      stepped(e, doneState)
    } else if (r === 'cancelled') put(from)
    else stepped(e, 'gone')
    return r
  } finally {
    busy = false
  }
}

/**
 * 操作の履歴: undo one step from the list — one of this session's (the latest is Ctrl+Z's own; another one leaves the
 * stack out of turn), or an earlier session's as it was kept (`kept`). Resolves with what happened; null when another
 * step is running. Whether later steps touched the same items is the panel's question, asked before this.
 */
export async function undoStep(id: string, kept: UndoEntry | null): Promise<Outcome | null> {
  if (busy) return null
  const at = undoStack.findIndex((e) => e.id === id)
  if (at >= 0 && at === undoStack.length - 1) return step(undoStack, redoStack, reverse, 'undone')
  const e = at >= 0 ? undoStack[at] : kept
  if (!e) return null
  busy = true
  try {
    const r = await reverse(e).catch(async (err: unknown) => {
      await alert(t('処理できませんでした'), (err as Error).message)
      return 'cancelled' as const
    })
    if (r !== 'cancelled') {
      // out of turn: it leaves the stack (a redo of it would come after steps it did not come before)
      const i = undoStack.indexOf(e)
      if (i >= 0) undoStack.splice(i, 1)
      stepped(e, r === 'done' ? 'undone' : 'gone')
    }
    return r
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

/** A file whose size or date moved on from what arrived, or a folder that had items added, removed or renamed at its
 *  top since (its date moves then). FAT keeps dates to 2 seconds. */
function changedSince(st: StatInfo, after: { size: number; mtime: number }): boolean {
  return st.mtime > after.mtime + 2000 || (!st.isDir && st.size !== after.size)
}

/** Bin something this app created (a new folder / file / zip / extracted folder), asking first when a folder has
 *  content, or a new file was changed since it was made (`made`): the user may have put their own work in it since. */
async function binCreated(path: string, isDir: boolean, mustAsk: boolean, made?: number, size = 0): Promise<Outcome> {
  const st = await api.fs.stat(path)
  if (!st) {
    await alert(t('元に戻せませんでした'), t('作成した項目が見つかりません'))
    return 'gone'
  }
  const mtp = isMtpPath(path)
  if (isDir && mustAsk) {
    const listing = await listFolder(path)
    if (listing.entries.length) {
      const msg = mtp
        ? t('{name} の中身ごと完全に削除しますか？この操作は元に戻せません。', { name: baseName(path) })
        : t('{name} の中身ごとごみ箱に移動しますか？', { name: baseName(path) })
      if (!(await confirm(t('フォルダーは空ではありません'), msg, mtp ? t('完全に削除') : t('ごみ箱へ'), true))) return 'cancelled'
    }
  }
  if (!isDir && made !== undefined && (st.size !== size || st.mtime > made + 2000)) {
    const msg = mtp
      ? t('{name} を完全に削除しますか？この操作は元に戻せません。', { name: baseName(path) })
      : t('{name} をごみ箱に移動しますか？', { name: baseName(path) })
    if (!(await confirm(t('ファイルは作成後に変更されています'), msg, mtp ? t('完全に削除') : t('ごみ箱へ'), true))) return 'cancelled'
  }
  return (mtp ? await removePermanent([path], false) : await trashSilently([path])) ? 'done' : 'cancelled'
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
  // (each label by its folders, not against every item that came back: 4,000 labelled photos took 2 s — R5)
  const restored = new Set(r.restored.map(pathKey))
  const back = e.labels.filter(([p]) => !!topAmong(p, restored))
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
      const found = e.items.filter((i) => !i.merged && !i.partial && !missing.has(i.to))
      // the folder it came from is gone (deleted since, Shift+Delete leaves no step): it would fail the same way at every
      // Ctrl+Z and keep the steps before it out of reach — left where it went, and said (R5)
      const homeless = await missingOf([...new Set(found.map((i) => parentOf(i.from)).filter((d): d is string => !!d))])
      const live = found.filter((i) => !homeless.has(parentOf(i.from) ?? ''))
      const noHome = found.length - live.length
      if (noHome) e.items = e.items.filter((i) => !found.includes(i) || live.includes(i))
      if (!live.length && noHome) {
        await alert(t('元に戻せませんでした'), t('移動元のフォルダーがありません'))
        return 'gone'
      }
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
        { id: uid(), kind: 'move', sources: live.map((i) => i.to), targets: live.map((i) => i.from), destDir: '', policy: 'skip', verify: settings.verifyCopies },
        t('元に戻す（{label}）', { label: e.label }),
        false
      )
      // stopped part-way (中止) or failed as a whole after some came back: those are dealt with as below — the files they
      // replaced back out of the bin, the step left with the rest. Returned at once, they stayed in the bin, and the next
      // Ctrl+Z took what had come back as never moved (R5)
      if ((r.error || r.cancelled) && !r.results?.length) return 'cancelled'
      const results = r.results ?? []
      const blockedPaths = new Set(results.filter((x) => x.skipped).map((x) => x.src.toLowerCase()))
      const backPaths = new Set(results.filter((x) => !x.skipped).map((x) => x.src.toLowerCase()))
      // neither back nor left alone: it failed (in use, no access — the report at the end says which and why)
      const failed = live.filter((i) => !blockedPaths.has(i.to.toLowerCase()) && !backPaths.has(i.to.toLowerCase()))
      const notes: string[] = []
      if (noHome) notes.push(t('移動元のフォルダーが無くなったため {n} 件は移動先に残しました', { n: noHome }))
      const blocked = blockedPaths.size
      if (blocked) notes.push(t('元の場所に同じ名前の項目があるため {n} 件は戻していません', { n: blocked }))
      // those stay where they were moved to: the entry (and a redo) is about the rest
      if (blocked) e.items = e.items.filter((i) => i.merged || i.partial || !blockedPaths.has(i.to.toLowerCase()))
      if (!backPaths.size) {
        // nothing came back. Failed (in use…): the step stays on the stack — the next Ctrl+Z tries it again, not an
        // older, unrelated step. Every name taken at the origin: nothing left to undo
        if (notes.length) void alert(t('元に戻せませんでした'), notes.join('\n'))
        return failed.length || r.cancelled ? 'cancelled' : 'gone'
      }
      // the files they replaced, back out of the recycle bin into the places they left free (only where an item came
      // back: one still at its destination holds that place)
      const lost = await restoreReplaced(live.filter((i) => i.overwrote && i.binned && backPaths.has(i.to.toLowerCase())))
      if (lost) notes.push(lost)
      const overwrote = e.items.filter((i) => i.overwrote && !i.merged && !i.binned && backPaths.has(i.to.toLowerCase())).length
      if (overwrote) notes.push(t('上書きされていた {n} 件の元のファイルは戻せません', { n: overwrote }))
      if (merged.length) notes.push(t('既存のフォルダーと統合した {n} 件は移動先に残しました', { n: merged.length }))
      if (partial.length) notes.push(t('途中までしか移動できなかった {n} 件は移動先に残しました', { n: partial.length }))
      if (failed.length) {
        // part came back: the step stays on the stack with what is still to undo (the report said why those failed)
        e.items = e.items.filter((i) => i.merged || i.partial || failed.includes(i))
        if (notes.length) void alert(t('一部を元に戻しました'), notes.join('\n'))
        return 'cancelled'
      }
      if (notes.length) void alert(t('元に戻しました'), notes.join('\n'))
      return 'done'
    }
    case 'copy': {
      // a copy that replaced a file whose old self went to the bin: the copy goes to the bin too, and the old one
      // comes back out of it (found by when it went in — not the copy that just followed it)
      const back = e.items.filter((i) => i.overwrote && i.binned && !i.merged)
      const fresh = e.items.filter((i) => !i.overwrote)
      const skipped = e.items.length - fresh.length - back.length
      const stats = await Promise.all([...fresh, ...back].map((i) => api.fs.stat(i.to)))
      const found = [...fresh, ...back].map((i, k) => ({ i, st: stats[k] })).filter((x): x is { i: (typeof fresh)[number]; st: StatInfo } => !!x.st)
      const live = found.filter((x) => !x.i.overwrote)
      const liveBack = found.filter((x) => x.i.overwrote)
      if (!live.length && !liveBack.length && !skipped) {
        await alert(t('元に戻せませんでした'), t('コピーしたファイルが見つかりません'))
        return 'gone'
      }
      // changed since it arrived (edited, saved over, things put in it): asked first — undoing yesterday's copy must not
      // take the work done in it since along to the bin
      const targets = [...live, ...liveBack].map((x) => x.i.to)
      const mtpTargets = targets.filter(isMtpPath)
      const localTargets = targets.filter((p) => !isMtpPath(p))
      const changed = found.filter((x) => x.i.after && changedSince(x.st, x.i.after))
      if (changed.length) {
        const anyMtp = changed.some((x) => isMtpPath(x.i.to))
        const body = anyMtp
          ? changed.length === 1
            ? t('{name} はコピーした後に変更されています。完全に削除しますか？この操作は元に戻せません。', { name: baseName(changed[0].i.to) })
            : t('{n} 個の項目はコピーした後に変更されています。完全に削除しますか？この操作は元に戻せません。', { n: changed.length })
          : changed.length === 1
            ? t('{name} はコピーした後に変更されています。ごみ箱に移動しますか？', { name: baseName(changed[0].i.to) })
            : t('{n} 個の項目はコピーした後に変更されています。ごみ箱に移動しますか？', { n: changed.length })
        if (!(await confirm(t('コピーの後に変更されています'), body, anyMtp ? t('完全に削除') : t('ごみ箱へ'), true))) return 'cancelled'
      } else if (mtpTargets.length) {
        const body =
          mtpTargets.length === 1
            ? t('{name} をデバイスから完全に削除しますか？この操作は元に戻せません。', { name: baseName(mtpTargets[0]) })
            : t('{n} 個の項目をデバイスから完全に削除しますか？この操作は元に戻せません。', { n: mtpTargets.length })
        if (!(await confirm(t('完全に削除しますか？'), body, t('完全に削除'), true))) return 'cancelled'
      }
      if (localTargets.length && !(await trashSilently(localTargets))) return 'cancelled'
      if (mtpTargets.length && !(await removePermanent(mtpTargets, false))) return 'cancelled'
      const notes: string[] = []
      const lost = await restoreReplaced(liveBack.map((x) => x.i))
      if (lost) notes.push(lost)
      if (skipped) notes.push(t('上書きでコピーした {n} 件は元のファイルに戻せないため残しました', { n: skipped }))
      if (notes.length) void alert(t('元に戻しました'), notes.join('\n'))
      return 'done'
    }
    case 'create':
      return binCreated(e.path, e.isDir, true, e.made, e.size)
    case 'archive':
      return binCreated(e.path, e.isDir, true)
    case 'trash':
      return restoreTrashed(e)
    case 'rotate':
      return turnPictures(e, !e.cw, t('元に戻せませんでした'))
    case 'convert':
      return binConverted(e)
    case 'label':
      batchLabelChanges(() => {
        for (const [p, c] of e.items) setLabel([p], c)
      })
      return 'done'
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
      // the files the step replaced came back out of the recycle bin with its undo: they go back in first, as the step
      // sent them (and the next undo brings them out again) — else the redo found them there and left the item out
      const back = items.filter((i) => i.overwrote && i.binned)
      const there = await Promise.all(back.map((i) => api.fs.exists(i.to)))
      const toBin = back.filter((_, k) => there[k])
      let window: { since: number; until: number } | null = null
      if (toBin.length) {
        const since = Date.now()
        if (!(await trashSilently(toBin.map((i) => i.to)))) return 'cancelled'
        window = { since, until: Date.now() }
      }
      const r = await runRequest(
        { id: uid(), kind: e.kind, sources: items.map((i) => i.from), targets: items.map((i) => i.to), destDir: '', policy: 'skip', verify: settings.verifyCopies },
        t('やり直す（{label}）', { label: e.label }),
        false
      )
      const results = r.results ?? []
      // something of that name was there by now and was left alone: it is not this app's, and the next undo must
      // not bin (or move away) what the redo did not put there
      const skipped = new Set(results.filter((x) => x.skipped).map((x) => x.src.toLowerCase()))
      const redone = new Set(results.filter((x) => !x.skipped).map((x) => x.src.toLowerCase()))
      // a file binned again just now whose item did not come (failed, stopped): back to its place out of the bin
      const unbin = window ? toBin.filter((i) => !redone.has(i.from.toLowerCase())) : []
      if (unbin.length && window) await api.fs.restoreTrash(unbin.map((i) => ({ path: i.to, since: window!.since, until: window!.until }))).catch(() => undefined)
      // stopped part-way: what was done again is the step now (the next Ctrl+Z takes back just that); the rest stays
      // undone. Left as it was, the step was redone over again — the next one binned the copies made here, taking them
      // for the files they had replaced (R5)
      if ((r.error || r.cancelled) && !redone.size) return 'cancelled'
      if (!redone.size) {
        // nothing done again. Failed (in use…, the report said why): it stays to be redone later. Every name taken: gone
        if (skipped.size) void alert(t('やり直せませんでした'), t('同じ名前の項目が既にあるため {n} 件はやり直していません', { n: skipped.size }))
        return items.some((i) => !skipped.has(i.from.toLowerCase())) ? 'cancelled' : 'gone'
      }
      // the step is about what was done again: the next undo moves back (or bins) only what this redo put there
      e.items = e.items.filter((i) => i.merged || i.partial || redone.has(i.from.toLowerCase()))
      if (skipped.size) void alert(t('やり直しました'), t('同じ名前の項目が既にあるため {n} 件はやり直していません', { n: skipped.size }))
      // what arrived this time (the undo's question about changes compares with this), and when the file it replaced
      // went to the bin again
      const after = new Map(results.filter((x) => !x.skipped && x.after).map((x) => [x.dest.toLowerCase(), x.after!]))
      for (const i of e.items) {
        const a = after.get(i.to.toLowerCase())
        if (a) i.after = a
        if (window && toBin.includes(i)) i.binned = window
        else if (back.includes(i)) {
          // what it replaced the first time was gone from there by now: this time it replaced nothing
          i.overwrote = false
          delete i.binned
        }
      }
      return 'done'
    }
    case 'trash': {
      const live = (await Promise.all(e.paths.map(async (p) => ((await api.fs.exists(p)) ? p : null)))).filter((p): p is string => !!p)
      if (!live.length) return 'gone'
      // the labels they have now (changed since the undo, maybe): the next undo brings these back with them
      const labels = labelsUnder(live)
      const since = Date.now()
      await trashSilently(live)
      const until = Date.now()
      // declined, or stopped part-way in Windows' own question: what did go is in the bin, and is what the step is about
      const still = await Promise.all(live.map((p) => api.fs.exists(p)))
      const gone = live.filter((_, k) => !still[k])
      if (!gone.length) return 'cancelled'
      forgetLabels(gone)
      e.paths = gone
      e.since = since
      e.until = until
      const goneKeys = new Set(gone.map(pathKey))
      e.labels = labels.filter(([p]) => !!topAmong(p, goneKeys))
      return 'done'
    }
    case 'create': {
      try {
        if (e.isDir) await api.fs.mkdir(e.path)
        else if (e.template) await api.fs.createFromTemplate(e.template, e.path)
        else await api.fs.createFile(e.path)
        if (!e.isDir) {
          e.made = Date.now()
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
      const r = e.redo
      let out: { path: string; fresh: boolean; isDir?: boolean } | null
      if (r.op === 'unzip') out = await unzipInto(r.zip, r.destDir).then((x) => (x ? { path: x.folder, fresh: x.fresh, isDir: x.isDir } : null))
      else {
        const pack = r.op === 'zip' ? { format: 'zip' as const, level: undefined, name: undefined } : r
        // a password is kept nowhere: made with one, it is asked for again
        const password = r.op === 'pack' && r.locked ? await askNewPassword((r.name ?? baseName(e.path).replace(/\.[^.]+$/, '')) + PACK_EXT[r.format]) : undefined
        if (password === null) return 'cancelled'
        const p = await compressPaths(r.sources, r.dir, r.oneIsDir, {
          format: pack.format,
          level: pack.level,
          name: pack.name,
          password,
          encryptNames: r.op === 'pack' ? r.encryptNames !== false : undefined
        })
        out = p ? { path: p, fresh: true } : null // (never over another)
      }
      if (!out) return 'cancelled'
      if (!out.fresh) return 'gone' // done, but into what was there: binning it would take those files along
      e.path = out.path
      if (out.isDir !== undefined) e.isDir = out.isDir // (書庫のスマート展開 brings a lone file out as the file)
      return 'done'
    }
    case 'rename':
      return renameSteps(e.items, t('やり直せませんでした'))
    case 'rotate':
      return turnPictures(e, e.cw, t('やり直せませんでした'))
    case 'convert':
      return convertAgain(e)
    case 'label':
      setLabel(
        e.items.map(([p]) => p),
        e.color
      )
      return 'done'
  }
}

/** Undo of 画像を変換: the copies it made go to the bin (asked first about any changed since) */
async function binConverted(e: Extract<UndoEntry, { kind: 'convert' }>): Promise<Outcome> {
  const stats = await Promise.all(e.items.map((i) => api.fs.stat(i.to)))
  const live = e.items.filter((_, k) => !!stats[k])
  if (!live.length) {
    await alert(t('元に戻せませんでした'), t('作成した項目が見つかりません'))
    return 'gone'
  }
  const changed = e.items.filter((i, k) => {
    const st = stats[k]
    return !!st && (st.size !== i.size || st.mtime > i.made + 2000)
  })
  if (
    changed.length &&
    !(await confirm(
      t('ファイルは作成後に変更されています'),
      changed.length === 1
        ? t('{name} をごみ箱に移動しますか？', { name: baseName(changed[0].to) })
        : t('{n} 個のファイルが作成後に変更されています。ごみ箱に移動しますか？', { n: changed.length }),
      t('ごみ箱へ'),
      true
    ))
  )
    return 'cancelled'
  return (await trashSilently(live.map((i) => i.to))) ? 'done' : 'cancelled'
}

/** Redo of 画像を変換: each copy made again (a name taken meanwhile is left alone) */
async function convertAgain(e: Extract<UndoEntry, { kind: 'convert' }>): Promise<Outcome> {
  const failed: string[] = []
  const made: typeof e.items = []
  for (const i of e.items) {
    if (await api.fs.exists(i.to)) continue
    try {
      await api.shell.convertImage({ path: i.from, dest: i.to, format: e.format, max: e.max, quality: e.quality })
      i.made = Date.now()
      i.size = (await api.fs.stat(i.to))?.size ?? 0
      made.push(i)
    } catch (err) {
      failed.push(`${baseName(i.from)}: ${(err as Error).message}`)
    }
  }
  if (failed.length) await alert(t('やり直せませんでした'), failed.join('\n'))
  // the step is what was made this time: a name taken meanwhile is another app's file, and the next undo asked to bin it
  // as "changed since it was made" (R5)
  if (made.length) e.items = made
  return made.length ? 'done' : 'gone'
}

/**
 * カラーラベル put on `paths` (null: taken off) as one step Ctrl+Z takes back — the menu's dots, クイックルック's 1〜7 / 0,
 * the palette. Nothing changing (the color they all have already) is no step.
 */
export function labelWithUndo(paths: string[], color: LabelColor | null): void {
  if (!paths.length) return
  const items = paths.map((p): [string, LabelColor | null] => [p, labelOf(p) ?? null])
  if (items.every(([, c]) => c === color)) return
  setLabel(paths, color)
  pushUndo({ kind: 'label', items, color, label: color ? t('ラベル: {color}', { color: LABEL_NAME[color] }) : t('ラベルを外す') })
}

/** A quarter turn of each picture of the step (the helper: a JPEG's orientation tag, else its pixels). Gone when none
 *  is there. The step keeps only those that turned: one that failed would be turned again by the next redo or undo
 *  alone, a quarter too far (R5) */
async function turnPictures(e: Extract<UndoEntry, { kind: 'rotate' }>, cw: boolean, failTitle: string): Promise<Outcome> {
  const missing = await missingOf(e.paths)
  const live = e.paths.filter((p) => !missing.has(p))
  if (!live.length) {
    await alert(failTitle, t('画像が見つかりません'))
    return 'gone'
  }
  const failed: string[] = []
  const turned: string[] = []
  for (const p of live)
    await api.shell.rotateImage(p, cw).then(
      () => turned.push(p),
      (err: Error) => failed.push(`${baseName(p)}: ${err.message}`)
    )
  if (failed.length) await alert(failTitle, failed.join('\n'))
  if (!turned.length) return 'cancelled'
  e.paths = turned
  return 'done'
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
