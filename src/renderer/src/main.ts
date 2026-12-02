// first: the UI language is fixed before any other module builds its labels
import { applyStaticText } from './lang'
import type { DriveInfo, Entry } from '@shared/types'
import { isMtpPath, mtpDeviceRoot, parseMtpPath } from '@shared/mtp'
import { getLang, resolveLang, t } from '@shared/i18n'
import { setFoldKana } from '@shared/textmatch'
import './styles.css'
import { api } from './api'
import { benchMark } from './bench'
import { setWicExts } from '@shared/formats'
import { loadNewFileTypes } from './newtypes'
import { isDialogOpen } from './dialog'
import { inArchive, readOnlyNotice } from './archives'
import { setEjectHooks } from './eject'
import { existsCached, forgetExists } from './exists'
import { forgetHomeDrives } from './home'
import { askRemovePermanent, askTrash, checkClipboard, copyOrMove, onClipboardState, onOpCompleted, onRenamed, setFileHolder, whenOpsIdle } from './ops'
import { compareListChanged, compareOn, compareOnlyDiff, holdCompare, setCompare, setCompareOnlyDiff, setupCompare } from './comparemode'
import { usesLabels } from './filter'
import { applyColumnStyles, PaneView, type PaneHost } from './pane'
import { Preview } from './preview'
import { Sidebar } from './sidebar'
import {
  baseName,
  fileUrl,
  HOME_PATH,
  isHomePath,
  isPagePath,
  isTrashPath,
  TRASH_PATH,
  isInsideOf,
  isSameFolderTransfer,
  isSamePath,
  joinPath,
  normalizePath,
  parentOf,
  pathMapper,
  sameVolume,
  transferProblem,
  uid
} from './format'
import {
  FAVORITES_MAX,
  feature,
  isFavorite,
  loadPersisted,
  newTab,
  noteRecent,
  prefsSnapshot,
  remapPaths,
  rememberFolderView,
  savePersisted,
  setDownloadsFolder,
  setTray,
  settings,
  shownRecent,
  system,
  toggleFavorite,
  TRAY_MAX,
  type PersistedState,
  type PersistedTab,
  viewForDigit,
  type ViewMode
} from './state'
import { FEATURE_KEYS, sanitizePatch, sanitizePrefs, type Prefs } from './prefs'
import { setFormatPrefs } from './format'
import { mainTuning } from '@shared/tuning'
import { setTimeSlack } from '@shared/compare'
import { setTune } from './tune'
import { forgetVisit, noteVisit } from './frecency'
import { EASE, motionOk, prepareLeave } from './motion'
import { actionToast, alert, confirm, dismissUndoToast, infoToast, prompt, undoToast } from './dialog'
import { allLabeledPaths, batchLabelChanges, exportLabels, importLabels, onLabelsChanged } from './labels'
import {
  exportWorkspaces,
  findWorkspace,
  importWorkspaces,
  onWorkspacesChanged,
  saveWorkspace,
  touchWorkspace,
  workspaces,
  type Workspace
} from './workspaces'
import { isLatestUndo, labelWithUndo, onUndoPushed, onUndoStepped, redo, redoLabel, steppedPaths, undo, undoBusy, undoLabel, type UndoEntry } from './undo'
import { offerWhatsNew } from './whatsnew'
import { pickDestination, type DestChoice } from './dest-picker'
import { addStep, journalRecords, setStepState, shrinkJournal } from './journal'
import { showHistory, type HistoryPage } from './history-panel'
import { TrayPanel } from './tray'
import { CommandBar } from './commandbar'
import { QuickLook } from './quicklook'
import { isPaletteOpen, openPalette } from './palette'
import { commandList, commandReady, jumpSource, paletteSource, type CommandContext } from './commands'
import { comboOf, keyLabel, keyNote, sameCombo, withKey } from './keys'
import { isMenuOpen } from './menu'
import { followSharedMoves, initSharing, pinShared, setSharing, startSharing, toggleShared } from './sharing'
import { setPressed } from './aria'

const app = document.getElementById('app')!
const panesEl = document.getElementById('panes')!
const sideEl = document.getElementById('sidebar')!
const splitter = document.getElementById('splitter')!
const titleEl = document.getElementById('title')!

let activeIndex: 0 | 1 = 0
let splitRatio = 0.5
let single = false
/** previewFollows' wait for a folder being read */
let blankLater = 0
/** 前回のタブ: the tabs the last session had open, when this start was on the home page (設定 → 起動時) — offered there
 *  until reopened (home.ts) */
let lastSession: NonNullable<PersistedState['lastTabs']> | null = null

// index.html's fixed text in the chosen language, and the main process told which one that is
applyStaticText()
api.app.setLang(getLang())

// A file dropped outside a drop zone would otherwise navigate the whole window to that file. Not a place to drop
// either: the pointer says so (it said a drop would do something over the title bar, the preview, the home page's
// gaps: R5). The zones prevent the default themselves and set their own effect
window.addEventListener('dragover', (e) => {
  if (e.defaultPrevented) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
})
window.addEventListener('drop', (e) => e.preventDefault())

