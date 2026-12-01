import type { DriveInfo } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { alert } from './dialog'

// 取り出す (a USB stick, a card, a disc, a mounted image): Windows' own eject, as in Explorer's menu for a drive.

/** Which drives offer it, asked once per drive in the background so a menu knows without waiting. Keyed by root,
 *  type and label: a drive replaced under the same letter is asked again. */
const known = new Map<string, boolean>()
const keyOf = (d: DriveInfo): string => `${d.path.toLowerCase()}|${d.type ?? ''}|${d.label}`

export function ejectable(d: DriveInfo): boolean {
  return d.kind !== 'portable' && known.get(keyOf(d)) === true
}

/** Drop cached eject capability for drives that were removed, ejected or replaced. */
export function forgetEjectFor(roots: Iterable<string>): void {
  const drop = new Set([...roots].map((r) => r.toLowerCase()))
  for (const k of [...known.keys()]) {
    const root = k.split('|', 1)[0]
    if (drop.has(root)) known.delete(k)
  }
}

/** Ask about the drives not asked yet (portable devices, network drives and RAM disks never eject). Resolves true when
 *  one turned out to be ejectable (its menu gains the item). */
export async function probeEject(drives: DriveInfo[]): Promise<boolean> {
  let found = false
  await Promise.all(
    drives
      .filter((d) => d.kind !== 'portable' && !known.has(keyOf(d)) && d.type !== 4 && d.type !== 6)
      .map(async (d) => {
        try {
          const ok = await api.shell.canEject(d.path)
          known.set(keyOf(d), ok)
          if (ok) found = true
        } catch {
          /* transient helper failure: leave uncached so the next probe retries */
        }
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

// ネットワーク ドライブ (E5): Windows' own dialogs to map one and to let one go, and a mapped drive's 切断 in its menu

/** A drive's menu: 取り出す when Windows offers it, 切断 for a mapped network drive */
export function driveMenu(d: DriveInfo): Array<{ label: string; action: () => void }> | undefined {
  if (d.kind === 'portable') return [{ label: t('エクスプローラーで開く'), action: () => void api.shell.openInExplorer(d.path) }]
  if (d.type === 4) return [{ label: t('切断'), action: () => void disconnectDrive(d.path) }]
  return ejectable(d) ? [{ label: t('取り出す'), action: () => void ejectDrive(d.path) }] : undefined
}

/** ネットワーク ドライブの割り当て… / ネットワーク ドライブの切断…: Windows' dialogs; the drives are read again after */
export async function networkDriveDialog(action: 'map' | 'disconnectDialog'): Promise<void> {
  if (action === 'disconnectDialog') hooks.before()
  try {
    await api.shell.networkDrive({ action })
  } catch (err) {
    await alert(action === 'map' ? t('ネットワーク ドライブを割り当てられませんでした') : t('ネットワーク ドライブを切断できませんでした'), (err as Error).message)
  }
  // (what went: tabs on it go elsewhere; what came: the drive lists show it)
  hooks.after('', false)
}

export async function disconnectDrive(root: string): Promise<void> {
  hooks.before()
  let failed: Error | null = null
  try {
    await api.shell.networkDrive({ action: 'disconnect', drive: root })
  } catch (err) {
    failed = err as Error
  }
  hooks.after(root, !failed)
  if (failed) await alert(t('ネットワーク ドライブを切断できませんでした'), failed.message)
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
  if (gone) forgetEjectFor([root])
  hooks.after(root, gone)
  if (failed) await alert(t('取り出せませんでした'), failed.message)
}
