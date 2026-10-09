// The user's preferences: what the settings window edits. They live in the main window (`settings` in state.ts
// spreads them) and are persisted with the rest of its state; the settings window sees a snapshot and sends changes
// back through the main process (main.ts `applyPrefs`). Pure data here: no DOM, no api.
import type { LangSetting } from '@shared/i18n'
import { DEFAULT_SKIP_DIRS, DEFAULT_TUNING, sanitizeSkipDirs, sanitizeTuning, type Tuning } from '@shared/tuning'

export type Theme = 'system' | 'light' | 'dark'
/** What a launch opens: one home tab per pane (default), the tabs that were open last time, or one folder. */
export type StartupMode = 'home' | 'restore' | 'folder'
/** Two panes or one at launch, or whatever it was when the app closed. */
export type StartupLayout = 'last' | 'dual' | 'single'
export type ExtMode = 'auto' | 'show' | 'hide'
export type Density = 'normal' | 'compact'
/** 背景の画像: fill the list (cut to fit), the whole picture in it, at its own size in the middle, or tiled */
export type BackgroundFit = 'cover' | 'contain' | 'center' | 'tile'
/** 背景の画像 behind the whole window (the frame too), or behind the lists and the home pages only (before 0.14) */
export type BackgroundScope = 'window' | 'list'
/** 'auto': 2.4 MB; 'kb': Explorer's "2,458 KB" */
export type SizeFormat = 'auto' | 'kb'
/** 'full': 2026/09/23 6:09; 'relative': 今日 6:09 / 昨日 / 3 日前, then the date */
export type DateFormat = 'full' | 'relative'

/** Features that can be switched off (their keys, menu items, palette entries and sidebar sections go with them). */
export type FeatureKey =
  | 'quickLook'
  | 'palette'
  | 'labels'
  | 'workspaces'
  | 'tray'
  | 'syncNav'
  | 'usage'
  | 'flat'
  | 'everything'
  | 'indexSearch'
  | 'thumbnails'
  | 'history'
  | 'compare'
export const FEATURE_KEYS: FeatureKey[] = [
  'quickLook',
  'palette',
  'labels',
  'workspaces',
  'tray',
  'syncNav',
  'usage',
  'flat',
  'everything',
  'indexSearch',
  'thumbnails',
  'history',
  'compare'
]

