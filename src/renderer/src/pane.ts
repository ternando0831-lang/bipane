import type { CloudState, Entry, MediaProps, NewFileType, QuickPlace, StatInfo } from '@shared/types'
import { newFileTypes } from './newtypes'
import { groupEntries, type Group } from './groups'
import { compileFilter, foldedName, unreadableConditions } from './filter'
import { fold, foldKana } from '@shared/textmatch'
import { compareKey, type CompareMark } from '@shared/compare'
import type { CompareView } from './comparemode'
import { t } from '@shared/i18n'
import { isArchiveExt } from '@shared/archives'
import { api } from './api'
import { benchMark } from './bench'
import { isNetworkPath } from './exists'
import { HomeView } from './home'
import { TrashView } from './trash'
import { isRecycleBinName } from '@shared/trash'
import { isMtpPath, mtpIsDeviceRoot, mtpIsProtectedRoot } from '@shared/mtp'
import { entriesFromBatch } from '@shared/rows'
import { alert, confirm, infoToast, isDialogOpen, modal, prompt } from './dialog'
import { noteArchive, readOnlyNotice } from './archives'
import {
  baseName,
  breadcrumbs,
  collator,
  extOf,
  fileUrl,
  formatDate,
  formatDuration,
  formatFileSize,
  formatSize,
  hasDragPaths,
  HOME_PATH,
  IMAGE_EXT,
  MTP_DRAG_TYPE,
  VIDEO_EXT,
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
  pathKey,
  readDragPaths,
  rememberTypeNames,
  sortEntries,
  stubEntry,
  sameVolume,
  transferProblem,
  typeLabel,
  uid,
  validateName,
  volumeOf,
  type PathMap,
  type SortKey
} from './format'
import { iconEl } from './icons'
import { closeMenu, showMenu, type MenuIconButton, type MenuItem } from './menu'
import { startMarquee } from './marquee'
import { viewMenuItems } from './viewmenu'
import { G } from './glyphs'
import {
  askRemovePermanent,
  canPaste,
  cancelCut,
  compressPaths,
  copyOrMove,
  copyToClipboard,
  ensureArchivePassword,
  hasCut,
  isCut,
  packBase,
  pasteInto,
  removePermanent,
  renameAll,
  runRequest,
  trash,
  unlockArchive,
  unzipInto,
  zipPaths
} from './ops'
import { packDialog } from './pack-dialog'
import { computeHash, convertSelected, FILM_EXTS, isPicture, ROTATABLE, rotateSelected, unblockSelected } from './pane-tools'
import { decideEscapeAction, trimTabHistory } from './pane-logic'
import {
  clampColumn,
  COLUMN_ORDER,
  COLUMNS,
  GROUP_KEYS,
  columnSig,
  columnTemplate,
  columnWidth,
  DEFAULT_COLUMNS,
  detailsMax,
  inTray,
  pinLabel,
  newTab,
  rememberFolderSort,
  rememberFolderView,
  SelectionSet,
  settings,
  sortForFolder,
  VIEW_MODES,
  WHEEL_MODES,
  isGridView,
  MEDIA_KEYS,
  viewForFolder,
  viewForDigit,
  confirmsTrash,
  displayName,
  feature,
  hideExtensions,
  system,
  type ColumnKey,
  type GroupKey,
  type HistoryView,
  type Tab,
  type ViewMode
} from './state'
import { isMediaFile } from '@shared/formats'
import { labelWithUndo, pushUndo, redoLabel, undoLabel } from './undo'
import { isHeld } from './held'
import { keyLabel, keyNote, withKey } from './keys'
import { EASE, motionOk } from './motion'
import { apps, openInCode, openTerminal, shareFiles } from './apps'
import { batchRenameDialog, type RenamePair } from './rename-dialog'
import { commonLabel, forgetLabels, LABEL_COLORS, LABEL_HEX, LABEL_NAME, labeledPaths, labelOf, labelsUnder, type LabelColor } from './labels'
import { listFolder } from './listfolder'
import { cancelSize, dropWaiting, folderSize, onSizeUpdate, requestSize, type FolderSize } from './dirsize'
import { rankThumbs, shellThumb, thumbKey, videoThumb } from './thumbs'
import { setPressed } from './aria'


/** Tabs whose folder is being opened (a non-silent load in flight). Shared by both panes: Ctrl+U hands a tab to the
 *  other pane, possibly in the middle of its load. */
const opening = new WeakSet<Tab>()

/** a tab being dragged (by its strip; the drop may be on the other pane's) */
let draggingTab: { from: PaneView; id: string } | null = null
/** the items a drag from a list carries (lower-cased paths): none of them is a place to drop them. Windows' drag does
 *  not tell the page when it ends: forgotten at the drop here or at the next press of a button */
let draggedPaths: Set<string> | null = null
window.addEventListener('pointerdown', () => (draggedPaths = null), true)

/** items on their way to the recycle bin (lower-cased paths), from either pane. Delete pressed again before it ended
 *  (the list still showing what was going) sent the same items again — "could not delete", and its undo twice over
 *  (R4); held per pane, it also ignored a Delete in another tab of the pane until the first one ended (R5) */
const deletingPaths = new Set<string>()

/** グループで表示: the height of a group's header band */
const GROUP_HEAD_H = 34
/** a drag held over a folder: the pointer is at rest while it stays this close to where the wait began */
const SPRING_REST_PX = 6
/** 上へ (Alt+↑): the folder above; from a drive's or a server's top, the home page — Explorer goes to PC, whose drives
 *  are on the home page here (it did nothing at all: R5, the user's choice 2026-10-21). Null on a page */
function upFrom(p: string): string | null {
  return parentOf(p) ?? (isPagePath(p) ? null : HOME_PATH)
}
/** 撮影日時 / 寸法 / 長さ already read, by lower-cased path and modified time */
const takenCache = new Map<string, MediaProps>()
const NO_MEDIA: MediaProps = { taken: 0, w: 0, h: 0, dur: 0 }
/** what was read into an entry (all three at once: `taken` set says it was read) */
function putMedia(e: Entry, m: MediaProps): void {
  e.taken = m.taken
  e.w = m.w
  e.h = m.h
  e.dur = m.dur
}
/** tabs whose 撮影日時 are being read */
const photoDatesBusy = new WeakSet<Tab>()
/** The list's layout: cells in `cols` columns, in bands (a group each; one band without a header when not grouped). */
interface Geometry {
  cols: number
  cellW: number
  cellH: number
  /** a band's header height (0: not grouped) */
  headH: number
  bands: Array<{ label: string; start: number; count: number; top: number; rows: number }>
  /** the content's full height */
  height: number
}

export interface PaneHost {
  isActive(p: PaneView): boolean
  activate(p: PaneView): void
  other(p: PaneView): PaneView
  /** false while the layout is collapsed to a single pane */
  otherVisible(): boolean
  /** cursor / selection / directory changed in this pane */
  cursorChanged(p: PaneView): void
  togglePreview(): void
  previewVisible(): boolean
  /** ファイル名拡張子 / 項目チェック ボックス from 「表示 ›」, as 設定 changes them */
  setListPrefs(patch: { extensions?: 'show' | 'hide'; checkboxes?: boolean }): void
  homePath(): string
  persist(): void
  /** single switch for the hidden-files setting (title-bar button, Ctrl+H and the context menu stay in sync) */
  setShowHidden(on: boolean): void
  /** let go of any file the preview holds open (call before deleting / moving / renaming) */
  releasePreview(): void
  /** the operation that needed the file released failed: let the preview play it again */
  resumePreview(): void
  undo(): void
  redo(): void
  /** 操作の履歴, at its list of steps or at what was deleted from this pane's folder */
  openHistory(page: 'steps' | 'deleted'): void
  /** the shared column layout changed (visibility / widths): every pane re-renders */
  columnsChanged(): void
  /** a real folder was opened (for 最近のフォルダー) */
  visited(path: string): void
  /** items were renamed / moved (all at once: see format.ts `pathMapper`): pinned, parked and recent paths follow */
  pathsRenamed(pairs: Array<{ from: string; to: string }>): void
  toggleFavorite(path: string): void
  removeRecent(path: string): void
  /** park / unpark in the 仮置き tray */
  trayToggle(paths: string[]): void
  places(): QuickPlace[]
  /** the user navigated this pane from `from` to `to` (for 同期ナビゲーション) */
  navigated(p: PaneView, from: string, to: string): void
  setSyncNav(on: boolean): void
  /** open the navigation pane's tree down to this folder (Ctrl+Shift+E) */
  revealInNav(path: string): void
  /** Space: the large preview of the cursor item, walking this pane's list */
  quickLook(): void
  /** this pane's listing changed — opened, re-read, another tab (フォルダーの比較 compares again) */
  listChanged(p: PaneView): void
  /** フォルダーの比較 (Shift+F2) */
  compareOn(): boolean
  toggleCompare(): void
  /** 前回のタブ (a start on the home page): what the last session had open, until it is reopened; null when nothing */
  lastSession(p: PaneView): { tabs: number; names: string[] } | null
  reopenLastSession(): void
  /** コピー先… / 移動先…: this pane's selection to a place picked (main.ts) */
  sendTo(p: PaneView, kind: 'copy' | 'move'): void
}

/** Push the column layout into CSS (shared by both panes: it is one global setting). */
export function applyColumnStyles(): void {
  const st = document.documentElement.style
  st.setProperty('--cols', columnTemplate())
  st.setProperty('--details-max', detailsMax() + 'px')
}

/** Cell geometry per view mode. Details: one row per entry on a 30px pitch (Explorer's), the highlight 26px.
 *  List / icons / large: a grid, `minW` is the narrowest cell before the column count drops (see styles.css). */
const CELL: Record<ViewMode, { h: number; minW: number }> = {
  details: { h: 30, minW: 0 },
  list: { h: 26, minW: 220 },
  icons: { h: 112, minW: 112 },
  large: { h: 172, minW: 156 },
  // Explorer at 125 %: 特大アイコン 256 px pictures; 並べて表示 a 48 px icon and three lines beside it
  xlarge: { h: 312, minW: 280 },
  tiles: { h: 64, minW: 260 }
}
/** 設定 → 一覧の見た目 → 行の間隔: 詰める (styles.css `.density-compact`: details 24 / 22, list 22 / 20) */
const CELL_COMPACT: Partial<Record<ViewMode, number>> = { details: 24, list: 22 }
/** icon / thumbnail CSS sizes for the views with pictures */
const GRID_ICON: Record<'icons' | 'large' | 'xlarge' | 'tiles', { icon: number; thumb: number }> = {
  icons: { icon: 48, thumb: 96 },
  large: { icon: 96, thumb: 160 },
  xlarge: { icon: 256, thumb: 256 },
  tiles: { icon: 48, thumb: 48 }
}
const OVERSCAN_ROWS = 4
/** when the window last came to the front: a press that brings it back is no second click on a selected name */
let windowFocusedAt = 0
window.addEventListener('focus', () => (windowFocusedAt = performance.now()))
/** `.list-rows` sits 6px below the scroller's content top (styles.css) */
const ROWS_TOP = 6
/** Everything a row shows of an entry: equal after a re-list means the row can stay as it is. (Not フォルダーの比較's
 *  mark: it changes with the other pane, and is put on the row as it stands — applyCompare.) */
const rowSig = (e: Entry): string =>
  [e.name, e.size, e.mtime, e.birthtime, e.attr, e.attrs, e.cloud, e.hidden, e.isLink].join('|')

/** フォルダーの比較: the word on an item's mark, and what it means (its tooltip) */
const COMPARE_WORD: Record<Exclude<CompareMark, 'same'>, string> = {
  only: t('こちらだけ'),
  newer: t('新しい'),
  older: t('古い'),
  size: t('大きさ違い'),
  kind: t('種類違い'),
  form: t('表記違い')
}
const COMPARE_TITLE: Record<Exclude<CompareMark, 'same'>, string> = {
  only: t('反対側にはありません'),
  newer: t('反対側より新しい'),
  older: t('反対側より古い'),
  size: t('更新日時は同じで、大きさが違います'),
  kind: t('同じ名前が、片方ではファイル、もう片方ではフォルダーです'),
  form: t('反対側に、表記だけ違う同じ名前があります（Mac から来た名前など）。反対側へは送りません')
}

/**
 * Effect to announce during dragover. Asking for an effect the drag source didn't allow makes the OS
 * refuse the drop outright (no `drop` event at all) — a native drag started by `webContents.startDrag`
 * offers copy/link only, so "move" is requested only when it is actually on the table. The copy-vs-move
 * decision for the file operation itself is made at drop time from the modifier keys and drives.
 */
/** Shortcuts and links (junctions, symbolic links): Explorer puts an arrow on their icon — a junction looks like any
 *  folder otherwise, and emptying it empties what it points at */
const isLinkLike = (e: Entry): boolean => e.isLink || (!e.isDir && (e.ext === '.lnk' || e.ext === '.url'))

/** A group header's key: its label and where it starts — two groups may carry one label (they shared one element, and
 *  the other group's header went missing) */
const headKey = (b: { label: string; start: number }): string => `${b.start}|${b.label}`

/** a list of results (its `search`) → the hits deleted from it, by lower-cased path: brought back when they come back */
const forgottenHits = new WeakMap<object, Map<string, Entry>>()

/** A folder's total in its size cell: dim (counted, not a file's own size), "…" while counting — and when something in
 *  it changed since, slanted with a tooltip that says so, as the preview says it (the figure from before stood there
 *  unmarked, in the status bar too) */
function paintFolderSize(cell: HTMLElement, s: FolderSize): void {
  const text = formatSize(s.bytes) + (s.done ? '' : '…')
  if (cell.textContent !== text) cell.textContent = text
  cell.classList.add('dim')
  cell.classList.toggle('stale', !!s.stale)
  if (s.stale) cell.title = t('その後に変更があった古い合計です（Alt+S で数え直します）')
  else cell.removeAttribute('title')
}

export function dropEffectFor(e: DragEvent): 'copy' | 'move' {
  return !e.ctrlKey && moveAllowed(e) ? 'move' : 'copy'
}
function moveAllowed(e: DragEvent): boolean {
  const allowed = e.dataTransfer?.effectAllowed ?? 'uninitialized'
  return allowed === 'move' || allowed === 'copyMove' || allowed === 'linkMove' || allowed === 'all' || allowed === 'uninitialized'
}
/** A drop on the recycle bin (its page, its tab, its row in the navigation pane) is a move into the bin — said as a copy
 *  when the drag allows no move (items from several folders: Electron's own drag, copy and link only), which the bin
 *  takes all the same: asked for a move, that drag was refused with no drop at all, and nothing was said */
export function binDropEffect(e: DragEvent): 'copy' | 'move' {
  return moveAllowed(e) ? 'move' : 'copy'
}

/** OneDrive status marks (Explorer's 状態 column): a cloud for online-only, a check for files on this device */
const CLOUD_GLYPH = {
  online: 'M4.5 12.5h7a2.5 2.5 0 0 0 .4-5 3.6 3.6 0 0 0-6.9-.8A2.9 2.9 0 0 0 4.5 12.5Z',
  local: 'M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM5.6 8.1l1.7 1.7 3.2-3.4'
}
const CLOUD_TITLE: Record<number, string> = {
  1: t('オンライン時に利用可能'),
  2: t('このデバイスで使用可能'),
  3: t('常にこのデバイスに保持')
}

function confirmMany(n: number): Promise<boolean> {
  return confirm(t('まとめて開く'), t('{n} 個のファイルをそれぞれのアプリで開きます。よろしいですか？', { n }), t('開く'))
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  attrs?: Record<string, string>,
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  e.append(...children)
  return e
}

/** 書庫の中のファイルを開く: that it is a copy has been said this session (both panes) */
let toldArchiveCopy = false
/** MTP デバイスのファイルを開く: that it is a read-only temp copy has been said this session */
let toldMtpCopy = false

function svg(d: string, size = 16): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 16 16')
  s.setAttribute('width', String(size))
  s.setAttribute('height', String(size))
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  s.append(p)
  return s
}

/** the home page's tab icon (a folder tab shows the folder's own icon) */
const ICON_HOME_TAB = 'M2.5 7 8 2.5 13.5 7v6.5h-3.75v-4h-3.5v4H2.5z'
/** A tab's icon: a page's own (the home page's house, the recycle bin's can), else the folder's. */
function tabIcon(path: string): Element {
  if (isHomePath(path)) return svg(ICON_HOME_TAB, 16)
  if (isTrashPath(path)) return svg(G.delete, 16)
  return iconEl(stubEntry(path, true, 0, true), 16)
}
const ICON = {
  back: 'M10 3 5 8l5 5',
  fwd: 'M6 3l5 5-5 5',
  up: 'M8 13V3M3.5 7.5 8 3l4.5 4.5',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 3v3h-3',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM10.5 10.5 14 14',
  subfolders: 'M6 10.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM8.6 8.6 11 11M1.5 13.5h6M11 13.5h3.5M12.75 11.75v3.5',
  filter: 'M2 3h12L9.5 8.5V13l-3 1V8.5Z',
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  // view modes
  details: 'M2 4h12M2 8h12M2 12h12',
  list: 'M2 4h5M9 4h5M2 8h5M9 8h5M2 12h5M9 12h5',
  icons: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z',
  large: 'M2 2h12v9H2zM2 13.5h12'
}

interface RowRefs {
  name: HTMLElement | null
  thumb: HTMLElement | null
  sizeCell: HTMLElement | null
  lbl: HTMLElement | null
  cmp: HTMLElement | null
  parked: HTMLElement | null
  lastI: number
  lastSel: boolean | null
  lastCur: boolean | null
  lastSetSize: number
  lastTransform: string
  lastWidth: string
}

export class PaneView {
  readonly root: HTMLElement
  tabs: Tab[] = []
  active = 0

