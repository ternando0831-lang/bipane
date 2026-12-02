import type { MainTuning } from './tuning'

export interface Entry {
  name: string
  path: string
  isDir: boolean
  isLink: boolean
  hidden: boolean
  size: number
  mtime: number
  /** creation time (ms); 0 when unknown */
  birthtime: number
  ext: string
  /** Windows attribute letters present (subset of "RHSA"). Empty for search hits. */
  attrs: string
  /** Raw Win32 FILE_ATTRIBUTE_* bits; 0 when unknown (Node fallback, search hits). */
  attr: number
  /** Protected operating-system file (hidden + system): stays hidden even when hidden files are shown. */
  system: boolean
  /** OneDrive / cloud-files state: 0 not a cloud file, 1 online-only, 2 available locally, 3 always keep. */
  cloud: CloudState
  /** 撮影日時 (ms) of a picture / video; 0 none; absent until asked for (the column shown, or sorted by it) */
  taken?: number
  /** read with `taken`, in the same pass (0.14): 寸法 — a picture's or a video's width and height in pixels — and 長さ
   *  (ms) of a video or a sound; 0 none */
  w?: number
  h?: number
  dur?: number
  /** an item inside an archive (書庫をフォルダーのように): no file of its own on the disk — read-only, opened by being
   *  taken out first */
  virt?: true
  /** inside an archive: its compressed size */
  packed?: number
  /** inside an archive: password-protected (cannot be taken out) */
  encrypted?: boolean
}

export type CloudState = 0 | 1 | 2 | 3

/** 中身が同じファイルを探す (F6): where to look */
export interface DupeRequest {
  id: string
  root: string
  recursive: boolean
  includeHidden: boolean
  /** smaller files are left out (bytes; at least 1: empty files are all "the same") */
  minSize: number
}
export interface DupeGroup {
  size: number
  paths: string[]
  /** each one's modified time, in the order of `paths` */
  mtimes: number[]
}
export interface DupeResult {
  groups: DupeGroup[]
  cancelled: boolean
  /** files looked at */
  scanned: number
  /** online-only cloud files not read (it would download them) */
  cloudSkipped: number
  /** stopped at the most files it looks at */
  truncated: boolean
  /** files that could not be read (in use, a read that stopped answering, and the rest of a server that stopped):
   *  left out of the comparison — they were left out with nothing said (R5) */
  unread?: number
}
/** how far it is: walking (files found), reading the starts / the whole of the candidates (bytes) */
export interface DupeProgress {
  id: string
  phase: 'walk' | 'head' | 'full' | 'done'
  done: number
  total: number
}

/** What Windows' property system says of a picture, a video or a sound (0 = none): 撮影日時 (ms), 寸法 (px), 長さ (ms) */
export interface MediaProps {
  taken: number
  w: number
  h: number
  dur: number
}

/** Result of `fs.stat` for a single path (null when missing). */
export interface StatInfo {
  isDir: boolean
  size: number
  mtime: number
  birthtime: number
}

/** A listing row as the helper writes it: [name, attributes, size, mtime (ms), creation time (ms), reparse tag] */
export type ListingRow = [string, number, number, number, number, number]

export interface DirListing {
  path: string
  entries: Entry[]
  /** the items as the helper's rows, `entries` left empty: the page makes the entries (@shared/rows) — copying 100,000
   *  entry objects to the page took 0.15 s, the rows a fifth of that (2026-10-07). `prefix`: what goes before each
   *  name in its path */
  rows?: ListingRow[]
  prefix?: string
  error?: string
  /** error code from OS / helper (e.g. ENETPATH) for network circuit breaker classification */
  errorCode?: string
  /** the error was a refusal (no permission, sign-in needed), not a missing folder */
  denied?: boolean
  /** Explorer's type names for the items in this listing, by @shared/rows typeKey (the extension Windows sees in the
   *  name, '' = none; FOLDER_TYPE = folder), when known */
  types?: Record<string, string>
  /** the listing is of a folder inside an archive: the archive file, and the folder's path in it ('' = its top) */
  archive?: { file: string; inner: string }
  /** inside an archive whose names are encrypted too: the password opens it (the error says so) */
  locked?: boolean
}

/** A look into a folder for the preview: its first items (folders first, by name) and how many it holds — the hidden
 *  ones counted and listed only when shown, protected OS files never. */
export interface FolderPeek {
  path: string
  /** at most the number asked for */
  entries: Entry[]
  /** all the items that would be shown */
  total: number
  error?: string
  errorCode?: string
  denied?: boolean
}

