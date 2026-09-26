// 操作の履歴 (Ctrl+Shift+H): the steps journal.ts kept, newest first under date headers, each with 元に戻す and 場所を開く —
// the steps of earlier sessions too, which Ctrl+Z no longer reaches. Its second page lists what was deleted from the
// folder the active pane shows, straight from the recycle bin (the helper's trashList), each with 元に戻す.
import type { RestoreResult, TrashItem } from '@shared/types'
import { t } from '@shared/i18n'
import { fold } from '@shared/textmatch'
import { api } from './api'
import { alert, confirm, infoToast, modal } from './dialog'
import { baseName, formatDate, formatSize, isInsideOf, isSamePath, parentOf, stubEntry, underFolder } from './format'
import { G } from './glyphs'
import { dateSlot } from './groups'
import { iconEl } from './icons'
import { clearJournal, conflictsAfter, JOURNAL_DAYS, journalRecords, onJournalChanged, touchedPaths, type JournalRecord } from './journal'
import { batchLabelChanges, setLabel, type LabelColor } from './labels'
import { svgIcon } from './menu'
import { shownPath } from './opreport'
import { liveEntry, undoStep, type UndoEntry } from './undo'

export interface HistoryHost {
  /** the folder the active pane shows; null on the home page or inside an archive */
  folder(): string | null
  /** show `dir` in the active pane, with `name` selected when given */
  reveal(dir: string, name?: string): void
  /** a step was undone or an item put back from here: the panes list again */
  changed(): void
}
export type HistoryPage = 'steps' | 'deleted'

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

interface Described {
  title: string
  detail: string
  icon: string
}
/** "from → to" with a long shared start said once: C:\Users\me\Pictures\2024 → …\2025 (both ends stay readable) */
function fromTo(a: string, b: string): string {
  const pa = a.split('\\')
  const pb = b.split('\\')
  let n = 0
  while (n < pa.length - 1 && n < pb.length - 1 && pa[n].toLowerCase() === pb[n].toLowerCase()) n++
  return n >= 2 ? `${a} → …\\${pb.slice(n).join('\\')}` : `${a} → ${b}`
}
/** What a step did, in words of the language shown now (not the label it was given then). */
function describe(e: UndoEntry): Described {
  const dir = (p: string): string => parentOf(p) ?? p
  switch (e.kind) {
    case 'move':
    case 'copy': {
      const n = e.items.length
      const first = e.items[0]
      const title =
        e.kind === 'move'
          ? n === 1
            ? t('移動: {name}', { name: baseName(first.from) })
            : t('移動 {n} 件', { n })
          : n === 1
            ? t('コピー: {name}', { name: baseName(first.from) })
            : t('コピー {n} 件', { n })
      return { title, detail: fromTo(dir(first.from), dir(first.to)), icon: e.kind === 'move' ? G.toOtherMove : G.copy }
    }
    case 'rename': {
      const n = e.items.length
      const title = n === 1 ? t('名前の変更: {from} → {to}', { from: baseName(e.items[0].from), to: baseName(e.items[0].to) }) : t('名前の変更 {n} 件', { n })
      return { title, detail: dir(e.items[0].to), icon: G.rename }
    }
    case 'create':
      return {
        title: e.isDir ? t('新しいフォルダー: {name}', { name: baseName(e.path) }) : t('新しいファイル: {name}', { name: baseName(e.path) }),
        detail: dir(e.path),
        icon: e.isDir ? G.newFolder : G.newFile
      }
    case 'archive':
      return {
        title: e.redo.op === 'unzip' ? t('展開: {name}', { name: baseName(e.redo.zip) }) : t('圧縮: {name}', { name: baseName(e.path) }),
        detail: dir(e.path),
        icon: G.zip
      }
    case 'trash': {
      const n = e.paths.length
      return { title: n === 1 ? t('削除: {name}', { name: baseName(e.paths[0]) }) : t('削除 {n} 件', { n }), detail: dir(e.paths[0]), icon: G.delete }
    }
  }
}

