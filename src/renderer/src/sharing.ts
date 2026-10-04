// クイック アクセスと共有 (設定 → 全般): Bipane's pins are Windows' Quick Access — Explorer's navigation pane and
// every app's Open / Save dialogs show the same folders, in the same order and under the same names (Explorer's).
// `settings.favorites` stays what the sidebar, the home page and the palette draw: while sharing it mirrors Quick
// Access (read at start-up, when Windows rewrites the pins, when the window comes back), and pinning or unpinning goes
// to Quick Access first. The main process watches the pins and renames a pinned folder through the shell (its rename
// takes the pin along, in its place: quickaccess.ts).
import type { QaPin } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { alert, infoToast, modal } from './dialog'
import type { PathMap } from './format'
import { keepWhenUnshared, missingFromQa, pinsFromQa, samePins } from './qapins'
import { FAVORITES_MAX, isFavorite, settings } from './state'

export interface SharingHost {
  /** the pins changed: save, and redraw the sidebar, the home pages… */
  listsChanged(): void
  /** save (and publish the preferences: the settings window's switch follows) */
  persist(): void
  /** the standard places the sidebar shows on its own while not sharing (their paths) */
  places(): string[]
}

let host: SharingHost | null = null

export function initSharing(h: SharingHost): void {
  host = h
  api.qa.onChanged(() => void syncPins())
  // a change may have gone unseen (a watch that failed): read again when the window comes back
  window.addEventListener('focus', () => {
    if (settings.shareQuickAccess) void syncPins()
  })
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

let seq = 0
/** sharing is being switched on: Bipane's own pins are going into Quick Access — nothing read meanwhile is shown */
let joining = false
/** Read Windows' pins and show them (sharing on). false: they could not be read (the last ones read stay). */
export async function syncPins(): Promise<boolean> {
  const my = ++seq
  let list: QaPin[]
  try {
    list = await api.qa.list()
  } catch {
    return false
  }
  if (my !== seq || !settings.shareQuickAccess || joining) return true
  const pins = pinsFromQa(list, FAVORITES_MAX)
  if (!samePins(pins, settings.favorites)) {
    settings.favorites = pins
    host?.listsChanged()
  }
  return true
}

/**
 * At start-up. `ask`: an earlier version's pins and the question never asked — once the window is up, whether to share
 * them (sharing waits for the answer). Otherwise sharing as saved (on for a first run).
 */
export function startSharing(ask: boolean): void {
  // (said either way: after a reload the main process may still be watching for the page before)
  api.qa.watch(settings.shareQuickAccess)
  // the pins read last time are shown meanwhile: read them again once the window is up (the first listing comes
  // first) — at once only when there are none yet (a first run)
  if (settings.shareQuickAccess) setTimeout(() => void syncPins(), settings.favorites.length ? 1000 : 0)
  if (ask) setTimeout(() => void askOnce(), 1500)
}

async function askOnce(): Promise<void> {
  if (settings.qaAsked) return
  const n = settings.favorites.length
  const r = await modal({
    title: t('ピン留めを Windows と共有しますか？'),
    body: (c) => {
      const p = document.createElement('p')
      p.className = 'dialog-text'
      p.textContent = t(
        'Bipane のピン留め {n} 件を Windows のクイック アクセスにも追加し、これからはエクスプローラーやファイルを開くダイアログと同じピン留めを使います。並びと名前はエクスプローラーと同じになります。あとから 設定 → 全般 で切り替えられます。',
        { n }
      )
      c.append(p)
    },
    buttons: [
      { label: t('共有しない'), value: 'no' },
      { label: t('共有する'), value: 'yes', primary: true }
    ],
    // (it comes up 1.5 s after start: an Enter typed into the list meanwhile must not answer it)
    passive: true
  })
  settings.qaAsked = true
  if (r === 'yes') await setSharing(true)
  else host?.persist()
}

/**
 * Sharing on: what Bipane had pinned and Quick Access has not is added at its end (in order), and from then on the
 * pins are Quick Access's. Off: the pins stay as they are, as Bipane's own (without the standard places, which the
 * sidebar shows on its own then); nothing is taken out of Quick Access.
 */
export async function setSharing(on: boolean): Promise<void> {
  if (!on) {
    settings.shareQuickAccess = false
    settings.qaAsked = true // (a choice made in the settings: the question is not asked any more)
    api.qa.watch(false)
    seq++ // (a read under way is not shown)
    settings.favorites = keepWhenUnshared(settings.favorites, host?.places() ?? [])
    host?.listsChanged()
    return
  }
  // what Bipane has pinned, as it is now: a read of Quick Access already on its way (the window came back to the front)
  // showed Quick Access's pins in their place before the missing ones were added, and those were lost (R4)
  const mine = settings.favorites.slice()
  joining = true
  seq++
  let list: QaPin[]
  const add: typeof mine = []
  const failed: string[] = []
  try {
    try {
      list = await api.qa.list()
    } catch (err) {
      settings.shareQuickAccess = false
      host?.persist() // (the settings window's switch goes back off)
      void alert(t('クイック アクセスと共有できませんでした'), t('Windows のクイック アクセスを読めませんでした: {reason}', { reason: message(err) }))
      return
    }
    settings.shareQuickAccess = true
    settings.qaAsked = true
    add.push(...missingFromQa(mine, list))
    // (half a second each: say what is going on when it takes a while)
    if (add.length > 3) infoToast(t('クイック アクセスにピン留め {n} 件を追加しています…', { n: add.length }), add.length * 500)
    for (const f of add) {
      if (!settings.shareQuickAccess) break // (switched off again meanwhile)
      try {
        if (!(await api.qa.pin(f.path))) failed.push(f.path)
      } catch {
        failed.push(f.path)
      }
    }
  } finally {
    joining = false
  }
  // switched off while the pins went in: it stays off — no watch, no pins read back over Bipane's own
  if (!settings.shareQuickAccess) return
  api.qa.watch(true)
  await syncPins()
  host?.persist()
  const n = add.length - failed.length
  if (n) infoToast(t('クイック アクセスにピン留め {n} 件を追加しました', { n }), 3000)
  if (failed.length)
    void alert(
      t('一部のピン留めを追加できませんでした'),
      t('次のフォルダーは、見つからないか接続できないため、クイック アクセスに追加できませんでした。あとで改めてピン留めしてください。') +
        '\n\n' +
        failed.slice(0, 8).join('\n') +
        (failed.length > 8 ? '\n' + t('ほか {n} 件', { n: failed.length - 8 }) : '')
    )
}

/** ピン留め (the menus, a key the user gave it; sharing on): pin or unpin in Quick Access. */
export async function toggleShared(path: string): Promise<'added' | 'removed' | 'full' | 'failed'> {
  const pinned = isFavorite(path)
  if (!pinned && settings.favorites.length >= FAVORITES_MAX) return 'full'
  try {
    const ok = pinned ? await api.qa.unpin(path) : await api.qa.pin(path)
    if (!ok) throw new Error(t('Windows から応答がありませんでした'))
  } catch (err) {
    void alert(pinned ? t('クイック アクセスから外せませんでした') : t('クイック アクセスにピン留めできませんでした'), message(err))
    return 'failed'
  }
  await syncPins()
  return pinned ? 'removed' : 'added'
}

/** Folders dropped on the pinned section (sharing on): each pinned in Quick Access, in order. */
export async function pinShared(paths: string[]): Promise<{ added: number; failed: string[]; full: boolean }> {
  let added = 0
  let full = false
  const failed: string[] = []
  for (const p of paths) {
    if (isFavorite(p)) continue
    if (settings.favorites.length + added >= FAVORITES_MAX) {
      full = true
      break
    }
    try {
      if (await api.qa.pin(p)) added++
      else failed.push(p)
    } catch {
      failed.push(p)
    }
  }
  await syncPins()
  return { added, failed, full }
}

/**
 * Items the app moved or renamed (sharing on): a pin Quick Access still has on an old path is put on the new one. A
 * folder renamed through the shell has taken its pin along already, in its place; one moved (or renamed without the
 * shell) is pinned again at the end — the old pin off first: with it still there, "pintohome" on the folder's new path
 * did not come back for over 10 s (measured 2026-09-27; off first, then on, took half a second).
 */
export function followSharedMoves(map: PathMap): Promise<void> {
  // one after the other: two at once would both find a moved pin on its old path and both put it on the new one
  following = following.then(() => followNow(map)).catch(() => undefined)
  return following
}
let following: Promise<void> = Promise.resolve()
async function followNow(map: PathMap): Promise<void> {
  if (!settings.shareQuickAccess) return
  let list: QaPin[]
  try {
    list = await api.qa.list()
  } catch {
    return
  }
  for (const q of list) {
    if (!q.fs) continue
    const to = map(q.path)
    if (to === q.path) continue
    // (really moved: there now and gone from before — a folder that went over only in part keeps its pin)
    if (!(await api.fs.exists(to)) || (await api.fs.exists(q.path))) continue
    try {
      if (await api.qa.unpin(q.path)) await api.qa.pin(to)
    } catch (err) {
      // (the old one stays when it could not be taken off, as Explorer leaves one)
      console.error('[sharing] moving a pin', q.path, '→', to, err)
    }
  }
  await syncPins()
}
