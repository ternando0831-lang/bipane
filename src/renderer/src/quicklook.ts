import type { Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { formatKind } from '@shared/formats'
import { api } from './api'
import { Preview } from './preview'
import { formatSize } from './format'
import { closeMenu } from './menu'
import { confirmsTrash, feature, settings } from './state'
import { LABEL_COLORS, LABEL_NAME, labelOf, type LabelColor } from './labels'
import { companionKinds, photoGroups, withoutCompanions, type PhotoGroups } from './companions'
import { infoToast } from './dialog'
import { G } from './glyphs'
import { isHeld } from './held'
import { withKey } from './keys'
import { tune } from './tune'

/**
 * クイックルック: Space shows the file under the cursor full-window; the arrow keys walk the list's files (the pane's
 * cursor moves along, so closing leaves you where you looked), Enter opens it, Space / Esc close. It is the preview pane's
 * renderer on a bigger stage, so every type it shows (images, video, audio, PDF, text, Markdown, Windows' thumbnail)
 * and every rule it keeps (online-only cloud files are not downloaded without asking) apply here too.
 *
 * 写真の選別: Delete sends the item on show to the recycle bin and shows the next one, 1–7 put a カラーラベル on it (the
 * same one again takes it off, 0 too), Ctrl+Z undoes — the bar has the same as buttons. With 設定「写真の組」 a
 * picture's raw file, sidecars and Live Photo video (companions.ts) are no stops of their own: they go and get labelled
 * with it. Space on one of them shows that file itself (← → then go on to the stops beside it).
 *
 * 等倍: a click on a picture (or Z) shows it one pixel of it to one of the screen, the point clicked staying under the
 * pointer; dragged, it pans; a click (Z, Esc) fits it again. A picture Windows decoded smaller to fit (RAW, HEIC) is
 * decoded again at its full size for it.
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
  /** Delete or a label pressed where nothing can be written: why, said (inside an archive) — nothing said without it
   *  (the home page's card: its buttons are not there either; it said the archive's words) */
  readOnly?(): void
  /** ask before deleting, as the list does; `companions`: how many go along with the item on show */
  confirmRemove(e: Entry, companions: number, permanent: boolean, noBin?: boolean): Promise<boolean>
  /** delete (asked already) with its undo; false when nothing went. `noBin`: on a drive with no recycle bin (for good) */
  remove(paths: string[], permanent: boolean, noBin?: boolean): Promise<boolean>
  /** what is deleted there goes to a recycle bin (not an SD card, a USB stick, a network share) */
  hasBin(path: string): Promise<boolean>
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

function icon(d: string): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 16 16')
  s.setAttribute('width', '16')
  s.setAttribute('height', '16')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  s.append(p)
  return s
}

const NO_GROUPS: PhotoGroups<Entry> = { primaryOf: new Map(), companionsOf: new Map() }
const lower = (p: string): string => p.toLowerCase()
/** what the helper decodes a picture at, at most, for 等倍 (WicImage.cs keeps to it too) */
const FULL_PX = 8192
/** the keys of 写真の選別 told once, the first time a picture is on show where they work */
const TIPS_KEY = 'explore-me:ql-tips'
/** the details under the stage shown or folded away (I), as it was left */
const INFO_KEY = 'explore-me:ql-info'
// the bar's arrows and ✕ drawn as the other icons are (they were text: smaller, and thicker than every other ×)
const ICON_PREV = 'M10 3.5 5.5 8l4.5 4.5'
const ICON_NEXT = 'M6 3.5 10.5 8 6 12.5'
const ICON_CLOSE = 'M3.5 3.5l9 9M12.5 3.5l-9 9'
const ICON_INFO = 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM8 7.2v4.3M8 4.8h.01'
const isPicture = (e: Entry, downloaded = false): boolean => !e.isDir && (e.cloud !== 1 || downloaded) && ['image', 'wic'].includes(formatKind(e.ext) ?? '')

