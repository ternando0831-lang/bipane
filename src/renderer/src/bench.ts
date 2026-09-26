/**
 * Marks for scripts/bench, read over the DevTools port: when the window was ready (em:boot) and when a folder's rows
 * were first on the screen (em:listed, with the folder and its item count). Set after the frame is drawn, not when the
 * rows were built. Kept to the last 200 of each name, so a long session does not pile them up.
 */
export function benchMark(name: string, detail?: Record<string, unknown>): void {
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (performance.getEntriesByName(name, 'mark').length >= 200) performance.clearMarks(name)
      performance.mark(name, { detail })
    }, 0)
  )
}
