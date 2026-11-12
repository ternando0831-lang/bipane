// Motion kept small (WinUI's durations, a few pixels or a width): one place to ask whether to animate at all.
// Windows' 「アニメーション効果」 off reaches the page as prefers-reduced-motion (styles.css stops the CSS ones); 高度な設定
// 「このアプリだけ動きを減らす」 sets `html.reduce-motion` (main.ts applyTuning), which does the same.

/** WinUI's decelerate curve (styles.css `--ease`) */
export const EASE = 'cubic-bezier(0, 0, 0, 1)'

export function motionOk(): boolean {
  return !document.documentElement.classList.contains('reduce-motion') && !matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Leaving: a dialog, a menu and the palette came in with a fade and went in one frame. They are still removed at once
// — the focus, the keys and every selector (the app's and the tests') see them gone as before. What fades is a copy,
// in a shadow tree of its own that no querySelector reaches, styled by the page's own style sheets.
let layer: ShadowRoot | null = null
let layerReady = false

/** Set the layer up ahead of the first use (main.ts, once the page is up): its style sheets take a moment to load, and
 *  until they have, `leave` just removes. */
export function prepareLeave(): void {
  if (layer) return
  const host = document.createElement('div')
  host.id = 'leaving' // (scripts/e2e/specs/leave.mjs reads the copies through it)
  host.style.display = 'contents'
  host.inert = true
  host.setAttribute('aria-hidden', 'true')
  layer = host.attachShadow({ mode: 'open' })
  let pending = 0
  for (const s of document.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')) {
    const c = s.cloneNode(true) as HTMLElement
    if (c instanceof HTMLLinkElement) {
      pending++
      c.addEventListener('load', () => {
        if (--pending === 0) layerReady = true
      })
    }
    layer.append(c)
  }
  // a copy must not replay its entrance, nor take the pointer from what is under it
  const still = document.createElement('style')
  still.textContent = '* { animation: none !important; transition: none !important; pointer-events: none !important }'
  layer.append(still)
  layerReady = pending === 0
  document.body.append(host)
}

/** Remove `el` now; a copy of it fades out where it was (half the time of the entrance: going is quicker than coming). */
export function leave(el: HTMLElement, ms = 83): void {
  if (!el.isConnected || !layer || !layerReady || !motionOk()) {
    el.remove()
    return
  }
  const copy = el.cloneNode(true) as HTMLElement
  // what a clone does not carry: how far each part was scrolled, and what was typed or chosen in a field
  const from = [el, ...el.querySelectorAll<HTMLElement>('*')]
  const to = [copy, ...copy.querySelectorAll<HTMLElement>('*')]
  const scrolls: Array<[HTMLElement, number]> = []
  from.forEach((a, i) => {
    const b = to[i]
    if (a.scrollTop) scrolls.push([b, a.scrollTop])
    if (a instanceof HTMLInputElement && b instanceof HTMLInputElement) {
      b.value = a.value
      b.checked = a.checked
    } else if ((a instanceof HTMLTextAreaElement && b instanceof HTMLTextAreaElement) || (a instanceof HTMLSelectElement && b instanceof HTMLSelectElement)) b.value = a.value
  })
  el.remove()
  layer.append(copy)
  for (const [b, top] of scrolls) b.scrollTop = top
  const gone = (): void => copy.remove()
  copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'linear', fill: 'forwards' }).finished.then(gone, gone)
}
