import './userdata' // first: picks the profile folder before anything reads it (the rename from Explore Me)
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, screen, session, shell, systemPreferences } from 'electron'
import { readFileSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { resolveLang, setLang, t } from '@shared/i18n'
import { FEEDBACK_EMAIL, type FeedbackKind } from '@shared/app-info'
import { DEFAULT_SKIP_DIRS, DEFAULT_TUNING, mainTuning, sanitizeMainTuning, type MainTuning } from '@shared/tuning'
import { setTimeSlack } from '@shared/compare'
import { isRecycleBinName, TRASH_PATH } from '@shared/trash'
import { isMtpPath, normalizeMtpPath } from '@shared/mtp'
import type {
  ArchiveCreateRequest,
  DirListing,
  FolderPeek,
  IconRequest,
  NativeMenuRequest,
  NativeMenuResult,
  OpProgress,
  OpRequest,
  SearchRequest,
  StatInfo,
  ThumbRequest,
  UnlockResult
} from '@shared/types'
import {
  cloudStates,
  forgetDrives,
  isFixedDrive,
  listDir,
  listDirForPage,
  listDrives,
  listRaw,
  listSubdirs,
  peekDir,
  quickPlaces,
  recentFiles,
  typeNamesForExts,
  describeError
} from './listing'
import { A_DIRECTORY, A_HIDDEN, A_SYSTEM } from '@shared/rows'
import {
  cancelOp,
  cancelWritingJobs,
  checkConflicts,
  closeAllWatchers,
  explain,
  registerJob,
  releaseWatches,
  removePaths,
  renameBlocked,
  runOp,
  setArchiveStager,
  setPollInterval,
  setWatchForeground,
  setWatchHidden,
  trashPaths,
  unwatchDir,
  watchDir,
  writingJobs
} from './fsops'
import { liftSingle } from './filetools'
import { adoptBackground, BACKGROUND_EXTS, pruneBackgrounds } from './background'
import { setTaskbarWindow } from './taskbar'
import {
  archivePasswordNeeded,
  archiveSources,
  archiveStat,
  archiveSubdirs,
  cancelArchiveReads,
  clipFolder,
  dropAllTrees,
  dropTrees,
  hasActiveArchiveReads,
  listArchive,
  stageArchiveItems,
  sweepTemp,
  takeOutToOpen
} from './archivefs'
import { forgetAllPasswords, keepPassword, setPasswordIdle, stampOf } from './passwords'
import { ansiCodePage, codePageName, decoderLabel, loadCodePages } from './codepages'
import { createFromTemplate, emptyTrash, hashFile, newFileTypes, photoDates, photoDatesCancel, purgeTrash, restoreTrash, trashList } from './fileextras'
import { cancelSearch, everythingStatus, setSkipDirs, startSearch } from './search'
import { listDeadline, NetDownError, netCall, noteDrives, serverDown, serverOf, setNetLimits } from './netguard'
import { cancelThumbs, getIconDataUrl, getThumb } from './icons'
import * as shellhost from './shellhost'
import * as shellx from './shellx'
import * as inspect from './inspect'
import { loadWindowState, trackWindowState } from './winstate'
import { dirSize } from './dirsize'
import { checkZipPassword, createArchive, listZip, readZipParts, unzip, zipEntries, zipNeeds7z } from './archive'
import { archiveOptions, check7zPassword, entries7z, extract7z, list7z } from './sevenzip'
import { extractDestProblem, SEVEN_ZIP_EXTS } from '@shared/archives'
import { isShellFolder, isWinPath, misreadName, shellMisreads, system32 } from './winpaths'
import { folderArg, jumpCategories, keepRemoved, sanitizeJumpPlaces, withoutRemoved, type RemovedJump } from './jumpitems'
import { shellFolder } from './shellfolders'
import { unblockFiles } from './zone'
import { findDuplicates } from './dupes'
import { isDefaultFileManager, isWinE, repairDefaultFileManager, setDefaultFileManager, setWinE } from './defaultfm'
import { checkForUpdates, initUpdates, installUpdate, onUpdateStateChange, updateState } from './updater'
import { qaList, qaPin, qaUnpin, renameThroughShell, shellRename, watchQuickAccess } from './quickaccess'
import {
  checkMtpConflicts,
  deleteMtp,
  existsMtp,
  listMtpDir,
  listMtpDirForPage,
  listMtpSubdirs,
  mkdirMtp,
  openMtpInExplorer,
  openMtpProperties,
  peekMtpDir,
  readMtpHeadBytes,
  renameMtp,
  runMtpOp,
  statMtp,
  takeOutMtpToOpen
} from './mtpfs'
import { loginItemAllowed, loginItemOn, loginItemState, noteHiddenToTray, repairLoginItem, setLoginItem, showTray, startedInBackground, trayLanguageChanged, trayUpdateReady, type TrayActions } from './resident'

let win: BrowserWindow | null = null

/** Paths given on the command line (`explore-me C:\some\dir`) — this launch's, plus any second launch's that came
 *  in before the page was ready — handed over once when the renderer has booted; after that they go straight in. */
const launchQueue: string[] = []
let rendererBooted = false
/** Drive/device change arrived while renderer was not booted or window was hidden; flushed once ready/shown. */
let drivesPending = false
let driveTimer: NodeJS.Timeout | null = null
let driveFollowTimer: NodeJS.Timeout | null = null

function drivesSig(drives: Array<{ path: string; label: string; type?: number; kind?: string; ready?: boolean; locked?: boolean }>): string {
  return JSON.stringify(drives.map((d) => [d.path.toLowerCase(), d.label, d.type ?? 0, d.kind ?? 'drive', d.ready ?? true, !!d.locked]))
}

function sendDrivesChanged(): void {
  if (win && !win.isDestroyed() && rendererBooted && win.isVisible()) {
    drivesPending = false
    win.webContents.send('fs:drivesChanged')
  } else {
    drivesPending = true
  }
}

/**
 * Coalesce rapid WM_DEVICECHANGE / WPD / This PC shell notifications, clear cached drives, and notify the renderer.
 * When `followUp` is true (arrival / devnodes / WPD), re-check once 1.6 s later so slow-mounting USB drives or
 * smartphones switching from charging to MTP file transfer appear automatically even if not ready at 400 ms.
 */
function scheduleDrivesChanged(followUp = false): void {
  if (quitting) return
  if (driveTimer) clearTimeout(driveTimer)
  if (driveFollowTimer) {
    clearTimeout(driveFollowTimer)
    driveFollowTimer = null
  }
  driveTimer = setTimeout(() => {
    driveTimer = null
    if (quitting) return
    forgetDrives()
    sendDrivesChanged()
    if (!followUp) return
    const first = listDrives().then(drivesSig).catch(() => '')
    driveFollowTimer = setTimeout(() => {
      driveFollowTimer = null
      if (quitting) return
      void first.then(async (prev) => {
        if (quitting) return
        forgetDrives()
        const now = await listDrives().then(drivesSig).catch(() => '')
        if (!quitting && now && now !== prev) sendDrivesChanged()
      })
    }, 1600)
  }, 400)
}

function pathFromArgv(argv: string[], cwd: string): string | null {
  // dev: electron.exe <app dir> [args]; packaged: app.exe [args] — drop switches and the app dir itself
  const appDir = path.resolve(app.getAppPath()).toLowerCase()
  const rest = argv
    .slice(1)
    .filter((a) => !a.startsWith('-'))
    // the shell runs `"exe" "%1"`, and for a drive `"C:\"` the backslash escapes the closing quote: `C:"` arrives
    .map((a) => a.replace(/"+$/, ''))
    .map((a) => (/^[A-Za-z]:$/.test(a) ? a + '\\' : a))
    // the recycle bin by Windows' name for it (MacOS's Dock, another app, the Run box): its page — it was resolved as a
    // file of that name in the current folder
    .map((a) => (isRecycleBinName(a) ? TRASH_PATH : a))
    // `\\server` alone (its share list): path.resolve would read it as `\server` on the current drive
    .map((a) =>
      a === TRASH_PATH ? a : /^[\\/]{2}[^\\/?.][^\\/]*[\\/]?$/.test(a) ? '\\\\' + a.replace(/^[\\/]+|[\\/]+$/g, '') : path.resolve(cwd, a)
    )
    .filter((a) => a.toLowerCase() !== appDir)
  return rest[0] ?? null
}

// Windows 11 draws Mica behind the whole window; the renderer paints only the content surfaces, so the page
// stays transparent. Before 22H2 (no system backdrop API) a solid color stands in for it.
const HAS_MICA = process.platform === 'win32' && Number(os.release().split('.')[2] ?? 0) >= 22621
const THEME = {
  light: { symbol: '#1a1a1a', solid: '#f3f3f3' },
  dark: { symbol: '#ffffff', solid: '#202020' }
}
const TITLEBAR_H = 44

type ThemeMode = 'system' | 'light' | 'dark'

function paintChrome(): void {
  const colors = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light
  for (const w of allWindows()) {
    w.setBackgroundColor(HAS_MICA ? '#00000000' : colors.solid)
    w.setTitleBarOverlay({ color: '#00000000', symbolColor: colors.symbol, height: TITLEBAR_H })
  }
}

// Electron 33 dropped the frame's glass margins while the window was maximized (Mica came out black) and never put
// them back on restore, which left Mica black: the helper extends the frame again after a restore. If it can't, the
// page paints the Mica fallback color for the rest of the session. Electron 44 draws Mica while maximized (also when
// it starts maximized); whether it still loses it on restore is unchecked, so the refresh stays.
let micaLost = false
function refreshMica(): void {
  if (!HAS_MICA || micaLost || !win || win.isDestroyed()) return
  const hwnd = win.getNativeWindowHandle().readBigInt64LE(0).toString()
  shellhost.call('mica', { hwnd }).catch((err) => {
    console.error('[mica]', describeError(err))
    micaLost = true
    if (win && !win.isDestroyed()) win.webContents.send('win:mica', false)
  })
}

function applyTheme(mode: ThemeMode): void {
  // themeSource drives Mica's tint and the caption buttons, and the page's prefers-color-scheme with them
  nativeTheme.themeSource = mode
  paintChrome()
  // shell menus drawn by the helper follow the app theme
  shellhost.setMenuTheme(nativeTheme.shouldUseDarkColors)
  saveTheme(mode)
}

// The app's theme, kept here too: the window is made (and its Mica tinted) before the page can say which theme it
// wants — with Bipane dark on a light Windows, the empty window came up light and turned dark once the page loaded
const themeFile = (): string => path.join(app.getPath('userData'), 'theme.json')
function loadTheme(): ThemeMode {
  try {
    const m = JSON.parse(readFileSync(themeFile(), 'utf8')) as unknown
    return m === 'light' || m === 'dark' ? m : 'system'
  } catch {
    return 'system'
  }
}
let savedTheme: ThemeMode | null = null
function saveTheme(mode: ThemeMode): void {
  if (mode === savedTheme) return
  savedTheme = mode
  void fs.writeFile(themeFile(), JSON.stringify(mode), 'utf8').catch(() => undefined)
}

function createWindow(): void {
  const colors = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light
  const state = loadWindowState()
  win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 760,
    minHeight: 480,
    // an installed build shows its exe's icon; a development run would show Electron's
    ...(app.isPackaged ? {} : { icon: path.join(app.getAppPath(), 'build', 'icon.ico') }),
    backgroundColor: HAS_MICA ? '#00000000' : colors.solid,
    ...(HAS_MICA ? { backgroundMaterial: 'mica' as const } : {}),
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: colors.symbol, height: TITLEBAR_H },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // the page renders files from anywhere (PDF, video, images): keep Chromium's sandbox around it. The preload
      // only needs contextBridge / ipcRenderer / webUtils, which a sandboxed preload has.
      sandbox: true,
      spellcheck: false,
      plugins: true // Chromium's built-in PDF viewer for the preview pane
    }
  })
  setTaskbarWindow(win) // (copies and archives show their progress on its taskbar button: taskbar.ts)
  // maximize() shows a hidden window: started at sign-in, it waits for the first time the window is asked for; started
  // as usual, for the page to be drawn — maximized at once, an empty frame (Mica and the caption buttons) came up first
  // and the page faded in after it
  if (state.maximized) maximizeOnShow = true
  trackWindowState(win, () => maximizeOnShow)
  initUpdates()
  shellhost.setOwnerWindow(win.getNativeWindowHandle().readBigInt64LE(0).toString())
  win.once('ready-to-show', () => {
    if (!startedInBackground) showWindow()
  })
  // started at sign-in: hidden from the start — no watch handles (they would block renaming the folders above the tabs'
  // and ejecting their drives) and no polling, until the window is first shown
  if (startedInBackground) {
    setWatchHidden(true)
    setWatchForeground(false)
  }
  // 常駐: hidden, the lists are not polled (fsops.ts) and a change of the pins waits until the window is back
  win.on('hide', () => setWatchHidden(true))
  win.on('show', () => {
    shownOnce = true
    setWatchHidden(false)
    forgetDrives()
    if (drivesPending && win && !win.isDestroyed() && rendererBooted) {
      drivesPending = false
      win.webContents.send('fs:drivesChanged')
    }
    if (qaPending && win && !win.isDestroyed()) {
      qaPending = false
      win.webContents.send('qa:changed')
    }
  })
  // Windows is signing out or shutting down: the × must not keep the app hidden then
  win.on('session-end', () => (quitting = true))
  // The renderer owns every shortcut. Without this the default menu grabs Alt (menu bar), Ctrl+R (reload)
  // and friends before the page sees them; DevTools stays reachable on F12 while unpackaged.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) {
      win?.webContents.toggleDevTools()
      e.preventDefault()
    }
  })
  // safety net: never leave the user with an invisible window (started at sign-in, it is meant to be one; and one
  // hidden already with × (常駐) stays so — it brought such a window back 3 s after the start)
  setTimeout(() => {
    if (!startedInBackground && !shownOnce && win && !win.isDestroyed() && !win.isVisible()) showWindow()
  }, 3000)
  win.webContents.on('did-fail-load', (_e, code, desc, url) => console.error('[load failed]', code, desc, url))
  win.webContents.on('did-finish-load', () => console.log('[loaded]', win?.webContents.getURL()))
  // warnings and errors of the page reach the log (Electron 35+: the details are on the event object)
  win.webContents.on('console-message', (d) => {
    if (d.level === 'warning' || d.level === 'error') console.error(`[renderer] ${d.message} (${d.sourceId}:${d.lineNumber})`)
  })
  // the page crashed (or was killed): it is loaded again — the window stayed an empty frame for good, the × only hid it
  // (常駐) and the notification area's 新しいタブ went nowhere; 終了 was the only way out
  win.webContents.on('render-process-gone', (_e, d) => {
    console.error('[renderer gone]', d.reason)
    if (d.reason === 'clean-exit' || quitting || !win || win.isDestroyed()) return
    rendererBooted = false // (paths handed in meanwhile wait for it, as at the start)
    win.webContents.reload()
  })
  win.on('unmaximize', refreshMica)
  win.on('closed', () => {
    win = null
    // the settings window belongs to the main one: it would otherwise keep the app running on its own
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close()
  })
  // a USB stick, a card, a disc or a portable device (MTP/WPD) comes or goes: listen to DBT_DEVICEARRIVAL (0x8000),
  // DBT_DEVICEREMOVECOMPLETE (0x8004) and DBT_DEVNODES_CHANGED (0x0007), plus helper's WPD/This PC push notifications
  win.hookWindowMessage(0x219, (wParam) => {
    const ev = wParam.length >= 4 ? wParam.readUInt32LE(0) : 0
    if (ev !== 0x8000 && ev !== 0x8004 && ev !== 0x0007) return
    scheduleDrivesChanged(ev !== 0x8004)
  })
  // folder watches hold handles that block renaming / ejecting what they are under: only while in front (fsops.ts)
  win.on('focus', () => {
    setWatchForeground(true)
    forgetDrives()
  })
  win.on('blur', () => setWatchForeground(false))
  win.on('minimize', () => setWatchForeground(false))
  // The renderer is local UI only: never let it navigate away (e.g. a file dropped outside a drop zone)
  // and never open anything but web links.
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault()
  })
  // A frame of a preview (an HTML document, a PDF) is untrusted content: a link in it must not take the frame to
  // another page or a network share. The app's own page may still point its frames somewhere (that is how a preview
  // loads); only a frame navigating itself (or being navigated by another frame) is stopped.
  win.webContents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return
    const main = win?.webContents.mainFrame
    const by = details.initiator
    // Chromium's own PDF viewer moves a frame of its own to its own stream (chrome-extension://<the viewer>/<id>): stopped
    // here, the preview of every PDF stayed blank — since this guard came in 0.4.0 (B2, found 2026-10-07, the cause
    // 2026-10-09). The viewer within itself only: a link in the PDF still goes nowhere
    if (by && details.url.startsWith(PDF_VIEWER) && by.url.startsWith(PDF_VIEWER)) return
    if (!by || !main || by.processId !== main.processId || by.routingId !== main.routingId) details.preventDefault()
  })
  // nothing the app shows is a download (a link in a previewed document could offer one): no save dialogs
  win.webContents.session.on('will-download', (e) => e.preventDefault())
  win.on('close', (e) => {
    // 常駐: the × hides the window (a copy under way goes on); the app ends from the notification area's 終了
    if (resident && !quitting) {
      e.preventDefault()
      // a copy or an extraction under way: down to the taskbar, where its button shows how far it got — hidden, the
      // progress, the end and any failures went out of sight with the window
      if (writingJobs()) win?.minimize()
      else hideWindow()
      return
    }
    // quitting in the middle of a copy / an extraction leaves damaged files under their final names: ask first
    if (closeAnyway || !writingJobs()) return
    e.preventDefault()
    void confirmCloseDuringJobs()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    // web links go to the browser, mailto: to the mail app; nothing else (file:, custom schemes) is handed out
    if (/^(https?:\/\/|mailto:)/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // a reload (dev) loses the renderer's watch refcounts; start clean
  win.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame) return
    // the page about to load asks for the paths handed in meanwhile (app:launchPaths), as at the start: sent to the page
    // going away (a reload for a language switch), a folder opened from Windows and 新しいタブ were lost (R5)
    if (!details.isSameDocument) rendererBooted = false
    closeAllWatchers()
    // (and what it said it was doing: that page is gone)
    for (const off of pageBusy.values()) off()
    pageBusy.clear()
  })

  // (the dev server's page only while developing: an installed copy always shows its own files)
  if (process.env['ELECTRON_RENDERER_URL'] && !app.isPackaged) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

