// ごみ箱 (0.16): the recycle bin as a page in a tab, as Explorer shows it as a place of its own — every fixed drive's bin
// of this user, newest first under date headings, each item with where it came from, when it went and how big it was.
// Items are put back (元の場所に戻す: the bin's own restore, as the history's page does it), deleted for good (完全に削除)
// or all at once (ごみ箱を空にする), each asked first. Opened from the navigation pane, the address bar (ごみ箱,
// shell:RecycleBinFolder) and other apps (`Bipane.exe shell:RecycleBinFolder`: MacOS's Dock).
import type { PurgeResult, RestoreResult, TrashItem } from '@shared/types'
import { t } from '@shared/i18n'
import { fold } from '@shared/textmatch'
import { mergeTrash, trashTotals } from '@shared/trash'
import { api } from './api'
import { alert, confirm, infoToast } from './dialog'
import { baseName, formatDate, formatSize, isSamePath, parentOf, stubEntry } from './format'
import { G } from './glyphs'
import { dateSlot } from './groups'
import { labelsOf } from './history-panel'
import { iconEl } from './icons'
import { forgetRestored } from './journal'
import { batchLabelChanges, setLabel } from './labels'
import { showMenu, svgIcon, type MenuItem } from './menu'
import { askRemovePermanent } from './ops'
import { onUndoPushed, onUndoStepped } from './undo'

export interface TrashHost {
  /** 元の場所を開く: the folder an item came from (the item itself is not there: nothing to select) */
  reveal(dir: string): void
  /** items came back: panes showing their folders list again */
  changed(): void
  /** the pane's own keys here (Backspace / Alt+← → back and forward); true when it took it */
  navKey?(e: KeyboardEvent): boolean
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

/** what the bins held when a page last read them (both panes' pages share it): shown at once, then read again */
let known: TrashItem[] | null = null
/** when a read of the bins last ended */
let readAt = 0
/** the pages made (one per pane): where one is on show, the bins are read again when they change */
const views = new Set<TrashView>()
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
  private seq = 0
  private items: TrashItem[] = []
  private shown: TrashItem[] = []
  /** the ticked items (path|deleted) */
  private readonly picked = new Set<string>()
  private busy = false
  private readonly sub = h('div', 'hgreet-sub', '')
  private readonly filter = h('input', 'input trash-filter')
  private readonly pickAll = h('input', 'hist-pick-all')
  private readonly restoreBtn = h('button', 'btn', '')
  private readonly purgeBtn = h('button', 'btn', '')
  private readonly emptyBtn = h('button', 'btn danger trash-empty', t('ごみ箱を空にする'))
  private readonly list = h('div', 'trash-list')