export interface DriveInfo {
  path: string
  label: string
  total: number
  free: number
  /** GetDriveType: 2 removable, 3 fixed, 4 network, 5 disc, 6 RAM disk (absent when not known) */
  type?: number
  /** 'portable': MTP / PTP / WPD device without a drive letter (`mtp:\<deviceId>`) */
  kind?: 'drive' | 'portable'
  /** false when a volume is present but locked (BitLocker) or unformatted (RAW) */
  ready?: boolean
  /** true when BitLocker-locked (FVE_E_LOCKED_VOLUME) */
  locked?: boolean
  /** optional device subtitle (manufacturer / model / description) */
  desc?: string
}

export interface QuickPlace {
  name: string
  path: string
  kind: 'home' | 'desktop' | 'documents' | 'downloads' | 'pictures' | 'music' | 'videos'
}

/** A folder pinned in Windows' Quick Access, in its order, under the name Explorer shows. `fs` false: no folder on a
 *  disk (the Recycle Bin, a library) — Explore Me leaves those out. */
export interface QaPin {
  path: string
  name: string
  fs: boolean
}

/** A file the user opened recently (from the shell's Recent folder), for the home page. */
export interface RecentFile {
  name: string
  path: string
  isDir: boolean
  /** when it was last opened (ms) */
  at: number
  ext: string
}

/** 'newer': replace only what is older than the incoming item (files; folders merge), keep the rest */
export type ConflictPolicy = 'overwrite' | 'skip' | 'rename' | 'newer'

/** One name taken at the destination: the incoming item and the one already there, for the conflict dialog. */
export interface ConflictInfo {
  name: string
  src: { isDir: boolean; size: number; mtime: number }
  dest: { isDir: boolean; size: number; mtime: number }
  /** a folder meeting a folder: the files in it that meet a file of their name in the other (`more`: counted only part
   *  of the way — a big folder, a slow drive). Not counted on a network drive */
  inner?: { same: number; more: boolean }
}

/** Put back from the recycle bin (undo of a delete): each path back where it was, or why not. */
export interface RestoreResult {
  restored: string[]
  /** not in the recycle bin any more (emptied, or restored by hand) */
  missing: string[]
  /** something of that name is at the original place now: left in the bin */
  blocked: string[]
  /** found, but Windows' restore did not bring it back (no permission, the bin's drive refused) */
  failed: string[]
  /** each item's answer, in the order asked: the paths alone cannot tell two deletes of one path apart (R5) */
  each?: Array<'restored' | 'missing' | 'blocked' | 'failed'>
}

/** ごみ箱 → 完全に削除: what went for good, or why not. */
export interface PurgeResult {
  deleted: string[]
  /** not in the recycle bin any more (restored or emptied meanwhile) */
  missing: string[]
  /** found, but the bin did not let it go */
  failed: string[]
  /** each item's answer, in the order asked */
  each?: Array<'deleted' | 'missing' | 'failed'>
}

/** An item in the recycle bin, from the bin's own record of it: where it was, when it went, how big it was. */
export interface TrashItem {
  path: string
  /** when it was deleted (ms) */
  deleted: number
  size: number
  isDir: boolean
  /** the item itself in the bin ($Recycle.Bin\…\$R…): its icon is asked by it (an older helper: none) */
  bin?: string
}

/** A kind of file Explorer's 「新規作成」 offers (Windows' ShellNew registrations). */
export interface NewFileType {
  ext: string
  /** the kind as the menu shows it ("圧縮 (zip 形式) フォルダー") */
  name: string
  /** the name a new one gets, without the extension ("新しい圧縮された (ZIP) フォルダー"), when Windows has one */
  itemName?: string
}

export interface OpRequest {
  id: string
  kind: 'copy' | 'move'
  sources: string[]
  destDir: string
  policy: ConflictPolicy
  /** what to do about a name taken, per source (parallel to `sources`): the conflict dialog's 項目ごとに選ぶ. Unset
   *  (or for an index past its end): `policy` */
  policies?: ConflictPolicy[]
  /** Explicit target per source (parallel to `sources`); overrides `destDir` + basename. Used by undo/redo. */
  targets?: string[]
  /** 上書きした側をごみ箱へ (設定 → 操作): a file this replaces goes to the recycle bin (on a fixed disk; elsewhere
   *  there is no bin to keep it) */
  binReplaced?: boolean
  /** コピーの検証 (設定 → 操作): each file copied is read back and compared with its original before it counts — and
   *  before a file moved to another drive leaves its original place */
  verify?: boolean
  /** a retry of a move's failed items: the folders they were in (the move's own items) go once they are empty, as the
   *  move would have left them */
  pruneEmpty?: string[]
}

/** One item a copy / move could not handle while the rest went on: what, where to, and why — enough to send it again. */
export interface OpFailure {
  src: string
  dest: string
  reason: string
  /** worth trying again (in use, no room, a network that dropped, a copy that did not match); false: it would fail the
   *  same way (a folder into itself, a name taken by another kind of item, too big for the file system) */
  retry: boolean
  /** copied, but read back it was not the same as the original (コピーの検証): the copy was removed */
  mismatch?: boolean
  /** the operation's own item it is inside (a file in a folder being moved): that folder goes once a retry emptied it */
  top?: string
}