/** Set once the user chose to stop the file operations still running and close. */
let closeAnyway = false
/** 常駐 (設定 → 起動とウィンドウ, from the page): the × hides the window */
let resident = false
/** the app is really ending (the notification area's 終了, Windows signing out, an update): the × hides no more */
let quitting = false
/** the window has been on screen (started at sign-in, it has not until asked for) */
let shownOnce = false
/** started hidden from a maximized window: maximized when first shown */
let maximizeOnShow = false
/** the Quick Access pins changed while the window was hidden: the page hears of it when it is shown */
let qaPending = false

/** Bring the window up: from the notification area, a second launch, a folder opened from Windows. */
function showWindow(): void {
  if (!win || win.isDestroyed()) return
  if (maximizeOnShow) {
    maximizeOnShow = false
    win.maximize() // (shows it)
  } else if (win.isMinimized()) win.restore()
  else if (!win.isVisible()) win.show()
  win.focus()
}
/** 常駐: × hides the window instead of ending the app. The settings window, which belongs to it, closes. */
function hideWindow(): void {
  if (!win || win.isDestroyed()) return
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close()
  // the page stops what it plays and lets go of its file: × is "closed" — a song went on playing out of sight, and the
  // file stayed 使用中 for Explorer
  win.webContents.send('win:hiding')
  win.hide()
  noteHiddenToTray()
}
/** Hand a path to the page (a new tab), or keep it for the page's first launch paths while it is still starting. */
function openInPage(p: string): void {
  if (rendererBooted && win && !win.isDestroyed()) win.webContents.send('app:openPath', p)
  else launchQueue.push(p)
}
const trayActions: TrayActions = {
  open: () => showWindow(),
  newTab: () => {
    showWindow()
    openInPage('home:')
  },
  settings: () => {
    showWindow()
    openSettingsWindow('')
  },
  installUpdate: () => {
    if (writingJobs()) showWindow() // (asked about a copy under way in the window; else it came up and went at once)
    void installUpdateWhenIdle()
  },
  quit: () => {
    quitting = true
    if (writingJobs()) showWindow() // (asked about a copy under way in the window)
    app.quit()
  }
}
/** The page said whether it stays resident (at start-up, and on a change in the settings). */
function setResident(on: boolean): void {
  resident = on
  // started at sign-in: the icon is there from the start (the page says so a moment later)
  showTray(on || (startedInBackground && !shownOnce), trayActions)
  if (on) return
  // サインイン時に起動 goes with it: started hidden with no way back to the window, the app would only be using memory
  if (loginItemAllowed() && loginItemOn()) {
    try {
      setLoginItem(false)
    } catch (err) {
      console.error('[resident] login item', describeError(err))
    }
  }
  // started at sign-in by an entry no longer wanted (resident turned off meanwhile): nothing to show — end
  if (startedInBackground && !shownOnce) {
    quitting = true
    app.quit()
  }
}

