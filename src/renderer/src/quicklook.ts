import type { Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { Preview } from './preview'
import { formatSize } from './format'
import { closeMenu } from './menu'

/**
 * クイックルック: Space shows the item under the cursor full-window; the arrow keys walk the list (the pane's cursor
 * moves along, so closing leaves you where you looked), Enter opens it, Space / Esc close. It is the preview pane's
 * renderer on a bigger stage, so every type it shows (images, video, audio, PDF, text, Markdown, Windows' thumbnail)
 * and every rule it keeps (online-only cloud files are not downloaded without asking) apply here too.
 */
export interface QuickLookHost {
  /** what the viewer walks through: the active pane's items in their current order */
  items(): Entry[]
  cursor(): number
  /** move the pane's cursor (and selection) to item i */
  moveTo(i: number): void
  open(e: Entry): void
  /** a Markdown link to a local file: show it in the list */
  reveal(path: string): void
  /** the viewer closed: give the keyboard back to the list */
  closed(): void
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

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
      const items = this.host?.items() ?? []
      return [items[this.index + 1], items[this.index - 1]].filter((x) => !!x)
    }
  }

  get isOpen(): boolean {
    return this.overlay.isConnected
  }

  open(host: QuickLookHost): void {
    const items = host.items()
    const i = host.cursor()
    if (!items[i]) return
    this.host = host
    this.index = i
    closeMenu() // a menu left open would take the arrows meant for this viewer
    document.body.append(this.overlay)
    // the viewer has its own entrance (no sliding width inside it); what it shows is this item, not last time's
    this.preview.setVisible(true, false, false)
    this.overlay.focus({ preventScroll: true })
    this.show()
  }

  close(): void {
    if (!this.isOpen) return
    this.preview.setVisible(false, false) // stops a playing video and lets go of its file
    this.overlay.remove()
    const h = this.host
    this.host = null
    h?.closed()
  }

  /**
   * The list changed under the viewer (refresh, delete): follow the item on show by its path — only its place in the
   * list changes (items added before it); close when it is gone. By index, a deleted file stayed on show while Enter
   * opened its neighbour, and an item added above restarted a playing video.
   */
  sync(): void {
    if (!this.isOpen || !this.host) return
    const items = this.host.items()
    const i = this.shownPath === null ? -1 : items.findIndex((x) => x.path.toLowerCase() === this.shownPath)
    if (i < 0) return this.close()
    if (i !== this.index) {
      this.index = i
      this.counter.textContent = `${i + 1} / ${items.length}`
    }
  }

  private get current(): Entry | undefined {
    return this.host?.items()[this.index]
  }

  private show(): void {
    const e = this.current
    const items = this.host?.items() ?? []
    if (!e) return
    this.shownPath = e.path.toLowerCase()
    this.title.replaceChildren(el('span', 'ql-name', e.name))
    if (!e.isDir) this.title.append(el('span', 'ql-size', formatSize(e.size)))
    this.counter.textContent = `${this.index + 1} / ${items.length}`
    void this.preview.show(e, true)
  }

  private step(d: number): void {
    const items = this.host?.items() ?? []
    if (!items.length) return
    const i = Math.max(0, Math.min(items.length - 1, this.index + d))
    if (i === this.index) return
    this.index = i
    // the item on show first, then the pane's cursor: moving the cursor calls sync(), which follows the item on show by
    // its path — with the old one still on show it put the viewer back there (→ moved the list and nothing else)
    this.show()
    this.host?.moveTo(i)
  }

  private openCurrent(): void {
    const e = this.current
    const h = this.host // close() lets go of the host
    if (!e || !h) return
    this.close()
    h.open(e)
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
    // everything else stays inside the viewer: the list underneath must not act on keys meant for it
    if (!e.ctrlKey && !e.altKey) e.stopPropagation()
  }
}
