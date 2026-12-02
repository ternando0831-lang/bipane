// ごみ箱 (0.16): the recycle bin as a page in a tab, as Explorer shows it as a place of its own — every fixed drive's bin
// of this user. Drawn as a folder is in 詳細 (0.16.1, the user: 「ほかの画面と雰囲気が全然違う」 — it had the history
// panel's two-line rows with a tick and buttons on each, a heading and a red button of its own): the list's column header
// (名前・元の場所・削除日時・サイズ・種類, as Explorer's bin has them), its rows, selection colors and keyboard, under
// date headings while newest first; the pane's search box narrows it and the pane's status bar counts it. Its actions are
// where Explorer has them: the command bar (元の場所に戻す, ごみ箱を空にする), the rows' menu and Delete — each asked
// first where it cannot be undone. Opened from the navigation pane, the address bar (ごみ箱, shell:RecycleBinFolder) and
// other apps (`Bipane.exe shell:RecycleBinFolder`: MacOS's Dock).
import type { Entry, PurgeResult, RestoreResult, TrashItem } from '@shared/types'
import { t } from '@shared/i18n'
import { fold } from '@shared/textmatch'
import { binAnswers, mergeTrash, restoreAnswers, restoreWhy, trashTotals } from '@shared/trash'
import { api } from './api'
import { alert, confirm, infoToast, modal, ProgressToast } from './dialog'
import { compileFilter } from './filter'
import { baseName, formatDate, formatSize, isSamePath, parentOf, rememberTypeNames, stubEntry, typeLabel, typeNameKnown, typeNamesVersion } from './format'
import { typeKey } from '@shared/rows'
import { G } from './glyphs'
import { dateSlot, makeDateSlotter } from './groups'
import { labelsOfMany } from './history-panel'
import { iconEl } from './icons'
import { forgetAllTrashed, forgetPurged, forgetRestored } from './journal'
import { batchLabelChanges, setLabel } from './labels'
import { startMarquee } from './marquee'
import { showMenu, type MenuItem } from './menu'
import { askRemovePermanent } from './ops'
import { displayName, hideExtensions, settings } from './state'
import { forgetPutBack, onUndoPushed, onUndoStepped } from './undo'

export interface TrashHost {
  /** 元の場所を開く: the folder an item came from (the item itself is not there: nothing to select) */
  reveal(dir: string): void
  /** items came back (`paths`): panes showing their folders list again, a list of results they were deleted from has
   *  them again */
  changed(paths: string[]): void
  /** the pane's own keys here (Backspace / Alt+← → back and forward); true when it took it */
  navKey?(e: KeyboardEvent): boolean
  /** the words in the pane's search box (the tab's filter): what the page shows */
  filter(): string
  /** the selection or the count changed: the status bar and the command bar follow */
  changedSelection(): void
  /** the pane's search box takes the keyboard, with `text` typed on to its words (the IME's composition, 入力で絞り込む) */
  toSearchBox(text?: string): void
  /** the words in the search box taken away (Esc); false when there were none */
  clearFilter(): boolean
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

const keyOf = (item: TrashItem): string => `${item.path}|${item.deleted}`
/** the bin's record of an item, as the helper finds it again: by where it was and when it went */
const asked = (items: TrashItem[]): Array<{ path: string; since: number; until: number }> =>
  items.map((x) => ({ path: x.path, since: x.deleted, until: x.deleted }))
// ---- the columns: Explorer's bin has these (更新日時 too, which the bin's record does not keep) ----
type Col = 'name' | 'where' | 'deleted' | 'size' | 'ext'
const COLS: Array<{ key: Col; label: () => string; width: number }> = [
  { key: 'name', label: () => t('名前'), width: 280 },
  // (narrower than the name: 938 px in all, past a pane's width with two of them — R5)
  { key: 'where', label: () => t('元の場所'), width: 200 },
  { key: 'deleted', label: () => t('削除日時'), width: 144 },
  { key: 'size', label: () => t('サイズ'), width: 84 },
  { key: 'ext', label: () => t('種類'), width: 150 }
]
/** how the page was left — widths, order, date groups — kept for the next start, as the folders' list keeps its own
 *  (they went back each time: R5). This viewer's convenience: lost with the browser storage, the defaults come back */
const VIEW_KEY = 'explore-me:trash-view'
const kept = ((): { widths?: Partial<Record<Col, number>>; sortKey?: Col; sortAsc?: boolean; grouped?: boolean } => {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') as Record<string, unknown> | null
    if (!v || typeof v !== 'object') return {}
    const cols = new Set<string>(COLS.map((c) => c.key))
    const w: Partial<Record<Col, number>> = {}
    if (v['widths'] && typeof v['widths'] === 'object')
      for (const [k, n] of Object.entries(v['widths'] as object)) if (cols.has(k) && typeof n === 'number' && n >= 40 && n <= 900) w[k as Col] = Math.round(n)
    return {
      widths: w,
      sortKey: typeof v['sortKey'] === 'string' && cols.has(v['sortKey']) ? (v['sortKey'] as Col) : undefined,
      sortAsc: typeof v['sortAsc'] === 'boolean' ? v['sortAsc'] : undefined,
      grouped: typeof v['grouped'] === 'boolean' ? v['grouped'] : undefined
    }
  } catch {
    return {}
  }
})()
function keepView(): void {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ widths, sortKey, sortAsc, grouped }))
  } catch {
    /* not kept: fine */
  }
}
/** widths dragged on the header's edges (both panes' pages) */
const widths: Partial<Record<Col, number>> = kept.widths ?? {}
const widthOf = (c: Col): number => widths[c] ?? COLS.find((x) => x.key === c)!.width
/** the order (both panes' pages): newest first, as the bin is mostly looked into for what just went */
let sortKey: Col = kept.sortKey ?? 'deleted'
let sortAsc = kept.sortAsc ?? false
/** 今日 / 昨日 / 先週… over the rows, by when they were deleted (the list's own date groups) */
let grouped = kept.grouped ?? true

/** the list's geometry (pane.ts: CELL / CELL_COMPACT, GROUP_HEAD_H, `.list-rows` 6px down, 4 rows drawn past the edges) */
const ROWS_TOP = 6
const GROUP_HEAD_H = 34
const OVERSCAN = 4
const cellH = (): number => (settings.density === 'compact' ? 24 : 30)

interface Band {
  label: string
  start: number
  count: number
  top: number
}