/** page-side changes under way (fs:busy): id → unregister */
const pageBusy = new Map<string, () => void>()
let askingToClose = false
async function confirmCloseDuringJobs(): Promise<void> {
  if (askingToClose || !win || win.isDestroyed()) return
  askingToClose = true
  try {
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Bipane',
      message: t('ファイルの操作が終わっていません'),
      detail: t('閉じると、実行中の操作を中止します。書きかけのファイルは削除し、済んだ分は残ります。'),
      buttons: [t('終わるまで待つ'), t('中止して閉じる')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (r.response !== 1) {
      quitting = false // (the notification area's 終了 waits: the × hides the window again meanwhile)
      return
    }
    // each job removes what it was writing when it stops; give them the time to
    await cancelWritingJobs(15_000)
    closeAnyway = true
    win?.close()
  } finally {
    askingToClose = false
  }
}

/**
 * 再起動して更新: the installer is started first and ends this app's processes after a moment, whatever they are doing
 * — a copy or an extraction half-way was left behind half-written. Asked like closing is, and stopped cleanly first.
 */
async function installUpdateWhenIdle(): Promise<void> {
  if (writingJobs() && win && !win.isDestroyed()) {
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Bipane',
      message: t('ファイルの操作が終わっていません'),
      detail: t('更新すると、実行中の操作を中止します。書きかけのファイルは削除し、済んだ分は残ります。'),
      buttons: [t('終わるまで待つ'), t('中止して更新')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (r.response !== 1) return
    await cancelWritingJobs(15_000)
    closeAnyway = true
  }
  installUpdate()
}

// ---- 設定 window ----
// Its own window (Windows 11 Settings style: categories on the left). The preferences stay the main window's: it
// publishes snapshots here (prefsCache, forwarded to this window) and applies the changes this window sends.
let settingsWin: BrowserWindow | null = null
let prefsCache: unknown = null

const settingsBoundsFile = (): string => path.join(app.getPath('userData'), 'settings-window.json')
/** The settings window's last place, if it is still on a screen (a monitor taken away: centred again) */
function loadSettingsBounds(): Electron.Rectangle | null {
  try {
    const b = JSON.parse(readFileSync(settingsBoundsFile(), 'utf8')) as Partial<Electron.Rectangle>
    if (![b.x, b.y, b.width, b.height].every((v) => Number.isFinite(v))) return null
    const r = b as Electron.Rectangle
    const shown = screen.getAllDisplays().some((d) => {
      const a = d.workArea
      return Math.min(r.x + r.width, a.x + a.width) - Math.max(r.x, a.x) >= 100 && Math.min(r.y + r.height, a.y + a.height) - Math.max(r.y, a.y) >= 100
    })
    return shown ? { x: r.x, y: r.y, width: Math.max(640, r.width), height: Math.max(440, r.height) } : null
  } catch {
    return null
  }
}
function saveSettingsBounds(b: Electron.Rectangle): void {
  void fs.writeFile(settingsBoundsFile(), JSON.stringify(b), 'utf8').catch(() => undefined)
}

function openSettingsWindow(section: string): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore()
    settingsWin.focus()
    if (section) settingsWin.webContents.send('prefs:section', section)
    return
  }
  const colors = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light
  // where it was last (its size and place, kept: it came back at 940×680 in the middle every time); else centred over
  // the main window, kept on its display — and no bigger than it: 680 tall ran under the taskbar of a 1366×768 screen
  // at 125% (566 to use), and it cannot be maximized
  const saved = loadSettingsBounds()
  const over = saved ?? (win && !win.isDestroyed() ? win.getBounds() : screen.getPrimaryDisplay().workArea)
  const area = screen.getDisplayMatching(over).workArea
  const width = Math.min(saved?.width ?? 940, area.width - 24)
  const height = Math.min(saved?.height ?? 680, area.height - 24)
  const clamp = (v: number, lo: number, hi: number): number => Math.round(Math.max(lo, Math.min(v, hi)))
  const sw = new BrowserWindow({
    x: clamp(saved ? saved.x : over.x + (over.width - width) / 2, area.x, area.x + area.width - width),
    y: clamp(saved ? saved.y : over.y + (over.height - height) / 2, area.y, area.y + area.height - height),
    width,
    height,
    minWidth: 640,
    minHeight: 440,
    // no maximize: Electron 33 leaves Mica black after a restore (see refreshMica); a settings page needs no more room
    maximizable: false,
    fullscreenable: false,
    backgroundColor: HAS_MICA ? '#00000000' : colors.solid,
    ...(HAS_MICA ? { backgroundMaterial: 'mica' as const } : {}),
    ...(app.isPackaged ? {} : { icon: path.join(app.getAppPath(), 'build', 'icon.ico') }),
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: colors.symbol, height: TITLEBAR_H },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  settingsWin = sw
  sw.once('ready-to-show', () => sw.show())
  sw.on('close', () => {
    if (!sw.isMinimized()) saveSettingsBounds(sw.getBounds())
  })
  sw.on('closed', () => {
    if (settingsWin === sw) settingsWin = null
  })
  sw.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) {
      sw.webContents.toggleDevTools()
      e.preventDefault()
    }
  })
  sw.webContents.on('console-message', (d) => {
    if (d.level === 'warning' || d.level === 'error') console.error(`[settings] ${d.message} (${d.sourceId}:${d.lineNumber})`)
  })
  sw.webContents.on('will-navigate', (e, url) => {
    if (url !== sw.webContents.getURL()) e.preventDefault()
  })
  sw.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env['ELECTRON_RENDERER_URL'] && !app.isPackaged) {
    void sw.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/settings.html${section ? '#' + encodeURIComponent(section) : ''}`)
  } else {
    void sw.loadFile(path.join(__dirname, '../renderer/settings.html'), section ? { hash: section } : undefined)
  }
}

/** Every window of the app (the main one and the settings one), for what all of them follow (theme, accent). */
function allWindows(): BrowserWindow[] {
  return [win, settingsWin].filter((w): w is BrowserWindow => !!w && !w.isDestroyed())
}

/** the order of folder names in the tree and the breadcrumb's › menu */
const SUBDIR_ORDER = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' })

/**
 * Only the app's own page may drive the IPC: its top frame, loaded from the app's files (or the dev server).
 * Anything else that ends up in the window — the PDF viewer's frame, a page navigated to by mistake — gets
 * nothing, so content being previewed can never reach the file operations or "open".
 *
 * The page is compared as a file path: as URLs the two sides are escaped differently — Node's pathToFileURL writes
 * "[" as %5B (and ~ %) where Chromium leaves it — and an install folder such as "Apps [x64]" blocked every call (a
 * window that never got past 読み込み中…).
 */
const RENDERER_DIR = path.resolve(__dirname, '../renderer').toLowerCase() + path.sep
function trusted(e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const f = e.senderFrame
  if (!f || f.parent) return false
  const url = f.url.toLowerCase()
  const dev = process.env['ELECTRON_RENDERER_URL']
  // (the dev server's own origin: "http://localhost:5173" must not also let in "…:51730" or "…:5173.example")
  if (dev && !app.isPackaged && (url + '/').startsWith(dev.toLowerCase().replace(/\/*$/, '/'))) return true
  if (!url.startsWith('file:')) return false
  try {
    return path.resolve(fileURLToPath(f.url)).toLowerCase().startsWith(RENDERER_DIR)
  } catch {
    return false // not a local file URL (file://server/…)
  }
}
const ipc = {
  handle(channel: string, fn: (e: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown): void {
    ipcMain.handle(channel, (e, ...args) => {
      if (!trusted(e)) throw new Error(`blocked IPC from ${e.senderFrame?.url ?? '?'}`)
      return fn(e, ...args)
    })
  },
  on(channel: string, fn: (e: Electron.IpcMainEvent, ...args: any[]) => void): void {
    ipcMain.on(channel, (e, ...args) => {
      if (trusted(e)) fn(e, ...args)
    })
  }
}

function wrap<T extends unknown[], R>(fn: (...args: T) => Promise<R> | R) {
  return async (_e: Electron.IpcMainInvokeEvent, ...args: T): Promise<R> => {
    try {
      return await fn(...args)
    } catch (err) {
      throw new Error(describeError(err))
    }
  }
}

/** A folder's listing — or, when the path is not a folder, the folder inside an archive it names (書庫をフォルダーのように:
 *  only a failed listing looks for one, so ordinary folders pay nothing). A folder on a server goes through netguard:
 *  one that does not answer gets its "no answer" in time, not after a minute. `mode`: `'page'` sends rows + type names
 *  for the renderer; `'raw'` skips `typeNamesFor` and `Entry` allocation when the helper is up; `'entries'` returns full
 *  entries. */
async function listAny(p: string, mode: 'entries' | 'page' | 'raw' = 'entries'): Promise<DirListing> {
  if (isMtpPath(p)) return mode === 'page' ? listMtpDirForPage(p) : listMtpDir(p)
  let r: DirListing
  try {
    const fn = mode === 'page' ? listDirForPage : mode === 'raw' ? listRaw : listDir
    r = await netCall(p, () => fn(p), listDeadline(), (x) => (x.error && !x.denied ? x.errorCode || true : false))
  } catch (err) {
    if (err instanceof NetDownError) return { path: p, entries: [], error: err.message }
    throw err
  }
  if (!r.error || r.denied) return r
  // a server that just gave no answer: looking up the path for an archive would ask it again, and wait again (the
  // "no answer" came after more than a minute and a half)
  if (serverDown(p)) return r
  return (await listArchive(p).catch(() => null)) ?? r
}

function registerIpc(): void {
  // items inside an archive are taken out by the copy engine (fsops.ts) through archivefs.ts
  setArchiveStager({ which: archiveSources, stage: stageArchiveItems })
  // portable devices (WPD) and This PC shell notifications pushed by exploreme-shell
  shellhost.onNotify((name) => {
    if (name === 'drivesChanged') scheduleDrivesChanged(true)
  })
  // ---- fs ----
  ipc.handle('fs:list', wrap((p: string) => listAny(p, 'page')))
  ipc.handle(
    'fs:peek',
    wrap(async (p: string, max: number, showHidden: boolean): Promise<FolderPeek> => {
      const n = Math.max(0, Math.min(1000, Math.floor(Number(max) || 0)))
      if (isMtpPath(p)) return peekMtpDir(p, n, showHidden === true)
      try {
        return await netCall(p, () => peekDir(p, n, showHidden === true), listDeadline(), (x) => (x.error && !x.denied ? x.errorCode || true : false))
      } catch (err) {
        if (err instanceof NetDownError) return { path: p, entries: [], total: 0, error: err.message }
        throw err
      }
    })
  )
  ipc.handle(
    'fs:drives',
    wrap(async () => {
      const drives = await listDrives()
      noteDrives(drives) // (netguard: which letters are mapped network drives)
      return drives
    })
  )
  ipc.handle('fs:places', wrap(() => quickPlaces()))
  ipc.handle(
    'fs:subdirs',
    // (one collator for the sort: localeCompare with options made one per comparison — slow for WinSxS's 24,000)
    wrap(async (d: string, showHidden?: boolean) => {
      if (isMtpPath(d)) return (await listMtpSubdirs(d)).sort(SUBDIR_ORDER.compare)
      let names: string[]
      try {
        names = await netCall(d, () => listSubdirs(d, showHidden === true), listDeadline())
      } catch (err) {
        // a server that did not answer: looking for an archive up the path would ask it again, unguarded
        if (err instanceof NetDownError || serverDown(d)) throw err
        const inArchive = await archiveSubdirs(d).catch(() => null)
        if (!inArchive) throw err
        names = inArchive
      }
      return names.sort(SUBDIR_ORDER.compare)
    })
  )
  ipc.handle('fs:recentFiles', wrap((n: number) => recentFiles(n)))
  ipc.handle(
    'fs:exists',
    wrap(async (p: string) => {
      if (isMtpPath(p)) return existsMtp(p)
      try {
        await netCall(p, () => fs.access(p))
        return true
      } catch {
        return false
      }
    })
  )
  ipc.handle(
    'fs:stat',
    wrap(async (p: string): Promise<StatInfo | null> => {
      if (isMtpPath(p)) return statMtp(p)
      try {
        const st = await netCall(p, () => fs.stat(p))
        return { isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs, birthtime: st.birthtimeMs }
      } catch {
        return null
      }
    })
  )
  let listNamesCache: { key: string; at: number; items: Array<{ name: string; isDir: boolean; hidden: boolean }> } | null = null
  ipc.handle(
    'fs:listNames',
    wrap(async (dir: string) => {
      const key = typeof dir === 'string' ? dir.toLowerCase() : ''
      if (listNamesCache && listNamesCache.key === key && Date.now() - listNamesCache.at < 2000) return listNamesCache.items
      // the same listing as the panes (the helper's attributes): hidden follows the hidden attribute, and
      // protected OS files never show, as in the list
      const r = await listAny(dir, 'raw')
      if (r.error) throw new Error(r.error)
      const items: Array<{ name: string; isDir: boolean; hidden: boolean }> = []
      if (r.rows) {
        for (const row of r.rows) {
          const attr = row[1]
          const hidden = (attr & A_HIDDEN) !== 0
          if (hidden && (attr & A_SYSTEM) !== 0) continue
          items.push({ name: row[0], isDir: (attr & A_DIRECTORY) !== 0, hidden })
          if (items.length >= 3000) break
        }
      } else {
        for (const e of r.entries) {
          if (e.system) continue
          items.push({ name: e.name, isDir: e.isDir, hidden: e.hidden })
          if (items.length >= 3000) break
        }
      }
      listNamesCache = { key, at: Date.now(), items }
      return items
    })
  )
  ipc.handle(
    'fs:resolve',
    wrap(async (input: string, base: string, literal = false) => {
      let s = literal ? input : input.trim().replace(/^"|"$/g, '').replace(/\//g, '\\')
      if (!literal) {
        s = s.replace(/%([^%]+)%/g, (m, name: string) => {
          const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())
          return key ? (process.env[key] ?? m) : m
        })
        if (s === '~' || s.startsWith('~\\')) s = app.getPath('home') + s.slice(1)
        // shell:startup, shell:downloads… as Explorer's address bar takes them (they were "パスが見つかりません")
        const sh = shellFolder(
          s,
          (k) => {
            const key = Object.keys(process.env).find((x) => x.toLowerCase() === k.toLowerCase())
            return key ? (process.env[key] ?? '') : ''
          },
          (k) => app.getPath(k)
        )
        if (sh) s = sh
      }
      if (/^[A-Za-z]:$/.test(s)) s += '\\'
      // portable devices (mtp:\<deviceId>\...): absolute or relative to an MTP base folder
      if (isMtpPath(s) || (isMtpPath(base) && s && !/^[A-Za-z]:/.test(s) && !s.startsWith('\\\\'))) {
        const target = isMtpPath(s) ? normalizeMtpPath(s) : normalizeMtpPath(normalizeMtpPath(base) + '\\' + s.replace(/^\.\\/, ''))
        const st = await statMtp(target)
        return st ? { path: target, kind: st.isDir ? 'dir' : 'file' } : { path: target, kind: 'missing' }
      }
      // `\\server` alone lists its shares; path.resolve would read it as `\server` on the current drive
      const server = s.match(/^\\\\([^\\?.][^\\]*)\\?$/)
      if (server) {
        const root = '\\\\' + server[1]
        const l = await listAny(root)
        return { path: root, kind: !l.error ? 'dir' : l.denied ? 'denied' : 'missing' }
      }
      // relative to a server's share list: path.resolve does not know `\\server` alone (it gives C:\server\…)
      const baseServer = typeof base === 'string' ? base.match(/^\\\\([^\\?.][^\\]*)\\?$/) : null
      if (baseServer && s && !path.isAbsolute(s) && !/^[A-Za-z]:/.test(s)) {
        const rel = s.replace(/^\.(\\|$)/, '') // a "." segment only: ".." must stay ".." (it was cut to ".")
        if (!rel || rel.startsWith('..')) return { path: '\\\\' + baseServer[1], kind: 'dir' } // nothing above a server
        s = '\\\\' + baseServer[1] + '\\' + rel
      }
      const full = s ? path.resolve(base, s) : base
      try {
        const st = await netCall(full, () => fs.stat(full))
        // typed in another case (c:\windows\system32): the folder's own spelling, as Explorer shows it — it stayed as
        // typed in the tab, the crumbs and the recent folders. Only when it is the same path: a junction or a mapped
        // drive resolves to another one, and that stays as typed
        let shown = full
        if (!literal) {
          const real = await netCall(full, () => fs.realpath(full)).catch(() => full)
          if (real.toLowerCase() === full.toLowerCase()) shown = real
        }
        return { path: shown, kind: st.isDirectory() ? 'dir' : 'file' }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'EPERM' || code === 'EACCES') return { path: full, kind: 'denied' }
        // a server that does not answer: open the folder anyway, and its listing says so (not "path not found"), without
        // looking up the path for an archive (that would ask the server again, unguarded)
        if (err instanceof NetDownError || serverDown(full)) return { path: full, kind: 'dir' }
        // a folder or a file inside an archive (a.zip\docs)
        const inArchive = await archiveStat(full)
        return inArchive ? { path: full, kind: inArchive.isDir ? 'dir' : 'file', virt: true } : { path: full, kind: 'missing' }
      }
    })
  )
  ipc.handle(
    'fs:readHead',
    // (open, read and close as one call: on a server past its deadline the file is still closed when the open ends)
    wrap(async (p: string, maxBytes: number) => {
      if (isMtpPath(p)) {
        const { buf, truncated } = await readMtpHeadBytes(p, maxBytes)
        return { ...decodeText(buf, truncated), truncated }
      }
      return netCall(p, async () => {
            const fh = await fs.open(p, 'r')
            try {
              const want = Number.isFinite(maxBytes) ? maxBytes : 64 * 1024
              const buf = Buffer.alloc(Math.max(1, Math.min(want, 1024 * 1024)))
              const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
              const st = await fh.stat()
              const slice = buf.subarray(0, bytesRead)
              const truncated = st.size > bytesRead
              const decoded = decodeText(slice, truncated)
              return { ...decoded, truncated }
            } finally {
              await fh.close()
            }
          })
    })
  )
  // (on a server: in turn with the other calls there, as every call that touches a path — R4)
  ipc.handle('fs:mkdir', wrap((p: string) => (isMtpPath(p) ? mkdirMtp(p) : netCall(p, () => fs.mkdir(p)))))
  ipc.handle('fs:createFile', wrap((p: string) => (isMtpPath(p) ? Promise.reject(new Error(t('この場所では空のファイルを直接作成できません'))) : netCall(p, () => fs.writeFile(p, '', { flag: 'wx' })))))
  ipc.handle(
    'fs:rename',
    wrap(async (from: string, to: string) => {
      if (isMtpPath(from)) return renameMtp(from, to)
      if (await netCall(from, () => renameBlocked(from, to))) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      // a pane showing the inside of the folder holds a watch that would make Windows refuse the rename
      try {
        // クイック アクセスと共有: a pinned folder (or one with a pin inside) is renamed by the shell — only its own rename
        // takes the pin along, in its place. A path too long for it, or no helper: Node's (the page moves the pin then)
        // (not a name the shell reads as another: "x." would rename "x")
        if (!shellMisreads(from) && (await renameThroughShell(from))) {
          try {
            await releaseWatches([from], () => shellRename(from, to))
            return
          } catch (err) {
            const code = (err as { code?: string }).code
            if (!shellhost.isHostFailure(err) && code !== 'ELONG') throw err
          }
        }
        await releaseWatches([from], () => fs.rename(from, to))
      } catch (err) {
        // in use: say by what (Restart Manager), as Explorer's own message does
        throw new Error(await explain(err, from))
      }
    })
  )
  ipc.handle(
    'fs:trash',
    wrap(async (paths: string[]) => {
      if (paths.some(isMtpPath)) throw Object.assign(new Error(t('このドライブにはごみ箱がないため、ごみ箱には入りません。')), { code: 'ENOTSUP' })
      return trashPaths(paths)
    })
  )
  // (a fixed disk, asked of the volume itself; a network path or portable MTP device has no recycle bin)
  ipc.handle('fs:hasRecycleBin', wrap((p: string) => (typeof p === 'string' && !isMtpPath(p) && !serverOf(p) ? isFixedDrive(p) : false)))
  ipc.handle('fs:restoreTrash', wrap((items: Array<{ path: string; since: number; until?: number }>) => restoreTrash(items)))
  ipc.handle('fs:trashList', wrap((folder: string, max: number) => trashList(folder, max)))
  // (keys only — "", "/" or ".ext": nothing the helper is asked about is a path)
  ipc.handle(
    'fs:typeNames',
    wrap((keys: unknown) =>
      typeNamesForExts(new Set(Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string' && k.length <= 64 && !/[\\/:]/.test(k.slice(1))).slice(0, 2000) : []))
    )
  )
  ipc.handle('fs:purgeTrash', wrap((items: Array<{ path: string; since: number; until?: number }>) => purgeTrash(items)))
  ipc.handle('fs:emptyTrash', wrap(() => emptyTrash()))
  ipc.handle(
    'fs:remove',
    wrap(async (paths: string[]) => {
      const mtp = paths.filter(isMtpPath)
      const local = paths.filter((p) => !isMtpPath(p))
      if (mtp.length) await deleteMtp(mtp)
      if (local.length) await removePaths(local)
    })
  )
  ipc.handle(
    'fs:checkConflicts',
    wrap((s: string[], d: string) => (isMtpPath(d) || s.some(isMtpPath) ? checkMtpConflicts(s, d) : checkConflicts(s, d, archiveStat)))
  )
  ipc.handle(
    'fs:cloud',
    wrap(async (ps: string[]) => {
      const list = Array.isArray(ps) ? ps.filter((p) => typeof p === 'string') : []
      if (!list.some(isMtpPath)) return cloudStates(list)
      const localIdx: number[] = []
      const localPaths: string[] = []
      list.forEach((p, i) => {
        if (!isMtpPath(p)) {
          localIdx.push(i)
          localPaths.push(p)
        }
      })
      const out = list.map(() => 0 as const)
      if (!localPaths.length) return out
      const got = await cloudStates(localPaths)
      const res: number[] = [...out]
      localIdx.forEach((idx, k) => (res[idx] = got[k]))
      return res
    })
  )
  ipc.handle('fs:hash', wrap((req: { id: string; path: string }) => hashFile(req)))
  ipc.handle('fs:newFileTypes', () => newFileTypes())
  ipc.handle('fs:createFromTemplate', wrap((ext: string, p: string) => createFromTemplate(ext, p)))
  ipc.handle('fs:photoDates', wrap((ps: string[], key?: string) => photoDates(ps, key)))
  ipc.handle('fs:photoDatesCancel', wrap((keys: string[]) => photoDatesCancel(keys)))
  // 中身が同じファイルを探す (F6)
  ipc.handle('fs:findDuplicates', async (e, req: Record<string, unknown>) => {
    if (!req || !isWinPath(req['root']) || typeof req['id'] !== 'string') throw new Error(t('名前が正しくありません'))
    const minSize = typeof req['minSize'] === 'number' && Number.isFinite(req['minSize']) ? Math.max(1, req['minSize']) : 1
    try {
      return await findDuplicates(
        { id: req['id'].slice(0, 80), root: req['root'], recursive: req['recursive'] !== false, includeHidden: req['includeHidden'] === true, minSize },
        e.sender
      )
    } catch (err) {
      throw new Error(describeError(err))
    }
  })
  // ブロックの解除 (F5): full paths only, each on its own server's turn
  ipc.handle(
    'fs:unblock',
    wrap(async (paths: unknown) => {
      const raw = Array.isArray(paths) ? paths : []
      if (raw.some((p) => typeof p === 'string' && isMtpPath(p))) throw new Error(t('ポータブル デバイス上ではこの操作は使えません'))
      const list = raw.filter((p): p is string => isWinPath(p)).slice(0, 20_000)
      let unblocked = 0
      let failed = 0
      for (const p of list) {
        const r = await netCall(p, () => unblockFiles([p])).catch(() => ({ unblocked: 0, failed: 1 }))
        unblocked += r.unblocked
        failed += r.failed
      }
      return { unblocked, failed }
    })
  )
  ipc.handle('fs:run', (e, req: OpRequest) =>
    isMtpPath(req.destDir) || req.sources.some(isMtpPath) || req.targets?.some(isMtpPath) ? runMtpOp(req, e.sender) : runOp(req, e.sender)
  )
  ipc.handle('fs:cancel', wrap((id: string) => cancelOp(id)))
  // a change the page makes in several steps (renames through temporary names): counted as writing, so closing asks
  // first — closed half-way, items were left under their temporary ".__tmp_" names
  ipc.on('fs:busy', (_e, id: unknown, on: unknown) => {
    if (typeof id !== 'string' || !id) return
    pageBusy.get(id)?.()
    pageBusy.delete(id)
    if (on === true) pageBusy.set(id, registerJob('page:' + id, () => undefined, true))
  })
  ipc.handle('fs:dirSize', (e, req: { id: string; path: string; fresh?: boolean }) => {
    void dirSize(req, e.sender)
  })
  ipc.handle('fs:watch', (e, p: string) => watchDir(p, e.sender))
  ipc.handle('fs:unwatch', (_e, p: string) => unwatchDir(p))

  // ---- search ----
  ipc.handle('search:start', (e, req: SearchRequest) => {
    void startSearch(req, e.sender)
  })
  ipc.handle('search:cancel', (_e, id: string) => cancelSearch(id))
  ipc.handle('search:everything', () => everythingStatus())

  // ---- icons / thumbnails ----
  ipc.handle('icon:get', (_e, req: IconRequest) => getIconDataUrl(req))
  ipc.handle('thumb:get', (_e, req: ThumbRequest) => getThumb(req))
  ipc.handle('thumb:cancel', (_e, keys: string[]) => cancelThumbs(keys))

  // ---- what the preview asks about a file (inspect.ts) ----
  ipc.handle('inspect:details', (_e, req: { key: string; path: string }) => inspect.details(req))
  ipc.handle('inspect:image', (_e, req: { key: string; path: string; px: number; urgent?: boolean }) => inspect.image(req))
  ipc.handle('inspect:imageExts', () => inspect.imageExts())
  ipc.handle('inspect:exe', (_e, req: { key: string; path: string }) => inspect.exe(req))
  ipc.handle('inspect:certs', (_e, req: { key: string; path: string }) => inspect.certs(req))
  ipc.handle('inspect:shortcut', (_e, p: string) => inspect.shortcut(p))
  ipc.handle('inspect:bytes', wrap((p: string, n: number) => inspect.bytes(p, n)))

  // ---- shell ----
  // what starts something (a program, a window of Explorer, a terminal) takes a full path the page listed, never a URI
  // or a bare name (winpaths.ts isWinPath): ShellExecute would start whatever handles "ms-settings:" or "search-ms:"
  const fullPath = (p: unknown): string => {
    if (!isWinPath(p)) throw new Error(t('開けない場所です'))
    return p
  }
  ipc.handle(
    'shell:open',
    wrap(async (p: string) => (isMtpPath(p) ? shellx.openPath(await takeOutMtpToOpen(p)) : shellx.openPath(fullPath(p))))
  )
  ipc.handle(
    'shell:openInExplorer',
    wrap((p: string) => (isMtpPath(p) ? openMtpInExplorer(p) : shellx.openInExplorer(isShellFolder(p) ? p : fullPath(p))))
  )
  ipc.handle(
    'shell:share',
    wrap((ps: string[]) => {
      const list = Array.isArray(ps) ? ps.filter((p) => typeof p === 'string') : []
      if (list.some(isMtpPath)) throw new Error(t('ポータブル デバイス上ではこの操作は使えません'))
      return shellx.share(list)
    })
  )
  ipc.handle('shell:codeEditor', () => shellx.codeEditor())
  ipc.handle('shell:openInCode', wrap((p: string) => shellx.openInCode(fullPath(p))))
  ipc.handle(
    'shell:openWith',
    wrap(async (p: string) => (isMtpPath(p) ? shellx.openWith(await takeOutMtpToOpen(p)) : shellx.openWith(fullPath(p))))
  )
  ipc.handle('shell:canEject', wrap((root: string) => shellx.canEject(root)))
  ipc.handle('shell:eject', wrap((root: string) => shellx.eject(root)))
  ipc.handle('shell:rotateImage', wrap((p: unknown, cw: unknown) => shellx.rotateImage(p as string, cw === true)))
  ipc.handle('shell:convertImage', wrap((req: Record<string, unknown>) => shellx.convertImage(req ?? {})))
  ipc.handle(
    'shell:networkDrive',
    wrap((req: { action?: unknown; drive?: unknown }) => {
      const action = req?.action === 'map' || req?.action === 'disconnectDialog' || req?.action === 'disconnect' ? req.action : null
      if (!action) throw new Error('bad request')
      return shellx.networkDrive({ action, drive: typeof req.drive === 'string' ? req.drive : undefined })
    })
  )
  ipc.handle('shell:showInExplorer', wrap((p: string) => (isMtpPath(p) ? openMtpInExplorer(p) : shellx.showInExplorer(fullPath(p)))))
  ipc.handle(
    'shell:properties',
    wrap((ps: string[]) => {
      if (!Array.isArray(ps) || !ps.length) return
      if (ps.every(isMtpPath)) return openMtpProperties(ps)
      return shellx.showProperties(ps.map(fullPath))
    })
  )
  ipc.handle(
    'shell:openTerminal',
    wrap((d: string) => {
      if (isMtpPath(d)) throw new Error(t('ポータブル デバイスではターミナルを開けません'))
      return shellx.openTerminal(fullPath(d))
    })
  )
  ipc.handle('shell:copyFiles', wrap((paths: string[], cut: boolean) => shellx.copyFilesToClipboard(paths, cut)))
  ipc.handle('shell:readFiles', wrap(() => shellx.readFilesFromClipboard()))
  ipc.handle('shell:clearClipboard', wrap(() => shellx.clearClipboard()))
  // F1: a picture or text on the clipboard pasted as a file (the page names it; the file is new: 'wx')
  // (Electron 44's clipboard is the W3C one, asynchronous: Windows' bitmap formats come as image/png)
  ipc.handle('shell:clipKind', async () => {
    if (await clipboard.has('image/png').catch(() => false)) return 'image'
    return (await clipboard.readText().catch(() => '')) ? 'text' : null
  })
  ipc.handle(
    'shell:clipToFile',
    wrap(async (p: unknown, kind: unknown) => {
      if (!isWinPath(p) || misreadName(p)) throw new Error(t('名前が正しくありません'))
      let data: Buffer | null = null
      if (kind === 'image') {
        for (const item of await clipboard.read()) {
          if (!item.types.includes('image/png')) continue
          data = Buffer.from(await (await item.getType('image/png')).arrayBuffer())
          break
        }
        if (!data?.length) throw new Error(t('クリップボードに画像がありません'))
      } else {
        const text = await clipboard.readText()
        if (!text) throw new Error(t('クリップボードにテキストがありません'))
        // Windows' line ends, as Notepad writes them; UTF-8 (Notepad reads it as such without a BOM)
        data = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8')
      }
      const out = data
      await netCall(p, () => fs.writeFile(p, out, { flag: 'wx' }))
    })
  )
  ipc.handle('shell:copyText', wrap((t: string) => shellx.copyText(t)))
  ipc.handle('shell:readShortcut', wrap((p: string) => shellx.readShortcut(p)))
  ipc.handle('shell:nativeMenu', async (e, req: NativeMenuRequest): Promise<NativeMenuResult> => {
    if ((req.dir && isMtpPath(req.dir)) || req.paths?.some(isMtpPath)) return { error: t('ポータブル デバイスでは Windows のメニューを表示できません') }
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w || !shellhost.available()) return { unavailable: true }
    // client DIPs → physical screen pixels for TrackPopupMenuEx
    const b = w.getContentBounds()
    const pt = screen.dipToScreenPoint({ x: Math.round(b.x + req.x), y: Math.round(b.y + req.y) })
    const owner = w.getNativeWindowHandle().readBigInt64LE(0).toString()
    const args: Record<string, unknown> = { x: pt.x, y: pt.y, extended: !!req.extended, isDir: !!req.isDir, owner }
    if (req.dir) args['dir'] = req.dir
    else args['paths'] = req.paths ?? []
    try {
      // waits on the user: no timeout
      return await shellhost.call<NativeMenuResult>('menu', args, null)
    } catch (err) {
      // (ended under the menu, but not given up on: the next call starts it again)
      return shellhost.isHostFailure(err) ? { unavailable: true, retry: shellhost.available() } : { error: describeError(err) }
    }
  })
  ipc.on('shell:startDrag', async (e, paths: string[]) => {
    if (!Array.isArray(paths) || !paths.length || !paths.every((p) => typeof p === 'string' && isWinPath(p))) return
    // the shell's own drag first (the helper's dragOut): a drop on a folder of the same drive moves, as from Explorer.
    // Items of several folders (search results, the shelf), no helper: Electron's drag, which copies or links only
    if (shellhost.available() && new Set(paths.map((p) => path.win32.dirname(p).toLowerCase())).size === 1) {
      try {
        await shellhost.call('dragOut', { paths, owner: shellhost.ownerWindow() }, null)
        return
      } catch (err) {
        // (said in the log: the drag the user made did not happen, and the old one may come too late). EINVAL — items
        // the helper takes for several folders — is the old drag by design: its code, not its message, says so (the
        // message is the helper's words: every such fall back was logged — /xreview, 2026-10-21)
        if (!(err instanceof shellhost.HostError) || err.code !== 'EINVAL') console.error('dragOut:', (err as Error)?.message ?? err)
      }
    }
    let icon = nativeImage.createEmpty()
    try {
      icon = await app.getFileIcon(paths[0], { size: 'normal' })
    } catch {
      /* fallback below */
    }
    if (icon.isEmpty()) icon = nativeImage.createFromDataURL(BLANK_DRAG_ICON)
    e.sender.startDrag({ file: paths[0], files: paths, icon })
  })

  // ---- window ----
  ipc.on('win:minimize', () => win?.minimize())
  ipc.on('win:toggleMaximize', () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()))
  ipc.on('win:close', () => win?.close())
  ipc.on('win:setTheme', (_e, mode: ThemeMode) => applyTheme(mode))
  ipc.handle('win:systemDark', () => nativeTheme.shouldUseDarkColors)
  ipc.handle('win:hasMica', () => HAS_MICA && !micaLost)
  // Explorer's HideFileExt + ShowCompColor read together from one `reg.exe query` call (short TTL + in-flight share)
  let advCache: { at: number; hideExt: boolean; compColor: boolean } | null = null
  let advInFlight: Promise<{ hideExt: boolean; compColor: boolean }> | null = null
  const readExplorerAdvanced = (): Promise<{ hideExt: boolean; compColor: boolean }> => {
    if (advCache && Date.now() - advCache.at < 5000) return Promise.resolve({ hideExt: advCache.hideExt, compColor: advCache.compColor })
    if (advInFlight) return advInFlight
    const p = new Promise<{ hideExt: boolean; compColor: boolean }>((resolve) => {
      execFile(
        path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe'),
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'],
        { windowsHide: true, timeout: 3000 },
        (err, out) => {
          if (err) {
            resolve({ hideExt: true, compColor: true })
            return
          }
          const text = String(out)
          const hideMatch = /HideFileExt\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(text)
          const compMatch = /ShowCompColor\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(text)
          // missing value means Windows' default: hideExt=true, compColor=true
          const res = {
            hideExt: hideMatch ? parseInt(hideMatch[1], 16) !== 0 : true,
            compColor: compMatch ? parseInt(compMatch[1], 16) !== 0 : true
          }
          advCache = { at: Date.now(), ...res }
          resolve(res)
        }
      )
    }).finally(() => {
      if (advInFlight === p) advInFlight = null
    })
    advInFlight = p
    return p
  }
  ipc.handle('win:hideExtensions', async () => (await readExplorerAdvanced()).hideExt)
  ipc.handle('win:compColor', async () => (await readExplorerAdvanced()).compColor)
  // Explorer asks before sending items to the recycle bin (ごみ箱のプロパティ「削除の確認メッセージを表示する」): what
  // 設定 → 操作 follows by default. Not known (no helper): asks, the careful way
  ipc.handle('win:confirmRecycle', async () => {
    if (!shellhost.available()) return true
    try {
      return (await shellhost.call<boolean>('confirmRecycle', {}, 5000)) !== false
    } catch {
      return true
    }
  })
  // the user's Windows accent color (Settings → 個人用設定 → 色), as #rrggbb
  ipc.handle('win:accent', () => '#' + systemPreferences.getAccentColor().slice(0, 6))
  systemPreferences.on('accent-color-changed', (_e, c: string) => {
    for (const w of allWindows()) w.webContents.send('win:accent', '#' + c.slice(0, 6))
  })

  // ---- archive: zip in-process (yazl / yauzl), everything else through 7-Zip (sevenzip.ts) ----
  const isZip = (p: string): boolean => {
    const ext = path.extname(p).toLowerCase()
    if (ext !== '.zip' && !SEVEN_ZIP_EXTS.has(ext)) throw new Error(t('対応していない形式です'))
    return ext === '.zip'
  }
  ipc.handle('archive:create', (e, req: ArchiveCreateRequest) => {
    const ok =
      req &&
      typeof req.id === 'string' &&
      typeof req.out === 'string' &&
      Array.isArray(req.sources) &&
      req.sources.every((s) => typeof s === 'string') &&
      ['zip', '7z', 'tar', 'tgz'].includes(req.format)
    if (!ok) throw new Error(t('対応していない形式です'))
    if (isMtpPath(req.out) || req.sources.some(isMtpPath)) throw new Error(t('ポータブル デバイス上では書庫を作成できません'))
    void createArchive(
      {
        id: req.id,
        sources: req.sources,
        out: req.out,
        format: req.format,
        level: typeof req.level === 'number' ? Math.max(1, Math.min(9, Math.round(req.level))) : undefined,
        // (7z only: the others have no password here)
        password: req.format === '7z' && typeof req.password === 'string' && req.password ? req.password : undefined,
        encryptNames: req.encryptNames === true
      },
      e.sender
    )
  })
  // a password typed for an archive: checked against it, then kept in this process only (passwords.ts)
  ipc.handle(
    'archive:unlock',
    wrap(async (file: string, password: string): Promise<UnlockResult> => {
      if (typeof file !== 'string' || typeof password !== 'string' || !password) return { ok: false, wrong: true }
      // (an archive on a server: in turn with the other calls there — one that does not answer must not take the file
      // threads the whole app shares, R4)
      return netCall(file, () => unlockArchive(file, password), listDeadline())
    })
  )
  async function unlockArchive(file: string, password: string): Promise<UnlockResult> {
    const stamp = await stampOf(file)
    try {
      if (isZip(file) && !(await zipNeeds7z(file))) {
        const form = await checkZipPassword(file, password).catch(() => null)
        if (form === false) return { ok: false, wrong: true }
        if (form) {
          // (the byte form that opened it: extracting tries that one alone)
          keepPassword(file, stamp, password, form)
          return { ok: true }
        }
      }
      // (a zip yauzl cannot read, one with nothing it decrypts itself, every other format)
      if (!(await check7zPassword(file, password))) return { ok: false, wrong: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : describeError(err) }
    }
    keepPassword(file, stamp, password)
    return { ok: true }
  }
  ipc.handle(
    'archive:passwordNeeded',
    wrap((paths: string[]) => {
      const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []
      return list.length ? netCall(list[0], () => archivePasswordNeeded(list), listDeadline()) : null
    })
  )
  ipc.on('archive:setOptions', (_e, opts: { macCleanup?: unknown }) => {
    const mac = opts?.macCleanup !== false
    if (mac === archiveOptions.mac) return
    archiveOptions.mac = mac
    dropAllTrees()
  })
  ipc.handle('archive:list', wrap((z: string) => (isZip(z) ? listZip(z) : list7z(z))))
  ipc.handle('archive:unzip', (e, req: { id: string; zip: string; destDir: string; overwrite: boolean }) => {
    if (isMtpPath(req?.zip) || isMtpPath(req?.destDir)) throw new Error(t('ポータブル デバイス上では書庫を展開できません'))
    // the page names the folder ("<destination>\<archive's name>"): never one that is really another ("x\.." is the
    // folder above; "x." is "x")
    if (typeof req?.destDir !== 'string' || extractDestProblem(req.destDir)) throw new Error(t('展開先のフォルダー名に使えない名前です'))
    const zip = isZip(req.zip)
    // a zip compressed with a method yauzl does not read (Deflate64, BZip2, LZMA…) goes to 7-Zip. The job is there from
    // the start: 中止 (and the question on closing) while that is read — a big zip, one on a server — was dropped, and
    // the extraction ran on (R5). unzip / extract7z register the same id as they begin, in place of this one
    let stopped = false
    const unregister = registerJob(req.id, () => (stopped = true), true)
    void (zip ? netCall(req.zip, () => zipNeeds7z(req.zip), listDeadline()).catch(() => false) : Promise.resolve(true)).then((use7z) => {
      unregister()
      if (!stopped) return use7z ? extract7z(req, e.sender) : unzip(req, e.sender)
      if (!e.sender.isDestroyed()) e.sender.send('fs:progress', { id: req.id, done: 0, total: 0, current: '', finished: true, cancelled: true } satisfies OpProgress)
    })
  })
  // 書庫のスマート展開: the one item an archive put in its new folder, brought up beside it (fsops.ts)
  ipc.handle('archive:lift', wrap((folder: string) => netCall(folder, () => liftSingle(folder, releaseWatches))))
  // the preview's look inside: 7-Zip for its formats, yauzl for zip and the formats built on it (jar, apk, docx…)
  ipc.handle(
    'archive:entries',
    wrap(async (req: { id: string; path: string; max: number }) => {
      const state = { cancelled: false }
      let run: { cancel(): void } | null = null
      const off = registerJob(req.id, () => {
        state.cancelled = true
        run?.cancel()
      })
      try {
        const max = Math.max(1, Math.min(req.max, 5000))
        // (an archive on a server, in turn with the other calls there: R4)
        return await netCall(
          req.path,
          () => (SEVEN_ZIP_EXTS.has(path.extname(req.path).toLowerCase()) ? entries7z(req.path, max, (r) => (run = r)) : zipEntries(req.path, max, state)),
          listDeadline()
        )
      } finally {
        off()
      }
    })
  )
  ipc.handle('archive:readParts', wrap((p: string, names: string[], n: number) => netCall(p, () => readZipParts(p, names, n), listDeadline())))
  // 書庫をフォルダーのように: an item taken out to be opened (its real path comes back), a folder for Ctrl+C's
  ipc.handle('archive:openItem', wrap((p: string) => takeOutToOpen(p)))
  ipc.handle('archive:clipFolder', wrap(() => clipFolder()))

  // ---- クイック アクセス (quickaccess.ts) ----
  const aPath = (p: unknown): string => {
    if (typeof p !== 'string' || !p || p.length > 32_767) throw new Error('bad path')
    return p
  }
  ipc.handle('qa:list', wrap(() => qaList()))
  ipc.handle('qa:pin', wrap((p: unknown) => qaPin(aPath(p))))
  ipc.handle('qa:unpin', wrap((p: unknown) => qaUnpin(aPath(p))))
  ipc.on('qa:watch', (_e, on: unknown) =>
    watchQuickAccess(on === true, () => {
      if (!win || win.isDestroyed()) return
      if (!win.isVisible()) qaPending = true
      else win.webContents.send('qa:changed')
    })
  )

  // ---- app ----
  let repaired = false
  ipc.on('app:setLang', (_e, lang: unknown) => {
    if (lang === 'ja' || lang === 'en') setLang(lang)
    trayLanguageChanged()
    // the default-file-manager check writes a label Windows shows: in the language the app uses, so after this
    if (!repaired) {
      repaired = true
      void repairDefaultFileManager().catch((err) => console.error('[defaultfm]', describeError(err)))
      repairLoginItem().catch((err) => console.error('[login]', describeError(err)))
    }
  })
  ipc.handle('app:launchPaths', () => {
    rendererBooted = true
    if (drivesPending && win && !win.isDestroyed()) {
      drivesPending = false
      setImmediate(() => {
        if (win && !win.isDestroyed()) win.webContents.send('fs:drivesChanged')
      })
    }
    return launchQueue.splice(0)
  })
  // (given up on before the page could hear it — the exe missing at the start: it asks)
  ipc.handle('app:helperDown', () => !shellhost.available())
  shellhost.onGiveUp(() => {
    if (win && !win.isDestroyed()) win.webContents.send('app:helperDown')
  })
  ipc.handle('app:version', () => app.getVersion())
  ipc.handle('app:isDefaultFileManager', () => isDefaultFileManager().catch(() => false))
  ipc.handle('app:setDefaultFileManager', wrap((on: boolean) => setDefaultFileManager(on === true)))
  ipc.handle('app:isWinE', () => isWinE().catch(() => false))
  ipc.handle('app:setWinE', wrap((on: boolean) => setWinE(on === true)))
  ipc.on('app:setResident', (_e, on: unknown) => setResident(on === true))
  ipc.handle('app:loginItem', async () => ({ ...(await loginItemState()), allowed: loginItemAllowed() }))
  ipc.handle('app:setLoginItem', wrap((on: boolean) => setLoginItem(on === true)))
  ipc.handle('app:updateState', () => updateState())
  ipc.handle('app:checkForUpdates', () => checkForUpdates())
  ipc.on('app:installUpdate', () => void installUpdateWhenIdle())
  ipc.handle(
    'app:composeFeedback',
    wrap(async (req: { kind?: unknown; text?: unknown; includeInfo?: unknown }) => {
      const kind: FeedbackKind = req.kind === 'bug' || req.kind === 'idea' ? req.kind : 'other'
      const subject = `[Bipane] ${t(kind === 'bug' ? '不具合の報告' : kind === 'idea' ? '要望' : 'その他のフィードバック')}`
      // a mailto: travels through the shell as one command line: keep the text well under its limits
      let text = typeof req.text === 'string' ? req.text.slice(0, 1500) : ''
      if (req.includeInfo !== false) {
        const info = [
          `Bipane ${app.getVersion()}${app.isPackaged ? '' : ' (dev)'}`,
          `Windows ${os.release()} ${process.arch}`,
          `Electron ${process.versions.electron}`,
          `${t('言語')}: ${app.getPreferredSystemLanguages()[0] ?? app.getLocale()}`
        ].join('\n')
        text += `\n\n---\n${info}`
      }
      const url = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`
      await shell.openExternal(url)
    })
  )

  // ---- 設定 window relay (see openSettingsWindow) ----
  const fromMain = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean => !!win && !win.isDestroyed() && e.sender === win.webContents
  const fromSettings = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
    !!settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents
  // 高度な設定: the main window's numbers for this process (checked again), kept for the next start (the helper's worker
  // count is read when it starts)
  ipc.on('app:setTuning', (e, raw: unknown) => {
    if (!fromMain(e)) return
    const tuning = sanitizeMainTuning(raw)
    applyMainTuning(tuning)
    void saveTuning(tuning)
  })
  // the taskbar's jump list (E3): the pinned and the recent folders. Windows keeps one list per AppUserModelId, which
  // a test instance shares with the user's copy: one with a profile of its own leaves the list alone
  let jumpJson = ''
  // the folders taken off the list (「この一覧から削除」), kept in the profile: Windows names them only once (keepRemoved)
  const removedFile = path.join(app.getPath('userData'), 'jumplist-removed.json')
  let keptOff: RemovedJump[] | null = null
  ipc.on('app:setJumpList', (e, raw: unknown) => {
    if (!fromMain(e) || app.commandLine.hasSwitch('user-data-dir')) return
    const launch = { program: process.execPath, baseArgs: app.isPackaged ? [] : [`"${app.getAppPath()}"`], iconPath: system32('shell32.dll'), iconIndex: 3 }
    let fresh: string[] = []
    let max = 0
    try {
      const s = app.getJumpListSettings()
      fresh = s.removedItems.map((x) => x.args ?? '').filter(Boolean)
      max = s.minItems
    } catch {
      /* not known: the list as it is */
    }
    if (keptOff === null) {
      try {
        const saved = JSON.parse(readFileSync(removedFile, 'utf8')) as unknown
        keptOff = Array.isArray(saved) ? saved.filter((r): r is RemovedJump => typeof r?.arg === 'string' && typeof r?.otherFirst === 'boolean') : []
      } catch {
        keptOff = []
      }
    }
    const asked = sanitizeJumpPlaces(raw)
    const firstArg = asked.recent.length ? [...launch.baseArgs, folderArg(asked.recent[0])].join(' ') : null
    const next = keepRemoved(keptOff, fresh, firstArg)
    if (JSON.stringify(next) !== JSON.stringify(keptOff)) {
      keptOff = next
      void fs.writeFile(removedFile, JSON.stringify(next)).catch(() => undefined)
    }
    const places = withoutRemoved(asked, next.map((r) => r.arg), max, launch)
    const json = JSON.stringify(places)
    if (json === jumpJson) return
    jumpJson = json
    const cats = jumpCategories(places, launch, { pinned: t('ピン留め'), recent: t('最近のフォルダー') })
    try {
      const r = app.setJumpList(cats.length ? cats : null)
      // (Windows' 「最近開いた項目を…ジャンプ リストに表示する」 off refuses custom lists: nothing to do about it)
      if (r !== 'ok') console.log('[jumplist]', r)
    } catch (err) {
      console.error('[jumplist]', describeError(err))
    }
  })
  // 設定の書き出し / 読み込み (the settings window): the file dialogs here, the contents checked by the page
  ipc.handle(
    'prefs:exportFile',
    wrap(async (json: unknown) => {
      if (typeof json !== 'string' || json.length > 1024 * 1024) throw new Error(t('設定を書き出せませんでした'))
      const owner = settingsWin && !settingsWin.isDestroyed() ? settingsWin : win
      const opts: Electron.SaveDialogOptions = {
        defaultPath: path.join(app.getPath('documents'), 'Bipane-settings.json'),
        filters: [{ name: t('設定ファイル'), extensions: ['json'] }]
      }
      const r = owner ? await dialog.showSaveDialog(owner, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return null
      await netCall(r.filePath, () => fs.writeFile(r.filePath!, json, 'utf8'))
      return r.filePath
    })
  )
  ipc.handle(
    'prefs:importFile',
    wrap(async () => {
      const owner = settingsWin && !settingsWin.isDestroyed() ? settingsWin : win
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        defaultPath: app.getPath('documents'),
        filters: [{ name: t('設定ファイル'), extensions: ['json'] }]
      }
      const r = owner ? await dialog.showOpenDialog(owner, opts) : await dialog.showOpenDialog(opts)
      const p = r.canceled ? null : (r.filePaths[0] ?? null)
      if (!p) return null
      return netCall(p, async () => {
        const st = await fs.stat(p)
        if (st.size > 1024 * 1024) throw new Error(t('設定ファイルが大きすぎます'))
        return fs.readFile(p, 'utf8')
      })
    })
  )
  /** Changes passed on to the main window and not yet seen in what it publishes: a page that was reloading when one
   *  came (a language switch) never got it, and its first publish put the old value back in the settings window. */
  let unconfirmed: Record<string, unknown> = {}
  ipc.on('prefs:publish', (e, prefs: unknown) => {
    if (!fromMain(e)) return
    const was = (prefsCache as { bgImage?: unknown } | null)?.bgImage
    prefsCache = prefs
    const now = (prefs && typeof prefs === 'object' ? prefs : {}) as Record<string, unknown>
    // 背景の画像 changed (another picked, or none): the copies it no longer uses go
    if (was !== undefined && now['bgImage'] !== was) void pruneBackgrounds(typeof now['bgImage'] === 'string' && now['bgImage'] ? now['bgImage'] : null)
    const lost: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(unconfirmed)) if (JSON.stringify(now[k]) !== JSON.stringify(v)) lost[k] = v
    unconfirmed = {}
    if (Object.keys(lost).length && win && !win.isDestroyed()) {
      // once more (it publishes again when applied); the stale state is not shown meanwhile
      win.webContents.send('prefs:apply', lost)
      return
    }
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('prefs:state', prefs)
  })
  ipc.handle('prefs:get', () => prefsCache)
  ipc.on('prefs:set', (e, patch: unknown) => {
    if (!fromSettings(e) || !win || win.isDestroyed()) return
    if (patch && typeof patch === 'object') Object.assign(unconfirmed, patch)
    win.webContents.send('prefs:apply', patch)
  })
  ipc.on('prefs:openWindow', (_e, section: unknown) => openSettingsWindow(typeof section === 'string' ? section.slice(0, 40) : ''))
  ipc.handle('prefs:pickFolder', async (e) => {
    const owner = BrowserWindow.fromWebContents(e.sender)
    // start where the setting points (Electron 43+ would otherwise open Downloads)
    const current = (prefsCache as { startupFolder?: unknown } | null)?.startupFolder
    // asynchronously and briefly: a folder on a server that does not answer must not hold up every window (through
    // netCall: not asked again while that server is left alone — each 参照… held a thread: R5)
    const there =
      typeof current === 'string' && current
        ? await Promise.race([
            netCall(current, () => fs.stat(current)).then(
              (s) => s.isDirectory(),
              () => false
            ),
            new Promise<boolean>((r) => setTimeout(() => r(false), 1500))
          ])
        : false
    const defaultPath = there ? (current as string) : app.getPath('home')
    const opts: Electron.OpenDialogOptions = { properties: ['openDirectory'], defaultPath }
    const r = owner ? await dialog.showOpenDialog(owner, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  // 背景の画像: Windows' file picker, and the picture copied into the profile (background.ts)
  ipc.handle('prefs:pickBackground', async (e) => {
    const owner = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      defaultPath: app.getPath('pictures'),
      filters: [{ name: t('画像'), extensions: BACKGROUND_EXTS }]
    }
    const r = owner ? await dialog.showOpenDialog(owner, opts) : await dialog.showOpenDialog(opts)
    const src = r.canceled ? null : (r.filePaths[0] ?? null)
    if (!src) return null
    try {
      return await netCall(src, () => adoptBackground(src))
    } catch (err) {
      throw new Error(describeError(err))
    }
  })
  nativeTheme.on('updated', () => {
    paintChrome() // caption-button glyphs follow a system theme switch
    // (the helper's menus too: set to the app's dark or light, they do not follow Windows by themselves — R5)
    shellhost.setMenuTheme(nativeTheme.shouldUseDarkColors)
    for (const w of allWindows()) w.webContents.send('win:systemTheme', nativeTheme.shouldUseDarkColors)
  })
}

/** Chromium's built-in PDF viewer (its extension's origin) */
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'

// ---- 高度な設定: this process's share ----
const tuningFile = (): string => path.join(app.getPath('userData'), 'tuning.json')
/** A development run may keep archive passwords for a few seconds to test their expiry (never an installed copy: B4) */
const devPasswordIdle = !app.isPackaged ? Number(process.env['EXPLOREME_PASSWORD_IDLE_MS']) || 0 : 0

function applyMainTuning(k: MainTuning): void {
  setSkipDirs(k.skipDirs)
  setNetLimits({ listMs: k.netListMs, itemMs: k.netItemMs, downMs: k.netDownMs })
  setPollInterval(k.pollMs)
  setTimeSlack(k.mtimeSlackMs)
  setPasswordIdle(devPasswordIdle || k.passwordIdleMs)
  shellhost.setThumbWorkers(k.thumbWorkers)
}
/** What was saved last time (the defaults on a first run, or a file that does not read) */
function loadTuning(): MainTuning {
  try {
    return sanitizeMainTuning(JSON.parse(readFileSync(tuningFile(), 'utf8')))
  } catch {
    return mainTuning(DEFAULT_TUNING, [...DEFAULT_SKIP_DIRS])
  }
}
let savedTuning = ''
async function saveTuning(k: MainTuning): Promise<void> {
  const json = JSON.stringify(k)
  if (json === savedTuning) return
  savedTuning = json
  await fs.writeFile(tuningFile(), json, 'utf8').catch(() => undefined)
}

/** Windows' ANSI code page for the system locale (what Notepad reads a file without UTF-8 in as): codepages.ts reads it
 *  from Windows — the system locale's, which the display language and the regional format need not be. */
function legacyCodePage(): { label: string; name: string } {
  const cp = ansiCodePage()
  const label = decoderLabel(cp)
  return label ? { label, name: codePageName(cp) } : { label: 'windows-1252', name: 'Windows-1252' }
}

/** Text preview decoding: UTF-8 / UTF-16 by BOM, strict UTF-8, then the system's legacy code page. */
function decodeText(buf: Buffer, truncated: boolean): { text: string; binary: boolean; encoding: string } {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    const even = buf.subarray(2, 2 + Math.floor((buf.length - 2) / 2) * 2)
    return { text: even.toString('utf16le'), binary: false, encoding: 'UTF-16 LE' }
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const even = buf.subarray(2, 2 + Math.floor((buf.length - 2) / 2) * 2)
    return { text: even.swap16().toString('utf16le'), binary: false, encoding: 'UTF-16 BE' }
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), binary: false, encoding: 'UTF-8' }
  }
  // crude binary sniff: NUL bytes in the first chunk
  if (buf.subarray(0, 4096).includes(0)) return { text: '', binary: true, encoding: '' }
  // a truncated read may end mid-character: drop up to 3 trailing continuation bytes
  let body = buf
  if (truncated) {
    let cut = buf.length
    for (let i = 1; i <= 3 && cut - i >= 0; i++) {
      const b = buf[cut - i]
      if ((b & 0xc0) === 0x80) continue
      if (b >= 0xc0) cut -= i // lead byte of an incomplete sequence
      break
    }
    body = buf.subarray(0, cut)
  }
  let decoded: { text: string; encoding: string }
  try {
    decoded = { text: new TextDecoder('utf-8', { fatal: true }).decode(body), encoding: 'UTF-8' }
  } catch {
    // not UTF-8: the code page this Windows uses for old files (Shift_JIS here, Windows-1252 on an English system…).
    // A legacy decoder never fails (bad bytes become U+FFFD): any binary without a NUL up front would pass as text
    const cp = legacyCodePage()
    decoded = { text: new TextDecoder(cp.label).decode(buf), encoding: cp.name }
  }
  if (garbled(decoded.text)) return { text: '', binary: true, encoding: '' }
  return { ...decoded, binary: false }
}

