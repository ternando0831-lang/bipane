import { t, type LangSetting } from '@shared/i18n'
import type { Entry } from '@shared/types'
import type { SortKey } from './format'
import { uid } from './format'
import { langSetting } from './lang'
import { remapLabels } from './labels'
import { remapWorkspaces } from './workspaces'

/** How a folder is laid out: detail rows, compact multi-column list, or a thumbnail grid (medium / large). */
export type ViewMode = 'details' | 'list' | 'icons' | 'large'
/** order of the view menus and Ctrl+wheel steps (smallest → largest) */
export const VIEW_MODES: ViewMode[] = ['details', 'list', 'icons', 'large']
export const VIEW_LABEL: Record<ViewMode, string> = { details: t('詳細'), list: t('一覧'), icons: t('中アイコン'), large: t('大アイコン') }
/** grid views that show thumbnails */
export function isIconView(v: ViewMode): boolean {
  return v === 'icons' || v === 'large'
}

export interface Tab {
  id: string
  path: string
  view: ViewMode
  history: string[]
  historyIndex: number
  entries: Entry[]
  error: string | null
  loading: boolean
  filter: string
  sortKey: SortKey
  sortAsc: boolean
  selected: Set<string>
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
  } | null
  /** 容量の内訳: sorted by the room each item takes, folders counted in the background */
  usage?: boolean
  /** bumps on every load request; a response for an older request is dropped */
  loadSeq: number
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
    selected: new Set(),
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
const IMAGE_OR_VIDEO = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.heic', '.heif', '.avif', '.jfif', '.tif', '.tiff', '.dng', '.cr2', '.nef', '.arw', '.raf', '.rw2',
  '.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi', '.wmv'
])