  constructor(private host: TrashHost) {
    this.root.tabIndex = -1
    const greet = h('div', 'hgreet')
    greet.append(h('div', 'hgreet-title', t('ごみ箱')), this.sub)
    this.filter.placeholder = t('絞り込み')
    this.filter.spellcheck = false
    this.filter.setAttribute('aria-label', t('絞り込み'))
    this.filter.addEventListener('input', () => this.draw())
    this.pickAll.type = 'checkbox'
    const pickAllLabel = h('label', 'hist-check')
    pickAllLabel.append(this.pickAll, document.createTextNode(t('すべて選ぶ')))
    this.pickAll.addEventListener('change', () => {
      for (const x of this.shown) {
        if (this.pickAll.checked) this.picked.add(keyOf(x))
        else this.picked.delete(keyOf(x))
      }
      this.sync()
    })
    this.restoreBtn.addEventListener('click', () => void this.restore(this.pickedItems()))
    this.purgeBtn.addEventListener('click', () => void this.purge(this.pickedItems()))
    this.emptyBtn.addEventListener('click', () => void this.empty())
    const bar = h('div', 'trash-bar')
    bar.append(pickAllLabel, this.restoreBtn, this.purgeBtn, h('span', 'trash-gap'), this.filter, this.emptyBtn)
    this.list.setAttribute('role', 'list')
    this.list.setAttribute('aria-label', t('ごみ箱'))
    this.root.append(greet, bar, this.list)
    this.root.addEventListener('keydown', (e) => this.onKey(e))
    this.sync()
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

  /** The keyboard to the row it was on, else the first row (Tab back from the other pane, a switch to this tab). */
  focus(): void {
    const rows = this.rows()
    const at = this.lastKey ? rows.find((r) => r.dataset['key'] === this.lastKey) : undefined
    const row = at ?? rows[0]
    ;(row?.querySelector<HTMLElement>('.hist-pick') ?? this.filter).focus({ preventScroll: true })
  }
  private lastKey: string | null = null

  private rows(): HTMLElement[] {
    return [...this.list.querySelectorAll<HTMLElement>('.hist-row')]
  }
  private pickedItems(): TrashItem[] {
    return this.shown.filter((x) => this.picked.has(keyOf(x)))
  }

  private onKey(e: KeyboardEvent): void {
    if (e.target === this.filter) {
      // Esc in the box: its words go first, as the list's filter does
      if (e.key === 'Escape' && this.filter.value) {
        e.preventDefault()
        this.filter.value = ''
        this.draw()
      }
      return
    }
    if (this.host.navKey?.(e)) return
    const rows = this.rows()
    const row = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.hist-row') ?? null
    const at = row ? rows.indexOf(row) : -1
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey) {
      e.preventDefault()
      const next = rows[Math.max(0, Math.min(rows.length - 1, at < 0 ? 0 : at + (e.key === 'ArrowDown' ? 1 : -1)))]
      next?.querySelector<HTMLElement>('.hist-pick')?.focus()
      next?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (e.key === 'a' && e.ctrlKey && !e.altKey) {
      e.preventDefault()
      this.pickAll.checked = true
      this.pickAll.dispatchEvent(new Event('change'))
      return
    }
    // Delete: the ticked items, or the one the keyboard is on — out of the bin for good (asked first)
    if (e.key === 'Delete') {
      const items = this.pickedItems()
      const one = row ? this.shown.find((x) => keyOf(x) === row.dataset['key']) : undefined
      if (items.length || one) {
        e.preventDefault()
        void this.purge(items.length ? items : [one!])
      }
    }
  }

  /** Shown again (a switch to this tab, ⟳, F5): what the bins held last time at once, then read again. */
  async render(): Promise<void> {
    const my = ++this.seq
    if (known) {
      this.items = known
      this.draw()
    } else {
      this.list.replaceChildren(h('div', 'hist-empty', t('ごみ箱を読んでいます…')))
      this.sub.textContent = ''
    }
    const items = await readBins()
    if (my !== this.seq) return
    known = items
    this.items = items
    this.draw()
  }

  private draw(): void {
    const q = fold(this.filter.value.trim())
    const now = Date.now()
    const rows: HTMLElement[] = []
    let group = ''
    this.shown = []
    for (const item of this.items) {
      if (q && !fold(item.path).includes(q)) continue
      this.shown.push(item)
      const g = dateSlot(item.deleted, now).label
      if (g !== group) {
        const head = h('div', 'hist-group', (group = g))
        head.setAttribute('role', 'listitem')
        rows.push(head)
      }
      rows.push(this.row(item))
    }
    // (what is ticked is what is shown: a tick hidden by the box's words must not come back with the others)
    const keys = new Set(this.shown.map(keyOf))
    for (const k of this.picked) if (!keys.has(k)) this.picked.delete(k)
    // the keyboard stays on the row it was on (the rows are made anew)
    const had = document.activeElement as HTMLElement | null
    const hadRow = had && this.list.contains(had) ? had.closest<HTMLElement>('.hist-row') : null
    const hadKey = hadRow?.dataset['key']
    const hadIndex = hadRow ? this.rows().indexOf(hadRow) : -1
    const kind = ['hist-pick', 'hist-icon-btn', 'btn'].find((c) => had?.classList.contains(c))
    const kindSel = kind ? '.' + kind : '.hist-pick'
    this.list.replaceChildren(
      ...(rows.length
        ? rows
        : [h('div', 'hist-empty', q ? t('一致する項目はありません') : this.items.length ? '' : t('ごみ箱は空です'))])
    )
    if (hadRow) {
      const all = this.rows()
      const same = all.find((r) => r.dataset['key'] === hadKey) ?? all[Math.min(hadIndex, all.length - 1)]
      ;(same?.querySelector<HTMLElement>(kindSel) ?? same?.querySelector<HTMLElement>('.hist-pick') ?? this.filter).focus({ preventScroll: true })
    }
    const { count, size } = trashTotals(this.items)
    this.sub.textContent = count ? t('{n} 項目・{size}', { n: count.toLocaleString(), size: formatSize(size) }) : t('ごみ箱は空です')
    this.sync()
  }

  private row(item: TrashItem): HTMLElement {
    const key = keyOf(item)
    const row = h('div', 'hist-row pickable')
    row.setAttribute('role', 'listitem')
    row.dataset['key'] = key
    const box = h('input', 'hist-pick')
    box.type = 'checkbox'
    box.dataset['key'] = key
    box.checked = this.picked.has(key)
    box.setAttribute('aria-label', t('選ぶ: {name}', { name: baseName(item.path) }))
    box.addEventListener('change', () => {
      if (box.checked) this.picked.add(key)
      else this.picked.delete(key)
      this.sync()
    })
    box.addEventListener('focus', () => (this.lastKey = key))
    const icon = h('span', 'hist-icon')
    icon.append(iconEl(stubEntry(item.path, item.isDir), 16))
    const main = h('div', 'hist-main')
    main.append(h('div', 'hist-title', baseName(item.path)), h('div', 'hist-detail', [parentOf(item.path) ?? '', formatSize(item.size)].filter(Boolean).join(' · ')))
    main.title = item.path
    const acts = h('div', 'hist-acts')
    // (元の場所に戻す: 元に戻す is the undo of a step elsewhere in the app — "Undo" in English)
    const back = h('button', 'btn', t('元の場所に戻す'))
    back.addEventListener('click', () => void this.restore([item]))
    const place = h('button', 'hist-icon-btn')
    place.title = t('元の場所を開く')
    place.setAttribute('aria-label', t('元の場所を開く'))
    place.append(svgIcon(G.open))
    place.addEventListener('click', () => this.reveal(item))
    acts.append(back, place)
    row.append(box, icon, main, h('span', 'hist-time', formatDate(item.deleted)), acts)
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      // the ticked items when this one is among them, else this one
      const many = this.picked.has(key) ? this.pickedItems() : [item]
      const items: MenuItem[] = [
        { label: many.length > 1 ? t('選んだ {n} 項目を元の場所に戻す', { n: many.length }) : t('元の場所に戻す'), icon: G.binRestore, action: () => void this.restore(many) },
        { label: t('元の場所を開く'), icon: G.open, disabled: many.length > 1, action: () => this.reveal(item) },
        { separator: true },
        { label: t('完全に削除'), icon: G.delete, danger: true, action: () => void this.purge(many) }
      ]
      showMenu(e.clientX, e.clientY, items)
    })
    return row
  }

  /** The buttons and the tick for all, for what is ticked now. */
  private sync(): void {
    const n = this.pickedItems().length
    this.restoreBtn.textContent = n ? t('選んだ {n} 項目を元の場所に戻す', { n }) : t('選んだ項目を元の場所に戻す')
    this.purgeBtn.textContent = n ? t('選んだ {n} 項目を完全に削除', { n }) : t('選んだ項目を完全に削除')
    this.restoreBtn.disabled = this.purgeBtn.disabled = !n || this.busy
    this.emptyBtn.disabled = !this.items.length || this.busy
    this.pickAll.checked = n > 0 && n === this.shown.length
    this.pickAll.indeterminate = n > 0 && n < this.shown.length
    this.pickAll.disabled = !this.shown.length
    for (const box of this.list.querySelectorAll<HTMLInputElement>('.hist-pick')) box.checked = this.picked.has(box.dataset['key'] ?? '')
  }

  private reveal(item: TrashItem): void {
    const dir = parentOf(item.path)
    if (dir) this.host.reveal(dir)
  }

  /** The work of a button, one at a time; the bins are read again after it. */
  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.sync()
    try {
      await work()
    } finally {
      this.busy = false
      this.sync()
      await this.render()
    }
  }

  /** What left the bin leaves the page at once (the keyboard on the row after it, no "reading" in between), before a
   *  word on the rest and before the bins are read again. */
  private drop(gone: TrashItem[]): void {
    if (!gone.length) return
    const keys = new Set(gone.map(keyOf))
    for (const k of keys) this.picked.delete(k)
    known = this.items = this.items.filter((x) => !keys.has(keyOf(x)))
    this.draw()
  }

  /** 元の場所に戻す: with the bin's own restore (and the カラーラベル they had); what could not, said. */
  private restore(items: TrashItem[]): Promise<void> {
    if (!items.length) return Promise.resolve()
    return this.run(async () => {
      let r: RestoreResult
      try {
        r = await api.fs.restoreTrash(asked(items))
      } catch (err) {
        await alert(t('元の場所に戻せませんでした'), (err as Error).message)
        return
      }
      const back = new Set(r.restored.map((p) => p.toLowerCase()))
      const done = items.filter((x) => back.has(x.path.toLowerCase()))
      if (done.length) {
        batchLabelChanges(() => {
          for (const x of done) for (const [p, c] of labelsOf(x)) setLabel([p], c)
        })
        for (const x of done) forgetRestored(x.path, x.deleted)
        this.drop(done)
        infoToast(done.length === 1 ? t('元の場所に戻しました: {label}', { label: baseName(done[0].path) }) : t('{n} 項目を元の場所に戻しました', { n: done.length }))
        this.host.changed()
      }
      const left = items.filter((x) => !back.has(x.path.toLowerCase()))
      if (!left.length) return
      const why = (p: string): string =>
        r.blocked.some((x) => isSamePath(x, p))
          ? t('元の場所に同じ名前の項目があります')
          : r.missing.some((x) => isSamePath(x, p))
            ? t('ごみ箱に見つかりません')
            : t('ごみ箱から戻せませんでした')
      const lines = left.slice(0, 8).map((x) => `${baseName(x.path)}: ${why(x.path)}`)
      if (left.length > 8) lines.push(t('…他 {n} 件', { n: left.length - 8 }))
      await alert(done.length ? t('一部を元の場所に戻せませんでした') : t('元の場所に戻せませんでした'), lines.join('\n'))
    })
  }

  /** 完全に削除: out of the bin for good, asked first (as any delete for good is). */
  private async purge(items: TrashItem[]): Promise<void> {
    if (!items.length || this.busy) return
    if (!(await askRemovePermanent(items.map((x) => x.path)))) return
    await this.run(async () => {
      let r: PurgeResult
      try {
        r = await api.fs.purgeTrash(asked(items))
      } catch (err) {
        await alert(t('削除できませんでした'), (err as Error).message)
        return
      }
      const gone = new Set(r.deleted.map((p) => p.toLowerCase()))
      const done = items.filter((x) => gone.has(x.path.toLowerCase()))
      if (done.length) {
        this.drop(done)
        infoToast(done.length === 1 ? t('完全に削除しました: {label}', { label: baseName(done[0].path) }) : t('{n} 項目を完全に削除しました', { n: done.length }))
      }
      const left = items.filter((x) => !gone.has(x.path.toLowerCase()))
      if (!left.length) return
      const lines = left
        .slice(0, 8)
        .map((x) => `${baseName(x.path)}: ${r.missing.some((p) => isSamePath(p, x.path)) ? t('ごみ箱に見つかりません') : t('ごみ箱から削除できませんでした')}`)
      if (left.length > 8) lines.push(t('…他 {n} 件', { n: left.length - 8 }))
      await alert(done.length ? t('一部を削除できませんでした') : t('削除できませんでした'), lines.join('\n'))
    })
  }

  /** ごみ箱を空にする: every drive's bin, asked first with how much goes. */
  private async empty(): Promise<void> {
    if (!this.items.length || this.busy) return
    const { count, size } = trashTotals(this.items)
    const ok = await confirm(
      t('ごみ箱を空にする'),
      t('ごみ箱の {n} 項目（{size}）を完全に削除します。この操作は元に戻せません。', { n: count.toLocaleString(), size: formatSize(size) }),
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
        this.drop(this.items)
        infoToast(t('ごみ箱を空にしました'))
      }
    })
  }
}

/** Every fixed drive's bin of this user, in one list (a drive that cannot be read gives none: the others still show). */
async function readBins(): Promise<TrashItem[]> {
  try {
    const drives = await api.fs.drives().catch(() => [])
    const fixed = drives.filter((d) => (d.type === 3 || d.type === undefined) && /^[A-Za-z]:\\$/.test(d.path))
    const lists = await Promise.all(fixed.map((d) => api.fs.trashList(d.path, 5000).catch((): TrashItem[] => [])))
    return mergeTrash(lists)
  } finally {
    readAt = Date.now()
  }
}