/** Text that is really binary: replacement characters or control codes (other than tab, line breaks, form feed,
 *  escape) in more than 1 of every 100 of its first 8,000 characters. */
function garbled(text: string): boolean {
  const n = Math.min(text.length, 8000)
  let bad = 0
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i)
    if (c === 0xfffd || (c < 0x20 && c !== 9 && c !== 10 && c !== 13 && c !== 12 && c !== 11 && c !== 27) || c === 0x7f) bad++
  }
  return n > 0 && bad > n / 100
}

// 1x1 transparent PNG (startDrag requires a non-empty icon)
const BLANK_DRAG_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

// last-resort logging: a throw in a fire-and-forget handler must not take the app down silently
process.on('uncaughtException', (err) => console.error('[main uncaught]', err))
process.on('unhandledRejection', (err) => console.error('[main unhandled rejection]', err))

// One process: a second launch hands its path to the running window instead of opening another
const primary = app.requestSingleInstanceLock()
if (!primary) {
  // (Electron still fires 'ready' after an early quit: nothing below may start a window or the helper then)
  app.quit()
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    // the sign-in start of a copy already running: nothing to show
    if (argv.includes('--background')) return
    // Win+E (defaultfm.ts): no folder, a new tab on the home page — as it opens a new window in Explorer
    const p = pathFromArgv(argv, cwd) ?? (argv.includes('--new-tab') ? 'home:' : null)
    // (hidden in the notification area too: 常駐)
    showWindow()
    if (!p) return
    // still starting up: the page picks it up with its own launch path(s) once it has booted
    openInPage(p)
  })
}
{
  const p = pathFromArgv(process.argv, process.cwd())
  if (p) launchQueue.push(p)
}
app.setAppUserModelId('dev.terua.exploreme')