// ---- theme (system / light / dark) ----
// restore the saved preference synchronously so the first paint already has the right colors
settings.theme = loadPersisted()?.theme ?? 'system'
let systemDark = matchMedia('(prefers-color-scheme: dark)').matches
function applyTheme(): void {
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && systemDark)
  document.documentElement.dataset['theme'] = dark ? 'dark' : 'light'
  api.win.setTheme(settings.theme)
}
applyTheme()
api.win.onSystemTheme((d) => {
  systemDark = d
  applyTheme()
})
// Windows' accent color (個人用設定 → 色) tints buttons, focus rings and checks, like other Windows 11 apps
function setAccent(c: string): void {
  if (/^#[0-9a-f]{6}$/i.test(c)) document.documentElement.style.setProperty('--sys-accent', c)
}
void api.win.accent().then(setAccent)
// the pictures this PC's Windows codecs decode (HEIC, camera RAW…): the preview and the icon-view guess use them
void api.inspect.imageExts().then(setWicExts)
void loadNewFileTypes() // Windows' 「新規作成」 kinds for the new-item menus
prepareLeave() // where a dialog, a menu and the palette fade out (motion.ts)
api.win.onAccent(setAccent)
// no Mica before 22H2, or when it could not be brought back after a restore (see styles.css): the page paints the
// fallback color itself
const setMica = (on: boolean): void => void document.documentElement.classList.toggle('no-mica', !on)
void api.win.hasMica().then(setMica)
api.win.onMica(setMica)
function cycleTheme(): void {
  const order = ['system', 'light', 'dark'] as const
  settings.theme = order[(order.indexOf(settings.theme) + 1) % order.length]
  applyTheme()
  persist()
}

const host: PaneHost = {
  isActive: (p) => p.index === activeIndex,
  activate: (p) => {
    if (activeIndex === p.index) return
    activeIndex = p.index
    // the keyboard goes with it when it was in the other pane (or nowhere): ⟳, ◀ ▶ and the like take no focus of their
    // own — the highlight moved to this pane and the keys stayed in the other, where Delete took its selection
    const a = document.activeElement
    if (!a || a === document.body || panes[p.index === 0 ? 1 : 0].root.contains(a)) p.focus()
    for (const x of panes) x.root.classList.toggle('active', x.index === activeIndex)
    updateTitle()
    previewFollows(p) // the preview follows the active pane, not just its cursor moves
    preview.setPicked(pickedOf(p))
    commandBar?.update()
    persist()
  },
  other: (p) => panes[p.index === 0 ? 1 : 0],
  otherVisible: () => !single,
  cursorChanged: (p) => {
    if (p.index !== activeIndex) return
    // (クイックルック up: the pane's preview catches up when it closes — out of sight, it read and decoded each file a
    // second time, at another size)
    if (!quickLook?.isOpen) previewFollows(p)
    preview.setPicked(pickedOf(p))
    commandBar?.update()
    quickLook?.sync()
  },
  togglePreview: () => setPreview(!preview.visible),
  previewVisible: () => preview.visible,
  setListPrefs: (patch) => applyPrefs(patch),
  homePath: () => homePath,
  persist,
  setShowHidden,
  releasePreview: () => preview.releaseMedia(),
  resumePreview: () => preview.resumeMedia(),
  undo: () => void doUndo(false),
  redo: () => void doUndo(true),
  openHistory: (page) => openHistory(page),
  columnsChanged: () => {
    applyColumnStyles()
    for (const p of panes) {
      p.invalidateView()
      p.render()
      if (!p.isPage) void p.ensurePhotoDates(p.tab) // the 撮影日時 column just switched on
    }
    persist()
  },
  visited: (p) => {
    // (a folder inside an archive is not one Windows or the home page can open again as such)
    if (inArchive(p)) return
    noteRecent(p)
    noteVisit(p) // (よく使うフォルダー: the palette ranks by it — F8)
    listsChanged()
    void pruneRecent()
  },
  pathsRenamed: (pairs) => followMoves(pairs),
  toggleFavorite: (p) => doToggleFavorite(p),
  removeRecent: (p) => {
    settings.recent = settings.recent.filter((x) => x !== p)
    listsChanged()
  },
  trayToggle: (paths) => {
    // items inside an archive have no files to park (read-only; they come out by a copy)
    if (paths.some(inArchive)) return readOnlyNotice()
    const r = tray.toggle(paths)
    // what really went in: the tray holds TRAY_MAX, and items already parked are not counted twice
    if (r.kind === 'added') {
      if (r.n) infoToast(t('仮置きに入れました: {n} 件', { n: r.n }))
      if (r.n < paths.filter((p) => !r.had.has(p.toLowerCase())).length)
        void alert(t('仮置きがいっぱいです'), t('仮置きに入れられるのは {n} 件までです。', { n: TRAY_MAX }))
    } else if (r.kind === 'removed') infoToast(t('仮置きから外しました: {n} 件', { n: paths.length }))
  },
  places: () => sidebar.placesList,
  navigated: (p, from, to) => void syncOther(p, from, to),
  setSyncNav,
  revealInNav: (p) => void sidebar.reveal(p),
  quickLook: () => openQuickLook(),
  listChanged: () => compareListChanged(),
  compareOn,
  toggleCompare: () => toggleCompare(),
  lastSession: (p) => {
    // one offer: on the left home page (on the right one only while the left shows a folder) — both home pages had it,
    // two strips doing the same
    if (p.index === 1 && panes[0].isHome) return null
    const tabs = lastSession?.panes.flatMap((x) => x.tabs) ?? []
    return tabs.length ? { tabs: tabs.length, names: tabs.map((x) => baseName(x.path) || x.path) } : null
  },
  reopenLastSession: () => void reopenLastSession(),
  sendTo: (p, kind) => void sendTo(p, kind)
}

/** コピー先… / 移動先…: the selection (or the item under the cursor) to a place picked from those at hand
 *  (dest-picker.ts): the other pane, the open tabs, the pins, the recent folders, the drives. */
async function sendTo(p: PaneView, kind: 'copy' | 'move'): Promise<void> {
  if (p.isPage) return
  const paths = p.selectedPaths.length ? p.selectedPaths : p.cursorEntry ? [p.cursorEntry.path] : []
  if (!paths.length) return
  // (nothing leaves an archive by a move: it is shown read-only)
  if (kind === 'move' && p.inArchive) return readOnlyNotice()
  const choices: DestChoice[] = []
  const add = (path: string | null | undefined, group: string, name?: string): void => {
    if (!path || isPagePath(path) || inArchive(path)) return
    // (the folder they are in already is no place to send them: a move there does nothing, and a copy there is
    // Ctrl+C / Ctrl+V's "- コピー")
    if (paths.every((s) => isSamePath(parentOf(s) ?? '', path))) return
    choices.push({ path, name: name ?? (baseName(path) || path), group })
  }
  const other = panes[p.index === 0 ? 1 : 0]
  if (!single && !other.isPage) add(other.tab.path, t('反対側のペイン'))
  for (const x of panes) for (const tab of x.tabs) add(tab.path, t('開いているタブ'))
  for (const f of settings.favorites) add(f.path, settings.shareQuickAccess ? t('クイック アクセス') : t('ピン留め'), f.name)
  for (const r of shownRecent()) add(r, t('最近のフォルダー'))
  for (const d of sidebar.driveList) add(d.path, d.kind === 'portable' ? t('ポータブル デバイス') : t('ドライブ'), d.kind === 'portable' ? d.label : `${d.label} (${d.path.slice(0, 2)})`)
  // (the places picked before, offered on top, by the same rule: the folder they are in was highlighted first, and Enter
  // asked about each item against itself)
  const dest = await pickDestination(kind, choices, p.tab.path, (path) => paths.every((s) => isSamePath(parentOf(s) ?? '', path)))
  if (!dest) return
  await p.sendPaths(kind, paths, dest)
}

/** The last session's tabs that had a folder (the home page's and the recycle bin's left out: a session of those alone
 *  offered 前回のタブ, which then opened nothing) — or the ones a start before it kept, when that one opened none.
 *  Checked: it comes from storage. */
function previousTabs(saved: PersistedState | null): NonNullable<PersistedState['lastTabs']> | null {
  const clean = (v: unknown): NonNullable<PersistedState['lastTabs']> | null => {
    if (!v || typeof v !== 'object') return null
    const o = v as { panes?: unknown; activePane?: unknown }
    if (!Array.isArray(o.panes)) return null
    const out = o.panes.slice(0, 2).map((p) => {
      const q = (p && typeof p === 'object' ? p : {}) as { tabs?: unknown; active?: unknown }
      const all = Array.isArray(q.tabs) ? q.tabs.filter((x): x is PersistedTab => !!x && typeof (x as PersistedTab).path === 'string' && !!(x as PersistedTab).path) : []
      const current = typeof q.active === 'number' ? all[q.active] : undefined
      // (not the pinned ones: they come back at every start — offered, 前回のタブ was there at every start, and opened
      // nothing when they were all it had: R5)
      const tabs = all.filter((x) => !isPagePath(x.path) && !x.pinned).slice(0, 50)
      return { tabs, active: Math.max(0, current ? tabs.indexOf(current) : 0) }
    })
    return out.some((p) => p.tabs.length) ? { panes: out, activePane: o.activePane === 1 ? 1 : 0 } : null
  }
  return clean(saved ? { panes: saved.panes, activePane: saved.activePane } : null) ?? clean(saved?.lastTabs)
}

/** 前回のタブ: the last session's tabs back where they were (the ones whose folders are still there), each pane its own;
 *  the home page offers it no more. Two panes when the right one had tabs of its own. */
async function reopenLastSession(): Promise<void> {
  const last = lastSession
  if (!last) return
  lastSession = null
  // (a network folder that does not answer is kept after a moment: its own listing says what is wrong — as at startup)
  const quick = (p: string): Promise<boolean> => Promise.race([api.fs.exists(p), new Promise<boolean>((r) => setTimeout(() => r(true), 1500))])
  for (const i of [0, 1] as const) {
    const s = last.panes[i]
    if (!s) continue
    const ok = await Promise.all(s.tabs.map((x) => quick(x.path)))
    const kept = s.tabs.filter((_, k) => ok[k])
    if (!kept.length) continue
    const was = kept.indexOf(s.tabs[s.active])
    // the right pane's tabs come back where they can be seen: on one pane they were restored out of sight (R4 review)
    // — when there were any to bring back (all of them pinned and open already: two panes for nothing, R5)
    if (panes[i].restoreTabs(kept, was >= 0 ? was : 0) && i === 1 && single) setSingle(false)
  }
  host.activate(panes[last.activePane === 1 && !single ? 1 : 0])
  for (const p of panes) if (p.isHome) void p.render()
  persist()
}

/** What is picked in a pane when it is more than one item: for the preview's line above the details. */
function pickedOf(p: PaneView): { count: number; bytes: number; files: number } | null {
  if (p.isPage || p.tab.selected.size < 2) return null
  let bytes = 0
  let files = 0
  for (const e of p.selectedEntries)
    if (!e.isDir) {
      bytes += e.size
      files++
    }
  return { count: p.tab.selected.size, bytes, files }
}

// ---- クイックルック / コマンドパレット ----
let quickLook: QuickLook | undefined
function openQuickLook(): void {
  const p = active()
  if (!feature('quickLook')) return
  // (the recycle bin page: its items are no files to look into where they are)
  if (p.isTrash) return
  quickLook ??= new QuickLook()
  // the home page: the card picked (a recent file), alone — a folder's or a drive's opens nothing, as in the list
  if (p.isHome) {
    const e = p.homePick
    if (!e || e.isDir) return
    quickLook.open({
      items: () => [e],
      cursorPath: () => e.path,
      moveTo: () => undefined,
      open: (x) => (x.isDir ? void p.navigate(x.path) : void api.shell.open(x.path)),
      reveal: (path) => preview.onReveal?.(path),
      closed: () => {
        p.focus()
        void preview.show(p.previewEntry)
      },
      writable: () => false,
      confirmRemove: () => Promise.resolve(false),
      remove: () => Promise.resolve(false),
      hasBin: () => Promise.resolve(true),
      label: () => undefined,
      undo: (isRedo) => doUndo(isRedo)
    })
    return
  }
  // (a folder is no file to look into: Space selects it — pane.ts — and the viewer walks past the folders)
  if (!p.cursorEntry || p.cursorEntry.isDir) return
  // several picked: Space walks those (as Peek and macOS's Quick Look do), and they stay picked — it walked the whole
  // folder, and closing left the last one alone picked
  const among = p.tab.selected.size > 1 && p.tab.selected.has(p.cursorEntry.path) ? new Set([...p.tab.selected].map((x) => x.toLowerCase())) : null
  // items picked, and the keyboard on another (Ctrl+click took it out, Ctrl+↓ moved on): the whole list is walked and
  // what was picked stays picked — each step selected the item on show alone, and the picked ones were lost
  const keep = !among && p.tab.selected.size > 0 && !p.tab.selected.has(p.cursorEntry.path)
  let from: Entry[] | null = null
  let picked: Entry[] = []
  quickLook.open({
    // (the same array while the list is the same: the viewer works its photo groups out once per list)
    items: () => {
      if (!among) return p.view
      if (from !== p.view) {
        from = p.view
        picked = from.filter((x) => among.has(x.path.toLowerCase()))
      }
      return picked
    },
    cursorPath: () => p.cursorEntry?.path ?? null,
    moveTo: (path) => (among || keep ? p.focusPathOnly(path) : p.focusPath(path)),
    open: (e) => p.openEntry(e),
    reveal: (path) => preview.onReveal?.(path),
    closed: () => {
      p.focus()
      void preview.show(p.previewEntry)
    },
    writable: () => !p.inArchive,
    readOnly: () => readOnlyNotice(),
    // 写真の選別: what goes along is said, and that it is asked once while the viewer is up
    confirmRemove: (e, companions, permanent, noBin) => {
      const paths = [e.path]
      if (permanent) {
        const more = companions ? t('同じ名前のファイル {n} 個（RAW など）も一緒に削除します。', { n: companions }) : ''
        return askRemovePermanent(paths, more)
      }
      if (noBin) {
        // an SD card, a USB stick: deletes there are for good — asked once, as the bin's question is (not for each photo)
        const more = [
          companions ? t('同じ名前のファイル {n} 個（RAW など）も一緒に削除します。', { n: companions }) : '',
          t('このドライブにはごみ箱がないため、消した項目は戻せません。クイックルックを閉じるまで、次からは確認しません。')
        ]
        return askRemovePermanent(paths, more.filter(Boolean).join('\n'))
      }
      const more = [companions ? t('同じ名前のファイル {n} 個（RAW など）も一緒に移動します。', { n: companions }) : '', t('クイックルックを閉じるまで、次からは確認しません。')]
      return askTrash(paths, more.filter(Boolean).join('\n'))
    },
    remove: async (paths, permanent, noBin) => {
      const ok = await p.removeItems(paths, permanent, false, noBin)
      if (ok) await p.refresh()
      return ok
    },
    hasBin: (path) => api.fs.hasRecycleBin(path),
    label: (paths, color) => labelWithUndo(paths, color),
    // (what came back is shown by the viewer and the list's cursor goes to it: the items picked that it walks stay
    // picked — a Ctrl+Z left the one that came back alone selected, the walk through the others ended)
    undo: async (isRedo) => {
      await doUndo(isRedo, false)
      await Promise.all(panes.map((x) => x.refresh()))
    }
  })
}
function commandContext(): CommandContext {
  return {
    active,
    panes: () => panes,
    activate: (p) => host.activate(p),
    dual: () => !single,
    setSingle,
    previewVisible: () => preview.visible,
    togglePreview: () => setPreview(!preview.visible),
    setShowHidden,
    setSyncNav,
    swapPanes,
    cycleTheme,
    openSettings: () => void openSettings(),
    toggleHelp: () => toggleHelp(),
    undo: () => void doUndo(false),
    redo: () => void doUndo(true),
    openHistory,
    quickLook: openQuickLook,
    trayToggle: (paths) => host.trayToggle(paths),
    trayTransfer: (kind) => tray.transfer(kind),
    trayClear: () => tray.clear(),
    toggleFavorite: doToggleFavorite,
    revealInNav: (p) => void sidebar.reveal(p),
    focusNav,
    removeRecent: (p) => {
      const k = p.toLowerCase()
      settings.recent = settings.recent.filter((x) => x.toLowerCase() !== k)
      listsChanged()
    },
    places: () => sidebar.placesList,
    drives: () => sidebar.driveList,
    saveWorkspace: () => void saveCurrentWorkspace(),
    openWorkspace,
    showLabel: (col) => {
      const p = active()
      void p.showLabelled(col).then(() => p.focus())
    },
    compareOn,
    toggleCompare,
    compareOnlyDiff,
    setCompareOnlyDiff,
    sendTo: (kind) => void sendTo(active(), kind),
    hasLastSession: () => !!lastSession,
    reopenLastSession: () => void reopenLastSession()
  }
}
function showPalette(): void {
  openPalette(paletteSource(commandContext()))
}

// ---- ペインの同期ナビゲーション ----
let syncing = false
function setSyncNav(on: boolean): void {
  settings.syncNav = on
  setPressed(document.getElementById('btn-sync')!, on)
  infoToast(on ? t('同期ナビゲーション: オン（片方のフォルダー移動に反対側が追従）') : t('同期ナビゲーション: オフ'))
  persist()
}
/** Mirror a step into a subfolder / up to the parent onto the other pane when it has the same structure. */
async function syncOther(p: PaneView, from: string, to: string): Promise<void> {
  // (設定 → 機能 off: not followed, whatever was switched on before — R5)
  if (!settings.syncNav || !feature('syncNav') || single || syncing || isPagePath(from) || isPagePath(to)) return
  const other = host.other(p)
  if (other.isPage) return
  const base = other.tab.path
  let target: string | null = null
  const parent = parentOf(from)
  if (isInsideOf(to, from) && !isSamePath(to, from)) {
    const rel = to.slice(from.length).replace(/^\\/, '')
    target = joinPath(base, rel)
  } else if (parent && isSamePath(to, parent)) {
    target = parentOf(base)
  }
  if (!target || isSamePath(target, base)) return
  // フォルダーの比較: the pane that moved has listed its new folder already; compare once the other has followed (the
  // new folder against the one being left lit every row up as "only here")
  const release = holdCompare()
  try {
    if (!(await api.fs.exists(target))) {
      infoToast(t('反対側に同じフォルダーがありません: {name}', { name: baseName(to) }))
      return
    }
    syncing = true
    try {
      await other.navigate(target)
    } finally {
      syncing = false
    }
  } finally {
    release()
  }
}

// ---- フォルダーの比較 (Shift+F2) ----
function toggleCompare(): void {
  if (!feature('compare')) return
  if (compareOn()) setCompare(false)
  else if (single) {
    void alert(t('2 画面のときに使えます'), t('右上の［1 画面 / 2 画面の切り替え］{key}で 2 画面にすると、左右のフォルダーを比較できます。', { key: keyNote('layout', 'Ctrl+Shift+D') }))
    return
  } else {
    setCompare(true)
    if (panes.some((p) => p.isPage)) infoToast(t('比較するには、両方のペインでフォルダーを開いてください'), 3000)
  }
  commandBar?.update() // (the button shows it is on)
}

function doToggleFavorite(p: string): void {
  if (isPagePath(p)) return
  if (inArchive(p)) return infoToast(t('書庫の中のフォルダーはピン留めできません'))
  const name = baseName(p) || p
  const full = (): void =>
    void alert(t('これ以上ピン留めできません'), t('ピン留めできるのは {n} 件までです。使わなくなったものを外してから追加してください。', { n: FAVORITES_MAX }))
  // クイック アクセスと共有: Windows' pins change first, and the list follows them
  if (settings.shareQuickAccess) {
    void toggleShared(p).then((r) => {
      if (r === 'full') full()
      else if (r !== 'failed') infoToast(r === 'added' ? t('クイック アクセスにピン留めしました: {name}', { name }) : t('クイック アクセスから外しました: {name}', { name }))
    })
    return
  }
  const r = toggleFavorite(p, name)
  if (r === 'full') return full()
  infoToast(r === 'added' ? t('ピン留めしました: {name}', { name }) : t('ピン留めを外しました: {name}', { name }))
  listsChanged()
}

/** Drop recent folders that no longer exist (deleted, renamed outside the app) — only when the folder they were in is
 *  there: a sleeping server and an unplugged drive answer "not there" too, and their folders come back with them (as
 *  the labels on them do). This runs whenever a folder is opened: through existsCached, a recent folder on a sleeping
 *  server is asked about once in a while, not each time — every unanswered question held one of the main process's
 *  four file threads for ~20 s. */
async function pruneRecent(): Promise<void> {
  const list = [...settings.recent]
  const ok = await Promise.all(list.map((p) => existsCached(p)))
  const missing = list.filter((_, i) => !ok[i])
  const parentThere = await Promise.all(
    missing.map((p) => {
      const parent = parentOf(p)
      return parent ? existsCached(parent) : Promise.resolve(false)
    })
  )
  const gone = new Set(missing.filter((_, i) => parentThere[i]))
  if (!gone.size) return
  settings.recent = settings.recent.filter((p) => !gone.has(p))
  // (よく使うフォルダー (Ctrl+G) too: a deleted folder stayed near the top for weeks, and led to an error)
  for (const p of gone) forgetVisit(p)
  listsChanged()
}

/** favorites / recent / tray changed: persist and redraw every place that shows them */
function listsChanged(): void {
  persist()
  sidebar.renderFavorites()
  sidebar.renderRecent()
  for (const p of panes) p.refreshHome()
}

/** Ctrl+Z / Ctrl+Y: run the journal, then re-list both panes (the change may touch either side). */
/** `select` false: what came back is not selected in the lists (クイックルック shows it itself) */
async function doUndo(isRedo: boolean, select = true): Promise<void> {
  dismissUndoToast() // (what it offered is what this undoes, or no longer the latest)
  // one still running (a big move going back): this press is not taken — said, and the preview left alone (it reopened
  // the file the running step was moving: R4)
  if (undoBusy()) return infoToast(t('前の操作を処理しています。終わってからもう一度お試しください'), 2500)
  // nothing to take: said, the preview left playing (it stopped and went back to its start). Ctrl+Z reaches this
  // session's steps only: when earlier ones are kept, the way to them is offered
  if (!(isRedo ? redoLabel() : undoLabel())) {
    if (isRedo) return infoToast(t('やり直せる操作はありません'))
    const earlier = feature('history') && journalRecords().some((r) => r.session !== SESSION && r.state === 'done')
    if (!earlier) return infoToast(t('元に戻せる操作はありません'))
    return actionToast(t('アプリを起動してから元に戻せる操作はありません。前回までの操作は「操作の履歴」から戻せます'), t('操作の履歴を開く'), () => openHistory(), 8000)
  }
  // the step may move or bin the file the preview is playing (it would hold it open): let go first, and pick it up
  // again afterwards when it is still there (nothing undone, or a step about other files)
  preview.releaseMedia()
  const label = isRedo ? await redo() : await undo()
  if (label) infoToast(isRedo ? t('やり直しました（{label}）', { label }) : t('元に戻しました（{label}）', { label }))
  // what came back (or was made again) selected where it is on show, once the lists have it
  const back = label ? steppedPaths() : []
  await Promise.all(panes.map((p) => p.refresh()))
  // what came back is on a list of results again (it had been dropped from it: 元に戻しました, and nothing there) —
  // then selected where it is on show
  for (const p of panes) p.bringBackHits(back)
  if (select && back.length) for (const p of panes) p.selectPaths(back)
  void preview.resumeIfPresent()
}
/** What a step did, said for its 元に戻す toast. Only the ones that are easy to regret: a delete, a move or copy (a
 *  drag dropped on the wrong folder), a batch rename. A new folder or a single rename shows itself in the list. */
function undoOfferText(e: UndoEntry): string | null {
  const text = undoOfferBase(e)
  // the files a copy or move replaced went to the recycle bin (上書きした側をごみ箱へ): said with it — the old versions
  // seemed simply gone (R4). 元に戻す brings them back
  const binned = e.kind === 'copy' || e.kind === 'move' ? e.items.filter((i) => i.binned).length : 0
  return text && binned ? text + t('（置き換えた {n} 件はごみ箱へ）', { n: binned.toLocaleString() }) : text
}
function undoOfferBase(e: UndoEntry): string | null {
  const one = (p: string): string => baseName(p)
  // stopped part-way (中止): said as such — "3 個の項目をコピーしました" took the place of 「中止しました」
  if ((e.kind === 'copy' || e.kind === 'move') && e.stopped)
    return e.kind === 'copy' ? t('中止しました（{n} 個はコピー済み）', { n: e.items.length.toLocaleString() }) : t('中止しました（{n} 個は移動済み）', { n: e.items.length.toLocaleString() })
  switch (e.kind) {
    case 'trash':
      return e.paths.length === 1 ? t('{name} をごみ箱に移動しました', { name: one(e.paths[0]) }) : t('{n} 個の項目をごみ箱に移動しました', { n: e.paths.length.toLocaleString() })
    // (コピーの検証: the progress toast that said so is replaced by this one)
    case 'move':
      if (e.verified)
        return e.items.length === 1
          ? t('{name} を移動しました（検証済み）', { name: one(e.items[0].from) })
          : t('{n} 個の項目を移動しました（検証済み）', { n: e.items.length.toLocaleString() })
      if (e.verifySkipped)
        return e.items.length === 1
          ? t('{name} を移動しました（ポータブル デバイスのため検証を省略）', { name: one(e.items[0].from) })
          : t('{n} 個の項目を移動しました（ポータブル デバイスのため検証を省略）', { n: e.items.length.toLocaleString() })
      return e.items.length === 1 ? t('{name} を移動しました', { name: one(e.items[0].from) }) : t('{n} 個の項目を移動しました', { n: e.items.length.toLocaleString() })
    case 'copy': {
      // out of an archive: taken out, and to where — it said コピーしました, with nothing to tell where they went (書庫と
      // 同じフォルダーに取り出す leaves the archive on show)
      const into = parentOf(e.items[0]?.to ?? '') ?? ''
      if (e.items.length && inArchive(e.items[0].from) && into)
        return e.items.length === 1
          ? t('{name} を「{folder}」に取り出しました', { name: one(e.items[0].from), folder: baseName(into) || into })
          : t('{n} 個の項目を「{folder}」に取り出しました', { n: e.items.length.toLocaleString(), folder: baseName(into) || into })
      if (e.verified)
        return e.items.length === 1
          ? t('{name} をコピーしました（検証済み）', { name: one(e.items[0].from) })
          : t('{n} 個の項目をコピーしました（検証済み）', { n: e.items.length.toLocaleString() })
      if (e.verifySkipped)
        return e.items.length === 1
          ? t('{name} をコピーしました（ポータブル デバイスのため検証を省略）', { name: one(e.items[0].from) })
          : t('{n} 個の項目をコピーしました（ポータブル デバイスのため検証を省略）', { n: e.items.length.toLocaleString() })
      return e.items.length === 1 ? t('{name} をコピーしました', { name: one(e.items[0].from) }) : t('{n} 個の項目をコピーしました', { n: e.items.length.toLocaleString() })
    }
    case 'rename':
      return e.items.length > 1 ? t('{n} 個の項目の名前を変更しました', { n: e.items.length.toLocaleString() }) : null
    default:
      return null
  }
}
onUndoPushed((e) => {
  const text = undoOfferText(e)
  if (!text) return dismissUndoToast() // (the one it showed is no longer the latest step)
  undoToast(text, () => {
    if (isLatestUndo(e)) void doUndo(false)
  })
})

// ---- 操作の履歴: every step is kept (journal.ts) and can be undone from its panel, also after the app was closed ----
/** this page load: Ctrl+Z reaches only its steps */
const SESSION = uid()
onUndoPushed((e) => {
  if (feature('history')) addStep(e, SESSION) // (switched off: nothing is kept)
})
onUndoStepped((e, state) => setStepState(e, state))
function openHistory(page: HistoryPage = 'steps'): void {
  if (!feature('history')) return
  void showHistory(
    {
      folder: () => {
        const p = active()
        return p.isPage || p.inArchive ? null : p.tab.path
      },
      reveal: (dir, name) => {
        const p = active()
        void p.navigate(dir).then(() => {
          if (name) p.focusName(name)
          p.focus()
        })
      },
      changed: (restored?: string[]) => {
        for (const p of panes) {
          void p.refresh()
          if (restored?.length) p.bringBackHits(restored)
        }
      },
      release: () => preview.releaseMedia(),
      resume: () => void preview.resumeIfPresent()
    },
    page
  )
}
let homePath = 'C:\\'

/** The one place the hidden-files setting changes: keeps the title-bar button, both panes and storage in step. */
function setShowHidden(on: boolean): void {
  settings.showHidden = on
  setPressed(document.getElementById('btn-hidden')!, on)
  for (const p of panes) {
    p.invalidateView()
    p.render()
  }
  sidebar.refreshTree() // (the tree lists hidden folders too while they are shown)
  compareListChanged() // (hidden items are compared while they are shown)
  // a folder in the preview: its items and their count follow (the same item, so it was not drawn again). Only a
  // folder: a playing video would start over
  const cur = active().previewEntry
  if (preview.visible && cur?.isDir) void preview.show(cur, true)
  persist()
}

/** 設定 (Ctrl+, / title-bar gear): a window of its own; it sends its changes back to applyPrefs. */
function openSettings(section?: string): void {
  api.prefs.openWindow(section)
}

let langReloadQueued = false
/** A change from the settings window: apply what it touches, save, and the window gets the new snapshot. */
function applyPrefs(patch: Partial<Prefs>): void {
  const before = prefsSnapshot()
  Object.assign(settings, patch)
  const changed = (k: keyof Prefs): boolean => JSON.stringify(before[k]) !== JSON.stringify(settings[k])
  // (a choice that comes to the language on show — 日本語 ↔ Windows の表示言語 on a Japanese Windows, すべて既定に戻す — is
  // kept without reloading both windows)
  if (changed('lang') && resolveLang(settings.lang, navigator.language) !== getLang()) {
    // every label is built in the language chosen at load: reload, keeping this session's tabs — once the running
    // copies / moves are through (a reload would drop their progress and cancel button)
    flushPersist()
    if (!langReloadQueued) {
      langReloadQueued = true
      // and once no dialog is open: a job that just ended may be listing what it could not do
      const reload = (): void => {
        if (isDialogOpen()) return void setTimeout(reload, 500)
        flushPersist()
        sessionStorage.setItem(RELOAD_KEY, '1')
        location.reload()
      }
      const waits = whenOpsIdle(reload)
      if (waits) infoToast(t('表示言語は、実行中の処理が終わってから切り替わります'))
    }
    return
  }
  if (changed('theme')) applyTheme()
  if (changed('features')) applyFeatures()
  if (changed('shareQuickAccess')) void setSharing(settings.shareQuickAccess)
  if (changed('resident')) api.app.setResident(settings.resident)
  if (changed('showHidden')) setShowHidden(settings.showHidden)
  if (changed('keymap')) {
    labelTitleButtons()
    for (const p of panes) p.labelKeys()
    tray.render() // (its empty hint names the key)
  }
  applyListPrefs()
  // (the main process has read the archives again with or without a Mac's leftovers: the ones shown are listed again)
  if (changed('macZipCleanup')) for (const p of panes) if (p.tab.archive) void p.refresh()
  if ((['extensions', 'density', 'foldersFirst', 'sizeFormat', 'dateFormat', 'checkboxes', 'features', 'foldKana'] as const).some(changed)) {
    for (const p of panes) {
      p.invalidateView()
      p.render()
    }
    if (preview.visible) void preview.show(active().previewEntry, true)
  }
  flushPersist()
}
api.prefs.onApply((patch) => applyPrefs(sanitizePatch(patch)))

/** The title bar's buttons name their keys as the user has them (設定 → ショートカット), not the defaults: a moved key
 *  was still shown as the old one — which then did nothing. */
function labelTitleButtons(): void {
  const tips: Array<[string, string, string, string]> = [
    ['btn-layout', t('1 画面 / 2 画面の切り替え'), 'layout', 'Ctrl+Shift+D'],
    ['btn-sync', t('ペインの同期ナビゲーション'), 'sync', 'Ctrl+Shift+S'],
    ['btn-hidden', t('隠しファイルを表示 / 隠す'), 'hidden', 'Ctrl+H'],
    ['btn-preview', t('プレビュー ウィンドウ'), 'preview', 'Alt+P'],
    ['btn-settings', t('設定'), 'settings', 'Ctrl+,'],
    ['btn-help', t('キーボード ショートカット'), 'help', 'F1']
  ]
  for (const [el, label, id, key] of tips) {
    const b = document.getElementById(el)
    if (b) {
      b.title = withKey(label, keyLabel(id, key))
      b.setAttribute('aria-label', label)
    }
  }
}

/** Preferences the lists read at render time (formats) or through classes on the page (density, check boxes). */
function applyListPrefs(): void {
  setFormatPrefs({ size: settings.sizeFormat, date: settings.dateFormat })
  setFoldKana(settings.foldKana)
  // Mac の付属ファイルを除く: the main process reads and extracts archives (it ignores a value it has already)
  api.archive.setOptions({ macCleanup: settings.macZipCleanup })
  const root = document.documentElement
  root.classList.toggle('density-compact', settings.density === 'compact')
  root.classList.toggle('row-checks', settings.checkboxes)
  root.classList.toggle('single-click', settings.singleClick)
  applyTuning()
  applyBackground()
}

/** 高度な設定: the numbers to the modules that read them (tune.ts), the tabs' widths to the stylesheet, this app's own
 *  "fewer moves", and the main process's share (it checks them again). */
let sentTuning = ''
function applyTuning(): void {
  const k = settings.tuning
  setTune(k)
  setTimeSlack(k.mtimeSlackS * 1000)
  const root = document.documentElement
  root.style.setProperty('--tab-max', `${k.tabMax}px`)
  root.style.setProperty('--tab-min', `${Math.min(k.tabMin, k.tabMax)}px`)
  root.classList.toggle('reduce-motion', settings.reduceMotion)
  const forMain = JSON.stringify(mainTuning(k, settings.searchSkip))
  if (forMain !== sentTuning) {
    sentTuning = forMain
    api.app.setTuning(JSON.parse(forMain))
  }
  // (最近のフォルダーの数 only says how many show: noteRecent keeps up to the most it allows — set lower, they were cut for
  // good and did not come back when set higher again)
}

/** 背景の画像 (設定 → 一覧の見た目): behind the whole window — or, as before 0.14 (高度な設定 → 背景の範囲), the lists and
 *  the home pages only — under a veil of each part's own color (styles.css `html.has-bg`): the stronger the setting,
 *  the thinner the veil. The frame (title bar, tabs, address rows) can have a strength of its own; a blurred picture
 *  is made once here (blurPicture) rather than blurred by the page on every frame. */
let bgSeq = 0
function applyBackground(): void {
  const root = document.documentElement
  const on = !!settings.bgImage
  root.classList.toggle('has-bg', on)
  root.classList.toggle('bg-window', on && settings.bgScope === 'window')
  if (!on) return void root.style.removeProperty('--bg-image')
  const fit = settings.bgFit
  const veil = (opacity: number): string => `${Math.round((1 - opacity) * 100)}%`
  root.style.setProperty('--bg-veil', veil(settings.bgOpacity))
  root.style.setProperty('--bg-veil-frame', veil(settings.bgFrameOpacity || settings.bgOpacity))
  root.style.setProperty('--bg-size', fit === 'cover' || fit === 'contain' ? fit : 'auto')
  root.style.setProperty('--bg-repeat', fit === 'tile' ? 'repeat' : 'no-repeat')
  root.style.setProperty('--bg-position', fit === 'tile' ? 'left top' : 'center')
  const src = fileUrl(settings.bgImage)
  const seq = ++bgSeq
  if (!settings.bgBlur) return void root.style.setProperty('--bg-image', `url("${src}")`)
  // the sharp one meanwhile is not shown: the blurred one replaces it within a frame or two
  void blurPicture(src, settings.bgBlur, fit).then(
    (url) => {
      if (seq === bgSeq) root.style.setProperty('--bg-image', `url("${url}")`)
    },
    () => {
      if (seq === bgSeq) root.style.setProperty('--bg-image', `url("${src}")`)
    }
  )
}

/** The picture blurred by about `px` CSS pixels as the window shows it (its scale for `fit` at the window's size now),
 *  drawn once on a canvas of at most 2048 px — its edges stretched past the blur so they do not fade to nothing. */
const blurred = new Map<string, string>()
async function blurPicture(src: string, px: number, fit: Prefs['bgFit']): Promise<string> {
  const img = new Image()
  img.src = src
  await img.decode()
  const iw = img.naturalWidth
  const ih = img.naturalHeight
  const W = window.innerWidth
  const H = window.innerHeight
  const shown = fit === 'cover' ? Math.max(W / iw, H / ih) : fit === 'contain' ? Math.min(W / iw, H / ih) : 1
  const c = Math.min(1, 2048 / Math.max(iw, ih))
  const radius = Math.max(0.5, (px / shown) * c)
  const key = `${src}|${radius.toFixed(1)}|${c}`
  const hit = blurred.get(key)
  if (hit) return hit
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(iw * c))
  canvas.height = Math.max(1, Math.round(ih * c))
  const g = canvas.getContext('2d')!
  const m = Math.ceil(radius * 2)
  g.filter = `blur(${radius}px)`
  g.drawImage(img, -m, -m, canvas.width + 2 * m, canvas.height + 2 * m)
  const url = canvas.toDataURL('image/webp', 0.9)
  blurred.clear() // (one picture at a time: a data URL of a few hundred KB each)
  blurred.set(key, url)
  return url
}

