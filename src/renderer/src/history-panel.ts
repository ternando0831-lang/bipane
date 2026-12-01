// 操作の履歴 (Ctrl+Shift+H): the steps journal.ts kept, newest first under date headers, each with 元に戻す and 場所を開く —
// the steps of earlier sessions too, which Ctrl+Z no longer reaches. Its second page lists what was deleted from the
// folder the active pane shows, straight from the recycle bin (the helper's trashList), each with 元に戻す.
import type { RestoreResult, TrashItem } from '@shared/types'
import { t } from '@shared/i18n'
import { fold } from '@shared/textmatch'
import { restoreAnswers, restoreWhy } from '@shared/trash'
import { api } from './api'
import { alert, confirm, infoToast, modal } from './dialog'
import { baseName, formatDate, formatSize, isSamePath, parentOf, pathKey, stubEntry, topAmong, underFolder } from './format'
import { G } from './glyphs'
import { dateSlot } from './groups'
import { iconEl } from './icons'
import { clearJournal, conflictsAfter, forgetRestored, journalDays, journalRecords, onJournalChanged, touchedPaths, type JournalRecord } from './journal'
import { batchLabelChanges, LABEL_NAME, setLabel, type LabelColor } from './labels'
import { svgIcon } from './menu'
import { shownPath } from './opreport'
import { forgetPutBack, liveEntry, steppedPaths, undoStep, type UndoEntry } from './undo'

export interface HistoryHost {
  /** the folder the active pane shows; null on the home page or inside an archive */
  folder(): string | null
  /** show `dir` in the active pane, with `name` selected when given */
  reveal(dir: string, name?: string): void
  /** a step was undone or an item put back from here: the panes list again (and restore matching search hits) */
  changed(restored?: string[]): void
  /** before a step is undone from here: the preview lets go of a file it plays; after: it picks it up again if still there */
  release?(): void
  resume?(): void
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
  // (a record with no items left — none are kept so, but one must not stop the whole panel from opening)
  if ((e.kind === 'trash' || e.kind === 'rotate' ? e.paths : 'items' in e ? e.items : [null]).length === 0) return { title: e.label, detail: '', icon: G.delete }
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
    case 'rotate': {
      const n = e.paths.length
      const turn = e.cw ? t('右に回転') : t('左に回転')
      return { title: n === 1 ? `${turn}: ${baseName(e.paths[0])}` : t('{turn} {n} 件', { turn, n }), detail: dir(e.paths[0]), icon: e.cw ? G.rotate : G.rotateLeft }
    }
    case 'convert': {
      const n = e.items.length
      return { title: n === 1 ? t('変換: {name}', { name: baseName(e.items[0].to) }) : t('変換 {n} 件', { n }), detail: dir(e.items[0].to), icon: G.convert }
    }
    case 'label': {
      const n = e.items.length
      const what = e.color ? t('ラベル: {color}', { color: LABEL_NAME[e.color] }) : t('ラベルを外す')
      return { title: n === 1 ? `${what}: ${baseName(e.items[0][0])}` : t('{what} {n} 件', { what, n }), detail: dir(e.items[0][0]), icon: G.label }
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
  if ((e.kind === 'trash' || e.kind === 'rotate' ? e.paths : 'items' in e ? e.items : [null]).length === 0) return null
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
    case 'rotate':
      return item(e.paths[0])
    case 'convert':
      return stands ? item(e.items[0].to) : item(e.items[0].from)
    case 'label':
      return item(e.items[0][0])
  }
}

/** The whole paths of a step, for its tooltip (a few). */
function pathsOf(e: UndoEntry): string {
  const lines =
    e.kind === 'move' || e.kind === 'copy' || e.kind === 'rename' ? e.items.slice(0, 8).map((i) => `${i.from} → ${i.to}`) : touchedPaths(e).slice(0, 8)
  const n = e.kind === 'move' || e.kind === 'copy' || e.kind === 'rename' ? e.items.length : touchedPaths(e).length
  return lines.join('\n') + (n > lines.length ? '\n' + t('…他 {n} 件', { n: n - lines.length }) : '')
}

/** The カラーラベル an item had when this app deleted it (its delete kept them in the journal; the recycle bin page puts them back too). */
export function labelsOf(item: TrashItem): Array<[string, LabelColor]> {
  return labelsOfMany([item])[0]
}
/** labelsOf for many items at once: each delete's paths and labels sorted out once — item by item, a delete of
 *  thousands was gone through for each item put back (R5) */
