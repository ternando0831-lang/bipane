// What a screen reader is told of the page's own controls, beside what is drawn.

/** A toggle button (or one of a row of them): drawn on ('on') and said so (aria-pressed) — a screen reader said only
 *  its name, on or off (R5) */
export function setPressed(el: Element, on: boolean): void {
  el.classList.toggle('on', on)
  el.setAttribute('aria-pressed', String(on))
}
