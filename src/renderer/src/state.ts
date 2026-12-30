import { t } from '@shared/i18n'
import type { Entry } from '@shared/types'
import { isPictureOrVideo } from '@shared/formats'
import type { PathMap, SortKey } from './format'
import type { GroupBy } from './groups'
import { uid } from './format'
import { langSetting, takeInitialState } from './lang'
import { DEFAULT_PREFS, PREF_KEYS, sanitizePrefs, type FeatureKey, type Prefs } from './prefs'
import { TUNING } from '@shared/tuning'
import { remapLabels } from './labels'
import { remapWorkspaces } from './workspaces'
import { remapVisits } from './frecency'

/** How a folder is laid out: detail rows, compact multi-column list, a thumbnail grid (medium / large / extra large), or
 *  tiles (Explorer's 並べて表示: the icon with the name, the type and the size beside it — 0.14) */
export type ViewMode = 'details' | 'list' | 'icons' | 'large' | 'xlarge' | 'tiles'
/** order of the view menus, read backwards there as Explorer lists them (特大アイコン … 詳細, 並べて表示) */
export const VIEW_MODES: ViewMode[] = ['tiles', 'details', 'list', 'icons', 'large', 'xlarge']
/** Ctrl+wheel's steps, smallest → largest (Explorer leaves 並べて表示 out of them too) */
export const WHEEL_MODES: ViewMode[] = ['details', 'list', 'icons', 'large', 'xlarge']
export const VIEW_LABEL: Record<ViewMode, string> = {
  details: t('詳細'),
  list: t('一覧'),
  icons: t('中アイコン'),
  large: t('大アイコン'),
  xlarge: t('特大アイコン'),
  tiles: t('並べて表示')
}
/** Explorer's layout keys: Ctrl+Shift+ this digit */
export const VIEW_KEY: Record<ViewMode, number> = { xlarge: 1, large: 2, icons: 3, list: 5, details: 6, tiles: 7 }
/** Explorer's layout keys Ctrl+Shift+1〜8 (by physical key, so JIS / US layouts agree): 1 extra large, 2 large, 3 medium,
 *  4-5 list (Explorer's 小アイコン is a list too), 6 details, 7-8 tiles (8 is Explorer's コンテンツ: the nearest here) */
export function viewForDigit(n: number): ViewMode {
  return n === 1 ? 'xlarge' : n === 2 ? 'large' : n === 3 ? 'icons' : n <= 5 ? 'list' : n === 6 ? 'details' : 'tiles'
}
/** grid views of a picture over its name (icons / large / extra large) */
export function isGridView(v: ViewMode): v is 'icons' | 'large' | 'xlarge' {
  return v === 'icons' || v === 'large' || v === 'xlarge'
}
/** views that show thumbnails */
export function isIconView(v: ViewMode): boolean {
  return isGridView(v) || v === 'tiles'
}

/** How the list stood when its folder was left: scrolled this far, cursor on this item, these selected (by path, so a
 *  folder whose contents changed meanwhile keeps what is still there). */
export interface HistoryView {
  scrollTop: number
  cursor?: string
  selected: string[]
  /** the search results (or フラット表示, a ラベル's list) that were up at this step when a folder was opened from them:
   *  戻る brings them back, as Explorer's does — they were gone, and the words with them */
  search?: NonNullable<Tab['search']>
  searchMode?: boolean
}

/** Set<string> with a monotonic version counter bumped on every mutation so PaneView can cache selectedEntries safely. */
export class SelectionSet extends Set<string> {
  ver = 0
  constructor(items?: Iterable<string>) {
    super()
    if (items) {
      for (const x of items) super.add(x)
    }
  }
  override add(value: string): this {
    if (!this.has(value)) {
      super.add(value)
      this.ver++
    }
    return this
  }
  override delete(value: string): boolean {
    const removed = super.delete(value)
    if (removed) this.ver++
    return removed
  }
  override clear(): void {
    if (this.size > 0) {
      super.clear()
      this.ver++
    }
  }
  replace(items: Iterable<string>): this {
    super.clear()
    for (const x of items) super.add(x)
    this.ver++
    return this
  }
}