/** 設定 → 機能: what is switched off leaves the page (sidebar sections, buttons) through `feat-off-*` classes;
 *  keys, menus and the palette ask feature() themselves. */
function applyFeatures(): void {
  for (const k of FEATURE_KEYS) document.documentElement.classList.toggle('feat-off-' + k, !feature(k))
  if (!feature('syncNav') && settings.syncNav) {
    settings.syncNav = false
    setPressed(document.getElementById('btn-sync')!, false)
  }
  if (!feature('compare') && compareOn()) setCompare(false)
  sidebar.renderLabels()
  sidebar.renderWorkspaces()
  if (booted) commandBar?.update() // at boot the panes have no tabs yet
}
const RELOAD_KEY = 'explore-me:reload-restore'

/** Swap the two panes' tab sets (Ctrl+U). */
function swapPanes(): void {
  const [a, b] = panes
  a.saveScroll()
  b.saveScroll()
  const tabsA = a.tabs
  const actA = a.active
  a.tabs = b.tabs
  a.active = b.active
  b.tabs = tabsA
  b.active = actA
  a.switchTab(a.active, null)
  b.switchTab(b.active, null)
  active().focus()
}

const preview = new Preview(document.getElementById('preview')!)
// a playing video / song in the preview keeps its file open: let go before it is moved or deleted
setFileHolder({ release: () => preview.releaseMedia(), resume: () => preview.resumeMedia(), present: () => void preview.resumeIfPresent() })
// 常駐's ×: what plays stops and lets go of its file (it played on out of sight, the file 使用中 for Explorer); the
// player comes back when its item is shown again
api.win.onHiding(() => {
  flushPersist()
  quickLook?.close()
  preview.releaseMedia()
})
// what ↑ / ↓ shows next: the rows either side of the cursor in the active pane
preview.neighbors = () => {
  const p = active()
  const i = p.tab.cursor
  return [p.view[i + 1], p.view[i - 1]].filter((x) => !!x)
}
// a Markdown link to a local file shows it in the list (it is never run from a document)
preview.onReveal = (p) =>
  void api.fs.stat(p).then(async (st) => {
    if (!st) return infoToast(t('見つかりません: {name}', { name: baseName(p) }))
    const pane = active()
    if (st.isDir) await pane.navigate(p)
    else {
      const parent = parentOf(p)
      if (!parent) return
      if (!isSamePath(parent, pane.tab.path)) await pane.navigate(parent)
      pane.focusName(baseName(p))
    }
    pane.focus()
  })