/** What actually happened to one source. `dest` is the final path (after rename-on-conflict). */
export interface OpResultItem {
  src: string
  dest: string
  overwrote: boolean
  skipped: boolean
  /** a folder was merged into an existing one: `dest` also holds items that were there before */
  merged?: boolean
  /** a folder moved to another drive only in part (stopped, or items failed): some of it is still at `src` */
  partial?: boolean
  /** the file it replaced went to the recycle bin in this window (the undo takes it back out) */
  binned?: { since: number; until: number }
  /** what arrived, as it was when the operation ended: the undo of a copy asks before it bins what was changed since */
  after?: { size: number; mtime: number }
}

export interface OpProgress {
  id: string
  done: number
  total: number
  current: string
  finished: boolean
  /** Fatal error: nothing (more) was attempted. */
  error?: string
  /** Items not handled as they were, one message each (a link left out; for archives, every item that failed); the
   *  rest of the operation continued. A copy / move's failures are in `failed`. */
  errors?: string[]
  /** copy / move: the items that failed, each with where it was going (a retry sends them again) */
  failed?: OpFailure[]
  cancelled?: boolean
  results?: OpResultItem[]
  /** copy / move: bytes so far and in all (a single big file moves the bar too); absent for archives */
  bytesDone?: number
  bytesTotal?: number
  /** コピーの検証: files read back that matched their originals */
  verified?: number
  /** …read through Windows' cache (the helper was not running): what the disk holds was not read itself */
  verifyCached?: boolean
  /** コピーの検証 was requested, but skipped because a portable device (MTP/WPD) cannot be read back unbuffered */
  verifySkipped?: boolean
  /** extracting: the archive has password-protected items and no password is kept for it — nothing was written */
  needPassword?: string
  /** extracting: files a Mac left (__MACOSX, .DS_Store, ._name) that were left out */
  macJunk?: number
}

export interface SearchRequest {
  id: string
  root: string
  query: string
  maxResults: number
  /** Descend into hidden / dot-directories too. */
  includeHidden: boolean
  /** 'flat' (フラット表示): every file below `root`, the query is ignored. Default: names matching the query. */
  mode?: 'name' | 'flat'
  /** also match file contents (only where Windows indexes) */
  content?: boolean
  /** false: walk the folders even where Windows' index could answer (「すべて検索」) */
  useIndex?: boolean
  /** false: do not ask Everything (voidtools) even when it is running */
  useEverything?: boolean
  /** false: hiragana and katakana, full and half width count as different when the folders are walked (設定 → 操作) */
  foldKana?: boolean
  /** 入力しながら検索: only what answers at once (Everything, the index) — no walk; the end says `needWalk` instead */
  live?: boolean
}

/** Everything (voidtools): running with its database loaded, starting up, running as administrator (Windows does
 *  not let this app's messages through), or not there. */
export interface EverythingStatus {
  status: 'ready' | 'loading' | 'blocked' | 'missing'
  version?: string
}

export interface SearchBatch {
  id: string
  hits: Entry[]
  /** Raw helper rows grouped by parent folder prefix (decoded in renderer via entriesFromBatch) */
  groups?: Array<{ prefix: string; rows: ListingRow[] }>
  /** Windows' type names for extensions first seen in this batch */
  types?: Record<string, string>
}

export interface SearchDone {
  id: string
  scanned: number
  truncated: boolean
  error?: string
  /** answered from Windows' index (instant, but folders the index leaves out are not in it) */
  indexed?: boolean
  /** answered by Everything (instant; what it does not index — network folders, excluded ones — is not in it) */
  everything?: boolean
  /** a live search (`SearchRequest.live`) neither Everything nor the index could answer: Enter walks the folders */
  needWalk?: boolean
}

/** Progress / result of a folder-size computation (`fs.dirSize`). */
export interface DirSizeProgress {
  id: string
  path: string
  bytes: number
  files: number
  dirs: number
  done: boolean
  error?: string
}

/**
 * `ext`: the icon of the file type (no disk access — safe for cloud placeholders); `file`: the item's own icon
 * (exe / lnk / ico, customised or special folders, drives); `dir`: the generic folder.
 */
export type IconMode = 'ext' | 'file' | 'dir'

export interface IconRequest {
  path: string
  mode: IconMode
  px: number
}

export interface ThumbRequest {
  key: string
  path: string
  px: number
  /** only what Windows already has cached (online-only cloud files must not be downloaded for a preview) */
  cacheOnly: boolean
  /** a folder's picture (the folder with a look inside): made on the helper's folder workers, beside the files' */
  folder?: boolean
  /** the preview's own (the item on show): taken before the list's thumbnails */
  urgent?: boolean
}