export interface Tab {
  id: string
  path: string
  view: ViewMode
  /** タブの固定 (F7, 0.14): at the left, its icon only, not closed by Ctrl+W / the middle button, and back at every start */
  pinned?: boolean
  history: string[]
  historyIndex: number
  /** where the list stood at each step of `history` when it was left (戻る / 進む come back to it, as in Explorer) */
  historyView?: Array<HistoryView | undefined>
  /** 戻る / 進む: what the listing on its way puts back once it lands */
  pendingView?: HistoryView
  entries: Entry[]
  error: string | null
  /** the error was a refusal (no permission): Explorer may get the folder opened (it asks to be let in) */
  denied?: boolean
  loading: boolean
  filter: string
  sortKey: SortKey
  sortAsc: boolean
  /** グループで表示: items under headers by this property (null: one plain list) */
  group: GroupKey | null
  selected: SelectionSet
  cursor: number
  anchor: number
  scrollTop: number
  /** the filter box is in "search subfolders" mode for this tab */
  searchMode: boolean
  /** search mode: results shown instead of the directory listing */
  search: {
    id: string
    query: string
    running: boolean
    hits: Entry[]
    scanned: number
    truncated: boolean
    error?: string
    /** 'list': not a search but a gathered list in the same place (カラーラベル); the status line says so */
    kind?: 'search' | 'list'
    /** フラット表示 */
    flat?: boolean
    /** answered from Windows' index (folders it leaves out are missing: 「すべてのフォルダーを検索」 walks them) */
    indexed?: boolean
    /** answered by Everything (what it does not index is missing: 「すべてのフォルダーを検索」 walks it) */
    everything?: boolean
    /** 入力しながら検索: started by the typing (only Everything / the index answer it) */
    live?: boolean
    /** …and neither could: Enter walks the folders */
    needWalk?: boolean
    /** stopped by the user while walking: existing hits stay on screen */
    stopped?: boolean
  } | null
  /** 容量の内訳: sorted by the room each item takes, folders counted in the background */
  usage?: boolean
  /** the folder shown is inside an archive (書庫をフォルダーのように): read-only; the archive file and the folder in it */
  archive?: { file: string; inner: string } | null
  /** …whose names are encrypted too: nothing is listed until its password is given (the list offers to ask for it) */
  locked?: boolean
  /** bumps on every load request; a response for an older request is dropped */
  loadSeq: number
  /** restored background tab waiting to load on first activation */
  deferred?: boolean
  /** the next load picks the folder's own view (remembered, else guessed from its contents) */
  viewAuto: boolean
}

export function newTab(path: string, view: ViewMode = 'details'): Tab {
  return {
    id: uid(),
    path,
    view,
    history: [path],
    historyIndex: 0,
    entries: [],
    error: null,
    loading: false,
    filter: '',
    sortKey: 'name',
    sortAsc: true,
    group: null,
    selected: new SelectionSet(),
    cursor: -1,
    anchor: -1,
    scrollTop: 0,
    searchMode: false,
    search: null,
    loadSeq: 0,
    viewAuto: true
  }
}

// ---- per-folder view mode (like Explorer: each folder keeps the layout it was last shown in) ----
export const FOLDER_VIEWS_MAX = 1000

/** The view to open `path` in: what the user last chose there, else icons for a folder of pictures / videos. */
export function viewForFolder(path: string, entries: Entry[]): ViewMode {
  const saved = settings.folderViews[path.toLowerCase()]
  if (saved) return saved
  const files = entries.filter((e) => !e.isDir && !e.hidden)
  if (files.length >= 4 && files.filter((e) => isPictureOrVideo(e.ext)).length / files.length >= 0.6) return 'icons'
  return 'details'
}

