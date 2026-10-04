// The progress of copies, moves and archives on the app's taskbar button, as Explorer shows its copies there: seen
// from another app, or with the window minimized. Every job that reports progress counts (fsops, archive, sevenzip);
// the bar is their average, a shimmer while none can say how far it is, and gone when the last one ends.
import type { BrowserWindow } from 'electron'
import type { OpProgress } from '@shared/types'

let win: BrowserWindow | null = null
/** running jobs: how far each is (null: it cannot say yet) */
const jobs = new Map<string, number | null>()
let timer: ReturnType<typeof setTimeout> | null = null

export function setTaskbarWindow(w: BrowserWindow | null): void {
  win = w
}

/** A job's progress, as sent to the page. */
export function noteProgress(p: Pick<OpProgress, 'id' | 'done' | 'total' | 'finished' | 'bytesDone' | 'bytesTotal'>): void {
  if (p.finished) jobs.delete(p.id)
  else {
    const f = p.bytesTotal ? (p.bytesDone ?? 0) / p.bytesTotal : p.total ? p.done / p.total : null
    jobs.set(p.id, f === null || !Number.isFinite(f) ? null : Math.max(0, Math.min(1, f)))
  }
  // a few times a second is plenty (a copy of small files reports at every one); the end shows at once
  if (timer && !jobs.size) clearTimeout(timer)
  else if (timer) return
  timer = setTimeout(show, jobs.size ? 250 : 0)
}

function show(): void {
  timer = null
  if (!win || win.isDestroyed()) return
  if (!jobs.size) return win.setProgressBar(-1)
  const known = [...jobs.values()].filter((f): f is number => f !== null)
  if (!known.length) return win.setProgressBar(2, { mode: 'indeterminate' })
  win.setProgressBar(known.reduce((a, b) => a + b, 0) / known.length, { mode: 'normal' })
}