const collator = new Intl.Collator(['ja', 'en'], { numeric: true, sensitivity: 'base' })

/** what the bins held when a page last read them (both panes' pages share it): shown at once, then read again */
let known: TrashItem[] | null = null
/** that read: none of the bins could be read (why), a drive's had more than PER_DRIVE */
let knownError: string | undefined
let knownTruncated = false
/** when a read of the bins last ended */
let readAt = 0
/** the pages made (one per pane): where one is on show, the bins are read again when they change */
const views = new Set<TrashView>()
let pageSeq = 0
let soon = 0

/** The bins changed (a delete to the bin in this app, a step undone or done again), or may have (the window is back from
 *  another app: a delete in Explorer, a drop on MacOS's Dock): read again on the pages on show, once for a burst. (A
 *  restore from the history's page lists every pane again by itself.) */
function readAgainSoon(): void {
  clearTimeout(soon)
  soon = window.setTimeout(() => {
    for (const v of views) if (v.onShow) void v.render()
  }, 250)
}

export class TrashView {
  readonly root = h('div', 'trash')
  private readonly header = h('div', 'list-header')
  private readonly list = h('div', 'list mode-details')
  private readonly spacer = h('div', 'list-spacer')
  private readonly rowsEl = h('div', 'list-rows')
  private readonly emptyEl = h('div', 'list-empty')
  private seq = 0
  /** read once at least (until then the list says it is reading) */
  private read = false
  private items: TrashItem[] = []
  /** what the list shows: filtered by the search box, sorted, grouped */
  private shown: TrashItem[] = []
  private bands: Band[] = []
  /** the selected items (path|deleted) */
  private readonly sel = new Set<string>()
  /** the keyboard's item: its key (it stays on it through a new order), and where it is now */
  private cursorKey: string | null = null
  private cursor = -1
  /** where Shift ranges from: its key too, so it stays on its item through a new order as the folders' does (kept by its
   *  number, a Shift+click after a re-sort ranged from another item — and Delete took those out for good) */
  private anchorKey: string | null = null
  private anchor = -1
  private busy = false
  private readonly rowEls = new Map<string, HTMLElement>()
  private readonly heads = new Map<string, HTMLElement>()
  /** 名前ジャンプ: what was typed, and when */
  private typed = ''
  private typedAt = 0
  /** the keyboard's row's element id (aria-activedescendant): one per page — both panes may show one */
  private readonly cursorId = `trash-cursor-${++pageSeq}`

