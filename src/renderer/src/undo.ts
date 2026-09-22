import { api } from './api'
import { alert, confirm } from './dialog'
import { baseName, uid } from './format'
import { onOpCompleted, runRequest, trashSilently } from './ops'

/**
 * Undo journal (Ctrl+Z / Ctrl+Y). Entries describe what happened so it can be reversed:
 * moves go back, copies and creations go to the recycle bin, renames are renamed back.
 * The recycle bin itself is not undoable (no restore API), so `trash` never journals.
 */
export type UndoEntry =
  | { kind: 'move'; items: Array<{ from: string; to: string; overwrote: boolean }>; label: string }
  | { kind: 'copy'; items: Array<{ from: string; to: string; overwrote: boolean }>; label: string }
  | { kind: 'rename'; items: Array<{ from: string; to: string }>; label: string }
  | { kind: 'create'; path: string; isDir: boolean; label: string }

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
  const items = r.progress.results.filter((x) => !x.skipped).map((x) => ({ from: x.src, to: x.dest, overwrote: x.overwrote }))
  if (!items.length) return
  const what = r.kind === 'copy' ? 'コピー' : '移動'
  const label = items.length === 1 ? `${what}: ${baseName(items[0].from)}` : `${what} ${items.length} 件`
  pushUndo({ kind: r.kind, items, label })
})

/** Reverse the latest entry. Resolves with the label on success, null when nothing was undone. */
export async function undo(): Promise<string | null> {
  if (busy) return null
  const e = undoStack.pop()
  if (!e) return null
  busy = true
  try {
    if (await reverse(e)) {
      redoStack.push(e)
      return e.label
    }
    return null
  } finally {
    busy = false
  }
}

export async function redo(): Promise<string | null> {
  if (busy) return null
  const e = redoStack.pop()
  if (!e) return null
  busy = true
  try {
    if (await forward(e)) {
      undoStack.push(e)
      return e.label
    }
    return null
  } finally {
    busy = false
  }
}

async function missingOf(paths: string[]): Promise<Set<string>> {
  const flags = await Promise.all(paths.map((p) => api.fs.exists(p)))
  return new Set(paths.filter((_, i) => !flags[i]))
}

async function reverse(e: UndoEntry): Promise<boolean> {
  switch (e.kind) {
    case 'move': {
      const missing = await missingOf(e.items.map((i) => i.to))
      const live = e.items.filter((i) => !missing.has(i.to))
      if (!live.length) {
        await alert('元に戻せませんでした', '移動したファイルが見つかりません')
        return false
      }
      const r = await runRequest(
        { id: uid(), kind: 'move', sources: live.map((i) => i.to), targets: live.map((i) => i.from), destDir: '', policy: 'skip' },
        '元に戻す: ' + e.label,
        false
      )
      const overwrote = e.items.filter((i) => i.overwrote).length
      if (overwrote) void alert('元に戻しました', `上書きされていた ${overwrote} 件の元のファイルは戻せません`)
      return !r.error && !r.cancelled
    }
    case 'copy': {
      const fresh = e.items.filter((i) => !i.overwrote).map((i) => i.to)
      const skipped = e.items.length - fresh.length
      const missing = await missingOf(fresh)
      const live = fresh.filter((p) => !missing.has(p))
      if (!live.length && !skipped) {
        await alert('元に戻せませんでした', 'コピーしたファイルが見つかりません')
        return false
      }
      const ok = await trashSilently(live)
      if (ok && skipped) void alert('元に戻しました', `上書きでコピーした ${skipped} 件は元のファイルに戻せないため残しました`)
      return ok
    }
    case 'create': {
      if (!(await api.fs.exists(e.path))) {
        await alert('元に戻せませんでした', '作成した項目が見つかりません')
        return false
      }
      if (e.isDir) {
        const listing = await api.fs.list(e.path)
        if (listing.entries.length && !(await confirm('フォルダーは空ではありません', `${baseName(e.path)} の中身ごとごみ箱に移動しますか？`, 'ごみ箱へ', true))) return false
      }
      return trashSilently([e.path])
    }
    case 'rename': {
      for (const i of [...e.items].reverse()) {
        try {
          await api.fs.rename(i.to, i.from)
        } catch (err) {
          await alert('元に戻せませんでした', `${baseName(i.to)}: ${(err as Error).message}`)
          return false
        }
      }
      return true
    }
  }
}

async function forward(e: UndoEntry): Promise<boolean> {
  switch (e.kind) {
    case 'move':
    case 'copy': {
      const r = await runRequest(
        { id: uid(), kind: e.kind, sources: e.items.map((i) => i.from), targets: e.items.map((i) => i.to), destDir: '', policy: 'skip' },
        'やり直す: ' + e.label,
        false
      )
      return !r.error && !r.cancelled
    }
    case 'create': {
      try {
        if (e.isDir) await api.fs.mkdir(e.path)
        else await api.fs.createFile(e.path)
        return true
      } catch (err) {
        await alert('やり直せませんでした', (err as Error).message)
        return false
      }
    }
    case 'rename': {
      for (const i of e.items) {
        try {
          await api.fs.rename(i.from, i.to)
        } catch (err) {
          await alert('やり直せませんでした', `${baseName(i.from)}: ${(err as Error).message}`)
          return false
        }
      }
      return true
    }
  }
}