// created once the panes exist (below); hooks above tolerate it being undefined during construction
let commandBar: CommandBar | undefined

function setPreview(on: boolean): void {
  // the pane slides open / shut (not while the window is still being put together at boot)
  const settled = preview.setVisible(on, booted)
  setPressed(document.getElementById('btn-preview')!, on)
  document.getElementById('pv-grip')?.toggleAttribute('hidden', !on)
  if (on) void preview.show(active().previewEntry, true)
  for (const p of panes) p.relayout()
  // the lists had the old width while it moved: lay them out for the final one
  void settled.then(() => {
    for (const p of panes) p.relayout()
  })
  persist()
}

/** A layout switch in progress (the right pane growing in / shrinking away); a newer one replaces it. */
let paneMotion: Animation[] = []
function animatePanes(toSingle: boolean): void {
  for (const a of paneMotion) a.cancel()
  paneMotion = []
  const right = panes[1].root
  const left = panes[0].root
  const opts: KeyframeAnimationOptions = { duration: toSingle ? 220 : 260, easing: EASE, fill: 'forwards' }
  // flex-grow is what splits the room (applySplit); the right pane starts from / ends at nothing
  const shares = [
    { flexGrow: 0, opacity: 0 },
    { flexGrow: 1 - splitRatio, opacity: 1 }
  ]
  const leftShares = [{ flexGrow: 1 }, { flexGrow: splitRatio }]
  if (!toSingle) panesEl.classList.remove('single')
  const anims = [
    right.animate(toSingle ? shares.reverse() : shares, opts),
    left.animate(toSingle ? leftShares.reverse() : leftShares, opts),
    splitter.animate([{ opacity: toSingle ? 1 : 0 }, { opacity: toSingle ? 0 : 1 }], opts)
  ]
  paneMotion = anims
  void Promise.all(anims.map((a) => a.finished)).then(
    () => {
      if (paneMotion !== anims) return
      if (toSingle) panesEl.classList.add('single')
      for (const a of anims) a.cancel()
      paneMotion = []
      for (const p of panes) p.relayout()
    },
    () => undefined // replaced by a newer switch
  )
}

/** One pane or two. The pane that appears again shows the tabs it had (it went to its home tab every time, and the tab
 *  being worked on there went behind it — the user's choice, 2026-10-11) */
function setSingle(on: boolean): void {
  const wasSingle = single
  single = on
  // the second pane grows in / shrinks away; at boot (and without animations) it just appears
  if (booted && wasSingle !== on && motionOk()) animatePanes(on)
  else {
    for (const a of paneMotion) a.cancel()
    paneMotion = []
    panesEl.classList.toggle('single', on)
  }
  setPressed(document.getElementById('btn-layout')!, !on)
  // 同期ナビゲーション has nothing to follow with one pane: its button goes (pressed, it said 「オン」 and did nothing)
  document.getElementById('btn-sync')!.hidden = on
  if (on && activeIndex === 1) host.activate(panes[0])
  for (const p of panes) p.relayout()
  commandBar?.update()
  compareListChanged() // (one pane: nothing to compare with; two again: compared)
  active().focus()
  persist()
}
let booted = false

const panes: [PaneView, PaneView] = [new PaneView(host, 0), new PaneView(host, 1)]
panesEl.append(panes[0].root, splitter, panes[1].root)
setupCompare(
  () => panes,
  () => !single
)

function active(): PaneView {
  return panes[activeIndex]
}

/** The preview after the active pane's cursor. Nothing under it while its folder is being read waits for the folder:
 *  the preview went blank (「ファイルを選ぶと…」) at every folder opened, then to its first item (R5) */
function previewFollows(p: PaneView): void {
  clearTimeout(blankLater)
  // (the recycle bin page: said — it said to pick a file, and picking one showed nothing: R5)
  preview.setEmptyText(p.isTrash ? t('ごみ箱の中の項目はプレビューしません') : null)
  const e = p.previewEntry
  if (e || !p.tab.loading) return void preview.show(e)
  blankLater = window.setTimeout(() => p.index === activeIndex && !quickLook?.isOpen && void preview.show(p.previewEntry), 400)
}

// the mouse's back / forward buttons outside the panes too (the navigation pane, the preview, the title bar), as in
// Explorer's window: the active pane goes back. Over a pane, that pane does it (pane.ts)
window.addEventListener('mouseup', (e) => {
  if (e.button !== 3 && e.button !== 4) return
  e.preventDefault()
  if ((e.target as HTMLElement | null)?.closest?.('.pane') || isDialogOpen() || isPaletteOpen() || quickLook?.isOpen) return
  if (e.button === 3) active().back()
  else active().forward()
})

// the middle button: no autoscroll anywhere (the list had none; on a tab strip, the navigation pane, the home page or
// the recycle bin it came up over a middle click meant to close a tab or open one, and the next click only ended it).
// Its auxclick still comes
/** where the right button went down (a menu comes where it is let go) */
let rightPress: { x: number; y: number } | null = null
window.addEventListener(
  'mousedown',
  (e) => {
    if (e.button === 1) e.preventDefault()
    if (e.button === 2) rightPress = { x: e.clientX, y: e.clientY }
  },
  true
)
// the right button dragged away and let go elsewhere: no menu there — Windows sends the menu where it is let go, and an
// item of the other pane came up selected under its own menu (found 2026-10-23). The menu key and Shift+F10 press no
// button: theirs come as ever
window.addEventListener(
  'contextmenu',
  (e) => {
    const at = rightPress
    rightPress = null
    if (!at || Math.hypot(e.clientX - at.x, e.clientY - at.y) <= 12) return
    e.preventDefault()
    e.stopImmediatePropagation()
  },
  true
)

/** Move active AND background tabs whose drive or portable device is gone back to the home page. */
function evictMissingDriveTabs(drives: DriveInfo[]): void {
  if (!drives.length) return
  const roots = new Set(drives.map((d) => d.path.toLowerCase()))
  for (const p of panes) {
    p.evictGoneDrives((tabPath) => {
      if (isMtpPath(tabPath)) {
        const parsed = parseMtpPath(tabPath)
        return !!parsed && !roots.has(mtpDeviceRoot(parsed.deviceId).toLowerCase())
      }
      if (/^[A-Za-z]:\\/.test(tabPath)) return !roots.has(tabPath.slice(0, 3).toLowerCase())
      return false
    })
  }
}

// 取り出す: the preview lets go of a playing file first; once the drive is out, panes showing it go to the home page
// (Explorer's windows go to PC). A drive coming or going redraws the home page's drive cards too
setEjectHooks({
  before: () => preview.releaseMedia(),
  after: (root, gone) => {
    forgetExists()
    if (gone && root) {
      for (const p of panes) p.evictGoneDrives((tp) => isInsideOf(tp, root))
    }
    void preview.resumeIfPresent()
    // (a network drive mapped or let go: Windows does not always tell the windows)
    sidebar.reloadDrives()
    forgetHomeDrives()
    for (const p of panes) p.refreshHome()
  }
})
api.fs.onDrivesChanged(() => {
  forgetExists()
  forgetHomeDrives()
  for (const p of panes) p.refreshHome()
})