/** Remember the user's choice for this folder (most recent last; the oldest drop off past the cap). */
export function rememberFolderView(path: string, mode: ViewMode): void {
  const key = path.toLowerCase()
  delete settings.folderViews[key]
  settings.folderViews[key] = mode
  const keys = Object.keys(settings.folderViews)
  for (let i = 0; i < keys.length - FOLDER_VIEWS_MAX; i++) delete settings.folderViews[keys[i]]
}

// ---- per-folder sort order and grouping (Explorer keeps them per folder too) ----
/** グループで表示: by what */
export type GroupKey = GroupBy
export const GROUP_KEYS: GroupKey[] = ['name', 'mtime', 'ext', 'size', 'taken']
export interface FolderSort {
  key: SortKey
  asc: boolean
  group?: GroupKey | null
}
const SORT_KEYS_ALL: SortKey[] = ['name', 'ext', 'size', 'mtime', 'birthtime', 'attrs', 'taken', 'dims', 'duration']
/** the Downloads folder (lower-cased; main.ts sets it at startup from Windows' known folders) */
let downloadsDir = ''
export function setDownloadsFolder(path: string | undefined): void {
  downloadsDir = (path ?? '').toLowerCase()
}
/** A folder never touched: by name, ungrouped — except Downloads, newest first under date headers (Explorer's default
 *  there: what came in last is on top). */
function defaultSort(key: string): FolderSort {
  return downloadsDir && key === downloadsDir ? { key: 'mtime', asc: false, group: 'mtime' } : { key: 'name', asc: true, group: null }
}
/** How to sort / group `path` when it is opened: what the user last chose there, else the folder's default. */
export function sortForFolder(path: string): FolderSort {
  const k = path.toLowerCase()
  return settings.folderSorts[k] ?? defaultSort(k)
}
/** Remember the user's sort / grouping for this folder (the folder's default is not kept). */
export function rememberFolderSort(path: string, key: SortKey, asc: boolean, group: GroupKey | null): void {
  const k = path.toLowerCase()
  delete settings.folderSorts[k]
  const d = defaultSort(k)
  if (key !== d.key || asc !== d.asc || (group ?? null) !== (d.group ?? null)) settings.folderSorts[k] = group ? { key, asc, group } : { key, asc }
  const keys = Object.keys(settings.folderSorts)
  for (let i = 0; i < keys.length - FOLDER_VIEWS_MAX; i++) delete settings.folderSorts[keys[i]]
}
function sanitizeFolderSorts(v: unknown): Record<string, FolderSort> {
  const out: Record<string, FolderSort> = {}
  if (!v || typeof v !== 'object') return out
  for (const [k, s] of Object.entries(v as Record<string, unknown>).slice(-FOLDER_VIEWS_MAX)) {
    const x = s as Partial<FolderSort> | null
    if (!k || !x || !SORT_KEYS_ALL.includes(x.key as SortKey) || typeof x.asc !== 'boolean') continue
    const group = GROUP_KEYS.includes(x.group as GroupKey) ? (x.group as GroupKey) : null
    out[k.toLowerCase()] = group ? { key: x.key as SortKey, asc: x.asc, group } : { key: x.key as SortKey, asc: x.asc }
  }
  return out
}

export type { Theme, StartupMode, ExtMode } from './prefs'