  constructor(private host: TrashHost) {
    this.list.tabIndex = 0
    this.list.setAttribute('role', 'listbox')
    this.list.setAttribute('aria-multiselectable', 'true')
    this.list.setAttribute('aria-label', t('ごみ箱'))
    // (said when it says something — the bin empty, unreadable: a screen reader heard nothing, R5)
    this.emptyEl.setAttribute('role', 'status')
    this.list.append(this.spacer, this.rowsEl, this.emptyEl)
    this.buildHeader()
    this.root.append(this.header, this.list)
    applyWidths(this.root)
    this.list.addEventListener('keydown', (e) => this.onKey(e))
    this.list.addEventListener('mousedown', (e) => this.onMouseDown(e))
    this.list.addEventListener('contextmenu', (e) => this.onContextMenu(e))
    let scrollRaf = 0
    this.list.addEventListener('scroll', () => {
      // (wider than the pane: the column header moves with the rows, as the folders' does)
      if (this.header.scrollLeft !== this.list.scrollLeft) this.header.scrollLeft = this.list.scrollLeft
      if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0
          this.renderRows()
        })
      }
    })
    new ResizeObserver(() => requestAnimationFrame(() => this.renderRows())).observe(this.list)
    // the wheel over the header scrolls the list (as the folders' header does)
    this.header.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey) return
        e.preventDefault()
        this.list.scrollBy({ top: e.deltaY, left: e.deltaX })
      },
      { passive: false }
    )
    // a press on the header leaves the keyboard with the list (as the folders' header does)
    this.header.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 2) return
      e.preventDefault()
      this.list.focus({ preventScroll: true })
    })
    // the header's right click: the order and the date headings (the columns here are the bin's own, all shown — the
    // folders' header offers its columns there; this one offered nothing: R5)
    this.header.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      showMenu(e.clientX, e.clientY, this.sortMenu())
    })
    if (!views.size) {
      // (the steps, not the history's journal: that one is kept only while 操作の履歴 is on)
      onUndoPushed((e) => {
        if (e.kind === 'trash' || ((e.kind === 'copy' || e.kind === 'move') && e.items.some((i) => i.binned))) readAgainSoon()
      })
      onUndoStepped(readAgainSoon)
      // (not each time the window is clicked into: a read that just ended stands)
      window.addEventListener('focus', () => {
        if (Date.now() - readAt > 3000) readAgainSoon()
      })
    }
    views.add(this)
  }

  /** this page is the one its pane shows, and the pane is on show */
  get onShow(): boolean {
    return this.root.isConnected && this.root.offsetParent !== null
  }

  /** The keyboard to the list (its item stays: Tab back from the other pane, a switch to this tab). */
  focus(): void {
    this.list.focus({ preventScroll: true })
  }

  // ---------- what the pane and the command bar ask ----------
  /** items shown, items selected (the command bar's buttons) */
  get count(): number {
    return this.shown.length
  }
  get pickedCount(): number {
    return this.sel.size
  }
  /** The status bar: "12 個の項目", and what is selected with its size (the folders' words). */
  status(): { text: string; sel: string } {
    if (!this.read) return { text: '', sel: '' }
    let text = t('{n} 個の項目', { n: this.shown.length.toLocaleString() })
    if (this.host.filter().trim()) text += t('（{n} 個中）', { n: this.items.length.toLocaleString() })
    // (more than is read: said — the bin seemed to hold exactly 5,000)
    if (knownTruncated) text += t('（ドライブごとに新しい {n} 個まで表示）', { n: PER_DRIVE.toLocaleString() })
    const picked = this.picked()
    if (!picked.length) return { text, sel: '' }
    const size = picked.reduce((s, x) => s + x.size, 0)
    return { text, sel: t('{n} 個の項目を選択', { n: picked.length.toLocaleString() }) + (size ? `  ${formatSize(size)}` : '') }
  }
  /** Enter or ↓ in the search box: the keyboard to the list, on its first match (selected, as the folders' box does). */
  fromSearchBox(): void {
    this.focus()
    if (this.cursor >= 0 && !this.sel.size) this.selectOnly(this.cursor)
  }
  /** The words in the search box changed: the list from its first match. */
  filterChanged(): void {
    this.sel.clear()
    this.cursorKey = null
    this.cursor = -1
    this.setAnchor(-1)
    this.list.scrollTop = 0
    this.draw()
  }
  selectAll(): void {
    for (const x of this.shown) this.sel.add(keyOf(x))
    this.changed()
  }
  deselectAll(): void {
    this.sel.clear()
    this.changed()
  }
  invertSelection(): void {
    for (const x of this.shown) {
      const k = keyOf(x)
      if (this.sel.has(k)) this.sel.delete(k)
      else this.sel.add(k)
    }
    this.changed()
  }
  /** 削除 (the command bar, Delete): what is selected out of the bin for good (asked first). */
  purgeSelected(): Promise<void> {
    return this.purge(this.picked())
  }
  /** 元の場所に戻す (the command bar): what is selected; with nothing selected (or `all`) every item shown (asked first). */
  async restoreSelected(all = false): Promise<void> {
    const picked = all ? [] : this.picked()
    if (picked.length) return this.restore(picked)
    if (!this.shown.length || this.busy) return
    const ok = await confirm(
      t('すべての項目を元の場所に戻す'),
      t('{n} 個の項目をすべて元の場所に戻します。', { n: this.shown.length.toLocaleString() }),
      t('元の場所に戻す')
    )
    if (ok) await this.restore([...this.shown])
  }
  /** 並べ替え (the command bar, the list's menu): the columns, the direction, the date headings. */
  sortMenu(): MenuItem[] {
    return [
      ...COLS.map((c) => ({ label: c.label(), checked: sortKey === c.key, action: () => this.sortBy(c.key, sortAsc) })),
      { separator: true },
      { label: t('昇順'), checked: sortAsc, action: () => this.sortBy(sortKey, true) },
      { label: t('降順'), checked: !sortAsc, action: () => this.sortBy(sortKey, false) },
      { separator: true },
      { label: t('グループなし'), checked: !grouped, action: () => this.setGrouped(false) },
      { label: t('グループ: {name}', { name: t('削除日時') }), checked: grouped, action: () => this.setGrouped(true) }
    ]
  }

  /** Shown again (a switch to this tab, ⟳, F5): what the bins held last time at once, then read again. */
  async render(): Promise<void> {
    const my = ++this.seq
    if (known) {
      this.items = known
      this.read = true
    }
    this.draw()
    const r = await readBins()
    if (my !== this.seq) return
    known = r.items
    knownError = r.error
    knownTruncated = r.truncated
    this.items = r.items
    this.read = true
    this.draw()
  }

  // ---------- drawing (the folders' list: rows on a pitch, only those near the screen made) ----------
  private buildHeader(): void {
    for (const c of COLS) {
      const col = h('div', `col col-${c.key}`)
      col.dataset['key'] = c.key
      col.append(h('span', 'col-label', c.label()), h('span', 'sort-ind'))
      col.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).classList.contains('col-grip')) return
        // the same column again turns it round; another starts from its own end (dates and sizes: the most first)
        this.sortBy(c.key, sortKey === c.key ? !sortAsc : c.key !== 'deleted' && c.key !== 'size')
      })
      const grip = h('div', 'col-grip')
      grip.title = t('ドラッグで幅を変更（ダブルクリックで既定）')
      grip.addEventListener('mousedown', (e) => this.beginResize(e, c.key))
      grip.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        delete widths[c.key]
        keepView()
        for (const v of views) applyWidths(v.root)
      })
      col.append(grip)
      this.header.append(col)
    }
  }
  private beginResize(down: MouseEvent, key: Col): void {
    down.preventDefault()
    down.stopPropagation()
    const startX = down.clientX
    const startW = widthOf(key)
    document.body.classList.add('resizing')
    const move = (ev: MouseEvent): void => {
      widths[key] = Math.max(key === 'name' || key === 'where' ? 120 : 40, Math.min(900, startW + ev.clientX - startX))
      for (const v of views) applyWidths(v.root)
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing')
      keepView()
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  private sortBy(key: Col, asc: boolean): void {
    sortKey = key
    sortAsc = asc
    keepView()
    for (const v of views) if (v.onShow || v === this) v.draw()
  }
  private setGrouped(on: boolean): void {
    grouped = on
    keepView()
    for (const v of views) if (v.onShow || v === this) v.draw()
  }

  private draw(): void {
    const query = this.host.filter().trim()
    const now = Date.now()
    // the search box's words as the folders' filter reads them (a part of the name, *.jpg, ext:, kind:, size:, date: —
    // date: is when the item was deleted)
    const match = compileFilter(query, now)
    const entry = (x: TrashItem): Entry => Object.assign(stubEntry(x.path, x.isDir, x.deleted), { size: x.size })
    const list = match ? this.items.filter((x) => match(entry(x))) : [...this.items]
    const dir = sortAsc ? 1 : -1
    const names = new Map<TrashItem, string>()
    const parents = new Map<TrashItem, string>()
    for (const x of list) {
      names.set(x, baseName(x.path))
      if (sortKey === 'where') parents.set(x, parentOf(x.path) ?? '')
    }
    const ext = new Map<TrashItem, string>()
    const kindOf = (x: TrashItem): string => {
      let k = ext.get(x)
      if (k === undefined) ext.set(x, (k = typeLabel(stubEntry(x.path, x.isDir))))
      return k
    }
    const byName = (a: TrashItem, b: TrashItem): number => collator.compare(names.get(a)!, names.get(b)!)
    const cmp = (a: TrashItem, b: TrashItem): number => {
      switch (sortKey) {
        case 'deleted':
          return dir * (a.deleted - b.deleted) || byName(a, b)
        case 'size':
          return dir * (a.size - b.size) || byName(a, b)
        case 'where':
          return dir * collator.compare(parents.get(a)!, parents.get(b)!) || byName(a, b)
        case 'ext':
          return dir * collator.compare(kindOf(a), kindOf(b)) || byName(a, b)
        default:
          return dir * byName(a, b) || b.deleted - a.deleted
      }
    }
    list.sort(cmp)
    // date headings: the groups newest first, each keeping the order inside it (the folders' グループで表示)
    this.bands = []
    const pitch = cellH()
    if (grouped && list.length) {
      const slotOf = makeDateSlotter(now)
      const slots = new Map<string, { rank: number; items: TrashItem[] }>()
      for (const x of list) {
        const s = slotOf(x.deleted)
        let g = slots.get(s.label)
        if (!g) slots.set(s.label, (g = { rank: s.rank, items: [] }))
        g.items.push(x)
      }
      const groups = [...slots.entries()].sort((a, b) => a[1].rank - b[1].rank)
      this.shown = []
      let top = 0
      for (const [label, g] of groups) {
        this.bands.push({ label, start: this.shown.length, count: g.items.length, top })
        this.shown.push(...g.items)
        top += GROUP_HEAD_H + g.items.length * pitch
      }
    } else {
      this.shown = list
      if (list.length) this.bands.push({ label: '', start: 0, count: list.length, top: 0 })
    }
    // what is selected is what is shown (a selection hidden by the box's words must not come back with the others)
    const keys = new Set(this.shown.map(keyOf))
    for (const k of this.sel) if (!keys.has(k)) this.sel.delete(k)
    // the keyboard's item where it is now; gone (put back, deleted), the one that took its place
    const at = this.cursorKey ? this.shown.findIndex((x) => keyOf(x) === this.cursorKey) : -1
    this.cursor = at >= 0 ? at : this.shown.length ? Math.max(0, Math.min(this.cursor, this.shown.length - 1)) : -1
    this.cursorKey = this.cursor >= 0 ? keyOf(this.shown[this.cursor]) : null
    // the anchor where its item is now; gone, the keyboard's item
    const from = this.anchorKey ? this.shown.findIndex((x) => keyOf(x) === this.anchorKey) : -1
    if (from >= 0) this.anchor = from
    else this.setAnchor(this.anchor >= 0 ? this.cursor : -1)
    for (const c of this.header.querySelectorAll<HTMLElement>('.col')) {
      const on = c.dataset['key'] === sortKey
      c.classList.toggle('sorted', on)
      c.classList.toggle('desc', on && !sortAsc)
    }
    const last = this.bands[this.bands.length - 1]
    this.spacer.style.height = (last ? last.top + (grouped ? GROUP_HEAD_H : 0) + last.count * pitch : 0) + 'px'
    // (the list keeps the keyboard while it reads and while it is empty: no row has to hold it)
    this.emptyEl.textContent = this.shown.length
      ? ''
      : !this.read
        ? t('ごみ箱を読んでいます…')
        : knownError && !this.items.length
          ? t('ごみ箱を読めませんでした: {message}', { message: knownError })
          : query
            ? t('一致する項目はありません')
            : t('ごみ箱は空です')
    this.emptyEl.classList.toggle('loading', !this.read)
    this.emptyEl.style.display = this.shown.length ? 'none' : ''
    this.renderRows()
    this.host.changedSelection()
  }

  /** where item i's row is, from the top of the rows */
  private yOf(i: number): number {
    const head = grouped ? GROUP_HEAD_H : 0
    for (const b of this.bands) if (i < b.start + b.count) return b.top + head + (i - b.start) * cellH()
    return 0
  }

  private renderRows(): void {
    if (!this.onShow && this.rowEls.size === 0) return
    const pitch = cellH()
    const head = grouped ? GROUP_HEAD_H : 0
    const top = this.list.scrollTop - ROWS_TOP
    const y0 = top - OVERSCAN * pitch
    const y1 = top + this.list.clientHeight + OVERSCAN * pitch
    const wanted = new Set<string>()
    const heads = new Set<string>()
    // (the type names learnt too: a row drawn before Windows named its type is drawn again)
    const sig = `${settings.checkboxes ? 'chk' : ''}|${hideExtensions() ? 'noext' : ''}|${settings.dateFormat}|${settings.sizeFormat}|${typeNamesVersion()}`
    for (const b of this.bands) {
      const rowsTop = b.top + head
      if (rowsTop + b.count * pitch < y0 || b.top > y1) continue
      if (head) {
        heads.add(b.label)
        this.placeHead(b)
      }
      const r0 = Math.max(0, Math.floor((y0 - rowsTop) / pitch))
      const r1 = Math.min(b.count, Math.ceil((y1 - rowsTop) / pitch))
      for (let r = r0; r < r1; r++) {
        const i = b.start + r
        const item = this.shown[i]
        const key = keyOf(item)
        let row = this.rowEls.get(key)
        if (row && row.dataset['sig'] !== sig) {
          row.remove()
          row = undefined
        }
        if (!row) {
          row = this.buildRow(item)
          row.dataset['sig'] = sig
          this.rowEls.set(key, row)
          this.rowsEl.append(row)
        }
        row.dataset['i'] = String(i)
        const selected = this.sel.has(key)
        row.classList.toggle('selected', selected)
        row.classList.toggle('cursor', i === this.cursor)
        row.setAttribute('aria-selected', String(selected))
        if (i === this.cursor) row.id = this.cursorId
        else if (row.id) row.removeAttribute('id')
        row.style.transform = `translateY(${rowsTop + r * pitch}px)`
        wanted.add(key)
      }
    }
    for (const [k, el] of this.rowEls) {
      if (wanted.has(k)) continue
      el.remove()
      this.rowEls.delete(k)
    }
    // a screen reader follows the keyboard's item, as in the folders' list (the keyboard stays on the list: it read
    // nothing as the arrows went down the rows — R5)
    if (document.getElementById(this.cursorId)?.parentElement === this.rowsEl) this.list.setAttribute('aria-activedescendant', this.cursorId)
    else this.list.removeAttribute('aria-activedescendant')
    for (const [label, el] of this.heads) {
      if (heads.has(label)) continue
      el.remove()
      this.heads.delete(label)
    }
  }

  private placeHead(b: Band): void {
    let el = this.heads.get(b.label)
    if (!el) {
      el = h('div', 'group-head')
      el.setAttribute('role', 'heading')
      el.setAttribute('aria-level', '3')
      el.append(h('span', 'gh-label', b.label), h('span', 'gh-count', ''))
      this.heads.set(b.label, el)
      this.rowsEl.append(el)
    }
    el.dataset['start'] = String(b.start)
    el.dataset['count'] = String(b.count)
    const count = el.lastElementChild as HTMLElement
    if (count.textContent !== String(b.count)) count.textContent = String(b.count)
    el.style.transform = `translateY(${b.top}px)`
    el.style.height = GROUP_HEAD_H + 'px'
  }

  private buildRow(item: TrashItem): HTMLElement {
    const row = h('div', 'row')
    row.setAttribute('role', 'option')
    row.dataset['mode'] = 'details'
    const e = stubEntry(item.path, item.isDir)
    const name = h('div', 'col col-name')
    if (settings.checkboxes) name.append(h('span', 'chk'))
    // (the name as a folder shows it: without its extension when Explorer hides them; the whole of it in its tooltip,
    // as a folder's long names have — cut short, it could not be read: R5)
    // (the icon by the item itself in the bin: a shortcut's or a program's own — asked by where it came from, there is
    // no file there, and every one had the plain icon: R5)
    name.append(iconEl(item.bin && !item.isDir ? stubEntry(item.bin, false) : e, 16), h('span', 'name', displayName(e)))
    name.title = baseName(item.path)
    const where = parentOf(item.path) ?? ''
    const whereCell = h('div', 'col col-where', where)
    whereCell.title = where
    const size = h('div', 'col col-size', item.isDir && !item.size ? '' : formatSize(item.size))
    row.append(name, whereCell, h('div', 'col col-deleted', formatDate(item.deleted)), size, h('div', 'col col-ext', typeLabel(e)))
    return row
  }

  // ---------- selection (the folders' ways: click, Ctrl, Shift, the keys) ----------
  private picked(): TrashItem[] {
    return this.shown.filter((x) => this.sel.has(keyOf(x)))
  }
  /** what an action acts on: the selection, else the keyboard's item */
  private targets(): TrashItem[] {
    const picked = this.picked()
    if (picked.length) return picked
    const one = this.shown[this.cursor]
    return one ? [one] : []
  }
  private setCursor(i: number): void {
    this.cursor = i
    this.cursorKey = i >= 0 && this.shown[i] ? keyOf(this.shown[i]) : null
  }
  private setAnchor(i: number): void {
    this.anchor = i
    this.anchorKey = i >= 0 && this.shown[i] ? keyOf(this.shown[i]) : null
  }
  private selectOnly(i: number): void {
    this.sel.clear()
    this.sel.add(keyOf(this.shown[i]))
    this.setCursor(i)
    this.setAnchor(i)
    this.changed(i)
  }
  private toggle(i: number): void {
    const k = keyOf(this.shown[i])
    if (this.sel.has(k)) this.sel.delete(k)
    else this.sel.add(k)
    this.setCursor(i)
    this.setAnchor(i)
    this.changed(i)
  }
  /** from the anchor to i; `add`: on top of what is selected (Ctrl+Shift) */
  private selectRange(i: number, add: boolean): void {
    const from = this.anchor >= 0 ? this.anchor : Math.max(0, this.cursor)
    if (!add) this.sel.clear()
    for (let k = Math.min(from, i); k <= Math.max(from, i); k++) this.sel.add(keyOf(this.shown[k]))
    if (this.anchor < 0) this.setAnchor(from)
    this.setCursor(i)
    this.changed(i)
  }
  /** a group's heading pressed: its items — with Ctrl or Shift on top of what is selected (Ctrl takes a group selected
   *  whole back out), as the folders' headings do */
  private selectGroup(head: HTMLElement, mods: { ctrl: boolean; shift: boolean }): void {
    const start = Number(head.dataset['start'])
    const count = Number(head.dataset['count'])
    const keys = this.shown.slice(start, start + count).map(keyOf)
    if (!mods.ctrl && !mods.shift) this.sel.clear()
    if (mods.ctrl && keys.every((k) => this.sel.has(k))) for (const k of keys) this.sel.delete(k)
    else for (const k of keys) this.sel.add(k)
    this.setCursor(start)
    this.setAnchor(start)
    this.changed()
  }
  /** The rows say what is selected now; `show`: that item into view. */
  private changed(show?: number): void {
    if (show !== undefined) this.scrollTo(show)
    this.renderRows()
    this.host.changedSelection()
  }
  private scrollTo(i: number): void {
    const pitch = cellH()
    const y = this.yOf(i) + ROWS_TOP
    // (the first item of a group brings its heading along)
    const head = grouped && this.bands.some((b) => b.start === i) ? GROUP_HEAD_H : 0
    if (y - head < this.list.scrollTop) this.list.scrollTop = y - head - 2
    else if (y + pitch > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = y + pitch - this.list.clientHeight + 8
  }

  private onMouseDown(e: MouseEvent): void {
    if (e.button !== 0 && e.button !== 2) return
    // (the scroll bars are no part of the list)
    const r = this.list.getBoundingClientRect()
    if (e.clientX >= r.left + this.list.clientWidth || e.clientY >= r.top + this.list.clientHeight) return
    e.preventDefault()
    this.list.focus({ preventScroll: true })
    const target = e.target as HTMLElement
    const head = target.closest<HTMLElement>('.group-head')
    if (head) {
      // a group's heading selects its items (as in Explorer)
      if (e.button === 0) this.selectGroup(head, { ctrl: e.ctrlKey, shift: e.shiftKey })
      return
    }
    const row = target.closest<HTMLElement>('.row')
    const i = row ? Number(row.dataset['i']) : -1
    // (where the press came: a row half in sight is brought into view by it)
    const before = { sel: new Set(this.sel), left: this.list.scrollLeft, top: this.list.scrollTop }
    if (i < 0 || !this.shown[i]) {
      // the empty part: nothing selected
      if (e.button === 0 && !e.ctrlKey && !e.shiftKey && this.sel.size) this.deselectAll()
    } else if (e.button === 2) {
      // the right button keeps a selection the item is in (its menu is for all of them)
      return this.sel.has(keyOf(this.shown[i])) ? (this.setCursor(i), this.changed()) : this.selectOnly(i)
    } else if (e.shiftKey) this.selectRange(i, e.ctrlKey)
    else if (e.ctrlKey || target.closest('.chk')) this.toggle(i)
    else this.selectOnly(i)
    // 範囲選択: a drag from here — from a row too: they are not dragged anywhere, and with two panes the columns fill
    // the list's width, leaving no empty part to start one from (the user: 「ごみ箱で範囲選択できるようにしてください」)
    if (e.button === 0 && !e.shiftKey && !target.closest('.chk')) this.beginMarquee(e, e.ctrlKey ? before.sel : new Set(), before)
  }

  /** The rubber band (marquee.ts) from a left press: rows by their place, as they are drawn (the ones off screen have no
   *  element). Ctrl turns over what it touches, on top of what was selected before the press. */
  private beginMarquee(down: MouseEvent, base: Set<string>, at: { left: number; top: number }): void {
    startMarquee(
      down,
      base,
      down.ctrlKey,
      {
        scroller: this.list,
        rowsTop: ROWS_TOP,
        rowsHeight: () => {
          const last = this.bands[this.bands.length - 1]
          return last ? last.top + (grouped ? GROUP_HEAD_H : 0) + last.count * cellH() : 0
        },
        selected: () => this.sel,
        hits: (_x0, y0, _x1, y1) => {
          const pitch = cellH()
          const head = grouped ? GROUP_HEAD_H : 0
          const out: string[] = []
          for (const b of this.bands) {
            const rowsTop = b.top + head
            if (rowsTop + b.count * pitch < y0 || rowsTop > y1) continue
            const r0 = Math.max(0, Math.floor((y0 - rowsTop) / pitch))
            const r1 = Math.min(b.count - 1, Math.floor((y1 - rowsTop) / pitch))
            for (let r = r0; r <= r1; r++) out.push(keyOf(this.shown[b.start + r]))
          }
          return out
        },
        select: (keys) => {
          this.sel.clear()
          for (const k of keys) this.sel.add(k)
          this.changed()
        },
        end: (how) => {
          if (how !== 'drawn') return
          // the keyboard into what it selected (its first item), as in the folders' list
          const first = this.shown.findIndex((x) => this.sel.has(keyOf(x)))
          if (first < 0) return
          this.setCursor(first)
          this.setAnchor(first)
          this.changed()
        }
      },
      at
    )
  }

  private onContextMenu(e: MouseEvent): void {
    e.preventDefault()
    const row = (e.target as HTMLElement).closest('.row')
    if (row) this.itemMenu(e.clientX, e.clientY)
    else this.backgroundMenu(e.clientX, e.clientY)
  }
  /** the menu of the selected items (a right press selected the item when it was not) */
  private itemMenu(x: number, y: number): void {
    const many = this.targets()
    if (!many.length) return
    showMenu(x, y, [
      { label: t('元の場所に戻す'), icon: G.binRestore, action: () => void this.restore(many) },
      { label: t('元の場所を開く'), icon: G.open, disabled: many.length > 1, action: () => this.reveal(many[0]) },
      { separator: true },
      { label: t('完全に削除'), icon: G.delete, danger: true, shortcut: 'Delete', action: () => void this.purge(many) }
    ])
  }
  private backgroundMenu(x: number, y: number): void {
    showMenu(x, y, [
      { label: t('並べ替え'), icon: G.sort, submenu: () => this.sortMenu() },
      { label: t('最新の情報に更新'), icon: G.refresh, shortcut: 'F5', action: () => void this.render() },
      { separator: true },
      { label: t('すべて選択'), icon: G.selectAll, shortcut: 'Ctrl+A', disabled: !this.shown.length, action: () => this.selectAll() },
      { separator: true },
      { label: t('すべての項目を元の場所に戻す'), icon: G.binRestore, disabled: !this.shown.length || this.busy, action: () => void this.restoreAll() },
      { label: t('ごみ箱を空にする'), icon: G.binEmpty, danger: true, disabled: !this.items.length || this.busy, action: () => void this.empty() }
    ])
  }
  private async restoreAll(): Promise<void> {
    await this.restoreSelected(true)
  }

  private onKey(e: KeyboardEvent): void {
    if (this.host.navKey?.(e)) return
    const n = this.shown.length
    const k = e.key
    const move = (to: number): void => {
      e.preventDefault()
      // (not on to the window: Ctrl+PgDn moved the keyboard here and switched the tab there — a folder's list only moves)
      e.stopPropagation()
      if (!n) return
      to = Math.max(0, Math.min(n - 1, to))
      // Shift stretches the selection, Ctrl moves the keyboard alone (the folders' way, then Ctrl+Space picks)
      if (e.shiftKey) this.selectRange(to, e.ctrlKey)
      else if (e.ctrlKey) {
        this.setCursor(to)
        this.changed(to)
      } else this.selectOnly(to)
    }
    if (!e.altKey) {
      const page = Math.max(1, Math.floor(this.list.clientHeight / cellH()) - 1)
      if (k === 'ArrowDown') return move(this.cursor < 0 ? 0 : this.cursor + 1)
      if (k === 'ArrowUp') return move(this.cursor < 0 ? 0 : this.cursor - 1)
      if (k === 'Home') return move(0)
      if (k === 'End') return move(n - 1)
      if (k === 'PageDown') return move(this.cursor + page)
      if (k === 'PageUp') return move(this.cursor - page)
    }
    const low = k.toLowerCase()
    const ctrl = e.ctrlKey && !e.altKey
    const recentTyping = performance.now() - this.typedAt < settings.tuning.typeAheadMs && this.typed
    // the IME composing with the list's keyboard: the search box takes the composition, as a folder's does (しゃしん went
    // nowhere)
    if (k === 'Process') return this.host.toSearchBox()
    if (k === ' ' && !e.altKey && !recentTyping) {
      e.preventDefault()
      if (this.cursor < 0) return
      // Ctrl+Space turns the item over; Space selects it alone, as the folders' list does on a folder (and Explorer) — it
      // was added to what was selected here. A selection it is in already stays as it is
      if (e.ctrlKey) this.toggle(this.cursor)
      else if (!this.sel.has(keyOf(this.shown[this.cursor]))) this.selectOnly(this.cursor)
      return
    }
    if (ctrl && !e.shiftKey && low === 'a') return e.preventDefault(), this.selectAll()
    if (ctrl && e.shiftKey && low === 'a') return e.preventDefault(), this.deselectAll()
    if (ctrl && !e.shiftKey && low === 'i') return e.preventDefault(), this.invertSelection()
    // Esc: the search box's words first, then the selection (as in a folder's list)
    if (k === 'Escape' && this.host.clearFilter()) return e.preventDefault()
    if (k === 'Escape' && this.sel.size) return e.preventDefault(), this.deselectAll()
    // Delete (and Shift+Delete): what is selected out of the bin for good, asked first — not the keyboard's item alone, as
    // in a folder (the first row went when nothing was picked: R5)
    if (k === 'Delete' && !e.ctrlKey && !e.altKey) return e.preventDefault(), void this.purge(this.picked())
    if (k === 'F5' && !e.ctrlKey && !e.altKey && !e.shiftKey) return e.preventDefault(), void this.render()
    if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) {
      e.preventDefault()
      // the keyboard's item brought into view and selected first, as a folder's list does: scrolled away, its row was not
      // drawn and the bin's own menu came up; unselected, the menu's 完全に削除 took an item nobody had picked
      if (this.cursor >= 0 && this.shown[this.cursor]) {
        this.scrollTo(this.cursor)
        this.renderRows()
        if (!this.sel.has(keyOf(this.shown[this.cursor]))) this.selectOnly(this.cursor)
      }
      const row = this.cursor >= 0 ? this.rowEls.get(keyOf(this.shown[this.cursor])) : undefined
      const b = (row ?? this.list).getBoundingClientRect()
      if (row && this.targets().length) this.itemMenu(b.left + 40, b.bottom)
      else this.backgroundMenu(b.left + 40, b.top + 8)
      return
    }
    // 名前ジャンプ: letters go to the next item whose name starts so (the folders' and Explorer's) — or, with 入力で絞り込む
    // (設定 → 操作), into the search box as in a folder's list
    if (!e.ctrlKey && !e.altKey && !e.metaKey && k.length === 1 && (k !== ' ' || recentTyping)) {
      e.preventDefault()
      if (settings.typeToFilter) return this.host.toSearchBox(k)
      this.jump(k)
    }
  }
  private jump(ch: string): void {
    const now = performance.now()
    this.typed = now - this.typedAt > settings.tuning.typeAheadMs ? ch : this.typed + ch
    this.typedAt = now
    const n = this.shown.length
    if (!n) return
    const q = fold(this.typed)
    // the same letter again and again: on to the next item with it
    const again = this.typed.length > 1 && [...this.typed].every((c) => c === ch)
    const from = this.typed.length === 1 || again ? this.cursor + 1 : Math.max(0, this.cursor)
    for (let k = 0; k < n; k++) {
      const i = (from + k) % n
      if (fold(baseName(this.shown[i].path)).startsWith(again ? fold(ch) : q)) return this.selectOnly(i)
    }
  }

  // ---------- the actions ----------
  private reveal(item: TrashItem): void {
    const dir = parentOf(item.path)
    if (dir) this.host.reveal(dir)
  }

  /** The work of an action, one at a time; the bins are read again after it. */
  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.host.changedSelection()
    try {
      await work()
    } finally {
      this.busy = false
      this.host.changedSelection()
      await this.render()
      // (the other pane's page too: both on the bin, one emptied it and the other went on listing it all — R5)
      for (const v of views) if (v !== this && v.onShow) void v.render()
    }
  }

  /** What left the bin leaves the page at once (the keyboard on the item after it, selected), before a word on the rest
   *  and before the bins are read again. */
  private drop(gone: TrashItem[]): void {
    if (!gone.length) return
    const keys = new Set(gone.map(keyOf))
    for (const k of keys) this.sel.delete(k)
    // the keyboard on the item after what went, else the one before (the folders' survivorAfter): kept by its number, it
    // landed as many rows on as went, off the screen, and the next Delete asked about an item nobody was looking at (R5)
    const moved = !!this.cursorKey && keys.has(this.cursorKey)
    if (moved) {
      const stays = (x: TrashItem): boolean => !keys.has(keyOf(x))
      const next = this.shown.slice(this.cursor + 1).find(stays) ?? this.shown.slice(0, Math.max(0, this.cursor)).reverse().find(stays)
      this.cursorKey = next ? keyOf(next) : null
      this.setAnchor(-1)
    }
    known = this.items = this.items.filter((x) => !keys.has(keyOf(x)))
    this.draw()
    if (this.cursor < 0) return
    // …and selected, as a folder's list selects the item after a delete: left unselected, Delete did nothing, and
    // 元の場所に戻す under the pointer turned into すべて元の場所に戻す — a second press asked to restore the whole bin
    if (moved && !this.sel.size) this.sel.add(keyOf(this.shown[this.cursor]))
    this.setAnchor(this.cursor)
    this.scrollTo(this.cursor)
    this.changed()
  }

  /** 元の場所に戻す: with the bin's own restore (and the カラーラベル they had); what could not, said. */
  private restore(items: TrashItem[]): Promise<void> {
    if (!items.length) return Promise.resolve()
    return this.run(async () => {
      let r: RestoreResult
      // a long one says so, as 完全に削除 does (the buttons only went dim while it ran)
      const toast = new ProgressToast(items.length === 1 ? t('「{name}」を元の場所に戻しています', { name: baseName(items[0].path) }) : t('{n} 個の項目を元の場所に戻しています', { n: items.length }), null, 600)
      toast.busy(t('しばらくお待ちください…'))
      try {
        r = await api.fs.restoreTrash(asked(items))
      } catch (err) {
        await alert(t('元の場所に戻せませんでした'), (err as Error).message)
        return
      } finally {
        toast.dismiss()
      }
      const answer = restoreAnswers(items, r)
      const done = items.filter((_, k) => answer[k] === 'restored')
      if (done.length) {
        const labels = labelsOfMany(done)
        batchLabelChanges(() => {
          for (const list of labels) for (const [p, c] of list) setLabel([p], c)
        })
        forgetRestored(done)
        // (Ctrl+Z's stack too: its delete of these went on offering them — UC-02, R5)
        forgetPutBack(done)
        this.drop(done)
        infoToast(done.length === 1 ? t('元の場所に戻しました: {label}', { label: baseName(done[0].path) }) : t('{n} 個の項目を元の場所に戻しました', { n: done.length }))
        this.host.changed(done.map((x) => x.path))
      }
      const left = items.map((x, k) => ({ x, a: answer[k] })).filter((l) => l.a !== 'restored')
      if (!left.length) return
      const lines = left.slice(0, 8).map((l) => `${baseName(l.x.path)}: ${restoreWhy(l.a)}`)
      if (left.length > 8) lines.push(t('…他 {n} 件', { n: left.length - 8 }))
      const title = done.length ? t('一部を元の場所に戻せませんでした') : t('元の場所に戻せませんでした')
      // an item of the same name where it goes: that folder offered, to rename or move the one there and try again (it
      // ended at the message: R5)
      const blocked = left.find((l) => l.a === 'blocked')
      const where = blocked ? parentOf(blocked.x.path) : null
      if (!where) return void (await alert(title, lines.join('\n')))
      const v = await modal({
        title,
        body: (c) => c.append(h('p', 'dialog-text', lines.join('\n')), h('p', 'dialog-note', t('元の場所にある項目の名前を変えるか移動してから、もう一度戻してください。'))),
        buttons: [
          { label: t('閉じる'), value: 'cancel' },
          { label: t('元の場所を開く'), value: 'open', primary: true }
        ]
      })
      if (v === 'open') this.host.reveal(where)
    })
  }

  /** 完全に削除: out of the bin for good, asked first (as any delete for good is). */
  private async purge(items: TrashItem[]): Promise<void> {
    if (!items.length || this.busy) return
    if (!(await askRemovePermanent(items.map((x) => x.path)))) return
    await this.run(async () => {
      let r: PurgeResult
      // a long one says so, as a delete does (thousands went with nothing on screen: R5); no 中止 — the helper deletes
      // each item's pair of files in one go
      const toast = new ProgressToast(items.length === 1 ? t('「{name}」を完全に削除しています', { name: baseName(items[0].path) }) : t('{n} 個の項目を完全に削除しています', { n: items.length }), null, 600)
      toast.busy(t('しばらくお待ちください…'))
      try {
        r = await api.fs.purgeTrash(asked(items))
      } catch (err) {
        await alert(t('削除できませんでした'), (err as Error).message)
        return
      } finally {
        toast.dismiss()
      }
      const answer = binAnswers(items, r.each, (p) =>
        r.deleted.some((x) => isSamePath(x, p)) ? 'deleted' : r.missing.some((x) => isSamePath(x, p)) ? 'missing' : 'failed'
      )
      const done = items.filter((_, k) => answer[k] === 'deleted')
      if (done.length) {
        // (gone for good: Ctrl+Z's deletes no longer have them to bring back — the next Ctrl+Z went for them and said it
        // could not)
        forgetPurged(done)
        forgetPutBack(done)
        this.drop(done)
        infoToast(done.length === 1 ? t('完全に削除しました: {label}', { label: baseName(done[0].path) }) : t('{n} 個の項目を完全に削除しました', { n: done.length }))
      }
      const left = items.map((x, k) => ({ x, a: answer[k] })).filter((l) => l.a !== 'deleted')
      if (!left.length) return
      const lines = left.slice(0, 8).map((l) => `${baseName(l.x.path)}: ${l.a === 'missing' ? t('ごみ箱に見つかりません') : t('ごみ箱から削除できませんでした')}`)
      if (left.length > 8) lines.push(t('…他 {n} 件', { n: left.length - 8 }))
      await alert(done.length ? t('一部を削除できませんでした') : t('削除できませんでした'), lines.join('\n'))
    })
  }

  /** ごみ箱を空にする: every drive's bin, asked first with how much goes. */
  async empty(): Promise<void> {
    if (!this.items.length || this.busy) return
    const { count, size } = trashTotals(this.items)
    const ok = await confirm(
      t('ごみ箱を空にする'),
      // (more than is read: no count — it said 5,000 and emptied them all, a question that cannot be undone, R5)
      knownTruncated
        ? t('ごみ箱のすべての項目（{n} 個の項目より多く）を完全に削除します。この操作は元に戻せません。', { n: count.toLocaleString() })
        : t('ごみ箱の {n} 個の項目（{size}）を完全に削除します。この操作は元に戻せません。', { n: count.toLocaleString(), size: formatSize(size) }),
      t('ごみ箱を空にする'),
      true
    )
    if (!ok) return
    await this.run(async () => {
      let r: { ok: boolean; dryRun?: boolean; error?: string }
      try {
        r = await api.fs.emptyTrash()
      } catch (err) {
        await alert(t('ごみ箱を空にできませんでした'), (err as Error).message)
        return
      }
      if (!r.ok) await alert(t('ごみ箱を空にできませんでした'), r.error ?? '')
      else if (r.dryRun) infoToast(t('試験の実行のため、ごみ箱は空にしていません'))
      else {
        forgetAllTrashed()
        forgetPutBack(this.items)
        this.drop(this.items)
        infoToast(t('ごみ箱を空にしました'))
      }
    })
  }
  /** something to empty, and nothing under way (the command bar's button) */
  get canEmpty(): boolean {
    return this.items.length > 0 && !this.busy
  }
}