// Every page the app ever hosts — its two windows, and the PDF viewer's own (a guest inside the preview's frame) —
// opens no window of its own: a web link goes to the browser, a mail link to the mail app, nothing else anywhere
// (the windows set the same again for themselves). No <webview> either: the app uses none.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-attach-webview', (e) => e.preventDefault())
  // a text box right-clicked (the address bar, the search box, a name being edited, a dialog's field): cut / copy /
  // paste as in any Windows box — nothing came up (the page's own menus are for files; a box's right click reaches
  // here only when no page handler took it)
  wc.on('context-menu', (_e, params) => {
    // text selected in a preview or a dialog: コピー (the only way was Ctrl+C)
    if (!params.isEditable && params.selectionText.trim()) {
      Menu.buildFromTemplate([{ label: t('コピー'), role: 'copy' }]).popup({ window: BrowserWindow.fromWebContents(wc) ?? undefined })
      return
    }
    if (!params.isEditable) return
    const f = params.editFlags
    Menu.buildFromTemplate([
      { label: t('元に戻す'), role: 'undo', enabled: f.canUndo },
      { label: t('やり直す'), role: 'redo', enabled: f.canRedo },
      { type: 'separator' },
      { label: t('切り取り'), role: 'cut', enabled: f.canCut },
      { label: t('コピー'), role: 'copy', enabled: f.canCopy },
      { label: t('貼り付け'), role: 'paste', enabled: f.canPaste },
      { label: t('削除'), role: 'delete', enabled: f.canDelete },
      { type: 'separator' },
      { label: t('すべて選択'), role: 'selectAll', enabled: f.canSelectAll }
    ]).popup({ window: BrowserWindow.fromWebContents(wc) ?? undefined })
  })
})