// ---- details-view columns (global setting, persisted) ----
export type ColumnKey = SortKey
// Explorer's order and widths (measured at 125%: 名前 ~240, 更新日時 ~144, 種類 ~120, サイズ ~80 DIP)
export const COLUMNS: Record<ColumnKey, { label: string; width: number; optional: boolean }> = {
  name: { label: t('名前'), width: 240, optional: false },
  mtime: { label: t('更新日時'), width: 144, optional: true },
  ext: { label: t('種類'), width: 120, optional: true },
  size: { label: t('サイズ'), width: 80, optional: true },
  birthtime: { label: t('作成日時'), width: 144, optional: true },
  attrs: { label: t('属性'), width: 60, optional: true },
  // pictures and videos: when the camera took them (read from the files only while shown or sorted by)
  taken: { label: t('撮影日時'), width: 144, optional: true },
  // (read in the same pass as 撮影日時: a picture's / video's pixels, a video's / sound's length — 0.14)
  dims: { label: t('寸法'), width: 110, optional: true },
  duration: { label: t('長さ'), width: 84, optional: true }
}
export const COLUMN_ORDER: ColumnKey[] = ['name', 'mtime', 'ext', 'size', 'birthtime', 'taken', 'dims', 'duration', 'attrs']
/** the columns read from the files' properties (撮影日時, 寸法, 長さ): one read fills all three */
export const MEDIA_KEYS: ReadonlySet<ColumnKey> = new Set<ColumnKey>(['taken', 'dims', 'duration'])
export const DEFAULT_COLUMNS: ColumnKey[] = ['name', 'mtime', 'ext', 'size']
/** width limits for column dragging */
export const COLUMN_MIN = { name: 120, other: 40 }
export const COLUMN_MAX = { name: 900, other: 400 }
export function clampColumn(key: ColumnKey, w: number): number {
  const k = key === 'name' ? 'name' : 'other'
  return Math.round(Math.max(COLUMN_MIN[k], Math.min(COLUMN_MAX[k], w)))
}
export interface ColumnSettings {
  /** in display order; always starts with `name` */
  visible: ColumnKey[]
  /** user-dragged widths (px) for optional columns */
  widths: Partial<Record<ColumnKey, number>>
}
export function columnWidth(key: ColumnKey): number {
  return settings.columns.widths[key] ?? COLUMNS[key].width
}
/** `grid-template-columns` for the header and the details rows: every column has its own width, like Explorer
 *  (the name column does not stretch, so 種類 / サイズ stay next to the names on a wide pane). */
export function columnTemplate(): string {
  return settings.columns.visible.map((k) => `${columnWidth(k)}px`).join(' ')
}
/** Total width of the visible columns: the header and the row highlight end there. */
export function detailsMax(): number {
  return settings.columns.visible.reduce((a, k) => a + columnWidth(k), 0)
}
/** identifies a header / row layout so stale ones get rebuilt */
export function columnSig(): string {
  return settings.columns.visible.map((k) => `${k}:${columnWidth(k)}`).join(',')
}

export interface Favorite {
  name: string
  path: string
}

/** The preferences (設定 window, prefs.ts) plus what the window itself keeps. */
export interface Settings extends Prefs {
  columns: ColumnSettings
  /** pinned folders (sidebar + home). While shared with Quick Access (Prefs.shareQuickAccess): Windows' pins, as last
   *  read (sharing.ts) */
  favorites: Favorite[]
  /** the one-time question 「クイック アクセスと共有しますか？」 has been answered (or never needed asking) */
  qaAsked: boolean
  /** recently visited folders, most recent first */
  recent: string[]
  /** 仮置き: paths collected for a later move / copy */
  tray: string[]
  /** navigating in one pane mirrors into the other */
  syncNav: boolean
  /** view mode chosen per folder, keyed by lower-cased path */
  folderViews: Record<string, ViewMode>
  /** sort order chosen per folder, keyed by lower-cased path (by name ascending is not kept) */
  folderSorts: Record<string, FolderSort>
}
/** Whether an optional feature is on (設定 → 機能). */
export function feature(k: FeatureKey): boolean {
  return settings.features[k] !== false
}
/** The current preferences, for the settings window. */
export function prefsSnapshot(): Prefs {
  const out = {} as Record<string, unknown>
  for (const k of PREF_KEYS) out[k] = settings[k]
  return JSON.parse(JSON.stringify(out)) as Prefs
}
/** Explorer's own display options, read from Windows at start-up: extensions hidden (`extensions: 'auto'` follows it),
 *  NTFS compressed / encrypted files in color; and whether it asks before the recycle bin (`confirmTrash: 'explorer'`
 *  follows it — read again when the window comes back: careful, true, until it is known) */