export interface ThumbResult {
  url?: string
  w?: number
  h?: number
  /** no thumbnail for this file (keep the icon) */
  none?: boolean
  cancelled?: boolean
  fallback?: boolean
}

/** One of the details Explorer's details pane shows for a file (its type's own list), formatted by Windows. */
export interface FileDetail {
  /** canonical property name: System.Media.Duration, System.Photo.CameraModel, … */
  key: string
  /** in Windows' display language */
  label: string
  value: string
  /** a date: its value (epoch ms), written the app's own way instead of Windows' */
  ms?: number
}

/** A picture decoded by the PC's WIC codecs (HEIC, RAW, TIFF…) for the preview. */
export interface DecodedImage {
  url?: string
  /** the picture's own size, upright (orientation applied) */
  w?: number
  h?: number
  /** pages / frames in the file (a multi-page TIFF) */
  frames?: number
  /** no codec on this PC, or it would not decode */
  none?: boolean
  cancelled?: boolean
  /** the helper is not running */
  fallback?: boolean
}

/** A program's version resource, CPU and signature (exe / dll / sys / msi …). */
export interface ExeInfo {
  version?: {
    description: string | null
    product: string | null
    company: string | null
    fileVersion: string | null
    productVersion: string | null
    copyright: string | null
    originalName: string | null
  }
  pe?: { machine: string; subsystem: 'gui' | 'console' | 'native' | 'efi' | null; dotnet: boolean }
  /** status: valid / none / untrusted / expired / revoked / bad / error:XXXXXXXX, or skipped (not checked: too big to
   *  read for a preview, `reason` 'size' or 'network') */
  signature: { status: string; signer: string | null; via: 'embedded' | 'catalog' | null; reason?: 'size' | 'network' }
}

export interface CertInfo {
  subject: string
  subjectFull: string
  issuer: string
  issuerFull: string
  notBefore: number
  notAfter: number
  thumbprint: string
  serial: string
  algorithm: string
}

/** A `.lnk`: where it points, also when that is gone (a broken shortcut still says where it went). */
export interface ShortcutInfo {
  target: string
  args: string
  /** null: not looked at (a network target: looking would make Windows sign in to that server) */
  exists: boolean | null
  isDir: boolean
}

export interface ArchiveEntry {
  /** with "/" between folders, as stored */
  path: string
  isDir: boolean
  size: number
  packed?: number
  mtime?: number
  encrypted?: boolean
}

export interface ArchiveListing {
  entries: ArchiveEntry[]
  /** every item, also past the ones returned */
  count: number
  totalSize: number
  truncated: boolean
  /** the names are encrypted too: nothing is listed without the password */
  locked?: boolean
}

/** 圧縮: what to make of which items. */
export interface ArchiveCreateRequest {
  id: string
  sources: string[]
  /** where it goes (the next free name when this one is taken) */
  out: string
  /** 'tgz' = .tar.gz */
  format: 'zip' | '7z' | 'tar' | 'tgz'
  /** 1 fast, 5 normal, 9 best: 7z's -mx; zip and tar.gz take zlib's 1 / 6 / 9 */
  level?: number
  /** 7z only: AES-256. Goes to 7-Zip with this job and is kept nowhere */
  password?: string
  /** 7z with a password: the names are encrypted too */
  encryptNames?: boolean
}

/** 解除: a password typed for an archive, checked before it is kept (in the main process, for a while). */
export type UnlockResult = { ok: true } | { ok: false; wrong: true } | { ok: false; error: string }

/** A part read out of a zip-based document (docx, xlsx, epub…): text, or an image as a data URL. */
export interface ZipPart {
  text?: string
  dataUrl?: string
  missing?: boolean
  /** larger than the limit asked for: not read */
  tooBig?: boolean
}

/** The real shell context menu for items (`paths`, one folder) or a folder's background (`dir`). */
export interface NativeMenuRequest {
  paths?: string[]
  dir?: string
  /** client (CSS px) coordinates in the window */
  x: number
  y: number
  /** Shift held: extended verbs (パスとしてコピー, 管理者として実行, …) */
  extended?: boolean
  /** the single item is a folder (its "open" navigates in the app instead of launching Explorer) */
  isDir?: boolean
}

/**
 * `verb` + `handled: false`: the app should do it itself (rename / delete / paste / newfolder / open a folder).
 * `invoked`: Windows ran the command. `none`: dismissed. `unavailable`: the helper is not running.
 */
export interface NativeMenuResult {
  verb?: string
  handled?: boolean
  invoked?: boolean
  none?: boolean
  error?: string
  unavailable?: boolean
  /** with `unavailable`: the helper ended while the menu was up (a shell extension took it down) — it starts again with
   *  the next call, so trying again is enough */
  retry?: boolean
}

export interface ClipboardFiles {
  paths: string[]
  cut: boolean
}