/**
 * What a page may be granted. Nothing the app shows needs a browser permission — no camera, microphone, location,
 * notifications, clipboard reading, external protocols ("openExternal": a link to ms-settings: or search-ms: in a
 * previewed document's frame). A video's own full-screen button is the one exception, for the app's own windows.
 * Only the requests are answered: the checks (navigator.permissions.query and the like) grant nothing by themselves.
 */
function permissionGranted(wc: Electron.WebContents | null, permission: string): boolean {
  return permission === 'fullscreen' && !!wc && allWindows().some((w) => w.webContents === wc)
}

app.whenReady().then(() => {
  if (!primary) return
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permissionGranted(wc, permission)))
  // until the page says which language it chose (Settings may fix one), follow Windows' display language
  setLang(resolveLang('auto', app.getPreferredSystemLanguages()[0] ?? app.getLocale()))
  // the theme the page chose last time: the window and its Mica are made in it
  nativeTheme.themeSource = savedTheme = loadTheme()
  Menu.setApplicationMenu(null)
  // the system locale's code pages (a zip's names, a text file without UTF-8): read before the first listing needs them
  void loadCodePages()
  // 高度な設定 as last saved (the helper's worker count must be known before it starts; the page sends the rest again)
  applyMainTuning(loadTuning())
  shellhost.warmUp() // the first listing should not pay for starting the helper
  // a dialog of the helper (Open with, the recycle bin's warning) disables the window while it is up; if the helper
  // dies meanwhile nothing would enable it again
  shellhost.onExit((hadModal) => {
    if (hadModal && win && !win.isDestroyed()) win.setEnabled(true)
  })
  registerIpc()
  // a downloaded update: the notification area's menu offers it (the window may be hidden: 常駐)
  onUpdateStateChange((s) => trayUpdateReady(s.status === 'ready' ? (s.version ?? null) : null))
  createWindow()
  // started at sign-in: the icon is up before the page has said anything (it may take a moment)
  if (startedInBackground) showTray(true, trayActions)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  // what earlier runs took out of archives (to open, to copy) and did not get to remove
  setTimeout(() => void sweepTemp(), 10_000)
})

