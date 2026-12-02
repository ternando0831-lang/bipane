// Other apps Bipane hands things to (VS Code, Windows' share sheet), asked once at start.
import { t } from '@shared/i18n'
import { api } from './api'
import { alert } from './dialog'

/** VS Code's name when it is installed ('VS Code' / 'VS Code Insiders'), else null: the menus leave it out. */
export const apps: { code: string | null } = { code: null }
void api.shell.codeEditor().then((n) => (apps.code = n))

export function openInCode(path: string): void {
  void api.shell.openInCode(path).catch((err: Error) => void alert(t('開けませんでした'), err.message))
}

export function openTerminal(path: string): void {
  void api.shell.openTerminal(path).catch((err: Error) => void alert(t('開けませんでした'), err.message))
}

/** Windows' share sheet for files (folders cannot be shared there). */
export function shareFiles(paths: string[]): void {
  if (!paths.length) return
  void api.shell.share(paths).catch((err: Error) => void alert(t('共有できませんでした'), err.message))
}