/** The view to open `path` in: what the user last chose there, else icons for a folder of pictures / videos. */
export function viewForFolder(path: string, entries: Entry[]): ViewMode {
  const saved = settings.folderViews[path.toLowerCase()]
  if (saved) return saved
  const files = entries.filter((e) => !e.isDir && !e.hidden)
  if (files.length >= 4 && files.filter((e) => IMAGE_OR_VIDEO.has(e.ext)).length / files.length >= 0.6) return 'icons'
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

export type Theme = 'system' | 'light' | 'dark'
/** What a launch opens: one home tab per pane (default), or the tabs that were open last time. */
export type StartupMode = 'home' | 'restore'

// ---- details-view columns (global setting, persisted) ----
export type ColumnKey = SortKey
// Explorer's order and widths (measured at 125%: 名前 ~240, 更新日時 ~144, 種類 ~120, サイズ ~80 DIP)
export const COLUMNS: Record<ColumnKey, { label: string; width: number; optional: boolean }> = {
  name: { label: t('名前'), width: 280, optional: false },
  mtime: { label: t('更新日時'), width: 144, optional: true },
  ext: { label: t('種類'), width: 150, optional: true },
  size: { label: t('サイズ'), width: 84, optional: true },
  birthtime: { label: t('作成日時'), width: 144, optional: true },
  attrs: { label: t('属性'), width: 60, optional: true }
}
export const COLUMN_ORDER: ColumnKey[] = ['name', 'mtime', 'ext', 'size', 'birthtime', 'attrs']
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

export interface Settings {
  showHidden: boolean
  theme: Theme
  columns: ColumnSettings
  /** pinned folders (sidebar + home) */
  favorites: Favorite[]
  /** recently visited folders, most recent first */
  recent: string[]
  /** 仮置き: paths collected for a later move / copy */
  tray: string[]
  /** navigating in one pane mirrors into the other */
  syncNav: boolean
  /** view mode chosen per folder, keyed by lower-cased path */
  folderViews: Record<string, ViewMode>
  startup: StartupMode
  /** UI language: follow Windows, or fixed (applied at the next page load, see lang.ts) */
  lang: LangSetting
  /** file-name extensions: follow Explorer's setting, or always / never show them */
  extensions: ExtMode
  /** look for a new version at startup (installed builds with a release feed only) */
  autoUpdate: boolean
}
export type ExtMode = 'auto' | 'show' | 'hide'
/** Explorer's own choice (read at start; `extensions: 'auto'` follows it) */
export const system = { hideExtensions: false }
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

export const RECENT_MAX = 10
export const TRAY_MAX = 200

export const settings: Settings = {
  showHidden: false,
  theme: 'system',
  columns: { visible: [...DEFAULT_COLUMNS], widths: {} },
  favorites: [],
  recent: [],
  tray: [],
  syncNav: false,
  folderViews: {},
  startup: 'home',
  lang: langSetting,
  extensions: 'auto',
  autoUpdate: true
}

const sameKey = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Record a visit (dedupe case-insensitively, newest first, capped). */
export function noteRecent(path: string): void {
  settings.recent = [path, ...settings.recent.filter((p) => !sameKey(p, path))].slice(0, RECENT_MAX)
}
export function isFavorite(path: string): boolean {
  return settings.favorites.some((f) => sameKey(f.path, path))
}
export function toggleFavorite(path: string, name: string): boolean {
  if (isFavorite(path)) {
    settings.favorites = settings.favorites.filter((f) => !sameKey(f.path, path))
    return false
  }
  settings.favorites = [...settings.favorites, { name, path }]
  return true
}
export function inTray(path: string): boolean {
  return settings.tray.some((p) => sameKey(p, path))
}
/** Add to the tray; returns how many were new. */
export function trayAdd(paths: string[]): number {
  let added = 0
  for (const p of paths) {
    if (inTray(p) || settings.tray.length >= TRAY_MAX) continue
    settings.tray.push(p)
    added++
  }
  return added
}
export function trayRemove(paths: string[]): void {
  const drop = new Set(paths.map((p) => p.toLowerCase()))
  settings.tray = settings.tray.filter((p) => !drop.has(p.toLowerCase()))
}
/** A rename / move happened: keep pinned and parked paths pointing at the new location. */
export function remapPath(from: string, to: string): void {
  const fix = (p: string): string => {
    if (sameKey(p, from)) return to
    const prefix = from.endsWith('\\') ? from : from + '\\'
    return p.toLowerCase().startsWith(prefix.toLowerCase()) ? to + '\\' + p.slice(prefix.length) : p
  }
  settings.tray = settings.tray.map(fix)
  settings.recent = settings.recent.map(fix)
  settings.favorites = settings.favorites.map((f) => ({ ...f, path: fix(f.path) }))
  remapLabels(from, to)
  remapWorkspaces(from, to)
}

export interface PersistedTab {
  path: string
  view?: ViewMode
}
export interface PersistedState {
  panes: Array<{ tabs: PersistedTab[]; active: number }>
  activePane: number
  showHidden: boolean
  splitRatio: number
  single?: boolean
  preview?: boolean
  theme?: Theme
  columns?: ColumnSettings
  favorites?: Favorite[]
  recent?: string[]
  tray?: string[]
  syncNav?: boolean
  folderViews?: Record<string, ViewMode>
  startup?: StartupMode
  lang?: LangSetting
  extensions?: ExtMode
  autoUpdate?: boolean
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
    const s = JSON.parse(raw) as Partial<PersistedState>
    if (!s || typeof s !== 'object') return null
    const panes = Array.isArray(s.panes)
      ? s.panes.slice(0, 2).map((p) => ({
          tabs: Array.isArray(p?.tabs)
            ? p.tabs
                .filter((t) => t && typeof t.path === 'string' && t.path)
                .map((t) => ({ path: t.path, view: VIEW_MODES.includes(t.view as ViewMode) ? t.view : undefined }))
            : [],
          active: Number.isInteger(p?.active) ? (p.active as number) : 0
        }))
      : []
    while (panes.length < 2) panes.push({ tabs: [], active: 0 })
    return {
      panes,
      activePane: s.activePane === 1 ? 1 : 0,
      showHidden: !!s.showHidden,
      splitRatio: typeof s.splitRatio === 'number' && Number.isFinite(s.splitRatio) ? s.splitRatio : 0.5,
      single: !!s.single,
      preview: !!s.preview,
      theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : 'system',
      columns: sanitizeColumns(s.columns),
      favorites: Array.isArray(s.favorites)
        ? s.favorites
            .filter((f) => f && typeof f.path === 'string' && f.path)
            .map((f) => ({ path: f.path, name: typeof f.name === 'string' && f.name ? f.name : f.path }))
            .slice(0, 100)
        : [],
      recent: stringList(s.recent, RECENT_MAX),
      tray: stringList(s.tray, TRAY_MAX),
      syncNav: !!s.syncNav,
      folderViews: sanitizeFolderViews(s.folderViews),
      startup: s.startup === 'restore' ? 'restore' : 'home',
      lang: s.lang === 'ja' || s.lang === 'en' ? s.lang : 'auto',
      extensions: s.extensions === 'show' || s.extensions === 'hide' ? s.extensions : 'auto',
      autoUpdate: s.autoUpdate !== false,
      labels: s.labels,
      workspaces: s.workspaces
    }
  } catch {
    return null
  }
}

export function savePersisted(s: PersistedState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* ignore */
  }
}
