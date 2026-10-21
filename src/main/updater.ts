// Updates through electron-updater. Active only in an installed build whose package carries app-update.yml, which
// electron-builder writes when `build.publish` names where releases live; a development run or a portable folder
// build has none and never checks. The new version downloads in the background and installs when the app quits
// (or right away from the toast's button).
import { app, BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { UpdateState } from '@shared/types'
import { t } from '@shared/i18n'
import { installed } from './defaultfm'

type Updater = typeof import('electron-updater').autoUpdater

let updater: Updater | null = null
let state: UpdateState = { status: 'unavailable' }

/**
 * An installed copy only (its uninstaller beside it: defaultfm.ts installed()). A packaged folder carries
 * app-update.yml too (dist\win-unpacked, started for a test with a profile of its own, updates on by default): it took
 * an update, told the installer to go into its own folder, and the real installation's registration was pointed there
 * (R5).
 */
export function updatesSupported(): boolean {
  return app.isPackaged && existsSync(path.join(process.resourcesPath, 'app-update.yml')) && installed()
}

const stateListeners = new Set<(s: UpdateState) => void>()
/** Main-side subscribers (the notification area's menu offers a downloaded update). */
export function onUpdateStateChange(fn: (s: UpdateState) => void): void {
  stateListeners.add(fn)
}

function set(next: UpdateState): void {
  state = next
  // the main window (its toast) and the settings window (its status line)
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('app:updateState', state)
  for (const fn of stateListeners) fn(state)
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
  // its own log prints each failure whole (a stack and the HTTP dump): one line is enough
  const line = (m: unknown): string => String(m instanceof Error ? m.message : m).split('\n')[0].slice(0, 300)
  autoUpdater.logger = {
    info: (m?: unknown) => console.log('[update]', line(m)),
    warn: (m?: unknown) => console.warn('[update]', line(m)),
    error: (m?: unknown) => console.error('[update]', line(m)),
    debug: () => undefined
  }
  autoUpdater.autoDownload = true
  // (not when Windows signs out, restarts or shuts down: electron-updater installs on the app's 'quit', which Electron
  // does not emit then, as its documentation says; WM_QUERYENDSESSION / WM_ENDSESSION sent to the window installed
  // nothing, scripts/e2e/update/app.mjs E3, 2026-10-15. So no guard for a session end: the update seen cut off by a
  // restart, on 2026-10-13, had started on an ordinary quit just before)
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.disableWebInstaller = true // the full installer is published, never the web one
  // a quit with an update downloaded runs the installer (autoInstallOnAppQuit, on the app's 'quit'): it is told where
  // this copy is first (will-quit comes before quit)
  app.on('will-quit', () => {
    if (state.status === 'ready') pointInstallerHere()
  })
  autoUpdater.on('checking-for-update', () => set({ status: 'checking' }))
  autoUpdater.on('update-not-available', () => set({ status: 'latest' }))
  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, percent: 0 }))
  autoUpdater.on('download-progress', (p) => set({ ...state, status: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }))
  autoUpdater.on('error', (err) => {
    // the raw message is a whole HTTP dump (headers, cookies): the first line goes to the log, a short reason to
    // the settings window
    const raw = String(err?.message ?? err)
    console.error('[update]', raw.split('\n')[0].slice(0, 300))
    set({ status: 'error', message: updateError(raw) })
  })
  updater = autoUpdater
  return updater
}

/** What went wrong, in a few words the user can act on. */
function updateError(raw: string): string {
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|net::ERR_/.test(raw)) return t('インターネットに接続できません')
  if (/^\s*(HttpError: )?404\b/.test(raw)) return t('配信元が見つかりません')
  if (/No published versions/i.test(raw)) return t('公開されている版がまだありません')
  if (/sha512 checksum mismatch|checksum/i.test(raw)) return t('ダウンロードしたファイルが壊れていました。次の確認でやり直します')
  return raw.split('\n')[0].slice(0, 120)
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
    // said (a build missing its updater — 2026-10-03 — showed nothing at 今すぐ確認, and stayed on its version unawares)
    set({ status: 'error', message: t('更新の仕組みを読み込めませんでした。最新版をダウンロードしてインストールし直してください') })
    return null
  })
  if (!u) return state
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'ready') return state
  await u.checkForUpdates().catch(() => undefined) // reported through the 'error' event
  return state
}

export function installUpdate(): void {
  // silently (no installer pages: the NSIS installer is the assisted kind) and start the new version afterwards
  if (updater && state.status === 'ready') {
    pointInstallerHere()
    updater.quitAndInstall(true, true)
  }
}

/**
 * The installer puts the new version where the registry says (HKCU\Software\<GUID>), or in Programs\Bipane when that
 * is gone — and it was gone after an update cut off by a restart, as it seemed (2026-09-26), and again when 0.16.0
 * came. A copy updated from Explore Me lives in Programs\Explore Me: 0.16.0 went into a second copy in Programs\Bipane,
 * each later update into whichever folder was registered last, and the copy the taskbar or the Dock started stayed on
 * its version (2026-10-15). So the installer is told this copy's folder (build/installer.nsh, customInit), through its
 * environment. A copy whose keys are gone, and so missing from Settings > Apps, gets them back in full from its next
 * update, and the entry uninstalls it (scripts/e2e/update/installers.ps1 T7).
 * Not electron-updater's own installDirectory (/D=): the update lands here with it too, but the old version taken out
 * is still the registered copy's — the other copy was deleted and its shortcut led nowhere (tried 2026-10-15).
 * Set only just before the installer starts, not for the programs this app starts meanwhile.
 */
function pointInstallerHere(): void {
  process.env.EXPLOREME_UPDATE_DIR = path.dirname(process.execPath)
}
