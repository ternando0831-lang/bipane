import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { IconRequest, OpRequest, SearchRequest, StatInfo, ThumbRequest } from '@shared/types'
import { listDir, listDrives, quickPlaces, recentFiles, describeError } from './listing'
import { cancelOp, checkConflicts, closeAllWatchers, removePaths, runOp, trashPaths, unwatchDir, watchDir } from './fsops'
import { cancelSearch, startSearch } from './search'
import { cancelThumbs, getIconDataUrl, getThumb } from './icons'
import * as shellhost from './shellhost'
import * as shellx from './shellx'
import { loadWindowState, trackWindowState } from './winstate'
import { dirSize } from './dirsize'
import { listZip, unzip, zipPaths } from './archive'

let win: BrowserWindow | null = null

/** A path given on the command line (`explore-me C:\some\dir`), consumed once by the renderer at boot. */
let launchPath: string | null = null

function pathFromArgv(argv: string[], cwd: string): string | null {
  // dev: electron.exe <app dir> [args]; packaged: app.exe [args] — drop switches and the app dir itself
  const appDir = path.resolve(app.getAppPath()).toLowerCase()
  const rest = argv
    .slice(1)
    .filter((a) => !a.startsWith('-'))
    .map((a) => path.resolve(cwd, a))
    .filter((a) => a.toLowerCase() !== appDir)
  return rest[0] ?? null
}

// Mica-like desk colors (what the renderer paints under the caption buttons)
const THEME = {
  light: { bg: '#f1f1f0', symbol: '#1b1b19' },
  dark: { bg: '#0e0e10', symbol: '#f2f2f0' }
}
const TITLEBAR_H = 44

function applyTheme(dark: boolean): void {
  if (!win || win.isDestroyed()) return
  const t = dark ? THEME.dark : THEME.light
  win.setBackgroundColor(t.bg)
  win.setTitleBarOverlay({ color: t.bg, symbolColor: t.symbol, height: TITLEBAR_H })
  // shell menus drawn by the helper follow the app theme
  void shellhost.call('theme', { dark }).catch(() => undefined)
}

function createWindow(): void {
  const t = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light
  const state = loadWindowState()
  win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: t.bg,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: t.bg, symbolColor: t.symbol, height: TITLEBAR_H },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      plugins: true // Chromium's built-in PDF viewer for the preview pane
    }
  })
  if (state.maximized) win.maximize()
  trackWindowState(win)
  win.once('ready-to-show', () => win?.show())
  // The renderer owns every shortcut. Without this the default menu grabs Alt (menu bar), Ctrl+R (reload)
  // and friends before the page sees them; DevTools stays reachable on F12 while unpackaged.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) {
      win?.webContents.toggleDevTools()
      e.preventDefault()
    }
  })
  // safety net: never leave the user with an invisible window
  setTimeout(() => {
    if (win && !win.isDestroyed() && !win.isVisible()) win.show()
  }, 3000)
  win.webContents.on('did-fail-load', (_e, code, desc, url) => console.error('[load failed]', code, desc, url))
  win.webContents.on('did-finish-load', () => console.log('[loaded]', win?.webContents.getURL()))
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 2) console.error(`[renderer] ${message} (${source}:${line})`)
  })
  win.webContents.on('render-process-gone', (_e, d) => console.error('[renderer gone]', d.reason))
  win.on('maximize', () => win?.webContents.send('win:maximized', true))
  win.on('unmaximize', () => win?.webContents.send('win:maximized', false))
  win.on('closed', () => {
    win = null
  })
  // The renderer is local UI only: never let it navigate away (e.g. a file dropped outside a drop zone)
  // and never open anything but web links.
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // a reload (dev) loses the renderer's watch refcounts; start clean
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame) closeAllWatchers()
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function wrap<T extends unknown[], R>(fn: (...args: T) => Promise<R> | R) {
  return async (_e: Electron.IpcMainInvokeEvent, ...args: T): Promise<R> => {
    try {
      return await fn(...args)
    } catch (err) {
      throw new Error(describeError(err))
    }
  }
}