export interface Prefs {
  // 全般
  theme: Theme
  /** UI language: follow Windows, or fixed (applied at the next page load, see lang.ts) */
  lang: LangSetting
  /** クイック アクセスと共有: the pins are Windows' Quick Access (Explorer's navigation pane, the Open / Save dialogs),
   *  in Explorer's order and names (qapins.ts, sharing.ts) */
  shareQuickAccess: boolean
  // 起動とウィンドウ
  /** 常駐: the × hides the window to the notification area (the main process's resident.ts) */
  resident: boolean
  startup: StartupMode
  /** the folder for startup: 'folder' */
  startupFolder: string
  startupLayout: StartupLayout
  /** new tabs go after the last one instead of next to the current one */
  newTabAtEnd: boolean
  // 一覧の見た目
  showHidden: boolean
  /** file-name extensions: follow Explorer's setting, or always / never show them */
  extensions: ExtMode
  density: Density
  /** folders before files whatever the sort (Explorer's way); off mixes them */
  foldersFirst: boolean
  sizeFormat: SizeFormat
  dateFormat: DateFormat
  /** Explorer's 「項目チェック ボックス」 */
  checkboxes: boolean
  /** 背景の画像: the copy in the profile (main background.ts), '' for none; how strongly it shows; how it fits */
  bgImage: string
  bgOpacity: number
  bgFit: BackgroundFit
  // 高度な設定 → 見た目
  bgScope: BackgroundScope
  /** the picture blurred by this many pixels (0: sharp) */
  bgBlur: number
  /** how strongly it shows on the frame (title bar, tabs, address rows); 0: as on the lists */
  bgFrameOpacity: number
  /** fewer moves in this app whatever Windows says (Windows' 「アニメーション効果」 off does it already) */
  reduceMotion: boolean
  /** 高度な設定: the numbers (@shared/tuning) */
  tuning: Tuning
  /** folders the walking search never enters (Windows' own are always left out: @shared/tuning FORCED_SKIP_DIRS) */
  searchSkip: string[]
  // 操作
  /** ask before moving to the recycle bin (deleting for good always asks) */
  /** before sending items to the recycle bin: as Explorer does (its own setting, Windows' default not to ask), always,
   *  or never. A profile from before saved true / false: kept as always / never */
  confirmTrash: 'explorer' | 'always' | 'never'
  /** a file a copy / move replaces goes to the recycle bin (on a fixed disk), and the undo brings it back */
  binReplaced: boolean
  /** コピーの検証: each file copied is read back and compared with its original (fsops.ts); a moved file's original
   *  goes only after that */
  verifyCopies: boolean
  /** 写真の組 (companions.ts): クイックルック shows a picture once with its raw file, sidecars and Live Photo video, and
   *  deletes / labels them together; まとめて名前を変更's numbering gives them one name */
  rawPairs: boolean
  /** Mac の付属ファイルを除く: extracting / showing an archive leaves out __MACOSX, .DS_Store and ._name, and puts a
   *  Mac's decomposed names back together (NFC) */
  macZipCleanup: boolean
  /** 書庫のスマート展開: an archive holding one folder (or one file) is extracted as that item, not inside a folder of
   *  the archive's name (photos.zip → photos\, not photos\photos\) */
  smartExtract: boolean
  /** one click opens (Explorer's 「シングルクリックで開く」) */
  singleClick: boolean
  /** double-clicking the empty part of the list goes up a folder */
  dblClickUp: boolean
  /** Backspace goes up a folder instead of back */
  backspaceUp: boolean
  /** typing in the list filters it (the filter box) instead of jumping to a name */
  typeToFilter: boolean
  /** the filter, name jump, palette and search take hiragana = katakana and full = half width (textmatch.ts) */
  foldKana: boolean
  // 機能
  features: Record<FeatureKey, boolean>
  // ショートカット: command id → key ('' = none); a command absent here keeps its default
  keymap: Record<string, string>
  // 更新
  /** look for a new version at startup (installed builds with a release feed only) */
  autoUpdate: boolean
  /** after an update, the first start says once what the new version brought (whatsnew.ts) */
  whatsNew: boolean
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  lang: 'auto',
  shareQuickAccess: true,
  resident: false,
  startup: 'home',
  startupFolder: '',
  startupLayout: 'last',
  newTabAtEnd: false,
  showHidden: false,
  extensions: 'auto',
  density: 'normal',
  foldersFirst: true,
  sizeFormat: 'auto',
  dateFormat: 'full',
  checkboxes: false,
  bgImage: '',
  bgOpacity: 0.2,
  bgFit: 'cover',
  bgScope: 'window',
  bgBlur: 0,
  bgFrameOpacity: 0,
  reduceMotion: false,
  tuning: { ...DEFAULT_TUNING },
  searchSkip: [...DEFAULT_SKIP_DIRS],
  confirmTrash: 'explorer',
  binReplaced: true,
  verifyCopies: false,
  rawPairs: true,
  macZipCleanup: true,
  smartExtract: true,
  singleClick: false,
  dblClickUp: false,
  backspaceUp: false,
  typeToFilter: false,
  foldKana: true,
  features: Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])) as Record<FeatureKey, boolean>,
  keymap: {},
  autoUpdate: true,
  whatsNew: true
}

export const PREF_KEYS = Object.keys(DEFAULT_PREFS) as Array<keyof Prefs>

const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback)
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

