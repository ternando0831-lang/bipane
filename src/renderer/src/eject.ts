import type { DriveInfo } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { alert } from './dialog'

// 取り出す (a USB stick, a card, a disc, a mounted image): Windows' own eject, as in Explorer's menu for a drive.

/** Which drives offer it, asked once per drive in the background so a menu knows without waiting. Keyed by root and
 *  label: the next USB stick under the same letter is asked again. */
const known = new Map<string, boolean>()
const keyOf = (d: DriveInfo): string => d.path.toLowerCase() + '|' + d.label

export function ejectable(d: DriveInfo): boolean {
  return known.get(keyOf(d)) === true
}

/** Ask about the drives not asked yet (network drives and RAM disks never eject). Resolves true when one turned out
 *  to be ejectable (its menu gains the item). */
export async function probeEject(drives: DriveInfo[]): Promise<boolean> {
  let found = false
  await Promise.all(
    drives
      .filter((d) => !known.has(keyOf(d)) && d.type !== 4 && d.type !== 6)
      .map(async (d) => {
        const ok = await api.shell.canEject(d.path).catch(() => false)
        known.set(keyOf(d), ok)
        if (ok) found = true
      })
  )
  return found
}

interface EjectHooks {
  /** let go of what the page holds open (a playing file in the preview) */
  before(): void
  /** `gone`: the drive is not there any more (tabs on it go elsewhere) */
  after(root: string, gone: boolean): void
}
let hooks: EjectHooks = { before: () => undefined, after: () => undefined }
export function setEjectHooks(h: EjectHooks): void {
  hooks = h
}

/** Windows says when the device can be unplugged, or what is using it; a failure of the call itself is told here. */
export async function ejectDrive(root: string): Promise<void> {
  hooks.before()
  let failed: Error | null = null
  try {
    await api.shell.eject(root)
  } catch (err) {
    failed = err as Error
  }
  const gone = !(await api.fs.exists(root).catch(() => true))
  hooks.after(root, gone)
  if (failed) await alert(t('取り出せませんでした'), failed.message)
}