function registerIpc(): void {
  // ---- fs ----
  ipcMain.handle('fs:list', wrap((p: string) => listDir(p)))
  ipcMain.handle('fs:drives', wrap(() => listDrives()))
  ipcMain.handle('fs:places', wrap(() => quickPlaces()))
  ipcMain.handle('fs:recentFiles', wrap((n: number) => recentFiles(n)))
  ipcMain.handle(
    'fs:exists',
    wrap(async (p: string) => {
      try {
        await fs.access(p)
        return true
      } catch {
        return false
      }
    })
  )
  ipcMain.handle(
    'fs:stat',
    wrap(async (p: string): Promise<StatInfo | null> => {
      try {
        const st = await fs.stat(p)
        return { isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs, birthtime: st.birthtimeMs }
      } catch {
        return null
      }
    })
  )
  ipcMain.handle(
    'fs:listNames',
    wrap(async (dir: string) => {
      const d = await fs.readdir(dir, { withFileTypes: true })
      return d.slice(0, 3000).map((x) => ({ name: x.name, isDir: x.isDirectory() }))
    })
  )
  ipcMain.handle(
    'fs:resolve',
    wrap(async (input: string, base: string) => {
      let s = input.trim().replace(/^"|"$/g, '').replace(/\//g, '\\')
      s = s.replace(/%([^%]+)%/g, (m, name: string) => {
        const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())
        return key ? process.env[key] ?? m : m
      })
      if (s === '~' || s.startsWith('~\\')) s = app.getPath('home') + s.slice(1)
      if (/^[A-Za-z]:$/.test(s)) s += '\\'
      const full = s ? path.resolve(base, s) : base
      try {
        const st = await fs.stat(full)
        return { path: full, kind: st.isDirectory() ? 'dir' : 'file' }
      } catch {
        return { path: full, kind: 'missing' }
      }
    })
  )
  ipcMain.handle(
    'fs:readHead',
    wrap(async (p: string, maxBytes: number) => {
      const fh = await fs.open(p, 'r')
      try {
        const want = Number.isFinite(maxBytes) ? maxBytes : 64 * 1024
        const buf = Buffer.alloc(Math.max(1, Math.min(want, 1024 * 1024)))
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
        const st = await fh.stat()
        const slice = buf.subarray(0, bytesRead)
        const truncated = st.size > bytesRead
        const decoded = decodeText(slice, truncated)
        return { ...decoded, truncated }
      } finally {
        await fh.close()
      }
    })
  )
  ipcMain.handle('fs:mkdir', wrap((p: string) => fs.mkdir(p)))
  ipcMain.handle('fs:createFile', wrap((p: string) => fs.writeFile(p, '', { flag: 'wx' })))
  ipcMain.handle(
    'fs:rename',
    wrap(async (from: string, to: string) => {
      if (from.toLowerCase() !== to.toLowerCase()) {
        try {
          await fs.access(to)
          throw Object.assign(new Error('exists'), { code: 'EEXIST' })
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw e
        }
      }
      await fs.rename(from, to)
    })
  )
  ipcMain.handle('fs:trash', wrap((paths: string[]) => trashPaths(paths)))
  ipcMain.handle('fs:remove', wrap((paths: string[]) => removePaths(paths)))
  ipcMain.handle('fs:checkConflicts', wrap((s: string[], d: string) => checkConflicts(s, d)))
  ipcMain.handle('fs:run', (e, req: OpRequest) => runOp(req, e.sender))
  ipcMain.handle('fs:cancel', wrap((id: string) => cancelOp(id)))
  ipcMain.handle('fs:dirSize', (e, req: { id: string; path: string }) => {
    void dirSize(req, e.sender)
  })
  ipcMain.handle('fs:watch', (e, p: string) => watchDir(p, e.sender))
  ipcMain.handle('fs:unwatch', (_e, p: string) => unwatchDir(p))

  // ---- search ----
  ipcMain.handle('search:start', (e, req: SearchRequest) => {
    void startSearch(req, e.sender)
  })
  ipcMain.handle('search:cancel', (_e, id: string) => cancelSearch(id))

  // ---- icons / thumbnails ----
  ipcMain.handle('icon:get', (_e, req: IconRequest) => getIconDataUrl(req))
  ipcMain.handle('thumb:get', (_e, req: ThumbRequest) => getThumb(req))
  ipcMain.handle('thumb:cancel', (_e, keys: string[]) => cancelThumbs(keys))

  // ---- shell ----
  ipcMain.handle('shell:open', wrap((p: string) => shellx.openPath(p)))
  ipcMain.handle('shell:openWith', wrap((p: string) => shellx.openWith(p)))
  ipcMain.handle('shell:showInExplorer', wrap((p: string) => shellx.showInExplorer(p)))
  ipcMain.handle('shell:properties', wrap((ps: string[]) => shellx.showProperties(ps)))
  ipcMain.handle('shell:openTerminal', wrap((d: string) => shellx.openTerminal(d)))
  ipcMain.handle('shell:copyFiles', wrap((paths: string[], cut: boolean) => shellx.copyFilesToClipboard(paths, cut)))
  ipcMain.handle('shell:readFiles', wrap(() => shellx.readFilesFromClipboard()))
  ipcMain.handle('shell:clearClipboard', wrap(() => shellx.clearClipboard()))
  ipcMain.handle('shell:copyText', wrap((t: string) => shellx.copyText(t)))
  ipcMain.handle('shell:readShortcut', wrap((p: string) => shellx.readShortcut(p)))
  ipcMain.on('shell:startDrag', async (e, paths: string[]) => {
    if (!paths.length) return
    let icon = nativeImage.createEmpty()
    try {
      icon = await app.getFileIcon(paths[0], { size: 'normal' })
    } catch {
      /* fallback below */
    }
    if (icon.isEmpty()) icon = nativeImage.createFromDataURL(BLANK_DRAG_ICON)
    e.sender.startDrag({ file: paths[0], files: paths, icon })
  })

  // ---- window ----
  ipcMain.on('win:minimize', () => win?.minimize())
  ipcMain.on('win:toggleMaximize', () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()))
  ipcMain.on('win:close', () => win?.close())
  ipcMain.handle('win:isMaximized', () => !!win?.isMaximized())
  ipcMain.on('win:setTheme', (_e, dark: boolean) => applyTheme(dark))
  ipcMain.handle('win:systemDark', () => nativeTheme.shouldUseDarkColors)

  // ---- archive (Windows bsdtar) ----
  ipcMain.handle('archive:zip', (e, req: { id: string; sources: string[]; out: string }) => {
    void zipPaths(req, e.sender)
  })
  ipcMain.handle('archive:list', wrap((z: string) => listZip(z)))
  ipcMain.handle('archive:unzip', (e, req: { id: string; zip: string; destDir: string; overwrite: boolean }) => {
    void unzip(req, e.sender)
  })

  // ---- app ----
  ipcMain.handle('app:launchPath', () => {
    const p = launchPath
    launchPath = null
    return p
  })
  nativeTheme.on('updated', () => {
    if (win && !win.isDestroyed()) win.webContents.send('win:systemTheme', nativeTheme.shouldUseDarkColors)
  })
}