/** Shape-check saved or received preferences; anything missing or malformed takes its default. */
export function sanitizePrefs(raw: unknown): Prefs {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const d = DEFAULT_PREFS
  const features = { ...d.features }
  if (s['features'] && typeof s['features'] === 'object') {
    for (const k of FEATURE_KEYS) features[k] = bool((s['features'] as Record<string, unknown>)[k], true)
  }
  const keymap: Record<string, string> = {}
  if (s['keymap'] && typeof s['keymap'] === 'object') {
    for (const [id, combo] of Object.entries(s['keymap'] as Record<string, unknown>).slice(0, 500)) {
      if (/^[\w-]{1,40}$/.test(id) && typeof combo === 'string' && combo.length <= 40) keymap[id] = combo
    }
  }
  return {
    theme: oneOf(s['theme'], ['system', 'light', 'dark'], d.theme),
    lang: oneOf(s['lang'], ['auto', 'ja', 'en'], d.lang),
    shareQuickAccess: bool(s['shareQuickAccess'], d.shareQuickAccess),
    resident: bool(s['resident'], d.resident),
    startup: oneOf(s['startup'], ['home', 'restore', 'folder'], d.startup),
    startupFolder: typeof s['startupFolder'] === 'string' ? s['startupFolder'].slice(0, 1000) : '',
    startupLayout: oneOf(s['startupLayout'], ['last', 'dual', 'single'], d.startupLayout),
    newTabAtEnd: bool(s['newTabAtEnd'], d.newTabAtEnd),
    showHidden: bool(s['showHidden'], d.showHidden),
    extensions: oneOf(s['extensions'], ['auto', 'show', 'hide'], d.extensions),
    density: oneOf(s['density'], ['normal', 'compact'], d.density),
    foldersFirst: bool(s['foldersFirst'], d.foldersFirst),
    sizeFormat: oneOf(s['sizeFormat'], ['auto', 'kb'], d.sizeFormat),
    dateFormat: oneOf(s['dateFormat'], ['full', 'relative'], d.dateFormat),
    checkboxes: bool(s['checkboxes'], d.checkboxes),
    bgImage: typeof s['bgImage'] === 'string' && s['bgImage'].length <= 1000 ? s['bgImage'] : '',
    // (in steps of 5 %, never quite gone: 0 would look like a picture that did not load)
    bgOpacity: typeof s['bgOpacity'] === 'number' && Number.isFinite(s['bgOpacity']) ? Math.round(Math.min(1, Math.max(0.05, s['bgOpacity'])) * 20) / 20 : d.bgOpacity,
    bgFit: oneOf(s['bgFit'], ['cover', 'contain', 'center', 'tile'], d.bgFit),
    bgScope: oneOf(s['bgScope'], ['window', 'list'], d.bgScope),
    bgBlur: typeof s['bgBlur'] === 'number' && Number.isFinite(s['bgBlur']) ? Math.round(Math.min(40, Math.max(0, s['bgBlur'])) / 2) * 2 : d.bgBlur,
    // (0 = as on the lists; otherwise 5–100 % in steps of 5, as 濃さ)
    bgFrameOpacity:
      typeof s['bgFrameOpacity'] === 'number' && Number.isFinite(s['bgFrameOpacity']) && s['bgFrameOpacity'] > 0
        ? Math.round(Math.min(1, Math.max(0.05, s['bgFrameOpacity'])) * 20) / 20
        : 0,
    reduceMotion: bool(s['reduceMotion'], d.reduceMotion),
    tuning: sanitizeTuning(s['tuning']),
    searchSkip: sanitizeSkipDirs(s['searchSkip']),
    // (an earlier version kept a yes / no: what the user had stays — 2026-10-04, new profiles follow Explorer)
    confirmTrash: s['confirmTrash'] === true ? 'always' : s['confirmTrash'] === false ? 'never' : oneOf(s['confirmTrash'], ['explorer', 'always', 'never'], d.confirmTrash),
    binReplaced: bool(s['binReplaced'], d.binReplaced),
    verifyCopies: bool(s['verifyCopies'], d.verifyCopies),
    rawPairs: bool(s['rawPairs'], d.rawPairs),
    macZipCleanup: bool(s['macZipCleanup'], d.macZipCleanup),
    smartExtract: bool(s['smartExtract'], d.smartExtract),
    singleClick: bool(s['singleClick'], d.singleClick),
    dblClickUp: bool(s['dblClickUp'], d.dblClickUp),
    backspaceUp: bool(s['backspaceUp'], d.backspaceUp),
    typeToFilter: bool(s['typeToFilter'], d.typeToFilter),
    foldKana: bool(s['foldKana'], d.foldKana),
    features,
    keymap,
    autoUpdate: bool(s['autoUpdate'], d.autoUpdate),
    whatsNew: bool(s['whatsNew'], d.whatsNew)
  }
}

/** Only the fields of `patch` that are real preferences, each checked (for changes coming from the settings window). */
export function sanitizePatch(patch: unknown): Partial<Prefs> {
  if (!patch || typeof patch !== 'object') return {}
  const full = sanitizePrefs(patch)
  const out: Partial<Prefs> = {}
  for (const k of PREF_KEYS) if (k in (patch as object)) (out as Record<string, unknown>)[k] = full[k]
  return out
}