app.on('window-all-closed', () => app.quit())
// (app.quit() from anywhere — an update, the notification area — closes the window for real)
app.on('before-quit', () => (quitting = true))
// Unified 3-state quit orchestrator: coordinates both shell helper shutdown and active archive reads before
// removing cached temp trees / passwords and re-issuing app.quit() (keeping updater.ts's will-quit intact).
let quitPhase: 'idle' | 'draining' | 'done' = 'idle'
const finishQuitCleanup = (): void => {
  if (driveTimer) {
    clearTimeout(driveTimer)
    driveTimer = null
  }
  if (driveFollowTimer) {
    clearTimeout(driveFollowTimer)
    driveFollowTimer = null
  }
  dropTrees()
  forgetAllPasswords()
}
app.on('will-quit', (e) => {
  if (quitPhase === 'done') return
  if (quitPhase === 'draining') {
    e.preventDefault()
    return
  }
  if (shellhost.needsHelperShutdown() || hasActiveArchiveReads()) {
    quitPhase = 'draining'
    e.preventDefault()
    void Promise.allSettled([shellhost.shutdownHelper(300), cancelArchiveReads(2500)]).finally(() => {
      finishQuitCleanup()
      quitPhase = 'done'
      app.quit()
    })
    return
  }
  void shellhost.shutdownHelper(0)
  finishQuitCleanup()
  quitPhase = 'done'
})
