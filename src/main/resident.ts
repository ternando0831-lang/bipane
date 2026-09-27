// 常駐 (設定 → 起動とウィンドウ): the window's × hides it and the app stays in the notification area, so the next window
// comes up at once — the helper, the caches and the page are already there. Its icon opens the window; its menu opens
// a new tab or the settings, installs a downloaded update, and quits. サインイン時に起動 starts it hidden at sign-in
// (HKCU\…\Run, written by Electron under the app's AppUserModelId).
import { app, Menu, Tray } from 'electron'
import path from 'node:path'
import { t } from '@shared/i18n'
import { installed } from './defaultfm'
import { loginArgs } from './loginargs'

export interface TrayActions {
  open(): void
  newTab(): void
  settings(): void
  installUpdate(): void
  quit(): void
}

let tray: Tray | null = null
let actions: TrayActions | null = null
let updateVersion: string | null = null

function iconPath(): string {
  // (an .ico with every size: Windows picks the one for the tray's DPI)
  return app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(app.getAppPath(), 'build', 'icon.ico')
}

/** Put the icon in the notification area, or take it away. */
export function showTray(on: boolean, a: TrayActions): void {
  actions = a
  if (!on) {
    tray?.destroy()
    tray = null
    if (!app.isPackaged) delete (globalThis as Record<string, unknown>)['__exploreMeTray']
    return
  }
  if (tray) return
  tray = new Tray(iconPath())
  tray.setToolTip('Explore Me')
  tray.on('click', () => actions?.open())
  buildMenu()
}

export function trayShown(): boolean {
  return !!tray
}

/** A downloaded update waits (its version), or not (null): the menu offers to install it. */
export function trayUpdateReady(version: string | null): void {
  if (updateVersion === version) return
  updateVersion = version
  buildMenu()
}

/** The page chose its language: the menu speaks it. */
export function trayLanguageChanged(): void {
  buildMenu()
}

function buildMenu(): void {
  if (!tray || !actions) return
  const a = actions
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: t('Explore Me を開く'), click: () => a.open() },
    { label: t('新しいタブ'), click: () => a.newTab() },
    { label: t('設定'), click: () => a.settings() }
  ]
  if (updateVersion) items.push({ type: 'separator' }, { label: t('再起動して更新 ({version})', { version: updateVersion }), click: () => a.installUpdate() })
  items.push({ type: 'separator' }, { label: t('終了'), click: () => a.quit() })
  const menu = Menu.buildFromTemplate(items)
  tray.setContextMenu(menu)
  // (a development run only: the tests reach the icon and its menu through the main process's inspector)
  if (!app.isPackaged) (globalThis as Record<string, unknown>)['__exploreMeTray'] = { tray, menu }
}

// ---- サインイン時に起動 ----

/** What Windows runs at sign-in: this exe, started hidden, with this copy's profile when it has one of its own. */
function args(): string[] {
  return loginArgs({ packaged: app.isPackaged, appPath: app.getAppPath(), profile: app.commandLine.hasSwitch('user-data-dir') ? app.getPath('userData') : null })
}

/** Only an installed copy (its uninstaller takes the entry away) or a development run may register. */
export function loginItemAllowed(): boolean {
  return installed()
}

/** `on`: registered for this copy; `blocked`: registered, but switched off in Windows (スタートアップ アプリ). */
export function loginItemState(): { on: boolean; blocked: boolean } {
  const s = app.getLoginItemSettings({ path: process.execPath, args: args() })
  return { on: s.openAtLogin, blocked: s.openAtLogin && !s.executableWillLaunchAtLogin }
}

export function setLoginItem(on: boolean): void {
  if (on && !loginItemAllowed()) throw new Error(t('インストールした Explore Me でだけ設定できます'))
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: args() })
}

/** Started by the sign-in entry: no window until asked for one. */
export const startedInBackground = process.argv.includes('--background')
