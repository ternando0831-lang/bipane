// "Open folders with Explore Me" (the default verb of file-system folders and drives, per user). The registry work
// is the helper's (DefaultFm.cs): reg.exe prints an unset default value as localized text that reads like a value.
import { app } from 'electron'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { t } from '@shared/i18n'
import * as host from './shellhost'

/**
 * The command the shell runs: the packaged exe, or electron.exe + the app folder while developing. A copy started
 * with its own profile (--user-data-dir: a portable setup, a test instance) passes it on, so the folder opens in
 * that same copy rather than in a fresh one on the default profile.
 */
function command(): string {
  const exe = `"${process.execPath}"`
  const profile = app.commandLine.hasSwitch('user-data-dir') ? ` --user-data-dir="${app.getPath('userData')}"` : ''
  return app.isPackaged ? `${exe}${profile} "%1"` : `${exe} "${app.getAppPath()}"${profile} "%1"`
}

const verbArgs = (): Record<string, unknown> => ({ command: command(), label: t('Explore Me で開く'), icon: `"${process.execPath}",0` })

/**
 * An installed copy: its uninstaller sits next to the exe and takes the registration away with it. A packaged folder
 * without one (a copied build) could be deleted with the keys still pointing at it, and then no folder opened from
 * Windows would open at all — so only an installed copy (or a development run) may register.
 */
export function installed(): boolean {
  if (!app.isPackaged) return true
  try {
    return readdirSync(path.dirname(process.execPath)).some((n) => /^Uninstall .*\.exe$/i.test(n))
  } catch {
    return false
  }
}

export async function isDefaultFileManager(): Promise<boolean> {
  if (!host.available()) return false
  return host.call<boolean>('defaultFmGet', { command: command() })
}

export async function setDefaultFileManager(on: boolean): Promise<void> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため設定できません'))
  if (on && !installed()) throw new Error(t('インストールした Explore Me でだけ設定できます'))
  await host.call('defaultFmSet', { on, ...verbArgs() })
}

// ---- Win+E (WinE.cs): its "open a new window" verb runs this app instead of Explorer's window ----

/** What Win+E runs. It passes no folder: `--new-tab` asks a running copy for a new tab on the home page (Win+E opens a
 *  new Explorer window); a first launch starts as usual. */
function winECommand(): string {
  const exe = `"${process.execPath}"`
  const profile = app.commandLine.hasSwitch('user-data-dir') ? ` --user-data-dir="${app.getPath('userData')}"` : ''
  return app.isPackaged ? `${exe}${profile} --new-tab` : `${exe} "${app.getAppPath()}"${profile} --new-tab`
}

export async function isWinE(): Promise<boolean> {
  if (!host.available()) return false
  return host.call<boolean>('winEGet', { command: winECommand() })
}

export async function setWinE(on: boolean): Promise<void> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため設定できません'))
  if (on && !installed()) throw new Error(t('インストールした Explore Me でだけ設定できます'))
  await host.call('winESet', { on, command: winECommand() })
}

/**
 * At start-up (once the page has said which language it uses: the verb's label is shown in Windows' own menus): a
 * registration whose exe is gone (installed again elsewhere) is pointed at this installed copy. Not from a copy
 * started with a profile of its own (a test instance): folders opened from Windows would land in that profile.
 */
export async function repairDefaultFileManager(): Promise<void> {
  if (!app.isPackaged || !installed() || !host.available() || app.commandLine.hasSwitch('user-data-dir')) return
  const fixed = await host.call<boolean>('defaultFmRepair', verbArgs())
  if (fixed) console.log('[defaultfm] re-pointed the folder verb at', process.execPath)
  // Win+E the same way (its command has no label: nothing waits for the language there, but it goes with this)
  const fixedE = await host.call<boolean>('winERepair', { command: winECommand() })
  if (fixedE) console.log('[winE] re-pointed Win+E at', process.execPath)
}