export class QuickLook {
  private overlay = el('div', 'ql-overlay')
  private box = el('div', 'ql-box')
  private bar = el('div', 'ql-bar')
  private title = el('div', 'ql-title')
  private counter = el('div', 'ql-counter')
  private stageRoot = el('div', 'ql-preview')
  private preview = new Preview(this.stageRoot)
  private host: QuickLookHost | null = null
  /** the stop on show — or, with `loose`, the stop of the picture it goes with (the counter's number) */
  private index = -1
  /** a companion on show by itself: the file Space was pressed on (a Live Photo's video, a raw file). No stop of its
   *  own: ← → go on to the stops either side of it in the list */
  private loose: Entry | null = null
  /** the item on show (lower-cased path): what sync() follows */
  private shownPath: string | null = null
  /** the stops for the pane's list as it stands (the same array from the pane: the groups are worked out once) */
  private stops: { items: Entry[]; pairs: boolean; groups: PhotoGroups<Entry>; list: Entry[] } | null = null
  /** 削除の確認 answered while the viewer is up: not asked again until it closes */
  private asked = false
  /** the same for a drive with no recycle bin (deletes for good): its own question, asked once too */
  private askedNoBin = false
  /** a delete / undo on its way: the next Delete waits for it (a held key must not sweep through the folder) */
  private busy = false
  /** the item being deleted from here (lower-cased path): sync() does not close the viewer when it leaves the list */
  private removing: string | null = null
  /** the items deleted here, the last one last: Ctrl+Z shows each again as it comes back (with one remembered, two
   *  deletes undone brought the first back unseen while the list's cursor jumped to it) */
  private removed: string[] = []
  /** 写真の選別 as buttons: the seven カラーラベル (pressed: the item's own) and ごみ箱へ */
  private cull = el('div', 'ql-cull')
  private dots: HTMLButtonElement[] = []
  private zoomBtn: HTMLButtonElement
  private infoBtn: HTMLButtonElement
  /** the details under the stage are shown (I folds them away: a photo gets the whole box) */
  private infoShown = ((): boolean => {
    try {
      return localStorage.getItem(INFO_KEY) !== '0'
    } catch {
      return true
    }
  })()
  /** 整形 ↔ ソース of a document, in the bar (the stage has no header here: it could not be switched) */
  private sourceSlot = el('div', 'ql-source')
  /** the keys, said once (TIPS_KEY) */
  private tips = el('div', 'ql-tips')
  /** 1–7 with カラーラベル switched off (設定 → 機能): said once while the viewer is up, not each press */
  private toldNoLabels = false
  /** 等倍 is on: the picture at its own size, the stage scrolled (and dragged) around it */
  private zoomed = false
  /** the full-size decode on its way for 等倍 (its key withdraws it) */
  private zoomKey: string | null = null
  /** a press on the picture: a click when it did not move (等倍 on / off), else a drag (pans while 等倍) */
  private press: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | null = null