export function labelsOfMany(items: readonly TrashItem[]): Array<Array<[string, LabelColor]>> {
  type Trash = Extract<UndoEntry, { kind: 'trash' }>
  const deletes = journalRecords()
    .map((r) => r.entry)
    .filter((e): e is Trash => e.kind === 'trash')
  const sorted = new Map<Trash, { tops: Set<string>; byTop: Map<string, Array<[string, LabelColor]>> }>()
  const sort = (e: Trash): { tops: Set<string>; byTop: Map<string, Array<[string, LabelColor]>> } => {
    let s = sorted.get(e)
    if (!s) {
      const tops = new Set(e.paths.map(pathKey))
      const byTop = new Map<string, Array<[string, LabelColor]>>()
      for (const l of e.labels) {
        const top = topAmong(l[0], tops)
        if (!top) continue
        const list = byTop.get(top)
        if (list) list.push(l)
        else byTop.set(top, [l])
      }
      sorted.set(e, (s = { tops, byTop }))
    }
    return s
  }
  return items.map((item) => {
    const k = pathKey(item.path)
    for (const e of deletes) {
      if (item.deleted < e.since - 5000 || item.deleted > (e.until ?? e.since) + 5000) continue
      const s = sort(e)
      if (s.tops.has(k)) return s.byTop.get(k) ?? []
    }
    return []
  })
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
    b.setAttribute('aria-controls', 'hist-list')
    b.addEventListener('click', () => show(p))
    tabs.append(b)
    return b
  }
  list.id = 'hist-list'
  // ← → between the pages, as a tab list goes (Tab alone went from the first tab to the box)
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const all = [...tabs.querySelectorAll<HTMLButtonElement>('.hist-tab:not(:disabled)')]
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    e.preventDefault()
    const next = all[(at + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length]
    next.focus()
    next.click()
  })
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
  /** a day's heading in the list: an item of it, as everything in a list must be (read out as the day) */
  const groupHead = (label: string): HTMLElement => {
    const g = h('div', 'hist-group', label)
    g.setAttribute('role', 'listitem')
    return g
  }

  /**
   * Draw the list again with the keyboard kept where it was: the same row's same kind of control (another of the row's
   * when that one went — a 元に戻す pressed turns into its state), else the row now at its place. The rows are made anew,
   * and the focus fell to <body>: the next Tab went back to the first tab, far from the row (R4).
   */
  const keepFocus = (draw: () => void): void => {
    const at = document.activeElement as HTMLElement | null
    const row = at && list.contains(at) ? at.closest<HTMLElement>('.hist-row') : null
    const key = row?.dataset['key']
    const index = row ? [...list.querySelectorAll('.hist-row')].indexOf(row) : -1
    const kind = at?.classList.contains('hist-icon-btn') ? '.hist-icon-btn' : at?.classList.contains('hist-pick') ? '.hist-pick' : '.btn'
    draw()
    if (!row) return
    const rows = [...list.querySelectorAll<HTMLElement>('.hist-row')]
    const same = rows.find((x) => x.dataset['key'] === key) ?? rows[Math.min(index, rows.length - 1)]
    const target = (same && (same.querySelector<HTMLElement>(`${kind}:not([disabled])`) ?? same.querySelector<HTMLElement>('button:not([disabled])'))) ?? filter
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
  }

  const undoOne = async (r: JournalRecord, b: HTMLButtonElement): Promise<void> => {
    // later steps on the same items: undone first (newest first), they would not find what they left. This session's
    // step as Ctrl+Z has it, whole: the record of a big one keeps only part of its items (R4)
    const whole = liveEntry(r.id)
    const later = conflictsAfter(whole ? { ...r, entry: whole, partial: undefined } : r, journalRecords())
    if (later.length) {
      const names = later
        .slice(-6)
        .reverse()
        .map((x) => t('・{title}（{date}）', { title: describe(x.entry).title, date: formatDate(x.at) }))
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
    const e = whole ?? (JSON.parse(JSON.stringify(r.entry)) as UndoEntry)
    // the preview lets go of a file it is playing first, as Ctrl+Z makes it: the step may move or bin that file (R4)
    host.release?.()
    const out = await undoStep(r.id, e).finally(() => host.resume?.())
    if (out === null) {
      b.disabled = false
      infoToast(t('ほかの処理が終わってから、もう一度お試しください'))
      return
    }
    if (out === 'done') infoToast(t('元に戻しました（{label}）', { label: describe(e).title }))
    if (out === 'cancelled') b.disabled = false
    else host.changed(out === 'done' ? steppedPaths() : undefined)
    // (the journal says what changed: its listener draws the list again)
  }

  const stepRow = (r: JournalRecord): HTMLElement => {
    const d = describe(r.entry)
    const row = h('div', 'hist-row' + (r.state === 'done' ? '' : ' inactive'))
    row.setAttribute('role', 'listitem')
    row.dataset['key'] = r.id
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
    void confirm(t('履歴を消去'), t('記録された操作の一覧を消去します。ファイルは変わりません（アプリを起動してからの操作は、これまでどおり Ctrl+Z で元に戻せます）。'), t('消去'), true).then(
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
  // まとめて元に戻す: the items ticked among those shown (path|deleted), and a tick for all of them
  const picked = new Set<string>()
  const keyOf = (item: TrashItem): string => `${item.path}|${item.deleted}`
  let shown: TrashItem[] = []
  let restoring = false
  const pickAllLabel = h('label', 'hist-check')
  const pickAll = h('input', 'hist-pick-all')
  pickAll.type = 'checkbox'
  pickAllLabel.append(pickAll, document.createTextNode(t('すべて選ぶ')))
  const restorePicked = h('button', 'btn hist-restore', '')
  const syncPicked = (): void => {
    const n = shown.filter((x) => picked.has(keyOf(x))).length
    // (the recycle bin page's words for the same thing: 元に戻す is Ctrl+Z's here — R5)
    restorePicked.textContent = n ? t('選んだ {n} 個の項目を元の場所に戻す', { n }) : t('選んだ項目を元の場所に戻す')
    restorePicked.disabled = restoring || !n
    pickAll.checked = n > 0 && n === shown.length
    pickAll.indeterminate = n > 0 && n < shown.length
    pickAll.disabled = restoring || !shown.length
    for (const box of list.querySelectorAll<HTMLInputElement>('.hist-pick')) {
      box.checked = picked.has(box.dataset['key'] ?? '')
      box.disabled = restoring
    }
    for (const b of list.querySelectorAll<HTMLButtonElement>('.hist-acts .btn')) b.disabled = restoring
  }
  pickAll.addEventListener('change', () => {
    for (const x of shown) {
      if (pickAll.checked) picked.add(keyOf(x))
      else picked.delete(keyOf(x))
    }
    syncPicked()
  })
  restorePicked.addEventListener('click', () => void restoreMany(shown.filter((x) => picked.has(keyOf(x)))))
  const footDeleted = [pickAllLabel, deepLabel, folderLabel, restorePicked]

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
      if (g !== group) rows.push(groupHead((group = g)))
      rows.push(stepRow(r))
    }
    keepFocus(() => list.replaceChildren(...(rows.length ? rows : [empty(q ? t('一致する操作はありません') : t('まだ記録された操作はありません'))])))
    count.textContent = recs.length ? t('{n} 件（{days} 日分まで記録します）', { n: recs.length, days: journalDays() }) : ''
    // (it is going: the keyboard on it goes to the list's box first, not to <body>)
    if (!recs.length && document.activeElement === clear) filter.focus()
    clear.hidden = !recs.length
  }

  const restoreOne = async (item: TrashItem): Promise<void> => {
    if (restoring) return
    restoring = true
    syncPicked()
    try {
      let r: RestoreResult
      try {
        r = await api.fs.restoreTrash([{ path: item.path, since: item.deleted, until: item.deleted }])
      } catch (err) {
        restoring = false
        syncPicked()
        await alert(t('元に戻せませんでした'), (err as Error).message)
        return
      }
      restoring = false
      if (!r.restored.length) {
        if (!r.blocked.length) deleted = null // (gone from the bin meanwhile: read it again)
        if (alive && current === 'deleted') void renderDeleted()
        else syncPicked()
        await alert(
          t('元に戻せませんでした'),
          r.blocked.length ? t('元の場所に同じ名前の項目があります') : r.missing.length ? t('ごみ箱に見つかりません') : t('ごみ箱から戻せませんでした')
        )
        return
      }
      const labels = labelsOf(item)
      if (labels.length)
        batchLabelChanges(() => {
          for (const [p, c] of labels) setLabel([p], c)
        })
      infoToast(t('元の場所に戻しました: {label}', { label: baseName(item.path) }))
      forgetRestored([item])
      forgetPutBack([item])
      deleted = deleted?.filter((x) => x !== item) ?? null
      host.changed([item.path])
      if (alive && current === 'deleted') void renderDeleted()
    } finally {
      if (restoring) {
        restoring = false
        syncPicked()
      }
    }
  }

  /** The ticked items back out of the recycle bin in one go; what could not come back is listed with why. */
  const restoreMany = async (items: TrashItem[]): Promise<void> => {
    if (!items.length || restoring) return
    restoring = true
    syncPicked()
    try {
      let r: RestoreResult
      try {
        r = await api.fs.restoreTrash(items.map((x) => ({ path: x.path, since: x.deleted, until: x.deleted })))
      } catch (err) {
        restoring = false
        syncPicked()
        await alert(t('元に戻せませんでした'), (err as Error).message)
        return
      }
      restoring = false
      const answer = restoreAnswers(items, r)
      const done = items.filter((_, k) => answer[k] === 'restored')
      if (done.length) {
        const labels = labelsOfMany(done)
        batchLabelChanges(() => {
          for (const list of labels) for (const [p, c] of list) setLabel([p], c)
        })
        forgetRestored(done)
        forgetPutBack(done)
        for (const x of done) picked.delete(keyOf(x))
        infoToast(done.length === 1 ? t('元の場所に戻しました: {label}', { label: baseName(done[0].path) }) : t('{n} 個の項目を元の場所に戻しました', { n: done.length }))
        host.changed(done.map((x) => x.path))
      }
      const left = items.map((x, k) => ({ x, a: answer[k] })).filter((l) => l.a !== 'restored')
      // (gone from the bin meanwhile: read it again; else the ones that came back leave the list)
      deleted = r.missing.length ? null : (deleted?.filter((x) => !done.includes(x)) ?? null)
      if (alive && current === 'deleted') void renderDeleted()
      else syncPicked()
      if (left.length) {
        const lines = left.slice(0, 8).map((l) => `${baseName(l.x.path)}: ${restoreWhy(l.a)}`)
        if (left.length > 8) lines.push(t('…他 {n} 件', { n: left.length - 8 }))
        await alert(done.length ? t('一部を元に戻せませんでした') : t('元に戻せませんでした'), lines.join('\n'))
      }
    } finally {
      if (restoring) {
        restoring = false
        syncPicked()
      }
    }
  }

  const deletedRow = (item: TrashItem, base: string): HTMLElement => {
    const row = h('div', 'hist-row pickable')
    row.setAttribute('role', 'listitem')
    row.dataset['key'] = keyOf(item)
    const box = h('input', 'hist-pick')
    box.type = 'checkbox'
    box.dataset['key'] = keyOf(item)
    box.checked = picked.has(keyOf(item))
    box.disabled = restoring
    box.setAttribute('aria-label', t('選ぶ: {name}', { name: baseName(item.path) }))
    box.addEventListener('change', () => {
      if (box.checked) picked.add(keyOf(item))
      else picked.delete(keyOf(item))
      syncPicked()
    })
    row.append(box)
    const icon = h('span', 'hist-icon')
    icon.append(iconEl(stubEntry(item.path, item.isDir), 16))
    const main = h('div', 'hist-main')
    const where = parentOf(item.path) ?? ''
    const sub = isSamePath(where, base) ? '' : shownPath(where, base)
    main.append(h('div', 'hist-title', baseName(item.path)), h('div', 'hist-detail', [sub, formatSize(item.size)].filter(Boolean).join(' · ')))
    main.title = item.path
    const acts = h('div', 'hist-acts')
    const b = h('button', 'btn', t('元の場所に戻す'))
    b.disabled = restoring
    b.addEventListener('click', () => void restoreOne(item))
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
    shown = []
    for (const item of deleted) {
      if (!underFolder(item.path, folder, deep)) continue
      if (q && !fold(item.path).includes(q)) continue
      shown.push(item)
      const g = dateSlot(item.deleted, now).label
      if (g !== group) rows.push(groupHead((group = g)))
      rows.push(deletedRow(item, folder))
    }
    // (what is ticked is what is shown: a tick hidden by the box's words must not come back with the others)
    const keys = new Set(shown.map(keyOf))
    for (const k of picked) if (!keys.has(k)) picked.delete(k)
    keepFocus(() =>
      list.replaceChildren(
        ...(rows.length ? rows : [empty(q ? t('一致する項目はありません') : t('このフォルダーから削除して、ごみ箱に残っている項目はありません'))])
      )
    )
    syncPicked()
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