export const system = { hideExtensions: false, compColor: false, confirmRecycle: true }
/** Ask before sending items to the recycle bin (設定 → 操作). */
export function confirmsTrash(): boolean {
  return settings.confirmTrash === 'always' || (settings.confirmTrash === 'explorer' && system.confirmRecycle)
}
/** Whether names are shown without their extension (the name itself never changes). */
export function hideExtensions(): boolean {
  return settings.extensions === 'hide' || (settings.extensions === 'auto' && system.hideExtensions)
}
/** The name as the list shows it: without the extension when they are hidden (never down to nothing: ".env"). */
export function displayName(e: Entry): string {
  if (e.isDir || !e.ext || !hideExtensions()) return e.name
  const base = e.name.slice(0, e.name.length - e.ext.length)
  return base || e.name
}

/** the most 最近のフォルダー a profile keeps (高度な設定 → 最近のフォルダーの数 chooses up to this; 10 by default) */
export const RECENT_MAX = TUNING.recentMax.max
export const TRAY_MAX = 200

export const settings: Settings = {
  ...DEFAULT_PREFS,
  features: { ...DEFAULT_PREFS.features },
  tuning: { ...DEFAULT_PREFS.tuning },
  searchSkip: [...DEFAULT_PREFS.searchSkip],
  lang: langSetting,
  columns: { visible: [...DEFAULT_COLUMNS], widths: {} },
  favorites: [],
  qaAsked: false,
  recent: [],
  tray: [],
  syncNav: false,
  folderViews: {},
  folderSorts: {}
}

const sameKey = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Record a visit (dedupe case-insensitively, newest first, capped). Kept up to the most the setting allows: a smaller
 *  number only shows fewer (shownRecent) — set lower and back up, the older ones were gone for good. */
export function noteRecent(path: string): void {
  settings.recent = [path, ...settings.recent.filter((p) => !sameKey(p, path))].slice(0, RECENT_MAX)
}
/** 最近のフォルダー as many as 高度な設定 says to show */
export function shownRecent(): string[] {
  return settings.recent.slice(0, settings.tuning.recentMax)
}
export function isFavorite(path: string): boolean {
  return settings.favorites.some((f) => sameKey(f.path, path))
}
/** The menus' words for pinning `path`, or unpinning it: Quick Access's while shared with it (設定 → 全般). */
export function pinLabel(path: string): string {
  const on = isFavorite(path)
  if (settings.shareQuickAccess) return on ? t('クイック アクセスから外す') : t('クイック アクセスにピン留め')
  return on ? t('ピン留めを外す') : t('ナビゲーションにピン留め')
}
/** Pinned folders kept at most (the same limit applies when they are read back at startup). */
export const FAVORITES_MAX = 100
/** 'full': FAVORITES_MAX reached, nothing added (one more would be dropped at the next start without a word). */
export function toggleFavorite(path: string, name: string): 'added' | 'removed' | 'full' {
  if (isFavorite(path)) {
    settings.favorites = settings.favorites.filter((f) => !sameKey(f.path, path))
    return 'removed'
  }
  if (settings.favorites.length >= FAVORITES_MAX) return 'full'
  settings.favorites = [...settings.favorites, { name, path }]
  return 'added'
}
const traySet = new Set<string>()
function rebuildTraySet(): void {
  traySet.clear()
  for (const p of settings.tray) traySet.add(p.toLowerCase())
}
/** Replace `settings.tray` while keeping the O(1) lookup set in sync (boot restore, clear, undo restore, remap). */
export function setTray(paths: string[]): void {
  settings.tray = paths.slice(0, TRAY_MAX)
  rebuildTraySet()
}
export function inTray(path: string): boolean {
  return traySet.size > 0 && traySet.has(path.toLowerCase())
}
/** Add to the tray; returns how many were new. */
export function trayAdd(paths: string[]): number {
  let added = 0
  for (const p of paths) {
    const k = p.toLowerCase()
    if (traySet.has(k) || settings.tray.length >= TRAY_MAX) continue
    settings.tray.push(p)
    traySet.add(k)
    added++
  }
  return added
}
export function trayRemove(paths: string[]): void {
  const drop = new Set(paths.map((p) => p.toLowerCase()))
  settings.tray = settings.tray.filter((p) => !drop.has(p.toLowerCase()))
  for (const k of drop) traySet.delete(k)
}
/** Renames / moves happened (format.ts `pathMapper`): keep pinned, parked, labelled and recent paths pointing at
 *  the new locations. Only entries that changed are replaced (a pin's object stays the same otherwise). */
