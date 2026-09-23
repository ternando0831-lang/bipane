// "Open folders with Explore Me" (the default verb of file-system folders and drives, per user). The registry work
// is the helper's (DefaultFm.cs): reg.exe prints an unset default value as localized text that reads like a value.
import { app } from 'electron'
import { t } from '@shared/i18n'
import * as host from './shellhost'

/** The command the shell runs: the packaged exe, or electron.exe + the app folder while developing. */
function command(): string {
  const exe = `"${process.execPath}"`
  return app.isPackaged ? `${exe} "%1"` : `${exe} "${app.getAppPath()}" "%1"`
}

export async function isDefaultFileManager(): Promise<boolean> {
  if (!host.available()) return false
  return host.call<boolean>('defaultFmGet', { command: command() })
}

export async function setDefaultFileManager(on: boolean): Promise<void> {
  if (!host.available()) throw new Error(t('補助プロセスが動いていないため設定できません'))
  await host.call('defaultFmSet', { on, command: command(), label: t('Explore Me で開く'), icon: `"${process.execPath}",0` })
}