/** Text preview decoding: UTF-8 / UTF-16 by BOM, strict UTF-8, then Shift_JIS as the local fallback. */
function decodeText(buf: Buffer, truncated: boolean): { text: string; binary: boolean; encoding: string } {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    const even = buf.subarray(2, 2 + Math.floor((buf.length - 2) / 2) * 2)
    return { text: even.toString('utf16le'), binary: false, encoding: 'UTF-16 LE' }
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const even = buf.subarray(2, 2 + Math.floor((buf.length - 2) / 2) * 2)
    return { text: even.swap16().toString('utf16le'), binary: false, encoding: 'UTF-16 BE' }
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), binary: false, encoding: 'UTF-8' }
  }
  // crude binary sniff: NUL bytes in the first chunk
  if (buf.subarray(0, 4096).includes(0)) return { text: '', binary: true, encoding: '' }
  // a truncated read may end mid-character: drop up to 3 trailing continuation bytes
  let body = buf
  if (truncated) {
    let cut = buf.length
    for (let i = 1; i <= 3 && cut - i >= 0; i++) {
      const b = buf[cut - i]
      if ((b & 0xc0) === 0x80) continue
      if (b >= 0xc0) cut -= i // lead byte of an incomplete sequence
      break
    }
    body = buf.subarray(0, cut)
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), binary: false, encoding: 'UTF-8' }
  } catch {
    try {
      return { text: new TextDecoder('shift_jis').decode(buf), binary: false, encoding: 'Shift_JIS' }
    } catch {
      return { text: buf.toString('latin1'), binary: false, encoding: 'Latin-1' }
    }
  }
}

// 1x1 transparent PNG (startDrag requires a non-empty icon)
const BLANK_DRAG_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

// last-resort logging: a throw in a fire-and-forget handler must not take the app down silently
process.on('uncaughtException', (err) => console.error('[main uncaught]', err))
process.on('unhandledRejection', (err) => console.error('[main unhandled rejection]', err))

// One process: a second launch hands its path to the running window instead of opening another
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.focus()
    const p = pathFromArgv(argv, cwd)
    if (p) win.webContents.send('app:openPath', p)
  })
}
launchPath = pathFromArgv(process.argv, process.cwd())
app.setAppUserModelId('dev.terua.exploreme')

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  shellhost.warmUp() // the first listing should not pay for starting the helper
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => app.quit())
