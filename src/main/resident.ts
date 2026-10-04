// 常駐 (設定 → 起動とウィンドウ): the window's × hides it and the app stays in the notification area, so the next window
// comes up at once — the helper, the caches and the page are already there. Its icon opens the window; its menu opens
// a new tab or the settings, installs a downloaded update, and quits. サインイン時に起動 starts it hidden at sign-in
// (HKCU\…\Run, written by Electron under the app's AppUserModelId).
import { app, Menu, Tray } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { t } from '@shared/i18n'
import { installed } from './defaultfm'
import { loginArgs } from './loginargs'
import { legacyName } from './userdata'
import { system32 } from './winpaths'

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
  tray.setToolTip('Bipane')
  tray.on('click', () => actions?.open())
  buildMenu()
}

export function trayShown(): boolean {
  return !!tray
}

/**
 * × hid the window into the notification area: the first time ever, Windows' own notification says where it went and
 * how it ends — Windows 11 tucks the icons away, and the way to quit was easy to lose (R4). Once per profile (a marker
 * file in it), so it does not come back every day.
 */
export function noteHiddenToTray(): void {
  if (!tray) return
  const marker = path.join(app.getPath('userData'), 'resident-hint')
  if (existsSync(marker)) return
  try {
    writeFileSync(marker, '')
  } catch {
    return // (a profile that cannot be written: said every time would be worse than not at all)
  }
  tray.displayBalloon({
    title: 'Bipane',
    content: t('Bipane は通知領域で動いています。終了するには、通知領域のアイコンを右クリックして「終了」を選んでください。'),
    iconType: 'info'
  })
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
    { label: t('Bipane を開く'), click: () => a.open() },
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

/** Registered for this copy: `openAtLogin` compares the value with this exe's command line, as Electron writes it. */
export function loginItemOn(): boolean {
  return app.getLoginItemSettings({ path: process.execPath, args: args() }).openAtLogin
}

/**
 * `on`: registered for this copy; `blocked`: registered, but switched off in Windows (スタートアップ アプリ). Not from
 * Electron's `executableWillLaunchAtLogin`: it misreads an entry whose path has a space — the installed copy's
 * `…\Programs\Explore Me\` — and says false (launchItems stays empty), so the settings said it was switched off when
 * it was not (measured 2026-10-03; a path without a space reads right, the exe there or not).
 */
export async function loginItemState(): Promise<{ on: boolean; blocked: boolean }> {
  const on = loginItemOn()
  return { on, blocked: on && !(await startupApproved()) }
}

export function setLoginItem(on: boolean): void {
  if (on && !loginItemAllowed()) throw new Error(t('インストールした Bipane でだけ設定できます'))
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: args() })
}

/** The Run value's name: Electron names it after the AppUserModelId (index.ts), which the rename kept. */
const RUN_NAME = 'dev.terua.exploreme'

/**
 * At start-up, after the update to 0.11.0 renamed the exe (Explore Me.exe → Bipane.exe in the same folder): the
 * sign-in entry still runs the old exe, which is gone. It is pointed at this exe, keeping whether it was switched off
 * in Windows (スタートアップ アプリ). The entry is matched by the old exe's exact command line (`openAtLogin` compares
 * the value with it) and whether it is switched off is read from the registry: Electron's `launchItems` stays empty
 * for a path with a space, as the old one has (see loginItemState).
 */
export async function repairLoginItem(): Promise<void> {
  const legacy = legacyName()
  if (!legacy || !app.isPackaged || !loginItemAllowed() || app.commandLine.hasSwitch('user-data-dir')) return
  const old = path.join(path.dirname(process.execPath), `${legacy}.exe`)
  if (old.toLowerCase() === process.execPath.toLowerCase() || existsSync(old)) return
  if (!app.getLoginItemSettings({ path: old, args: args() }).openAtLogin) return
  const enabled = await startupApproved()
  app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args: args(), enabled })
  console.log('[login] re-pointed the sign-in entry at', process.execPath, enabled ? '' : '(switched off in Windows)')
}

/** Whether the entry is switched on in スタートアップ アプリ: the first byte of its StartupApproved value is even (no value = on). */
function startupApproved(): Promise<boolean> {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
  return new Promise((resolve) => {
    execFile(system32('reg.exe'), ['query', key, '/v', RUN_NAME], { windowsHide: true, timeout: 5000 }, (err, out) => {
      const first = err ? null : /REG_BINARY\s+([0-9A-F]{2})/i.exec(String(out))?.[1]
      resolve(first ? (parseInt(first, 16) & 1) === 0 : true)
    })
  })
}

/** Started by the sign-in entry: no window until asked for one. */
export const startedInBackground = process.argv.includes('--background')