export function remapPaths(map: PathMap): void {
  const dedupe = (list: string[]): string[] => {
    const seen = new Set<string>()
    return list.filter((p) => !seen.has(p.toLowerCase()) && !!seen.add(p.toLowerCase()))
  }
  setTray(dedupe(settings.tray.map(map)))
  settings.recent = dedupe(settings.recent.map(map))
  const tail = (p: string): string => p.replace(/\\+$/, '').split('\\').pop() ?? p
  settings.favorites = settings.favorites.map((f) => {
    const p = map(f.path)
    if (p === f.path) return f
    // a pin still called after its folder takes the folder's new name (one the user named keeps theirs)
    return { ...f, path: p, name: f.name === tail(f.path) ? tail(p) : f.name }
  })
  // a folder's remembered view and sort go with it (renamed, it opened with the defaults again)
  // all moved in one go, as the labels are: two folders that traded names (2023 ↔ 2024, or 01 → 02 → 03) trade their
  // views — one by one, the first one moved overwrote the other's, which was then lost (R4)
  const rekey = <T>(rec: Record<string, T>): void => {
    const moved: Array<[string, T]> = []
    for (const [k, v] of Object.entries(rec)) {
      const to = map(k).toLowerCase()
      if (to === k) continue
      delete rec[k]
      moved.push([to, v])
    }
    for (const [k, v] of moved) rec[k] = v
  }
  rekey(settings.folderViews)
  rekey(settings.folderSorts)
  remapLabels(map)
  remapWorkspaces(map)
  remapVisits(map)
}

export interface PersistedTab {
  path: string
  view?: ViewMode
  pinned?: boolean
}
/** Saved as one object: the preferences sit at its top level (older versions kept theme / startup / lang there too). */
export interface PersistedState extends Partial<Prefs> {
  panes: Array<{ tabs: PersistedTab[]; active: number }>
  activePane: number
  splitRatio: number
  /** the navigation pane's width (px) */
  sideWidth?: number
  /** the preview pane's width (px) */
  previewWidth?: number
  single?: boolean
  preview?: boolean
  columns?: ColumnSettings
  favorites?: Favorite[]
  qaAsked?: boolean
  /** saved by 0.12 or later: Ctrl+D is 「ごみ箱へ」 (as in Explorer) and ピン留め has no key of its own. A profile without
   *  it gets ピン留め = Ctrl+D in its own keys once, so what its user's hands know stays (2026-10-04) */
  keysV2?: boolean
  /** 前回のタブ not reopened by a start that opened no folder: kept for the start after it (main.ts `lastSession`) */
  lastTabs?: { panes: Array<{ tabs: PersistedTab[]; active: number }>; activePane: number }
  recent?: string[]
  tray?: string[]
  syncNav?: boolean
  folderViews?: Record<string, ViewMode>
  folderSorts?: Record<string, FolderSort>
  /** カラーラベル: [path, color] pairs (labels.ts sanitizes) */
  labels?: unknown
  /** ワークスペース (workspaces.ts sanitizes) */
  workspaces?: unknown
}

function sanitizeFolderViews(v: unknown): Record<string, ViewMode> {
  const out: Record<string, ViewMode> = {}
  if (!v || typeof v !== 'object') return out
  const entries = Object.entries(v as Record<string, unknown>).slice(-FOLDER_VIEWS_MAX)
  for (const [k, m] of entries) if (k && VIEW_MODES.includes(m as ViewMode)) out[k.toLowerCase()] = m as ViewMode
  return out
}

