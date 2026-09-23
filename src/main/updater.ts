// Updates through electron-updater. Active only in an installed build whose package carries app-update.yml, which
// electron-builder writes when `build.publish` names where releases live; a development run or a portable folder
// build has none and never checks. The new version downloads in the background and installs when the app quits
// (or right away from the toast's button).
import { app, BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { UpdateState } from '@shared/types'

type Updater = typeof import('electron-updater').autoUpdater

let updater: Updater | null = null
let state: UpdateState = { status: 'unavailable' }

export function updatesSupported(): boolean {
  return app.isPackaged && existsSync(path.join(process.resourcesPath, 'app-update.yml'))
}

function set(next: UpdateState): void {
  state = next
  // the main window (its toast) and the settings window (its status line)
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('app:updateState', state)
}

// one load for everyone: the start-up check and 更新を確認 pressed meanwhile must not each wire the listeners
let loading: Promise<Updater | null> | null = null
function load(): Promise<Updater | null> {
  if (!updatesSupported()) return Promise.resolve(null)
  loading ??= loadOnce().catch((err: unknown) => {
    loading = null // a later check may try again
    throw err
  })
  return loading
}

async function loadOnce(): Promise<Updater | null> {
  // electron-updater is CommonJS and defines `autoUpdater` with a getter, which a dynamic import does not see as a
  // named export: it is on the default export (the plain destructuring gave undefined in the installed build)
  const mod = (await import('electron-updater')) as unknown as { autoUpdater?: Updater; default?: { autoUpdater?: Updater } }
  const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater
  if (!autoUpdater) throw new Error('electron-updater did not load')
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.disableWebInstaller = true // the full installer is published, never the web one
  autoUpdater.on('checking-for-update', () => set({ status: 'checking' }))
  autoUpdater.on('update-not-available', () => set({ status: 'latest' }))
  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, percent: 0 }))
  autoUpdater.on('download-progress', (p) => set({ ...state, status: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }))
  autoUpdater.on('error', (err) => {
    console.error('[update]', err.message)
    set({ status: 'error', message: err.message })
  })
  updater = autoUpdater
  return updater
}

export function initUpdates(): void {
  if (!updatesSupported()) state = { status: 'unavailable' }
  else state = { status: 'idle' }
}

export function updateState(): UpdateState {
  return state
}

/** A check that fails (offline, the release server down) only lands in the state; it never throws at the caller. */
export async function checkForUpdates(): Promise<UpdateState> {
  const u = await load().catch((err: Error) => {
    console.error('[update]', err.message)
    return null
  })
  if (!u) return state
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'ready') return state
  await u.checkForUpdates().catch(() => undefined) // reported through the 'error' event
  return state
}

export function installUpdate(): void {
  // silently (no installer pages: the NSIS installer is the assisted kind) and start the new version afterwards
  if (updater && state.status === 'ready') updater.quitAndInstall(true, true)
}