export interface ExploreApi {
  fs: {
    list(path: string): Promise<DirListing>
    /** The preview's look into a folder: its first `max` items and the count, not the whole listing (a folder of
     *  100,000 is a few hundred items' worth of work for the page, not all of them) */
    peek(path: string, max: number, showHidden: boolean): Promise<FolderPeek>
    drives(): Promise<DriveInfo[]>
    places(): Promise<QuickPlace[]>
    /** Recently opened files (Windows Recent shortcuts), newest first. */
    recentFiles(limit: number): Promise<RecentFile[]>
    exists(path: string): Promise<boolean>
    stat(path: string): Promise<StatInfo | null>
    /** Names only (no stat / attrib): for path completion. Capped at 3000. */
    listNames(dir: string): Promise<Array<{ name: string; isDir: boolean; hidden?: boolean }>>
    /** Visible subfolder names of `dir` (navigation tree), sorted. */
    subdirs(dir: string, showHidden?: boolean): Promise<string[]>
    /** Expand %ENV%, ~, relative segments against `base`; say what the result is. `literal`: a path from Windows (the
     *  command line): no %ENV% / ~ expansion, a folder may really be called that */
    resolve(input: string, base: string, literal?: boolean): Promise<{ path: string; kind: 'dir' | 'file' | 'missing' | 'denied'; virt?: true }>
    /** First `maxBytes` of a file as text (UTF-8 / UTF-16 BOM / Shift_JIS auto-detected). */
    readHead(path: string, maxBytes: number): Promise<{ text: string; truncated: boolean; binary: boolean; encoding: string }>
    mkdir(path: string): Promise<void>
    createFile(path: string): Promise<void>
    rename(from: string, to: string): Promise<void>
    /** false = the user cancelled Windows' own confirmation (e.g. too big for the recycle bin); not an error */
    trash(paths: string[]): Promise<boolean>
    /** What is deleted at `path` goes to a recycle bin (a fixed disk: not a USB stick, an SD card, a network share) */
    hasRecycleBin(path: string): Promise<boolean>
    /** Undo of `trash`: put these back from the recycle bin (`since` = when they were sent there, ms) */
    restoreTrash(items: Array<{ path: string; since: number; until?: number }>): Promise<RestoreResult>
    /** このフォルダーで削除した項目: what the recycle bin holds from `folder` and below it, newest first (at most `max`);
     *  none on a drive without a bin (a USB stick, a network drive) */
    trashList(folder: string, max: number): Promise<TrashItem[]>
    /** Windows' type names (「テキスト ドキュメント」) by @shared/rows typeKey, for items no listing brought (the recycle
     *  bin page's): the ones Windows names, the others left out */
    typeNames(keys: string[]): Promise<Record<string, string>>
    /** ごみ箱 → 完全に削除: these items out of the recycle bin for good (`since` / `until`: when each was deleted, ms) */
    purgeTrash(items: Array<{ path: string; since: number; until?: number }>): Promise<PurgeResult>
    /** ごみ箱を空にする: every drive's bin (`dryRun`: a GUI test's run, nothing emptied) */
    emptyTrash(): Promise<{ ok: boolean; dryRun?: boolean; error?: string }>
    remove(paths: string[]): Promise<void>
    checkConflicts(sources: string[], destDir: string): Promise<ConflictInfo[]>
    /** Online-only (1) or not (0) for each path, from its attributes alone (reads nothing); at most 2000 */
    cloud(paths: string[]): Promise<CloudState[]>
    /** SHA-256 of a file (hex); cancel with `fs.cancel(id)` (rejects then) */
    hash(req: { id: string; path: string }): Promise<string>
    /** The kinds of file Explorer's 「新規作成」 offers on this PC */
    newFileTypes(): Promise<NewFileType[]>
    /** Create a new file of that kind at `path` (Windows' template for it); rejects when `path` exists */
    createFromTemplate(ext: string, path: string): Promise<void>
    /** 撮影日時 (System.Photo.DateTaken, ms), 寸法 and 長さ per path, 0 for what there is none of; online-only files are
     *  not read. null: withdrawn with photoDatesCancel(key); rejects when it could not be read (not the same as "none") */
    photoDates(paths: string[], key?: string): Promise<MediaProps[] | null>
    photoDatesCancel(keys: string[]): Promise<void>
    /** ブロックの解除 (F5): the Mark of the Web (Zone.Identifier) taken off these files; how many had it, how many could
     *  not be changed */
    unblock(paths: string[]): Promise<{ unblocked: number; failed: number }>
    /** 中身が同じファイルを探す (F6); cancel with fs.cancel(id) */
    findDuplicates(req: DupeRequest): Promise<DupeResult>
    onDupesProgress(cb: (p: DupeProgress) => void): () => void
    run(req: OpRequest): Promise<void>
    cancel(id: string): Promise<void>
    /** a change of several steps is under way in the page (the renames of a rotation, through temporary names): closing
     *  asks first, as it does during a copy */
    busy(id: string, on: boolean): void
    watch(path: string): Promise<void>
    unwatch(path: string): Promise<void>
    onProgress(cb: (p: OpProgress) => void): () => void
    onChanged(cb: (dir: string) => void): () => void
    /** a drive came or went (a USB stick plugged in or pulled out, a disc, a mapped share) */
    onDrivesChanged(cb: () => void): () => void
    /** Total size of a folder tree, reported incrementally; cancel with `fs.cancel(id)`. */
    /** `fresh`: count it again, whatever the main process counted a moment ago */
    dirSize(req: { id: string; path: string; fresh?: boolean }): Promise<void>
    onDirSize(cb: (p: DirSizeProgress) => void): () => void
  }
  search: {
    start(req: SearchRequest): Promise<void>
    cancel(id: string): Promise<void>
    onBatch(cb: (b: SearchBatch) => void): () => void
    onDone(cb: (d: SearchDone) => void): () => void
    /** Is Everything there to answer searches? (設定 → 機能 shows it) */
    everything(): Promise<EverythingStatus>
  }
  icon: {
    /** Shell icon as a data URL ('' when there is none), rendered at `px` device pixels. */
    get(req: IconRequest): Promise<string>
  }
  thumb: {
    /** Shell thumbnail (Windows thumbnail cache). `fallback` = the helper is unavailable: draw it yourself. */
    get(req: ThumbRequest): Promise<ThumbResult>
    /** Drop queued requests whose rows scrolled away. */
    cancel(keys: string[]): Promise<void>
  }
  /** What the preview asks about a file beyond its bytes (the helper's Windows APIs). */
  inspect: {
    /** Explorer's details for it; null when unavailable or cancelled (`key` cancels through `thumb.cancel`) */
    details(req: { key: string; path: string }): Promise<FileDetail[] | null>
    /** A picture Chromium cannot draw, decoded to fit `px` device pixels (`key` cancels through `thumb.cancel`);
     *  `urgent`: the one on show, before the list's thumbnails (not one decoded ahead) */
    image(req: { key: string; path: string; px: number; urgent?: boolean }): Promise<DecodedImage>
    /** Extensions the PC's WIC codecs decode (".heic", ".cr3", …); a fixed list when the helper is unavailable */
    imageExts(): Promise<string[]>
    exe(req: { key: string; path: string }): Promise<ExeInfo | null>
    certs(req: { key: string; path: string }): Promise<{ certs: CertInfo[]; count: number } | null>
    shortcut(path: string): Promise<ShortcutInfo | null>
    /** The first `maxBytes` of a file (a font for the preview), at most 64 MB */
    bytes(path: string, maxBytes: number): Promise<Uint8Array>
  }
  shell: {
    open(path: string): Promise<string>
    /** A folder in Explorer itself — not the folders' default verb, which may be Explore Me. */
    openInExplorer(path: string): Promise<void>
    /** Windows' share sheet (Teams, mail, Phone Link, Nearby sharing…) for these files. */
    share(paths: string[]): Promise<void>
    /** Visual Studio Code, when it is installed (null otherwise): its name for the menus. */
    codeEditor(): Promise<string | null>
    /** Open a folder or a file in Visual Studio Code. */
    openInCode(path: string): Promise<void>
    openWith(path: string): Promise<void>
    showInExplorer(path: string): Promise<void>
    /** Native property sheet; several paths (same folder) get the combined multi-item sheet. */
    properties(paths: string[]): Promise<void>
    openTerminal(dir: string): Promise<void>
    copyFiles(paths: string[], cut: boolean): Promise<void>
    readFiles(): Promise<ClipboardFiles>
    clearClipboard(): Promise<void>
    /** What a paste without files could make a file of: a picture, text, or nothing (F1) */
    clipKind(): Promise<'image' | 'text' | null>
    /** That picture (as PNG) or text (UTF-8) written to `path`, a new file (rejects with EEXIST when it is there) */
    clipToFile(path: string, kind: 'image' | 'text'): Promise<void>
    copyText(text: string): Promise<void>
    /** Resolve a `.lnk`; null when it is not a shortcut or cannot be read. */
    readShortcut(path: string): Promise<{ target: string; isDir: boolean } | null>
    startDrag(paths: string[]): void
    /** Windows' own context menu (その他のオプションを確認 / Shift+右クリック), with every shell extension. */
    nativeMenu(req: NativeMenuRequest): Promise<NativeMenuResult>
    /** 取り出す: whether the drive (a root, "E:\") offers Windows' eject (a USB stick, a disc, a mounted image) */
    canEject(root: string): Promise<boolean>
    /** Windows' own eject for the drive (it tells the user when the device can be unplugged, or what is using it);
     *  rejects with a message when it could not */
    eject(root: string): Promise<void>
    /** 画像を回転 (F4): a quarter turn — a JPEG's orientation tag in place when it has one (`how: 'tag'`), else the
     *  pixels written again in the picture's own format (`'pixels'`) */
    rotateImage(path: string, cw: boolean): Promise<{ how: 'tag' | 'pixels' }>
    /** 画像を変換 (F4): a new file `dest` (rejects with EEXIST when it is there): upright, JPEG or PNG, at most `max` px
     *  on its long side (0: as it is) */
    convertImage(req: { path: string; dest: string; format: 'jpeg' | 'png'; max: number; quality: number }): Promise<{ w: number; h: number }>
    /** ネットワーク ドライブの割り当て / 切断: Windows' dialogs ('map', 'disconnectDialog'), or one mapped drive let go
     *  ('disconnect', drive "Z:\"); true when something was done; rejects with a message */
    networkDrive(req: { action: 'map' | 'disconnectDialog' | 'disconnect'; drive?: string }): Promise<boolean>
  }
  win: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    /** The app theme: Mica's tint, the caption buttons and the shell menus follow it. */
    setTheme(mode: 'system' | 'light' | 'dark'): void
    /** Whether the OS currently prefers dark colors. */
    systemDark(): Promise<boolean>
    onSystemTheme(cb: (dark: boolean) => void): () => void
    /**
     * Whether Windows draws Mica behind the window: Windows 11 22H2+, and the helper brings it back after a restore
     * from maximized. When it turns false the page paints the Mica fallback color itself.
     */
    hasMica(): Promise<boolean>
    /** Explorer's "hide extensions for known file types" (Windows setting) */
    hideExtensions(): Promise<boolean>
    /** Explorer's 「暗号化または圧縮された NTFS ファイルをカラーで表示する」 */
    compColor(): Promise<boolean>
    /** Explorer asks before sending items to the recycle bin (the Recycle Bin's 「削除の確認メッセージを表示する」) */
    confirmRecycle(): Promise<boolean>
    onMica(cb: (on: boolean) => void): () => void
    /** The Windows accent color (#rrggbb) and its changes. */
    accent(): Promise<string>
    onAccent(cb: (color: string) => void): () => void
    /** 常駐: the × is about to hide the window (a player stops and lets go of its file) */
    onHiding(cb: () => void): () => void
  }
  /** Absolute paths of dropped files. Pass an array of File — a FileList turns into `{}` across the bridge. */
  archive: {
    /** Make an archive (zip, 7z, tar, tar.gz) of `sources`; progress on `fs:progress`, cancel via `fs.cancel`. */
    create(req: ArchiveCreateRequest): Promise<void>
    /** Top-level entry names and total entry count of an archive (zip, or anything in SEVEN_ZIP_EXTS). */
    list(zip: string): Promise<{ names: string[]; count: number }>
    /** Extract a zip (yauzl) or another archive (7-Zip) into `destDir`; progress on `fs:progress`. Password-protected
     *  items without a password kept for the archive: nothing is written, the end says `needPassword`. */
    unzip(req: { id: string; zip: string; destDir: string; overwrite: boolean }): Promise<void>
    /** 書庫のスマート展開: the one item an archive put in `folder` (just made for it) brought up beside it — not over
     *  anything there; where it is now (`folder` itself when it stays) */
    lift(folder: string): Promise<{ path: string; isDir: boolean }>
    /** Check `password` against the archive; kept in the main process's memory (15 minutes unused) when it opens it. */
    unlock(file: string, password: string): Promise<UnlockResult>
    /** The archive among `paths` (items inside one, as 書庫をフォルダーのように shows them) that has password-protected
     *  items among them — or inside them — and no password kept; null when none needs one. */
    passwordNeeded(paths: string[]): Promise<string | null>
    /** 設定 → 操作 → Mac の付属ファイルを除く (the archives read already are read again) */
    setOptions(opts: { macCleanup: boolean }): void
    /** The items of an archive (zip and zip-based formats, or 7-Zip's), the first `max`; cancel with `fs.cancel(id)` */
    entries(req: { id: string; path: string; max: number }): Promise<ArchiveListing | null>
    /** Named entries of a zip-based document, each at most `maxBytes` (images as data URLs, the rest as text) */
    readParts(path: string, names: string[], maxBytes: number): Promise<Record<string, ZipPart>>
    /** 書庫をフォルダーのように: an item inside an archive taken out to be opened; the real path it is at (under %TEMP%) */
    openItem(path: string): Promise<string>
    /** a fresh folder for what Ctrl+C takes out of an archive (the clipboard gets its items) */
    clipFolder(): Promise<string>
  }
  /** Windows' Quick Access, shared with the pins (設定 → 全般 → クイック アクセスと共有). */
  qa: {
    /** the pinned items, in Explorer's order (rejects when the helper cannot read them) */
    list(): Promise<QaPin[]>
    /** pin a folder at the end; true once Quick Access has it */
    pin(path: string): Promise<boolean>
    /** take a pin off; true once it is gone */
    unpin(path: string): Promise<boolean>
    /** watch the pins (while sharing is on; a pinned folder is then renamed by the shell, which takes the pin along) */
    watch(on: boolean): void
    /** the pins may have changed (Explorer, a dialog, another app) */
    onChanged(cb: () => void): () => void
  }
  app: {
    /** folders / files passed on the command line (this launch and any second launch before the page was ready) */
    launchPaths(): Promise<string[]>
    /** A second launch of the app asked us to open this path. */
    onOpenPath(cb: (p: string) => void): () => void
    /** the helper (exploreme-shell.exe) is given up on for this session: now, or before the page asked */
    helperDown(): Promise<boolean>
    onHelperDown(cb: () => void): () => void
    /** the page's UI language, so the main process speaks the same one (its error messages) */
    setLang(lang: 'ja' | 'en'): void
    /** The app's version (package.json) */
    version(): Promise<string>
    /** Whether folders opened from Windows (the desktop, Start, other apps) open in Explore Me. */
    isDefaultFileManager(): Promise<boolean>
    /** Rejects with a message when the registry could not be written. */
    setDefaultFileManager(on: boolean): Promise<void>
    /** Whether Win+E opens Explore Me (instead of an Explorer window). */
    isWinE(): Promise<boolean>
    /** Rejects with a message when the registry could not be written. */
    setWinE(on: boolean): Promise<void>
    /** 常駐: the × hides the window to the notification area (and サインイン時に起動 is dropped when this goes off) */
    setResident(on: boolean): void
    /** サインイン時に起動: registered for this copy; `blocked`: switched off in Windows' スタートアップ アプリ; `allowed`:
     *  this copy may register (an installed one, or a development run) */
    loginItem(): Promise<{ on: boolean; blocked: boolean; allowed: boolean }>
    /** Rejects with a message when this copy may not register. */
    setLoginItem(on: boolean): Promise<void>
    updateState(): Promise<UpdateState>
    checkForUpdates(): Promise<UpdateState>
    onUpdateState(cb: (s: UpdateState) => void): () => void
    /** Quit and install a downloaded update. */
    installUpdate(): void
    /**
     * 設定 → フィードバック: a draft in the mail app (to FEEDBACK_EMAIL, with a subject by kind and, when asked, the
     * app / Windows versions). Nothing is sent from here; rejects when no mail app took it.
     */
    composeFeedback(req: { kind: 'bug' | 'idea' | 'other'; text: string; includeInfo: boolean }): Promise<void>
    /** 高度な設定: the main process's share of the numbers (checked again there; the helper's worker count is kept for
     *  the next start) */
    setTuning(t: MainTuning): void
    /** The taskbar button's jump list: the pinned folders and the recent ones (an installed copy's; a test instance with
     *  a profile of its own leaves it alone) */
    setJumpList(places: { pinned: Array<{ name: string; path: string }>; recent: string[] }): void
  }
  /**
   * 設定 window. The preferences live in the main window; the main process relays: the main window publishes
   * snapshots, the settings window sends changes, which the main window applies and publishes again. The shape is
   * the renderer's `Prefs` (prefs.ts), checked on arrival.
   */
  prefs: {
    /** main window: hand over the current preferences */
    publish(prefs: unknown): void
    /** main window: a change from the settings window */
    onApply(cb: (patch: unknown) => void): () => void
    /** settings window: the latest snapshot (null until the main window has published one) */
    get(): Promise<unknown>
    /** settings window: every new snapshot */
    onState(cb: (prefs: unknown) => void): () => void
    /** settings window: change some preferences */
    set(patch: unknown): void
    /** open the settings window (or bring it forward), optionally at one of its sections */
    openWindow(section?: string): void
    /** settings window: asked to show a section (opened again with one) */
    onSection(cb: (section: string) => void): () => void
    /** settings window: Windows' folder picker; null when cancelled */
    pickFolder(): Promise<string | null>
    /** 背景の画像: Windows' file picker; the picture copied into the profile (where the copy is), null when cancelled */
    pickBackground(): Promise<string | null>
    /** 設定の書き出し: Windows' save dialog, then `json` written there; the file's path, null when cancelled */
    exportFile(json: string): Promise<string | null>
    /** 設定の読み込み: Windows' open dialog; the file's text (at most 1 MB), null when cancelled. The caller checks it */
    importFile(): Promise<string | null>
  }
  pathsFromFiles(files: File[]): string[]
}

/**
 * unavailable = a development run or a build without a release feed (never checks); idle = not checked yet;
 * latest = checked, nothing newer; ready = downloaded, installs on quit.
 */
export type UpdateState =
  | { status: 'unavailable' | 'idle' | 'checking' | 'latest' }
  | { status: 'downloading'; version?: string; percent?: number }
  | { status: 'ready'; version: string }
  | { status: 'error'; message: string }