/** Where a step's (first) item is now: where it went while the step stands, where it was once it was undone. */
function placeOf(r: JournalRecord): { dir: string; name?: string } | null {
  const e = r.entry
  const stands = r.state !== 'undone'
  const item = (p: string): { dir: string; name?: string } | null => {
    const d = parentOf(p)
    return d ? { dir: d, name: baseName(p) } : null
  }
  const folder = (p: string): { dir: string } | null => {
    const d = parentOf(p)
    return d ? { dir: d } : null
  }
  switch (e.kind) {
    case 'move':
    case 'rename':
      return item(stands ? e.items[0].to : e.items[0].from)
    case 'copy':
      return stands ? item(e.items[0].to) : item(e.items[0].from)
    case 'create':
    case 'archive':
      return stands ? item(e.path) : folder(e.path)
    case 'trash':
      return stands ? folder(e.paths[0]) : item(e.paths[0])
  }
}

/** The whole paths of a step, for its tooltip (a few). */
function pathsOf(e: UndoEntry): string {
  const lines =
    e.kind === 'move' || e.kind === 'copy' || e.kind === 'rename' ? e.items.slice(0, 8).map((i) => `${i.from} → ${i.to}`) : touchedPaths(e).slice(0, 8)
  const n = e.kind === 'move' || e.kind === 'copy' || e.kind === 'rename' ? e.items.length : touchedPaths(e).length
  return lines.join('\n') + (n > lines.length ? '\n' + t('…他 {n} 件', { n: n - lines.length }) : '')
}

/** The カラーラベル an item had when this app deleted it (its delete kept them in the journal). */
function labelsOf(item: TrashItem): Array<[string, LabelColor]> {
  for (const r of journalRecords()) {
    const e = r.entry
    if (e.kind !== 'trash' || item.deleted < e.since - 5000 || item.deleted > (e.until ?? e.since) + 5000) continue
    if (!e.paths.some((p) => isSamePath(p, item.path))) continue
    return e.labels.filter(([p]) => isInsideOf(p, item.path))
  }
  return []
}

let open = false