commandBar = new CommandBar(document.getElementById('cmdbar')!, {
  active,
  otherVisible: () => !single,
  setShowHidden: (on) => setShowHidden(on),
  previewVisible: () => preview.visible,
  togglePreview: () => setPreview(!preview.visible),
  setListPrefs: (patch) => applyPrefs(patch),
  openSettings: () => void openSettings(),
  openHistory: (page) => openHistory(page),
  compareOn,
  toggleCompare,
  compareOnlyDiff,
  setCompareOnlyDiff,
  syncNavOn: () => settings.syncNav,
  setSyncNav: (on) => setSyncNav(on)
})

let storageFullWarned = false
let persistTimer: ReturnType<typeof setTimeout> | null = null

/** Debounced state save (300 ms): keeps publishPrefs instant while coalescing rapid tab/nav writes. */
function persist(): void {
  if (!booted) return
  publishPrefs()
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(flushPersist, 300)
}

/** Flush any pending state write synchronously (boot end, applyPrefs, hide/unload/close). */
function flushPersist(): void {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  if (!booted) return
  const prefs = prefsSnapshot()
  const state = {
    ...prefs,
    // (no view per tab: a tab opens with its folder's own (viewAuto). Saved, the one guessed from the contents went into
    // folderViews at the next start, as if chosen — the old profiles' carry-over below ran at every start: R5)
    panes: panes.map((p) => ({ tabs: p.tabs.map((t) => ({ path: t.path, ...(t.pinned ? { pinned: true } : {}) })), active: p.active })),
    activePane: activeIndex,
    splitRatio,
    sideWidth,
    previewWidth,
    single,
    preview: preview.visible,
    columns: settings.columns,
    favorites: settings.favorites,
    qaAsked: settings.qaAsked,
    keysV2: true,
    // 前回のタブ not reopened, and no folder opened since: kept for the next start (else it would offer this one's
    // home tabs, and the folders were lost by a start that only looked at the home page)
    // (a pinned tab is not a folder this start opened: it is there at every start)
    lastTabs: lastSession && !panes.some((p) => p.tabs.some((x) => !isPagePath(x.path) && !x.pinned)) ? lastSession : undefined,
    recent: settings.recent,
    tray: settings.tray,
    syncNav: settings.syncNav,
    folderViews: settings.folderViews,
    folderSorts: settings.folderSorts,
    labels: exportLabels(),
    workspaces: exportWorkspaces()
  }
  // the page's storage is full: 操作の履歴 gives up its oldest steps first (the state comes before the history)
  if (!savePersisted(state) && !(shrinkJournal() && savePersisted(state))) {
    // still full (tens of thousands of labels on long paths): without room, nothing — not the tabs, not a language
    // change — would be saved from here on. Keep the settings and the newest labels / views
    const views = Object.entries(settings.folderViews)
    const saved = savePersisted({
      ...state,
      labels: state.labels.slice(-3000),
      folderViews: Object.fromEntries(views.slice(-200)),
      folderSorts: Object.fromEntries(Object.entries(settings.folderSorts).slice(-200))
    })
    if (!storageFullWarned) {
      storageFullWarned = true
      void alert(
        t('設定を保存しきれませんでした'),
        saved
          ? t('保存できる量を超えたため、古いカラーラベルとフォルダーごとの表示方法の一部を保存していません。')
          : t('保存できる量を超えたため、設定を保存できませんでした。')
      )
    }
  }
  publishPrefs(prefs)
  sendJumpList()
}
window.addEventListener('beforeunload', flushPersist)
window.addEventListener('pagehide', flushPersist)
window.addEventListener('exploreme:before-close', flushPersist)

/** The taskbar button's jump list (E3): the pins and the recent folders, sent when they changed */
let sentJump = ''
function sendJumpList(): void {
  const places = {
    pinned: settings.favorites.filter((f) => !isPagePath(f.path)).map((f) => ({ name: f.name, path: f.path })),
    recent: shownRecent().filter((p) => !isPagePath(p))
  }
  const json = JSON.stringify(places)
  if (json === sentJump) return
  sentJump = json
  api.app.setJumpList(places)
}

// ---- 設定 window: it shows a snapshot of the preferences and sends changes here (through the main process) ----
let publishedPrefs = ''
/** Hand the current preferences to the main process (for the settings window) when they changed. */
function publishPrefs(prefs: Prefs = prefsSnapshot()): void {
  const json = JSON.stringify(prefs)
  if (json === publishedPrefs) return
  publishedPrefs = json
  api.prefs.publish(prefs)
}

function updateTitle(): void {
  const p = active().tab.path
  const name = p.length <= 3 ? p.slice(0, 2) : baseName(p)
  const parent = p.length <= 3 ? '' : (parentOf(p) ?? '')
  titleEl.replaceChildren()
  const n = document.createElement('span')
  n.className = 't-name'
  n.textContent = name
  n.title = isPagePath(p) ? name : p // (the home page and the recycle bin by their names, not "home:")
  titleEl.append(n)
  if (parent) {
    // only the immediate parent, dimmed — the breadcrumb bar carries the full path
    const pr = document.createElement('span')
    pr.className = 't-parent'
    pr.textContent = baseName(parent) || parent
    pr.title = p
    titleEl.append(pr)
  }
  document.title = `${name} — Bipane`
  sidebar.setCurrent(p)
}

function applySplit(): void {
  panes[0].root.style.flex = `${splitRatio} 1 0`
  panes[1].root.style.flex = `${1 - splitRatio} 1 0`
}

// ---- restore ----
async function boot(): Promise<void> {
  const saved = loadPersisted()
  if (saved) Object.assign(settings, sanitizePrefs(saved))
  // a profile from before 0.12: Ctrl+D was ピン留め there, and stays so for its user (in their own keys, which run ahead
  // of the list's Ctrl+D = ごみ箱へ) — unless they had given ピン留め another key, or none, themselves
  if (saved && !saved.keysV2 && !('pin' in settings.keymap)) settings.keymap = { ...settings.keymap, pin: 'Ctrl+D' }
  if (saved?.columns) settings.columns = saved.columns
  settings.favorites = saved?.favorites ?? []
  // クイック アクセスと共有: on for a first run, and for an earlier version's profile with no pins; one with pins of its
  // own shares them only if the user says so (asked once, a moment after the window is up — not shared meanwhile)
  const askShare = !!saved && !saved.qaAsked && settings.favorites.length > 0
  if (askShare) settings.shareQuickAccess = false
  else if (!saved?.qaAsked) {
    settings.shareQuickAccess = true
    settings.qaAsked = true
  } else settings.qaAsked = true
  settings.recent = saved?.recent ?? []
  setTray(saved?.tray ?? [])
  settings.syncNav = (saved?.syncNav ?? false) && feature('syncNav')
  settings.folderViews = saved?.folderViews ?? {}
  settings.folderSorts = saved?.folderSorts ?? {}
  applyListPrefs()
  applyFeatures()
  labelTitleButtons()
  // a quiet check a little after startup (the first listing matters more); an installed build with a feed only. And
  // every 12 hours: a copy left running (常駐) would otherwise never hear of a new version
  if (settings.autoUpdate) setTimeout(() => void api.app.checkForUpdates(), 8000)
  setInterval(() => {
    if (settings.autoUpdate) void api.app.checkForUpdates()
  }, 12 * 3600_000)
  // 新しい点: the first start after an update says once what it brought (a notice that waits; a new profile is not told)
  setTimeout(() => void offerWhatsNew(!!saved, settings.whatsNew), 1500)
  void api.win.hideExtensions().then((h) => {
    if (system.hideExtensions === h) return
    system.hideExtensions = h
    // rows built for the other layout are redone (a pane may not have its tabs yet this early in the boot)
    // (the recycle bin page shows names as the folders do)
    if (settings.extensions === 'auto')
      for (const p of panes) {
        if (!p.tabs.length) continue
        if (p.isTrash) void p.trash.render()
        else if (!p.isPage) p.renderList()
      }
  })
  void api.win.compColor().then((on) => {
    if (system.compColor === on) return
    system.compColor = on
    for (const p of panes) if (p.tabs.length && !p.isPage) p.renderList()
  })
  // Explorer's 「削除の確認メッセージを表示する」 (設定 → 操作 follows it by default): read now, and again whenever the
  // window comes back — it may have been changed in the Recycle Bin's properties meanwhile
  const readConfirmRecycle = (): void => void api.win.confirmRecycle().then((on) => (system.confirmRecycle = on), () => undefined)
  readConfirmRecycle()
  window.addEventListener('focus', readConfirmRecycle)
  // what the clipboard holds (cut items drawn faded, 貼り付け on or off), and again whenever the window comes back
  onClipboardState(() => {
    for (const p of panes) if (p.tabs.length && !p.isPage) p.renderList()
    commandBar?.update()
  })
  void checkClipboard()
  window.addEventListener('focus', () => void checkClipboard())
  importLabels(saved?.labels)
  importWorkspaces(saved?.workspaces)
  sidebar.renderLabels()
  sidebar.renderWorkspaces()
  // a reload for a language switch brings the same tabs back whatever the startup setting says
  const relaunch = sessionStorage.getItem(RELOAD_KEY) === '1'
  sessionStorage.removeItem(RELOAD_KEY)
  // 前回のタブ: a start on the home page (or a folder) offers the last session's folders there — taken before the panes
  // are set up, which saves this start's tabs over them
  if (settings.startup !== 'restore' && !relaunch) lastSession = previousTabs(saved)
  // (a reload for a language switch: still on offer if it was — the tabs it brings back are this session's)
  else if (relaunch && saved) lastSession = previousTabs({ ...saved, panes: [] })
  // views used to be kept per tab: carry a non-default one over as that folder's own view
  for (const p of saved?.panes ?? [])
    for (const t of p.tabs) if (t.view && t.view !== 'details' && !isPagePath(t.path) && !settings.folderViews[t.path.toLowerCase()]) rememberFolderView(t.path, t.view)
  setPressed(document.getElementById('btn-sync')!, settings.syncNav)
  applyColumnStyles()
  sidebar.renderFavorites()
  sidebar.renderRecent()
  startSharing(askShare)
  // 常駐: the main process hides the window on × from now on (and keeps its icon in the notification area)
  api.app.setResident(settings.resident)
  void pruneRecent()
  void tray.validate()
  const [dark, places, launch] = await Promise.all([api.win.systemDark(), api.fs.places(), api.app.launchPaths()])
  systemDark = dark
  applyTheme()
  splitRatio = Math.min(0.8, Math.max(0.2, saved?.splitRatio ?? 0.5))
  sideWidth = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, saved?.sideWidth ?? 216)))
  previewWidth = Math.round(Math.min(PV_MAX, Math.max(PV_MIN, saved?.previewWidth ?? PV_DEFAULT)))
  applyPreviewWidth()
  applySideWidth()
  applySplit()
  sidebar.setPlaces(places)
  const home = places.find((p) => p.kind === 'home')?.path ?? 'C:\\'
  homePath = home
  setDownloadsFolder(places.find((p) => p.kind === 'downloads')?.path)
  // a path that does not answer at once (a NAS away from home) must not hold the window without tabs: taken as it is
  // after a moment, and its own listing says what is wrong — the startup folder held both panes empty for 15 s
  const quickResolve = (p: string, literal: boolean): Promise<{ path: string; kind: string }> =>
    Promise.race([
      api.fs.resolve(p, home, literal).catch(() => ({ path: p, kind: 'missing' })),
      new Promise<{ path: string; kind: string }>((r) => setTimeout(() => r({ path: p, kind: 'dir' }), 1500))
    ])
  // a folder handed in at the start (opened from Windows with Bipane as the file manager, the jump list): the left pane
  // starts on it — a home tab stayed beside it (and showed first). The rest, and a file, as when it is running
  let launchDir: string | null = null
  // (the recycle bin handed in — `Bipane.exe shell:RecycleBinFolder` — opens below, in place of the lone home tab)
  if (launch.length && !isPagePath(launch[0])) {
    const r = await quickResolve(launch[0], true)
    if (r.kind === 'dir') {
      launchDir = normalizePath(r.path)
      launch.shift()
    }
  }
  for (const i of [0, 1] as const) {
    // default: every launch starts on one home tab per pane. 設定 → 起動時 can bring last session's tabs back
    // (as they were — adding a home tab on top of them made the tab row grow by one per launch).
    let valid: Array<{ path: string; view?: ViewMode; pinned?: boolean }> = [{ path: HOME_PATH }]
    let activeTab = 0
    // タブの固定 (F7): pinned tabs come back at every start, whatever 起動時に開くもの says, before the tab it opens
    const pinned = relaunch || settings.startup === 'restore' ? [] : (saved?.panes[i]?.tabs.filter((t) => t.pinned) ?? [])
    // 設定 → 起動時 → a folder: it opens on the left (the right pane keeps the home page)
    // resolved like the address bar: `C:/x`, %USERPROFILE%, ~ and trailing slashes all end up as one canonical path
    if (settings.startup === 'folder' && !relaunch && i === 0 && settings.startupFolder) {
      const r = await quickResolve(settings.startupFolder, false)
      if (r.kind === 'dir') valid = [{ path: normalizePath(r.path) }]
    }
    if (settings.startup === 'restore' || relaunch) {
      const s = saved?.panes[i]
      const tabs = s?.tabs.filter((t) => t.path) ?? []
      // (resolved, not "exists": a folder inside an archive is no folder on the disk, and its tab went at every start, a
      // language switch, 開き直す)
      const ok = await Promise.all(tabs.map((t) => (isPagePath(t.path) ? true : quickResolve(t.path, true).then((r) => r.kind === 'dir' || r.kind === 'denied'))))
      const kept = tabs.filter((_, k) => ok[k])
      if (kept.length) {
        valid = kept
        // the tab that was current, found again among those kept (a missing one before it shifts the numbers)
        const was = kept.indexOf(tabs[s?.active ?? 0])
        activeTab = was >= 0 ? was : Math.min(Math.max(0, s?.active ?? 0), kept.length - 1)
      }
    }
    if (i === 0 && launchDir) {
      // the tabs brought back stay, the folder in one more; a start on the home page (or a folder) is that folder alone
      if (settings.startup === 'restore' || relaunch) {
        valid = [...valid, { path: launchDir }]
        activeTab = valid.length - 1
      } else {
        valid = [{ path: launchDir }]
        activeTab = 0
      }
    }
    if (pinned.length) {
      valid = [...pinned, ...valid]
      activeTab += pinned.length
    }
    // Background tabs load lazily on first activation (`deferred: true`); switchTab triggers the active tab's initial load.
    panes[i].tabs = valid.map((t) => Object.assign(newTab(t.path, t.view ?? 'details'), { deferred: true }, t.pinned ? { pinned: true } : {}))
    panes[i].switchTab(activeTab, null)
  }
  // (a folder handed in: the left pane, where it opened)
  activeIndex = launchDir ? 0 : saved?.activePane === 1 ? 1 : 0
  for (const x of panes) x.root.classList.toggle('active', x.index === activeIndex)
  updateTitle()
  const layout = relaunch ? 'last' : settings.startupLayout
  setSingle(layout === 'single' || (layout === 'last' && (saved?.single ?? false)))
  setPreview(saved?.preview ?? false)
  host.activate(panes[activeIndex])
  updateTitle()
  booted = true
  flushPersist() // (what was put off while starting: synchronous flush right after boot)
  // (a file handed in at the start: its folder replaces the lone home tab, as a folder does)
  for (const p of launch) await openExternalPath(p, true)
  while (launchLater?.length) await openExternalPath(launchLater.shift()!)
  launchLater = null
  if (await api.app.helperDown().catch(() => false)) helperDown()
}
/** paths handed in while the page was still starting (after it had asked for the first ones): opened once it is up */
let launchLater: string[] | null = []