function stringList(v: unknown, max: number): string[] {
  return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && p.length > 0).slice(0, max) : []
}

function sanitizeColumns(c: unknown): ColumnSettings {
  const out: ColumnSettings = { visible: [...DEFAULT_COLUMNS], widths: {} }
  if (!c || typeof c !== 'object') return out
  const raw = c as Partial<ColumnSettings>
  if (Array.isArray(raw.visible)) {
    const v = raw.visible.filter((k): k is ColumnKey => typeof k === 'string' && k in COLUMNS && k !== 'name')
    out.visible = ['name', ...COLUMN_ORDER.filter((k) => k !== 'name' && v.includes(k))]
  }
  if (raw.widths && typeof raw.widths === 'object') {
    for (const [k, w] of Object.entries(raw.widths)) {
      if (k in COLUMNS && typeof w === 'number' && Number.isFinite(w)) out.widths[k as ColumnKey] = clampColumn(k as ColumnKey, w)
    }
  }
  return out
}

const KEY = 'explore-me:state'

/** Parse and shape-check the saved state; anything malformed degrades to "nothing saved" instead of throwing at boot. */
export function loadPersisted(): PersistedState | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const s = (takeInitialState(raw) ?? JSON.parse(raw)) as Partial<PersistedState>
    if (!s || typeof s !== 'object') return null
    const panes = Array.isArray(s.panes)
      ? s.panes.slice(0, 2).map((p) => ({
          tabs: Array.isArray(p?.tabs)
            ? p.tabs
                .filter((t) => t && typeof t.path === 'string' && t.path)
                .map((t) => ({ path: t.path, view: VIEW_MODES.includes(t.view as ViewMode) ? t.view : undefined, ...(t.pinned === true ? { pinned: true } : {}) }))
            : [],
          active: Number.isInteger(p?.active) ? (p.active as number) : 0
        }))
      : []
    while (panes.length < 2) panes.push({ tabs: [], active: 0 })
    return {
      ...sanitizePrefs(s),
      panes,
      activePane: s.activePane === 1 ? 1 : 0,
      splitRatio: typeof s.splitRatio === 'number' && Number.isFinite(s.splitRatio) ? s.splitRatio : 0.5,
      sideWidth: typeof s.sideWidth === 'number' && Number.isFinite(s.sideWidth) ? s.sideWidth : undefined,
      previewWidth: typeof s.previewWidth === 'number' && Number.isFinite(s.previewWidth) ? s.previewWidth : undefined,
      single: !!s.single,
      preview: !!s.preview,
      columns: sanitizeColumns(s.columns),
      favorites: Array.isArray(s.favorites)
        ? s.favorites
            .filter((f) => f && typeof f.path === 'string' && f.path)
            .map((f) => ({ path: f.path, name: typeof f.name === 'string' && f.name ? f.name : f.path }))
            .slice(0, FAVORITES_MAX)
        : [],
      qaAsked: s.qaAsked === true,
      keysV2: s.keysV2 === true,
      recent: stringList(s.recent, RECENT_MAX),
      tray: stringList(s.tray, TRAY_MAX),
      syncNav: !!s.syncNav,
      folderViews: sanitizeFolderViews(s.folderViews),
      folderSorts: sanitizeFolderSorts(s.folderSorts),
      labels: s.labels,
      workspaces: s.workspaces,
      // (handed on as saved: main.ts's previousTabs checks its shape. Left out here, 前回のタブ kept for the start
      // after one that opened no folder was never there to offer — R5)
      ...(s.lastTabs && typeof s.lastTabs === 'object' ? { lastTabs: s.lastTabs } : {})
    }
  } catch {
    return null
  }
}

/** false: not saved (the storage is full) — the caller decides what to leave out and tries again. */
export function savePersisted(s: PersistedState): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
    return true
  } catch {
    return false
  }
}