export async function showHistory(host: HistoryHost, page: HistoryPage = 'steps'): Promise<void> {
  if (open) return
  open = true
  let close: (v: string) => void = () => undefined
  let alive = true
  let current: HistoryPage = page
  /** 場所を開く: done once the panel is gone */
  const after: { reveal: { dir: string; name?: string } | null } = { reveal: null }
  const folder = host.folder()
  let deep = true
  let deleted: TrashItem[] | null = null
  let loading: Promise<void> | null = null

  const filter = h('input', 'input hist-filter')
  filter.placeholder = t('絞り込み')
  filter.spellcheck = false
  const list = h('div', 'hist-list')
  list.setAttribute('role', 'list')
  const foot = h('div', 'hist-foot')
  const tabs = h('div', 'hist-tabs')
  tabs.setAttribute('role', 'tablist')
  const tab = (label: string, p: HistoryPage): HTMLButtonElement => {
    const b = h('button', 'hist-tab', label)
    b.setAttribute('role', 'tab')
    b.addEventListener('click', () => show(p))
    tabs.append(b)
    return b
  }
  const tabSteps = tab(t('すべての操作'), 'steps')
  const tabDeleted = tab(t('このフォルダーで削除した項目'), 'deleted')
  if (!folder) {
    tabDeleted.disabled = true
    tabDeleted.title = t('フォルダーを開いているときに使えます')
  }

  const iconButton = (glyph: string, title: string): HTMLButtonElement => {
    const b = h('button', 'hist-icon-btn')
    b.title = title
    b.setAttribute('aria-label', title)
    b.append(svgIcon(glyph))
    return b
  }
  const empty = (text: string): HTMLElement => h('div', 'hist-empty', text)

  const undoOne = async (r: JournalRecord, b: HTMLButtonElement): Promise<void> => {
    // later steps on the same items: undone first (newest first), they would not find what they left
    const later = conflictsAfter(r, journalRecords())
    if (later.length) {
      const names = later
        .slice(-6)
        .reverse()
        .map((x) => `・${describe(x.entry).title}（${formatDate(x.at)}）`)
      const more = later.length > 6 ? '\n' + t('…他 {n} 件', { n: later.length - 6 }) : ''
      if (
        !(await confirm(
          t('あとの操作が同じ項目を変えています'),
          t('先に、次の操作を新しい方から元に戻すことをお勧めします。\n\n{list}\n\nこのまま元に戻しますか？', { list: names.join('\n') + more }),
          t('元に戻す')
        ))
      )
        return
    }
    b.disabled = true
    // this session's step as Ctrl+Z has it (whole); an earlier one as it was kept
    const e = liveEntry(r.id) ?? (JSON.parse(JSON.stringify(r.entry)) as UndoEntry)
    const out = await undoStep(r.id, e)
    if (out === null) {
      b.disabled = false
      infoToast(t('ほかの処理が終わってから、もう一度お試しください'))
      return
    }
    if (out === 'done') infoToast(t('元に戻しました: {label}', { label: describe(e).title }))
    if (out === 'cancelled') b.disabled = false
    else host.changed()
    // (the journal says what changed: its listener draws the list again)
  }

  const stepRow = (r: JournalRecord): HTMLElement => {
    const d = describe(r.entry)
    const row = h('div', 'hist-row' + (r.state === 'done' ? '' : ' inactive'))
    row.setAttribute('role', 'listitem')
    const icon = h('span', 'hist-icon')
    icon.append(svgIcon(d.icon))
    const main = h('div', 'hist-main')
    main.append(h('div', 'hist-title', d.title), h('div', 'hist-detail', d.detail))
    main.title = pathsOf(r.entry)
    const acts = h('div', 'hist-acts')
    if (r.state === 'done' && (!r.partial || liveEntry(r.id))) {
      const b = h('button', 'btn', t('元に戻す'))
      b.addEventListener('click', () => void undoOne(r, b))
      acts.append(b)
    } else
      acts.append(
        h(
          'span',
          'hist-state',
          r.state === 'undone' ? t('元に戻しました') : r.state === 'gone' ? t('元に戻せませんでした') : t('大きすぎるため一部だけ記録（ここからは戻せません）')
        )
      )
    const place = placeOf(r)
    if (place) {
      const o = iconButton(G.open, t('場所を開く'))
      o.addEventListener('click', () => {
        after.reveal = place
        close('reveal')
      })
      acts.append(o)
    }
    row.append(icon, main, h('span', 'hist-time', formatDate(r.at)), acts)
    return row
  }

  // each page's foot is made once (a check box made again at every change lost the keyboard's focus)
  const count = h('span', 'muted')
  const clear = h('button', 'btn-link', t('履歴を消去'))
  clear.addEventListener('click', () => {
    void confirm(t('履歴を消去'), t('記録された操作の一覧を消去します。ファイルは変わりません（このセッションの操作は、これまでどおり Ctrl+Z で元に戻せます）。'), t('消去'), true).then(
      (ok) => ok && clearJournal()
    )
  })
  const footSteps = [count, clear]
  const deepLabel = h('label', 'hist-check')
  const deepBox = h('input', '')
  deepBox.type = 'checkbox'
  deepBox.checked = deep
  deepBox.addEventListener('change', () => {
    deep = deepBox.checked
    void renderDeleted()
  })
  deepLabel.append(deepBox, document.createTextNode(t('サブフォルダーの中の項目も含める')))
  const folderLabel = h('span', 'muted hist-where', folder ?? '')
  folderLabel.title = folder ?? ''
  const footDeleted = [deepLabel, folderLabel]

  const renderSteps = (): void => {
    const recs = [...journalRecords()].reverse()
    const q = fold(filter.value.trim())
    const now = Date.now()
    const rows: HTMLElement[] = []
    let group = ''
    for (const r of recs) {
      if (q) {
        const d = describe(r.entry)
        if (!fold(`${d.title}\n${d.detail}\n${touchedPaths(r.entry).slice(0, 50).join('\n')}`).includes(q)) continue
      }
      const g = dateSlot(r.at, now).label
      if (g !== group) rows.push(h('div', 'hist-group', (group = g)))
      rows.push(stepRow(r))
    }
    list.replaceChildren(...(rows.length ? rows : [empty(q ? t('一致する操作はありません') : t('まだ記録された操作はありません'))]))
    count.textContent = recs.length ? t('{n} 件（{days} 日分まで記録します）', { n: recs.length, days: JOURNAL_DAYS }) : ''
    clear.hidden = !recs.length
  }

  const restoreOne = async (item: TrashItem, b: HTMLButtonElement): Promise<void> => {
    b.disabled = true
    let r: RestoreResult
    try {
      r = await api.fs.restoreTrash([{ path: item.path, since: item.deleted, until: item.deleted }])
    } catch (err) {
      await alert(t('元に戻せませんでした'), (err as Error).message)
      b.disabled = false
      return
    }
    if (!r.restored.length) {
      await alert(
        t('元に戻せませんでした'),
        r.blocked.length ? t('元の場所に同じ名前の項目があります') : r.missing.length ? t('ごみ箱に見つかりません') : t('ごみ箱から戻せませんでした')
      )
      if (!r.blocked.length) deleted = null // (gone from the bin meanwhile: read it again)
      else b.disabled = false
      if (alive && current === 'deleted') void renderDeleted()
      return
    }
    const labels = labelsOf(item)
    if (labels.length)
      batchLabelChanges(() => {
        for (const [p, c] of labels) setLabel([p], c)
      })
    infoToast(t('元に戻しました: {label}', { label: baseName(item.path) }))
    deleted = deleted?.filter((x) => x !== item) ?? null
    host.changed()
    if (alive && current === 'deleted') void renderDeleted()
  }

  const deletedRow = (item: TrashItem, base: string): HTMLElement => {
    const row = h('div', 'hist-row')
    row.setAttribute('role', 'listitem')
    const icon = h('span', 'hist-icon')
    icon.append(iconEl(stubEntry(item.path, item.isDir), 16))
    const main = h('div', 'hist-main')
    const where = parentOf(item.path) ?? ''
    const sub = isSamePath(where, base) ? '' : shownPath(where, base)
    main.append(h('div', 'hist-title', baseName(item.path)), h('div', 'hist-detail', [sub, formatSize(item.size)].filter(Boolean).join(' · ')))
    main.title = item.path
    const acts = h('div', 'hist-acts')
    const b = h('button', 'btn', t('元に戻す'))
    b.addEventListener('click', () => void restoreOne(item, b))
    acts.append(b)
    row.append(icon, main, h('span', 'hist-time', formatDate(item.deleted)), acts)
    return row
  }

  const renderDeleted = async (): Promise<void> => {
    if (!folder) {
      list.replaceChildren(empty(t('フォルダーを開いているときに使えます')))
      return
    }
    if (!deleted) {
      list.replaceChildren(empty(t('ごみ箱を読んでいます…')))
      loading ??= api.fs
        .trashList(folder, 2000)
        .then((items) => void (deleted = items))
        .catch((err: unknown) => {
          if (alive && current === 'deleted') list.replaceChildren(empty((err as Error).message))
        })
        .finally(() => (loading = null))
      await loading
      if (!alive || current !== 'deleted' || !deleted) return
    }
    const q = fold(filter.value.trim())
    const now = Date.now()
    const rows: HTMLElement[] = []
    let group = ''
    for (const item of deleted) {
      if (!underFolder(item.path, folder, deep)) continue
      if (q && !fold(item.path).includes(q)) continue
      const g = dateSlot(item.deleted, now).label
      if (g !== group) rows.push(h('div', 'hist-group', (group = g)))
      rows.push(deletedRow(item, folder))
    }
    list.replaceChildren(
      ...(rows.length ? rows : [empty(q ? t('一致する項目はありません') : t('このフォルダーから削除して、ごみ箱に残っている項目はありません'))])
    )
  }

  const render = (): void => {
    if (current === 'steps') renderSteps()
    else void renderDeleted()
  }
  const show = (p: HistoryPage): void => {
    if (p === 'deleted' && !folder) return
    current = p
    for (const [b, on] of [
      [tabSteps, p === 'steps'],
      [tabDeleted, p === 'deleted']
    ] as const) {
      b.classList.toggle('on', on)
      b.setAttribute('aria-selected', String(on))
    }
    foot.replaceChildren(...(p === 'steps' ? footSteps : footDeleted))
    render()
  }
  let typing = 0
  filter.addEventListener('input', () => {
    clearTimeout(typing)
    typing = window.setTimeout(render, 80)
  })
  const off = onJournalChanged(() => {
    if (alive && current === 'steps') renderSteps()
  })
  try {
    await modal({
      title: t('操作の履歴'),
      className: 'history',
      body: (c) => {
        const head = h('div', 'hist-head')
        head.append(tabs, filter)
        c.append(head, list, foot)
        show(current)
      },
      // (no primary button: Enter in the filter box must not close the panel)
      buttons: [{ label: t('閉じる'), value: 'close' }],
      initialFocus: () => filter,
      controller: (fn) => (close = fn)
    })
  } finally {
    alive = false
    open = false
    off()
  }
  if (after.reveal) host.reveal(after.reveal.dir, after.reveal.name)
}
