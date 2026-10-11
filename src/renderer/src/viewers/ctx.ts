import type { Entry } from '@shared/types'

/** What a viewer gets from the preview (the pane on the right, or クイックルック's bigger stage). */
export interface ViewCtx {
  e: Entry
  stage: HTMLElement
  head: HTMLElement
  /** A line under the preview. `key` names the Windows property it shows, so Windows' details do not repeat it. */
  row(label: string, value: string, key?: string): void
  /** Still the file on show (no newer show() has started): check after every await. */
  alive(): boolean
  /** Run when the preview moves on: cancel a listing, drop a font. */
  onLeave(fn: () => void): void
  /** Windows' thumbnail in the stage, `note` under it (or alone when there is none); `open`: a button that opens
   *  the file in its app (media this app cannot play); `extra` goes under the note (a player for the sound alone). */
  fallback(note: string | null, open?: boolean, extra?: HTMLElement): Promise<void>
  /** A switch in the header between two views of the file (整形 ↔ ソース); `b` starts hidden. */
  toggle(a: HTMLElement, b: HTMLElement): void
  /** The stage's longer side in device pixels: the size a decoded picture needs. */
  px(): number
  /** A queue key for the helper, cancelled when the preview moves on. */
  key(tag: string): string
  /** A local file the document points at: select it in the list (never run it). */
  reveal(path: string): void
  /** The items next to this one (in the list, or in クイックルック's order): what the next arrow key shows. */
  neighbors(): Entry[]
  /** クイックルック's stage (not the preview pane): a player starts playing, and Tab reaches it */
  quickLook: boolean
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * A button that never takes the keyboard focus: クイックルック reads Space / the arrows wherever the focus is, and
 * the list must keep its own after a click in the preview.
 */
export function button(label: string, onClick: () => void, cls = 'pv-btn'): HTMLButtonElement {
  const b = el('button', cls, label)
  b.tabIndex = -1
  b.addEventListener('mousedown', (ev) => ev.preventDefault())
  b.addEventListener('click', onClick)
  return b
}