/** The columns' widths on a page (its header and rows take them from --cols; the row's band ends at --details-max). */
function applyWidths(root: HTMLElement): void {
  root.style.setProperty('--cols', COLS.map((c) => `${widthOf(c.key)}px`).join(' '))
  root.style.setProperty('--details-max', COLS.reduce((s, c) => s + widthOf(c.key), 0) + 'px')
}

/** what is read of a drive's bin at most (its newest: TrashList.cs sorts before it cuts) */
const PER_DRIVE = 5000

/**
 * Every fixed drive's bin of this user, in one list (a drive that cannot be read gives none: the others still show).
 * `error`: none could be read (the helper not running): said instead of 「ごみ箱は空です」, which it said, the empty
 * button off too (R5). `truncated`: a drive had more than PER_DRIVE — said, as the count 空にする asks with (it empties
 * them all) is short then (R5). Windows' type names for what is in it asked for here: no listing brings them (R5).
 */
async function readBins(): Promise<{ items: TrashItem[]; error?: string; truncated: boolean }> {
  try {
    const drives = await api.fs.drives().catch((err: Error) => err)
    if (drives instanceof Error) return { items: [], error: drives.message, truncated: false }
    const fixed = drives.filter((d) => (d.type === 3 || d.type === undefined) && /^[A-Za-z]:\\$/.test(d.path))
    let error: string | undefined
    let ok = 0
    const lists = await Promise.all(
      fixed.map((d) =>
        api.fs.trashList(d.path, PER_DRIVE + 1).then(
          (list) => (ok++, list),
          (err: Error): TrashItem[] => ((error ??= err.message), [])
        )
      )
    )
    const truncated = lists.some((l) => l.length > PER_DRIVE)
    const items = mergeTrash(lists.map((l) => l.slice(0, PER_DRIVE)))
    const keys = [...new Set(items.map((x) => typeKey(x.isDir, baseName(x.path))))].filter((k) => !typeNameKnown(k))
    if (keys.length) rememberTypeNames(await api.fs.typeNames(keys).catch(() => undefined))
    return { items, truncated, ...(fixed.length && !ok && error ? { error } : {}) }
  } finally {
    readAt = Date.now()
  }
}