  /** the tab strip's row: ◀ [tabs] ▶ + ▾ — the tabs scroll in a strip of their own (Explorer: when they no longer fit,
   *  arrows appear at both ends, + stays in view and the current tab is kept in view) */
  private tabBar = h('div', 'tabbar')
  private tabStrip = h('div', 'tabstrip', { role: 'tablist' })
  private tabPrev = h('button', 'tab-scroll prev', { title: t('左へスクロール') }, svg('M10 3.5 5.5 8l4.5 4.5', 12))
  private tabNext = h('button', 'tab-scroll next', { title: t('右へスクロール') }, svg('M6 3.5 10.5 8 6 12.5', 12))
  private tabList = h('button', 'tab-list', { title: t('すべてのタブ') }, svg('M3.5 6 8 10.5 12.5 6', 12))
  private pathBar = h('div', 'pathbar')
  private crumbs = h('div', 'crumbs')
  private pathInput = h('input', 'path-input', { spellcheck: 'false' })
  private suggest = h('div', 'path-suggest acrylic')
  private suggestItems: Array<{ name: string; isDir: boolean; full: string }> = []
  /** names of the folder the current suggestions came from, keyed by the typed folder part */
  private suggestCache: { dirPart: string; names: Array<{ name: string; isDir: boolean; hidden?: boolean }> } | null = null
  private suggestIndex = -1
  private suggestSeq = 0
  private suggestTimer: ReturnType<typeof setTimeout> | null = null
  private toolLeft = h('div', 'tools')
  private filterWrap = h('div', 'filterwrap')
  private filterInput = h('input', 'filter-input', { placeholder: t('絞り込み'), spellcheck: 'false' })
  private filterMode = h('button', 'filter-mode')
  /** buttons whose tooltips name a key: set again when the user moves keys (設定 → ショートカット) */
  private keyTips: Array<[HTMLElement, string, string, string]> = []
  private filterClear = h('button', 'filter-clear', { title: t('絞り込み・検索を解除') + '  Esc' }, svg(ICON.close, 12))
  private statusText = h('div', 'sb-text')
  private statusViews = h('div', 'sb-views')
  private header = h('div', 'list-header')
  // for screen readers: a list box of the items, the cursor item as its active one (aria-activedescendant)
  private scroller = h('div', 'list', { tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true' })
  private spacer = h('div', 'list-spacer')
  private rows = h('div', 'list-rows')
  private empty = h('div', 'list-empty')
  /** 書庫をフォルダーのように, the names encrypted: the empty list's パスワードを入力… */
  private unlockBtn: HTMLButtonElement | null = null
  /** under a filter that let nothing through: the same words, below this folder too */
  private deeperBtn: HTMLButtonElement | null = null
  private status = h('div', 'statusbar')

  private viewCache: Entry[] | null = null
  /** フォルダーの比較: the marks on this pane's items against the other's (comparemode.ts); null when not comparing */
  private cmp: CompareView | null = null
  private rafPending = false
  private unwatchChanged: (() => void) | null = null
  /** row under the last mousedown, to turn a plain click on a multi-selection into a single selection */
  private mouseDownRow: HTMLElement | null = null
  /** a Ctrl / Shift press on a selected item, applied by the click if no drag came of it */
  private modClick: { path: string; shift: boolean; ctrl: boolean } | null = null
  /** in-place rename in progress (F2): the row must survive re-renders until Enter / Esc / blur. `ext`: the extension
   *  kept out of the box (extensions hidden, as Explorer does), put back on when it is done */
  /** `checking`: a commit is asking whether the name is taken — another Enter, or a click away, waits for it */
  private editing: { path: string; row: HTMLElement; input: HTMLInputElement; done: boolean; ext: string; checking?: boolean } | null = null
  private refreshAfterEdit = false

  /** the start page, shown instead of the list while the tab's path is `home:` */
  private home: HomeView

  constructor(
    private host: PaneHost,
    readonly index: 0 | 1
  ) {
    this.root = h('section', 'pane', { 'data-index': String(index) })
    this.home = new HomeView({
      open: (p, where) => {
        if (where === 'tab') void this.openTab(p)
        else if (where === 'bgtab') void this.openTab(p, false)
        else if (where === 'other') void this.host.other(this).navigate(p)
        else void this.navigate(p)
      },
      otherVisible: () => this.host.otherVisible(),
      isRightPane: () => this.index === 1,
      otherPaneFolder: () => {
        if (!this.host.otherVisible()) return null
        const o = this.host.other(this)
        return o.isHome ? null : o.folderPath
      },
      // (an archive opens as a folder, as from the list)
      openFile: (p) =>
        isArchiveExt(extOf(p))
          ? void this.navigate(p)
          : void api.shell.open(p).then((err) => {
              if (err) void alert(t('開けませんでした'), err)
            }),
      toggleFavorite: (p) => this.host.toggleFavorite(p),
      removeRecent: (p) => this.host.removeRecent(p),
      places: () => this.host.places(),
      reveal: (p) => {
        const dir = parentOf(p)
        if (!dir) return
        void this.navigate(dir).then(() => this.focusName(baseName(p)))
      },
      navKey: (e) => this.pageNavKey(e),
      lastSession: () => this.host.lastSession(this),
      reopenLast: () => this.host.reopenLastSession(),
      picked: (p, isDir) => this.pickHome(p, isDir),
      drop: (paths, dest, force) => void this.dropPaths(paths, dest, force),
      quickLook: () => this.host.quickLook()
    })
    this.trash = new TrashView({
      reveal: (dir) => void this.navigate(dir),
      // (this pane shows the bin: the other one, if it shows a folder, lists again — the folders' own watchers catch the
      // rest)
      changed: (paths) => {
        const other = this.host.other(this)
        if (other !== this && !other.isPage) void other.refresh()
        // (a list of results they were deleted from, in a tab of either pane: theirs again)
        for (const p of [this, other]) p.bringBackHits(paths)
      },
      navKey: (e) => this.pageNavKey(e),
      // (the pane's search box narrows it, and its status bar and the command bar follow it, as for a folder)
      filter: () => (this.isTrash ? this.tab.filter : ''),
      changedSelection: () => {
        if (!this.isTrash) return
        this.renderStatus()
        this.host.cursorChanged(this)
      },
      toSearchBox: (text) => {
        this.filterInput.focus()
        if (!text) return
        this.filterInput.value += text
        this.filterInput.dispatchEvent(new Event('input'))
      },
      clearFilter: () => {
        if (!this.isTrash || !this.tab.filter) return false
        this.clearFilterAndSearch()
        return true
      }
    })
    this.build()
    this.bind()
  }

  /** the recycle bin page, shown instead of the list while the tab's path is `trash:` (0.16; the command bar's
   *  元の場所に戻す and ごみ箱を空にする act on it) */
  readonly trash: TrashView

  /** A page's own keys (the home page, the recycle bin): Backspace / Alt+← → back and forward, Alt+Home the user folder. */
  private pageNavKey(e: KeyboardEvent): boolean {
    const go = (fn: () => void): true => {
      e.preventDefault()
      e.stopPropagation()
      fn()
      return true
    }
    if (e.altKey && !e.ctrlKey && !e.shiftKey) {
      if (e.key === 'ArrowLeft') return go(() => this.back())
      if (e.key === 'ArrowRight') return go(() => this.forward())
      if (e.key === 'Home') return go(() => void this.navigate(this.host.homePath()))
    }
    if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey) return go(() => this.back())
    return false
  }

  /** 前回のタブ: these tabs back in this pane — in place of the lone home tab this start opened (not one more beside
   *  them), else after the tabs open now; the one that was current is current again. */
  restoreTabs(tabs: Array<{ path: string; view?: ViewMode }>, current: number): boolean {
    // (a pinned tab is open already — it comes back at every start: not a second time)
    const pinned = this.tabs.filter((x) => x.pinned)
    const was = tabs[current]
    tabs = tabs.filter((x) => !pinned.some((q) => isSamePath(q.path, x.path)))
    if (!tabs.length) return false
    // (the current one by itself, not by its place before the pinned ones were taken out: it was one off — R5)
    current = Math.max(0, was ? tabs.indexOf(was) : 0)
    // the lone home tab this start opened, after the pinned tabs (it stayed, beside the tabs brought back)
    const lone = this.tabs.length === pinned.length + 1 && this.isHome
    if (lone && pinned.length) {
      const made = tabs.map((x) => Object.assign(newTab(x.path, x.view ?? 'details'), { deferred: true }))
      this.tabs = [...pinned, ...made]
      this.switchTab(pinned.length + Math.max(0, Math.min(current, made.length - 1)), null)
      this.host.persist()
      return true
    }
    const made = tabs.map((x) => Object.assign(newTab(x.path, x.view ?? 'details'), { deferred: true }))
    const prev = this.tabs[this.active] ?? null
    const first = lone ? 0 : this.tabs.length
    this.tabs = lone ? made : [...this.tabs, ...made]
    this.switchTab(first + Math.max(0, Math.min(current, made.length - 1)), lone ? null : prev)
    this.host.persist()
    return true
  }

  get isHome(): boolean {
    return !!this.tab && isHomePath(this.tab.path)
  }

  /** the folder shown in the active tab, or null on a page (home / recycle bin / MTP device) */
  get folderPath(): string | null {
    const p = this.tab?.path
    return !p || isHomePath(p) || isPagePath(p) || isMtpPath(p) ? null : p
  }
  /** the recycle bin page (0.16) */
  get isTrash(): boolean {
    return !!this.tab && isTrashPath(this.tab.path)
  }
  /** a page of the app's own (the home page, the recycle bin), not a folder: nothing is listed, made or dropped here */
  get isPage(): boolean {
    return !!this.tab && isPagePath(this.tab.path)
  }
  /** the folder shown is inside an archive (書庫をフォルダーのように): nothing is written here */
  get inArchive(): boolean {
    return !!this.tab?.archive
  }
  /** the folder shown is on a portable MTP device (`mtp:\...`) */
  get inMtp(): boolean {
    return !!this.tab && isMtpPath(this.tab.path)
  }
  /** the top-level device root (`mtp:\<deviceId>`) where only storage roots live */
  get inMtpRoot(): boolean {
    return !!this.tab && mtpIsDeviceRoot(this.tab.path)
  }
  /** true — and says so — when the folder shown is inside an archive (the write it was asked for does not happen) */
  readOnly(): boolean {
    if (!this.inArchive) return false
    readOnlyNotice()
    return true
  }
  /** On a portable MTP device: say why `message` cannot be done here and return true. */
  notInMtp(message = t('ポータブル デバイス上ではこの操作は使えません')): boolean {
    if (!this.inMtp) return false
    infoToast(message, 3500)
    return true
  }
  private notInMtpRoot(): boolean {
    if (!this.inMtpRoot) return false
    infoToast(t('ポータブル デバイスのルート直下ではこの操作は使えません。ストレージを開いてから操作してください'), 3500)
    return true
  }

  // ---------- accessors ----------
  get tab(): Tab {
    return this.tabs[this.active]
  }
  get view(): Entry[] {
    if (this.viewCache) return this.viewCache
    const t = this.tab
    const source = t.search ? t.search.hits : t.entries
    // like Explorer: "show hidden" reveals hidden items but not protected OS files (hidden + system)
    let list = source.filter((e) => !e.system && (settings.showHidden || !e.hidden))
    // the filter box: words in the name, wildcards (*.jpg) and conditions (kind:画像, size:>10MB, date:今日, label:赤)
    const match = compileFilter(t.filter, Date.now(), labelOf)
    if (match) list = list.filter(match)
    // フォルダーの比較 → 違いだけ表示: the items with a mark
    if (this.cmp?.onlyDiff && !t.search) {
      const marks = this.cmp.marks
      // (a folder on both sides stays: what is inside it is not compared, and going into it is the way on — gone from
      // the list, it could not be entered: R4)
      list = list.filter((e) => e.isDir || (marks.get(compareKey(e.name)) ?? 'same') !== 'same')
    }
    this.groupCache = null
    if (t.usage && !t.search) {
      // 容量の内訳: biggest first, folders and files together (a folder still being counted sorts by what is known)
      const size = new Map(list.map((e) => [e, this.usageOf(e)]))
      this.viewCache = list.sort((a, b) => (size.get(b) ?? 0) - (size.get(a) ?? 0) || collator.compare(a.name, b.name))
      return this.viewCache
    }
    const sorted = sortEntries(list, t.sortKey, t.sortAsc, settings.foldersFirst)
    if (t.group) {
      // グループで表示: in group order, the sort kept inside each group; the headers come from groupCache
      const g = groupEntries(sorted, t.group)
      this.groupCache = g.groups
      this.viewCache = g.list
    } else this.viewCache = sorted
    return this.viewCache
  }
  /** the groups of the current view (null: not grouped); set together with viewCache */
  private groupCache: Group[] | null = null
  private selCache: { tab: Tab; view: Entry[]; sel: SelectionSet; ver: number; entries: Entry[] } | null = null
  get selectedEntries(): Entry[] {
    const t = this.tab
    const size = t.selected.size
    if (size === 0) return []
    const v = this.view
    if (size === 1) {
      const cur = v[t.cursor]
      if (cur && t.selected.has(cur.path)) return [cur]
    }
    const c = this.selCache
    if (c && c.tab === t && c.view === v && c.sel === t.selected && c.ver === t.selected.ver) return c.entries
    const entries = v.filter((e) => t.selected.has(e.path))
    this.selCache = { tab: t, view: v, sel: t.selected, ver: t.selected.ver, entries }
    return entries
  }
  get selectedCount(): number {
    const t = this.tab
    const size = t.selected.size
    if (size === 0) return 0
    const cur = this.view[t.cursor]
    if (size === 1 && cur && t.selected.has(cur.path)) return 1
    return this.selectedEntries.length
  }
  get selectedPaths(): string[] {
    return this.selectedEntries.map((e) => e.path)
  }
  /** true when 1+ items are selected and every selected item is an extractable local archive file */
  get allSelectedArchives(): boolean {
    if (this.isPage || this.inMtp) return false
    const sel = this.selectedEntries
    return sel.length > 0 && sel.every((e) => !e.isDir && isArchiveExt(e.ext) && !isMtpPath(e.path))
  }
  /** The visible order changed (sort, filter, hidden toggle, more search hits): recompute, keep the row DOM.
   *  cursor / anchor are positions: they follow their items to wherever those land in the new order. */
  invalidateView(): void {
    const t = this.tab
    const old = this.viewCache
    const cur = t && old ? old[t.cursor]?.path : undefined
    const anc = t && old ? old[t.anchor]?.path : undefined
    this.viewCache = null
    if (t && (cur || anc)) {
      const v = this.view
      if (cur) {
        // an item that left the view (hidden files switched off, filtered out) takes the cursor with it: left on the
        // same position it would point at a neighbour, which Enter / F2 / Space would then act on unasked
        t.cursor = v.findIndex((e) => e.path === cur)
      }
      if (anc) {
        const i = v.findIndex((e) => e.path === anc)
        t.anchor = i >= 0 ? i : t.cursor
      }
    }
    this.clampIndices()
  }
  /** The window went to a monitor of another scale: rows made again, their icons and thumbnails asked at its size
   *  (they stayed at the old one, blurred or too sharp: R5). Not under a name being edited */
  redrawForScale(): void {
    if (this.editing) return
    if (this.isHome) return void this.home.render()
    this.invalidate()
    this.renderList()
  }
  /** The entries themselves changed (load, refresh): rebuild the row DOM on the next render. */
  invalidate(): void {
    if (this.editing) this.cancelInlineRename()
    this.viewCache = null
    for (const el of this.rowEls.values()) el.remove()
    this.rowEls.clear()
    this.clampIndices()
  }
  /**
   * The same folder was re-listed: drop only the rows whose entry changed or went away (a row that stays keeps its
   * element: a double click spanning the re-list still lands on one element). A folder row keeps its element too; its
   * size cell is brought up to date in place (a change inside clears the size cache). The cursor and the anchor
   * follow their items to wherever they are in the new list — the ones the user has now, not the ones from before
   * the listing was asked for.
   */
  private invalidateChanged(prev: Entry[]): void {
    if (this.editing) this.cancelInlineRename()
    const t = this.tab
    const old = this.viewCache
    const cur = old ? old[t.cursor]?.path : undefined
    const anc = old ? old[t.anchor]?.path : undefined
    this.viewCache = null
    const was = new Map(prev.map((e) => [e.path, rowSig(e)]))
    const now = new Map(t.entries.map((e) => [e.path, e]))
    // a search / flat / label list: its hits outside this folder were not re-read — their rows stay as they are
    const hits = t.search ? new Set(t.search.hits.map((e) => e.path)) : null
    for (const [p, el] of this.rowEls) {
      const e = now.get(p)
      if (!e && hits?.has(p)) continue
      if (!e || was.get(p) !== rowSig(e)) {
        el.remove()
        this.rowEls.delete(p)
      } else if (e.isDir) {
        const cell = el.querySelector<HTMLElement>('.col-size')
        const s = folderSize(e.path)
        if (cell && s) paintFolderSize(cell, s)
        else if (cell) {
          if (cell.textContent) cell.textContent = ''
          cell.classList.remove('dim', 'stale')
          cell.removeAttribute('title')
        }
      }
    }
    if (cur || anc) {
      const v = this.view
      if (cur) {
        const i = v.findIndex((x) => x.path === cur)
        if (i >= 0) t.cursor = i
      }
      if (anc) {
        const i = v.findIndex((x) => x.path === anc)
        if (i >= 0) t.anchor = i
      }
    }
    this.clampIndices()
  }
  /** cursor / anchor are indices into `view`; keep them valid whenever the list may have shrunk */
  private clampIndices(): void {
    const t = this.tab
    if (!t) return
    const n = this.view.length
    if (t.cursor >= n) t.cursor = n - 1
    if (t.anchor >= n) t.anchor = n - 1
  }

  // ---------- DOM ----------
  /** A tooltip with the key the command runs on now: "戻る  Alt+←" — or the user's own key (a moved key was still
   *  shown as the old one, which then did nothing: R4). */
  private keyTip<E extends HTMLElement>(b: E, label: string, id: string, key: string): E {
    this.keyTips.push([b, label, id, key])
    b.title = withKey(label, keyLabel(id, key))
    return b
  }
  /** The keys changed (設定 → ショートカット): the tooltips say so. */
  labelKeys(): void {
    for (const [b, label, id, key] of this.keyTips) b.title = withKey(label, keyLabel(id, key))
  }
  private build(): void {
    const mkBtn = (icon: string, label: string, id: string, key: string, fn: () => void): HTMLButtonElement => {
      const b = this.keyTip(h('button', 'tool', { 'data-tool': id }, svg(icon)), label, id, key)
      // not a focus stop (as the command bar's buttons): the keyboard stays with the list — focused, 戻る took the next
      // Enter meant to open an item and went back once more. Nor a Tab stop (Shift+Tab from the search box landed on ⟳);
      // its key is in its tooltip
      b.tabIndex = -1
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', fn)
      return b
    }
    const backBtn = mkBtn(ICON.back, t('戻る'), 'back', 'Alt+←', () => this.back())
    const fwdBtn = mkBtn(ICON.fwd, t('進む'), 'forward', 'Alt+→', () => this.forward())
    // a right click lists the steps that way (Explorer's): four steps back was four clicks
    backBtn.addEventListener('contextmenu', (e) => this.historyMenu(e, backBtn, -1))
    fwdBtn.addEventListener('contextmenu', (e) => this.historyMenu(e, fwdBtn, 1))
    this.toolLeft.append(
      backBtn,
      fwdBtn,
      mkBtn(ICON.up, t('上へ'), 'up', 'Alt+↑', () => this.up()),
      mkBtn(ICON.refresh, t('最新の情報に更新'), 'refresh', 'F5', () => void this.refreshOrSearch())
    )
    this.keyTip(this.filterMode, t('このフォルダーの絞り込み / サブフォルダーも検索の切り替え'), 'searchSub', 'Ctrl+Shift+F')
    // address box (breadcrumbs / typed path) and, on its right, the search box — Explorer's address row
    const address = h('div', 'address')
    address.append(this.crumbs, this.pathInput, this.suggest)
    this.filterMode.append(svg(ICON.search))
    // × clears the filter (or leaves the search) — shown while one is in force, which the box's underline also says
    this.filterClear.addEventListener('mousedown', (e) => e.preventDefault())
    // not a Tab stop (Esc does it from the box): Tab after typing, then Enter to open the match, took the filter away (R5).
    // Nor the mode and 中身も buttons (Ctrl+Shift+F switches the mode from the keyboard)
    this.filterClear.tabIndex = -1
    this.filterMode.tabIndex = -1
    this.contentBtn.tabIndex = -1
    this.filterClear.setAttribute('aria-label', t('絞り込み・検索を解除'))
    this.filterClear.addEventListener('click', () => {
      this.clearFilterAndSearch()
      this.focus()
    })
    this.filterWrap.append(this.filterInput, this.filterClear, this.contentBtn, this.filterMode)
    this.contentBtn.addEventListener('click', () => {
      this.searchContent = !this.searchContent
      setPressed(this.contentBtn, this.searchContent)
      const q = this.tab.search?.query
      if (this.tab.searchMode && q && !this.tab.search?.kind) void this.startSearch(q)
      else this.filterInput.focus()
    })
    this.pathBar.append(this.toolLeft, address, this.filterWrap)

    this.buildHeader()
    this.header.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const key = (e.target as HTMLElement).closest<HTMLElement>('.col')?.dataset['key'] as ColumnKey | undefined
      this.showColumnMenu(e.clientX, e.clientY, key)
    })
    // the wheel over the column header scrolls the list, as Explorer's does (it did nothing: the header is outside the
    // list). Ctrl+wheel is the view's, below
    this.header.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey) return
        e.preventDefault()
        this.scroller.scrollBy({ top: e.deltaY, left: e.deltaX })
      },
      { passive: false }
    )
    // the column headers, the breadcrumbs and the status bar's buttons take no keyboard focus of their own
    this.keepListFocus(this.header)
    this.keepListFocus(this.crumbs)
    this.keepListFocus(this.statusViews)
    // (and the status bar's text, with its すべてのフォルダーを検索: pressed, the button took the keyboard and was then
    // made again — to <body>, and ↓ into the results did nothing)
    this.keepListFocus(this.statusText)
    this.scroller.append(this.spacer, this.rows, this.empty)
    // (said when it says something — an empty folder, an error, no matches: a screen reader heard nothing, R5)
    this.empty.setAttribute('role', 'status')
    // status bar: counts on the left, the two layout toggles on the right (like Explorer)
    for (const [mode, label, shortcut] of [['details', t('詳細'), 'Ctrl+Shift+6'], ['large', t('大アイコン'), 'Ctrl+Shift+2']] as const) {
      const b = this.keyTip(h('button', 'sb-view', { 'data-mode': mode }, svg(ICON[mode])), label, 'view-' + mode, shortcut)
      b.addEventListener('click', () => this.setView(mode))
      this.statusViews.append(b)
    }
    this.status.append(this.statusText, this.statusViews)
    this.buildTabBar()
    this.root.append(this.tabBar, this.pathBar, this.header, this.scroller, this.home.root, this.trash.root, this.status)
  }

  /** The tab row's parts and what scrolls the strip (the tabs themselves are drawn by renderTabs). */
  private buildTabBar(): void {
    this.tabAdd = this.keyTip(h('button', 'tab-add', {}, svg(ICON.plus, 12)), t('新しいタブ（ホーム）'), 'newTab', 'Ctrl+T')
    this.tabAdd.addEventListener('click', () => void this.openTab(HOME_PATH))
    this.tabBar.append(this.tabPrev, this.tabStrip, this.tabNext, this.tabAdd, this.tabList)
    // the row's buttons are not focus stops: the keyboard stays with the list
    for (const b of [this.tabPrev, this.tabNext, this.tabAdd, this.tabList]) b.addEventListener('mousedown', (e) => e.preventDefault())
    // …nor is the row: a tab's menu closed with Esc, a press on the row's empty part left the keyboard on <body>, and ↑↓
    // Enter Delete did nothing (found 2026-10-23). A tab's own left press is left alone: it may be dragged (and its click
    // takes the keyboard to the list)
    this.tabBar.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 2) return
      if (e.button === 0 && (e.target as HTMLElement).closest('.tab')) return
      e.preventDefault()
      if (!this.root.contains(document.activeElement) || document.activeElement === document.body) this.focus()
    })
    const page = (dir: number): void => {
      const s = this.tabStrip
      s.scrollBy({ left: dir * Math.max(100, s.clientWidth * 0.6), behavior: motionOk() ? 'smooth' : 'auto' })
    }
    this.tabPrev.addEventListener('click', () => page(-1))
    this.tabNext.addEventListener('click', () => page(1))
    this.tabList.addEventListener('click', () => this.showTabList())
    // the wheel scrolls the strip (up / left = back): a strip that only scrolls sideways does not take the wheel by
    // itself — the tabs beyond the edge could be reached with Ctrl+Tab and nothing else
    this.tabStrip.addEventListener(
      'wheel',
      (e) => {
        const s = this.tabStrip
        if (e.ctrlKey || s.scrollWidth <= s.clientWidth) return
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
        if (!d) return
        e.preventDefault()
        s.scrollLeft += d * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? s.clientWidth : 1)
      },
      { passive: false }
    )
    this.tabStrip.addEventListener('scroll', () => this.updateTabOverflow(), { passive: true })
    // a frame later: ◀ ▶ ▾ coming or going changes the strip's own width — done at once, that was a second change in
    // the same frame (「ResizeObserver loop completed with undelivered notifications」 on every 1 画面 / 2 画面 and
    // when the window narrowed past the tabs)
    let queued = false
    new ResizeObserver(() => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        queued = false
        this.updateTabOverflow()
        this.revealCurrentTab(false)
      })
    }).observe(this.tabStrip)
  }

  /** ◀ ▶ ▾ only while the tabs do not fit; each arrow off at its own end. */
  private updateTabOverflow(): void {
    const s = this.tabStrip
    // (while closed tabs go, the arrows stay as they are: they came and went as a tab narrowed)
    const over = this.tabOverflowHeld ? this.tabBar.classList.contains('overflow') : s.scrollWidth > s.clientWidth + 1
    this.tabBar.classList.toggle('overflow', over)
    this.tabPrev.disabled = !over || s.scrollLeft <= 0
    this.tabNext.disabled = !over || s.scrollLeft >= s.scrollWidth - s.clientWidth - 1
  }

  /** Scroll the strip so the current tab is in view (Ctrl+Tab, a new tab, a click on the list). */
  private revealCurrentTab(smooth = true): void {
    const cur = this.tab ? this.tabEls.get(this.tab.id) : undefined
    const s = this.tabStrip
    if (!cur || s.scrollWidth <= s.clientWidth) return
    const r = cur.getBoundingClientRect()
    const b = s.getBoundingClientRect()
    const pad = 8
    const d = r.left < b.left + pad ? r.left - (b.left + pad) : r.right > b.right - pad ? r.right - (b.right - pad) : 0
    if (!d) return
    // a step or two glides, a jump across many tabs does not (Ctrl+Tab held down would lag behind)
    s.scrollBy({ left: d, behavior: smooth && motionOk() && Math.abs(d) < s.clientWidth ? 'smooth' : 'auto' })
  }

  /** ▾: every tab of this pane in a menu — the current one checked, the others with their folder's icon. */
  private showTabList(): void {
    const r = this.tabList.getBoundingClientRect()
    const shortFolder = (p: string | null): string => {
      if (!p) return ''
      const parts = p.replace(/\\+$/, '').split('\\')
      return parts.length > 3 ? `${parts[0]}\\…\\${parts[parts.length - 1]}` : p
    }
    showMenu(
      r.left,
      r.bottom + 2,
      this.tabs.map((tb, i) => {
        const page = isPagePath(tb.path)
        return {
          label: baseName(tb.path) || tb.path,
          checked: i === this.active ? true : undefined,
          img: i === this.active ? undefined : tabIcon(tb.path),
          shortcut: page ? '' : shortFolder(parentOf(tb.path)),
          action: () => {
            this.switchTab(i)
            this.focus()
          }
        }
      })
    )
  }

  // ---------- details columns ----------
  /** (Re)build the column header for the current visible set; each optional column gets a resize grip. */
  private buildHeader(): void {
    this.header.replaceChildren()
    for (const key of settings.columns.visible) {
      const c = h('div', `col col-${key}`, { 'data-key': key }, h('span', 'col-label', {}, COLUMNS[key].label), h('span', 'sort-ind'))
      c.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).classList.contains('col-grip')) return
        this.setSort(key)
      })
      const grip = h('div', 'col-grip', { title: t('ドラッグで幅を変更（ダブルクリックで内容に合わせる）') })
      grip.addEventListener('mousedown', (e) => this.beginColumnResize(e, key))
      grip.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        this.fitColumn(key)
      })
      c.append(grip)
      this.header.append(c)
    }
    this.header.dataset['sig'] = columnSig()
    applyColumnStyles()
  }
  private beginColumnResize(down: MouseEvent, key: ColumnKey): void {
    down.preventDefault()
    down.stopPropagation()
    const startX = down.clientX
    const startW = columnWidth(key)
    document.body.classList.add('resizing')
    const move = (ev: MouseEvent): void => {
      settings.columns.widths[key] = clampColumn(key, startW + ev.clientX - startX)
      applyColumnStyles()
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing')
      this.host.columnsChanged()
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  /**
   * The column as wide as what it shows (Explorer's 「サイズを列に合わせる」): the widest of its texts in this list, as
   * the rows draw them. A double-click on its edge fits the column to its contents (Explorer behavior); resetting widths lives in the header context menu.
   */
  private fitColumn(key: ColumnKey): void {
    if (!this.view.length) return
    const sample = this.rows.querySelector<HTMLElement>(`.row .col-${key}`)
    const head = this.header.querySelector<HTMLElement>(`.col-${key}`)
    const text = sample?.querySelector<HTMLElement>('.name') ?? sample
    const g = document.createElement('canvas').getContext('2d')
    if (!g) return
    g.font = getComputedStyle(text ?? this.rows).font
    // what the cell puts around its text: its padding, and before a name its icon (and check box, label dots)
    let around = 16
    if (sample && text) {
      const cs = getComputedStyle(sample)
      const box = sample.getBoundingClientRect()
      around = text === sample ? parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) : text.getBoundingClientRect().left - box.left + parseFloat(cs.paddingRight)
    }
    // the header's own title and sort mark count too
    let widest = head ? head.querySelector<HTMLElement>('.col-label')!.scrollWidth + 20 - around : 0
    const list = this.view.length > 20000 ? this.view.slice(0, 20000) : this.view
    for (const e of list) widest = Math.max(widest, g.measureText(key === 'name' ? displayName(e) : this.cellText(key, e)).width)
    settings.columns.widths[key] = clampColumn(key, Math.ceil(widest + around + 6))
    this.host.columnsChanged()
  }
  private showColumnMenu(x: number, y: number, at?: ColumnKey): void {
    const vis = settings.columns.visible
    // (the menu's own check mark: drawn as the other menus' are, and read out as checked — a "● " in the text was neither)
    const items: MenuItem[] = COLUMN_ORDER.filter((k) => COLUMNS[k].optional).map((k) => ({
      label: COLUMNS[k].label,
      checked: vis.includes(k),
      action: () => {
        const next = vis.includes(k) ? vis.filter((v) => v !== k) : COLUMN_ORDER.filter((v) => v === k || vis.includes(v))
        settings.columns.visible = next.length ? next : [...DEFAULT_COLUMNS]
        if (!settings.columns.visible.includes(this.tab.sortKey)) this.setSort('name')
        this.host.columnsChanged()
      }
    }))
    items.push(
      { separator: true },
      ...(at ? [{ label: t('この列の幅を内容に合わせる'), disabled: !this.view.length, action: () => this.fitColumn(at) }] : []),
      {
        label: t('列幅をリセット'),
        disabled: !Object.keys(settings.columns.widths).length,
        action: () => {
          settings.columns.widths = {}
          this.host.columnsChanged()
        }
      }
    )
    showMenu(x, y, items)
  }
  private cellText(key: ColumnKey, e: Entry): string {
    switch (key) {
      case 'ext':
        return typeLabel(e)
      case 'size': {
        if (!e.isDir) return formatFileSize(e.size)
        const s = folderSize(e.path)
        return s ? formatSize(s.bytes) + (s.done ? '' : '…') : ''
      }
      case 'mtime':
        return formatDate(e.mtime)
      case 'birthtime':
        return formatDate(e.birthtime)
      case 'taken':
        return e.taken ? formatDate(e.taken) : ''
      // (Explorer's way: 1920 x 1080, 00:03:25)
      case 'dims':
        return e.w && e.h ? `${e.w} x ${e.h}` : ''
      case 'duration':
        return e.dur ? formatDuration(e.dur) : ''
      case 'attrs':
        return e.attrs
      default:
        return e.name
    }
  }

  private bind(): void {
    this.root.addEventListener(
      'mousedown',
      () => {
        this.hadKeysAtPress = this.host.isActive(this) && document.activeElement === this.scroller && performance.now() - windowFocusedAt > 400
        this.host.activate(this)
      },
      true
    )
    this.scroller.addEventListener('scroll', () => {
      this.scheduleRows()
      // details wider than the pane scroll sideways: the column header moves with the rows
      if (this.header.scrollLeft !== this.scroller.scrollLeft) this.header.scrollLeft = this.scroller.scrollLeft
    })
    this.scroller.addEventListener('keydown', (e) => this.onListKey(e))
    this.scroller.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('.rename-input')) return // typing in the in-place editor
      // (a button in the empty list's message: the list's own press would redraw it away before the click)
      if ((e.target as HTMLElement).closest('.list-empty .btn')) return
      this.onListMouseDown(e)
    })
    this.scroller.addEventListener('click', (e) => {
      if (this.editing) return
      // plain click (no drag, no modifier) on one of several selected rows → just that row, like Explorer
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      const down = this.mouseDownRow
      this.mouseDownRow = null
      // a Ctrl / Shift press on a selected item that did not become a drag: now it selects (see the mousedown)
      const mod = this.modClick
      this.modClick = null
      if (mod && !this.suppressClick && row && row === down && e.button === 0) {
        const ent = this.entryOf(row)
        if (ent && isSamePath(ent.path, mod.path)) {
          const i = this.indexOfRow(row, ent)
          if (mod.shift) this.selectRange(i, mod.ctrl)
          else this.toggle(i)
        }
        return
      }
      if (this.suppressClick || !row || row !== down || e.button !== 0 || e.shiftKey || e.ctrlKey) return
      if ((e.target as HTMLElement).closest('.chk')) return // the check box only toggles
      const ent = this.entryOf(row)
      if (ent && this.tab.selected.size > 1 && this.tab.selected.has(ent.path)) this.selectOnly(this.indexOfRow(row, ent))
      // 設定 → 操作 → シングルクリックで開く
      // (the second click of a habitual double-click must not open again, or open what landed under the pointer)
      if (ent && settings.singleClick && !e.altKey && e.detail === 1) {
        this.singleOpenAt = performance.now()
        this.openEntry(ent)
      }
    })
    this.scroller.addEventListener('dblclick', (e) => {
      this.cancelSlowRename()
      if (this.editing) return
      // single-click mode: a double-click's second half lands on what the first one opened — nothing more to do
      if (settings.singleClick && performance.now() - this.singleOpenAt < 800) return
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      if (row) {
        const ent = this.entryOf(row)
        // (the list moved between the two presses — results coming in, a new download on top: the second landed on
        // another item, which then opened. Only the item the double-click began on opens)
        if (!ent || ent.path !== this.firstPress) return
        // Alt+double-click: its properties, as Explorer's (it opened the item — a program ran)
        if (e.altKey) return this.showProperties()
        // one click already opened it; the check box is not a place to open from
        if (!settings.singleClick && !(e.target as HTMLElement).closest('.chk')) this.openEntry(ent)
        return
      }
      if ((e.target as HTMLElement).closest('.group-head')) return // a group's header is not the empty part
      // 設定 → 操作: the empty part of the list goes up a folder (not the scrollbar)
      const r = this.scroller.getBoundingClientRect()
      if (settings.dblClickUp && !this.isPage && !this.tab.search && e.clientX < r.left + this.scroller.clientWidth && e.clientY < r.top + this.scroller.clientHeight) this.up()
    })
    // Explorer: clicking the name of the item that is already the only selection starts renaming it (after the
    // double-click time, so a double-click still opens it)
    this.scroller.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      const ent = row ? this.entryOf(row) : undefined
      const candidate = this.renameCandidate
      this.renameCandidate = null
      if (!ent || !candidate || candidate !== ent.path || e.detail !== 1 || e.shiftKey || e.ctrlKey) return
      if (!(e.target as HTMLElement).closest('.name')) return
      this.cancelSlowRename()
      this.slowRenameTimer = setTimeout(() => {
        this.slowRenameTimer = null
        // only while the list still has the keyboard: a click into the filter box or the other pane in the meantime
        // means the user is typing somewhere else — an editor taking the focus would catch those keys as a new name
        if (document.activeElement !== this.scroller || !document.hasFocus()) return
        if (!this.editing && !this.inArchive && this.tab.selected.size === 1 && this.tab.selected.has(ent.path))
          this.beginInlineRename(this.view.findIndex((x) => x.path === ent.path))
      }, settings.tuning.renameClickMs)
    })
    this.scroller.addEventListener('scroll', () => this.cancelSlowRename())
    this.scroller.addEventListener('keydown', () => this.cancelSlowRename(), true)
    this.scroller.addEventListener('blur', () => this.cancelSlowRename())
    // middle click on a folder: open it in a new tab behind this one
    this.scroller.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault() // no autoscroll cursor
    })
    this.scroller.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      const ent = row ? this.entryOf(row) : undefined
      if (ent?.isDir) void this.openTab(ent.path, false)
    })
    // mouse back / forward buttons, anywhere in the pane
    this.root.addEventListener('mouseup', (e) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault()
        this.host.activate(this)
        if (e.button === 3) this.back()
        else this.forward()
      }
    })
    // Ctrl + wheel: step through the layouts (details → list → medium → large → extra large icons), like Explorer's
    // icon sizes (from 並べて表示 the steps start at 詳細)
    this.scroller.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey || this.isPage) return
        e.preventDefault()
        const now = performance.now()
        if (now - this.wheelAt < 180) return // one step per notch, not per wheel event
        this.wheelAt = now
        const i = Math.max(0, WHEEL_MODES.indexOf(this.tab.view))
        const next = WHEEL_MODES[Math.max(0, Math.min(WHEEL_MODES.length - 1, i + (e.deltaY < 0 ? 1 : -1)))]
        if (next !== this.tab.view) this.setView(next)
      },
      { passive: false }
    )
    // a name cut short by its column shows whole on hover (as in Explorer); set when the pointer comes, when its width
    // is known
    this.scroller.addEventListener('mouseover', (e) => {
      const nm = (e.target as HTMLElement).closest?.<HTMLElement>('.col-name .name')
      if (!nm || nm.closest('.row')?.hasAttribute('title')) return // (search hits carry their path already)
      if (nm.scrollWidth > nm.clientWidth) nm.title = nm.textContent ?? ''
      else nm.removeAttribute('title')
    })
    this.scroller.addEventListener('contextmenu', (e) => {
      // the in-place name editor: its own menu of cut / copy / paste (the main process's, for text boxes) — the item's
      // menu came up there, its 削除 included, and choosing anything ended the rename with what was typed so far
      if ((e.target as HTMLElement).closest('.rename-input')) return
      e.preventDefault()
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      const ent = row ? this.entryOf(row) : undefined
      if (ent) {
        const at = this.indexOfRow(row!, ent)
        if (!this.tab.selected.has(ent.path)) this.selectOnly(at)
        else if (this.tab.cursor !== at) {
          // the item right-clicked becomes the focused one, as in Explorer: what the menu offers for it (ここに展開…)
          // acted on the cursor's item instead, another archive of the selection
          this.tab.cursor = at
          this.tab.anchor = at
          this.renderList()
        }
        // Shift+right-click goes straight to Windows' own menu (with its extended verbs), like Windows 11
        if (e.shiftKey) void this.showNativeMenu(e.clientX, e.clientY, true)
        else this.showEntryMenu(e.clientX, e.clientY)
      } else {
        // the empty part: the menu is about the folder, and the selection goes (Explorer's way — kept, Alt+Enter showed
        // the selection's properties while the menu's 「プロパティ」 showed the folder's)
        if (this.tab.selected.size) {
          this.tab.selected.clear()
          this.renderList()
          this.host.cursorChanged(this)
        }
        if (e.shiftKey) void this.showNativeMenu(e.clientX, e.clientY, true, true)
        else this.showBackgroundMenu(e.clientX, e.clientY)
      }
    })
    // drag & drop
    this.scroller.addEventListener('dragstart', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      if (!row) return
      if (this.editing) return void e.preventDefault()
      const ent = this.entryOf(row)
      if (!ent) return void e.preventDefault()
      // an item inside an archive has no file for Windows to carry: it is taken out by a copy instead
      if (ent.virt) {
        e.preventDefault()
        return infoToast(t('書庫の中の項目はドラッグできません。右クリックの「書庫と同じフォルダーに取り出す」かコピー（Ctrl+C）で取り出してください'), 3500)
      }
      const paths = this.tab.selected.has(ent.path) ? this.selectedPaths : [ent.path]
      if (paths.some(isMtpPath)) {
        if (paths.some(mtpIsProtectedRoot) || !e.dataTransfer) return void e.preventDefault()
        draggedPaths = new Set(paths.map((p) => p.toLowerCase()))
        e.dataTransfer.effectAllowed = 'copyMove'
        e.dataTransfer.setData(MTP_DRAG_TYPE, JSON.stringify(paths))
        e.dataTransfer.setData('text/plain', paths.map((p) => baseName(p)).join('\n'))
        return
      }
      e.preventDefault()
      draggedPaths = new Set(paths.map((p) => p.toLowerCase()))
      api.shell.startDrag(paths)
    })
    this.scroller.addEventListener('dragend', () => {
      draggedPaths = null
    })
    this.scroller.addEventListener('dragover', (e) => {
      if (!hasDragPaths(e.dataTransfer)) return
      e.preventDefault()
      // (nothing goes into an archive)
      if (this.inArchive) return void (e.dataTransfer!.dropEffect = 'none')
      e.dataTransfer!.dropEffect = dropEffectFor(e)
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      const ent = row ? this.entryOf(row) : undefined
      // a folder being dragged is no place for itself: held a moment over its own row, it opened, and the drop there
      // did nothing
      const into = ent?.isDir && !draggedPaths?.has(ent.path.toLowerCase()) ? ent : undefined
      this.rows.querySelectorAll('.drop-target').forEach((r) => r.classList.remove('drop-target'))
      // a list of results or an MTP device root has no writable folder of its own — only a subfolder / storage row takes drops
      if ((this.tab.search || mtpIsDeviceRoot(this.tab.path)) && !into) {
        e.dataTransfer!.dropEffect = 'none'
        this.scroller.classList.remove('drop-here')
        this.springOver(null)
        return
      }
      if (row && into) row.classList.add('drop-target')
      this.scroller.classList.toggle('drop-here', !into)
      // held over a folder: it opens, and the drag goes on inside it (E2)
      const dir = into ? into.path : null
      this.springOver(dir && 'row:' + dir.toLowerCase(), () => dir && void this.navigate(dir), { x: e.clientX, y: e.clientY })
    })
    this.scroller.addEventListener('dragleave', (e) => {
      if (!this.scroller.contains(e.relatedTarget as Node)) {
        this.clearDropHints()
        this.springOver(null)
      }
    })
    // files dropped on the recycle bin page go into the bin (Shift: for good), as onto Explorer's ごみ箱 — there was no
    // drop there, and the window's own default said a drop would do something (R5)
    this.trash.root.addEventListener('dragover', (e) => {
      if (!hasDragPaths(e.dataTransfer) || draggingTab) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = binDropEffect(e)
      this.trash.root.classList.add('drop-here')
    })
    this.trash.root.addEventListener('dragleave', (e) => {
      if (!this.trash.root.contains(e.relatedTarget as Node)) this.trash.root.classList.remove('drop-here')
    })
    this.trash.root.addEventListener('drop', (e) => {
      e.preventDefault()
      this.trash.root.classList.remove('drop-here')
      draggedPaths = null
      void this.binDropped(readDragPaths(e.dataTransfer, api.pathsFromFiles), e.shiftKey)
    })
    this.scroller.addEventListener('drop', (e) => {
      e.preventDefault()
      this.springOver(null)
      const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
      const ent = row ? this.entryOf(row) : undefined
      const dest = ent?.isDir && !draggedPaths?.has(ent.path.toLowerCase()) ? ent.path : this.tab.path
      draggedPaths = null
      const paths = readDragPaths(e.dataTransfer, api.pathsFromFiles)
      this.clearDropHints()
      void this.dropPaths(paths, dest, e.ctrlKey ? 'copy' : e.shiftKey ? 'move' : null)
    })

    // path editing
    this.crumbs.addEventListener('click', (e) => {
      const s = (e.target as HTMLElement).closest<HTMLElement>('.crumb-sep')
      if (s?.dataset['of']) {
        e.stopPropagation()
        void this.subfolderMenu(s)
        return
      }
      const c = (e.target as HTMLElement).closest<HTMLElement>('.crumb')
      // (Ctrl: a new tab behind, as a folder's Ctrl+click is everywhere else — it opened in this tab)
      if (c?.dataset['path']) void (e.ctrlKey ? this.openTab(c.dataset['path'], false) : this.navigate(c.dataset['path']))
      else if (!c) this.beginPathEdit()
    })
    // the middle button on a part of the path: a new tab behind (it did nothing)
    this.crumbs.addEventListener('auxclick', (e) => {
      const c = (e.target as HTMLElement).closest<HTMLElement>('.crumb')
      if (e.button === 1 && c?.dataset['path']) void this.openTab(c.dataset['path'], false)
    })
    // files dropped on a part of the path go into that folder (as onto a folder in the list)
    this.crumbs.addEventListener('dragover', (e) => {
      if (!hasDragPaths(e.dataTransfer) || draggingTab) return
      const c = (e.target as HTMLElement).closest<HTMLElement>('.crumb[data-path]')
      this.crumbs.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'))
      if (!c || isPagePath(c.dataset['path']!) || mtpIsDeviceRoot(c.dataset['path']!)) return
      // the archive and the folders in it take nothing
      if (this.tab.archive && isInsideOf(c.dataset['path']!, this.tab.archive.file)) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = dropEffectFor(e)
      c.classList.add('drop-target')
      // held there: that folder opens (a way up while dragging)
      const to = c.dataset['path']!
      this.springOver(isSamePath(to, this.tab.path) ? null : 'crumb:' + to.toLowerCase(), () => void this.navigate(to))
    })
    this.crumbs.addEventListener('dragleave', (e) => {
      if (e.relatedTarget instanceof Node && this.crumbs.contains(e.relatedTarget)) return
      this.crumbs.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'))
      this.springOver(null)
    })
    this.crumbs.addEventListener('drop', (e) => {
      this.springOver(null)
      const c = (e.target as HTMLElement).closest<HTMLElement>('.crumb[data-path]')
      this.crumbs.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'))
      if (!c || isPagePath(c.dataset['path']!) || mtpIsDeviceRoot(c.dataset['path']!)) return
      e.preventDefault()
      const paths = readDragPaths(e.dataTransfer, api.pathsFromFiles)
      void this.dropPaths(paths, c.dataset['path']!, e.ctrlKey ? 'copy' : e.shiftKey ? 'move' : null)
    })
    this.crumbs.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      // (not the "…" of the hidden levels: it stands for no one folder — its menu opened a tab with no path at all, and
      // the pane could not draw it until that tab was closed)
      const c = (e.target as HTMLElement).closest<HTMLElement>('.crumb[data-path]')
      if (!c) return
      const p = c.dataset['path']!
      const page = isPagePath(p)
      showMenu(e.clientX, e.clientY, [
        { label: t('新しいタブで開く'), action: () => void this.openTab(p) },
        // (one pane: the other one is out of sight — it opened there unseen)
        ...(this.host.otherVisible() ? [{ label: t('反対側のペインで開く'), action: () => void this.host.other(this).navigate(p) }] : []),
        // (the home page, the recycle bin and MTP devices have no copyable filesystem path)
        ...(page || isMtpPath(p) ? [] : [{ separator: true }, { label: t('パスのコピー'), action: () => this.copyPaths(p) }])
      ])
    })
    this.pathInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return // IME is still converting
      // fast typing: the debounced fetch may lag behind the text — re-filter the cached names right now
      if ((e.key === 'Tab' || e.key === 'Enter') && this.suggestIndex < 0) this.syncSuggest() // a picked suggestion must survive
      const open = this.suggestItems.length > 0
      if (e.key === 'Enter') {
        e.stopPropagation()
        if (open && this.suggestIndex >= 0) this.acceptSuggestion(this.suggestIndex)
        void this.endPathEdit(true)
      } else if (e.key === 'Escape') {
        e.stopPropagation()
        if (open) this.closeSuggest() // first Esc: the list; second: the edit
        else void this.endPathEdit(false)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        e.stopPropagation()
        if (open) this.acceptSuggestion(this.suggestIndex >= 0 ? this.suggestIndex : 0)
        else {
          // nothing listed yet (Tab right after typing): fetch now, then take the first match
          if (this.suggestTimer) clearTimeout(this.suggestTimer)
          void this.updateSuggest().then(() => {
            if (this.suggestItems.length) this.acceptSuggestion(0)
          })
        }
      } else if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault()
        e.stopPropagation()
        const n = this.suggestItems.length
        this.suggestIndex = e.key === 'ArrowDown' ? (this.suggestIndex + 1) % n : (this.suggestIndex - 1 + n) % n
        this.renderSuggest()
      }
      // everything else bubbles so window-level shortcuts (Ctrl+W, Ctrl+T, …) keep working
    })
    this.pathInput.addEventListener('input', () => this.scheduleSuggest())
    // (a dialog coming up on its own — a copy in the background ending with a report — took the focus, not the user: the
    // path being typed stays, and the dialog gives the focus back to it — it was thrown away: R4)
    this.pathInput.addEventListener('blur', (e) => {
      if (isDialogOpen()) return
      // the window went behind another (Alt+Tab to copy the rest of a path): the edit waits — it was given up, and a
      // Ctrl+V back here made a text file in the list instead. Chromium gives the box the focus back with the window
      if (!document.hasFocus()) return
      // the focus went to another box (the search box, a card): it stays there — taking it back to the list made the
      // click need doing twice
      void this.endPathEdit(false, !e.relatedTarget)
    })
    // clicking a suggestion must not blur the input first (blur cancels the edit)
    this.suggest.addEventListener('mousedown', (e) => e.preventDefault())
    this.suggest.addEventListener('click', (e) => {
      const it = (e.target as HTMLElement).closest<HTMLElement>('.ps-item')
      if (it) this.acceptSuggestion(Number(it.dataset['i']))
    })

    // filter / search box
    // 入力しながら検索: not on the letters an IME is still converting (かな → 漢字) — when they are settled
    // the filter too, and the recycle bin page: every kana and every candidate of a conversion narrowed the list again,
    // emptied the selection and flashed 「一致する項目はありません」 (Chromium's last input of a conversion still says
    // it is composing: this is where its letters land)
    this.filterInput.addEventListener('compositionend', () => {
      // (a page narrows its own list, as the input does below: a search mode left from a folder started a search rooted
      // at "trash:" here, and the page's filter was gone — R5)
      if (this.tab.searchMode && !this.isPage) this.typedSearch()
      else this.filterTyped()
    })
    this.filterInput.addEventListener('input', (e) => {
      if ((e as InputEvent).isComposing) return
      if (this.tab.searchMode && !this.isTrash) return this.typedSearch()
      this.filterTyped()
    })
    this.filterInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      // Tab: on to the list, as ↓ goes — it went on to the box's mode button, and the next Enter switched to a search of
      // the subfolders (found again 2026-10-23)
      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        e.stopPropagation()
        if (this.isTrash) return this.trash.fromSearchBox()
        this.focus()
        if (!this.isPage && this.view.length > 0 && !this.tab.selected.size) this.selectOnly(Math.max(0, this.tab.cursor))
        return
      }
      // the recycle bin page: Esc takes the words away, Enter and ↓ go to its first match (as the folders' box does)
      if (this.isTrash && (e.key === 'Escape' || e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey) {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') {
          if (this.filterInput.value) this.clearFilterAndSearch()
          this.trash.focus()
        } else this.trash.fromSearchBox()
        return
      }
      if (e.key === 'Escape') {
        e.stopPropagation()
        const act = decideEscapeAction({
          searchKind: this.tab.search ? (this.tab.search.kind ?? 'search') : undefined,
          searchRunning: !!this.tab.search?.running,
          filter: this.tab.filter || this.filterInput.value,
          usage: false,
          hasCut: false
        })
        if (act === 'stop-search') this.stopSearch()
        else if (act === 'clear-filter-only') this.clearFilterOnly()
        else if (act === 'clear-filter-and-search' || this.tab.searchMode) this.clearFilterAndSearch()
        this.scroller.focus()
      } else if (e.key === 'Enter') {
        e.stopPropagation()
        clearTimeout(this.liveTimer)
        const s = this.tab.search
        // (found as it was typed, by Everything or the index: Enter goes to the results rather than asking again)
        if (this.tab.searchMode && s?.live && !s.running && !s.needWalk && !s.error && s.query === this.filterInput.value && this.view.length) {
          this.tab.cursor = Math.max(0, this.tab.cursor)
          this.scroller.focus()
          if (!this.tab.selected.size) this.selectOnly(this.tab.cursor)
          else this.renderList()
        } else if (this.tab.searchMode) void this.startSearch(this.filterInput.value)
        else if (this.view.length) {
          this.scroller.focus()
          if (!this.tab.selected.size) this.selectOnly(Math.max(0, this.tab.cursor))
          if (e.ctrlKey) this.openEntry(this.view[Math.max(0, this.tab.cursor)])
        }
      } else if (e.key === 'ArrowDown' && !e.shiftKey && !e.ctrlKey && !e.altKey && !this.tab.selected.size && this.view[this.tab.cursor]) {
        // typed, then ↓: the first match — the item the cursor waits on, unseen while the box has the keyboard (↓ moved
        // it on to the second, and Enter opened that one)
        e.preventDefault()
        e.stopPropagation()
        this.scroller.focus()
        this.goTo(this.tab.cursor)
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.stopPropagation()
        this.scroller.focus()
        this.onListKey(e)
      } else if (e.key.toLowerCase() === 'f' && e.ctrlKey && e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        this.toggleSearchMode()
      }
    })
    this.filterMode.addEventListener('click', () => this.toggleSearchMode())

    // tab bar
    this.tabBar.addEventListener('auxclick', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('.tab')
      if (t && e.button === 1) this.closeTab(Number(t.dataset['i']))
    })
    // tabs dragged along / between the strips, files dragged onto a tab (into its folder; hovering a moment switches
    // to it, as Explorer's tabs do)
    this.tabBar.addEventListener('dragover', (e) => {
      if (!e.dataTransfer) return
      // held near an end of a strip that does not fit: it scrolls on (dragover comes every 50 ms)
      const s = this.tabStrip
      if (s.scrollWidth > s.clientWidth) {
        const b = s.getBoundingClientRect()
        if (e.clientX < b.left + 32) s.scrollLeft -= 12
        else if (e.clientX > b.right - 32) s.scrollLeft += 12
      }
      if (draggingTab) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        this.markTabDrop(this.tabInsertIndex(e.clientX))
        return
      }
      if (!hasDragPaths(e.dataTransfer)) return
      const tabEl = (e.target as HTMLElement).closest<HTMLElement>('.tab')
      const i = tabEl ? Number(tabEl.dataset['i']) : -1
      const tab = this.tabs[i]
      // (only the marks: the hover timer runs on while the files stay over the same tab — dragover comes every 50 ms)
      this.clearTabDropMarks(tab?.id)
      // (nothing goes into an archive, MTP device root, nor onto the home page; onto the recycle bin's tab: into the bin)
      if (!tabEl || !tab || (isPagePath(tab.path) && !isTrashPath(tab.path)) || tab.archive || mtpIsDeviceRoot(tab.path)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = isTrashPath(tab.path) ? binDropEffect(e) : dropEffectFor(e)
      tabEl.classList.add('drop-target')
      if (this.tabHover?.id !== tab.id) {
        if (this.tabHover) clearTimeout(this.tabHover.timer)
        this.tabHover = {
          id: tab.id,
          timer: setTimeout(() => {
            const at = this.tabs.findIndex((x) => x.id === tab.id)
            if (at >= 0 && at !== this.active) this.switchTab(at)
          }, settings.tuning.dragHoverMs)
        }
      }
    })
    this.tabBar.addEventListener('dragleave', (e) => {
      if (e.relatedTarget instanceof Node && this.tabBar.contains(e.relatedTarget)) return
      this.clearTabDropMarks()
    })
    this.tabBar.addEventListener('drop', (e) => {
      e.preventDefault()
      const drag = draggingTab
      draggingTab = null
      if (drag) {
        const at = this.tabInsertIndex(e.clientX)
        this.clearTabDropMarks()
        this.receiveTab(drag.from, drag.id, at)
        return
      }
      const tabEl = (e.target as HTMLElement).closest<HTMLElement>('.tab')
      const tab = tabEl ? this.tabs[Number(tabEl.dataset['i'])] : undefined
      this.clearTabDropMarks()
      if (tab && isTrashPath(tab.path)) {
        draggedPaths = null
        return void this.binDropped(readDragPaths(e.dataTransfer, api.pathsFromFiles), e.shiftKey)
      }
      if (!tab || isPagePath(tab.path) || tab.archive || mtpIsDeviceRoot(tab.path)) return
      const paths = readDragPaths(e.dataTransfer, api.pathsFromFiles)
      void this.dropPaths(paths, tab.path, e.ctrlKey ? 'copy' : e.shiftKey ? 'move' : null)
    })
    this.tabBar.addEventListener('contextmenu', (e) => {
      const tabEl = (e.target as HTMLElement).closest<HTMLElement>('.tab')
      if (!tabEl) return
      e.preventDefault()
      const i = Number(tabEl.dataset['i'])
      const pinned = !!this.tabs[i]?.pinned
      const path = this.tabs[i]?.path
      if (path === undefined) return
      showMenu(e.clientX, e.clientY, [
        // (next to the tab right-clicked — it came next to the current one)
        { label: t('タブを複製'), action: () => void this.duplicateTab(i) },
        ...(this.host.otherVisible() ? [{ label: t('反対側のペインで開く'), action: () => void this.host.other(this).openTab(path) }] : []),
        { label: pinned ? t('タブの固定を外す') : t('タブを固定'), icon: G.pin, shortcut: keyLabel('pinTab', ''), action: () => this.togglePinTab(i) },
        ...(isPagePath(path) || isMtpPath(path) ? [] : [{ label: t('パスのコピー'), icon: G.link, action: () => this.copyPaths(path) }]),
        { separator: true },
        // (a pinned tab: Ctrl+W leaves it open — only this closes it, so no key is shown for it)
        { label: t('タブを閉じる'), shortcut: pinned ? undefined : keyLabel('closeTab', 'Ctrl+W'), action: () => this.closeTab(i, true) },
        { label: t('他のタブを閉じる'), disabled: this.tabs.length < 2, action: () => this.closeOthers(i) },
        { label: t('右側のタブを閉じる'), disabled: i >= this.tabs.length - 1, action: () => this.closeRight(i) }
      ])
    })

    api.search.onBatch((b) => {
      const t = this.tabs.find((x) => x.search?.id === b.id)
      if (!t || !t.search!.running) return
      rememberTypeNames(b.types)
      const incoming = entriesFromBatch(b)
      if (!incoming.length) return
      const first = !t.search!.hits.length
      t.search!.hits.push(...incoming)
      void this.ensurePhotoDates(t) // (the 撮影日時 column / sort / groups hold for hits too)
      if (t === this.tab) {
        // rows already on screen stay put (no icon flicker, clicks keep working)
        if (first) this.renderHitsNow()
        else this.scheduleHitsRender()
      }
    })
    api.search.onDone((d) => {
      const t = this.tabs.find((x) => x.search?.id === d.id)
      if (!t) return
      t.search!.running = false
      t.search!.scanned = d.scanned
      t.search!.truncated = d.truncated
      t.search!.indexed = !!d.indexed
      t.search!.everything = !!d.everything
      t.search!.needWalk = !!d.needWalk
      if (d.error) t.search!.error = d.error
      // the whole list, not just the status: with no hits the list still says 検索中…, and the last batch may still
      // be waiting for its turn
      if (t === this.tab) this.renderHitsNow()
    })
    // folder totals arrive asynchronously: patch the size cell in place and refresh the status line
    onSizeUpdate((p, s) => {
      const row = this.rowEls.get(p)
      const cell = row ? (this.rowRefs.get(row)?.sizeCell ?? row.querySelector<HTMLElement>('.col-size')) : null
      if (cell) {
        if (s) paintFolderSize(cell, s)
        else {
          cell.textContent = ''
          cell.classList.remove('dim', 'stale')
          cell.removeAttribute('title')
        }
      }
      // the status line sums the selection: only a selected folder matters, and one redraw per frame is plenty
      // (several totals report every 200 ms, and summing walks the whole selection)
      if (this.tab.selected.has(p)) this.scheduleStatus()
      if (this.tab.usage && !this.tab.search) this.scheduleUsage()
    })
  }

  private statusPending = false
  private scheduleStatus(): void {
    if (this.statusPending) return
    this.statusPending = true
    requestAnimationFrame(() => {
      this.statusPending = false
      this.renderStatus()
    })
  }

  /** Alt+S / menu: compute the total size of every selected folder (results stay cached for a minute). */
  computeSelectedSizes(): void {
    if (this.inArchive || this.inMtp) return // (a folder inside an archive or on MTP has no local tree to walk)
    for (const e of this.selectedEntries) if (e.isDir && !isMtpPath(e.path)) requestSize(e.path, true)
    this.renderStatus()
  }

  private clearDropHints(): void {
    this.rows.querySelectorAll('.drop-target').forEach((r) => r.classList.remove('drop-target'))
    this.scroller.classList.remove('drop-here')
  }

  /** Files held over one place (`key`) while dragging: `open` it after 高度な設定's time, as the tabs already did — a
   *  folder in the list, a part of the path (E2). Moving to another place starts over; null: off any. */
  private spring: { key: string; timer: number; at?: { x: number; y: number } } | null = null
  /** `at`: where the pointer is — the time is counted from when it came to rest there (it moves on: counted anew). A
   *  folder passed over slowly on the way to another one opened under the drag, and its rows became where it went (R5) */
  private springOver(key: string | null, open?: () => void, at?: { x: number; y: number }): void {
    const s = this.spring
    if (s?.key === key && (!at || !s.at || Math.hypot(at.x - s.at.x, at.y - s.at.y) <= SPRING_REST_PX)) return
    if (s) clearTimeout(s.timer)
    this.spring = null
    if (!key || !open) return
    this.spring = {
      key,
      at,
      timer: window.setTimeout(() => {
        this.spring = null
        open()
      }, settings.tuning.dragHoverMs)
    }
  }

  // ---------- tabs ----------
  /** Open `path` in a new tab next to the current one (or after the last, 設定 → 起動とウィンドウ). Resolves once
   *  its listing is loaded. */
  /** tabs opened behind the current one in a row (middle clicks on A, B, C): each goes after the one before, as in a
   *  browser — each went right after the current tab, and the row read C, B, A */
  private bgRun: { from: string; at: number } | null = null
  /** `at`: where the tab goes (a duplicate goes next to its original); else next to the current tab, or last */
  async openTab(path: string, activate = true, at?: number): Promise<boolean> {
    const t = newTab(path, this.tab?.view ?? 'details')
    const cur = this.tabs[this.active]
    const run = this.bgRun && cur && this.bgRun.from === cur.id && this.bgRun.at < this.tabs.length ? this.bgRun.at + 1 : null
    at ??= settings.newTabAtEnd ? this.tabs.length : !activate && run !== null ? run : this.active + 1
    this.bgRun = !activate && cur ? { from: cur.id, at } : null
    this.tabs.splice(at, 0, t)
    if (!activate && at <= this.active) this.active++
    this.newTabId = t.id // its first drawing slides it in (the tab strip is redrawn on every render)
    // (the tab that was showing, as switchTab asks after a splice: a duplicate of a tab to the left of it took its
    // number, and its scroll position — R5)
    if (activate) this.switchTab(at, cur ?? null)
    else {
      this.renderTabs()
      this.host.persist() // a background tab (middle click, Ctrl+Shift+Enter) is part of the session too
    }
    const ok = await this.load(t)
    // a new tab takes the keyboard, as Explorer's does: Ctrl+T left it on <body>, where the arrows and Enter did
    // nothing on its Home page until a click. Always, not only when the focus has left the pane: the list or the filter
    // box that had it is hidden now, and Chromium moves the focus off a hidden element only after this runs
    if (ok && activate && t === this.tab && this.host.isActive(this)) this.focus()
    return ok
  }
  /** タブを複製: the same folder in a new tab right after tab `i` */
  duplicateTab(i: number): Promise<boolean> {
    const src = this.tabs[i]
    return src ? this.openTab(src.path, true, i + 1) : Promise.resolve(false)
  }
  /** Remember the list's scroll position on the current tab (before the tab set is rearranged). */
  saveScroll(): void {
    const t = this.tabs[this.active]
    if (t) t.scrollTop = this.scroller.scrollTop
  }
  /**
   * Make tab `i` current. `prev` is the tab that was showing (defaults to the current index); pass it
   * explicitly after splicing `tabs`, otherwise the scroll position lands on a neighbour.
   */
  switchTab(i: number, prev: Tab | null = this.tabs[this.active] ?? null): void {
    if (i < 0 || i >= this.tabs.length) return
    if (i === this.active && prev === this.tabs[i]) return
    if (prev) prev.scrollTop = this.scroller.scrollTop
    closeMenu()
    this.active = i
    this.invalidate()
    this.applySearchMode(true)
    this.render()
    this.scroller.scrollTop = this.tab.scrollTop
    this.watchCurrent()
    this.host.persist()
    this.host.listChanged(this) // (another folder on show: フォルダーの比較 compares that one)
    // the list or home page that had the keyboard may have just gone out of sight (a home tab and a folder tab show
    // different ones): what is shown now takes it — left alone, Chromium put it on <body> (6 switches in 6)
    const had = document.activeElement
    if (this.host.isActive(this) && (!had || had === document.body || this.root.contains(had))) this.focus()
    // Lazy-load restored background tabs on first activation; otherwise refresh tabs that already loaded before
    if (!this.tab.search) {
      if (this.tab.deferred) void this.load(this.tab, false)
      else if (this.tab.loadSeq > 0) void this.refresh()
    }
  }
  /** closed tabs for Ctrl+Shift+T: where each stood and its 戻る / 進む — it came back next to the current tab with no
   *  history, and those of 他のタブを閉じる did not come back at all */
  private closedTabs: Array<{ path: string; at: number; view: ViewMode; history: string[]; historyIndex: number; pinned?: boolean }> = []
  private noteClosed(tb: Tab, at: number): void {
    // (pinned too: one closed from its menu came back unpinned — R5)
    this.closedTabs.push({ path: tb.path, at, view: tb.view, history: [...tb.history], historyIndex: tb.historyIndex, ...(tb.pinned ? { pinned: true } : {}) })
  }
  /** Ctrl+Shift+T remembers this many (高度な設定) */
  private trimClosed(): void {
    const over = this.closedTabs.length - settings.tuning.closedTabsMax
    if (over > 0) this.closedTabs.splice(0, over)
  }
  /** `force`: the tab's own menu's 閉じる — a pinned one closes then too (Ctrl+W, the middle button and the × do not) */
  closeTab(i: number, force = false): void {
    // (the way it closes: its own menu's タブを閉じる — the note sent to タブの固定を外す, which is another thing: R5)
    if (this.tabs[i]?.pinned && !force) return void infoToast(t('固定したタブは閉じません（閉じるときはタブの右クリック →「タブを閉じる」）'), 3000)
    if (this.tabs.length <= 1) {
      // the last one: a home tab takes its place, as when the last is dragged to the other pane (Ctrl+W did nothing:
      // R4). Ctrl+Shift+T brings it back. The home page itself stays
      const only = this.tabs[0]
      if (!only || isHomePath(only.path)) return
      if (only.search?.running) void api.search.cancel(only.search.id)
      this.noteClosed(only, 0)
      this.trimClosed()
      const home = newTab(HOME_PATH)
      this.tabs.splice(0, 1, home)
      void this.load(home)
      this.switchTab(0, null)
      return
    }
    const tb = this.tabs[i]
    const prev = this.tab
    if (tb.search?.running) void api.search.cancel(tb.search.id)
    this.noteClosed(tb, i)
    this.trimClosed()
    this.bgRun = null
    this.tabs.splice(i, 1)
    if (prev !== tb) {
      if (this.active > i) this.active--
      this.renderTabs()
      this.host.persist()
      return
    }
    this.switchTab(Math.min(i, this.tabs.length - 1), null)
  }
  /** Folders were renamed / moved (format.ts `pathMapper`): tabs showing them (or something inside them) follow,
   *  like Explorer's windows do. */
  remapTabs(fix: PathMap): void {
    let current = false
    for (const t of this.tabs) {
      const next = fix(t.path)
      t.history = t.history.map(fix)
      t.historyView = t.historyView?.map((v) => v && { ...v, cursor: v.cursor && fix(v.cursor), selected: v.selected.map(fix) })
      if (next !== t.path) {
        t.path = next
        if (t === this.tab) current = true
      }
    }
    if (current) {
      this.watchCurrent()
      this.renderTabs()
      this.renderPath()
      void this.refresh()
      this.host.persist()
    } else this.renderTabs()
  }
  reopenClosedTab(): void {
    const c = this.closedTabs.pop()
    if (!c) return
    const tb = newTab(c.path, c.view)
    tb.history = c.history.length ? c.history : [c.path]
    tb.historyIndex = Math.min(Math.max(0, c.historyIndex), tb.history.length - 1)
    if (c.pinned) tb.pinned = true
    // back where it stood — in place of the home tab that took the place of the last one closed
    const lone = this.tabs.length === 1 && this.isHome
    const at = lone ? 0 : Math.min(c.at, this.tabs.length)
    // (the tab showing now, taken before the splice: back to the left of it, its number pointed at its neighbour, and
    // its scroll position was written there — R5)
    const prev = lone ? null : this.tab
    this.tabs.splice(at, lone ? 1 : 0, tb)
    this.newTabId = tb.id
    this.orderPinned()
    this.switchTab(this.tabs.indexOf(tb), prev)
    void this.load(tb).then((ok) => {
      if (ok && tb === this.tab && this.host.isActive(this)) this.focus()
    })
  }
  invertSelection(): void {
    if (this.isTrash) return this.trash.invertSelection()
    const t = this.tab
    const next: string[] = []
    for (const e of this.view) if (!t.selected.has(e.path)) next.push(e.path)
    t.selected.replace(next)
    this.renderList()
  }
  deselectAll(): void {
    if (this.isTrash) return this.trash.deselectAll()
    this.tab.selected.clear()
    this.renderList()
  }
  closeOthers(i: number): void {
    const keep = this.tabs[i]
    const prev = this.tab
    // (pinned tabs stay: closing them is asked for one by one). Each can come back with Ctrl+Shift+T, as when closed one
    // by one — these did not
    this.tabs.forEach((x, k) => {
      if (x === keep || x.pinned) return
      if (x.search?.running) void api.search.cancel(x.search.id)
      this.noteClosed(x, k)
    })
    this.trimClosed()
    this.bgRun = null
    this.tabs = this.tabs.filter((t) => t === keep || t.pinned)
    const at = this.tabs.indexOf(prev)
    if (at >= 0) {
      this.active = at
      this.renderTabs()
      this.host.persist()
      return
    }
    this.switchTab(this.tabs.indexOf(keep), null)
  }
  /** タブを固定 / タブの固定を外す (F7): a pinned tab goes to the left, after the others pinned before it */
  togglePinTab(i: number): void {
    const tab = this.tabs[i]
    if (!tab) return
    this.bgRun = null
    tab.pinned = !tab.pinned
    this.orderPinned()
    this.renderTabs()
    this.host.persist()
  }
  /** pinned tabs first, the rest after, each in their order; the current tab stays current */
  private orderPinned(): void {
    const cur = this.tabs[this.active]
    const pinned = this.tabs.filter((x) => x.pinned)
    if (!pinned.length || this.tabs.slice(0, pinned.length).every((x) => x.pinned)) return
    this.tabs = [...pinned, ...this.tabs.filter((x) => !x.pinned)]
    this.active = Math.max(0, this.tabs.indexOf(cur))
  }
  /** 右側のタブを閉じる: every tab after `i` (each can come back with Ctrl+Shift+T, as when closed one by one). */
  closeRight(i: number): void {
    if (i < 0 || i >= this.tabs.length - 1) return
    const prev = this.tab
    // (a pinned one stays, as with 他のタブを閉じる)
    this.tabs.forEach((x, k) => {
      if (k <= i || x.pinned) return
      if (x.search?.running) void api.search.cancel(x.search.id)
      this.noteClosed(x, k)
    })
    this.trimClosed()
    this.bgRun = null
    this.tabs = this.tabs.filter((x, k) => k <= i || x.pinned)
    const stays = this.tabs.indexOf(prev)
    if (stays >= 0) {
      this.active = stays
      this.renderTabs()
      this.host.persist()
      return
    }
    this.switchTab(i, null)
  }
  nextTab(delta: number): void {
    this.switchTab((this.active + delta + this.tabs.length) % this.tabs.length)
  }

  // ---------- navigation ----------
  async navigate(path: string, push = true): Promise<void> {
    const t = this.tab
    const p = normalizePath(path)
    const from = t.path
    // the folder on show, opened again (its crumb, its item in the navigation pane, its own tray item): read again
    // where it stands — it started over at the top, with 読み込み中…, the selection and the filter gone
    if (push && isSamePath(from, p) && !t.search && !t.usage && !t.error && !t.loading && !isHomePath(p)) return this.refresh()
    // 戻る / 進む come back to where the list stood (they noted it before stepping); anything else starts at the top
    const back = push ? undefined : t.historyView?.[t.historyIndex]
    if (push) {
      // leaving search results (フラット表示, a ラベル's list) for a folder: they are kept at this step — 戻る comes back
      // to them
      if (t.search && !t.search.running && !t.usage) this.noteSearchState()
      else this.noteViewState()
    }
    if (t.search) this.exitSearch(false, false) // the new folder is listed below
    if (push && !isSamePath(t.path, p)) {
      t.history = t.history.slice(0, t.historyIndex + 1)
      t.historyView = t.historyView?.slice(0, t.historyIndex + 1)
      t.history.push(p)
      t.historyIndex = t.history.length - 1
      t.historyView ??= []
      t.historyIndex = trimTabHistory(t.history, t.historyView, t.historyIndex).historyIndex
    }
    for (const e of this.selectedEntries) if (e.isDir) cancelSize(e.path) // leaving: stop counting
    // 容量の内訳 ends on the way to the home page or the recycle bin: it stayed on there, so 戻る asked it to close (which
    // a page refuses) and did nothing, a folder opened from a card came up counting, and the folder left went on being
    // counted (R5)
    if (t.usage && isPagePath(p)) {
      dropWaiting(t.entries.filter((e) => e.isDir).map((e) => e.path), t)
      t.usage = false
    }
    // the address being typed is dropped, and the search box shows the new folder's (empty) filter — a 戻る pressed
    // while typing in either left the old text there: Enter in the address went back to where it came from, and the
    // box said "abc" over a list that was not filtered
    if (!isSamePath(t.path, p)) this.endEditing()
    t.path = p
    t.filter = ''
    if (!t.search) this.applySearchMode(true)
    t.selected.clear()
    t.cursor = -1
    t.anchor = -1
    t.scrollTop = back?.scrollTop ?? 0
    t.pendingView = back
    t.viewAuto = true
    closeMenu()
    const ok = await this.load(t)
    this.watchCurrent()
    // back at a step that had search results up when it was left: they come back as they were
    if (ok && back?.search && t === this.tab && !t.error && isSamePath(t.path, p)) this.restoreSearch(back)
    this.host.persist()
    if (ok && !t.error && !isPagePath(p) && t === this.tab) {
      this.host.visited(p)
      // (戻る / 進む too: back out of a subfolder is going up for 同期ナビゲーション — Backspace, Explorer's 戻る, left
      // the other pane inside the subfolder while Alt+↑ took it along)
      this.host.navigated(this, from, p)
    }
    // leaving the home page (or a hidden list) can strand the keyboard focus on <body>. A home card that had it (the
    // address bar gives it back to the page it opened on, a card is clicked) is still "in" this pane right now:
    // Chromium moves the focus off a hidden element only later — to <body> (7 times in 10 from the address bar)
    // Coming back to the home page (Backspace, the mouse's back button) is the same the other way: the list that had it
    // is hidden now, and the keys reached no card until one was clicked (R4)
    // (the recycle bin page the same way: between it, the home page and a list)
    const had = document.activeElement
    const shown = this.isHome ? this.home.root : this.isTrash ? this.trash.root : null
    const stranded = shown ? !shown.contains(had) : this.home.root.contains(had) || this.trash.root.contains(had)
    if (ok && t === this.tab && this.host.isActive(this) && (!this.root.contains(had) || stranded)) this.focus()
  }
  back(): void {
    const t = this.tab
    // a list in place of the folder (search results, フラット表示, a カラーラベル's items, 容量の内訳): 戻る goes back
    // to the folder first, as Explorer's does from its search results — not to the folder before it (R4)
    if (t.search) return this.clearFilterAndSearch()
    if (t.usage) return this.toggleUsage()
    if (t.historyIndex > 0) {
      this.noteViewState()
      t.historyIndex--
      void this.navigate(t.history[t.historyIndex], false)
    }
  }
  forward(): void {
    const t = this.tab
    if (t.historyIndex < t.history.length - 1) {
      this.noteViewState()
      t.historyIndex++
      void this.navigate(t.history[t.historyIndex], false)
    }
  }
  /** To step `i` of this tab's history at once (the list from 戻る / 進む's right click). */
  goHistory(i: number): void {
    const tab = this.tab
    if (i < 0 || i >= tab.history.length || i === tab.historyIndex) return
    // where the list stands is kept for this step, as for any other way of leaving it
    if (tab.search && !tab.search.running && !tab.usage) this.noteSearchState()
    else this.noteViewState()
    tab.historyIndex = i
    void this.navigate(tab.history[i], false)
  }
  /** The steps behind (`dir` -1) or ahead (1) of this tab, nearest first, under the button. */
  private historyMenu(e: MouseEvent, btn: HTMLElement, dir: -1 | 1): void {
    e.preventDefault()
    const tab = this.tab
    const items: MenuItem[] = []
    for (let i = tab.historyIndex + dir, n = 0; i >= 0 && i < tab.history.length && n < 15; i += dir, n++) {
      const p = tab.history[i]
      const at = i
      items.push({
        label: baseName(p) || p, // (a page by its name: ホーム, ごみ箱)
        shortcut: isPagePath(p) ? '' : (parentOf(p) ?? ''),
        img: isPagePath(p) ? undefined : iconEl(stubEntry(p, true, 0, true), 16),
        action: () => this.goHistory(at)
      })
    }
    if (!items.length) return
    const r = btn.getBoundingClientRect()
    showMenu(r.left, r.bottom + 4, items)
  }
  /** The search results up now, kept at this step of the history (their hits as they are, where the list stood). */
  private noteSearchState(): void {
    const t = this.tab
    if (!t.search) return
    const savedSearch = { ...t.search, hits: [...t.search.hits], running: false }
    const kept = forgottenHits.get(t.search)
    if (kept?.size) forgottenHits.set(savedSearch, new Map(kept))
    ;(t.historyView ??= [])[t.historyIndex] = {
      scrollTop: this.scroller.scrollTop,
      cursor: this.view[t.cursor]?.path,
      selected: [...t.selected],
      search: savedSearch,
      searchMode: !!t.searchMode
    }
    t.historyIndex = trimTabHistory(t.history, t.historyView, t.historyIndex).historyIndex
  }
  /** Search results kept by noteSearchState up again, over the folder just listed. */
  private restoreSearch(v: HistoryView): void {
    const t = this.tab
    if (!v.search) return
    const nextSearch = { ...v.search, hits: [...v.search.hits] }
    const kept = forgottenHits.get(v.search)
    if (kept?.size) forgottenHits.set(nextSearch, new Map(kept))
    t.search = nextSearch
    t.searchMode = !!v.searchMode
    this.invalidate()
    this.applySearchMode(true)
    const at = v.cursor ? this.view.findIndex((e) => e.path === v.cursor) : -1
    const shown = new Set(this.view.map((e) => e.path))
    t.selected.replace(v.selected.filter((x) => shown.has(x)))
    t.cursor = at >= 0 ? at : this.view.length ? 0 : -1
    t.anchor = t.cursor
    this.render()
    this.scroller.scrollTop = v.scrollTop
    this.markFilter()
    this.host.listChanged(this)
    this.host.cursorChanged(this)
  }
  /** Remember where the list stands at this step of the history (scroll, cursor, selection). Not for the home page, a
   *  search list or a listing still on its way: what was noted before stays. */
  private noteViewState(): void {
    const t = this.tab
    if (this.isPage || t.search || t.loading || t.error) return
    ;(t.historyView ??= [])[t.historyIndex] = {
      scrollTop: this.scroller.scrollTop,
      cursor: this.view[t.cursor]?.path,
      selected: [...t.selected]
    }
  }
  /** ファイルの場所を開く (a search / flat / label list): the item's folder in a new tab with the item selected. The list
   *  stays in its own tab to come back to — 戻る would not bring a search back. */
  async openLocation(path: string): Promise<void> {
    const dir = parentOf(path)
    if (!dir) return
    if ((await this.openTab(dir)) && isSamePath(this.tab.path, dir) && !this.tab.search) this.focusPath(path)
  }
  up(): void {
    const from = this.tab.path
    const p = upFrom(from)
    if (p === HOME_PATH) void this.navigate(p)
    else if (p) void this.navigate(p).then(() => this.focusName(baseName(from)))
  }
  /** 「最新の情報に更新」 from anywhere (F5, Ctrl+R, the ⟳ button, the menus, the palette): on search results, the search
   *  again — only F5 did that (R4), the others read the folder again and left the results as they were. */
  refreshOrSearch(): Promise<void> {
    const s = this.tab.search
    if (s && s.kind !== 'list' && !s.running) return this.startSearch(s.query)
    return this.refresh()
  }
  /**
   * Re-list the current folder in place. Overlapping calls (watcher bursts, an operation finishing) are coalesced
   * into one more run, and every caller in between waits for that run: `await refresh(); focusName(x)` must see
   * the listing that has x in it, and the extra run keeps the selection the caller made meanwhile.
   */
  refresh(keepSelection = true): Promise<void> {
    if (this.isHome) {
      void this.home.render()
      return Promise.resolve()
    }
    // the recycle bin read again (F5, ⟳, the menus)
    if (this.isTrash) return this.trash.render()
    if (this.editing) {
      this.refreshAfterEdit = true // don't pull the row out from under the editor
      return Promise.resolve()
    }
    // a folder being opened is about to be listed anyway; re-listing now would supersede that load and skip what
    // navigate() does once it lands (recent folders, 同期ナビ, the cursor)
    const t = this.tab
    if (opening.has(t)) return Promise.resolve()
    const cur = this.tabRefresh.get(t)
    if (cur) {
      cur.keepSelection = cur.keepSelection && keepSelection
      cur.again ??= cur.run.then(() => {
        const ks = cur.keepSelection
        cur.again = null
        cur.keepSelection = true
        return t === this.tab ? this.refresh(ks) : Promise.resolve()
      })
      return cur.again
    }
    const state: { run: Promise<void>; again: Promise<void> | null; keepSelection: boolean } = {
      run: Promise.resolve(),
      again: null,
      keepSelection: true
    }
    const run = this.relist(t, keepSelection).finally(() => {
      if (this.tabRefresh.get(t) === state) this.tabRefresh.delete(t)
    })
    state.run = run
    this.tabRefresh.set(t, state)
    return run
  }
  private readonly tabRefresh = new WeakMap<Tab, { run: Promise<void>; again: Promise<void> | null; keepSelection: boolean }>()
  /**
   * Re-list the folder. Whatever the user does while the listing is on its way (a click, an arrow key, scrolling)
   * stands: the selection, cursor and scroll position are read when the new listing lands, not before it was asked
   * for — restoring a snapshot from before would put back the old selection, and the next Delete would hit it.
   */
  private async relist(t: Tab, keepSelection: boolean): Promise<void> {
    const selectedBefore = new Set(t.selected)
    const ok = await this.load(t, true)
    if (!ok || t !== this.tab) return // superseded, or the user switched tabs meanwhile
    // (a search / flat / label list shows its hits: those in subfolders are there too — only the folder was re-read)
    const present = new Set([...t.entries, ...(t.search?.hits ?? [])].map((e) => e.path))
    // keepSelection false (after an operation that picks its own item): drop what was selected when it began — a
    // selection the user made meanwhile stays
    const sel = keepSelection ? t.selected : new Set([...t.selected].filter((p) => !selectedBefore.has(p)))
    const kept = [...sel].filter((p) => present.has(p))
    if (kept.length !== t.selected.size) {
      t.selected.replace(kept)
      this.renderList()
    }
  }

  /** Load `t.path` into `t`. Returns false when a newer load for the same tab was issued meanwhile. */
  async load(t: Tab, silent = false): Promise<boolean> {
    t.deferred = false
    const seq = ++t.loadSeq
    if (isPagePath(t.path)) {
      // the start page and the recycle bin have no listing: they draw themselves from settings + IPC
      t.entries = []
      t.error = null
      t.loading = false
      t.pendingView = undefined
      t.archive = null
      if (t === this.tab) {
        this.invalidate()
        this.render()
        this.host.listChanged(this) // (no folder to compare now)
      }
      return true
    }
    // "on its way" is a listing still to come in, the list empty: a re-list in the background keeps showing (and comparing,
    // and remembering the place of) the one it has. Set for those too, フォルダーの比較 dropped both panes' marks for a
    // moment at every copy or move, and leaving the folder then forgot where the list stood (R4)
    if (!silent) t.loading = true
    if (!silent) {
      // 容量の内訳: the folders of the one left that have not started counting would hold up the new one's
      if (t.usage) dropWaiting(t.entries.filter((e) => e.isDir).map((e) => e.path), t)
      // never show the previous folder's items under the new path while the listing is on its way
      t.entries = []
      t.error = null
      if (t === this.tab) {
        this.invalidate()
        this.render()
        this.host.listChanged(this) // (フォルダーの比較: the other pane's marks were against the folder left)
      }
    }
    if (!silent) opening.add(t)
    let res: Awaited<ReturnType<typeof api.fs.list>>
    try {
      res = await listFolder(t.path)
    } finally {
      if (!silent && seq === t.loadSeq) opening.delete(t)
    }
    if (seq !== t.loadSeq) return false // navigated / reloaded meanwhile: a newer response wins
    // the pane that shows this tab now: Ctrl+U may have swapped the panes' tabs while the listing was on its way
    const other = this.host.other(this)
    const shown: PaneView | null = t === this.tab ? this : other.tab === t ? other : null
    if (silent && shown?.editing) {
      // a background re-list must not rebuild the row that is being renamed; redo it afterwards
      shown.refreshAfterEdit = true
      t.loading = false
      return false
    }
    rememberTypeNames(res.types)
    const prev = t.entries
    const wasListed = !t.error && !t.loading
    t.entries = res.entries
    t.error = res.error ?? null
    // the folder this tab showed went away (deleted, moved, renamed from the other pane or another program): on to the
    // nearest folder above that is still there, as Explorer goes — it stayed on 「パスが見つかりません」 with 再試行
    if (silent && wasListed && t.error && !res.denied) void this.leaveGoneFolder(t)
    t.denied = !!res.error && !!res.denied
    t.archive = res.archive ?? null
    t.locked = !!res.locked
    if (res.archive) noteArchive(res.archive.file)
    t.loading = false
    if (t.viewAuto && !t.error) {
      // a freshly opened folder: its remembered view, or icons when it is mostly pictures / videos; its remembered
      // sort and grouping, or by name
      t.view = t.usage ? 'details' : viewForFolder(t.path, t.entries)
      if (!t.usage) {
        const s = sortForFolder(t.path)
        t.sortKey = s.key
        t.sortAsc = s.asc
        t.group = s.group ?? null
      }
      t.viewAuto = false
    }
    // 容量の内訳 carries on into the folder just opened: count its folders too
    if (t.usage) for (const e of t.entries) if (e.isDir && !e.isLink) requestSize(e.path, false, t)
    shown?.landed(t, silent, prev)
    if (!silent) t.pendingView = undefined // (not shown now: the tab opens at the top when it comes back)
    // Encrypted archive whose file names are locked: open the password prompt once automatically on navigation
    if (!silent && shown && t.locked && t.archive && !isDialogOpen()) {
      const key = t.archive.file.toLowerCase()
      if (this.autoUnlockTried.get(t) !== key) {
        this.autoUnlockTried.set(t, key)
        void shown.unlockShown()
      }
    } else if (!t.locked) {
      this.autoUnlockTried.delete(t)
    }
    return true
  }
  /** per-tab archive path already auto-prompted for unlock so cancelling doesn't loop */
  private autoUnlockTried = new WeakMap<Tab, string>()

  /** Active and background tabs whose drive or portable device is gone: move them back to the home page. */
  evictGoneDrives(isGone: (path: string) => boolean): void {
    let bgChanged = false
    for (const tab of [...this.tabs]) {
      if (isPagePath(tab.path) || !isGone(tab.path)) continue
      if (tab === this.tab) {
        void this.navigate(HOME_PATH)
      } else {
        if (tab.search?.running) void api.search.cancel(tab.search.id)
        tab.path = HOME_PATH
        tab.entries = []
        tab.error = null
        tab.archive = undefined
        tab.selected.clear()
        tab.search = null
        tab.history = [HOME_PATH]
        tab.historyIndex = 0
        tab.historyView = []
        bgChanged = true
      }
    }
    if (bgChanged) {
      this.renderTabs()
      this.host.persist()
    }
  }

  /** `t`'s folder is gone (load): open the nearest folder above it that exists, or Home if its drive/device went away. */
  private async leaveGoneFolder(tab: Tab): Promise<void> {
    const gone = tab.path
    if (isPagePath(gone) || tab.archive || isNetworkPath(gone) || (await api.fs.exists(gone))) return
    let up = parentOf(gone)
    while (up && !(await api.fs.exists(up))) up = parentOf(up)
    // (meanwhile the tab moved on, or another took its place)
    if (tab.path !== gone || !this.tabs.includes(tab)) return
    const dest = up ?? HOME_PATH
    infoToast(
      up
        ? t('表示していたフォルダーがなくなったため、{name} を開きました', { name: baseName(up) || up })
        : t('ドライブまたはデバイスが見つからなくなったため、ホームを開きました'),
      3000
    )
    if (tab === this.tab) await this.navigate(dest)
    else {
      tab.path = dest
      if (isHomePath(dest)) {
        tab.entries = []
        tab.error = null
      } else {
        void this.load(tab, true)
      }
      this.renderTabs()
    }
  }
  /** A listing of `t` (the tab this pane shows) came in: draw it. */
  private landed(t: Tab, silent: boolean, prev: Entry[]): void {
    void this.ensurePhotoDates(t) // (what is known already fills in before the rows are drawn)
    // a re-list (watcher, after an operation) keeps the rows that did not change: rebuilding every row replays
    // each thumbnail's fade-in, and reading a file for its thumbnail alone fires the watcher (last access time).
    // It keeps the scroll position the user has now, too (a shorter list would otherwise pull it up)
    const scrollTop = this.scroller.scrollTop
    if (silent) this.invalidateChanged(prev)
    else this.invalidate()
    // 戻る / 進む: the items that were selected and the one under the cursor, where they still are
    const back = silent ? undefined : t.pendingView
    if (!silent) t.pendingView = undefined
    if (back) {
      const at = new Map(this.view.map((e, i) => [e.path.toLowerCase(), i]))
      const index = (p: string | undefined): number => (p === undefined ? -1 : at.get(p.toLowerCase()) ?? -1)
      t.selected.replace(back.selected.map(index).filter((i) => i >= 0).map((i) => this.view[i].path))
      t.cursor = t.anchor = index(back.cursor)
    }
    if (t.cursor < 0 && this.view.length && !silent) t.cursor = 0
    this.render()
    if (silent) this.scroller.scrollTop = scrollTop // after render: the spacer has its new height
    else {
      this.scroller.scrollTop = t.scrollTop
      // (the folder may be shown another way now, or have changed: the cursor stays in sight)
      if (back && t.cursor >= 0) this.scrollIntoView(t.cursor)
      // replay the "rise" animation for the new folder
      this.scroller.classList.remove('enter')
      void this.scroller.offsetWidth
      this.scroller.classList.add('enter')
      benchMark('em:listed', { path: t.path, n: t.entries.length })
    }
    this.host.listChanged(this)
  }

  private watchCurrent(): void {
    this.unwatchChanged?.()
    const p = this.tab.path
    // (a folder inside an archive has no folder of its own on the disk to watch)
    if (isPagePath(p) || this.tab.archive) {
      this.unwatchChanged = null
      return
    }
    void api.fs.watch(p)
    const off = api.fs.onChanged((dir) => {
      if (isSamePath(dir, this.tab.path) && !this.tab.search) void this.refresh()
    })
    this.unwatchChanged = () => {
      off()
      void api.fs.unwatch(p)
    }
  }

  /** Select the item named `name` in this folder. A search / flat / label list holds items from many folders: there the
   *  name is taken as one directly in the tab's folder (focusPath is the exact way). */
  focusName(name: string): void {
    this.focusPath(joinPath(this.tab.path, name))
  }
  /** Select the item at `path` (and show it). */
  focusPath(path: string): void {
    const i = this.view.findIndex((e) => isSamePath(e.path, path))
    if (i >= 0) {
      this.selectOnly(i)
      this.scrollIntoView(i)
    }
  }

  focus(): void {
    if (this.isHome) this.home.focus()
    else if (this.isTrash) this.trash.focus()
    else this.scroller.focus({ preventScroll: true })
  }
  /**
   * A press on `el` (a part of this pane that is no place to type: the column headers, the breadcrumbs, the status
   * bar's view buttons) leaves the keyboard with the list — or gives it to it, when the press made this pane the active
   * one. Chromium moved the focus to <body> (a header, a crumb) or onto the button, and ↑↓ Enter Delete did nothing in
   * the list until it was clicked; Enter pressed the view button again.
   */
  private keepListFocus(el: HTMLElement): void {
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 2) return
      e.preventDefault()
      if (!this.root.contains(document.activeElement) || document.activeElement === document.body) this.focus()
    })
  }
  /** Redraw the start page if this pane is showing it (favorites / recent / tray changed). */
  refreshHome(): void {
    if (this.isHome) void this.home.render()
  }

  // ---------- path edit ----------
  /** what a relative path typed in the address bar is relative to (the home page has no folder: the user's) */
  private get baseDir(): string {
    return this.isPage ? this.host.homePath() : this.tab.path
  }
  /** The address being typed is given up (the folder changes under it): the box closes, the keyboard to the list. */
  endEditing(): void {
    if (!this.pathBar.classList.contains('editing')) return
    const had = document.activeElement === this.pathInput
    this.pathBar.classList.remove('editing')
    this.closeSuggest()
    if (had) this.focus()
  }
  beginPathEdit(): void {
    this.pathInput.value = this.isPage ? '' : this.tab.path // home: and trash: are no folders to edit
    this.pathBar.classList.add('editing')
    this.pathInput.focus()
    this.pathInput.select()
  }
  /**
   * Commit: the text may be relative, contain %ENV% or ~, or point at a file (then the file opens and
   * the pane stays where it is).
   */
  private async endPathEdit(commit: boolean, refocus = true): Promise<void> {
    if (!this.pathBar.classList.contains('editing')) return
    this.pathBar.classList.remove('editing')
    this.closeSuggest()
    const typed = this.pathInput.value
    if (refocus) this.focus() // (the home page has no list to focus: its own cards take it)
    if (!commit || !typed.trim()) return
    // the recycle bin by Windows' name for it (shell:RecycleBinFolder, its CLSID): its page
    if (isRecycleBinName(typed)) return void (this.isTrash ? this.refresh() : this.navigate(TRASH_PATH))
    const r = await api.fs.resolve(typed, this.baseDir)
    // its shown name (ごみ箱, Recycle Bin) too, as Explorer's address bar takes it — unless a folder here has that name
    if (r.kind === 'missing' && isRecycleBinName(typed, true)) return void (this.isTrash ? this.refresh() : this.navigate(TRASH_PATH))
    // a file inside an archive is taken out first, as when it is opened from the list
    if (r.kind === 'file' && r.virt) return void this.openFromArchive({ ...stubEntry(r.path, false), virt: true })
    // (an archive typed in opens as a folder, as a double click does — and as Explorer's address bar opens a zip)
    if (r.kind === 'dir' || (r.kind === 'file' && isArchiveExt(extOf(r.path)))) {
      if (!isSamePath(r.path, this.tab.path)) void this.navigate(r.path)
    } else if (r.kind === 'file') {
      if (isMtpPath(r.path)) void this.openMtpFile(r.path, false)
      else
        void api.shell
          .open(r.path)
          .then((err) => {
            if (err) void alert(t('開けませんでした'), err)
          })
          .catch((err: Error) => void alert(t('開けませんでした'), err.message))
    } else if (r.kind === 'missing' && /^(cmd|powershell|pwsh|wt)(\.exe)?$/i.test(typed.trim()) && !this.isPage && !this.inArchive && !this.inMtp) {
      // a terminal's name (cmd, powershell, wt) and no folder of that name: a terminal here, as Explorer's address bar
      // opens one ("パスが見つかりません" before). Only these names: the bar runs nothing else
      openTerminal(this.tab.path)
    } else {
      // a folder that exists but may not be opened (System Volume Information) is not "not found"
      if (r.kind === 'denied') await alert(t('{path} にアクセスできません', { path: r.path }), t('アクセスが拒否されました'))
      else await alert(t('パスが見つかりません'), r.path)
      // and the text comes back to be put right (a typo meant typing it all again), as in Explorer
      if (this.pathBar.isConnected) {
        this.beginPathEdit()
        this.pathInput.value = typed
        this.pathInput.setSelectionRange(typed.length, typed.length)
      }
    }
  }

  // ---------- path completion ----------
  private scheduleSuggest(): void {
    if (this.suggestTimer) clearTimeout(this.suggestTimer)
    this.suggestTimer = setTimeout(() => void this.updateSuggest(), 60)
  }
  private splitTyped(): { dirPart: string; prefix: string } {
    const text = this.pathInput.value
    const cut = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'))
    return { dirPart: cut >= 0 ? text.slice(0, cut + 1) : '', prefix: text.slice(cut + 1).toLowerCase() }
  }
  private filterSuggest(dirPart: string, prefix: string, names: Array<{ name: string; isDir: boolean; hidden?: boolean }>): void {
    let items = names
      .filter((n) => n.name.toLowerCase().startsWith(prefix) && (settings.showHidden || !n.hidden))
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'ja'))
      .slice(0, 12)
      .map((n) => ({ ...n, full: dirPart + n.name }))
    // the exact name alone is no suggestion
    if (items.length === 1 && items[0].name.toLowerCase() === prefix) items = []
    this.suggestItems = items
    this.suggestIndex = -1
    this.renderSuggest()
  }
  /** Re-filter from the cache without waiting for the debounced fetch (Tab / Enter right after typing). */
  private syncSuggest(): void {
    const { dirPart, prefix } = this.splitTyped()
    if (this.suggestCache && this.suggestCache.dirPart.toLowerCase() === dirPart.toLowerCase()) {
      this.filterSuggest(dirPart, prefix, this.suggestCache.names)
    }
  }
  private async updateSuggest(): Promise<void> {
    const seq = ++this.suggestSeq
    const { dirPart, prefix } = this.splitTyped()
    try {
      const dir = await api.fs.resolve(dirPart || '.', this.baseDir)
      if (seq !== this.suggestSeq) return
      if (dir.kind !== 'dir') throw new Error('not a dir')
      const names = await api.fs.listNames(dir.path)
      if (seq !== this.suggestSeq) return
      this.suggestCache = { dirPart, names }
      this.filterSuggest(dirPart, prefix, names)
    } catch {
      this.suggestCache = null
      this.suggestItems = []
      this.suggestIndex = -1
      this.renderSuggest()
    }
  }
  private renderSuggest(): void {
    this.suggest.replaceChildren()
    this.suggest.classList.toggle('open', this.suggestItems.length > 0)
    this.suggestItems.forEach((it, i) => {
      const row = h('div', 'ps-item' + (i === this.suggestIndex ? ' hover' : ''), { 'data-i': String(i) })
      row.append(iconEl(stubEntry(it.full, it.isDir)), h('span', 'ps-name', {}, it.name))
      this.suggest.append(row)
    })
  }
  private acceptSuggestion(i: number): void {
    const it = this.suggestItems[i]
    if (!it) return
    this.pathInput.value = it.full + (it.isDir ? '\\' : '')
    this.pathInput.setSelectionRange(this.pathInput.value.length, this.pathInput.value.length)
    this.closeSuggest()
    if (it.isDir) this.scheduleSuggest() // keep going into the folder
  }
  private closeSuggest(): void {
    if (this.suggestTimer) clearTimeout(this.suggestTimer)
    this.suggestTimer = null
    this.suggestSeq++
    this.suggestItems = []
    this.suggestIndex = -1
    this.suggest.replaceChildren()
    this.suggest.classList.remove('open')
  }

  // ---------- filter & search ----------
  focusFilter(): void {
    // (the recycle bin page has the box too: it narrows the bin, as Explorer's does)
    if (this.isHome) return
    this.filterInput.focus()
    this.filterInput.select()
  }
  /** Reflect the current tab's filter / search mode in the box (class, placeholder, icon, value). */
  private applySearchMode(force = false): void {
    const tab = this.tab
    // (the recycle bin is narrowed, never searched below)
    const on = !!tab?.searchMode && !this.isTrash
    this.filterWrap.classList.toggle('search', on)
    const where = !tab || this.isHome ? '' : this.isTrash ? t('ごみ箱') : baseName(tab.path)
    this.filterInput.placeholder = on ? t('{where} とサブフォルダーを検索（Enter）', { where }) : t('{where} を絞り込み', { where })
    // what the filter understands besides a part of the name
    this.filterInput.title = on ? '' : t('名前の一部のほか、*.jpg　ext:png　kind:画像　size:>10MB　date:今日　label:赤 のように書けます')
    this.filterMode.replaceChildren(svg(on ? ICON.subfolders : ICON.search))
    // 中身も検索 only means something when searching subfolders through the index
    this.contentBtn.hidden = !on || !feature('indexSearch')
    // while the user is typing in the box, leave the text alone — unless the tab underneath changed
    if (tab && (force || document.activeElement !== this.filterInput)) this.filterInput.value = on ? (tab.search?.query ?? '') : tab.filter
    this.markFilter()
  }
  /**
   * A filter or a search in force shows: the box is underlined and offers ×, and the tab says so too — coming back to a
   * tab left filtered, its files looked gone.
   */
  private markFilter(): void {
    const tab = this.tab
    this.filterWrap.classList.toggle('active', !!tab && !this.isHome && (tab.searchMode && !this.isTrash ? !!tab.search : !!tab.filter))
    this.renderTabs()
  }
  toggleSearchMode(): void {
    const tab = this.tab
    // (the recycle bin page: its box narrows the bin, there is nothing below it to search)
    if (this.isTrash) return this.focusFilter()
    // (inside an archive the filter box narrows the folder shown; searching below it would walk the disk)
    if (!tab.searchMode && this.notInArchive(t('書庫の中ではサブフォルダーの検索はできません（絞り込みは使えます）'))) return
    tab.searchMode = !tab.searchMode
    if (!tab.searchMode && tab.search) this.exitSearch(true)
    // into search with words in the filter box: they are what is looked for, below this folder too — at once (they were
    // thrown away and had to be typed again: R4). The filter itself goes (it went on narrowing the list unseen)
    const carried = tab.searchMode && !tab.search ? tab.filter : ''
    if (tab.searchMode && tab.filter) {
      tab.filter = ''
      this.invalidateView()
      this.renderList()
    }
    this.applySearchMode()
    this.filterInput.value = tab.searchMode ? (tab.search?.query ?? carried) : tab.filter
    this.focusFilter()
    if (carried.trim()) void this.startSearch(carried)
  }
  /** パスのコピー: the paths (one a line) to the clipboard, and a word that they went (nothing was said: R4). */
  copyPaths(text: string): void {
    if (!text) return
    if (text.split(/\r?\n/).some(isMtpPath)) {
      infoToast(t('ポータブル デバイスのパスはコピーできません'), 3500)
      return
    }
    void api.shell.copyText(text).then(() => infoToast(t('パスをコピーしました'), 1500))
  }
  /** The filter's words, searched for below this folder too (the button under a filter that found nothing). */
  searchBelow(words: string): void {
    const tab = this.tab
    if (tab.searchMode || this.inArchive || !words.trim()) return
    // (the search box takes them: toggleSearchMode carries the filter's words over and starts)
    if (tab.filter !== words) tab.filter = words
    this.toggleSearchMode()
  }
  /** Ctrl+@ / Ctrl+`: a terminal in the folder shown (a folder inside an archive is no place one can start in). */
  openTerminalHere(): void {
    if (this.isPage || this.notInArchive(t('書庫の中のフォルダーではターミナルを開けません')) || this.notInMtp(t('ポータブル デバイスではターミナルを開けません'))) return
    openTerminal(this.tab.path)
  }
  /** Inside an archive: say why `message` cannot be done here (each its own reason — not the read-only notice, which
   *  speaks of taking items out: R4) and give true. */
  notInArchive(message: string): boolean {
    if (!this.inArchive) return false
    infoToast(message, 3500)
    return true
  }
  /**
   * 入力しながら検索: a moment after the typing stops, the words are looked for where Everything or Windows' index
   * answer at once — a walk through the folders waits for Enter (it would read the disk again at every key). The box
   * emptied, the folder is back (still in search mode).
   */
  private liveTimer = 0
  private typedSearch(): void {
    clearTimeout(this.liveTimer)
    const tab = this.tab
    const q = this.filterInput.value
    if (!q.trim()) {
      if (tab.search && tab.search.kind !== 'list') this.exitSearch(true)
      return
    }
    // one letter of the alphabet matches most of a drive: from two (one kanji or kana is a word already)
    if (/^[\x20-\x7e]$/.test(q.trim())) return
    this.liveTimer = window.setTimeout(() => {
      if (this.tab !== tab || !tab.searchMode || this.filterInput.value !== q) return
      void this.startSearch(q, false, true)
    }, settings.tuning.liveSearchMs)
  }

  /** Search the folder and its subfolders: from Windows' index where it covers the folder (instant, and the file
   *  contents with 中身も検索), otherwise by walking. `walkAll` skips the index (「すべてのフォルダーを検索」). `live`:
   *  started by the typing — Everything and the index only, no walk. */
  private async startSearch(query: string, walkAll = false, live = false): Promise<void> {
    const tab = this.tab
    // (nothing below the home page or the recycle bin to search: rooted at "home:" / "trash:", R5)
    if (!query.trim() || this.isPage) return
    if (!live) clearTimeout(this.liveTimer)
    if (tab.search?.running) await api.search.cancel(tab.search.id)
    tab.search = { id: uid(), query, running: true, hits: [], scanned: 0, truncated: false, ...(live ? { live: true } : {}) }
    tab.filter = '' // a leftover filter must not silently narrow the search results
    tab.selected.clear()
    tab.cursor = -1
    tab.anchor = -1
    this.invalidate()
    this.render()
    this.markFilter()
    this.host.listChanged(this)
    await api.search.start({
      id: tab.search.id,
      root: tab.path,
      query,
      maxResults: settings.tuning.searchMax,
      includeHidden: settings.showHidden,
      content: this.searchContent,
      // 設定 → 機能: Everything and Windows' index can each be left out (with both off, every search walks)
      useEverything: !walkAll && feature('everything'),
      useIndex: !walkAll && feature('indexSearch'),
      foldKana: foldKana(),
      ...(live ? { live: true } : {})
    })
  }
  /** 中身も検索: match file contents too (Windows' index only) */
  private searchContent = false
  private contentBtn = h('button', 'filter-content', { title: t('ファイルの中身も検索（Windows のインデックス対象の場所だけ）') }, svg('M3.5 1.5h6l3 3v10h-9zM5.5 8h5M5.5 10.5h5M5.5 5.5h2'))

  /** フラット表示: every file below this folder in one list (the 場所 under each name); again or Esc returns. */
  async toggleFlat(): Promise<void> {
    const tab = this.tab
    if (tab.search?.flat) return this.clearFilterAndSearch()
    if (this.isPage || this.notInArchive(t('書庫の中ではフラット表示はできません'))) return
    if (tab.search?.running) void api.search.cancel(tab.search.id)
    const id = uid()
    tab.search = { id, query: t('フラット表示'), running: true, hits: [], scanned: 0, truncated: false, kind: 'list', flat: true }
    tab.searchMode = false
    tab.filter = ''
    tab.selected.clear()
    tab.cursor = -1
    tab.anchor = -1
    this.applySearchMode(true)
    this.invalidate()
    this.render()
    this.host.listChanged(this)
    await api.search.start({ id, root: tab.path, query: '', maxResults: 50000, includeHidden: settings.showHidden, mode: 'flat' })
  }

  /**
   * 容量の内訳: this folder's items by the room they take — folders' totals counted in the background, the biggest
   * first, a bar for each one's share. Opening a folder keeps the mode (drill down); again or Esc ends it.
   */
  toggleUsage(): void {
    const tab = this.tab
    if (this.isPage || (!tab.usage && (this.notInArchive(t('書庫の中では容量の内訳は使えません')) || this.notInMtp(t('ポータブル デバイスでは容量の内訳は使えません'))))) return
    tab.usage = !tab.usage
    if (tab.usage) {
      if (tab.view !== 'details') tab.view = 'details' // the bars live in the details rows (not remembered)
      this.requestUsage()
    } else dropWaiting(tab.entries.filter((e) => e.isDir).map((e) => e.path), tab)
    this.invalidateView()
    this.render()
  }
  private requestUsage(): void {
    for (const e of this.tab.entries) if (e.isDir && !e.isLink) requestSize(e.path, false, this.tab)
  }
  /** size an item takes: a folder's counted total (-1 while unknown), a file's own size */
  private usageOf(e: Entry): number {
    if (!e.isDir) return e.size
    if (e.isLink) return 0 // a link or junction takes no room of its own (and is never counted: no loops)
    return folderSize(e.path)?.bytes ?? -1
  }
  private usageTotal = 0
  private usageTimer: ReturnType<typeof setTimeout> | null = null
  /** totals arrive one folder at a time: re-sort at most every 400 ms */
  private scheduleUsage(): void {
    if (this.usageTimer) return
    this.usageTimer = setTimeout(() => {
      this.usageTimer = null
      if (!this.tab.usage || this.tab.search) return
      this.invalidateView()
      this.renderList()
    }, 400)
  }
  /** the share bar and percentage on a details row (usage mode) */
  private applyUsage(row: HTMLElement, e: Entry, refs?: RowRefs): void {
    const on = !!this.tab.usage && !this.tab.search && this.tab.view === 'details'
    row.classList.toggle('usage', on)
    const cell = refs ? refs.sizeCell : row.querySelector<HTMLElement>('.col-size')
    if (!on) {
      if (cell && cell.dataset['pct'] !== undefined) delete cell.dataset['pct']
      return
    }
    const u = this.usageOf(e)
    const pct = this.usageTotal > 0 && u > 0 ? u / this.usageTotal : 0
    row.style.setProperty('--pct', String(pct))
    if (cell) {
      const next = u < 0 ? '…' : pct >= 0.001 ? `${(pct * 100).toFixed(pct >= 0.1 ? 0 : 1)}%` : ''
      if (cell.dataset['pct'] !== next) cell.dataset['pct'] = next
    }
  }
  /** Stop an ongoing search/flat walk while keeping the results found so far. */
  private stopSearch(): void {
    const t = this.tab
    if (!t.search?.running) return
    t.search.running = false
    t.search.stopped = true
    void api.search.cancel(t.search.id)
    this.renderHitsNow()
  }
  /** Clear only the filter box (e.g. first Esc in flat/label list mode while keeping the list open). */
  private clearFilterOnly(): void {
    this.tab.filter = ''
    this.filterInput.value = ''
    this.markFilter()
    this.invalidateView()
    this.render()
    if (this.tab.cursor >= 0) this.scrollIntoView(this.tab.cursor)
  }
  private exitSearch(rerender: boolean, relist = true): void {
    const t = this.tab
    if (!t.search) return
    if (t.search.running) void api.search.cancel(t.search.id)
    t.search = null
    t.selected.clear()
    this.invalidate() // before reading `view`: the cache still holds the search hits
    t.cursor = this.view.length ? 0 : -1
    t.anchor = -1
    if (rerender) this.render()
    this.markFilter()
    this.host.listChanged(this)
    // the folder was not watched while the results were up: show what changed meanwhile
    if (relist) void this.refresh()
  }
  private clearFilterAndSearch(): void {
    this.tab.searchMode = false
    this.exitSearch(false)
    this.tab.filter = ''
    this.filterInput.value = ''
    this.applySearchMode()
    // (the recycle bin page: its list again, without reading the bins again)
    if (this.isTrash) return this.trash.filterChanged()
    this.invalidateView()
    this.render()
    if (this.tab.cursor >= 0) this.scrollIntoView(this.tab.cursor)
  }
  /** The words in the search box as a filter (not a search): the list narrowed by them, from its first match. */
  private filterTyped(): void {
    // the recycle bin page narrows its own list (it searches nothing below)
    if (this.isTrash) {
      this.tab.filter = this.filterInput.value
      this.trash.filterChanged()
      this.markFilter()
      return
    }
    this.tab.filter = this.filterInput.value
    this.invalidateView()
    this.tab.cursor = this.view.length ? 0 : -1
    this.tab.anchor = -1
    this.tab.selected.clear()
    // the matches from their first: scrolled down a long folder before typing, the list showed the middle of them
    this.scroller.scrollTop = 0
    this.tab.scrollTop = 0
    this.renderList()
    this.markFilter()
  }
  /** Search results are a list of their own: operations on them patch it (the folder listing does not cover it). */
  forgetHits(paths: string[]): void {
    const s = this.tabs.map((t) => t.search).filter((x) => !!x)
    if (!s.length) return
    const gone = new Set(paths.map((p) => p.toLowerCase().replace(/\\+$/, '')))
    // the hit itself, or a folder above it, among the gone: looked up by its own ancestors (every hit against every gone
    // path was 4 s for 5,000 of 50,000 flat-view items: R4)
    const under = (p: string): boolean => {
      const l = p.toLowerCase().replace(/\\+$/, '')
      for (let at = l.length; at > 0; at = l.lastIndexOf('\\', at - 1)) if (gone.has(l.slice(0, at))) return true
      return false
    }
    for (const t of this.tabs) {
      if (!t.search) continue
      const before = t.search.hits.length
      // (kept, to come back to the list if they come back: Ctrl+Z, the recycle bin page's 元の場所に戻す)
      let kept = forgottenHits.get(t.search)
      if (!kept) forgottenHits.set(t.search, (kept = new Map()))
      for (const e of t.search.hits) if (under(e.path)) kept.set(e.path.toLowerCase(), e)
      t.search.hits = t.search.hits.filter((e) => !under(e.path))
      if (t.search.hits.length !== before) {
        for (const p of [...t.selected]) if (under(p)) t.selected.delete(p)
        if (t === this.tab) {
          this.invalidateView()
          this.renderList()
        }
      }
    }
  }
  /** Items that left a list of results (deleted from it) and are back where they were — Ctrl+Z, 元の場所に戻す on the
   *  recycle bin page: on the list again (the toast said 元に戻しました, and the item was nowhere to be seen). Restoring
   *  a deleted folder brings back its forgotten descendant hits too. */
  bringBackHits(paths: string[]): void {
    if (!paths.length) return
    const restored = new Set(paths.map((p) => p.toLowerCase().replace(/\\+$/, '')))
    const under = (p: string): boolean => {
      const l = p.toLowerCase().replace(/\\+$/, '')
      for (let at = l.length; at > 0; at = l.lastIndexOf('\\', at - 1)) if (restored.has(l.slice(0, at))) return true
      return false
    }
    for (const t of this.tabs) {
      const kept = t.search ? forgottenHits.get(t.search) : undefined
      if (!t.search || !kept?.size) continue
      const have = new Set(t.search.hits.map((e) => e.path.toLowerCase()))
      const back: Entry[] = []
      for (const [k, e] of kept) {
        if (!under(e.path)) continue
        kept.delete(k)
        if (!have.has(k)) {
          have.add(k)
          back.push(e)
        }
      }
      if (!back.length) continue
      t.search.hits = [...t.search.hits, ...back]
      if (t === this.tab) {
        this.invalidateView()
        this.renderList()
      }
    }
  }
  /** Search hits (and flat / label lists) follow renames / moves: the renamed items themselves and everything found
   *  inside a renamed folder, which would otherwise point at paths that no longer exist. */
  renameHits(fix: PathMap): void {
    for (const t of this.tabs) {
      if (!t.search) continue
      let any = false
      const hits = t.search.hits
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i]
        const to = fix(h.path)
        if (to === h.path) continue
        const name = baseName(to)
        const dot = name.lastIndexOf('.')
        // a new entry, not the old one changed: what was worked out from the old name (the filter's folded name, kept
        // per entry) must not stay with it — the renamed item matched its old name and not its new one (R4)
        hits[i] = { ...h, path: to, name, ext: h.isDir || dot <= 0 ? '' : name.slice(dot).toLowerCase() }
        if (t.selected.delete(h.path)) t.selected.add(to)
        any = true
      }
      if (any && t === this.tab) {
        this.invalidate()
        this.renderList()
      }
    }
  }

  // ---------- view mode ----------
  setView(mode: ViewMode): void {
    const t = this.tab
    if (t.view === mode) return
    this.cancelInlineRename()
    // where the list stands: the cursor's item when it is in sight, else the first item in sight — the cursor's was
    // scrolled to whatever it was (scrolled down a folder of photos without a click, a bigger view went back to the top)
    const anchor = this.inSight(t.cursor) ? t.cursor : this.firstInSight()
    t.view = mode
    // the choice belongs to this folder (search results are a temporary list, not a folder)
    if (!this.isPage && !t.search) rememberFolderView(t.path, mode)
    void this.ensurePhotoDates(t) // (the details' 撮影日時 column)
    this.render()
    if (anchor === t.cursor && anchor >= 0) this.scrollIntoView(anchor)
    else if (anchor >= 0) {
      const g = this.geometry()
      this.scroller.scrollTop = Math.max(0, this.cellOf(g, anchor).y)
      this.renderRows()
    }
    this.host.persist()
  }
  /** Item `i`'s cell is at least partly in the list's sight. */
  private inSight(i: number): boolean {
    if (i < 0 || i >= this.view.length) return false
    const g = this.geometry()
    const y = ROWS_TOP + this.cellOf(g, i).y
    const top = this.scroller.scrollTop
    return y + g.cellH > top && y < top + this.scroller.clientHeight
  }
  /** The first item whose cell is in the list's sight (-1: an empty list). */
  private firstInSight(): number {
    const n = this.view.length
    if (!n) return -1
    const g = this.geometry()
    const top = this.scroller.scrollTop
    // (cells go down the list in order: a binary search over their tops)
    let lo = 0
    let hi = n - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (ROWS_TOP + this.cellOf(g, mid).y + g.cellH <= top) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  /** Current cell grid: column count and cell size, from the scroller's inner width. */
  private layout(): { cols: number; cellW: number; cellH: number } {
    const m = this.tab.view
    const w = Math.max(60, this.scroller.clientWidth - 12) // 6px margin each side
    const h = settings.density === 'compact' && CELL_COMPACT[m] ? CELL_COMPACT[m] : CELL[m].h
    if (m === 'details') return { cols: 1, cellW: w, cellH: h }
    const cols = Math.max(1, Math.floor(w / CELL[m].minW))
    return { cols, cellW: w / cols, cellH: h }
  }

  /**
   * Where everything sits: the view as bands — a header (グループで表示) and the band's rows of cells. Not grouped,
   * it is one band without a header, and positions are the plain grid (row = i / cols). Every position the list
   * works with (drawing, scrolling to an item, the rubber band, the arrow keys) comes from here.
   */
  private geometry(): Geometry {
    const { cols, cellW, cellH } = this.layout()
    const v = this.view // (fills groupCache)
    const groups = this.groupCache
    if (!groups) {
      const rows = Math.ceil(v.length / cols)
      return { cols, cellW, cellH, headH: 0, bands: [{ label: '', start: 0, count: v.length, top: 0, rows }], height: rows * cellH }
    }
    let top = 0
    const bands = groups.map((g) => {
      const rows = Math.ceil(g.count / cols)
      const b = { label: g.label, start: g.start, count: g.count, top, rows }
      top += GROUP_HEAD_H + rows * cellH
      return b
    })
    return { cols, cellW, cellH, headH: GROUP_HEAD_H, bands, height: top }
  }
  /** The band holding item `i` (binary search on the bands' starts). */
  private bandOf(g: Geometry, i: number): number {
    let lo = 0
    let hi = g.bands.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (g.bands[mid].start <= i) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  /** Item `i`'s cell: its top-left corner in the list's content. */
  private cellOf(g: Geometry, i: number): { x: number; y: number } {
    const b = g.bands[this.bandOf(g, i)]
    const local = i - b.start
    return { x: (local % g.cols) * g.cellW, y: b.top + g.headH + Math.floor(local / g.cols) * g.cellH }
  }
  /** The item the Up / Down arrow goes to from `i`: the same column a row away — across a group header into the next
   *  (or previous) group, and onto the last item when that row is shorter. */
  private vertical(i: number, dir: 1 | -1, g: Geometry = this.geometry()): number {
    if (!this.view.length || !g.bands.length) return -1
    if (i < 0) return 0
    const bi = this.bandOf(g, i)
    const b = g.bands[bi]
    const local = i - b.start
    const row = Math.floor(local / g.cols)
    const col = local % g.cols
    // (in the top or the bottom row it stays, as in Explorer: ↑ in the first row of icons went to the first item, ↓ in
    // the last row to the last one)
    if (dir > 0) {
      if (row + 1 < b.rows) return Math.min(b.start + (row + 1) * g.cols + col, b.start + b.count - 1)
      const nb = g.bands[bi + 1]
      return nb ? nb.start + Math.min(col, nb.count - 1) : i
    }
    if (row > 0) return b.start + (row - 1) * g.cols + col
    const pb = g.bands[bi - 1]
    return pb ? Math.min(pb.start + (pb.rows - 1) * g.cols + col, pb.start + pb.count - 1) : i
  }

  // ---------- sort ----------
  /** Explicit sort (the command bar's 並べ替え menu). */
  sortBy(key: SortKey, asc: boolean): void {
    this.arrange(key, asc, this.tab.group)
  }
  /** A column header clicked: that column, or the other direction when it is the one already. */
  setSort(key: SortKey): void {
    const t = this.tab
    const asc = t.sortKey === key ? !t.sortAsc : key !== 'mtime' && key !== 'birthtime' && key !== 'size' && key !== 'taken'
    this.arrange(key, asc, t.group)
  }
  /** グループで表示 (null: no groups). */
  setGroup(group: GroupKey | null): void {
    this.arrange(this.tab.sortKey, this.tab.sortAsc, group)
  }
  /** Sort / group the list; remembered for this folder, as Explorer does (not for a search's or a label's list). */
  private arrange(key: SortKey, asc: boolean, group: GroupKey | null): void {
    const t = this.tab
    t.sortKey = key
    t.sortAsc = asc
    t.group = group
    if (!t.search && !t.usage && !this.isPage) {
      rememberFolderSort(t.path, key, asc, group)
      this.host.persist()
    }
    void this.ensurePhotoDates(t)
    this.invalidateView() // (the cursor follows its item)
    this.render()
  }

  /**
   * 撮影日時 for the pictures and videos listed, read (from Windows' property system, online-only files from its
   * cache only) when something shows them: the column, sorting or grouping by them. Kept by path and date.
   */
  /** 撮影日時 into these items (まとめて名前を変更's {date}): what is known at once, the rest read in batches. An item
   *  with none — not a picture or a video, or it has no date — gets 0 (its modified time stands in). */
  async loadPhotoDates(entries: Entry[]): Promise<void> {
    const need: Entry[] = []
    for (const e of entries) {
      if (e.taken !== undefined) continue
      if (e.isDir || e.virt || !isMediaFile(e.ext)) {
        putMedia(e, NO_MEDIA)
        continue
      }
      const known = takenCache.get(`${e.path.toLowerCase()}|${e.mtime}`)
      if (known !== undefined) putMedia(e, known)
      else need.push(e)
    }
    for (let i = 0; i < need.length; i += 500) {
      const part = need.slice(i, i + 500)
      let got: MediaProps[] | null = null
      try {
        got = await api.fs.photoDates(part.map((e) => e.path))
      } catch {
        // (not read: none for now, nothing remembered)
      }
      part.forEach((e, k) => {
        const m = got?.[k] ?? NO_MEDIA
        putMedia(e, m)
        if (got) takenCache.set(`${e.path.toLowerCase()}|${e.mtime}`, m)
      })
    }
  }
  /** 撮影日時, 寸法 and 長さ of what `t` lists, read (one pass for all three) when something shows them: one of their
   *  columns, sorting or grouping by them */
  async ensurePhotoDates(t: Tab): Promise<void> {
    const wanted =
      MEDIA_KEYS.has(t.sortKey) || t.group === 'taken' || (t.view === 'details' && settings.columns.visible.some((k) => MEDIA_KEYS.has(k)))
    if (!wanted) return
    const listOf = (): Entry[] => (t.search ? t.search.hits : t.entries)
    // what is known already goes in at once — also while a read is under way: a re-list meanwhile brings new Entry
    // objects, and those stayed without a date (the whole folder under 撮影日時なし) until the next re-list
    const need: Entry[] = []
    let filled = false
    for (const e of listOf()) {
      if (e.taken !== undefined) continue
      // (an item inside an archive has no file for Windows to read the date from)
      if (e.isDir || e.virt || !isMediaFile(e.ext)) {
        putMedia(e, NO_MEDIA)
        continue
      }
      const known = takenCache.get(`${e.path.toLowerCase()}|${e.mtime}`)
      if (known !== undefined) {
        putMedia(e, known)
        filled = true
      } else need.push(e)
    }
    if (filled) this.showTaken(t)
    if (!need.length || photoDatesBusy.has(t)) return
    photoDatesBusy.add(t)
    // the read belongs to this listing: when the tab moves on (another folder, another search, closed) the rest of it
    // is withdrawn from the helper — a folder of thousands left behind kept the next one waiting for its dates
    const listing = `${t.path}|${t.search?.id ?? ''}`
    const current = (): boolean => `${t.path}|${t.search?.id ?? ''}` === listing && (this.tabs.includes(t) || this.host.other(this).tabs.includes(t))
    const key = uid()
    try {
      for (let i = 0; i < need.length && current(); i += 500) {
        const part = need.slice(i, i + 500)
        let read: MediaProps[] | null
        try {
          read = await api.fs.photoDates(
            part.map((e) => e.path),
            key
          )
        } catch {
          // not read (no helper, a timeout): none for now, and nothing remembered — the next listing asks again
          for (const e of part) if (e.taken === undefined) putMedia(e, NO_MEDIA)
          continue
        }
        if (!read || !current()) break
        const got = new Map<string, MediaProps>()
        part.forEach((e, k) => {
          const m = read[k] ?? NO_MEDIA
          got.set(e.path.toLowerCase(), m)
          takenCache.set(`${e.path.toLowerCase()}|${e.mtime}`, m)
          if (takenCache.size > 20_000) takenCache.delete(takenCache.keys().next().value as string)
        })
        // into the entries listed now, by path (a re-list meanwhile replaced the ones asked about)
        for (const e of listOf()) {
          if (e.taken !== undefined) continue
          const m = got.get(e.path.toLowerCase())
          if (m !== undefined) putMedia(e, m)
        }
        this.showTaken(t)
      }
    } finally {
      photoDatesBusy.delete(t)
      if (!current()) void api.fs.photoDatesCancel([key])
    }
    // entries that came in meanwhile (a re-list, the next search batch) — or another listing altogether: the tab moved on
    // while this read went on, and its own call found this one busy and left it here; without this the new folder kept
    // no dates (all under 撮影日時なし) until it was re-listed (R4)
    const alive = this.tabs.includes(t) || this.host.other(this).tabs.includes(t)
    if (alive && listOf().some((e) => e.taken === undefined)) void this.ensurePhotoDates(t)
  }
  /**
   * Dates came in for `t`: the 撮影日時 cells are written in place — rows are not rebuilt (a rename going on in one of
   * them was committed half-typed when its row went away) — and the order / groups are redone when they depend on them.
   */
  private showTaken(t: Tab): void {
    const shown = t === this.tab ? this : this.host.other(this).tab === t ? this.host.other(this) : null
    if (!shown) return
    if (MEDIA_KEYS.has(t.sortKey) || t.group === 'taken') {
      shown.invalidateView()
      shown.renderList()
      return
    }
    for (const e of t.search ? t.search.hits : t.entries) {
      const row = shown.rowEls.get(e.path)
      if (!row) continue
      for (const k of MEDIA_KEYS) {
        const cell = row.querySelector<HTMLElement>('.col-' + k)
        if (!cell) continue
        const text = shown.cellText(k, e)
        if (cell.textContent !== text) cell.textContent = text
      }
    }
  }

  // ---------- selection ----------
  selectOnly(i: number): void {
    const t = this.tab
    t.selected.clear()
    if (i >= 0 && i < this.view.length) t.selected.add(this.view[i].path)
    t.cursor = i
    t.anchor = i
    this.renderList()
  }
  /** `add` (Ctrl+Shift, as in Explorer): the range joins what is picked — it took the place of it */
  private selectRange(to: number, add = false): void {
    const t = this.tab
    const n = this.view.length
    if (!n) return
    to = Math.max(0, Math.min(n - 1, to))
    // no anchor yet (a folder just opened, a filter typed): the range starts at the cursor's item, the one in its frame —
    // Shift+click and Shift+End took the one item clicked
    const from = t.anchor >= 0 ? Math.min(t.anchor, n - 1) : t.cursor >= 0 ? Math.min(t.cursor, n - 1) : to
    if (!add) t.selected.clear()
    const [a, b] = from < to ? [from, to] : [to, from]
    for (let i = a; i <= b; i++) t.selected.add(this.view[i].path)
    t.cursor = to
    this.renderList()
  }
  private toggle(i: number): void {
    const t = this.tab
    const p = this.view[i].path
    if (t.selected.has(p)) t.selected.delete(p)
    else t.selected.add(p)
    t.cursor = i
    t.anchor = i
    this.renderList()
  }
  selectAll(): void {
    if (this.isTrash) return this.trash.selectAll()
    const t = this.tab
    t.selected.replace(this.view.map((e) => e.path)) // exactly what is visible, nothing hidden by the filter
    this.renderList()
  }
  /** Put the cursor (and the selection) on item i and scroll it into view (クイックルック walking the list). */
  goTo(i: number): void {
    this.moveCursor(i, false)
  }
  /** `focusOnly` (Ctrl + a moving key, as in Explorer): the cursor moves and the selection stays — with Ctrl+Space that
   *  picks items here and there with the keyboard alone (moving the cursor used to select just the one item) */
  private moveCursor(to: number, shift: boolean, focusOnly = false): void {
    const n = this.view.length
    if (!n) return
    const i = Math.max(0, Math.min(n - 1, to))
    if (focusOnly && !shift) {
      this.tab.cursor = i
      this.renderList()
    } else if (shift) this.selectRange(i, focusOnly)
    else this.selectOnly(i)
    this.scrollIntoView(i)
  }
  private scrollIntoView(i: number): void {
    const g = this.geometry()
    if (i < 0 || i >= this.view.length) return
    const cellH = g.cellH
    // cells start ROWS_TOP below the content top and the highlight sits 2px into its cell: keep the whole band
    // (and a hair below it) in view, not just the cell's nominal slot. The first row of a group brings its header
    // along
    const cell = this.cellOf(g, i)
    const b = g.bands[this.bandOf(g, i)]
    const slot = g.headH && cell.y === b.top + g.headH ? b.top : cell.y
    const bottom = ROWS_TOP + cell.y + cellH + 2
    const vh = this.scroller.clientHeight
    if (slot < this.scroller.scrollTop) this.scroller.scrollTop = slot
    else if (bottom > this.scroller.scrollTop + vh) this.scroller.scrollTop = bottom - vh
  }

  // ---------- actions ----------
  openEntry(e: Entry | undefined): void {
    if (!e) return
    if (e.isDir) {
      void this.navigate(e.path)
      return
    }
    // inside an archive: taken out into a folder under %TEMP% first (an archive in it is gone into from there)
    if (e.virt) {
      void this.openFromArchive(e)
      return
    }
    // an archive (zip, 7z, rar, tar…) opens as a folder, as Explorer opens a zip; 「プログラムから開く」 gives it to an app
    // (on portable MTP devices, open extracts to temp instead of treating it as a local archive folder)
    if (!isMtpPath(e.path) && isArchiveExt(e.ext)) {
      void this.navigate(e.path)
      return
    }
    if (isMtpPath(e.path)) {
      void this.openMtpFile(e.path, false)
      return
    }
    const openFile = (): void => {
      void api.shell
        .open(e.path)
        .then((err) => {
          if (err) void alert(t('開けませんでした'), err)
        })
        .catch((err: Error) => void alert(t('開けませんでした'), err.message))
    }
    if (e.ext === '.lnk') {
      // a shortcut to a folder navigates here instead of launching Explorer
      void api.shell.readShortcut(e.path).then((s) => {
        if (s?.isDir) void this.navigate(s.target)
        else openFile()
      })
      return
    }
    openFile()
  }
  /** An item on a portable MTP device, opened via temp read-only copy: delayed toast, first-time notice, error alert. */
  private async openMtpFile(p: string, withApp: boolean): Promise<void> {
    const slow = setTimeout(() => infoToast(t('デバイスから取り出しています…'), 2500), 400)
    try {
      const err = withApp ? (await api.shell.openWith(p), '') : await api.shell.open(p)
      if (err) return void alert(t('開けませんでした'), err)
      if (!toldMtpCopy) {
        toldMtpCopy = true
        infoToast(t('ポータブル デバイスのファイルは、読み取り専用の一時的なコピーで開いています。変更するときは、PC にコピーしてから開いてください'), 6000)
      }
    } catch (err) {
      void alert(t('開けませんでした'), (err as Error).message)
    } finally {
      clearTimeout(slow)
    }
  }
  private openWithPath(p: string): void {
    if (isMtpPath(p)) return void this.openMtpFile(p, true)
    void api.shell.openWith(p).catch((err: Error) => void alert(t('開けませんでした'), err.message))
  }
  /** An item inside an archive, opened: taken out (the file comes back from under %TEMP%), then given to its app — or,
   *  an archive itself, gone into. */
  private async openFromArchive(e: Entry): Promise<void> {
    // a password-protected item: its archive's password first (kept in the main process a while once given)
    if (!(await ensureArchivePassword([e.path]))) return
    // (a big item takes a while to come out)
    const slow = setTimeout(() => infoToast(t('書庫から取り出しています…'), 2500), 400)
    let real: string
    try {
      real = await api.archive.openItem(e.path)
    } catch (err) {
      return void alert(t('開けませんでした'), (err as Error).message)
    } finally {
      clearTimeout(slow)
    }
    if (isArchiveExt(e.ext)) return void this.navigate(real)
    const err = await api.shell.open(real)
    if (err) return void (await alert(t('開けませんでした'), err))
    // (an edit made there goes to the copy, not into the archive: said once a session — a document edited and saved
    // "into" a zip was lost without a word: R4)
    if (!toldArchiveCopy) {
      toldArchiveCopy = true
      infoToast(t('書庫の中のファイルは、読み取り専用の一時的なコピーで開いています。変更するときは、取り出してから開いてください'), 6000)
    }
  }
  /** Enter on a multi-selection: every file opens, the first folder opens here and the rest in new tabs. */
  openSelected(): void {
    const sel = this.selectedEntries
    const cur = this.view[this.tab.cursor]
    if (sel.length <= 1) return this.openEntry(sel[0] ?? cur)
    // (an archive opens as a folder: like one, it gets a tab; on MTP it opens as a file)
    const folderLike = (e: Entry): boolean => e.isDir || (!e.virt && !isMtpPath(e.path) && isArchiveExt(e.ext))
    const files = sel.filter((e) => !folderLike(e))
    const dirs = sel.filter(folderLike)
    const go = async (): Promise<void> => {
      // a shortcut to a folder is a folder here: a tab of its own (each one took this tab in turn, the last one kept it: R5)
      const folders = dirs.map((d) => d.path)
      for (const f of files) {
        const s = f.ext === '.lnk' && !f.virt ? await api.shell.readShortcut(f.path).catch(() => null) : null
        if (s?.isDir) folders.push(s.target)
        else if (s) void api.shell.open(f.path).then((err) => err && void alert(t('開けませんでした'), err))
        else this.openEntry(f)
      }
      // next to the current tab each one lands before the previous: reversed keeps their order (at the end, as is)
      const rest = folders.slice(1)
      for (const d of settings.newTabAtEnd ? rest : rest.reverse()) void this.openTab(d, false)
      if (folders[0]) void this.navigate(folders[0])
    }
    if (files.length > 10) {
      void confirmMany(files.length).then((ok) => void (ok && go()))
    } else void go()
  }
  /**
   * 新しいフォルダー, as Explorer makes one: there at once under a name that is free ("新しいフォルダー", then
   * "新しいフォルダー (2)"…), its name being edited in its row — Esc keeps it as it is (R4: a dialog asked first, and with
   * that name taken it failed and closed).
   */
  /** Search results, フラット表示, a ラベル's list: items from many folders — nothing is made or pasted "here" (it went
   *  into the folder the search started in, out of sight, without a word). Said; true when it is a folder's list. */
  private inFolderList(what: 'make' | 'put' = 'make'): boolean {
    if (!this.tab.search) return true
    // (a paste or a drop is not "made": said in its own words)
    infoToast(what === 'make' ? t('検索結果などの一覧には作れません。フォルダーを開いてから操作してください') : t('検索結果などの一覧には入れられません。フォルダーを開いてから操作してください'), 3000)
    return false
  }
  async createFolder(): Promise<void> {
    if (this.isPage || this.readOnly() || this.notInMtpRoot() || !this.inFolderList()) return
    const dir = this.tab.path
    const name = await this.makeFree(dir, t('新しいフォルダー'), '', (p) => api.fs.mkdir(p))
    if (!name) return
    pushUndo({ kind: 'create', path: joinPath(dir, name), isDir: true, label: t('新しいフォルダー: {name}', { name }) })
    await this.editNew(dir, name)
  }
  /**
   * F2 (0.14): 選択した項目から新しいフォルダー — a new folder made here and what is selected moved into it (conflicts
   * cannot happen: it is empty), then its name edited in its row. Undone in two steps: the move, then the folder.
   */
  async newFolderWithSelection(): Promise<void> {
    // (a list of results: refused as 新しいフォルダー is — the items of many folders went into a folder made out of
    // sight where the search started, R5)
    if (this.isPage || this.readOnly() || this.notInMtpRoot() || !this.inFolderList()) return
    const paths = this.selectedPaths
    if (!paths.length) return void infoToast(t('フォルダーにまとめる項目を選んでください'), 2500)
    const tab = this.tab
    const dir = tab.path
    const name = await this.makeFree(dir, t('新しいフォルダー'), '', (p) => api.fs.mkdir(p))
    if (!name) return
    const into = joinPath(dir, name)
    pushUndo({ kind: 'create', path: into, isDir: true, label: t('新しいフォルダー: {name}', { name }) })
    await copyOrMove('move', paths, into)
    if (this.tab === tab && isSamePath(tab.path, dir)) await this.editNew(dir, name)
  }
  /**
   * F3 (0.14): パターンで選択 — the items whose names match (the filter box's rules: `*.jpg`, `ext:raw`, `size:>10MB`,
   * words), added to what is selected or in its place.
   */
  async selectByPattern(): Promise<void> {
    if (this.isPage) return
    const q = await prompt(t('パターンで選択（絞り込み欄と同じ書き方。例: *.jpg、ext:raw、size:>10MB）'), this.lastPattern)
    if (q === null || !q.trim()) return
    this.lastPattern = q
    const match = compileFilter(q, Date.now(), labelOf)
    if (!match) return
    const t0 = this.tab
    const hits = this.view.flatMap((e, i) => (match(e) ? [i] : []))
    // nothing matched: what was selected stays (it was cleared, with only the toast to say why)
    if (!hits.length) return void infoToast(t('一致する項目はありません'), 2000)
    t0.selected.replace(hits.map((i) => this.view[i].path))
    t0.cursor = hits[0]
    t0.anchor = hits[0]
    this.scrollIntoView(hits[0])
    this.renderList()
    infoToast(t('{n} 個の項目を選びました', { n: hits.length }), 2000)
  }
  private lastPattern = ''

  // ---------- ファイルのツール (pane-tools.ts) ----------
  rotateSelected(cw: boolean): Promise<void> {
    return rotateSelected(this, cw)
  }
  /** These of `tab`'s results read again (time, size), the rows that show them made again. */
  async restatHits(tab: Tab, paths: string[]): Promise<void> {
    const hits = tab.search?.hits
    if (!hits) return
    const want = new Set(paths.map((p) => p.toLowerCase()))
    let any = false
    for (let i = 0; i < hits.length; i++) {
      if (!want.has(hits[i].path.toLowerCase())) continue
      const st = await api.fs.stat(hits[i].path).catch(() => null)
      if (!st) continue
      hits[i] = { ...hits[i], mtime: st.mtime, size: st.size }
      any = true
    }
    if (any && tab === this.tab) {
      this.invalidate()
      this.renderList()
    }
  }
  unblockSelected(): Promise<void> {
    return unblockSelected(this)
  }
  convertSelected(): Promise<void> {
    return convertSelected(this)
  }
  /** A new file: a text document, or one of the kinds Windows' 「新規作成」 offers (Word, Excel…, from its template) —
   *  made at once under a free name, then named in its row, as a new folder is. */
  async createFile(type?: NewFileType): Promise<void> {
    if (this.isPage || this.readOnly() || this.notInMtp(t('ポータブル デバイス上では新しいファイルを直接作成できません')) || !this.inFolderList()) return
    const dir = this.tab.path
    const ext = type?.ext ?? '.txt'
    // the name Windows gives a new one of that kind ("新しい圧縮された (ZIP) フォルダー", "新しいテキスト ドキュメント"), as
    // Explorer does
    const base = type ? type.itemName || t('新規 {name}', { name: type.name }) : t('新しいテキスト ドキュメント')
    const name = await this.makeFree(dir, base, ext, (p) => (type ? api.fs.createFromTemplate(type.ext, p) : api.fs.createFile(p)))
    if (!name) return
    const path = joinPath(dir, name)
    // made from a template it is not empty: an undo compares with what it was now (edited since → ask first)
    const st = await api.fs.stat(path)
    pushUndo({ kind: 'create', path, isDir: false, label: t('新しいファイル: {name}', { name }), made: Date.now(), size: st?.size ?? 0, template: type?.ext })
    await this.editNew(dir, name)
  }
  /** Make something new under `base` + `ext`, or "base (2)" + `ext` and on when that is taken (by now, too: a name that
   *  turned up meanwhile is EEXIST and the next is tried). The name it got, or null (said why). */
  private async makeFree(dir: string, base: string, ext: string, make: (path: string) => Promise<unknown>): Promise<string | null> {
    const taken = new Set(this.tab.entries.map((e) => e.name.toLowerCase()))
    for (let n = 1; n < 1000; n++) {
      const name = n === 1 ? `${base}${ext}` : `${base} (${n})${ext}`
      if (taken.has(name.toLowerCase())) continue
      try {
        await make(joinPath(dir, name))
        return name
      } catch (e) {
        if (/EEXIST|既に存在|already exists/i.test((e as Error).message)) continue
        await alert(t('作成できませんでした'), (e as Error).message)
        return null
      }
    }
    await alert(t('作成できませんでした'), t('使える名前が見つかりませんでした'))
    return null
  }
  /** The first of "base (2).ext", "base (3).ext"… free in `dir` for `name` (a rename onto a name taken: Explorer offers
   *  it); null when none is found. */
  private async freeSibling(dir: string, name: string): Promise<string | null> {
    const dot = name.lastIndexOf('.')
    const base = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    const taken = new Set(this.tab.entries.map((e) => e.name.toLowerCase()))
    for (let n = 2; n < 1000; n++) {
      const next = `${base} (${n})${ext}`
      if (taken.has(next.toLowerCase())) continue
      if (!(await api.fs.exists(joinPath(dir, next)).catch(() => true))) return next
    }
    return null
  }
  /** The new item in the list, its name being edited (the part before the extension selected). */
  private async editNew(dir: string, name: string): Promise<void> {
    if (this.tab.path !== dir) return
    await this.refresh(false)
    if (this.tab.path !== dir) return
    let i = this.view.findIndex((e) => e.name === name)
    // made while a filter leaves it out: the filter goes, and its name is edited as usual (it was made unseen, without
    // a word, and pressing again made 「新しいフォルダー (2)」)
    if (i < 0 && this.tab.filter && !this.tab.search) {
      this.clearFilterAndSearch()
      i = this.view.findIndex((e) => e.name === name)
    }
    if (i < 0) return this.focusName(name)
    this.selectOnly(i)
    // (not while the other pane is the one in use — 新しいフォルダーにまとめる ends after its move: what was being typed
    // there went into the new folder's name, R5)
    if (this.host.isActive(this)) this.beginInlineRename(i)
  }
  /** F2: one item edits its name in place; several open the batch dialog. */
  async rename(): Promise<void> {
    if (this.readOnly() || this.notInMtpRoot()) return
    const sel = this.selectedEntries
    if (sel.some((x) => mtpIsProtectedRoot(x.path))) return void infoToast(t('ポータブル デバイスのストレージ自体は名前を変更できません'), 3500)
    if (sel.length > 1) return this.batchRename(sel)
    // the single selected item, else the cursor item (menu and F2 agree this way)
    const e = sel[0] ?? this.view[this.tab.cursor]
    if (!e) return
    if (mtpIsProtectedRoot(e.path)) return void infoToast(t('ポータブル デバイスのストレージ自体は名前を変更できません'), 3500)
    this.beginInlineRename(this.view.indexOf(e))
  }

  // ---------- in-place rename ----------
  private beginInlineRename(i: number, initial?: string): void {
    this.cancelInlineRename()
    const e = this.view[i]
    if (!e) return
    this.scrollIntoView(i)
    this.renderRows()
    const row = this.rowEls.get(e.path)
    if (!row) return
    const input = h('input', 'rename-input', { spellcheck: 'false' })
    // extensions hidden (Windows' default): the box holds the name as the list shows it, and the extension goes back on
    // when it is done, as in Explorer — it showed the hidden one, and a name typed over the whole box lost it
    const shown = displayName(e)
    const ext = shown !== e.name ? e.name.slice(shown.length) : ''
    input.value = initial ?? shown
    row.classList.add('editing')
    row.draggable = false
    const nameEl = row.querySelector('.name')
    if (isGridView(this.tab.view)) row.append(input)
    // 並べて表示: where the name is (it went under the type and the size)
    else if (this.tab.view === 'tiles' && nameEl) nameEl.after(input)
    else (nameEl?.parentElement ?? row).append(input)
    const ed = { path: e.path, row, input, done: false, ext }
    this.editing = ed
    // a character a name cannot have is not taken, and a balloon says which ones, as Explorer's (it was typed, and a
    // dialog after Enter said so — the place being edited lost)
    let tip: HTMLElement | null = null
    let tipTimer = 0
    input.addEventListener('input', () => {
      const v = input.value
      const clean = v.replace(/[\\/:*?"<>|]/g, '')
      if (clean === v) return
      const at = Math.max(0, (input.selectionStart ?? v.length) - (v.length - clean.length))
      input.value = clean
      input.setSelectionRange(at, at)
      tip ??= h('div', 'rename-tip', { role: 'alert' }, t('ファイル名には次の文字は使えません:') + '  \\ / : * ? " < > |')
      tip.style.maxWidth = Math.max(160, Math.min(360, this.scroller.clientWidth - 24)) + 'px'
      tip.style.left = ''
      if (!tip.isConnected) row.append(tip)
      const sr = this.scroller.getBoundingClientRect()
      const tr = tip.getBoundingClientRect()
      if (tr.right > sr.right - 8 || tr.left < sr.left + 8) {
        const shift = tr.right > sr.right - 8 ? sr.right - 8 - tr.right : sr.left + 8 - tr.left
        const baseLeft = parseFloat(getComputedStyle(tip).left) || 0
        const clamped = Math.max(sr.left + 8 - (tr.left - baseLeft), baseLeft + shift)
        tip.style.left = Math.round(clamped) + 'px'
      }
      clearTimeout(tipTimer)
      tipTimer = window.setTimeout(() => tip?.remove(), 4000)
    })
    input.addEventListener('blur', () => tip?.remove())
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation() // neither the list nor the window may react to these keys
      if (ev.isComposing || ev.keyCode === 229) return
      if (ev.key === 'Enter') {
        ev.preventDefault()
        void this.commitInlineRename()
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        this.cancelInlineRename()
        this.scroller.focus({ preventScroll: true })
      } else if (ev.key === 'Tab') {
        // commit and continue with the neighbour, like a spreadsheet (and Explorer). The neighbour is found by
        // path afterwards: the renamed item may have moved in the sort order. Where the item is now, not where it was
        // when the editing began: search hits arriving meanwhile shift the list
        ev.preventDefault()
        const at = this.view.findIndex((x) => x.path === ed.path)
        const nextPath = at >= 0 ? this.view[ev.shiftKey ? at - 1 : at + 1]?.path : undefined
        void this.commitInlineRename().then((ok) => {
          const j = nextPath ? this.view.findIndex((x) => x.path === nextPath) : -1
          if (ok && j >= 0) this.beginInlineRename(j)
        })
      }
    })
    // leaving the box (a click on another item, another pane, the address bar) commits, and the focus stays where
    // the user put it
    // a dialog that comes up meanwhile (a copy running in the background finished with notes) takes the focus, not the
    // user: the name is not done yet — the dialog gives the focus back to this box when it closes
    input.addEventListener('blur', () => {
      if (isDialogOpen()) return
      // the window went behind another (Alt+Tab to copy a name from a page): the name waits, as the address bar's does —
      // half typed, it was taken, and back in the window the keys reached nothing. Chromium gives the box the focus back
      // with the window
      if (!document.hasFocus()) return
      void this.commitInlineRename(true)
    })
    input.focus()
    // the part before the extension (all of it when the extension is kept out of the box)
    const dot = e.isDir || ext ? -1 : input.value.lastIndexOf('.')
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length)
  }
  private cancelInlineRename(): void {
    const ed = this.editing
    if (!ed) return
    ed.done = true
    this.editing = null
    ed.input.remove()
    ed.row.querySelector('.rename-tip')?.remove()
    ed.row.classList.remove('editing')
    ed.row.draggable = true
    if (this.refreshAfterEdit) {
      this.refreshAfterEdit = false
      void this.refresh()
    }
  }
  /** `fromBlur`: the box lost the focus to something the user clicked — leave the focus there, and when that click
   *  picked another item, keep that selection rather than going back to the renamed one. */
  private async commitInlineRename(fromBlur = false): Promise<boolean> {
    const ed = this.editing
    // (one commit at a time: a second Enter while the first asked about the name renamed twice, and the second said it
    // could not — on a slow share, R5)
    if (!ed || ed.done || ed.checking) return false
    const oldName = baseName(ed.path)
    // (the extension kept out of the box goes back on; an empty box is no name, extension or not)
    const typed = ed.input.value.replace(/[. ]+$/, '')
    let name = typed ? typed + ed.ext : ''
    if (!name || name === oldName) {
      this.cancelInlineRename()
      if (!fromBlur) this.scroller.focus({ preventScroll: true })
      return true // nothing to do is not a failure: Tab moves on to the next name
    }
    /** said why, and the editing goes on with what was typed (the alert takes the focus: the blur must not commit) */
    const again = async (title: string, why: string): Promise<false> => {
      ed.done = true
      await alert(title, why)
      const i = this.view.findIndex((x) => x.path === ed.path)
      this.editing = null
      ed.input.remove()
      ed.row.querySelector('.rename-tip')?.remove()
      ed.row.classList.remove('editing')
      if (i >= 0) this.beginInlineRename(i, ed.input.value)
      return false
    }
    const why = validateName(name)
    if (why) return again(t('その名前は使えません'), why)
    // a name another item has: said now, with the typed name kept to fix (it ended with an error and the name was gone,
    // R4). (Only the case differing is a rename of this item.)
    const dest = joinPath(parentOf(ed.path) ?? this.tab.path, name)
    ed.checking = true
    const taken = name.toLowerCase() !== oldName.toLowerCase() && (await api.fs.exists(dest).catch(() => false))
    ed.checking = false
    if (this.editing !== ed || ed.done) return false
    if (taken) {
      // a file: offered the next free name, as Explorer offers 「… (2).docx」 (the user's choice, R5); a folder is not
      // merged by a rename — said, the name kept to put right
      const isDirNow = this.view.find((x) => x.path === ed.path)?.isDir ?? false
      const free = isDirNow ? null : await this.freeSibling(parentOf(ed.path) ?? this.tab.path, name)
      if (this.editing !== ed || ed.done) return false
      if (!free) return again(t('名前を変更できませんでした'), t('「{name}」という名前の項目が既にあります', { name }))
      ed.done = true
      const v = await modal({
        title: t('名前の変更'),
        body: (c) => c.append(h('p', 'dialog-text', {}, t('この場所には既に「{name}」という名前のファイルがあります。「{free}」に変更しますか？', { name, free }))),
        buttons: [
          { label: t('名前を直す'), value: 'fix' },
          { label: t('「{free}」にする', { free }), value: 'free', primary: true }
        ]
      })
      if (this.editing !== ed) return false
      ed.done = false
      if (v !== 'free') {
        ed.done = true
        const i = this.view.findIndex((x) => x.path === ed.path)
        this.editing = null
        ed.input.remove()
        ed.row.querySelector('.rename-tip')?.remove()
        ed.row.classList.remove('editing')
        if (i >= 0) this.beginInlineRename(i, ed.input.value)
        return false
      }
      name = free
    }
    // a file's extension changed: asked first, as Explorer asks — the file may no longer open (R4)
    const extOfName = (n: string): string => (n.lastIndexOf('.') > 0 ? n.slice(n.lastIndexOf('.')).toLowerCase() : '')
    const isDir = this.view.find((x) => x.path === ed.path)?.isDir ?? false
    if (!isDir && extOfName(name) !== extOfName(oldName)) {
      ed.done = true
      const ok = await confirm(t('名前の変更'), t('拡張子を変更すると、ファイルが使えなくなる可能性があります。変更しますか？'), t('変更する'))
      if (this.editing !== ed) return false
      if (!ok) {
        ed.done = false
        this.cancelInlineRename()
        this.scroller.focus({ preventScroll: true })
        return false
      }
    }
    ed.done = true
    this.editing = null
    ed.input.remove()
    ed.row.querySelector('.rename-tip')?.remove()
    ed.row.classList.remove('editing')
    ed.row.draggable = true
    this.refreshAfterEdit = false
    if (!fromBlur) this.scroller.focus({ preventScroll: true })
    try {
      this.host.releasePreview()
      const to = joinPath(parentOf(ed.path) ?? this.tab.path, name)
      await api.fs.rename(ed.path, to)
      pushUndo({ kind: 'rename', items: [{ from: ed.path, to }], label: t('名前の変更: {name}', { name: oldName }) })
      this.host.pathsRenamed([{ from: ed.path, to }])
      // by now the click that took the focus away has run all its handlers: did it pick another item?
      const pickedOther = fromBlur && [...this.tab.selected].some((p) => !isSamePath(p, ed.path) && !isSamePath(p, to))
      if (pickedOther) await this.refresh(true)
      else {
        await this.refresh(false)
        this.focusPath(to)
      }
      return true
    } catch (err) {
      this.host.resumePreview()
      await alert(t('名前を変更できませんでした'), (err as Error).message)
      await this.refresh(false)
      // the name typed comes back, to try again (the file closed in Excel now) or to put right — it was gone, and the
      // item no longer selected (a name that is not allowed or taken kept it already: again())
      const i = this.view.findIndex((x) => x.path === ed.path)
      if (i >= 0 && this.tab.path) {
        this.selectOnly(i)
        this.beginInlineRename(i, ed.input.value)
      }
      return false
    }
  }

  /** まとめて名前を変更: dialog → sequential renames (two-phase when names rotate) → one undo entry. */
  private async batchRename(entries: Entry[]): Promise<void> {
    const dir = this.tab.path
    const pairs = await batchRenameDialog(entries, this.tab.entries, { loadDates: (es) => this.loadPhotoDates(es) })
    if (!pairs?.length || this.tab.path !== dir) return
    this.host.releasePreview()
    let done: RenamePair[] = pairs
    try {
      await renameAll(pairs) // rotating names (a ↔ b, 01 → 02 → 03) go through temporary names
    } catch (err) {
      done = ((err as { done?: RenamePair[] }).done ?? []) as RenamePair[]
      this.host.resumePreview()
      await alert(
        t('名前を変更できませんでした'),
        t('{done} / {total} 件まで完了\n{message}', { done: done.length, total: pairs.length, message: (err as Error).message })
      )
    }
    if (done.length) pushUndo({ kind: 'rename', items: done.map((p) => ({ from: p.from, to: p.to })), label: t('名前の変更 {n} 件', { n: done.length }) })
    const tab = this.tab
    await this.afterOp(tab, dir, () => {
      const renamed = new Set(done.map((p) => p.to.toLowerCase()))
      tab.selected.replace(this.view.filter((e) => renamed.has(e.path.toLowerCase())).map((e) => e.path))
      this.renderList()
    })
  }
  /**
   * After an operation that took a while (a progress toast, a dialog): re-list, and select its result only if the
   * user is still on the folder it happened in — they may have gone elsewhere and made a selection there meanwhile.
   */
  async afterOp(t: Tab, dir: string, select: () => void): Promise<void> {
    const here = (): boolean => this.tab === t && isSamePath(t.path, dir)
    if (!here()) return this.refresh()
    await this.refresh(false)
    if (here()) select()
  }
  /** Files dropped on the recycle bin (its page, its tab, the navigation pane's ごみ箱): into the bin as Delete puts
   *  them — asked as 設定 says, for good on a drive with no bin; Shift held: for good, asked always (Explorer's way) */
  async binDropped(paths: string[], permanent: boolean): Promise<void> {
    if (!paths.length) return
    const keys = paths.map(pathKey)
    if (keys.some((k) => deletingPaths.has(k))) return
    for (const k of keys) deletingPaths.add(k)
    try {
      if (!(await this.removeItems(paths, permanent))) return
    } finally {
      for (const k of keys) deletingPaths.delete(k)
    }
    // (where they came from, and the bin's page: read again — dragged in from another window, this one was not in front
    // and its watch was looking only now and then)
    for (const p of [this, this.host.other(this)]) if (!p.isHome) void p.refresh()
  }
  async deleteSelected(permanent: boolean): Promise<void> {
    // (the recycle bin page: 削除 is out of the bin for good, asked first — as Explorer's 削除 there)
    if (this.isTrash) return this.trash.purgeSelected()
    const paths = this.selectedPaths
    if (!paths.length || this.readOnly() || this.notInMtpRoot()) return
    if (paths.some(mtpIsProtectedRoot)) return void infoToast(t('ポータブル デバイスのストレージ自体は削除できません'), 3500)
    const keys = paths.map(pathKey)
    if (keys.some((k) => deletingPaths.has(k))) return
    const tab = this.tab
    const dir = tab.path
    const i = tab.cursor
    const next = this.survivorAfter(paths)
    for (const k of keys) deletingPaths.add(k)
    try {
      if (!(await this.removeItems(paths, permanent))) return
      await this.afterOp(tab, dir, () => {
        if (next) this.focusPath(next)
        else this.selectOnly(Math.min(i, this.view.length - 1))
        // (the keyboard back here only while this is the pane in use: moved on to the other one during a long delete,
        // it was taken back unseen, and the next Delete went to the item picked here — R5)
        if (this.host.isActive(this)) this.focus()
      })
    } finally {
      for (const k of keys) deletingPaths.delete(k)
    }
  }
  /**
   * The item to select once `going` has left the list: the first one after the cursor that stays (else the last one
   * before it), as Explorer moves on after a delete. The cursor's number in the shorter list was taken instead: after a
   * range selected downwards (the cursor at its end) that is as many items further on as went — and a second Delete
   * sent items to the bin that had not been in sight.
   */
  private survivorAfter(going: string[]): string | null {
    const gone = new Set(going.map((p) => p.toLowerCase()))
    const v = this.view
    const from = Math.max(0, this.tab.cursor)
    for (let k = from; k < v.length; k++) if (!gone.has(v[k].path.toLowerCase())) return v[k].path
    for (let k = Math.min(from, v.length) - 1; k >= 0; k--) if (!gone.has(v[k].path.toLowerCase())) return v[k].path
    return null
  }
  /**
   * Delete `paths` — to the recycle bin with its undo (and the labels it takes along), or for good. False when nothing
   * went. `ask` false: the question was asked already (クイックルック asks once while it is up). The list is not re-read
   * here: the caller does, and puts its cursor where it wants it.
   */
  async removeItems(paths: string[], permanent: boolean, ask = true, noBin?: boolean): Promise<boolean> {
    if (!paths.length) return false
    // Partition paths by whether their volume supports a recycle bin (color-label lists or mixed drops can span both
    // fixed drives and USB/SMB/MTP). Check once per unique volume so single-folder deletes make 1 IPC call.
    let binnable: string[] = paths
    let permOnly: string[] = []
    if (!permanent) {
      if (noBin === true) {
        binnable = []
        permOnly = paths
      } else if (noBin !== false) {
        const byVol = new Map<string, string>()
        for (const p of paths) {
          const v = volumeOf(p) || p.toLowerCase()
          if (!byVol.has(v)) byVol.set(v, p)
        }
        const volHasBin = new Map<string, boolean>()
        await Promise.all(
          [...byVol.entries()].map(async ([v, sample]) => {
            volHasBin.set(v, await api.fs.hasRecycleBin(sample).catch(() => true))
          })
        )
        binnable = []
        permOnly = []
        for (const p of paths) {
          const v = volumeOf(p) || p.toLowerCase()
          if (volHasBin.get(v) === false) permOnly.push(p)
          else binnable.push(p)
        }
      }
    }
    if (!permanent && permOnly.length === paths.length) {
      if (ask && !(await askRemovePermanent(permOnly, t('このドライブにはごみ箱がないため、ごみ箱には入りません。')))) return false
      const ok = await removePermanent(permOnly, false)
      if (!ok) return false
      infoToast(permOnly.length === 1 ? t('「{name}」を完全に削除しました', { name: baseName(permOnly[0]) }) : t('{n} 個の項目を完全に削除しました', { n: permOnly.length }), 2500)
      this.forgetHits(permOnly)
      this.host.other(this).forgetHits(permOnly)
      forgetLabels(permOnly)
      return true
    }
    // Mixed selection (fixed drive + no-bin drive): confirm permanent deletion for the no-bin subset, send only the
    // fixed-drive items to the recycle bin (and undo journal), and permanently remove the no-bin items.
    if (!permanent && permOnly.length && binnable.length) {
      if (ask && !(await askRemovePermanent(permOnly, t('一部の項目はごみ箱のないドライブ上にあるため、完全に削除されます。残りの項目はごみ箱に移動します。')))) return false
      const since = Date.now()
      const labelled = labelsUnder(binnable)
      const okBin = await trash(binnable, false)
      const until = Date.now()
      let goneBin = binnable
      if (!okBin) {
        const still = await Promise.all(binnable.map((p) => api.fs.exists(p)))
        goneBin = binnable.filter((_, k) => !still[k])
      }
      const okPerm = await removePermanent(permOnly, false)
      let gonePerm = permOnly
      if (!okPerm) {
        const still = await Promise.all(permOnly.map((p) => api.fs.exists(p)))
        gonePerm = permOnly.filter((_, k) => !still[k])
      }
      const goneAll = [...goneBin, ...gonePerm]
      if (!goneAll.length) return false
      if (goneBin.length) {
        const goneKeys = new Set(goneBin.map((g) => g.toLowerCase().replace(/\\+$/, '')))
        const wentWith = (p: string): boolean => {
          const l = p.toLowerCase()
          for (let at = l.length; at > 0; at = l.lastIndexOf('\\', at - 1)) if (goneKeys.has(l.slice(0, at))) return true
          return false
        }
        pushUndo({
          kind: 'trash',
          paths: goneBin,
          since,
          until,
          labels: okBin ? labelled : labelled.filter(([p]) => wentWith(p)),
          label: goneBin.length === 1 ? t('削除: {name}', { name: baseName(goneBin[0]) }) : t('削除 {n} 件', { n: goneBin.length })
        })
      } else if (gonePerm.length) {
        infoToast(gonePerm.length === 1 ? t('「{name}」を完全に削除しました', { name: baseName(gonePerm[0]) }) : t('{n} 個の項目を完全に削除しました', { n: gonePerm.length }), 2500)
      }
      this.forgetHits(goneAll)
      this.host.other(this).forgetHits(goneAll)
      forgetLabels(goneAll)
      return true
    }
    // what went to the recycle bin can come back (Ctrl+Z): when it went (from – to: the bin's record of this delete
    // lies between the two, not a later one of the same name), and the labels it takes along
    const since = Date.now()
    const labelled = permanent ? [] : labelsUnder(paths)
    // (the preview lets go of a playing file once the user has confirmed: ops.ts)
    const ok = permanent ? await removePermanent(paths, ask) : await trash(paths, ask && confirmsTrash())
    const until = Date.now()
    let gone = paths
    if (!ok) {
      if (permanent) return false
      // declined, failed, or stopped part-way in Windows' own question (an item too big for the bin): whatever did
      // leave is in the bin, and its undo is kept like any other
      const still = await Promise.all(paths.map((p) => api.fs.exists(p)))
      gone = paths.filter((_, k) => !still[k])
      if (!gone.length) return false
    }
    // the labels of what did go: all of them when everything went; else each label by its own ancestors among the gone
    // (each label against each gone item froze the page for seconds with thousands of labelled photos: R4)
    const goneKeys = new Set(gone.map((g) => g.toLowerCase().replace(/\\+$/, '')))
    const wentWith = (p: string): boolean => {
      const l = p.toLowerCase()
      for (let at = l.length; at > 0; at = l.lastIndexOf('\\', at - 1)) if (goneKeys.has(l.slice(0, at))) return true
      return false
    }
    if (!permanent)
      pushUndo({
        kind: 'trash',
        paths: gone,
        since,
        until,
        labels: ok ? labelled : labelled.filter(([p]) => wentWith(p)),
        label: gone.length === 1 ? t('削除: {name}', { name: baseName(gone[0]) }) : t('削除 {n} 件', { n: gone.length })
      })
    this.forgetHits(gone)
    this.host.other(this).forgetHits(gone)
    forgetLabels(gone)
    return true
  }
  /** The other pane, when items can go there (two panes, a folder that is not this one and not an archive); else says
   *  why and gives null. */
  private async otherTarget(): Promise<PaneView | null> {
    if (!this.host.otherVisible()) {
      await alert(
        t('2 画面のときに使えます'),
        t('右上の［1 画面 / 2 画面の切り替え］{key}で 2 画面にすると、反対側へのコピー／移動ができます。', { key: keyNote('layout', 'Ctrl+Shift+D') })
      )
      return null
    }
    const other = this.host.other(this)
    if (other.isPage) {
      await alert(other.isHome ? t('反対側はホーム画面です') : t('反対側はごみ箱です'), t('反対側のペインでフォルダーを開いてから実行してください。'))
      return null
    }
    if (isSamePath(other.tab.path, this.tab.path)) {
      await alert(t('同じフォルダーです'), t('反対側のペインが同じフォルダーを表示しています。'))
      return null
    }
    if (other.inArchive) {
      readOnlyNotice()
      return null
    }
    if (other.inMtpRoot) {
      await alert(t('反対側はデバイスのルートです'), t('反対側のペインでストレージを開いてから実行してください。'))
      return null
    }
    // results there (a search, フラット表示, a label's items), not a folder: they went into the folder the search started
    // in, out of sight (R5)
    if (other.tab.search) {
      await alert(t('反対側は検索結果です'), t('反対側のペインでフォルダーを開いてから実行してください。'))
      return null
    }
    return other
  }
  /** コピー先… / 移動先…, once the place is picked (main.ts): left as 反対側へ… leaves it — what arrived selected where it
   *  is on show, and after a move the item after what went (the arrivals sat unmarked, and the cursor stayed on an item
   *  that had gone) */
  async sendPaths(kind: 'copy' | 'move', paths: string[], dest: string): Promise<void> {
    const moving = kind === 'move'
    const next = moving ? this.survivorAfter(paths) : null
    const tab = this.tab
    const dir = tab.path
    let landed: string[] = []
    if (!(await copyOrMove(kind, paths, dest, undefined, (p) => (landed = p)))) return
    for (const x of [this, this.host.other(this)]) {
      if (x.isPage || !isSamePath(x.tab.path, dest)) continue
      await x.refresh()
      if (landed.length) x.selectPaths(landed)
    }
    if (moving) await this.afterOp(tab, dir, () => (next ? this.focusPath(next) : undefined))
  }
  async transferToOther(kind: 'copy' | 'move'): Promise<void> {
    const paths = this.selectedPaths
    // (nothing selected — after Esc the cursor shows, but nothing is picked: said, not silently nothing — R4)
    if (!paths.length) return void (this.isPage ? undefined : infoToast(t('反対側へ送る項目を選んでください'), 2500))
    const other = await this.otherTarget()
    if (!other) return
    // out of an archive, a move is a copy: the archive keeps its items (ops.ts copyOrMove makes it one)
    if (kind === 'move' && this.inArchive) infoToast(t('書庫の中の項目はコピーします（書庫はそのまま）'), 3000)
    const moving = kind === 'move' && !this.inArchive
    const next = moving ? this.survivorAfter(paths) : null
    const tab = this.tab
    const dir = tab.path
    let landed: string[] = []
    if (await copyOrMove(kind, paths, other.tab.path, undefined, (p) => (landed = p))) {
      await other.refresh()
      // what came in is selected over there, as a paste selects it (it sat unmarked among the others)
      if (landed.length) other.selectPaths(landed)
      // and here, after a move, the next item — sorting one by one, Shift+F6 again found nothing selected
      if (moving) await this.afterOp(tab, dir, () => (next ? this.focusPath(next) : undefined))
    }
  }
  async paste(): Promise<void> {
    if (this.isPage || this.readOnly() || this.notInMtpRoot() || !this.inFolderList('put')) return
    const tab = this.tab
    const dir = tab.path
    let landed: string[] = []
    if (!(await pasteInto(dir, (p) => (landed = p), () => this.pasteClipAsFile(dir)))) return
    // what came in is selected, the cursor on the first of it — Explorer's way (it was left where it was: R4)
    await this.afterOp(tab, dir, () => this.selectPaths(landed))
  }
  /**
   * F1 (0.14): a picture or text on the clipboard (a screenshot, a copied passage) pasted as a file of its own — a PNG or
   * a text file under a free name with the time in it, its name then being edited in its row as a new file's is.
   * false when there was nothing to make one of (said so).
   */
  private async pasteClipAsFile(dir: string): Promise<boolean> {
    if (isMtpPath(dir)) {
      infoToast(t('ポータブル デバイス上ではクリップボードの画像・テキストをファイルとして貼り付けできません'), 3500)
      return false
    }
    const kind = await api.shell.clipKind().catch(() => null)
    if (!kind) {
      infoToast(t('クリップボードに貼り付けられるファイル・画像・テキストがありません'), 2500)
      return false
    }
    const d = new Date()
    const two = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
    const base = kind === 'image' ? t('貼り付けた画像 {time}', { time: stamp }) : t('貼り付けたテキスト {time}', { time: stamp })
    const name = await this.makeFree(dir, base, kind === 'image' ? '.png' : '.txt', (p) => api.shell.clipToFile(p, kind))
    if (!name) return false
    const path = joinPath(dir, name)
    const st = await api.fs.stat(path)
    pushUndo({ kind: 'create', path, isDir: false, label: t('貼り付け: {name}', { name }), made: Date.now(), size: st?.size ?? 0 })
    await this.editNew(dir, name)
    return false // (selected and being named already: nothing more for paste() to do)
  }
  /** These items selected (the ones in the list), the cursor on the first and in sight. */
  selectPaths(paths: string[]): void {
    const want = new Set(paths.map((p) => p.toLowerCase()))
    const hit: number[] = []
    this.view.forEach((e, i) => {
      if (want.has(e.path.toLowerCase())) hit.push(i)
    })
    if (!hit.length) return
    const tab = this.tab
    tab.selected.replace(hit.map((i) => this.view[i].path))
    tab.cursor = tab.anchor = hit[0]
    this.scrollIntoView(hit[0])
    this.renderList()
  }
  /**
   * コピー / 切り取り (Ctrl+C / Ctrl+X). Inside an archive the items have no files for the clipboard: they are taken out
   * first — into a folder under %TEMP%, with the progress toast and its 中止 — and those files go on it. 切り取り is
   * refused there (the archive keeps its items).
   */
  async copySelection(cut: boolean): Promise<void> {
    const paths = this.selectedPaths
    if (!paths.length) return
    if (cut && (this.inMtpRoot || paths.some(mtpIsProtectedRoot))) return void infoToast(t('ポータブル デバイスのストレージ自体は切り取りできません'), 3500)
    if (!this.inArchive) return copyToClipboard(paths, cut)
    if (cut) return readOnlyNotice()
    if (!(await ensureArchivePassword(paths))) return
    try {
      const dir = await api.archive.clipFolder()
      const r = await runRequest({ id: uid(), kind: 'copy', sources: paths, destDir: dir, policy: 'rename' }, t('取り出し: {n} 項目', { n: paths.length }), false)
      if (r.error || r.cancelled) return
      const out = (r.results ?? []).filter((x) => !x.skipped).map((x) => x.dest)
      if (out.length) await copyToClipboard(out, false)
    } catch (err) {
      await alert(t('書庫から取り出せませんでした'), (err as Error).message)
    }
  }
  /** 圧縮して zip にする: the archive lands next to the selection and gets selected. */
  async zipSelected(): Promise<void> {
    const paths = this.selectedPaths
    if (!paths.length || this.isPage || this.readOnly() || this.notInMtp(t('ポータブル デバイス上では圧縮できません'))) return
    if (paths.some(isMtpPath)) return void infoToast(t('ポータブル デバイス上では圧縮できません'), 3500)
    const tab = this.tab
    // next to the items: in a search / flat list they may all sit in one folder other than the tab's
    const folders = new Set(paths.map((p) => (parentOf(p) ?? '').toLowerCase()))
    const dir = folders.size === 1 ? (parentOf(paths[0]) ?? tab.path) : tab.path
    const oneIsDir = paths.length === 1 && !!this.selectedEntries[0]?.isDir
    const out = await zipPaths(paths, dir, oneIsDir)
    if (!out) return
    pushUndo({
      kind: 'archive',
      path: out,
      isDir: false,
      label: t('圧縮: {name}', { name: baseName(out) }),
      redo: { op: 'zip', sources: paths, dir, oneIsDir }
    })
    // its name ready to edit, as Explorer's 「ZIP ファイルに圧縮する」 leaves it (Esc keeps the name it was given)
    await this.afterOp(tab, dir, () => {
      this.focusPath(out)
      const i = this.view.findIndex((e) => isSamePath(e.path, out))
      if (i >= 0 && this.host.isActive(this)) this.beginInlineRename(i)
    })
  }
  /** An archive shown as a folder whose names are encrypted too: its password, then the listing again. */
  async unlockShown(): Promise<void> {
    const arc = this.tab.archive
    if (!arc || !this.tab.locked) return
    if (await unlockArchive(arc.file)) await this.refresh()
  }
  /** その他の形式で圧縮…: the name, 7z / zip / tar / tar.gz, how hard, and for 7z a password; lands like zipSelected's. */
  async packSelected(): Promise<void> {
    const paths = this.selectedPaths
    if (!paths.length || this.isPage || this.readOnly() || this.notInMtp(t('ポータブル デバイス上では圧縮できません'))) return
    if (paths.some(isMtpPath)) return void infoToast(t('ポータブル デバイス上では圧縮できません'), 3500)
    const tab = this.tab
    const folders = new Set(paths.map((p) => (parentOf(p) ?? '').toLowerCase()))
    const dir = folders.size === 1 ? (parentOf(paths[0]) ?? tab.path) : tab.path
    const oneIsDir = paths.length === 1 && !!this.selectedEntries[0]?.isDir
    const base = packBase(paths, dir, oneIsDir)
    const c = await packDialog(base, paths.length)
    if (!c) return
    const out = await compressPaths(paths, dir, oneIsDir, { format: c.format, level: c.level, name: c.name, password: c.password, encryptNames: c.encryptNames })
    if (!out) return
    pushUndo({
      kind: 'archive',
      path: out,
      isDir: false,
      label: t('圧縮: {name}', { name: baseName(out) }),
      redo: {
        op: 'pack',
        sources: paths,
        dir,
        oneIsDir,
        format: c.format,
        level: c.level,
        ...(c.name !== base ? { name: c.name } : {}),
        ...(c.password ? { locked: true, encryptNames: c.encryptNames } : {})
      }
    })
    await this.afterOp(tab, dir, () => this.focusPath(out))
  }
  /** ここに展開 / 反対側のペインに展開 */
  async unzipSelected(toOther: boolean): Promise<void> {
    if (this.inArchive) return this.extractSelection(toOther)
    if (this.notInMtp(t('ポータブル デバイス上では書庫を展開できません'))) return
    // Extract every selected archive in order; fall back to the cursor entry when nothing is selected
    const selectedArcs = this.selectedEntries.filter((x) => !x.isDir && isArchiveExt(x.ext))
    const cur = this.view[this.tab.cursor]
    const arcs = selectedArcs.length ? selectedArcs : cur && !cur.isDir && isArchiveExt(cur.ext) ? [cur] : []
    if (!arcs.length) return
    if (arcs.some((x) => isMtpPath(x.path))) return void infoToast(t('ポータブル デバイス上では書庫を展開できません'), 3500)
    const target = toOther ? this.host.other(this) : this
    if (toOther && (!this.host.otherVisible() || target.isPage)) {
      await alert(t('反対側のペインにフォルダーがありません'), t('2 画面にして反対側でフォルダーを開いてから実行してください。'))
      return
    }
    // (the other pane showing the inside of an archive: nothing is written there — said before trying, R4)
    if (toOther && target.inArchive) return readOnlyNotice()
    if (toOther && target.inMtp) return void infoToast(t('ポータブル デバイスへは直接展開できません。先に PC へ展開してからコピーしてください'), 3500)
    const targetTab = target.tab
    let lastFolder = ''
    let lastDest = ''
    for (const e of arcs) {
      // ここに展開: beside the archive (in a search list that is its own folder, not the search's starting point)
      const dest = toOther ? targetTab.path : (parentOf(e.path) ?? targetTab.path)
      const r = await unzipInto(e.path, dest)
      if (!r) break
      lastFolder = r.folder
      lastDest = dest
      // extracting over an existing folder mixed with what was there: undoing would bin those files too
      if (r.fresh)
        pushUndo({
          kind: 'archive',
          path: r.folder,
          isDir: r.isDir, // (書庫のスマート展開: the one file it held)
          label: t('展開: {name}', { name: baseName(e.path) }),
          redo: { op: 'unzip', zip: e.path, destDir: dest }
        })
    }
    if (lastFolder && lastDest) await target.afterOp(targetTab, lastDest, () => target.focusPath(lastFolder))
  }
  /**
   * Inside an archive, ここに展開 takes the selection (or everything, when nothing is selected) out into the folder the
   * archive is in; 反対側のペインに展開 into the other pane's folder. Items as they are: an archive inside comes out as a file.
   */
  private async extractSelection(toOther: boolean): Promise<void> {
    const arc = this.tab.archive
    if (!arc) return
    if (toOther) {
      if (!this.selectedPaths.length) this.selectAll()
      return this.transferToOther('copy')
    }
    // an archive inside an archive is opened from its copy taken out to %TEMP% (exploreme-open): "the folder the archive
    // is in" was that hidden one, emptied a day later, and what came out was nowhere to be seen — where it goes is asked
    // instead (コピー先…, R5)
    if (/\\exploreme-open\\/i.test(arc.file)) {
      if (!this.selectedPaths.length) this.selectAll()
      return this.host.sendTo(this, 'copy')
    }
    const paths = this.selectedPaths.length ? this.selectedPaths : this.view.map((e) => e.path)
    const dest = parentOf(arc.file)
    if (!paths.length || !dest) return
    if (await copyOrMove('copy', paths, dest)) for (const p of [this, this.host.other(this)]) if (isSamePath(p.tab.path, dest)) await p.refresh()
  }
  private async dropPaths(paths: string[], dest: string, force: 'copy' | 'move' | null): Promise<void> {
    if (!paths.length || isPagePath(dest)) return
    // nothing goes into an archive (it is shown read-only)
    if (this.tab.archive && isInsideOf(dest, this.tab.archive.file)) return readOnlyNotice()
    // dropped on a list of results, not on one of its folders: the folder the search started in is not on show — as a
    // paste there, said (it moved there out of sight: R5)
    if (this.tab.search && isSamePath(dest, this.tab.path) && !this.inFolderList('put')) return
    // Ctrl held, into the folder they are in: copies beside them, "(2)" — Explorer makes "- コピー" (it did nothing: R5)
    const duplicate = force === 'copy' && isSameFolderTransfer(paths, dest)
    if (!duplicate && transferProblem(paths, dest)) return // same folder / into itself: silently a no-op, like Explorer
    // Explorer: a drag within one drive (or one network share) moves, across them it copies
    const kind = force ?? (sameVolume(paths[0], dest) ? 'move' : 'copy')
    let landed: string[] = []
    if (await copyOrMove(kind, paths, dest, undefined, (p) => (landed = p))) {
      await this.refresh()
      await this.host.other(this).refresh()
      // dropped into the folder this list shows: what came in is selected, as Explorer does (and as a paste does here)
      if (landed.length && isSamePath(dest, this.tab.path)) this.selectPaths(landed)
    }
  }

  // ---------- keyboard ----------
  private onListKey(e: KeyboardEvent): void {
    if (isDialogOpen()) return
    // Let focused action buttons inside the empty/locked/error state activate natively on Enter/Space
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement | null)?.closest('.list-empty .btn')) return
    const t = this.tab
    const n = this.view.length
    if (!n && !e.ctrlKey && !e.altKey && !e.shiftKey && this.empty.style.display !== 'none') {
      const emptyBtns = Array.from(this.empty.querySelectorAll<HTMLButtonElement>('.btn')).filter((b) => !b.hidden)
      if (emptyBtns.length) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault()
          e.stopPropagation()
          const cur = emptyBtns.indexOf(document.activeElement as HTMLButtonElement)
          const next = cur < 0 ? (e.key === 'ArrowRight' ? 0 : emptyBtns.length - 1) : (cur + (e.key === 'ArrowRight' ? 1 : -1) + emptyBtns.length) % emptyBtns.length
          emptyBtns[next].focus()
          return
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          if (t.locked && t.archive) return void this.unlockShown()
          if (t.error && !this.isPage) return void this.refresh()
          if (!t.loading && !t.error && !t.search && t.filter.trim() && !this.inArchive) return this.searchBelow(t.filter)
          emptyBtns[0].click()
          return
        }
      }
    }
    const { cols, cellH } = this.layout()
    // a page is as many rows as the pane shows, less one; moved row by row (across group headers)
    const pageRows = Math.max(1, Math.floor(this.scroller.clientHeight / cellH) - 1)
    const rowsAway = (dir: 1 | -1, rows: number): number => {
      if (!n) return -1
      const g = this.geometry()
      let i = t.cursor
      for (let r = 0; r < rows; r++) i = this.vertical(i, dir, g)
      return i
    }
    const k = e.key
    const ctrl = e.ctrlKey
    const handled = (): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    // Alt+arrows are navigation (back / forward / up), handled below; Ctrl moves the cursor only (Ctrl+Space picks)
    if (k === 'ArrowDown' && !e.altKey) return handled(), this.moveCursor(this.vertical(t.cursor, 1), e.shiftKey, ctrl)
    if (k === 'ArrowUp' && !e.altKey) return handled(), this.moveCursor(this.vertical(t.cursor, -1), e.shiftKey, ctrl)
    if (cols > 1 && !e.altKey && k === 'ArrowRight') return handled(), this.moveCursor(t.cursor + 1, e.shiftKey, ctrl)
    if (cols > 1 && !e.altKey && k === 'ArrowLeft') return handled(), this.moveCursor(t.cursor - 1, e.shiftKey, ctrl)
    // (Alt+Home is the user folder, below)
    if (k === 'Home' && !e.altKey) return handled(), this.moveCursor(0, e.shiftKey, ctrl)
    if (k === 'End' && !e.altKey) return handled(), this.moveCursor(n - 1, e.shiftKey, ctrl)
    if (k === 'PageDown') return handled(), this.moveCursor(rowsAway(1, pageRows), e.shiftKey, ctrl)
    if (k === 'PageUp') return handled(), this.moveCursor(rowsAway(-1, pageRows), e.shiftKey, ctrl)
    if (k === ' ') {
      handled()
      // Ctrl+Space toggles the item (Explorer); a space while typing a name is part of it ("new f…");
      // otherwise Space is クイックルック
      // (held down: once — the viewer opened and closed over and over, a toggle flipped back and forth)
      const held = isHeld(e)
      if (ctrl) return held || t.cursor < 0 ? undefined : this.toggle(t.cursor)
      if (this.typeBuf && performance.now() - this.typeAt < settings.tuning.typeAheadMs) return this.typeAhead(' ')
      if (held) return
      if (t.cursor < 0 && n) this.selectOnly(0)
      const cur = this.view[t.cursor]
      if (!cur) return
      // on a folder, and with クイックルック switched off (設定 → 機能) or moved to another key (設定 → ショートカット):
      // Space selects the focused item, as in Explorer — a selection it is in already stays as it is. (A folder opened
      // the viewer on its icon: the user, 「フォルダを選択時にスペースを押してもプレビューされないように」)
      if (cur.isDir || !feature('quickLook') || keyLabel('quicklook', 'Space') !== 'Space') return t.selected.has(cur.path) ? undefined : this.selectOnly(t.cursor)
      return this.host.quickLook()
    }
    if (k === 'Enter') {
      handled()
      const cur = this.view[t.cursor]
      if (e.altKey) return this.showProperties()
      if (!cur) return
      // (in front, as the menu's 新しいタブで開く that shows this key — it opened behind: R5. Behind is the middle click's)
      if (ctrl && e.shiftKey) return cur.isDir ? void this.openTab(cur.path) : this.openWithPath(cur.path)
      if (ctrl) {
        if (!cur.isDir) return this.openWithPath(cur.path)
        return this.host.otherVisible() ? void this.host.other(this).navigate(cur.path) : void this.openTab(cur.path)
      }
      return this.openSelected()
    }
    if (k === 'Process') {
      // the IME is composing with no editable element focused: hand the composition to the search box
      this.filterInput.focus()
      return
    }
    // Explorer's keys: Backspace = back, F5 = refresh, F4 / Alt+D = address bar, F3 / Ctrl+E / Ctrl+F = search
    if (k === 'Backspace' && !ctrl) return handled(), settings.backspaceUp ? this.up() : this.back()
    if (k === 'F3') return handled(), this.focusFilter()
    if (k === 'F4') return handled(), this.beginPathEdit()
    if (k === 'Escape') {
      handled()
      const act = decideEscapeAction({
        searchKind: t.search ? (t.search.kind ?? 'search') : undefined,
        searchRunning: !!t.search?.running,
        filter: t.filter,
        usage: !!t.usage,
        hasCut: hasCut()
      })
      if (act === 'stop-search') this.stopSearch()
      else if (act === 'clear-filter-only') this.clearFilterOnly()
      else if (act === 'clear-filter-and-search') this.clearFilterAndSearch()
      else if (act === 'exit-usage') this.toggleUsage()
      // items cut and waiting to be pasted: no longer (Explorer's Esc; the faded items stayed until something else was
      // copied — R5, the user's choice 2026-10-21)
      else if (act === 'cancel-cut') void cancelCut()
      else {
        t.selected.clear()
        this.renderList()
      }
      return
    }
    if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) {
      handled()
      // the item the cursor is on, brought into view first: scrolled away with the wheel, its row was not drawn and
      // the menu came up as the empty space's, with the selection still there
      if (t.cursor >= 0 && t.cursor < this.view.length) {
        this.scrollIntoView(t.cursor)
        this.renderRows()
      }
      const row = this.rows.querySelector<HTMLElement>(`.row[data-i="${t.cursor}"]`)
      const r = (row ?? this.scroller).getBoundingClientRect()
      const onItem = !!row && t.cursor >= 0
      if (onItem && !t.selected.has(this.view[t.cursor].path)) this.selectOnly(t.cursor)
      const x = r.left + 40
      const y = onItem ? r.bottom : r.top + 40
      // Windows 11: the menu key opens the compact menu, Shift+F10 the full (classic) one
      if (k === 'F10') void this.showNativeMenu(x, y, false, !onItem)
      else if (onItem) this.showEntryMenu(x, y)
      else this.showBackgroundMenu(x, y)
      return
    }
    // (Shift+F2 is フォルダーの比較: main.ts)
    if (k === 'F2' && !e.shiftKey) return handled(), void this.rename()
    // (held down, these act once: a repeat sent the same items again, or deleted what was already in the bin — R4)
    if (k === 'F5' && e.shiftKey) return handled(), isHeld(e) ? undefined : void this.transferToOther('copy')
    if (k === 'F6' && e.shiftKey) return handled(), isHeld(e) ? undefined : void this.transferToOther('move')
    // (on search results: the search again — it read the folder again and left the results as they were, R4)
    if (k === 'F5') return handled(), void this.refreshOrSearch()
    if (k === 'Delete') return handled(), isHeld(e) ? undefined : void this.deleteSelected(e.shiftKey)
    if (ctrl && e.altKey && k === 'Enter') return handled(), this.showProperties()
    // AltGr arrives as Ctrl+Alt on Windows: a character typed with it (@ on a German keyboard, ` on a French one) is a
    // name to jump to, not a shortcut (it opened a terminal: R4)
    const altGr = e.ctrlKey && e.altKey && k.length === 1
    if (ctrl && !altGr) {
      const lk = k.toLowerCase()
      // Explorer's layout keys, by physical key (state.ts viewForDigit)
      if (e.shiftKey && /^Digit[1-8]$/.test(e.code)) return handled(), this.setView(viewForDigit(Number(e.code.slice(5))))
      // Ctrl+D: to the recycle bin, as Delete — Explorer's own key (it was ピン留め here: the user's choice to follow
      // Explorer, 2026-10-04)
      if (lk === 'd' && !e.shiftKey) return handled(), isHeld(e) ? undefined : void this.deleteSelected(false)
      if (lk === 'a' && e.shiftKey) return handled(), this.deselectAll()
      if (lk === 'a') return handled(), this.selectAll()
      if (lk === 'i') return handled(), this.invertSelection()
      if (lk === 'e' && e.shiftKey) {
        // Explorer: show the current folder in the navigation pane
        handled()
        return this.host.revealInNav(t.path)
      }
      if (lk === 'e') return handled(), this.focusFilter()
      // (a folder inside an archive is no place a terminal can start in)
      if (k === '`' || k === '@') return handled(), this.openTerminalHere()
      if (lk === 'n' && e.shiftKey) return handled(), void this.createFolder()
      // Explorer opens a new window here; this app's equivalent is a new tab on the same folder
      if (lk === 'n') return handled(), void this.openTab(t.path)
      if (lk === 'c' && e.shiftKey) return handled(), this.copyPaths(this.selectedPaths.join('\r\n') || t.path)
      if (lk === 'c') return handled(), void this.copySelection(false)
      if (lk === 'x') return handled(), void this.copySelection(true)
      if (lk === 'v') return handled(), void this.paste()
      if (lk === 'r') return handled(), void this.refreshOrSearch()
      if (lk === 'f' && e.shiftKey) return handled(), this.toggleSearchMode()
      if (lk === 'f') return handled(), this.focusFilter()
      if (lk === 'l' && e.shiftKey) return // Ctrl+Shift+L: theme toggle (handled globally)
      if (lk === 'l') return handled(), this.beginPathEdit()
      return
    }
    if (e.altKey && !altGr) {
      const lk = k.toLowerCase()
      if (lk === 's') return handled(), this.computeSelectedSizes()
      if (lk === 'd') return handled(), this.beginPathEdit()
      if (k === 'ArrowLeft') return handled(), this.back()
      if (k === 'ArrowRight') return handled(), this.forward()
      if (k === 'ArrowUp') return handled(), this.up()
      if (k === 'Home') return handled(), void this.navigate(this.host.homePath())
      return
    }
    // typing jumps to the first item whose name starts with what was typed (Explorer's type-ahead)
    if (k.length === 1 && !e.metaKey) {
      handled()
      // 設定 → 操作 → 入力で絞り込む: the typed text goes to the filter box instead of jumping to a name
      if (settings.typeToFilter && !this.isPage && !t.searchMode && !t.search) {
        this.filterInput.focus()
        this.filterInput.value += k
        this.filterInput.dispatchEvent(new Event('input'))
        return
      }
      this.typeAhead(k)
    }
  }

  private typeBuf = ''
  private typeAt = 0
  /**
   * Incremental "go to name": keys within a second extend the prefix; repeating one letter cycles through the
   * items that start with it, like Explorer.
   */
  private typeAhead(ch: string): void {
    const v = this.view
    if (!v.length) return
    const now = performance.now()
    if (now - this.typeAt > settings.tuning.typeAheadMs) this.typeBuf = ''
    this.typeAt = now
    const buf = this.typeBuf + ch.toLowerCase()
    this.typeBuf = buf
    const cycling = buf.length > 1 && [...buf].every((c) => c === buf[0])
    // (folded as the filter box folds: ＡＢＣ.txt answers to "abc")
    const prefix = fold(cycling ? buf[0] : buf)
    // a new first letter / a cycle continues after the cursor; a longer prefix may match the cursor item itself
    const start = buf.length === 1 || cycling ? this.tab.cursor + 1 : Math.max(0, this.tab.cursor)
    for (let n = 0; n < v.length; n++) {
      const i = (start + n) % v.length
      if (foldedName(v[i]).startsWith(prefix)) {
        this.selectOnly(i)
        this.scrollIntoView(i)
        return
      }
    }
  }


  private renameCandidate: string | null = null
  /** this list had the keyboard (in the window in front) when the press came: only then is a click on the selected
   *  name a second click. Going back to this pane from the other one by its selected item started a rename after
   *  0.55 s, and the next keys (Shift+F5…) were typed into it */
  private hadKeysAtPress = false
  private slowRenameTimer: ReturnType<typeof setTimeout> | null = null
  private wheelAt = 0
  private cancelSlowRename(): void {
    if (this.slowRenameTimer) clearTimeout(this.slowRenameTimer)
    this.slowRenameTimer = null
  }

  /** the item under the first press of a click (a double-click opens it only) */
  private firstPress: string | null = null
  private onListMouseDown(e: MouseEvent): void {
    this.scroller.focus({ preventScroll: true })
    this.cancelSlowRename()
    if (e.button === 0 && e.detail <= 1) {
      const at = (e.target as HTMLElement).closest<HTMLElement>('.row')
      this.firstPress = at ? (this.entryOf(at)?.path ?? null) : null
    }
    const head = (e.target as HTMLElement).closest<HTMLElement>('.group-head')
    if (head && e.button === 0) {
      this.selectGroup(head, { ctrl: e.ctrlKey, shift: e.shiftKey })
      return
    }
    const row = (e.target as HTMLElement).closest<HTMLElement>('.row')
    this.mouseDownRow = row
    if (e.button !== 0) return
    const ent = row ? this.entryOf(row) : undefined
    // a click on the name of the one selected item may turn into a rename (see the click handler)
    const t = this.tab
    this.renameCandidate =
      ent && this.hadKeysAtPress && !settings.singleClick && !e.shiftKey && !e.ctrlKey && t.selected.size === 1 && t.selected.has(ent.path)
        ? ent.path
        : null
    if (!ent) {
      // the scrollbar lives inside the scroller's box: a press on it must not start a rubber band
      const r = this.scroller.getBoundingClientRect()
      if (e.clientX >= r.left + this.scroller.clientWidth || e.clientY >= r.top + this.scroller.clientHeight) return // and the horizontal one (details on a narrow pane)
      if (!e.ctrlKey) {
        this.tab.selected.clear()
        this.renderList()
      }
      this.beginMarquee(e)
      return
    }
    const i = this.indexOfRow(row!, ent)
    // 項目チェック ボックス: adds / removes that one item, like Ctrl+click
    if ((e.target as HTMLElement).closest('.chk')) {
      this.renameCandidate = null
      this.toggle(i)
      return
    }
    // 範囲選択 from the blank part of an item's cell — beside the picture, around a short name — in the icon views, 並べて
    // 表示 and 一覧: their cells touch, 2–4 px apart, and there was hardly anywhere to start one (found 2026-10-23). The
    // press picks the item as a click does; a drag draws the rectangle instead of carrying the file (詳細 keeps its
    // whole-row drag, as Explorer's)
    if (this.tab.view !== 'details' && !this.onItemContent(e)) {
      e.preventDefault() // (no file drag from here)
      this.renameCandidate = null
      this.modClick = null
      const before = { sel: new Set(this.tab.selected), left: this.scroller.scrollLeft, top: this.scroller.scrollTop }
      if (e.shiftKey) this.selectRange(i, e.ctrlKey)
      else if (e.ctrlKey) this.toggle(i)
      else this.selectOnly(i)
      if (!e.shiftKey) this.beginMarquee(e, e.ctrlKey ? before.sel : new Set(), before)
      return
    }
    // Ctrl / Shift on an item already selected: a drag may follow (Ctrl copies, Shift moves the selection), so the
    // press leaves the selection as it is — Shift made a range from the anchor and Ctrl took the item out, and the
    // drag then carried other items than the ones chosen. The click without a drag does that (Explorer's way)
    this.modClick = null
    if ((e.shiftKey || e.ctrlKey) && this.tab.selected.has(ent.path)) {
      this.modClick = { path: ent.path, shift: e.shiftKey, ctrl: e.ctrlKey }
      return
    }
    if (e.shiftKey) this.selectRange(i, e.ctrlKey)
    else if (e.ctrlKey) this.toggle(i)
    else if (!this.tab.selected.has(ent.path)) this.selectOnly(i)
    else {
      // keep a multi-selection on mousedown (a drag may follow); `click` narrows it if nothing was dragged
      this.tab.cursor = i
      this.tab.anchor = i
      this.renderList()
    }
  }

  /** Entry behind a row element; undefined when the row is stale (list changed under the pointer). */
  private entryOf(row: HTMLElement): Entry | undefined {
    return this.view[Number(row.dataset['i'])]
  }
  /** O(1) index of a rendered row in `this.view` using its dataset index, falling back to `indexOf` if stale. */
  private indexOfRow(row: HTMLElement, ent: Entry): number {
    const i = Number(row.dataset['i'])
    return this.view[i] === ent ? i : this.view.indexOf(ent)
  }
  /** The press is on an item itself — its picture, its icon, the letters of its name — not on the blank part of its
   *  cell (a name's box spans the cell: its letters' own boxes are what counts) */
  private onItemContent(e: MouseEvent): boolean {
    const target = e.target as HTMLElement
    if (target.closest('.thumb, .icon, .ico, .chk, .rename-input')) return true
    const text = target.closest<HTMLElement>('.name, .tile-text')
    if (!text) return false
    const range = document.createRange()
    range.selectNodeContents(text)
    for (const r of range.getClientRects()) if (e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2) return true
    return false
  }

  // ---------- rubber-band (marquee) selection ----------
  /** Drag on empty space selects every cell the rectangle touches (marquee.ts); Ctrl keeps the previous selection.
   *  `base` / `at`: what stays selected and where the list was scrolled, when the press picked an item first */
  private beginMarquee(down: MouseEvent, base = down.ctrlKey ? new Set(this.tab.selected) : new Set<string>(), at?: { left: number; top: number }): void {
    startMarquee(down, base, down.ctrlKey, {
      scroller: this.scroller,
      rowsTop: ROWS_TOP,
      rowsHeight: () => this.geometry().height,
      selected: () => this.tab.selected,
      hits: (x0, y0, x1, y1) => {
        // hit-test the cell grid instead of the DOM: rows outside the virtual window have no element. Band by band
        // (グループで表示: each group's rows start under its header)
        const g = this.geometry()
        const { cols, cellW, cellH } = g
        const v = this.view
        const out: string[] = []
        for (const b of g.bands) {
          const rowsTop = b.top + g.headH
          if (rowsTop + b.rows * cellH < y0 || rowsTop > y1) continue
          const r0 = Math.max(0, Math.floor((y0 - rowsTop) / cellH))
          const r1 = Math.min(b.rows - 1, Math.floor((y1 - rowsTop) / cellH))
          for (let r = r0; r <= r1; r++) {
            for (let c = 0; c < cols; c++) {
              const i = b.start + r * cols + c
              if (i >= b.start + b.count || i >= v.length) break
              const cx0 = 6 + c * cellW
              if (cx0 <= x1 && cx0 + cellW >= x0) out.push(v[i].path)
            }
          }
        }
        return out
      },
      select: (keys) => {
        this.tab.selected.replace(keys)
        this.renderList()
      },
      end: (how) => {
        if (how === 'click') return
        this.mouseDownRow = null
        // the drag ended on empty space: the following `click` must not clear what was just selected
        this.suppressClick = true
        setTimeout(() => (this.suppressClick = false), 0)
        if (how === 'cancelled') return
        // the cursor goes into the new selection (its first item), as Explorer's focus does: left where it was, the
        // menu key would take the old cursor item for "not selected" and select it alone, and the preview would
        // go on showing it
        const t = this.tab
        const first = this.view.findIndex((e) => t.selected.has(e.path))
        if (first >= 0) {
          t.cursor = first
          t.anchor = first
          this.renderList()
        }
      }
    }, at)
  }
  private suppressClick = false
  /** when single-click mode last opened something (its double-click tail is ignored) */
  private singleOpenAt = 0

  // ---------- menus ----------
  /** The selection's property sheet (one combined sheet for several items), else the cursor item, else the folder. */
  showProperties(): void {
    // inside an archive the items have no files for Windows to describe: the archive's own sheet
    if (this.tab.archive) return void api.shell.properties([this.tab.archive.file])
    // nothing selected: the folder's own, as in Explorer (and as the empty part's 「プロパティ」 — the cursor's item came
    // up instead, while the menu listing Alt+Enter showed the folder's)
    const sel = this.selectedPaths
    let paths = sel.length ? sel : [this.tab.path]
    // search hits can come from different folders; the multi-item sheet needs one parent
    const parent = (parentOf(paths[0]) ?? '').toLowerCase()
    paths = paths.filter((p) => (parentOf(p) ?? '').toLowerCase() === parent)
    if (this.isPage) return
    void api.shell.properties(paths)
  }
  /** Inside an archive: what can be done with its items — open them, take them out, copy their paths. */
  private showArchiveEntryMenu(x: number, y: number): void {
    const sel = this.selectedEntries
    const one = sel.length === 1 ? sel[0] : null
    const dual = this.host.otherVisible()
    const items: MenuItem[] = [
      { label: t('開く'), icon: G.open, shortcut: 'Enter', action: () => this.openSelected() },
      ...(one && one.isDir
        ? [
            { label: t('新しいタブで開く'), icon: G.newTab, shortcut: 'Ctrl+Shift+Enter', action: () => void this.openTab(one.path) },
            ...(dual ? [{ label: t('反対側のペインで開く'), icon: G.otherPane, shortcut: 'Ctrl+Enter', action: () => void this.host.other(this).navigate(one.path) }] : [])
          ]
        : []),
      { separator: true },
      { label: t('コピー'), icon: G.copy, shortcut: keyLabel('copy', 'Ctrl+C'), action: () => void this.copySelection(false) },
      ...(dual ? [{ label: t('反対側へコピー'), icon: G.toOtherCopy, shortcut: keyLabel('toOtherCopy', 'Shift+F5'), action: () => void this.transferToOther('copy') }] : []),
      { label: t('書庫と同じフォルダーに取り出す'), icon: G.zip, action: () => void this.extractSelection(false) },
      { separator: true },
      { label: t('パスのコピー'), icon: G.link, shortcut: keyLabel('copyPath', 'Ctrl+Shift+C'), action: () => this.copyPaths(this.selectedPaths.join('\r\n')) }
    ]
    showMenu(x, y, items)
  }
  /** 「表示 ›」 of the list's menus: the views and the window's switches (viewmenu.ts, as the command bar's 「表示」). */
  private viewMenu(): MenuItem[] {
    return viewMenuItems({
      view: () => this.tab.view,
      setView: (m) => this.setView(m),
      setShowHidden: (on) => this.host.setShowHidden(on),
      previewVisible: () => this.host.previewVisible(),
      togglePreview: () => this.host.togglePreview(),
      setListPrefs: (patch) => this.host.setListPrefs(patch)
    })
  }
  /** Inside an archive, on the empty part of the list: how it is shown, and taking everything out. */
  private showArchiveBackgroundMenu(x: number, y: number): void {
    const tab = this.tab
    const arc = tab.archive!
    showMenu(x, y, [
      { label: t('表示'), icon: G.view, submenu: () => this.viewMenu() },
      { separator: true },
      ...(tab.locked ? [{ label: t('パスワードを入力…'), icon: G.properties, action: () => void this.unlockShown() }] : []),
      { label: t('すべて書庫と同じフォルダーに取り出す'), icon: G.zip, action: () => void this.extractSelection(false) },
      { label: t('最新の情報に更新'), icon: G.refresh, shortcut: keyLabel('refresh', 'F5'), action: () => void this.refresh() },
      { label: t('パスのコピー'), icon: G.link, action: () => this.copyPaths(tab.path) },
      { label: t('書庫のプロパティ'), icon: G.properties, shortcut: keyLabel('properties', 'Alt+Enter'), action: () => void api.shell.properties([arc.file]) }
    ])
  }
  private showEntryMenu(x: number, y: number): void {
    if (this.inArchive) return this.showArchiveEntryMenu(x, y)
    const sel = this.selectedEntries
    const one = sel.length === 1 ? sel[0] : null
    const cur = this.view[this.tab.cursor] ?? sel[0]
    if (!cur) return this.showBackgroundMenu(x, y)
    const dual = this.host.otherVisible()
    const mtp = this.inMtp || sel.some((e) => isMtpPath(e.path))
    const mtpRoot = this.inMtpRoot || sel.some((e) => mtpIsProtectedRoot(e.path))
    const otherMtp = dual && this.host.other(this).inMtp
    // Windows 11: the everyday commands as an icon row on top, the rest below, Windows' full menu last
    const iconRow: MenuIconButton[] = [
      { icon: G.cut, title: withKey(t('切り取り'), keyLabel('cut', 'Ctrl+X')), disabled: mtpRoot, action: () => void this.copySelection(true) },
      { icon: G.copy, title: withKey(t('コピー'), keyLabel('copy', 'Ctrl+C')), action: () => void this.copySelection(false) },
      { icon: G.rename, title: withKey(sel.length > 1 ? t('まとめて名前を変更') : t('名前の変更'), keyLabel('rename', 'F2')), disabled: mtpRoot, action: () => void this.rename() },
      { icon: G.delete, title: withKey(t('削除'), keyLabel('delete', 'Delete')), disabled: mtpRoot, action: () => void this.deleteSelected(false) }
    ]
    const items: MenuItem[] = [
      { label: t('開く'), icon: G.open, shortcut: 'Enter', action: () => this.openSelected() },
      // (its key said nowhere: R5)
      ...(one && !one.isDir ? [{ label: t('プログラムから開く'), icon: G.openWith, shortcut: 'Ctrl+Enter', action: () => this.openWithPath(one.path) }] : []),
      ...(one && one.isDir
        ? [
            { label: t('新しいタブで開く'), icon: G.newTab, shortcut: 'Ctrl+Shift+Enter', action: () => void this.openTab(one.path) },
            ...(dual ? [{ label: t('反対側のペインで開く'), icon: G.otherPane, shortcut: 'Ctrl+Enter', action: () => void this.host.other(this).navigate(one.path) }] : [])
          ]
        : []),
      // a search / flat / label list: the folder the item is in (Explorer's search results have this too)
      ...(one && this.tab.search
        ? [{ label: one.isDir ? t('フォルダーの場所を開く') : t('ファイルの場所を開く'), icon: G.open, action: () => void this.openLocation(one.path) }]
        : []),
      { separator: true },
      ...(dual
        ? [
            { label: t('反対側へコピー'), icon: G.toOtherCopy, shortcut: keyLabel('toOtherCopy', 'Shift+F5'), action: () => void this.transferToOther('copy') },
            ...(!mtpRoot ? [{ label: t('反対側へ移動'), icon: G.toOtherMove, shortcut: keyLabel('toOtherMove', 'Shift+F6'), action: () => void this.transferToOther('move') }] : [])
          ]
        : []),
      { label: t('コピー先…'), icon: G.copy, shortcut: keyLabel('copyTo', ''), action: () => this.host.sendTo(this, 'copy') },
      ...(!mtpRoot ? [{ label: t('移動先…'), icon: G.cut, shortcut: keyLabel('moveTo', ''), action: () => this.host.sendTo(this, 'move') }] : []),
      // F2: what is selected into a new folder of its own, named there and then
      ...(!mtpRoot ? [{ label: t('新しいフォルダーにまとめる'), icon: G.newFolder, shortcut: keyLabel('newFolderSel', ''), action: () => void this.newFolderWithSelection() }] : []),
      ...(feature('tray')
        ? [
            {
              label: sel.every((e) => inTray(e.path)) ? t('仮置きから外す') : t('仮置きに入れる'),
              icon: G.tray,
              shortcut: keyLabel('tray', 'Ctrl+S'),
              action: () => this.host.trayToggle(this.selectedPaths)
            }
          ]
        : []),
      ...(feature('labels')
        ? [
            (() => {
              // カラーラベル: one dot per color; the current one again takes it off
              const paths = this.selectedPaths
              const cur = commonLabel(paths)
              return {
                label: t('ラベル'),
                swatches: LABEL_COLORS.map((c) => ({
                  color: LABEL_HEX[c],
                  title: cur === c ? t('ラベルを外す') : LABEL_NAME[c],
                  on: cur === c,
                  action: () => labelWithUndo(paths, cur === c ? null : c)
                }))
              }
            })()
          ]
        : []),
      ...(one && one.isDir
        ? [{ label: pinLabel(one.path), icon: G.star, action: () => this.host.toggleFavorite(one.path) }]
        : []),
      ...(one && one.isDir && !mtpIsDeviceRoot(one.path)
        ? [
            {
              label: t('このフォルダーに貼り付け'),
              icon: G.paste,
              // (off with nothing to paste, as 貼り付け is; a picture or a text copied becomes a file in it, as Ctrl+V
              // makes one — it was on with an empty clipboard, and said there was nothing to paste for a picture)
              disabled: !canPaste(),
              action: () =>
                void pasteInto(one.path, undefined, () => this.pasteClipAsFile(one.path)).then((ok) => {
                  if (ok) void this.refresh()
                })
            }
          ]
        : []),
      ...(!mtp
        ? [
            { separator: true },
            // Windows 11's 「圧縮先 ›」: the one-click zip and the dialog for the other formats, in a menu of their own (the
            // menu ran past the window's height with every command on its first level)
            {
              label: t('圧縮先'),
              icon: G.zip,
              submenu: [
                { label: t('ZIP ファイル'), icon: G.zip, shortcut: keyLabel('zip', ''), action: () => void this.zipSelected() },
                { label: t('その他の形式…'), icon: G.zip, shortcut: keyLabel('pack', ''), action: () => void this.packSelected() }
              ]
            },
            ...(sel.length && sel.every((e) => !e.isDir && isArchiveExt(e.ext))
              ? [
                  { label: t('ここに展開'), icon: G.zip, shortcut: keyLabel('unzip', ''), action: () => void this.unzipSelected(false) },
                  ...(dual && !otherMtp ? [{ label: t('反対側のペインに展開'), icon: G.zip, action: () => void this.unzipSelected(true) }] : [])
                ]
              : []),
            // F4: pictures turned (a JPEG losslessly, by its orientation tag) or copied as JPEG / PNG
            ...(sel.length && sel.every((e) => !e.isDir && isPicture(e.ext))
              ? [
                  {
                    label: t('画像'),
                    icon: G.image,
                    submenu: [
                      ...(sel.every((e) => ROTATABLE.has(e.ext))
                        ? [
                            { label: t('右に回転'), icon: G.rotate, shortcut: keyLabel('rotateRight', ''), action: () => void this.rotateSelected(true) },
                            { label: t('左に回転'), icon: G.rotateLeft, shortcut: keyLabel('rotateLeft', ''), action: () => void this.rotateSelected(false) }
                          ]
                        : []),
                      { label: t('画像を変換…'), icon: G.convert, shortcut: keyLabel('convertImage', ''), action: () => void this.convertSelected() }
                    ]
                  }
                ]
              : []),
            ...(sel.some((e) => e.isDir) ? [{ label: t('フォルダーのサイズを計算'), icon: G.size, shortcut: keyLabel('size', 'Alt+S'), action: () => this.computeSelectedSizes() }] : []),
            { label: t('パスのコピー'), icon: G.link, shortcut: keyLabel('copyPath', 'Ctrl+Shift+C'), action: () => this.copyPaths(this.selectedPaths.join('\r\n')) },
            // a file's hash and the internet's mark (F5: Explorer has it as a box in the properties): rarely wanted, together
            // (ブロックの解除 for folders too: the files in them)
            ...(sel.length
              ? [
                  {
                    label: t('ファイルのツール'),
                    icon: G.tools,
                    submenu: [
                      ...(one && !one.isDir ? [{ label: t('ハッシュ (SHA-256) を計算'), icon: G.hash, shortcut: keyLabel('hash', ''), action: () => void this.computeHash(one) }] : []),
                      { label: t('ブロックの解除…'), icon: G.unblock, shortcut: keyLabel('unblock', ''), action: () => void this.unblockSelected() }
                    ]
                  }
                ]
              : []),
            // (no key shown for the terminal: the command's key opens the folder shown, this one the folder clicked)
            ...(one && one.isDir ? [{ label: t('ターミナルで開く'), icon: G.terminal, action: () => openTerminal(one.path) }] : []),
            ...(one && apps.code ? [{ label: t('{app} で開く', { app: apps.code }), icon: G.code, shortcut: keyLabel('vscode', ''), action: () => openInCode(one.path) }] : []),
            // Windows' share sheet takes files only
            ...(sel.every((e) => !e.isDir) ? [{ label: t('共有'), icon: G.share, shortcut: keyLabel('share', ''), action: () => shareFiles(sel.map((e) => e.path)) }] : [])
          ]
        : []),
      { separator: true },
      // (a line before it: the red one sat right on top of プロパティ)
      ...(!mtpRoot ? [{ label: t('完全に削除'), icon: G.delete, shortcut: keyLabel('deletePermanent', 'Shift+Delete'), danger: true, action: () => void this.deleteSelected(true) }] : []),
      { label: t('プロパティ'), icon: G.properties, shortcut: keyLabel('properties', 'Alt+Enter'), action: () => this.showProperties() },
      ...(!mtp
        ? [
            { separator: true },
            { label: t('その他のオプションを確認'), icon: G.moreOptions, shortcut: 'Shift+F10', action: () => void this.showNativeMenu(x, y, false) }
          ]
        : [])
    ]
    showMenu(x, y, items, iconRow)
  }
  private showBackgroundMenu(x: number, y: number): void {
    if (this.inArchive) return this.showArchiveBackgroundMenu(x, y)
    const p = this.tab.path
    const tab = this.tab
    const u = undoLabel()
    const r = redoLabel()
    const mtp = this.inMtp
    const mtpRoot = this.inMtpRoot
    showMenu(
      x,
      y,
      [
        // Explorer's 「表示 ›」「並べ替え ›」「グループで表示 ›」「新規作成 ›」: menus of their own beside this one (the six views
        // straight in this menu made it taller than the window, and it scrolled)
        { label: t('表示'), icon: G.view, submenu: () => this.viewMenu() },
        {
          label: t('並べ替え'),
          icon: G.sort,
          submenu: () => [
            ...(['name', 'mtime', 'ext', 'size', 'birthtime', 'taken', 'dims', 'duration'] as const).map((k) => ({
              label: COLUMNS[k].label,
              checked: tab.sortKey === k,
              action: () => this.sortBy(k, tab.sortAsc)
            })),
            { separator: true },
            { label: t('昇順'), checked: tab.sortAsc, action: () => this.sortBy(tab.sortKey, true) },
            { label: t('降順'), checked: !tab.sortAsc, action: () => this.sortBy(tab.sortKey, false) }
          ]
        },
        {
          label: t('グループで表示'),
          icon: G.details,
          submenu: () => [
            { label: t('グループなし'), checked: !tab.group, action: () => this.setGroup(null) },
            ...GROUP_KEYS.map((k) => ({ label: t('グループ: {name}', { name: COLUMNS[k].label }), checked: tab.group === k, action: () => this.setGroup(k) }))
          ]
        },
        ...(!mtpRoot
          ? [
              { separator: true },
              {
                label: t('新規作成'),
                icon: G.add,
                submenu: () => [
                  { label: t('フォルダー'), icon: G.newFolder, shortcut: keyLabel('newFolder', 'Ctrl+Shift+N'), action: () => void this.createFolder() },
                  ...(mtp
                    ? []
                    : [
                        { separator: true },
                        { label: t('テキスト ドキュメント'), icon: G.newFile, shortcut: keyLabel('newFile', ''), action: () => void this.createFile() },
                        // Windows' own kinds (Word, Excel, a bitmap…)
                        ...newFileTypes().map((k) => ({ label: k.name, icon: G.newFile, action: () => void this.createFile(k) }))
                      ])
                ]
              }
            ]
          : []),
        { separator: true },
        { label: u ? t('元に戻す（{label}）', { label: u }) : t('元に戻す'), icon: G.undo, shortcut: keyLabel('undo', 'Ctrl+Z'), disabled: !u, action: () => this.host.undo() },
        { label: r ? t('やり直す（{label}）', { label: r }) : t('やり直す'), icon: G.redo, shortcut: keyLabel('redo', 'Ctrl+Y'), disabled: !r, action: () => this.host.redo() },
        ...(feature('history')
          ? [
              { label: t('操作の履歴…'), icon: G.history, shortcut: keyLabel('history', 'Ctrl+Shift+H'), action: () => this.host.openHistory('steps') },
              ...(!mtp ? [{ label: t('このフォルダーで削除した項目…'), icon: G.binRestore, shortcut: keyLabel('deletedHere', ''), action: () => this.host.openHistory('deleted') }] : [])
            ]
          : []),
        { separator: true },
        { label: t('最新の情報に更新'), icon: G.refresh, shortcut: keyLabel('refresh', 'F5'), action: () => void this.refreshOrSearch() },
        { label: pinLabel(p), icon: G.star, shortcut: keyLabel('pin', ''), action: () => this.host.toggleFavorite(p) },
        // (one pane: nothing to follow — it said 「オン」 and did nothing)
        ...(feature('syncNav') && this.host.otherVisible()
          ? [{ label: t('ペインの同期ナビゲーション'), icon: G.link, checked: settings.syncNav, shortcut: keyLabel('sync', 'Ctrl+Shift+S'), action: () => this.host.setSyncNav(!settings.syncNav) }]
          : []),
        ...(feature('compare') && this.host.otherVisible()
          ? [{ label: t('左右のフォルダーを比較'), icon: G.compare, checked: this.host.compareOn(), shortcut: keyLabel('compare', 'Shift+F2'), action: () => this.host.toggleCompare() }]
          : []),
        ...(!mtp
          ? [
              { label: t('パスのコピー'), icon: G.link, action: () => this.copyPaths(p) },
              { label: t('ターミナルで開く'), icon: G.terminal, shortcut: keyLabel('terminal', 'Ctrl+`'), action: () => openTerminal(p) },
              ...(apps.code ? [{ label: t('{app} で開く', { app: apps.code }), icon: G.code, shortcut: keyLabel('vscode', ''), action: () => openInCode(p) }] : [])
            ]
          : []),
        { label: t('エクスプローラーで開く'), icon: G.explorer, shortcut: keyLabel('explorer', ''), action: () => void api.shell.openInExplorer(p) },
        { label: t('プロパティ'), icon: G.properties, shortcut: keyLabel('properties', 'Alt+Enter'), action: () => void api.shell.properties([p]) },
        ...(!mtp
          ? [
              { separator: true },
              { label: t('その他のオプションを確認'), icon: G.moreOptions, shortcut: 'Shift+F10', action: () => void this.showNativeMenu(x, y, false, true) }
            ]
          : [])
      ],
      // (only with something to paste: files, a picture or text — it was on with nothing there)
      [{ icon: G.paste, title: withKey(t('貼り付け'), keyLabel('paste', 'Ctrl+V')), disabled: mtpRoot || !canPaste(), action: () => void this.paste() }]
    )
  }

  /**
   * Windows' own context menu for the selection (or the folder background), drawn by the helper process: every
   * shell extension (7-Zip, VS Code, 送る, 新規作成…). Verbs the app does itself come back and run here.
   */
  async showNativeMenu(x: number, y: number, extended: boolean, background = false): Promise<void> {
    if (this.isPage) return
    // (Windows has no menu for items that are not files: the app's own shows instead)
    if (this.inArchive) return background ? this.showArchiveBackgroundMenu(x, y) : this.showArchiveEntryMenu(x, y)
    if (this.inMtp) return background ? this.showBackgroundMenu(x, y) : this.showEntryMenu(x, y)
    let sel = this.selectedEntries
    // Windows' menu works on items of one folder (it resolves every name against the first item's folder): search
    // hits from several folders keep to the folder of the item under the cursor, like the property sheet does
    const anchor = this.view[this.tab.cursor] ?? sel[0]
    if (anchor && sel.length > 1) {
      const dir = (parentOf(anchor.path) ?? '').toLowerCase()
      sel = sel.filter((e) => (parentOf(e.path) ?? '').toLowerCase() === dir)
    }
    const one = sel.length === 1 ? sel[0] : null
    const onItems = !background && sel.length > 0
    const r = !onItems
      ? await api.shell.nativeMenu({ dir: this.tab.path, x, y, extended })
      : await api.shell.nativeMenu({ paths: sel.map((e) => e.path), x, y, extended, isDir: !!one?.isDir })
    if (r.unavailable) {
      // (ended once under the menu, a shell extension taking it down: it is up again for the next try — a restart of the
      // app is for when it was given up on)
      await alert(
        t('Windows のメニューを表示できません'),
        r.retry ? t('メニューの表示中に補助プロセスが終了しました。もう一度お試しください。') : t('補助プロセスが動いていません。アプリを再起動してください。')
      )
      return
    }
    if (r.error) await alert(t('コマンドを実行できませんでした'), r.error)
    if (r.handled === false && r.verb) {
      switch (r.verb) {
        case 'rename':
          return void this.rename()
        case 'delete':
          return void this.deleteSelected(false)
        case 'paste':
          // on a folder item it means "into that folder", on the background "here"
          if (onItems && one?.isDir)
            return void pasteInto(one.path).then((ok) => {
              if (ok) void this.refresh()
            })
          return void this.paste()
        case 'newfolder':
          return void this.createFolder()
        case 'opennewwindow':
        case 'opennewtab':
          if (one) void this.openTab(one.path)
          return
        default:
          if (one?.isDir) void this.navigate(one.path) // open / explore
          return
      }
    }
    // whatever Windows ran (新規作成, 送る, 7-Zip …) may have changed this folder
    if (r.invoked) setTimeout(() => void this.refresh(), 400)
  }

  // ---------- rendering ----------
  render(): void {
    this.root.classList.toggle('active', this.host.isActive(this))
    this.root.classList.toggle('on-home', this.isHome)
    this.root.classList.toggle('on-trash', this.isTrash)
    this.renderTabs()
    this.renderPath()
    if (this.isHome) {
      void this.home.render()
      this.host.cursorChanged(this)
      return
    }
    this.homePick = null // (a folder now: the card picked on the home page is not what the preview follows)
    if (this.isTrash) {
      void this.trash.render()
      this.host.cursorChanged(this)
      return
    }
    this.renderHeader()
    this.renderList()
  }
  /** Re-measure after the pane's width changed (window resize, splitter drag, layout toggle). */
  relayout(): void {
    if (!this.tab) return // a resize before boot restored the tabs
    this.renderPath()
    this.renderList()
  }
  /** a tab just opened: its element slides in once (`.tab-new`) */
  private newTabId: string | null = null
  /** closed tabs still on the strip while they fade and narrow away, each with the animation taking it out */
  private leavingTabs = new Map<HTMLElement, Animation | null>()
  /** tabs that stay, on their way to a new width: stopped where they are when the strip changes again */
  private tabWidthAnims = new Map<HTMLElement, Animation>()
  /** counts the closes: the next step of an older one does nothing once a newer one has taken over */
  private tabPlan = 0
  /** while closed tabs go, ◀ ▶ ▾ stay as they are (for Ctrl+W, as the strip will be: leaveTabs) */
  private tabOverflowHeld = false
  /** the widths are let go when the pointer leaves the tab row (releaseTabWidths) */
  private releaseOnLeave = false

  /**
   * Closed tabs leave the strip (renderTabs: `gone` are out of `tabEls` already, `live` the tabs that stay, in order).
   *
   * A closed tab fades where it stands, and never drifts: sharing a full strip, the tabs left of it widened as it
   * narrowed and pushed it 50 px right (the user, 2026-10-07). So the tabs that stay hold their widths, and then:
   * - closed with the mouse (the pointer on the tab row), or several at once: the closed tabs narrow away, the tabs
   *   right of them close up, and all take their new share once the pointer leaves the row — the next tab's × comes
   *   under it for the next click, as in a browser
   * - otherwise (Ctrl+W, the tab's menu): every tab moves one way only. The tabs right of it go straight to their new
   *   places and widths while it fades, keeping the room the tabs left of it are to take; then they widen into that
   *   room as it goes. Closing up at their old widths first, the tabs right of it were pushed back right when all
   *   widened (2026-10-10)
   */
  private leaveTabs(live: HTMLElement[], gone: HTMLElement[]): void {
    for (const el of gone) {
      // (it is not the current one any more: two tabs looked selected while it narrowed)
      el.classList.add('tab-leaving')
      el.classList.remove('current')
      el.setAttribute('aria-selected', 'false')
    }
    // the last tab closed (or dragged to the other pane): the home tab taking its place takes it at once — while it
    // narrowed away, the new one came up at its side and the + jumped 240 px right and slid back
    if (live.some((el) => !el.isConnected)) {
      for (const el of gone) el.remove()
      return
    }
    const plan = ++this.tabPlan
    // what is on the screen now is where everything starts from: a tab still moving stops where it is
    this.stopTabMotion()
    if (!motionOk()) {
      for (const el of [...this.leavingTabs.keys(), ...gone]) el.remove()
      this.leavingTabs.clear()
      for (const el of this.tabEls.values()) el.style.flex = ''
      this.tabOverflowHeld = false
      this.updateTabOverflow()
      return
    }
    // ◀ ▶ ▾ stay as they are until the closed tabs have gone (stopped halfway, the tabs can stand a pixel past the
    // strip for a moment: the arrows came up for it, closing again as the others widened)
    this.tabOverflowHeld = true
    // (a tab still widening in is left to its own animation)
    const steady = live.filter((el) => el.isConnected && !el.classList.contains('tab-new'))
    const from = new Map(steady.map((el) => [el, this.holdTab(el)] as const))
    const older = this.leavingTabs.size
    for (const el of gone) this.leavingTabs.set(el, null)
    if (gone.length === 1 && !older && steady.length === live.length && !this.tabBar.matches(':hover')) {
      this.closeUpTabs(plan, gone[0], steady, from)
      return
    }
    for (const el of this.leavingTabs.keys()) {
      const a = this.fadeTab(el, 0, 220)
      a.finished.then(
        () => {
          if (this.leavingTabs.get(el) === a) this.tabGone(el, false)
        },
        () => {}
      )
    }
  }
  /** Ctrl+W and the like (leaveTabs): the tabs right of `g` close up to where they end, then the ones left of it widen. */
  private closeUpTabs(plan: number, g: HTMLElement, live: HTMLElement[], from: Map<HTMLElement, number>): void {
    // where they all end: measured with the closed tab out, the widths let go and ◀ ▶ ▾ as they will be (and stay)
    g.style.display = 'none'
    for (const el of live) el.style.flex = ''
    this.tabOverflowHeld = false
    this.updateTabOverflow()
    this.tabOverflowHeld = true
    const to = new Map(live.map((el) => [el, el.getBoundingClientRect().width] as const))
    for (const el of live) el.style.flex = `0 0 ${from.get(el)}px`
    g.style.display = ''
    const left = live.filter((el) => g.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)
    const right = live.filter((el) => !left.includes(el))
    const own = g.getBoundingClientRect().width + (parseFloat(getComputedStyle(g).marginRight) || 0)
    const room = Math.min(own, Math.max(0, left.reduce((n, el) => n + to.get(el)! - from.get(el)!, 0)))
    const a = this.fadeTab(g, room, 220)
    for (const el of right) this.widenTab(el, from.get(el)!, to.get(el)!, 220)
    const gone = (x: Animation): void => {
      x.finished.then(
        () => {
          if (plan === this.tabPlan) this.tabGone(g, true)
        },
        () => {}
      )
    }
    if (room < 0.5) return gone(a)
    // then, once it is all but gone (95 %: the rest of the curve hardly moves, and waiting for it looked like a halt),
    // the tabs left of it widen into that room as it narrows away — as much as they widen, it narrows, so the tabs
    // right of it stay put (but for the last of their own move).
    // Counted from when the fade began, not from the press: after a long frame (the PC busy) the fade began late, and
    // the tabs left of it widened while it could still be seen, pushing it 140 px right (6 times in 10 with the page
    // held up 120 ms, 2026-10-11)
    a.ready.then(
      () =>
        setTimeout(() => {
          if (plan !== this.tabPlan) return
          const b = this.fadeTab(g, 0, 200)
          gone(b)
          const widen = left.map((el) => this.widenTab(el, from.get(el)!, to.get(el)!, 200))
          // from now, not from the next frame: waiting for it, the closed tab stood still a frame while the tabs right
          // of it still widened, and they stepped back 1–3 px
          const now = document.timeline.currentTime
          if (now !== null) for (const x of [b, ...widen]) if (x) x.startTime = now
        }, 145),
      () => {} // (stopped before it began: a newer close took over)
    )
  }
  /**
   * Fade a closed tab out while its room on the strip (its width and the 2 px after it) goes to `room` px — its
   * padding with its width, so that it can narrow to nothing.
   */
  private fadeTab(el: HTMLElement, room: number, ms: number): Animation {
    // (on from where the last step left it: cancelled alone, it went back to its full width)
    const last = this.leavingTabs.get(el)
    if (last) this.stopAnimation(last)
    const cs = getComputedStyle(el)
    const w = el.getBoundingClientRect().width
    const m = parseFloat(cs.marginRight) || 0
    const [pl, pr] = [parseFloat(cs.paddingLeft) || 0, parseFloat(cs.paddingRight) || 0]
    // (its own style from here: nothing grows or shrinks it, no minimum width)
    el.style.flex = `0 0 ${w}px`
    el.style.minWidth = '0'
    el.style.maxWidth = 'none'
    const toM = Math.min(m, room)
    const toW = Math.max(0, room - toM)
    const k = w > 0 ? toW / w : 0
    const a = el.animate(
      [
        { flexBasis: `${w}px`, marginRight: `${m}px`, paddingLeft: `${pl}px`, paddingRight: `${pr}px`, opacity: cs.opacity },
        { flexBasis: `${toW}px`, marginRight: `${toM}px`, paddingLeft: `${pl * k}px`, paddingRight: `${pr * k}px`, opacity: 0 }
      ],
      { duration: ms, easing: EASE, fill: 'forwards' }
    )
    this.leavingTabs.set(el, a)
    return a
  }
  /** A tab that stays goes from `from` to `to` px wide, and is held there. */
  private widenTab(el: HTMLElement, from: number, to: number, ms: number): Animation | null {
    el.style.flex = `0 0 ${to}px`
    return this.animateTabWidth(el, from, to, ms)
  }
  /** Move a tab's width from `from` to `to` px (over its own style, which it has again after) */
  private animateTabWidth(el: HTMLElement, from: number, to: number, ms: number): Animation | null {
    if (Math.abs(to - from) < 0.5) return null
    const a = el.animate([{ flex: `0 0 ${from}px` }, { flex: `0 0 ${to}px` }], { duration: ms, easing: EASE })
    this.tabWidthAnims.set(el, a)
    a.finished.then(
      () => {
        if (this.tabWidthAnims.get(el) === a) this.tabWidthAnims.delete(el)
      },
      () => {}
    )
    return a
  }
  /** Hold a tab at the width it has now. */
  private holdTab(el: HTMLElement): number {
    const w = el.getBoundingClientRect().width
    el.style.flex = `0 0 ${w}px`
    return w
  }
  /**
   * Stop the tabs' widths where they are: what an animation shows now stays as the tab's own style. A width animation
   * stopped without it ran on to its end and then jumped back to the width held before it (closing again while the
   * others widened).
   */
  private stopTabWidths(): void {
    for (const a of this.tabWidthAnims.values()) this.stopAnimation(a)
    this.tabWidthAnims.clear()
  }
  /** …and the closed tabs' fading too */
  private stopTabMotion(): void {
    this.stopTabWidths()
    for (const [el, a] of this.leavingTabs) {
      if (!a) continue
      this.stopAnimation(a)
      this.leavingTabs.set(el, null)
    }
  }
  private stopAnimation(a: Animation): void {
    try {
      a.commitStyles() // (throws for a tab not drawn: a hidden pane)
    } catch {
      /* it stops as it is */
    }
    a.cancel()
  }
  /** A closed tab has narrowed away: it goes, and once the last one has, the others take their share. */
  private tabGone(el: HTMLElement, now: boolean): void {
    this.leavingTabs.get(el)?.cancel()
    this.leavingTabs.delete(el)
    el.remove()
    if (this.leavingTabs.size) return void this.updateTabOverflow()
    this.tabOverflowHeld = false
    this.releaseTabWidths(now)
  }
  /**
   * Let them take their share of the strip again, widening from where they are to where they end (measured): toward the
   * 240 px basis they reached their share in two frames. Closed with the mouse, not while it is on the tab row — the
   * next tab's × stays under it for the next click, as in a browser (`now`: they are at their share already).
   */
  private releaseTabWidths(now = false): void {
    if (!now && this.tabBar.matches(':hover')) {
      this.updateTabOverflow()
      if (this.releaseOnLeave) return
      this.releaseOnLeave = true
      const later = (): void => {
        this.releaseOnLeave = false
        if (!this.leavingTabs.size) this.releaseTabWidths()
      }
      this.tabBar.addEventListener('pointerleave', later, { once: true })
      return
    }
    this.stopTabWidths()
    const held = [...this.tabEls.values()].filter((el) => el.style.flex)
    const from = held.map((el) => el.getBoundingClientRect().width)
    for (const el of held) el.style.flex = ''
    // ◀ ▶ ▾ as they will be, before measuring: measured with the arrows still up, the tabs widened to a share 15 px
    // short of theirs and jumped to it at the end
    this.updateTabOverflow()
    const to = held.map((el) => el.getBoundingClientRect().width)
    if (motionOk()) held.forEach((el, i) => this.animateTabWidth(el, from[i], to[i], 200))
  }
  /** tab elements by tab id, kept across renders: moving or rebuilding them would replay the entrance */
  private tabEls = new Map<string, HTMLElement>()
  private tabAdd: HTMLElement | null = null
  renderTabs(): void {
    // (a tab opened next to a pinned one, or dragged in among them, joins the unpinned ones: F7)
    this.orderPinned()
    const els: HTMLElement[] = []
    const live = new Set<string>()
    this.tabs.forEach((tb, i) => {
      live.add(tb.id)
      let tab = this.tabEls.get(tb.id)
      if (!tab) {
        tab = h('div', 'tab')
        const el = tab
        el.append(h('span', 'tab-icon'), h('span', 'tab-label'))
        const x = h('button', 'tab-close', { title: t('閉じる') }, svg(ICON.close, 12))
        x.addEventListener('click', (e) => {
          e.stopPropagation()
          this.closeTab(Number(el.dataset['i']))
          this.focus()
        })
        el.append(x)
        // on the press, as Explorer's and a browser's tabs: on the click, a press that moved a little became a drag of
        // the tab and nothing switched (its ✕ does not switch to it)
        el.addEventListener('mousedown', (e) => {
          const i = Number(el.dataset['i'])
          if (e.button === 0 && i !== this.active && !(e.target as HTMLElement).closest('.tab-close')) this.switchTab(i)
        })
        // (the keyboard goes to the list shown: a click left it on the page, and ↑↓ Enter Delete did nothing)
        el.addEventListener('click', () => {
          const i = Number(el.dataset['i'])
          if (i !== this.active) this.switchTab(i)
          this.focus()
        })
        // a tab can be dragged: along the strip to reorder it, or onto the other pane's strip to move it there
        el.draggable = true
        el.addEventListener('dragstart', (e) => {
          const tab = this.tabs[Number(el.dataset['i'])]
          if (!tab || !e.dataTransfer) return
          draggingTab = { from: this, id: tab.id }
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', tab.path) // (a drag needs some data; the app reads draggingTab)
        })
        el.addEventListener('dragend', () => {
          draggingTab = null
          for (const p of [this, this.host.other(this)]) p.clearTabDropMarks()
          // (moved along the strip: the keyboard back to the list — the press left it on <body>. Into the other pane,
          // that one has taken it)
          if (document.activeElement === document.body) this.focus()
        })
        if (tb.id === this.newTabId) {
          el.classList.add('tab-new')
          el.addEventListener(
            'animationend',
            () => {
              el.classList.remove('tab-new')
              this.updateTabOverflow() // (it has its full width only now)
              this.revealCurrentTab()
            },
            { once: true }
          )
        }
        this.tabEls.set(tb.id, el)
      }
      tab.classList.toggle('current', i === this.active)
      tab.classList.toggle('pinned', !!tb.pinned)
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-selected', String(i === this.active))
      tab.dataset['i'] = String(i)
      // a tab showing search results (or a flat / label list) says so, as Explorer's search tabs do: its name is the
      // search, its icon a magnifier; a filtered one carries a mark — coming back to it, its files looked gone
      const found = tb.search
      // (the home page and the recycle bin by their names: the tooltip said "home:")
      const where = isPagePath(tb.path) ? baseName(tb.path) : tb.path
      tab.title = found ? `${found.query}\n${where}` : tb.filter ? `${where}\n${t('絞り込み: {text}', { text: tb.filter })}` : where
      tab.classList.toggle('filtered', !found && !!tb.filter)
      const label = found ? found.query : tb.path.length <= 3 ? tb.path.slice(0, 2) : baseName(tb.path)
      const [ico, lbl] = [tab.children[0] as HTMLElement, tab.children[1] as HTMLElement]
      if (lbl.textContent !== label) lbl.textContent = label
      // (a pinned tab shows the start of its name only: the whole is said, and shown in its tooltip)
      tab.setAttribute('aria-label', tb.pinned ? t('{name}（固定）', { name: label }) : label)
      // the folder's own icon, as in Explorer (a drive, Downloads' arrow…); the home page has a house, the bin a can
      const key = found ? 'search:' : tb.path.toLowerCase()
      if (ico.dataset['for'] !== key) {
        ico.dataset['for'] = key
        ico.replaceChildren(found ? svg(ICON.search, 16) : tabIcon(tb.path))
      }
      els.push(tab)
    })
    this.newTabId = null
    // closed tabs fade and narrow away, then go (measured as the strip stands, before anything new is put in it); they
    // no longer count for the order below
    const closing = [...this.tabEls].filter(([id]) => !live.has(id))
    for (const [id] of closing) this.tabEls.delete(id)
    if (closing.length) this.leaveTabs(els, closing.map(([, el]) => el))
    // put them in order, touching only what is out of place (a moved element would replay its entrance); tabs on
    // their way out stay where they are
    let ref = this.tabStrip.firstElementChild
    for (const el of els) {
      while (ref && ref.classList.contains('tab-leaving')) ref = ref.nextElementSibling
      if (ref === el) ref = ref.nextElementSibling
      else this.tabStrip.insertBefore(el, ref)
    }
    this.updateTabOverflow()
    // into view when the current tab changed or tabs came or went — not at every drawing: the folder on show read
    // again (a download landing) slid a strip scrolled by hand back to the current tab each time
    const sig = `${this.tab?.id}|${this.tabs.length}`
    if (sig !== this.revealedSig) {
      this.revealedSig = sig
      this.revealCurrentTab()
    }
  }
  private revealedSig = ''
  /** files held over a tab: which one, and the timer that switches to it */
  private tabHover: { id: string; timer: ReturnType<typeof setTimeout> } | null = null
  /** Where a tab dropped at `x` goes: before the first tab whose middle is right of it. */
  private tabInsertIndex(x: number): number {
    const els = [...this.tabBar.querySelectorAll<HTMLElement>('.tab:not(.tab-leaving)')]
    for (const el of els) {
      const r = el.getBoundingClientRect()
      if (x < r.left + r.width / 2) return Number(el.dataset['i'])
    }
    return this.tabs.length
  }
  /** The line showing where a dragged tab would land. */
  private markTabDrop(at: number): void {
    const els = [...this.tabBar.querySelectorAll<HTMLElement>('.tab:not(.tab-leaving)')]
    els.forEach((el) => {
      const i = Number(el.dataset['i'])
      el.classList.toggle('drop-before', i === at)
      el.classList.toggle('drop-after', at === this.tabs.length && i === this.tabs.length - 1)
    })
  }
  /** Take the drop marks off; the hover timer stops too unless it is for the tab `keepHoverOn` (still under the files). */
  clearTabDropMarks(keepHoverOn?: string): void {
    for (const el of this.tabBar.querySelectorAll('.drop-before, .drop-after, .drop-target')) el.classList.remove('drop-before', 'drop-after', 'drop-target')
    if (this.tabHover && this.tabHover.id === keepHoverOn) return
    if (this.tabHover) clearTimeout(this.tabHover.timer)
    this.tabHover = null
  }
  /** A tab dropped at position `at` of this strip: reordered here, or taken over from the other pane. */
  private receiveTab(from: PaneView, id: string, at: number): void {
    this.bgRun = null
    if (from === this) {
      const i = this.tabs.findIndex((x) => x.id === id)
      if (i < 0) return
      const current = this.tab
      const [tab] = this.tabs.splice(i, 1)
      this.tabs.splice(at > i ? at - 1 : at, 0, tab)
      this.active = this.tabs.indexOf(current)
      this.renderTabs()
      this.host.persist()
      return
    }
    const tab = from.detachTab(id)
    if (!tab) return
    this.saveScroll() // (before the strip changes: the current index is about to mean another tab)
    this.tabs.splice(Math.min(at, this.tabs.length), 0, tab)
    this.host.activate(this)
    this.switchTab(this.tabs.indexOf(tab), null)
    this.focus()
    this.host.persist()
  }
  /** Hand a tab over to the other pane (dragged across): gone from this strip; the last one leaves a home tab. */
  detachTab(id: string): Tab | null {
    const i = this.tabs.findIndex((x) => x.id === id)
    if (i < 0) return null
    this.bgRun = null
    const wasCurrent = i === this.active
    if (wasCurrent) this.saveScroll()
    const [tab] = this.tabs.splice(i, 1)
    if (!this.tabs.length) {
      const home = newTab(HOME_PATH)
      this.tabs.push(home)
      void this.load(home)
    }
    if (wasCurrent) this.switchTab(Math.min(i, this.tabs.length - 1), null)
    else {
      if (i < this.active) this.active--
      this.renderTabs()
    }
    return tab
  }

  computeHash(e: Entry | null = this.selectedEntries.length === 1 ? this.selectedEntries[0] : this.cursorEntry): Promise<void> {
    return computeHash(this, e)
  }

  /** A path separator clicked: the folders inside the part left of it, the one the path goes on to checked. */
  private async subfolderMenu(s: HTMLElement): Promise<void> {
    const of = s.dataset['of']!
    const asked = this.tab.path
    let names: string[]
    try {
      names = await api.fs.subdirs(of, settings.showHidden)
    } catch (err) {
      await alert(t('フォルダーを開けませんでした'), (err as Error).message)
      return
    }
    if (!s.isConnected) {
      // the bar was drawn again meanwhile (a re-list in the background, a resize): the same separator, as long as the
      // path is the same — the menu silently did not come (R4)
      const again = [...this.crumbs.querySelectorAll<HTMLElement>('.crumb-sep')].find((x) => x.dataset['of'] === of)
      if (!again || !isSamePath(this.tab.path, asked)) return
      s = again
    }
    const r = s.getBoundingClientRect()
    const cur = this.tab.path.toLowerCase()
    // (typing a name's first letters jumps to it in the menu; past this many, the folder itself is the way in)
    const MAX = 1000
    const items: MenuItem[] = names.slice(0, MAX).map((n) => {
      const p = joinPath(of, n)
      const onPath = cur === p.toLowerCase() || cur.startsWith(p.toLowerCase() + '\\')
      return { label: n, icon: G.open, checked: onPath || undefined, action: () => void this.navigate(p) }
    })
    if (names.length > MAX) items.push({ separator: true }, { label: t('ほか {n} 個 — このフォルダーを開く', { n: names.length - MAX }), icon: G.open, action: () => void this.navigate(of) })
    if (!items.length) items.push({ label: t('（フォルダーはありません）'), disabled: true })
    showMenu(r.left, r.bottom + 2, items)
  }

  private renderPath(): void {
    const tab = this.tab
    // what a screen reader calls the list: the folder it shows
    this.scroller.setAttribute('aria-label', baseName(tab.path) || tab.path)
    this.crumbs.replaceChildren()
    const parts = breadcrumbs(tab.path)
    const crumbEl = (c: { label: string; path: string }, last: boolean): HTMLElement =>
      h('span', 'crumb' + (last ? ' last' : ''), { 'data-path': c.path, title: isPagePath(c.path) ? c.label : c.path }, c.label)
    // a separator lists the folders inside the part left of it (Explorer's › arrows)
    const sep = (of: string): HTMLElement => h('span', 'crumb-sep', { 'data-of': of, title: t('この中のフォルダー') }, '›')
    // "C: › … › parent › current": the root stays, middle levels collapse into "…"
    const build = (hide: number): void => {
      this.crumbs.replaceChildren()
      const root = parts[0]
      const hidden = parts.slice(1, 1 + hide)
      const tail = parts.slice(1 + hide)
      this.crumbs.append(crumbEl(root, parts.length === 1))
      const home = isPagePath(tab.path) // (a page has no folders inside it to list)
      if (hidden.length) {
        const more = h('span', 'crumb more', { title: hidden.map((p) => p.label).join(' › ') }, '…')
        more.addEventListener('click', (e) => {
          e.stopPropagation()
          const r = more.getBoundingClientRect()
          showMenu(
            r.left,
            r.bottom + 2,
            hidden.map((p) => ({ label: p.label, action: () => this.navigate(p.path) }))
          )
        })
        this.crumbs.append(sep(root.path), more)
      }
      tail.forEach((c, i) => {
        const left = i > 0 ? tail[i - 1].path : hidden.length ? hidden[hidden.length - 1].path : root.path
        this.crumbs.append(sep(left), crumbEl(c, i === tail.length - 1))
      })
      // and after the current folder: what is inside it
      if (!home) this.crumbs.append(sep(parts[parts.length - 1].path))
    }
    // measured with the current folder at its full width (styles.css .crumbs.measuring): the upper levels give way first,
    // and only when "C: › … › current" does not fit either does the current folder's name end in "…"
    let hide = 0
    this.crumbs.classList.add('measuring')
    build(hide)
    while (this.crumbs.scrollWidth > this.crumbs.clientWidth && hide < parts.length - 2) build(++hide)
    this.crumbs.classList.remove('measuring')
    const btns = this.toolLeft.querySelectorAll<HTMLButtonElement>('button')
    // (a list in place of the folder: 戻る goes back to the folder)
    btns[0].disabled = tab.historyIndex <= 0 && !tab.search && !tab.usage
    btns[1].disabled = tab.historyIndex >= tab.history.length - 1
    btns[2].disabled = !upFrom(tab.path)
    this.applySearchMode()
  }
  private renderHeader(): void {
    const t = this.tab
    // view mode: column header only in details; the scroller carries a mode class for CSS
    this.header.hidden = t.view !== 'details'
    if (this.header.dataset['sig'] !== columnSig()) this.buildHeader()
    for (const m of VIEW_MODES) this.scroller.classList.toggle('mode-' + m, t.view === m)
    for (const b of this.statusViews.querySelectorAll<HTMLElement>('.sb-view')) setPressed(b, b.dataset['mode'] === t.view)
    for (const c of this.header.querySelectorAll<HTMLElement>('.col')) {
      const on = c.dataset['key'] === t.sortKey
      c.classList.toggle('sorted', on)
      c.classList.toggle('desc', on && !t.sortAsc)
    }
  }
  private scheduleRows(): void {
    if (this.rafPending) return
    this.rafPending = true
    requestAnimationFrame(() => {
      this.rafPending = false
      this.renderRows()
    })
  }
  renderList(): void {
    const tab = this.tab
    const v = this.view
    if (tab.usage && !tab.search) this.usageTotal = v.reduce((s, e) => s + Math.max(0, this.usageOf(e)), 0)
    this.spacer.style.height = this.geometry().height + 'px'
    // a button here had the keyboard (再試行 pressed with Enter, パスワードを入力… after the dialog): it is made again
    // below, and the keyboard went to <body> — taken back to the list (CLAUDE.md: what is made again keeps it, R5)
    const hadKeys = this.empty.contains(document.activeElement)
    this.empty.textContent = tab.error
      ? tab.error
      : tab.loading
        ? t('読み込み中…')
        : v.length
          ? ''
          : tab.search
            ? tab.search.running
              ? t('検索中…')
              : tab.search.error
                ? t('検索できませんでした: {error}', { error: tab.search.error })
                : tab.search.needWalk
                  ? t('Enter で検索します（フォルダーを順にたどります）')
                  : t('見つかりませんでした')
            : tab.filter
              ? t('一致する項目はありません')
              : this.cmp?.onlyDiff && tab.entries.length
                ? t('違いはありません')
                : t('このフォルダーは空です')
    this.empty.classList.toggle('error', !!tab.error)
    // an archive whose names are encrypted too: its password opens it (one button, put back after the text above)
    const locked = !!tab.error && !!tab.locked && !!tab.archive
    this.empty.classList.toggle('locked', locked)
    if (locked) {
      this.unlockBtn ??= h('button', 'btn', undefined, t('パスワードを入力…'))
      this.unlockBtn.onclick = () => void this.unlockShown()
      this.empty.append(this.unlockBtn)
    }
    // a folder that could not be read: the way on — again (a drive that woke up, a server back), and for a refusal
    // Explorer, which asks Windows to let the user in (「続行」 grants access) — only the text was there (R4)
    if (tab.error && !locked && !this.isPage) {
      const acts = h('div', 'list-empty-actions')
      const again = h('button', 'btn', undefined, t('再試行'))
      again.onclick = () => void this.refresh()
      acts.append(again)
      if (tab.denied && !tab.archive) {
        const ex = h('button', 'btn', undefined, t('エクスプローラーで開く'))
        const where = tab.path
        ex.onclick = () => void api.shell.openInExplorer(where)
        acts.append(ex)
      }
      this.empty.append(acts)
    }
    // the filter let nothing through: what in it was not read as a condition (size:大きい looked for that name), and the
    // way on — below this folder too, with the same words (R4)
    const noMatch = !tab.loading && !tab.error && !v.length && !tab.search && !!tab.filter.trim()
    this.empty.classList.toggle('nomatch', noMatch)
    if (noMatch) {
      const bad = unreadableConditions(tab.filter)
      if (bad.length) this.empty.append(h('div', 'list-empty-note', {}, t('「{terms}」は条件として読めないため、名前として探しました', { terms: bad.join(' ') })))
      if (!this.inArchive) {
        const words = tab.filter
        this.deeperBtn ??= h('button', 'btn', undefined, t('サブフォルダーも検索'))
        this.deeperBtn.onclick = () => this.searchBelow(words)
        this.empty.append(this.deeperBtn)
      }
    }
    this.empty.classList.toggle('loading', tab.loading && !tab.error && !v.length)
    this.empty.style.display = v.length ? 'none' : ''
    if (hadKeys && !this.empty.contains(document.activeElement)) this.scroller.focus({ preventScroll: true })
    this.renderRows()
    this.renderStatus()
    this.host.cursorChanged(this)
  }
  private hitsTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * New search / flat-view hits: the list is filtered and sorted whole every time, so not for every batch (one every
   * 150 ms or 200 items: 50,000 hits kept the page busy for half a minute) — at most every 250 ms, less often as the
   * list grows.
   */
  private scheduleHitsRender(): void {
    if (this.hitsTimer) return
    const n = this.tab.search?.hits.length ?? 0
    this.hitsTimer = setTimeout(() => this.renderHitsNow(), n > 20_000 ? 1000 : n > 5000 ? 500 : 250)
  }
  private renderHitsNow(): void {
    if (this.hitsTimer) clearTimeout(this.hitsTimer)
    this.hitsTimer = null
    this.invalidateView()
    this.renderList()
  }
  /** Entry under the cursor (for the preview panel). */
  get cursorEntry(): Entry | null {
    return this.view[this.tab.cursor] ?? null
  }
  /** What the preview (and クイックルック) shows for this pane: the item under the cursor, or on the home page the card
   *  picked — a recent file there showed nothing, and Space did nothing (as Explorer's home shows it) */
  get previewEntry(): Entry | null {
    // (the recycle bin page: nothing — its items are not files to open where they are)
    return this.isHome ? this.homePick : this.isTrash ? null : this.cursorEntry
  }
  homePick: Entry | null = null
  private homePickSeq = 0
  /** A card picked on the home page: made an item as the list's are (its size, its time, whether it is online-only —
   *  that one is not read for a preview), then the preview follows. */
  private pickHome(path: string | null, isDir: boolean): void {
    const my = ++this.homePickSeq
    // (none until the card's item is known: a Space in between showed the card picked before — the preview keeps
    // showing it meanwhile, with no blank in between)
    this.homePick = null
    if (path === null) return this.host.cursorChanged(this)
    // (not known whether it is online-only: taken as if it were — it is then not read)
    const state = isDir ? Promise.resolve<CloudState[]>([0]) : api.fs.cloud([path]).catch((): CloudState[] => [1])
    void Promise.all([api.fs.stat(path), state]).then(([st, cloud]) => {
      if (my !== this.homePickSeq || !this.isHome) return
      if (st) {
        const e = stubEntry(path, st.isDir, st.mtime, st.isDir)
        e.size = st.size
        e.birthtime = st.birthtime
        e.cloud = cloud[0] ?? 0
        this.homePick = e
      } else this.homePick = null
      this.host.cursorChanged(this)
    })
  }
  /** The cursor to the item at `path`, into view, the selection as it is (クイックルック walking the items picked). */
  focusPathOnly(path: string): void {
    const i = this.view.findIndex((e) => isSamePath(e.path, path))
    if (i >= 0) this.moveCursor(i, false, true)
  }
  /** Live row elements keyed by entry path. Rows are reused across selection / cursor / scroll updates so
   *  a mousedown that re-renders doesn't swap the element under the pointer (which would break click → dblclick). */
  private rowEls = new Map<string, HTMLElement>()
  private rowRefs = new WeakMap<HTMLElement, RowRefs>()

  private get thumbOwner(): string {
    return `pane${this.index}`
  }
  /** Without the helper: images load themselves and videos get a frame grabbed in the page — never for
   *  online-only cloud files, which would be downloaded just to draw a preview. */
  private pageThumb(e: Entry, show: (url: string) => void): void {
    if (e.cloud === 1 || isMtpPath(e.path)) return
    if (IMAGE_EXT.has(e.ext)) show(fileUrl(e.path))
    else if (VIDEO_EXT.has(e.ext)) {
      const cached = videoThumb(e.path, e.mtime, e.size, show)
      if (cached) show(cached)
    }
  }

  private buildRow(e: Entry, t: Tab): HTMLElement {
    const row = h('div', 'row', { draggable: 'true', role: 'option' })
    row.dataset['mode'] = t.view
    row.dataset['sig'] = this.rowLayoutSig(t)
    // tooltips where the name may be clipped or the folder matters (grid modes, search hits)
    if (t.search) row.title = e.path
    // (as the name is shown: with extensions hidden, the tooltip showed the one the cell hides)
    else if (t.view !== 'details') row.title = displayName(e)
    if (isGridView(t.view) || t.view === 'tiles') {
      // thumbnail grid (and tiles): the shell icon first; Windows' thumbnail replaces it when there is one
      const size = GRID_ICON[t.view]
      const thumb = h('div', 'thumb')
      thumb.append(iconEl(e, size.icon))
      // a shortcut / link carries Explorer's arrow on its picture
      if (isLinkLike(e)) thumb.classList.add('link')
      if (settings.checkboxes) row.append(h('span', 'chk'))
      // 設定 → 機能 → サムネイル off: icons only (Explorer's 「常にアイコンを表示し、縮小版は表示しない」). Folders too, as
      // Windows 11 draws them (the folder with a look at what is inside) — not on a network share or a mapped network
      // drive (it would read into every folder) and not links
      const folderPeek = e.isDir && !e.isLink && !isNetworkPath(e.path)
      // (an item inside an archive has no file of its own to make a picture of: its icon stays)
      if ((!e.isDir || folderPeek) && !e.virt && feature('thumbnails')) {
        // fades in when it arrives later; one already cached shows at once (fading every row in again while
        // scrolling flickers). Only the picture is swapped: the marks on its corners stay
        const put = (url: string, fade = true): void => {
          const img = h('img', fade ? 'thumb-img' : 'thumb-img instant', { alt: '', draggable: 'false' })
          img.src = url
          if (FILM_EXTS.has(e.ext)) img.classList.add('film')
          if (e.isDir) img.classList.add('dir') // (a folder's picture has its own shape: no frame)
          thumb.firstElementChild?.replaceWith(img)
        }
        // arriving later: only if this row is still the one on screen (it is not registered yet while building)
        const later = (url: string): void => {
          if (this.rowEls.get(e.path) !== row) return
          if (url === 'fallback') this.pageThumb(e, put)
          else put(url)
        }
        // Windows makes no thumbnail for SVG: the page draws it (as an image it runs no script and loads nothing)
        if (e.ext === '.svg' && e.cloud !== 1 && !isMtpPath(e.path)) put(fileUrl(e.path), false)
        else {
          // a folder's picture at the icon's size, as Explorer draws it: it lines up with the folders that have none
          const px = e.isDir ? size.icon : size.thumb
          // ranked by renderRows while this row is on screen (rankThumbs drops every other request)
          row.dataset['thumb'] = thumbKey(e, px)
          const now = shellThumb(e, px, this.thumbOwner, later)
          if (now === 'fallback') this.pageThumb(e, put)
          else if (now) put(now, false)
        }
      }
      const nm = h('div', 'name', {}, displayName(e))
      // OneDrive's state on the picture's corner, as Explorer draws it: after the name it fell on the third line of a
      // long name, which the two-line name cuts off
      this.cloudBadge(thumb, e)
      if (t.view === 'tiles') {
        // 並べて表示: the name, then the kind and the size beside the picture, as Explorer's tiles (a folder: its kind)
        const text = h('div', 'tile-text', {}, nm, h('div', 'tile-sub', {}, this.cellText('ext', e)))
        if (!e.isDir) text.append(h('div', 'tile-sub', {}, this.cellText('size', e)))
        row.append(thumb, text)
      } else row.append(thumb, nm)
      this.rowRefs.set(row, {
        name: nm,
        thumb,
        sizeCell: null,
        lbl: null,
        cmp: null,
        parked: null,
        lastI: -1,
        lastSel: null,
        lastCur: null,
        lastSetSize: -1,
        lastTransform: '',
        lastWidth: ''
      })
      return row
    }
    const ic = iconEl(e)
    const nm = h('span', 'name', {}, displayName(e))
    const nameCell = h('div', 'col col-name', {}, isLinkLike(e) ? h('span', 'ico link', {}, ic) : ic, nm)
    if (settings.checkboxes) nameCell.prepend(h('span', 'chk'))
    this.cloudBadge(nameCell, e)
    if (t.search && t.view === 'details') {
      // where it is: below the search's folder as a relative path; anywhere else (a label list gathers items from
      // everywhere) as the full folder path
      const parent = parentOf(e.path) ?? ''
      const rel = isInsideOf(parent, t.path) ? normalizePath(parent).slice(normalizePath(t.path).length).replace(/^\\/, '') : parent
      if (rel) nameCell.append(h('span', 'sub', {}, rel))
    }
    row.append(nameCell)
    let sizeCell: HTMLElement | null = null
    if (t.view === 'details') {
      for (const key of settings.columns.visible) {
        if (key === 'name') continue
        const cell = h('div', `col col-${key}`, {}, this.cellText(key, e))
        if (key === 'size') sizeCell = cell
        const s = key === 'size' && e.isDir ? folderSize(e.path) : undefined
        if (s) paintFolderSize(cell, s)
        row.append(cell)
      }
    }
    this.rowRefs.set(row, {
      name: nm,
      thumb: null,
      sizeCell,
      lbl: null,
      cmp: null,
      parked: null,
      lastI: -1,
      lastSel: null,
      lastCur: null,
      lastSetSize: -1,
      lastTransform: '',
      lastWidth: ''
    })
    return row
  }

  /** What a row's layout depends on: a row built for another layout is rebuilt. */
  private rowLayoutSig(tab: Tab): string {
    return (
      (tab.view === 'details' ? columnSig() : tab.view) +
      (hideExtensions() ? '|noext' : '') +
      // 設定 → 一覧の見た目 / 機能: what the cells show
      `|${settings.sizeFormat}|${settings.dateFormat}|${settings.checkboxes ? 'chk' : ''}|${feature('thumbnails') ? 'th' : ''}`
    )
  }
  /** OneDrive (cloud files) status after the name, like Explorer's 状態 column: online-only, on this device, always kept. */
  private cloudBadge(into: HTMLElement, e: Entry): void {
    if (!e.cloud) return
    const b = h('span', `cloud c${e.cloud}`, { title: CLOUD_TITLE[e.cloud] })
    b.append(svg(e.cloud === 1 ? CLOUD_GLYPH.online : CLOUD_GLYPH.local, 14))
    into.append(b)
  }

  /** 仮置き: a small mark after the name of an item that is in the tray (it said so nowhere in the list). */
  private applyParked(row: HTMLElement, e: Entry, refs?: RowRefs): void {
    const on = settings.tray.length > 0 && inTray(e.path)
    let mark = refs ? refs.parked : row.querySelector<HTMLElement>('.parked')
    if (!on) {
      if (mark) {
        mark.remove()
        if (refs) refs.parked = null
      }
      return
    }
    if (!mark) {
      mark = h('span', 'parked', { title: t('仮置きに入っています') })
      mark.append(svg(G.tray, 12))
      // in the icon views on the picture's corner (the cell's height is fixed), else after the name
      const thumb = refs ? refs.thumb : row.querySelector('.thumb')
      if (thumb) thumb.append(mark)
      else (refs ? refs.name : row.querySelector('.name'))?.after(mark)
      if (refs) refs.parked = mark
    }
  }
  /** The カラーラベル dot at the start of the name (kept up to date on every render: a Map lookup per visible row). */
  private applyLabel(row: HTMLElement, e: Entry, refs?: RowRefs): void {
    const c = labelOf(e.path)
    let dot = refs ? refs.lbl : row.querySelector<HTMLElement>('.lbl')
    if (!c) {
      if (dot) {
        dot.remove()
        if (refs) refs.lbl = null
      }
      return
    }
    if (!dot) {
      dot = h('span', 'lbl')
      ;(refs ? refs.name : row.querySelector('.name'))?.prepend(dot)
      if (refs) refs.lbl = dot
    }
    if (dot.dataset['c'] !== c) {
      dot.dataset['c'] = c
      dot.title = LABEL_NAME[c]
    }
  }
  // ---------- フォルダーの比較 ----------
  /** The marks to draw (comparemode.ts hands them to both panes at once); null stops. */
  setCompare(v: CompareView | null): void {
    const was = this.cmp
    if (!was && !v) return
    this.cmp = v
    // 違いだけ表示: the list itself changes (marks alone are put on the rows as they are)
    if (was?.onlyDiff || v?.onlyDiff) this.invalidateView()
    if (!this.isPage) this.renderList()
  }
  /** This item's mark against the other side; null when not comparing here — a search / flat list holds items of
   *  other folders, which a name would pair with the wrong item. */
  compareMark(e: Entry): CompareMark | null {
    if (!this.cmp || this.tab.search || this.isPage) return null
    return this.cmp.marks.get(compareKey(e.name)) ?? null
  }
  private applyCompare(row: HTMLElement, e: Entry, refs?: RowRefs): void {
    const m = this.compareMark(e)
    let tag = refs ? refs.cmp : row.querySelector<HTMLElement>('.cmp')
    if (!m || m === 'same') {
      if (tag) {
        tag.remove()
        if (refs) refs.cmp = null
      }
      return
    }
    if (!tag) {
      tag = h('span', 'cmp')
      // in the icon views on the picture's corner (the cell's height is fixed), else after the name
      const thumb = refs ? refs.thumb : row.querySelector('.thumb')
      if (thumb) thumb.append(tag)
      else (refs ? refs.name : row.querySelector('.name'))?.after(tag)
      if (refs) refs.cmp = tag
    }
    if (tag.dataset['m'] !== m) {
      tag.dataset['m'] = m
      tag.textContent = COMPARE_WORD[m]
      tag.title = COMPARE_TITLE[m]
    }
  }
  /** the status bar's count of the marks: 「比較: こちらだけ 3、新しい 2」 */
  private compareStatus(): string | null {
    if (!this.cmp || this.tab.search || this.isPage) return null
    const c = this.cmp.counts
    const marks = this.cmp.marks
    const parts = (['only', 'newer', 'older', 'size', 'kind', 'form'] as const).filter((k) => c[k]).map((k) => `${COMPARE_WORD[k]} ${c[k].toLocaleString()}`)
    // folders on both sides are not compared inside: "すべて同じ" was said whatever they held (R4)
    const dirs = this.tab.entries.filter(
      (e) => e.isDir && !e.system && (settings.showHidden || !e.hidden) && (marks.get(compareKey(e.name)) ?? 'same') === 'same'
    ).length
    const head = parts.length ? t('比較: {list}', { list: parts.join(t('、')) }) : dirs ? t('比較: ファイルはすべて同じ') : t('比較: すべて同じ')
    const tail = dirs ? t('（フォルダー {n} 個は中を比べていません）', { n: dirs.toLocaleString() }) : ''
    // (違いだけ表示: the list leaves the rest out — said, or items seemed to have gone)
    return head + tail + (this.cmp.onlyDiff ? t('・違いだけ表示') : '')
  }
  /** 違う項目を選ぶ: every item with a mark, the cursor on the first. */
  selectCompared(): void {
    const tab = this.tab
    const hit: number[] = []
    this.view.forEach((e, i) => {
      const m = this.compareMark(e)
      if (m && m !== 'same') hit.push(i)
    })
    if (!hit.length) return infoToast(t('違いはありません'))
    tab.selected.replace(hit.map((i) => this.view[i].path))
    tab.cursor = tab.anchor = hit[0]
    this.scrollIntoView(hit[0])
    this.renderList()
  }
  /**
   * 新しい方を反対側へ / こちらだけの項目を反対側へ: those items copied over. The newer ones replace what is older
   * there without a question (新しい方だけ上書き, by the same 2 seconds as the marks); the ones only here go in beside
   * (スキップ: anything of the name that turned up meanwhile stays).
   */
  async sendCompared(which: 'newer' | 'only'): Promise<void> {
    const other = await this.otherTarget()
    if (!other) return
    const paths = this.tab.entries.filter((e) => this.compareMark(e) === which).map((e) => e.path)
    if (!paths.length) return infoToast(t('コピーする項目がありません'))
    if (await copyOrMove('copy', paths, other.tab.path, which === 'newer' ? 'newer' : 'skip')) await other.refresh()
  }

  /** カラーラベル: every item with this color, wherever it lives, as a result list in this tab (Esc returns). */
  async showLabelled(color: LabelColor): Promise<void> {
    if (this.isPage) await this.navigate(this.host.homePath())
    // a tab showing the inside of an archive: the list is of real files, which the archive's read-only rules would hold
    // (Delete and F2 refused, Ctrl+C taking them out of an archive they are not in: R4) — out to its folder first
    else if (this.tab.archive) await this.navigate(parentOf(this.tab.archive.file) ?? this.host.homePath())
    const tab = this.tab
    if (tab.search?.running) void api.search.cancel(tab.search.id)
    const id = uid()
    tab.search = { id, query: t('ラベル: {name}', { name: LABEL_NAME[color] }), running: true, hits: [], scanned: 0, truncated: false, kind: 'list' }
    tab.searchMode = false
    tab.filter = ''
    tab.selected.clear()
    tab.cursor = -1
    tab.anchor = -1
    this.invalidate()
    this.applySearchMode(true)
    this.render()
    this.host.listChanged(this)
    const paths = labeledPaths(color)
    // a few hundred at a time: thousands of labels must not become thousands of calls in flight at once
    const statAll = async (list: string[]): Promise<Array<StatInfo | null>> => {
      const out: Array<StatInfo | null> = []
      for (let i = 0; i < list.length; i += 200) {
        out.push(...(await Promise.all(list.slice(i, i + 200).map((p) => api.fs.stat(p).catch(() => null)))))
      }
      return out
    }
    const stats = await statAll(paths)
    const missing: string[] = []
    const hits: Entry[] = []
    stats.forEach((st, i) => {
      if (!st) return void missing.push(paths[i])
      hits.push({ ...stubEntry(paths[i], st.isDir, st.mtime), size: st.size, birthtime: st.birthtime })
    })
    // online-only files (OneDrive) must be known as such, or the preview, the thumbnails and the details would read
    // them — downloading every one the list shows. Not known: taken as online-only
    for (let i = 0; i < hits.length; i += 2000) {
      const part = hits.slice(i, i + 2000)
      const states = await api.fs.cloud(part.map((h) => h.path)).catch(() => part.map(() => 1 as const))
      part.forEach((h, k) => (h.cloud = states[k] ?? 1))
    }
    // deleted or renamed outside the app: only when the folder it was in is there. An unplugged drive or an
    // unreachable share answers "not found" too, and must not cost the labels on it
    if (missing.length) {
      const parents = [...new Set(missing.map((p) => parentOf(p)).filter((p): p is string => !!p))]
      const parentStats = await statAll(parents)
      const reachable = new Set(parents.filter((_, i) => !!parentStats[i]))
      const gone = missing.filter((p) => reachable.has(parentOf(p) ?? ''))
      if (gone.length) forgetLabels(gone)
    }
    if (tab.search?.id !== id) return
    tab.search.hits = hits
    tab.search.running = false
    tab.search.scanned = hits.length
    void this.ensurePhotoDates(tab)
    if (tab === this.tab) {
      this.invalidateView()
      if (tab.cursor < 0 && hits.length) tab.cursor = 0
      this.renderList()
    }
  }

  private renderRows(): void {
    const t = this.tab
    const v = this.view
    const g = this.geometry()
    const { cols, cellW, cellH } = g
    const y0 = this.scroller.scrollTop - OVERSCAN_ROWS * cellH
    const y1 = this.scroller.scrollTop + this.scroller.clientHeight + OVERSCAN_ROWS * cellH
    // the items on screen (and a few rows around), band by band; the headers of the bands on screen
    const shown: number[] = []
    const heads = new Set<string>()
    for (const b of g.bands) {
      const rowsTop = b.top + g.headH
      if (rowsTop + b.rows * cellH < y0 || b.top > y1) continue
      if (g.headH) {
        heads.add(headKey(b))
        this.placeGroupHead(b, g)
      }
      const r0 = Math.max(0, Math.floor((y0 - rowsTop) / cellH))
      const r1 = Math.min(b.rows, Math.ceil((y1 - rowsTop) / cellH))
      for (let i = b.start + r0 * cols, end = Math.min(b.start + b.count, b.start + r1 * cols); i < end; i++) shown.push(i)
    }
    for (const [label, el] of this.groupHeads) {
      if (heads.has(label)) continue
      el.remove()
      this.groupHeads.delete(label)
    }
    const keep = new Set<string>()
    if (this.editing) keep.add(this.editing.path) // the editor's row stays even when scrolled out
    const sig = this.rowLayoutSig(t)
    let cursorShown = false
    const shownY: number[] = new Array(shown.length)
    const setSize = v.length
    const widthStr = cols > 1 ? cellW + 'px' : ''
    for (let si = 0; si < shown.length; si++) {
      const i = shown[si]
      const e = v[i]
      let row = this.rowEls.get(e.path)
      if (row && row.dataset['sig'] !== sig && this.editing?.path !== e.path) {
        row.remove()
        row = undefined
      }
      if (!row) {
        row = this.buildRow(e, t)
        this.rowEls.set(e.path, row)
        this.rows.append(row)
      }
      const refs = this.rowRefs.get(row)
      if (!refs || refs.lastI !== i) {
        row.dataset['i'] = String(i)
        row.setAttribute('aria-posinset', String(i + 1))
        if (refs) refs.lastI = i
      }
      if (!refs || refs.lastSetSize !== setSize) {
        row.setAttribute('aria-setsize', String(setSize))
        if (refs) refs.lastSetSize = setSize
      }
      this.applyLabel(row, e, refs)
      this.applyUsage(row, e, refs)
      this.applyCompare(row, e, refs)
      const selected = t.selected.has(e.path)
      const isCursor = i === t.cursor
      if (!refs || refs.lastSel !== selected) {
        row.classList.toggle('selected', selected)
        row.setAttribute('aria-selected', String(selected))
        if (refs) refs.lastSel = selected
      }
      if (!refs || refs.lastCur !== isCursor) {
        row.classList.toggle('cursor', isCursor)
        if (refs) refs.lastCur = isCursor
      }
      if (isCursor) {
        if (row.id !== this.cursorRowId) row.id = this.cursorRowId
        cursorShown = true
      } else if (row.id) row.removeAttribute('id')
      row.classList.toggle('hidden', e.hidden)
      // waiting on the clipboard to be moved (Explorer draws cut items faded until they are pasted); NTFS-compressed /
      // encrypted in color, when Explorer's option for it is on
      row.classList.toggle('cut', isCut(e.path))
      row.classList.toggle('compressed', system.compColor && (e.attr & 0x800) !== 0)
      row.classList.toggle('encrypted', system.compColor && (e.attr & 0x4000) !== 0)
      this.applyParked(row, e, refs)
      const at = this.cellOf(g, i)
      shownY[si] = at.y
      const tr = cols === 1 ? `translateY(${at.y}px)` : `translate(${at.x}px, ${at.y}px)`
      if (!refs || refs.lastTransform !== tr) {
        row.style.transform = tr
        if (refs) refs.lastTransform = tr
      }
      if (!refs || refs.lastWidth !== widthStr) {
        row.style.width = widthStr
        if (refs) refs.lastWidth = widthStr
      }
      keep.add(e.path)
    }
    for (const [p, el] of this.rowEls) {
      if (!keep.has(p)) {
        el.remove()
        this.rowEls.delete(p)
      }
    }
    // a screen reader follows the cursor item (when it is drawn: the list is virtual)
    if (cursorShown) this.scroller.setAttribute('aria-activedescendant', this.cursorRowId)
    else this.scroller.removeAttribute('aria-activedescendant')
    // thumbnails in the order to make them: the rows on screen top to bottom, then the ones just below it (scrolling on
    // is the likelier next step), then just above; requests of rows that scrolled away are dropped. The keys are what
    // the rows on screen asked for (buildRow notes them), not a second guess at which items have pictures: a guess
    // that left folders out cancelled each folder's picture in the very pass that asked for it
    const top = this.scroller.scrollTop - ROWS_TOP
    const bottom = top + this.scroller.clientHeight
    const onScreen: string[] = []
    const below: string[] = []
    const above: string[] = []
    for (let si = 0; si < shown.length; si++) {
      const key = this.rowEls.get(v[shown[si]].path)?.dataset['thumb']
      if (!key) continue
      const y = shownY[si]
      if (y + cellH <= top) above.push(key)
      else if (y >= bottom) below.push(key)
      else onScreen.push(key)
    }
    rankThumbs(this.thumbOwner, [...onScreen, ...below, ...above.reverse()])
  }

  /** the cursor row's element id (aria-activedescendant) */
  private get cursorRowId(): string {
    return `pane${this.index}-cursor`
  }
  /** グループで表示: header elements by group (headKey), kept while on screen */
  private groupHeads = new Map<string, HTMLElement>()
  /** A group's header ("今日  12"), placed above its rows; clicking it selects the whole group (as in Explorer). */
  private placeGroupHead(b: Geometry['bands'][number], g: Geometry): void {
    const key = headKey(b)
    let el = this.groupHeads.get(key)
    if (!el) {
      el = h('div', 'group-head', { role: 'heading', 'aria-level': '3' }, h('span', 'gh-label', {}, b.label), h('span', 'gh-count', {}, ''))
      this.groupHeads.set(key, el)
      this.rows.append(el)
    }
    el.dataset['start'] = String(b.start)
    el.dataset['count'] = String(b.count)
    const count = el.lastElementChild as HTMLElement
    if (count.textContent !== String(b.count)) count.textContent = String(b.count)
    el.style.transform = `translateY(${b.top}px)`
    el.style.height = g.headH + 'px'
  }
  /** Select every item of the group whose header is `head`. */
  /** A group's header pressed: its items selected — with Ctrl or Shift, on top of what is selected (Ctrl takes a group
   *  selected whole back out), as Explorer's headers do: Ctrl+click on a second header put that group in place of the
   *  first */
  private selectGroup(head: HTMLElement, mods: { ctrl: boolean; shift: boolean }): void {
    const start = Number(head.dataset['start'])
    const count = Number(head.dataset['count'])
    const tab = this.tab
    const items = this.view.slice(start, start + count).map((e) => e.path)
    if (!mods.ctrl && !mods.shift) tab.selected.replace(items)
    else if (mods.ctrl && items.every((p) => tab.selected.has(p))) for (const p of items) tab.selected.delete(p)
    else for (const p of items) tab.selected.add(p)
    tab.cursor = start
    tab.anchor = start
    this.renderList()
  }
  renderStatus(): void {
    // the recycle bin page counts its own items, in the folders' words
    if (this.isTrash) {
      const s = this.trash.status()
      this.statusText.replaceChildren(h('span', '', {}, s.text))
      if (s.sel) this.statusText.append(h('span', 'sel', {}, s.sel))
      return
    }
    const tab = this.tab
    const v = this.view
    const sel = this.selectedEntries
    let text: string
    let extra: HTMLElement | null = null
    if (tab.search?.kind === 'list') {
      // a list that is not a search (カラーラベル, フラット表示): what it is, how many, and the way back
      text =
        t('{query}: {n} 件（Esc で戻る）', { query: tab.search.query, n: v.length.toLocaleString() }) +
        (tab.search.running ? ' …' : tab.search.stopped ? t('（中止）') : tab.search.truncated ? t('（上限で打ち切り）') : '')
      if (tab.search.running) {
        extra = h('button', 'sb-link', { title: t('今見つかっている結果を残して検索を中止します（Esc）') }, t('検索を中止'))
        extra.addEventListener('click', () => this.stopSearch())
      }
    } else if (tab.search) {
      text =
        t('検索「{query}」: {n} 件', { query: tab.search.query, n: v.length.toLocaleString() }) +
        (tab.search.running
          ? ' …'
          : tab.search.stopped
            ? t('（中止）')
            : tab.search.needWalk
              ? t('（Enter でフォルダーをたどって検索）')
              : tab.search.truncated
                ? t('（上限で打ち切り）')
                : tab.search.everything
                  ? t('（Everything から）')
                  : tab.search.indexed
                    ? t('（Windows のインデックスから）')
                    : t(' / {n} 項目を走査', { n: tab.search.scanned.toLocaleString() }))
      if (tab.search.running) {
        extra = h('button', 'sb-link', { title: t('今見つかっている結果を残して検索を中止します（Esc）') }, t('検索を中止'))
        extra.addEventListener('click', () => this.stopSearch())
      } else if (tab.search.indexed || tab.search.everything) {
        // an index leaves some folders out (AppData, excluded folders, other drives): offer the full walk
        const q = tab.search.query
        extra = h('button', 'sb-link', { title: t('インデックスに無いフォルダーも含めて、フォルダーを順にたどって検索します') }, t('すべてのフォルダーを検索'))
        extra.addEventListener('click', () => void this.startSearch(q, true))
      }
    } else if (tab.usage) {
      let pending = 0
      for (const e of v) if (e.isDir && !e.isLink && !folderSize(e.path)?.done) pending++
      text = t('容量の内訳: 合計 {size}（Esc で戻る）', { size: formatSize(this.usageTotal) }) + (pending ? t(' ・あと {n} フォルダーを集計中', { n: pending }) : '')
    } else if ((tab.loading && !v.length) || tab.error) {
      // no count while the folder is on its way, or could not be read: it said 「0 個の項目」 at every opening, and for
      // a folder it could not list (R5)
      text = ''
    } else {
      // Explorer's wording: "10 個の項目"
      text = t('{n} 個の項目', { n: v.length.toLocaleString() })
      if (tab.filter) text += t('（{n} 個中）', { n: tab.entries.filter((e) => !e.system && (settings.showHidden || !e.hidden)).length.toLocaleString() })
    }
    this.statusText.replaceChildren(h('span', '', {}, text))
    if (extra) this.statusText.append(extra)
    if (this.inArchive) this.statusText.append(h('span', 'sb-ro', {}, t('読み取り専用（書庫）')))
    const cmp = this.compareStatus()
    // (the whole of it on hover: a narrow pane cuts it short)
    if (cmp) this.statusText.append(h('span', 'sb-compare', { title: cmp }, cmp))
    if (sel.length) {
      // files count as they are; folders count once their total is known (Alt+S), "…" while computing
      let size = 0
      let pending = false
      let stale = false
      let unknown = 0
      for (const e of sel) {
        if (!e.isDir) {
          size += e.size
          continue
        }
        const s = folderSize(e.path)
        if (!s) unknown++
        else {
          size += s.bytes
          if (!s.done) pending = true
          if (s.stale) stale = true
        }
      }
      let label = t('{n} 個の項目を選択', { n: sel.length.toLocaleString() })
      if (size || pending) label += `  ${formatSize(size)}${pending ? '…' : ''}${unknown ? '+' : ''}${stale ? t('（その後に変更あり）') : ''}`
      this.statusText.append(h('span', 'sel', {}, label))
    }
  }

  destroyMenus(): void {
    closeMenu()
  }
}