// the helper given up on for this session: said once — thumbnails, Windows' type names and its menus went plain with
// nothing to tell why (a virus scanner taking its exe, a crash over and over)
let toldHelperDown = false
function helperDown(): void {
  if (toldHelperDown) return
  toldHelperDown = true
  infoToast(t('補助プロセスを使えないため、サムネイルや Windows のメニューなど一部の機能が使えません。アプリを再起動しても直らないときは、入れ直してください。'), 12000)
}
api.app.onHelperDown(helperDown)

/**
 * `explore-me <path>` from a shell or a second launch: a folder opens in a new tab, a file is revealed. `atStart`: a
 * lone home tab (the start's) gives way to it instead of staying beside it.
 */
async function openExternalPath(p: string, atStart = false): Promise<void> {
  const pane = atStart ? panes[0] : active()
  // Win+E while running: a new tab on the home page
  if (isHomePath(p)) {
    await pane.openTab(HOME_PATH)
    return pane.focus()
  }
  // the recycle bin (`shell:RecycleBinFolder`: MacOS's Dock, another app): its page — the tab showing it already, read
  // again, else a new one (in place of the lone home tab of the start)
  if (isTrashPath(p)) {
    const at = pane.tabs.findIndex((x) => isTrashPath(x.path))
    if (at >= 0) {
      if (at !== pane.active) pane.switchTab(at)
      void pane.refresh()
    } else {
      const lone = atStart && pane.tabs.filter((x) => !x.pinned).length === 1 && pane.isHome
      await (lone ? pane.navigate(TRASH_PATH) : pane.openTab(TRASH_PATH))
    }
    return pane.focus()
  }
  // resolve, not stat: a server's share list (`\\server`) is a place to open but has nothing to stat. Literally:
  // Windows hands over the real path, so a folder named "%TEMP%" or "~" is that folder, not what the text expands to
  const r = await api.fs.resolve(p, homePath, true)
  const lone = atStart && pane.tabs.filter((x) => !x.pinned).length === 1 && pane.isHome
  const go = (dir: string): Promise<unknown> => (lone ? pane.navigate(dir) : pane.openTab(dir))
  if (r.kind === 'dir' || r.kind === 'denied') {
    // (one that cannot be read opens anyway: its list says why, with 再試行 — the window came up and said nothing)
    await go(r.path)
  } else if (r.kind === 'file') {
    const parent = parentOf(r.path)
    if (!parent) return
    await go(parent)
    pane.focusName(baseName(r.path))
  } else {
    // gone (a folder deleted since it was pinned to the jump list, a USB stick taken out): said
    infoToast(t('見つかりません: {name}', { name: baseName(p) || p }), 4000)
    return
  }
  pane.focus()
}
api.app.onOpenPath((p) => (launchLater ? launchLater.push(p) : void openExternalPath(p)))
// a downloaded update installs by itself on quit; the toast offers doing it now
api.app.onUpdateState((s) => {
  if (s.status === 'ready')
    actionToast(t('新しいバージョン {version} の準備ができました。［あとで］を選ぶと、次に終了したときに更新されます', { version: s.version }), t('再起動して更新'), () => api.app.installUpdate())
})

// ---- sidebar: 仮置き tray + sections ----
const tray = new TrayPanel({
  transfer: (kind, paths) => {
    const dest = active().tab.path
    if (!paths.length) return
    // (a list of results: its path is the folder the search began in, out of sight — the items went there unseen)
    if (isPagePath(dest) || active().tab.search) {
      void alert(t('移動先がありません'), t('アクティブなペインでフォルダーを開いてから、仮置きの「移動」「コピー」を押してください。'))
      return
    }
    const problem = transferProblem(paths, dest)
    if (problem) {
      void alert(t('ここには入れられません'), problem)
      return
    }
    return copyOrMove(kind, paths, dest).then((ok) => {
      if (ok) for (const p of panes) void p.refresh()
    })
  },
  reveal: (p) => {
    const parent = parentOf(p)
    if (!parent) return
    void active()
      .navigate(parent)
      .then(() => active().focusName(baseName(p)))
    active().focus()
  },
  changed: () => {
    persist()
    for (const p of panes) p.refreshHome()
  }
})
const sidebar = new Sidebar(sideEl, {
  navigate: (path, where) => {
    if (where === 'tab') void active().openTab(path)
    else if (where === 'bgtab') void active().openTab(path, false)
    else if (where === 'other') void host.other(active()).navigate(path)
    else void active().navigate(path)
    active().focus() // keyboard navigation continues in the list, not on the (unfocusable) sidebar
  },
  otherVisible: () => !single,
  binDrop: (paths, permanent) => void active().binDropped(paths, permanent),
  drop: (paths, dest, mode) => {
    // (Ctrl held: copies beside them, as in the list)
    const duplicate = mode === 'copy' && isSameFolderTransfer(paths, dest)
    if (isSameFolderTransfer(paths, dest) && !duplicate) return
    const problem = duplicate ? null : transferProblem(paths, dest)
    if (problem) {
      void alert(t('ここには入れられません'), problem)
      return
    }
    void copyOrMove(mode ?? (sameVolume(paths[0], dest) ? 'move' : 'copy'), paths, dest).then((ok) => {
      if (ok) for (const p of panes) void p.refresh()
    })
  },
  pin: (paths) => {
    const full = (): void =>
      void alert(t('これ以上ピン留めできません'), t('ピン留めできるのは {n} 件までです。使わなくなったものを外してから追加してください。', { n: FAVORITES_MAX }))
    void Promise.all(paths.map((p) => api.fs.stat(p))).then(async (stats) => {
      const dirs = paths.filter((p, i) => stats[i]?.isDir && !isFavorite(p) && !inArchive(p))
      if (settings.shareQuickAccess) {
        const r = await pinShared(dirs)
        if (r.added) infoToast(t('クイック アクセスにピン留めしました: {n} 件', { n: r.added }))
        if (r.failed.length) void alert(t('クイック アクセスにピン留めできませんでした'), r.failed.slice(0, 8).join('\n'))
        if (r.full) full()
        return
      }
      let n = 0
      let isFull = false
      for (const p of dirs) {
        if (toggleFavorite(p, baseName(p)) === 'added') n++
        else isFull = true
      }
      if (n) infoToast(t('{n} 個のフォルダーをピン留めしました', { n }))
      if (isFull) full()
      listsChanged()
    })
  },
  unpin: (path) => {
    if (settings.shareQuickAccess) return doToggleFavorite(path)
    settings.favorites = settings.favorites.filter((x) => x.path.toLowerCase() !== path.toLowerCase())
    listsChanged()
  },
  listsChanged,
  tray,
  openWorkspace: (id) => openWorkspace(id),
  saveWorkspace: () => void saveCurrentWorkspace(),
  overwriteWorkspace: (id) => {
    const w = findWorkspace(id)
    if (!w) return
    const prevName = w.name
    const prevSnap = {
      panes: w.panes.map((x) => ({ active: x.active, tabs: [...x.tabs] })),
      activePane: w.activePane,
      single: w.single,
      splitRatio: w.splitRatio
    }
    saveWorkspace(w.name, snapshot(), w.id) // this one, whatever else is called the same
    undoToast(t('ワークスペースを上書きしました: {name}', { name: prevName }), () => {
      const cur = findWorkspace(id)
      const name = cur?.name ?? prevName
      saveWorkspace(name, prevSnap, id)
      infoToast(t('ワークスペースを元に戻しました: {name}', { name }))
    })
  },
  showLabel: (c) => {
    const p = active()
    void p.showLabelled(c).then(() => p.focus())
  },
  focusList: () => active().focus(),
  onDrivesUpdated: (drives, changed, focused) => {
    if (changed) evictMissingDriveTabs(drives)
    if (changed || focused) {
      forgetHomeDrives()
      for (const p of panes) p.refreshHome()
    }
  }
}, { deferPlaces: true })
// moved to a monitor of another scale (125 % → 100 %): the icons and thumbnails asked again at its size
function watchScale(): void {
  matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener(
    'change',
    () => {
      for (const p of panes) p.redrawForScale()
      sidebar.redraw()
      watchScale()
    },
    { once: true }
  )
}
watchScale()
/** F6 / the palette: the keyboard into the navigation pane (the list's when there is nothing there) */
function focusNav(): void {
  if (!sidebar.focus()) active().focus()
}
initSharing({
  listsChanged,
  persist,
  // (the user folder is on the home page only: a pin of it stays a pin)
  places: () => sidebar.placesList.filter((p) => p.kind !== 'home').map((p) => p.path)
})

// ---- ワークスペース ----
/** the window's tab set, as a workspace holds it */
function snapshot(): Omit<Workspace, 'id' | 'name' | 'at'> {
  return {
    panes: panes.map((p) => ({ tabs: p.tabs.map((t) => t.path), active: p.active })),
    activePane: activeIndex,
    single,
    splitRatio
  }
}
async function saveCurrentWorkspace(): Promise<void> {
  // a name to start from: the folder the active pane shows
  const cur = active().tab.path
  const name = await prompt(t('ワークスペースとして保存'), isPagePath(cur) ? t('ワークスペース') : baseName(cur) || cur)
  if (!name?.trim()) return
  const existing = workspaces().find((w) => w.name.toLowerCase() === name.trim().toLowerCase())
  if (existing && !(await confirm(t('同じ名前のワークスペースがあります'), t('「{name}」を今のタブで上書きしますか？', { name: existing.name }), t('上書き')))) return
  saveWorkspace(name.trim(), snapshot())
  infoToast(t('ワークスペースを保存しました: {name}', { name: name.trim() }))
}
/** Replace the tabs of both panes with the workspace's (a folder that is gone opens and shows why). */
/** The tabs and layout as they are now (ワークスペースを開く puts them back with 元のタブに戻す). */
function layoutNow(): { panes: Array<{ tabs: Array<{ path: string; view: ViewMode; pinned?: boolean }>; active: number }>; split: number; single: boolean; activePane: 0 | 1 } {
  return {
    panes: panes.map((p) => ({ tabs: p.tabs.map((x) => ({ path: x.path, view: x.view, ...(x.pinned ? { pinned: true } : {}) })), active: p.active })),
    split: splitRatio,
    single,
    activePane: activeIndex
  }
}
function restoreLayout(l: ReturnType<typeof layoutNow>): void {
  for (const i of [0, 1] as const) {
    const p = panes[i]
    for (const tab of p.tabs) if (tab.search?.running) void api.search.cancel(tab.search.id)
    const tabs = l.panes[i]?.tabs.length ? l.panes[i].tabs : [{ path: HOME_PATH, view: 'details' as ViewMode }]
    p.saveScroll()
    p.tabs = tabs.map((x) => Object.assign(newTab(x.path, x.view), { deferred: true }, 'pinned' in x && x.pinned ? { pinned: true } : {}))
    p.switchTab(Math.min(Math.max(0, l.panes[i]?.active ?? 0), p.tabs.length - 1), null)
  }
  splitRatio = l.split
  applySplit()
  setSingle(l.single)
  host.activate(panes[l.single ? 0 : l.activePane])
  active().focus()
}