  constructor() {
    const btn = (label: string | SVGSVGElement, title: string, fn: (e: MouseEvent) => void): HTMLButtonElement => {
      const b = el('button', 'ql-btn')
      b.append(label)
      b.title = title
      // (‹ › ✕ read out as what they do, not as the symbol)
      b.setAttribute('aria-label', title.split('  ')[0])
      b.addEventListener('click', fn)
      return b
    }
    const prev = btn(icon(ICON_PREV), t('前へ') + '  ←', () => this.step(-1))
    const next = btn(icon(ICON_NEXT), t('次へ') + '  →', () => this.step(1))
    const open = btn(t('開く'), t('開く') + '  Enter', () => this.openCurrent())
    const close = btn(icon(ICON_CLOSE), t('閉じる') + '  Esc', () => this.close())
    close.classList.add('ql-close')
    this.infoBtn = btn(icon(ICON_INFO), withKey(t('詳細'), 'I'), () => this.toggleInfo())
    this.infoBtn.classList.add('ql-info')
    // 写真の選別 for the mouse: the keys' names in the tooltips (1–7, Delete) teach them
    LABEL_COLORS.forEach((c, i) => {
      const d = btn('', withKey(LABEL_NAME[c], String(i + 1)), () => this.labelKey(i + 1))
      d.classList.add('ql-dot')
      const sw = el('span', 'lbl')
      sw.dataset['c'] = c
      d.append(sw)
      d.setAttribute('aria-label', t('カラーラベル「{name}」', { name: LABEL_NAME[c] }))
      this.dots.push(d)
    })
    const bin = btn(icon(G.delete), withKey(t('ごみ箱へ'), 'Delete') + '\n' + t('Shift キーを押しながらクリックすると完全に削除'), (e) => void this.remove(e.shiftKey))
    bin.classList.add('ql-bin')
    this.cull.append(...this.dots, bin)
    this.zoomBtn = btn('1:1', withKey(t('等倍で表示'), 'Z'), () => this.toggleZoom())
    this.zoomBtn.classList.add('ql-zoom')
    this.zoomBtn.setAttribute('aria-pressed', 'false')
    // (the buttons do not keep the focus: the keys stay the viewer's — Space on a focused button would press it)
    for (const b of [prev, next, open, close, bin, this.zoomBtn, this.infoBtn, ...this.dots]) b.addEventListener('mousedown', (e) => e.preventDefault())
    this.bar.append(prev, next, this.title, this.counter, this.cull, this.sourceSlot, this.zoomBtn, this.infoBtn, open, close)
    this.tips.setAttribute('role', 'status')
    this.box.append(this.bar, this.stageRoot, this.tips)
    this.applyInfo()
    this.preview.toggleHost = this.sourceSlot
    // a video or a song plays as it comes up here
    this.preview.quickLook = true
    this.overlay.append(this.box)
    this.overlay.tabIndex = -1
    this.overlay.setAttribute('role', 'dialog')
    this.overlay.setAttribute('aria-modal', 'true')
    this.overlay.setAttribute('aria-label', t('クイックルック'))
    // a click on the dimmed backdrop closes it; clicks inside the box are for the content (video controls, links). The
    // press's own focusing is held back: the backdrop it was on has gone by then, and Chromium put the keyboard on <body>
    // after closed() gave it to the list — ↑↓ did nothing until a click (found 2026-10-23)
    this.overlay.addEventListener('mousedown', (e) => {
      if (e.target !== this.overlay) return
      e.preventDefault()
      this.close()
    })
    this.overlay.addEventListener('keydown', (e) => this.onKey(e))
    // 等倍: a click on the picture, a drag to pan it
    this.stageRoot.addEventListener('pointerdown', (e) => this.pointerDown(e))
    this.stageRoot.addEventListener('pointermove', (e) => this.pointerMove(e))
    this.stageRoot.addEventListener('pointerup', (e) => this.pointerUp(e))
    this.stageRoot.addEventListener('pointercancel', () => this.endPress())
    // a double click on a picture opened it in its own app — here it is a click in and a click out (Enter and 開く open
    // it); and the picture is not dragged out as a file link
    const onPicture = (e: Event): boolean => e.target instanceof HTMLImageElement && e.target.classList.contains('pv-image')
    this.stageRoot.addEventListener(
      'dblclick',
      (e) => {
        if (onPicture(e)) e.stopPropagation()
      },
      true
    )
    this.stageRoot.addEventListener(
      'dragstart',
      (e) => {
        if (onPicture(e)) e.preventDefault()
      },
      true
    )
    // the element with the focus went away with the item (a video's controls, a link in a document, when → shows the
    // next one): the focus fell to the page, and the keys — ← →, Esc — no longer reached the viewer
    this.overlay.addEventListener('focusout', (e) => {
      if (e.relatedTarget) return
      requestAnimationFrame(() => {
        if (this.isOpen && !this.overlay.contains(document.activeElement)) this.overlay.focus({ preventScroll: true })
      })
    })
    // a click into a PDF or an HTML page took the keys into its frame (Esc and ← → went to the PDF viewer, and the
    // viewer could only be closed with the mouse): they come back here once the pointer leaves the frame — this page
    // hears the pointer only outside it
    this.overlay.addEventListener('pointerover', (e) => {
      const a = document.activeElement
      if (a instanceof HTMLIFrameElement && this.overlay.contains(a) && e.target !== a) this.overlay.focus({ preventScroll: true })
    })
    // 等倍 only where it shows the picture bigger: whenever the picture on show changes
    new MutationObserver(() => this.checkZoomable()).observe(this.stageRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'class'] })
    this.preview.onReveal = (p) => {
      const h = this.host // close() lets go of the host
      this.close()
      h?.reveal(p)
    }
    // a folder: its icon and details, not its items (the user's choice: Space is for looking at files)
    this.preview.folderContents = false
    // what → / ← shows next
    // (高度な設定 → クイックルックの先読み: this many on each side, the next one first; 0 reads none ahead)
    this.preview.neighbors = () => {
      const list = this.list()
      const out: Entry[] = []
      for (let d = 1; d <= tune.qlPrefetch; d++) out.push(list[this.index + d], list[this.index - d])
      return out.filter((x) => !!x)
    }
  }

  get isOpen(): boolean {
    return this.overlay.isConnected
  }

  open(host: QuickLookHost): void {
    this.host = host
    this.stops = null
    const at = host.cursorPath()
    // on a companion (a Live Photo's video, a raw file): that file — it showed the picture, and the video could not be
    // watched without leaving the viewer (the user's choice, 2026-10-11)
    const where = at === null ? null : this.locate(lower(at))
    if (!where) {
      this.host = null
      return
    }
    this.index = where.index
    this.loose = where.loose
    this.asked = false
    this.askedNoBin = false
    this.toldNoLabels = false
    this.busy = false
    this.removing = null
    this.removed = []
    closeMenu() // a menu left open would take the arrows meant for this viewer
    document.body.append(this.overlay)
    // the viewer has its own entrance (no sliding width inside it); what it shows is this item, not last time's
    this.preview.setVisible(true, false, false)
    this.overlay.focus({ preventScroll: true })
    this.show()
    this.offerTips()
  }

  close(): void {
    if (!this.isOpen) return
    this.unzoom()
    this.endPress()
    this.tips.classList.remove('on')
    this.preview.setVisible(false, false) // stops a playing video and lets go of its file
    this.overlay.remove()
    const h = this.host
    this.host = null
    this.stops = null
    this.loose = null
    h?.closed()
  }

  /**
   * The list changed under the viewer (refresh, delete): follow the item on show by its path — only its place in the
   * list changes (items added before it); close when it is gone. By index, a deleted file stayed on show while Enter
   * opened its neighbour, and an item added above restarted a playing video.
   */
  sync(): void {
    if (!this.isOpen || !this.host) return
    // (a companion on show stays on show — also one that became a companion meanwhile: a raw file on show when the
    // camera's JPEG of it arrived)
    const where = this.shownPath === null ? null : this.locate(this.shownPath)
    // (the item on show is being deleted from here: remove() moves on once it has gone)
    if (!where && this.removing !== null && this.removing === this.shownPath) return
    if (!where) return this.close()
    this.index = where.index
    this.loose = where.loose
    // (the count, and the title's label and "+RAW": the list and the labels can change under it)
    this.counter.textContent = `${where.index + 1} / ${this.list().length}`
    this.renderTitle(where.loose ?? this.list()[where.index])
  }

  /** Where the item `path` (lower-cased) is: its stop — or, a companion, its picture's stop and itself. null: gone. */
  private locate(path: string): { index: number; loose: Entry | null } | null {
    const list = this.list()
    const i = list.findIndex((x) => lower(x.path) === path)
    if (i >= 0) return { index: i, loose: null }
    const main = this.groups().primaryOf.get(path)
    const c = main && this.companions(main).find((x) => lower(x.path) === path)
    return main && c ? { index: list.indexOf(main), loose: c } : null
  }

  /** the stop next to a companion on show, before it with `d` < 0, in the order of the pane's list (-1: none that way) */
  private stopBeside(e: Entry, d: number): number {
    const list = this.list()
    const items = this.host?.items() ?? []
    const g = this.groups()
    const k = items.findIndex((x) => lower(x.path) === lower(e.path))
    if (k < 0) return -1
    const dir = d < 0 ? -1 : 1
    for (let j = k + dir; j >= 0 && j < items.length; j += dir) if (!items[j].isDir && !g.primaryOf.has(lower(items[j].path))) return list.indexOf(items[j])
    return -1
  }

  /** what to show when the item on show leaves the list: the next stop, or the one before at the end */
  private nextStop(): Entry | null {
    const list = this.list()
    if (this.loose) return list[this.stopBeside(this.loose, 1)] ?? list[this.stopBeside(this.loose, -1)] ?? null
    return list[this.index + 1] ?? list[this.index - 1] ?? null
  }

  /** The stops: the pane's files, without the companions when pictures are grouped. Not its folders: Space on one
   *  selects it, and ← → go past them (the user: 「フォルダを選択時にスペースを押してもプレビューされないように」) */
  private list(): Entry[] {
    const items = this.host?.items() ?? []
    const pairs = settings.rawPairs
    const s = this.stops
    if (s && s.items === items && s.pairs === pairs) return s.list
    const groups = pairs ? photoGroups(items) : NO_GROUPS
    const list = (pairs ? withoutCompanions(items, groups) : items).filter((x) => !x.isDir)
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
    return this.loose ?? this.list()[this.index]
  }

  private show(): void {
    const e = this.current
    const list = this.list()
    if (!e) return
    // (each item comes in fitted: 等倍 is for the one it was asked on)
    this.unzoom()
    this.endPress()
    this.shownPath = lower(e.path)
    this.renderTitle(e)
    this.counter.textContent = `${this.index + 1} / ${list.length}`
    void this.preview.show(e, true)
  }

  /** name, size, the カラーラベル and what goes with a picture ("+RAW", "+動画") — and the bar's buttons for it */
  private renderTitle(e: Entry): void {
    const parts: HTMLElement[] = []
    const c = feature('labels') ? labelOf(e.path) : undefined
    if (c) {
      const dot = el('span', 'lbl')
      dot.dataset['c'] = c
      // (its key with it: the same key again takes it off)
      dot.title = withKey(LABEL_NAME[c], String(LABEL_COLORS.indexOf(c) + 1))
      parts.push(dot)
    }
    parts.push(el('span', 'ql-name', e.name))
    for (const k of companionKinds(this.companions(e))) parts.push(el('span', 'ql-pair', k === 'raw' ? '+RAW' : t('+動画')))
    if (!e.isDir) parts.push(el('span', 'ql-size', formatSize(e.size)))
    this.title.replaceChildren(...parts)
    // 写真の選別's buttons where something can be deleted and labelled (not inside an archive), the labels' while
    // カラーラベル is on; 等倍 for a picture
    const h = this.host
    this.cull.hidden = !h || !h.writable()
    const labels = feature('labels')
    this.dots.forEach((d, i) => {
      d.hidden = !labels
      d.setAttribute('aria-pressed', String(!!c && LABEL_COLORS[i] === c))
    })
    this.checkZoomable()
  }

  /**
   * 等倍 (the button, the zoom cursor, a click, Z) only where it would show the picture bigger than it is shown fitted:
   * a small picture at 125 % got smaller, under a cursor that promised the opposite.
   */
  private checkZoomable(): void {
    if (this.zoomed) return
    const e = this.current
    const img = e && isPicture(e, this.preview.isDownloaded(e.path)) ? this.stageEl()?.querySelector<HTMLImageElement>(':scope > img.pv-image:not(.pv-placeholder):not(.pv-prev)') : null
    let ok = false
    if (img && (!img.complete || !img.naturalWidth)) img.addEventListener('load', () => this.checkZoomable(), { once: true })
    else if (img) {
      // its own size (a RAW decoded smaller to fit says it) at one pixel to one, against the size it is drawn at
      const w = Number(img.dataset['w']) || img.naturalWidth
      const r = img.getBoundingClientRect()
      const drawn = img.naturalWidth * Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight)
      ok = w / (window.devicePixelRatio || 1) > drawn + 1
    }
    img?.classList.toggle('ql-nozoom', !ok)
    this.zoomBtn.hidden = !ok
  }

  /** I / the button: the details under the stage folded away or back, kept so for the next time. */
  private toggleInfo(): void {
    this.infoShown = !this.infoShown
    try {
      localStorage.setItem(INFO_KEY, this.infoShown ? '1' : '0')
    } catch {
      /* a convenience only */
    }
    this.applyInfo()
    // (the picture has the room now: 等倍 may have become pointless, or worth it)
    requestAnimationFrame(() => this.checkZoomable())
  }
  private applyInfo(): void {
    this.box.classList.toggle('ql-noinfo', !this.infoShown)
    this.infoBtn.setAttribute('aria-pressed', String(this.infoShown))
  }

  private step(d: number): void {
    const list = this.list()
    if (!list.length) return
    // (from a companion on show: the stop beside it in the list — Home / End: the first / last stop)
    const i = this.loose && Number.isFinite(d) ? this.stopBeside(this.loose, d) : Math.max(0, Math.min(list.length - 1, this.index + d))
    if (i < 0 || (i === this.index && !this.loose)) return
    this.loose = null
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
    if (!h || !e || this.busy) return
    // (inside an archive: said, not silently nothing)
    if (!h.writable()) return h.readOnly?.()
    const together = this.companions(e)
    this.busy = true
    try {
      // asked while it is on show: for good every time, as the list does; to the recycle bin once while the viewer is up.
      // (No folder is on show to be taken along by a Delete pressed photo after photo: ← → go past them.)
      // An SD card, a USB stick (no recycle bin): every delete is for good — said in the one question, which is then asked
      // once as the bin's is, whatever the setting (it said ごみ箱に移動 and offered an undo that could not undo: R4)
      const noBin = !permanent && !(await h.hasBin(e.path).catch(() => true))
      if (this.host !== h) return
      if (permanent || (noBin ? !this.askedNoBin : confirmsTrash() && !this.asked)) {
        if (!(await h.confirmRemove(e, together.length, permanent, noBin)) || this.host !== h) return
        if (noBin) this.askedNoBin = true
        else if (!permanent) this.asked = true
      }
      // it stays on show while it goes — Windows' own question (a drive without a recycle bin) is about the item on
      // show, not the next one. The player lets go of the file first (a video holds it open), and sync() leaves the
      // viewer open when it drops out of the list
      const next = this.nextStop()
      this.preview.releaseMedia()
      this.removing = lower(e.path)
      let ok = false
      try {
        ok = await h.remove([e.path, ...together.map((c) => c.path)], permanent, noBin)
      } finally {
        this.removing = null
      }
      if (this.host !== h) return
      if (!ok) {
        // nothing went (Windows' own question declined, or it failed and said why): it plays on
        this.preview.resumeMedia()
        return this.sync()
      }
      // (gone for good: nothing for Ctrl+Z to bring back)
      if (!permanent && !noBin) this.removed.push(e.path)
      // (moved on meanwhile with ← →: it stays where it was taken)
      if (this.shownPath !== lower(e.path)) return this.sync()
      const at = next ? this.list().findIndex((x) => lower(x.path) === lower(next.path)) : -1
      if (at < 0) return this.close() // that was the last one
      this.index = at
      this.loose = null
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
    // (not while a delete or an undo is on its way: it set `removing` back to null under the delete waiting on Windows,
    // and the delete's sync() then closed the viewer — a label put on the file that went, with its undo: R5)
    if (!h || !e || this.busy) return
    if (!feature('labels')) {
      // (switched off in 設定 → 機能: said, once while the viewer is up — not silently nothing)
      if (!this.toldNoLabels) infoToast(t('カラーラベルはオフになっています（設定 → 機能）'), 3000)
      this.toldNoLabels = true
      return
    }
    if (!h.writable()) return h.readOnly?.()
    const color: LabelColor | null = n === 0 ? null : LABEL_COLORS[n - 1]
    const next = color && labelOf(e.path) === color ? null : color
    // a list filtered by label (label:none while sorting): the item may leave it with its new label — the viewer stays
    // and goes on to the next one, as after a delete (it closed, and the list lost its place: R4)
    const after = this.nextStop()
    this.removing = lower(e.path)
    try {
      h.label([e.path, ...this.companions(e).map((c) => c.path)], next)
    } finally {
      this.removing = null
    }
    if (this.host !== h) return
    if (this.locate(lower(e.path))) return this.sync()
    const at = after ? this.list().findIndex((x) => lower(x.path) === lower(after.path)) : -1
    if (at < 0) return this.close() // (it was the last one the filter let through)
    this.index = at
    this.loose = null
    this.show()
    h.moveTo(this.list()[at].path)
  }

  private async undoKey(redo: boolean): Promise<void> {
    const h = this.host
    if (!h || this.busy) return
    this.busy = true
    try {
      const back = redo ? null : (this.removed[this.removed.length - 1] ?? null)
      // the step may move or bin the file this viewer is playing (a redo of its delete): let go of it first, as the delete
      // does — it was held open and the redo failed on it (R4)
      this.preview.releaseMedia()
      await h.undo(redo)
      if (this.host !== h) return
      if (!back) return void this.preview.resumeIfPresent()
      // the item deleted here came back: show it again (a companion deleted on show: by itself again). Not back (the step
      // undone was a label): it waits for the Ctrl+Z that brings it
      const where = this.locate(lower(back))
      if (!where) return void this.preview.resumeIfPresent()
      this.removed.pop()
      this.index = where.index
      this.loose = where.loose
      this.show()
      h.moveTo(back)
    } finally {
      this.busy = false
    }
  }

  /** The keys of 写真の選別, told the first time a picture is on show where they work (then never again). */
  private offerTips(): void {
    const e = this.current
    if (!e || !isPicture(e, this.preview.isDownloaded(e.path)) || !this.host?.writable()) return
    try {
      if (localStorage.getItem(TIPS_KEY)) return
      localStorage.setItem(TIPS_KEY, '1')
    } catch {
      return // (no storage: not told at all, rather than every time)
    }
    this.tips.textContent = feature('labels')
      ? t('Delete でごみ箱へ・1〜7 でカラーラベル（0 で外す）・Ctrl+Z で元に戻す・Z で等倍')
      : t('Delete でごみ箱へ・Ctrl+Z で元に戻す・Z で等倍')
    this.tips.classList.add('on')
    setTimeout(() => this.tips.classList.remove('on'), 9000)
  }

  // ---- 等倍 ----
  private stageEl(): HTMLElement | null {
    return this.stageRoot.querySelector<HTMLElement>('.pv-stage')
  }
  /** the picture on show once it is drawn (not the soft stand-in while Windows decodes a RAW, nor the one before it
   *  still on show while it is decoded) */
  private picture(): HTMLImageElement | null {
    const img = this.stageEl()?.querySelector<HTMLImageElement>(':scope > img.pv-image:not(.pv-placeholder):not(.pv-prev)')
    return img && img.naturalWidth > 0 ? img : null
  }

  /** 等倍 on / off. `at`: the point (client coordinates) that stays where it is — else the middle of the picture. */
  private toggleZoom(at?: { x: number; y: number }): void {
    if (this.zoomed) return this.unzoom()
    const img = this.picture()
    const stage = this.stageEl()
    if (!img || !stage || img.classList.contains('ql-nozoom')) return
    // its own size, upright: a RAW / HEIC decoded smaller to fit says it (media.ts)
    const w = Number(img.dataset['w']) || img.naturalWidth
    const h = Number(img.dataset['h']) || img.naturalHeight
    const dpr = window.devicePixelRatio || 1
    // where the point is on the picture, as a fraction of it (object-fit: contain centers it in the element)
    const r = img.getBoundingClientRect()
    const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight)
    const cw = img.naturalWidth * s
    const ch = img.naturalHeight * s
    const left = r.left + (r.width - cw) / 2
    const top = r.top + (r.height - ch) / 2
    const p = at ?? { x: left + cw / 2, y: top + ch / 2 }
    const fx = Math.min(1, Math.max(0, (p.x - left) / cw))
    const fy = Math.min(1, Math.max(0, (p.y - top) / ch))
    this.zoomed = true
    this.zoomBtn.setAttribute('aria-pressed', 'true')
    stage.classList.add('ql-zoomed')
    img.style.width = `${w / dpr}px`
    img.style.height = `${h / dpr}px`
    // (laid out at its full size now: the stage scrolls over it)
    const sr = stage.getBoundingClientRect()
    stage.scrollLeft = fx * (w / dpr) - (p.x - sr.left)
    stage.scrollTop = fy * (h / dpr) - (p.y - sr.top)
    // decoded smaller to fit: decoded again at its own size (a blurry enlargement meanwhile)
    if (img.naturalWidth < w - 1) void this.fullSize(img, Math.max(w, h))
  }

  private unzoom(): void {
    if (this.zoomKey) void api.thumb.cancel([this.zoomKey])
    this.zoomKey = null
    if (!this.zoomed) return
    this.zoomed = false
    this.zoomBtn.setAttribute('aria-pressed', 'false')
    const stage = this.stageEl()
    stage?.classList.remove('ql-zoomed', 'ql-panning')
    const img = stage?.querySelector<HTMLImageElement>('img.pv-image')
    if (img) {
      img.style.width = ''
      img.style.height = ''
    }
  }

  /** The stage when its content runs past it (a long text, a document, a sheet): what the page keys scroll. */
  private scroller(): HTMLElement | null {
    const stage = this.stageEl()
    if (!stage) return null
    for (const s of [stage.querySelector<HTMLElement>('.pv-sheet-grid'), stage]) if (s && s.scrollHeight > s.clientHeight + 1) return s
    return null
  }

  /** The picture on show decoded at its own size by the helper (WIC), put in place of the one decoded to fit. */
  private async fullSize(img: HTMLImageElement, px: number): Promise<void> {
    const e = this.current
    if (!e) return
    const key = `qlzoom|${lower(e.path)}|${Date.now()}`
    this.zoomKey = key
    img.classList.add('ql-loading')
    const r = await api.inspect.image({ key, path: e.path, px: Math.min(px, FULL_PX), urgent: true }).catch(() => null)
    img.classList.remove('ql-loading')
    if (this.zoomKey !== key) return // (fitted again, or moved on)
    this.zoomKey = null
    if (r?.url && img.isConnected) img.src = r.url
  }

  private pointerDown(e: PointerEvent): void {
    if (e.button !== 0) return
    const stage = this.stageEl()
    if (!stage || !(e.target instanceof Node) || !stage.contains(e.target)) return
    // fitted: a press on the picture itself; at 等倍, anywhere on the stage (it is all picture, or the dark around it) —
    // but its scroll bars, which scroll as they do
    if (!this.zoomed && !(e.target instanceof HTMLImageElement && e.target === this.picture())) return
    if (e.target === stage && (e.offsetX >= stage.clientWidth || e.offsetY >= stage.clientHeight)) return
    e.preventDefault() // (no text selection, no image drag)
    this.press = { id: e.pointerId, x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop, moved: false }
    stage.setPointerCapture(e.pointerId)
  }
  private pointerMove(e: PointerEvent): void {
    const p = this.press
    const stage = this.stageEl()
    if (!p || p.id !== e.pointerId || !stage) return
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    if (!p.moved && Math.abs(dx) + Math.abs(dy) < 4) return
    p.moved = true
    if (!this.zoomed) return
    stage.classList.add('ql-panning')
    stage.scrollLeft = p.left - dx
    stage.scrollTop = p.top - dy
  }
  private pointerUp(e: PointerEvent): void {
    const p = this.press
    if (!p || p.id !== e.pointerId) return
    this.endPress()
    // a click (not a drag): 等倍 there, or fitted again
    if (!p.moved) this.toggleZoom({ x: e.clientX, y: e.clientY })
  }
  private endPress(): void {
    const p = this.press
    this.press = null
    const stage = this.stageEl()
    stage?.classList.remove('ql-panning')
    if (p && stage?.hasPointerCapture(p.id)) stage.releasePointerCapture(p.id)
  }

  /** Tab / Shift+Tab among the controls inside the viewer (its bar, a video's own), round and round. */
  private tabWithin(e: KeyboardEvent): void {
    const all = [
      ...this.overlay.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, video[controls], audio[controls], iframe, [tabindex]')
    ].filter((x) => x.tabIndex >= 0 && !(x as HTMLButtonElement).disabled && x.getClientRects().length > 0)
    e.preventDefault()
    e.stopPropagation()
    if (!all.length) return
    const at = all.indexOf(document.activeElement as HTMLElement)
    const next = at < 0 ? (e.shiftKey ? all.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + all.length) % all.length
    all[next].focus()
  }

  private onKey(e: KeyboardEvent): void {
    // the text inside (a Markdown source view, the PDF frame) keeps its own keys only when it has the focus
    if (e.isComposing) return
    const k = e.key
    const done = (): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    // Tab goes round the viewer's own controls: past the last one it reached the page under it, where Esc and the arrows
    // no longer came here (and Space pressed a button nobody could see: R4)
    if (k === 'Tab') return this.tabWithin(e)
    this.tips.classList.remove('on') // (the keys are known now)
    // a control Tab reached (a button of the bar, a link in a document): Enter and Space press it — they opened the
    // file and closed the viewer
    const control = e.target instanceof Element && e.target !== this.overlay ? e.target.closest('button, a[href], input, select, textarea, [role="button"]') : null
    if (control && (k === 'Enter' || k === ' ')) return void e.stopPropagation()
    // a long document: the page keys read it (they went to the next file — ← → ↑ ↓ still do)
    if ((k === 'PageDown' || k === 'PageUp') && !e.ctrlKey && !e.altKey) {
      const s = this.scroller()
      if (s) return done(), s.scrollBy({ top: (k === 'PageDown' ? 1 : -1) * Math.max(40, s.clientHeight - 40) })
    }
    // a PDF or a page in its frame reads its own pages (a click into it gives it the keys): PageDown, Home, End did not
    // page it but went to the next, the first, the last file (found 2026-10-23) — ← → ↑ ↓ still go
    if ((k === 'PageDown' || k === 'PageUp' || k === 'Home' || k === 'End') && this.stageEl()?.querySelector('iframe.pv-pdf, iframe.pv-html')) return done()
    if ((k === 'i' || k === 'I') && !e.ctrlKey && !e.altKey && !e.metaKey) return done(), isHeld(e) ? undefined : this.toggleInfo()
    // (a held Space would open and close it over and over, as the list opens it again)
    if (k === ' ' && !(e.target instanceof HTMLMediaElement) && isHeld(e)) return done()
    // Esc backs out of 等倍 first, then out of the viewer
    if (k === 'Escape' && this.zoomed) return done(), this.unzoom()
    if (k === 'Escape' || (k === ' ' && !(e.target instanceof HTMLMediaElement))) return done(), this.close()
    if ((k === 'z' || k === 'Z') && !e.ctrlKey && !e.altKey && !e.metaKey) return done(), isHeld(e) ? undefined : this.toggleZoom()
    if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown') return done(), this.step(1)
    if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') return done(), this.step(-1)
    if (k === 'Home') return done(), this.step(-Infinity)
    if (k === 'End') return done(), this.step(Infinity)
    if (k === 'Enter') return done(), this.openCurrent()
    // 写真の選別 (a held Delete repeats: only the press counts)
    if (k === 'Delete' && !e.ctrlKey && !e.altKey) return done(), isHeld(e) ? undefined : void this.remove(e.shiftKey)
    // (held: only the press counts — a held 3 put the label on and off until it was let go)
    if (/^[0-7]$/.test(k) && !e.ctrlKey && !e.altKey && !e.metaKey) return done(), isHeld(e) ? undefined : this.labelKey(Number(k))
    if (e.ctrlKey && !e.altKey && (k.toLowerCase() === 'z' || k.toLowerCase() === 'y')) return done(), void this.undoKey(k.toLowerCase() === 'y' || e.shiftKey)
    // everything else stays inside the viewer: the list underneath must not act on keys meant for it
    if (!e.ctrlKey && !e.altKey) e.stopPropagation()
  }
}
