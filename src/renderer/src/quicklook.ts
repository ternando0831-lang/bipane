import type { Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { Preview } from './preview'
import { formatSize } from './format'
import { closeMenu } from './menu'
import { feature, settings } from './state'
import { LABEL_COLORS, LABEL_NAME, labelOf, type LabelColor } from './labels'
import { companionKinds, photoGroups, withoutCompanions, type PhotoGroups } from './companions'

/**
 * クイックルック: Space shows the item under the cursor full-window; the arrow keys walk the list (the pane's cursor
 * moves along, so closing leaves you where you looked), Enter opens it, Space / Esc close. It is the preview pane's
 * renderer on a bigger stage, so every type it shows (images, video, audio, PDF, text, Markdown, Windows' thumbnail)
 * and every rule it keeps (online-only cloud files are not downloaded without asking) apply here too.
 *
 * 写真の選別: Delete sends the item on show to the recycle bin and shows the next one, 1–7 put a カラーラベル on it (the
 * same one again takes it off, 0 too), Ctrl+Z undoes. With 設定「写真の組」 a picture's raw file, sidecars and Live
 * Photo video (companions.ts) are no stops of their own: they go and get labelled with it.
 */
export interface QuickLookHost {
  /** what the viewer walks through: the active pane's items in their current order */
  items(): Entry[]
  /** the item under the pane's cursor */
  cursorPath(): string | null
  /** move the pane's cursor (and selection) to this item */
  moveTo(path: string): void
  open(e: Entry): void
  /** a Markdown link to a local file: show it in the list */
  reveal(path: string): void
  /** the viewer closed: give the keyboard back to the list */
  closed(): void
  /** the pane can be written to (an archive shown as a folder cannot: nothing to delete or label there) */
  writable(): boolean
  /** ask before deleting, as the list does; `companions`: how many go along with the item on show */
  confirmRemove(e: Entry, companions: number, permanent: boolean): Promise<boolean>
  /** delete (asked already) with its undo; false when nothing went */
  remove(paths: string[], permanent: boolean): Promise<boolean>
  label(paths: string[], color: LabelColor | null): void
  /** Ctrl+Z / Ctrl+Y, the lists re-read when it resolves */
  undo(redo: boolean): Promise<void>
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

const NO_GROUPS: PhotoGroups<Entry> = { primaryOf: new Map(), companionsOf: new Map() }
const lower = (p: string): string => p.toLowerCase()

export class QuickLook {
  private overlay = el('div', 'ql-overlay')
  private box = el('div', 'ql-box')
  private bar = el('div', 'ql-bar')
  private title = el('div', 'ql-title')
  private counter = el('div', 'ql-counter')
  private stageRoot = el('div', 'ql-preview')
  private preview = new Preview(this.stageRoot)
  private host: QuickLookHost | null = null
  private index = -1
  /** the item on show (lower-cased path): what sync() follows */
  private shownPath: string | null = null
  /** the stops for the pane's list as it stands (the same array from the pane: the groups are worked out once) */
  private stops: { items: Entry[]; pairs: boolean; groups: PhotoGroups<Entry>; list: Entry[] } | null = null
  /** 削除の確認 answered while the viewer is up: not asked again until it closes */
  private asked = false
  /** a delete / undo on its way: the next Delete waits for it (a held key must not sweep through the folder) */
  private busy = false
  /** the item being deleted from here (lower-cased path): sync() does not close the viewer when it leaves the list */
  private removing: string | null = null
  /** the last item deleted here: Ctrl+Z shows it again when it comes back */
  private lastRemoved: string | null = null

  constructor() {
    const btn = (label: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = el('button', 'ql-btn', label)
      b.title = title
      b.addEventListener('click', fn)
      return b
    }
    const prev = btn('‹', t('前へ') + '  ←', () => this.step(-1))
    const next = btn('›', t('次へ') + '  →', () => this.step(1))
    const open = btn(t('開く'), t('開く') + '  Enter', () => this.openCurrent())
    const close = btn('✕', t('閉じる') + '  Esc', () => this.close())
    close.classList.add('ql-close')
    this.bar.append(prev, next, this.title, this.counter, open, close)
    this.box.append(this.bar, this.stageRoot)
    this.overlay.append(this.box)
    this.overlay.tabIndex = -1
    this.overlay.setAttribute('role', 'dialog')
    this.overlay.setAttribute('aria-modal', 'true')
    // a click on the dimmed backdrop closes it; clicks inside the box are for the content (video controls, links)
    this.overlay.addEventListener('mousedown', (e) => {
      if (e.target === this.overlay) this.close()
    })
    this.overlay.addEventListener('keydown', (e) => this.onKey(e))
    // the element with the focus went away with the item (a video's controls, a link in a document, when → shows the
    // next one): the focus fell to the page, and the keys — ← →, Esc — no longer reached the viewer
    this.overlay.addEventListener('focusout', (e) => {
      if (e.relatedTarget) return
      requestAnimationFrame(() => {
        if (this.isOpen && !this.overlay.contains(document.activeElement)) this.overlay.focus({ preventScroll: true })
      })
    })
    this.preview.onReveal = (p) => {
      const h = this.host // close() lets go of the host
      this.close()
      h?.reveal(p)
    }
    // what → / ← shows next
    this.preview.neighbors = () => {
      const list = this.list()
      return [list[this.index + 1], list[this.index - 1]].filter((x) => !!x)
    }
  }

  get isOpen(): boolean {
    return this.overlay.isConnected
  }

  open(host: QuickLookHost): void {
    this.host = host
    this.stops = null
    const list = this.list()
    const at = host.cursorPath()
    let i = at === null ? -1 : list.findIndex((x) => lower(x.path) === lower(at))
    // on a picture's raw file (a companion is no stop of its own): the picture
    if (i < 0 && at !== null) {
      const main = this.groups().primaryOf.get(lower(at))
      if (main) i = list.indexOf(main)
    }
    if (i < 0) {
      this.host = null
      return
    }
    this.index = i
    this.asked = false
    this.busy = false
    this.removing = null
    this.lastRemoved = null
    closeMenu() // a menu left open would take the arrows meant for this viewer
    document.body.append(this.overlay)
    // the viewer has its own entrance (no sliding width inside it); what it shows is this item, not last time's
    this.preview.setVisible(true, false, false)
    this.overlay.focus({ preventScroll: true })
    this.show()
    // (on a companion: the pane's cursor goes to its picture, as it follows the viewer from here on)
    if (at !== null && lower(list[i].path) !== lower(at)) host.moveTo(list[i].path)
  }

  close(): void {
    if (!this.isOpen) return
    this.preview.setVisible(false, false) // stops a playing video and lets go of its file
    this.overlay.remove()
    const h = this.host
    this.host = null
    this.stops = null
    h?.closed()
  }

  /**
   * The list changed under the viewer (refresh, delete): follow the item on show by its path — only its place in the
   * list changes (items added before it); close when it is gone. By index, a deleted file stayed on show while Enter
   * opened its neighbour, and an item added above restarted a playing video.
   */
  sync(): void {
    if (!this.isOpen || !this.host) return
    const list = this.list()
    const i = this.shownPath === null ? -1 : list.findIndex((x) => lower(x.path) === this.shownPath)
    // (the item on show is being deleted from here: remove() moves on once it has gone)
    if (i < 0 && this.removing !== null && this.removing === this.shownPath) return
    if (i < 0) return this.close()
    if (i !== this.index) this.index = i
    // (the count, and the title's label and "+RAW": the list and the labels can change under it)
    this.counter.textContent = `${i + 1} / ${list.length}`
    this.renderTitle(list[i])
  }

  /** The stops: the pane's items, without the companions when pictures are grouped. */
  private list(): Entry[] {
    const items = this.host?.items() ?? []
    const pairs = settings.rawPairs
    const s = this.stops
    if (s && s.items === items && s.pairs === pairs) return s.list
    const groups = pairs ? photoGroups(items) : NO_GROUPS
    const list = pairs ? withoutCompanions(items, groups) : items
    this.stops = { items, pairs, groups, list }
    return list
  }

  /** the groups of the list as it stands */
  private groups(): PhotoGroups<Entry> {
    this.list()
    return this.stops?.groups ?? NO_GROUPS
  }
  private companions(e: Entry): Entry[] {
    return this.groups().companionsOf.get(lower(e.path)) ?? []
  }

  private get current(): Entry | undefined {
    return this.list()[this.index]
  }

  private show(): void {
    const e = this.current
    const list = this.list()
    if (!e) return
    this.shownPath = lower(e.path)
    this.renderTitle(e)
    this.counter.textContent = `${this.index + 1} / ${list.length}`
    void this.preview.show(e, true)
  }

  /** name, size, the カラーラベル and what goes with a picture ("+RAW", "+動画") */
  private renderTitle(e: Entry): void {
    const parts: HTMLElement[] = []
    const c = feature('labels') ? labelOf(e.path) : undefined
    if (c) {
      const dot = el('span', 'lbl')
      dot.dataset['c'] = c
      dot.title = LABEL_NAME[c]
      parts.push(dot)
    }
    parts.push(el('span', 'ql-name', e.name))
    for (const k of companionKinds(this.companions(e))) parts.push(el('span', 'ql-pair', k === 'raw' ? '+RAW' : t('+動画')))
    if (!e.isDir) parts.push(el('span', 'ql-size', formatSize(e.size)))
    this.title.replaceChildren(...parts)
  }

  private step(d: number): void {
    const list = this.list()
    if (!list.length) return
    const i = Math.max(0, Math.min(list.length - 1, this.index + d))
    if (i === this.index) return
    this.index = i
    // the item on show first, then the pane's cursor: moving the cursor calls sync(), which follows the item on show by
    // its path — with the old one still on show it put the viewer back there (→ moved the list and nothing else)
    this.show()
    this.host?.moveTo(list[i].path)
  }

  private openCurrent(): void {
    const e = this.current
    const h = this.host // close() lets go of the host
    if (!e || !h) return
    this.close()
    h.open(e)
  }

  /** Delete the item on show (and its companions), then show the next one — or the one before at the end. */
  private async remove(permanent: boolean): Promise<void> {
    const h = this.host
    const e = this.current
    if (!h || !e || this.busy || !h.writable()) return
    const together = this.companions(e)
    this.busy = true
    try {
      // asked while it is on show: for good every time, as the list does; to the recycle bin once while the viewer is up
      if (permanent || (settings.confirmTrash && !this.asked)) {
        if (!(await h.confirmRemove(e, together.length, permanent)) || this.host !== h) return
        if (!permanent) this.asked = true
      }
      // it stays on show while it goes — Windows' own question (a drive without a recycle bin) is about the item on
      // show, not the next one. The player lets go of the file first (a video holds it open), and sync() leaves the
      // viewer open when it drops out of the list
      const list = this.list()
      const next = list[this.index + 1] ?? list[this.index - 1] ?? null
      this.preview.releaseMedia()
      this.removing = lower(e.path)
      let ok = false
      try {
        ok = await h.remove([e.path, ...together.map((c) => c.path)], permanent)
      } finally {
        this.removing = null
      }
      if (this.host !== h) return
      if (!ok) {
        // nothing went (Windows' own question declined, or it failed and said why): it plays on
        this.preview.resumeMedia()
        return this.sync()
      }
      if (!permanent) this.lastRemoved = e.path
      // (moved on meanwhile with ← →: it stays where it was taken)
      if (this.shownPath !== lower(e.path)) return this.sync()
      const at = next ? this.list().findIndex((x) => lower(x.path) === lower(next.path)) : -1
      if (at < 0) return this.close() // that was the last one
      this.index = at
      this.show()
      h.moveTo(this.list()[at].path)
    } finally {
      this.busy = false
    }
  }

  /** 1–7: that カラーラベル on the item on show and its companions (the same one again: off), 0: off */
  private labelKey(n: number): void {
    const h = this.host
    const e = this.current
    if (!h || !e || !feature('labels') || !h.writable()) return
    const color: LabelColor | null = n === 0 ? null : LABEL_COLORS[n - 1]
    const next = color && labelOf(e.path) === color ? null : color
    h.label([e.path, ...this.companions(e).map((c) => c.path)], next)
    this.renderTitle(e)
  }

  private async undoKey(redo: boolean): Promise<void> {
    const h = this.host
    if (!h || this.busy) return
    this.busy = true
    try {
      const back = redo ? null : this.lastRemoved
      await h.undo(redo)
      if (this.host !== h || !back) return
      // the item deleted here came back: show it again
      const at = this.list().findIndex((x) => lower(x.path) === lower(back))
      if (at < 0) return
      this.lastRemoved = null
      this.index = at
      this.show()
      h.moveTo(back)
    } finally {
      this.busy = false
    }
  }

  private onKey(e: KeyboardEvent): void {
    // the text inside (a Markdown source view, the PDF frame) keeps its own keys only when it has the focus
    if (e.isComposing) return
    const k = e.key
    const done = (): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    if (k === 'Escape' || (k === ' ' && !(e.target instanceof HTMLMediaElement))) return done(), this.close()
    if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown') return done(), this.step(1)
    if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') return done(), this.step(-1)
    if (k === 'Home') return done(), this.step(-Infinity)
    if (k === 'End') return done(), this.step(Infinity)
    if (k === 'Enter') return done(), this.openCurrent()
    // 写真の選別 (a held Delete repeats: only the press counts)
    if (k === 'Delete' && !e.ctrlKey && !e.altKey) return done(), e.repeat ? undefined : void this.remove(e.shiftKey)
    if (/^[0-7]$/.test(k) && !e.ctrlKey && !e.altKey && !e.metaKey) return done(), this.labelKey(Number(k))
    if (e.ctrlKey && !e.altKey && (k.toLowerCase() === 'z' || k.toLowerCase() === 'y')) return done(), void this.undoKey(k.toLowerCase() === 'y' || e.shiftKey)
    // everything else stays inside the viewer: the list underneath must not act on keys meant for it
    if (!e.ctrlKey && !e.altKey) e.stopPropagation()
  }
}