function openWorkspace(id: string): void {
  const w = findWorkspace(id)
  if (!w) return
  // the tabs it replaces, for a way back (they were gone without one: R4)
  const before = layoutNow()
  for (const i of [0, 1] as const) {
    const p = panes[i]
    for (const tab of p.tabs) if (tab.search?.running) void api.search.cancel(tab.search.id)
    const paths = w.panes[i]?.tabs.length ? w.panes[i].tabs : [HOME_PATH]
    p.saveScroll()
    // pinned tabs stay, first (a workspace is the other tabs): they were gone, and 元のタブに戻す did not pin them again
    const pinned = p.tabs.filter((x) => x.pinned)
    const fresh = paths.filter((x) => !pinned.some((q) => isSamePath(q.path, x))).map((x) => Object.assign(newTab(x), { deferred: true }))
    p.tabs = [...pinned, ...fresh]
    if (!p.tabs.length) p.tabs = [Object.assign(newTab(HOME_PATH), { deferred: true })]
    // the tab that was current when it was saved, found by its folder (a pinned one too): its number counted the pinned
    // tabs that are saved with it, and they were added again on top — one tab off per pinned one (R5)
    const want = paths[Math.max(0, w.panes[i]?.active ?? 0)]
    const at = want ? p.tabs.findIndex((x) => isSamePath(x.path, want)) : -1
    p.switchTab(at >= 0 ? at : Math.min(pinned.length, p.tabs.length - 1), null)
  }
  splitRatio = w.splitRatio
  applySplit()
  setSingle(w.single)
  host.activate(panes[w.single ? 0 : w.activePane])
  active().focus()
  touchWorkspace(id)
  actionToast(t('ワークスペースを開きました: {name}', { name: w.name }), t('元のタブに戻す'), () => restoreLayout(before), 10000)
}
onWorkspacesChanged(() => {
  persist()
  for (const p of panes) p.refreshHome()
})
onLabelsChanged(() => {
  persist()
  for (const p of panes) {
    if (p.isPage) continue
    // a list filtered by label: lets other items through now
    if (usesLabels(p.tab.filter)) {
      const at = p.tab.cursor
      p.invalidateView()
      // the item at the cursor left the list by its new label (label:none while sorting photos): the next one takes its
      // place, as after a delete — the cursor went with it, and ↓ started again from the top (R4)
      if (at >= 0 && p.tab.cursor < 0 && p.view.length) p.selectOnly(Math.min(at, p.view.length - 1))
    }
    p.renderList()
  }
})

/** Items moved / renamed: tabs, search hits, pins, the tray, labels and workspaces follow — all pairs as one mapping
 *  (a rotation or a swap of names must not chain), with one save and redraw. */
function followMoves(pairs: Array<{ from: string; to: string }>): void {
  if (!pairs.length) return
  const map = pathMapper(pairs)
  batchLabelChanges(() => remapPaths(map))
  for (const p of panes) {
    p.remapTabs(map)
    p.renameHits(map)
  }
  sidebar.followMoves(map, pairs)
  listsChanged()
  void tray.validate()
  // クイック アクセスと共有: a pin Windows still has on an old path goes to the new one (and the list is read again)
  void followSharedMoves(map)
}

/**
 * A folder merged into one of the same name: what went over is inside the other folder now, but anything that could
 * not go (skipped, failed) is still where it was — so only what is really at the new place follows.
 */
async function followMerged(src: string, dest: string): Promise<void> {
  const inside = (p: string): boolean => isInsideOf(p, src) && !isSamePath(p, src)
  const candidates = [...new Set([...settings.tray, ...settings.favorites.map((f) => f.path), ...allLabeledPaths()].filter(inside))].slice(0, 500)
  if (!candidates.length) return
  const map = pathMapper([{ from: src, to: dest }])
  const moved = await Promise.all(candidates.map(async (p) => ((await api.fs.exists(map(p))) && !(await api.fs.exists(p)) ? p : null)))
  followMoves(moved.filter((p): p is string => !!p).map((p) => ({ from: p, to: map(p) })))
}

// pinned, parked and recent paths follow whatever moved them: a drag or paste (and the undo of one), a rename's
// undo / redo, a batch rename. (The tray drops items it moved itself before this runs: its listener came first.)
onOpCompleted((r) => {
  // MTP folders have no fs.watch handle: refresh any pane currently showing an affected MTP folder
  if (isMtpPath(r.destDir) || r.progress.results?.some((x) => isMtpPath(x.src) || isMtpPath(x.dest))) {
    for (const p of panes) if (!p.isPage && isMtpPath(p.tab.path)) void p.refresh()
  }
  if (r.kind !== 'move' || !r.progress.results) return
  const results = r.progress.results.filter((x) => !x.skipped)
  followMoves(results.filter((x) => !x.merged && !x.partial).map((x) => ({ from: x.src, to: x.dest })))
  // (a folder that moved only in part is followed item by item, as a merged one is: only what is really there)
  for (const x of results) if (x.merged || x.partial) void followMerged(x.src, x.dest)
})
onRenamed((pairs) => host.pathsRenamed(pairs))

// ---- splitter drag ----
splitter.addEventListener('mousedown', (e) => {
  e.preventDefault()
  const rect = panesEl.getBoundingClientRect()
  let raf = 0
  let lastX = e.clientX
  const apply = (): void => {
    splitRatio = Math.min(0.8, Math.max(0.2, (lastX - rect.left) / rect.width))
    applySplit()
    for (const p of panes) p.relayout()
  }
  const move = (ev: MouseEvent): void => {
    lastX = ev.clientX
    if (!raf) {
      raf = requestAnimationFrame(() => {
        raf = 0
        apply()
      })
    }
  }
  const upH = (): void => {
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
      apply()
    }
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', upH)
    document.body.classList.remove('resizing')
    persist()
  }
  document.body.classList.add('resizing')
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', upH)
})
splitter.addEventListener('dblclick', () => {
  splitRatio = 0.5
  applySplit()
  persist()
})

// ---- the navigation pane's width: dragged at its edge (double click: back to 216) — at a fixed 216px a deep tree left
// the names a few pixels, and there was no way to give it more room (Explorer's can be widened) ----
const SIDE_MIN = 160
const SIDE_MAX = 480
let sideWidth = 216
function applySideWidth(): void {
  sideEl.style.width = sideWidth + 'px'
}
const sideGrip = document.createElement('div')
sideGrip.id = 'side-grip'
sideGrip.title = t('ナビゲーション ウィンドウの幅（ダブルクリックで元に戻す）')
sideEl.after(sideGrip)
sideGrip.addEventListener('mousedown', (e) => {
  e.preventDefault()
  const left = sideEl.getBoundingClientRect().left
  let raf = 0
  let lastX = e.clientX
  const apply = (): void => {
    sideWidth = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, lastX - left)))
    applySideWidth()
    for (const p of panes) p.relayout()
  }
  const move = (ev: MouseEvent): void => {
    lastX = ev.clientX
    if (!raf) {
      raf = requestAnimationFrame(() => {
        raf = 0
        apply()
      })
    }
  }
  const upH = (): void => {
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
      apply()
    }
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', upH)
    document.body.classList.remove('resizing')
    persist()
  }
  document.body.classList.add('resizing')
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', upH)
})
sideGrip.addEventListener('dblclick', () => {
  sideWidth = 216
  applySideWidth()
  for (const p of panes) p.relayout()
  persist()
})

// ---- the preview's width: dragged at its left edge (double click: back to 340), as Explorer's — fixed at 340px it was
// small on a large screen, and on a small one it took the panes' room (a window on half the screen with two panes lost
// its tabs and address bars). Never more than 40 % of the window: the panes keep theirs ----
const PV_MIN = 220
const PV_MAX = 1200
const PV_DEFAULT = 340
let previewWidth = PV_DEFAULT
const previewEl = document.getElementById('preview')!
function applyPreviewWidth(): void {
  const most = Math.max(PV_MIN, Math.round(window.innerWidth * 0.4))
  previewEl.style.width = Math.min(previewWidth, most) + 'px'
}
const pvGrip = document.createElement('div')
pvGrip.id = 'pv-grip'
pvGrip.title = t('プレビュー ウィンドウの幅（ダブルクリックで元に戻す）')
pvGrip.hidden = true
previewEl.before(pvGrip)
pvGrip.addEventListener('mousedown', (e) => {
  e.preventDefault()
  const right = previewEl.getBoundingClientRect().right
  let raf = 0
  let lastX = e.clientX
  const apply = (): void => {
    previewWidth = Math.round(Math.min(PV_MAX, Math.max(PV_MIN, right - lastX)))
    applyPreviewWidth()
    for (const p of panes) p.relayout()
  }
  const move = (ev: MouseEvent): void => {
    lastX = ev.clientX
    if (!raf) {
      raf = requestAnimationFrame(() => {
        raf = 0
        apply()
      })
    }
  }
  const upH = (): void => {
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
      apply()
    }
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', upH)
    document.body.classList.remove('resizing')
    persist()
  }
  document.body.classList.add('resizing')
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', upH)
})
pvGrip.addEventListener('dblclick', () => {
  previewWidth = PV_DEFAULT
  applyPreviewWidth()
  for (const p of panes) p.relayout()
  persist()
})

// ---- global keys ----
/** F1's list of keys: open (the keyboard on it) or closed (the keyboard back where it was). */
let helpReturn: HTMLElement | null = null
/**
 * The help as the keys are now: a command's row shows the user's own key (設定 → ショートカット), and the keys changed
 * are listed at the end — it showed the defaults, some of which then did nothing (R4).
 */
function labelHelpKeys(help: HTMLElement): void {
  for (const b of help.querySelectorAll<HTMLElement>('[data-cmd]')) b.textContent = keyLabel(b.dataset['cmd']!, b.dataset['key'] ?? '') || t('（キーなし）')
  // the list's own keys that a command was given since (a profile from 0.11: Ctrl+D pins) are not said to do what
  // they did before
  const taken = Object.values(settings.keymap).filter(Boolean)
  for (const b of help.querySelectorAll<HTMLElement>('[data-builtin]'))
    b.textContent = b.dataset['builtin']!.split(' / ').filter((k) => !taken.some((x) => sameCombo(x, k))).join(' / ') || t('（キーなし）')
  const head = help.querySelector<HTMLElement>('.help-own')!
  for (const old of help.querySelectorAll('.help-own-row')) old.remove()
  const cmds = new Map(commandList(commandContext()).map((c) => [c.id, c]))
  const rows: HTMLElement[] = []
  for (const [id, key] of Object.entries(settings.keymap)) {
    const cmd = cmds.get(id)
    if (!cmd) continue
    const k = document.createElement('b')
    k.className = 'help-own-row'
    k.textContent = key || t('（キーなし）')
    const what = document.createElement('span')
    what.className = 'help-own-row'
    what.textContent = cmd.label ?? t(cmd.key)
    rows.push(k, what)
  }
  head.hidden = !rows.length
  head.after(...rows)
}

