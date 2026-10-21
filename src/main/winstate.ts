import { app, BrowserWindow, screen } from 'electron'
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'

/** Window geometry persisted in the profile dir (survives reinstalls of the app folder). */
export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

const DEFAULT: WindowState = { width: 1400, height: 860, maximized: false }
const FILE = (): string => path.join(app.getPath('userData'), 'window-state.json')

/** Saved state, validated against the displays that exist right now (an unplugged monitor must not hide the window). */
export function loadWindowState(): WindowState {
  let s: WindowState = { ...DEFAULT }
  try {
    const raw = JSON.parse(readFileSync(FILE(), 'utf8')) as Partial<WindowState>
    if (Number.isFinite(raw.width) && Number.isFinite(raw.height)) {
      s = {
        x: Number.isFinite(raw.x) ? raw.x : undefined,
        y: Number.isFinite(raw.y) ? raw.y : undefined,
        width: Math.max(760, raw.width as number),
        height: Math.max(480, raw.height as number),
        maximized: !!raw.maximized
      }
    }
  } catch {
    /* first run or unreadable: defaults */
  }
  if (s.x !== undefined && s.y !== undefined) {
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea
      const ox = Math.min(s.x! + s.width, a.x + a.width) - Math.max(s.x!, a.x)
      const oy = Math.min(s.y! + s.height, a.y + a.height) - Math.max(s.y!, a.y)
      return ox >= 100 && oy >= 100
    })
    if (!visible) {
      delete s.x
      delete s.y
    }
  }
  // fit the monitor the window will open on (a large window on a 4K side screen keeps its size there)
  const work =
    s.x !== undefined && s.y !== undefined
      ? screen.getDisplayMatching({ x: s.x, y: s.y, width: s.width, height: s.height }).workArea
      : screen.getPrimaryDisplay().workArea
  s.width = Math.min(s.width, work.width)
  s.height = Math.min(s.height, work.height)
  // and within it: a monitor taken away or a bigger scale left the size cut down but the corner where it was — the right
  // edge and the × off the screen, or the title bar above it
  if (s.x !== undefined && s.y !== undefined) {
    s.x = Math.max(work.x, Math.min(s.x, work.x + work.width - s.width))
    s.y = Math.max(work.y, Math.min(s.y, work.y + work.height - s.height))
  }
  return s
}

/** Save on move / resize (debounced) and on close; the normal bounds are kept while maximized. `maximizeWaiting`: the
 *  window is to be maximized when first shown (started hidden at sign-in) — it is not yet, and a quit before that wrote
 *  "not maximized" (R5). */
export function trackWindowState(win: BrowserWindow, maximizeWaiting: () => boolean = () => false): void {
  let timer: NodeJS.Timeout | null = null
  const snapshot = (): WindowState => {
    const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds()
    return { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() || maximizeWaiting() }
  }
  const save = (): void => {
    if (win.isDestroyed() || win.isMinimized()) return
    void fs.writeFile(FILE(), JSON.stringify(snapshot())).catch(() => undefined)
  }
  const later = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(save, 500)
  }
  win.on('resize', later)
  win.on('move', later)
  win.on('maximize', later)
  win.on('unmaximize', later)
  win.on('close', () => {
    if (timer) clearTimeout(timer)
    save()
  })
}
