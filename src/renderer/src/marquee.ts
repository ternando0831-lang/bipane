// 範囲選択 (the rubber band): a drag over a list selects every item the rectangle touches — from the empty part of the
// folders' list (pane.ts), and from anywhere on the recycle bin's page (trash.ts: its rows are not dragged anywhere, and
// with two panes its columns fill the list's width — there was no empty part to start one from). Ctrl turns over what
// the rectangle touches and keeps the rest; Esc takes the rectangle back. Held near or past the top or the bottom of the
// list, the list scrolls, faster the further out.

/** How far inside the list's top and bottom edges the pointer starts the list scrolling */
const EDGE = 24
/** The fastest the list scrolls under a rectangle, in pixels a frame */
const MAX_STEP = 48
/** How far the pointer moves before a press becomes a rectangle */
const SLOP = 4

export interface MarqueeList {
  /** the list that scrolls: the rectangle is drawn in its content */
  scroller: HTMLElement
  /** where the rows begin below the top of the content: the rectangle's coordinates start there */
  rowsTop: number
  /** How tall the rows are. The rectangle stops at their end (at the bottom of the list when they end above it): it sat
   *  in the list's content, made the content longer as it grew, and the scrolling at the edge went after it for ever —
   *  the user: 「範囲選択が無限に下にいけてしまう」 */
  rowsHeight(): number
  /** what is selected now, the press having had its say: what Esc puts back */
  selected(): ReadonlySet<string>
  /** the items a rectangle touches (from the left of the content and the top of the rows) */
  hits(x0: number, y0: number, x1: number, y1: number): Iterable<string>
  /** the selection as the rectangle makes it (a new set each time) */
  select(keys: Set<string>): void
  /** the press is over: a click (no rectangle came of it), a rectangle kept, or one Esc took back */
  end(how: 'click' | 'drawn' | 'cancelled'): void
}

/**
 * The rectangle from the left press `down` until the button goes up. `base`: what stays selected besides what the
 * rectangle touches — with `toggle` (Ctrl), what it touches is turned over in it instead. `scrolledAt`: where the list
 * was scrolled when the press came, when the press itself scrolled it (a row half in sight brought into view): the
 * rectangle starts where the pointer went down on the content, not where that is after the scroll.
 */
export function startMarquee(
  down: MouseEvent,
  base: ReadonlySet<string>,
  toggle: boolean,
  list: MarqueeList,
  scrolledAt?: { left: number; top: number }
): void {
  const { scroller, rowsTop } = list
  const back = new Set(list.selected())
  // (the content's width when the press came: the rectangle grew it sideways as well — details' scroll bar came)
  const wide = Math.max(scroller.scrollWidth, scroller.clientWidth)
  /** a point of the pointer in the rows' coordinates, kept inside the content */
  const at = (clientX: number, clientY: number, left = scroller.scrollLeft, top = scroller.scrollTop): { x: number; y: number } => {
    const r = scroller.getBoundingClientRect()
    // (1 px short of what is there to scroll: an edge that reached past it would make room for itself again)
    const bottom = Math.max(rowsTop + list.rowsHeight(), scroller.clientHeight) - 1
    return {
      x: Math.min(wide - 1, Math.max(0, clientX - r.left + left)),
      y: Math.min(bottom, Math.max(0, clientY - r.top + top)) - rowsTop
    }
  }
  const start = at(down.clientX, down.clientY, scrolledAt?.left, scrolledAt?.top)
  let box: HTMLElement | null = null
  let last: { clientX: number; clientY: number } = down
  let raf = 0
  let drawRaf = 0
  const draw = (): void => {
    if (!box) {
      // (a press that has not moved is a click: the list scrolling under it does not make it a drag)
      if (Math.abs(last.clientX - down.clientX) < SLOP && Math.abs(last.clientY - down.clientY) < SLOP) return
      box = document.createElement('div')
      box.className = 'marquee'
      scroller.append(box)
    }
    const cur = at(last.clientX, last.clientY)
    const x0 = Math.min(start.x, cur.x)
    const y0 = Math.min(start.y, cur.y)
    const x1 = Math.max(start.x, cur.x)
    const y1 = Math.max(start.y, cur.y)
    box.style.left = x0 + 'px'
    box.style.top = y0 + rowsTop + 'px'
    box.style.width = x1 - x0 + 'px'
    box.style.height = y1 - y0 + 'px'
    const next = new Set(base)
    for (const k of list.hits(x0, y0, x1, y1)) {
      if (toggle && base.has(k)) next.delete(k)
      else next.add(k)
    }
    list.select(next)
  }
  /** near or past the top / bottom edge: the list scrolls (once a rectangle is drawn), faster the further out */
  const autoscroll = (): void => {
    raf = requestAnimationFrame(autoscroll)
    if (!box) return
    const r = scroller.getBoundingClientRect()
    const above = r.top + EDGE - last.clientY
    const below = last.clientY - (r.top + scroller.clientHeight - EDGE)
    const out = above > 0 ? -above : below > 0 ? below : 0
    if (!out) return
    const was = scroller.scrollTop
    scroller.scrollTop += Math.sign(out) * Math.min(MAX_STEP, Math.ceil(2 + Math.abs(out) / 2))
    if (scroller.scrollTop !== was) {
      if (drawRaf) {
        cancelAnimationFrame(drawRaf)
        drawRaf = 0
      }
      draw()
    }
  }
  const finish = (how: 'click' | 'drawn' | 'cancelled'): void => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    window.removeEventListener('blur', up)
    window.removeEventListener('keydown', onKey, true)
    cancelAnimationFrame(raf)
    if (drawRaf) {
      cancelAnimationFrame(drawRaf)
      drawRaf = 0
      // Flush any pending pointer movement synchronously before checking `box` so fast drags (<16ms) never drop
      if (how === 'drawn') draw()
    }
    const drawn = !!box
    box?.remove()
    box = null
    list.end(drawn ? how : 'click')
  }
  const move = (ev: MouseEvent): void => {
    // (the button went up where this page did not hear it: over another window)
    if (!(ev.buttons & 1)) return finish('drawn')
    last = ev
    if (!drawRaf) {
      drawRaf = requestAnimationFrame(() => {
        drawRaf = 0
        draw()
      })
    }
  }
  // (the window left behind mid-drag — Alt+Tab: what is drawn stays)
  const up = (): void => finish('drawn')
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return
    // this Esc only takes the rectangle back (the list's own Esc would drop the search or the selection)
    ev.preventDefault()
    ev.stopPropagation()
    if (box) list.select(new Set(back))
    finish('cancelled')
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
  window.addEventListener('blur', up)
  window.addEventListener('keydown', onKey, true)
  raf = requestAnimationFrame(autoscroll)
}