function toggleHelp(open?: boolean): void {
  const help = document.getElementById('help')!
  const box = help.querySelector<HTMLElement>('.help-box')!
  const on = open ?? !help.classList.contains('open')
  if (on === help.classList.contains('open')) return
  help.classList.toggle('open', on)
  if (on) {
    labelHelpKeys(help)
    helpReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null
    box.tabIndex = -1
    box.focus({ preventScroll: true })
  } else {
    if (helpReturn?.isConnected) helpReturn.focus({ preventScroll: true })
    else active().focus()
    helpReturn = null
  }
}
// Help overlay, in the capture phase: Escape / F1 close it before the list's own handlers can take them — and while it
// is up, no other key reaches what is under it (Enter opened an item nobody could see, Delete deleted one: R4). The
// arrows and page keys only scroll it
window.addEventListener(
  'keydown',
  (e) => {
    const help = document.getElementById('help')!
    if (!help.classList.contains('open') || isDialogOpen()) return
    if (e.key === 'Escape' || e.key === 'F1') {
      e.preventDefault()
      e.stopImmediatePropagation()
      return toggleHelp(false)
    }
    e.stopImmediatePropagation()
    if (!/^(Arrow(Up|Down)|Page(Up|Down)|Home|End)$/.test(e.key)) e.preventDefault()
  },
  true
)
/** Keys a text box uses for editing (comboOf's names): never taken from one by a user shortcut. */
const TEXT_EDITING = /^Ctrl\+(Shift\+)?(A|C|V|X|Z|Y|Backspace|Delete|←|→|↑|↓|Home|End|Insert)$|^Shift\+(Delete|Insert)$/
// 設定 → ショートカット: the user's own keys run ahead of every built-in handler (capture on window comes first), and
// a default key whose command was given another one (or none) stops running it
window.addEventListener(
  'keydown',
  (e) => {
    if (!Object.keys(settings.keymap).length) return
    if (isDialogOpen() || isPaletteOpen() || quickLook?.isOpen || isMenuOpen()) return
    const combo = comboOf(e)
    if (!combo) return
    const el = e.target as HTMLElement
    const inInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
    // a text field keeps its own typing and editing keys: only Ctrl / Alt / F-key combinations are taken there, and
    // of those not the ones that edit text (Ctrl+Backspace deletes a word, Ctrl+Shift+Z redoes typing…) — a
    // shortcut given one of them must not go up a folder in the middle of typing a name
    if (inInput && !e.ctrlKey && !e.altKey && !/^F\d/.test(combo.split('+').pop() ?? '')) return
    if (inInput && TEXT_EDITING.test(combo)) return
    const cmds = commandList(commandContext())
    const own = cmds.find((c) => settings.keymap[c.id] && sameCombo(settings.keymap[c.id], combo))
    // a default key given up is held back in a text field too (the keys that edit text went through above: in the
    // address bar, Ctrl+W given up still closed the tab — R5); Space is also the name jump's space and (with クイック
    // ルック moved elsewhere) selection — pane.ts decides
    const freed = own || combo === 'Space' ? undefined : cmds.find((c) => c.shortcut && c.id in settings.keymap && sameCombo(c.shortcut, combo))
    if (!own && !freed) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (own && commandReady(own)) own.run()
  },
  true
)
window.addEventListener('keydown', (e) => {
  // dialogs, the palette and クイックルック own the keyboard while they are up
  if (isDialogOpen() || isPaletteOpen() || quickLook?.isOpen) return
  const tag = (e.target as HTMLElement).tagName
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA'
  const k = e.key.toLowerCase()
  if (e.ctrlKey && !e.altKey && ((k === 'k' && !e.shiftKey) || (k === 'p' && e.shiftKey))) {
    e.preventDefault()
    if (feature('palette')) showPalette()
    return
  }
  // よく使うフォルダーへ移動 (F8): the palette on the folders, the most used first
  if (e.ctrlKey && !e.altKey && !e.shiftKey && k === 'g') {
    e.preventDefault()
    if (feature('palette')) openPalette(jumpSource(commandContext()), '', t('よく使うフォルダー・ピン留め・最近のフォルダーから探す'))
    return
  }
  // F6: between the list and the navigation pane, as Explorer's F6 goes round its parts (Shift+F6 is the list's 反対側へ
  // 移動). From a box (the address bar, the search box) too
  if (e.key === 'F6' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault()
    if (sideEl.contains(document.activeElement)) active().focus()
    else focusNav()
    return
  }
  // (Shift+Tab the same way back: it went on to the search box's mode button, and the next Enter switched the mode)
  if (e.key === 'Tab' && !inInput && !e.ctrlKey && !e.altKey) {
    e.preventDefault()
    // the keyboard outside both panes (a click on the preview, the title bar, the window's edge): Tab brings it back to
    // the pane in use first — it went on to the other pane
    const inPane = panes.some((p) => p.root.contains(document.activeElement))
    if (!single && inPane) host.activate(host.other(active()))
    active().focus()
    return
  }
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key === ',') {
    e.preventDefault()
    void openSettings()
    return
  }
  if (e.ctrlKey && e.shiftKey && k === 'd') {
    e.preventDefault()
    setSingle(!single)
    return
  }
  if (e.ctrlKey && !e.altKey && !inInput && (k === 'z' || k === 'y')) {
    e.preventDefault()
    void doUndo(k === 'y' || e.shiftKey)
    return
  }
  // 操作の履歴 (Ctrl+H without Shift is the hidden files, below)
  if (e.ctrlKey && e.shiftKey && !e.altKey && !inInput && k === 'h') {
    e.preventDefault()
    openHistory('steps')
    return
  }
  // フォルダーの比較 (F2 without Shift is 名前の変更: pane.ts)
  if (e.key === 'F2' && e.shiftKey && !e.ctrlKey && !e.altKey && !inInput) {
    e.preventDefault()
    toggleCompare()
    return
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey && k === 's') {
    e.preventDefault()
    if (feature('syncNav') && !single) setSyncNav(!settings.syncNav)
    return
  }
  if (e.ctrlKey && !e.shiftKey && !e.altKey && !inInput && k === 's') {
    e.preventDefault()
    if (feature('tray')) host.trayToggle(active().selectedPaths)
    return
  }
  // (Ctrl+D is Explorer's 「ごみ箱へ」 now: the list takes it — pane.ts. ピン留め has no default key; a profile from before
  // keeps Ctrl+D for it in its own keys, which run ahead of this)
  if (e.ctrlKey && e.shiftKey && k === 'l') {
    e.preventDefault()
    cycleTheme()
    return
  }
  if (e.altKey && k === 'p') {
    e.preventDefault()
    setPreview(!preview.visible)
    return
  }
  if (e.altKey && (k === '1' || k === '2')) {
    e.preventDefault()
    if (k === '2' && single) return
    host.activate(panes[k === '1' ? 0 : 1])
    active().focus()
    return
  }
  if (e.altKey && k === 'o' && !single) {
    e.preventDefault()
    void host.other(active()).navigate(active().tab.path)
    return
  }
  if (e.ctrlKey && !e.shiftKey && !e.altKey && k >= '1' && k <= '9' && !inInput) {
    e.preventDefault()
    const p = active()
    // Ctrl+9 = last tab; Ctrl+N beyond the tab count does nothing (switchTab ignores out-of-range indices)
    p.switchTab(k === '9' ? p.tabs.length - 1 : Number(k) - 1)
    p.focus()
    return
  }
  if (e.ctrlKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
    e.preventDefault()
    active().nextTab(e.key === 'PageDown' ? 1 : -1)
    return
  }
  if (e.ctrlKey && e.shiftKey && k === 't') {
    e.preventDefault()
    active().reopenClosedTab()
    return
  }
  if (e.ctrlKey && k === 'u' && !single) {
    e.preventDefault()
    swapPanes()
    return
  }
  if (e.ctrlKey && k === 't') {
    e.preventDefault()
    void active().openTab(HOME_PATH)
  } else if (e.ctrlKey && k === 'w') {
    e.preventDefault()
    active().closeTab(active().active)
  } else if (e.ctrlKey && e.key === 'Tab') {
    e.preventDefault()
    active().nextTab(e.shiftKey ? -1 : 1)
  } else if (e.ctrlKey && !e.shiftKey && k === 'h') {
    e.preventDefault()
    setShowHidden(!settings.showHidden)
  } else if (e.key === 'F1') {
    e.preventDefault()
    toggleHelp()
  } else if (e.key === 'Escape' && document.getElementById('help')!.classList.contains('open')) {
    toggleHelp(false)
  } else if (!inInput && ((e.ctrlKey && !e.shiftKey && (k === 'l' || k === 'f' || k === 'e')) || (e.altKey && k === 'd') || e.key === 'F4' || e.key === 'F3')) {
    // the list did not have focus (sidebar / header / dialog just closed): act on the active pane anyway
    e.preventDefault()
    if (k === 'l' || k === 'd' || e.key === 'F4') active().beginPathEdit()
    else active().focusFilter()
  } else if (inInput && (e.target as HTMLElement).closest('.pane')) {
    // a pane's address bar or search box: the keys that edit no text go to the pane, as in Explorer — Alt+← → ↑ and
    // Alt+Home move, F5 reads the folder again, Ctrl+Shift+1〜8 change the view, F3 / Ctrl+E / Alt+D / Ctrl+L / F4 go to
    // the other box (only the list took them: typing a filter, Alt+← did nothing)
    const p = panes.find((x) => x.root.contains(e.target as Node)) ?? active()
    const alt = e.altKey && !e.ctrlKey && !e.shiftKey
    const view = e.ctrlKey && e.shiftKey && !e.altKey && /^Digit[1-8]$/.test(e.code) ? viewForDigit(Number(e.code.slice(5))) : undefined
    if (alt && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'Home')) {
      e.preventDefault()
      p.endEditing()
      if (e.key === 'ArrowLeft') p.back()
      else if (e.key === 'ArrowRight') p.forward()
      else if (e.key === 'ArrowUp') p.up()
      else void p.navigate(homePath)
      p.focus()
    } else if (e.key === 'F5' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      void p.refreshOrSearch()
    } else if (view) {
      e.preventDefault()
      p.setView(view)
    } else if ((e.ctrlKey && !e.shiftKey && !e.altKey && (k === 'l' || k === 'f' || k === 'e')) || (alt && k === 'd') || e.key === 'F4' || e.key === 'F3') {
      e.preventDefault()
      if (k === 'l' || k === 'd' || e.key === 'F4') p.beginPathEdit()
      else p.focusFilter()
    }
  } else if (!inInput && !e.defaultPrevented && !isMenuOpen()) {
    // the keys that move or read again, wherever the keyboard is — the home page, the navigation pane, the preview, or
    // nowhere after a press on a part that takes none: the active pane takes them, as Explorer's do (they did nothing
    // there: found 2026-10-23)
    const p = active()
    const alt = e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey
    if (alt && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'Home')) {
      e.preventDefault()
      if (e.key === 'ArrowLeft') p.back()
      else if (e.key === 'ArrowRight') p.forward()
      else if (e.key === 'ArrowUp') p.up()
      else void p.navigate(homePath)
    } else if (e.key === 'F5' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      void p.refreshOrSearch()
    } else if (e.target === document.body && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // the keyboard nowhere: back to the list in use, and the keys that only move go on there (a Delete or an Enter
      // waits for the next press, with the list in front of the eyes)
      p.focus()
      const to = document.activeElement
      if (to && to !== document.body && /^(Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/.test(e.key)) {
        e.preventDefault()
        to.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, shiftKey: e.shiftKey, bubbles: true, cancelable: true }))
      }
    }
  }
})

let resizeRaf = 0
window.addEventListener('resize', () => {
  if (!resizeRaf) {
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0
      applyPreviewWidth()
      for (const p of panes) p.relayout()
    })
  }
  // a blurred picture scaled to the window is blurred for its size: made again once the size settles (started small
  // and maximized, it was blurred more than set)
  if (settings.bgImage && settings.bgBlur && (settings.bgFit === 'cover' || settings.bgFit === 'contain')) {
    if (bgResize) clearTimeout(bgResize)
    bgResize = setTimeout(() => {
      bgResize = null
      applyBackground()
    }, 400)
  }
})
let bgResize: ReturnType<typeof setTimeout> | null = null

// ---- title bar buttons ----
document.getElementById('btn-layout')!.addEventListener('click', () => setSingle(!single))
document.getElementById('btn-sync')!.addEventListener('click', () => setSyncNav(!settings.syncNav))
document.getElementById('btn-preview')!.addEventListener('click', () => setPreview(!preview.visible))
document.getElementById('btn-help')!.addEventListener('click', () => toggleHelp())
document.getElementById('btn-settings')!.addEventListener('click', () => void openSettings())
document.getElementById('help')!.addEventListener('click', (e) => {
  if (e.target === e.currentTarget) toggleHelp(false)
})
document.getElementById('btn-hidden')!.addEventListener('click', () => setShowHidden(!settings.showHidden))
// none of them is a place for the keyboard: a press leaves it where it was (the list). Focused, a button took the next
// Enter (the preview closed again), ↑↓ did nothing, and the help, closed, gave the keyboard back to its [?]
for (const b of document.querySelectorAll<HTMLElement>('.title-actions .tbtn')) b.addEventListener('mousedown', (e) => e.preventDefault())

// re-apply active title after navigation
const obs = new MutationObserver(() => updateTitle())
for (const p of panes) obs.observe(p.root.querySelector('.crumbs')!, { childList: true })

app.classList.add('ready')
void boot()
  .catch((err) => {
    // never leave a blank window: fall back to a clean two-pane layout
    console.error('[boot]', err)
    for (const i of [0, 1] as const) {
      if (!panes[i].tabs.length) {
        panes[i].tabs = [newTab(i === 0 ? homePath : 'C:\\')]
        panes[i].switchTab(0, null)
        void panes[i].load(panes[i].tab)
      }
    }
    updateTitle()
    booted = true // (what is done from here on is saved)
    // the paths handed in meanwhile, and from now on, go straight in: kept for a start that never ended, they piled up
    // and a folder opened from Windows did nothing for the rest of the session (R5)
    const later = launchLater ?? []
    launchLater = null
    for (const p of later) void openExternalPath(p)
  })
  .then(() => {
    setPressed(document.getElementById('btn-hidden')!, settings.showHidden)
    benchMark('em:boot')
  })
