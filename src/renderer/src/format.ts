import type { Entry } from '@shared/types'
import { intlLocale, t } from '@shared/i18n'
import { TRASH_PATH } from '@shared/trash'
import { isMtpPath, mtpDeviceName, mtpDeviceRoot, mtpIsProtectedRoot, mtpParent, mtpVolumeOf, normalizeMtpPath, parseMtpPath } from '@shared/mtp'
import { typeKey } from '@shared/rows'

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  // step up when the rounded figure would read 1024 (1,048,064 B is "1.0 MB", not "1024 KB")
  while (i < units.length - 1 && (v >= 1024 || (v >= 10 ? Math.round(v) : Number(v.toFixed(1))) >= 1024)) {
    v /= 1024
    i++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

// Explorer's short form: 2026/09/23 6:09 (Japanese) / 9/23/2026 6:09 AM (English, en-US Explorer's own format).
// Built lazily on first use (not at module load) so it always sees the language the page ended up in.
let dateFmt: Intl.DateTimeFormat | null = null
function getDateFmt(): Intl.DateTimeFormat {
  if (!dateFmt) {
    dateFmt =
      intlLocale() === 'ja-JP'
        ? new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hour12: false })
        : new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
  }
  return dateFmt
}

// 設定 → 一覧の見た目 (main.ts applyListPrefs sets them)
const formatPrefs: { size: 'auto' | 'kb'; date: 'full' | 'relative' } = { size: 'auto', date: 'full' }
export function setFormatPrefs(p: { size: 'auto' | 'kb'; date: 'full' | 'relative' }): void {
  formatPrefs.size = p.size
  formatPrefs.date = p.date
}
/** A file's size as the サイズ column shows it: readable units, or Explorer's whole kilobytes ("2,458 KB",
 *  rounded up, so a 1-byte file is 1 KB). Totals (folders, the selection) always use readable units. */
export function formatFileSize(bytes: number): string {
  if (formatPrefs.size !== 'kb') return formatSize(bytes)
  return `${Math.ceil(bytes / 1024).toLocaleString(intlLocale())} KB`
}

let timeFmt: Intl.DateTimeFormat | null = null
export function formatDate(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  if (formatPrefs.date === 'relative') {
    // today / yesterday by the calendar (not "within 24 hours"), with the time; older ones keep the full date
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const day = new Date(d)
    day.setHours(0, 0, 0, 0)
    const ago = Math.round((today.getTime() - day.getTime()) / 86_400_000)
    if (ago === 0 || ago === 1) {
      timeFmt ??= new Intl.DateTimeFormat(intlLocale(), { hour: 'numeric', minute: '2-digit', hour12: intlLocale() !== 'ja-JP' })
      const time = timeFmt.format(d)
      return ago === 0 ? t('今日 {time}', { time }) : t('昨日 {time}', { time })
    }
  }
  // en-US puts a comma between date and time; English Explorer does not ("9/15/2026 11:23 PM")
  return getDateFmt().format(d).replace(', ', ' ')
}

/** Explorer's type names by @shared/rows typeKey (the extension Windows sees in the name, '' = none; FOLDER_TYPE),
 *  filled from each listing (`DirListing.types`). */
const typeNames = new Map<string, string>()
let typeNamesSeen = 0
export function rememberTypeNames(types: Record<string, string> | undefined): void {
  if (!types) return
  for (const [k, v] of Object.entries(types)) {
    if (typeNames.get(k) === v) continue
    typeNames.set(k, v)
    typeNamesSeen++
  }
}
/** Whether Windows' name for `key` is known here (a page that asks for the ones it lacks: the recycle bin's) */
export const typeNameKnown = (key: string): boolean => typeNames.has(key)
/** How many names have been learnt: a row drawn before one came is drawn again (its signature has this) */
export const typeNamesVersion = (): number => typeNamesSeen

export function typeLabel(e: Entry): string {
  if (e.isDir && e.isLink) return t('リンク')
  const key = typeKey(e.isDir, e.name)
  const known = typeNames.get(key)
  if (known) return known
  if (e.isDir) return t('ファイル フォルダー')
  // Windows not asked (no helper): a file without an extension is Explorer's 「ファイル」, and so is one whose name
  // ends in a dot ("x.": no extension for Windows either — not " ファイル")
  if (key.length <= 1) return t('ファイル')
  return t('{ext} ファイル', { ext: key.slice(1).toUpperCase() })
}

export const collator = new Intl.Collator(['ja', 'en'], { numeric: true, sensitivity: 'base' })

/** Sortable columns of the details view (also the column identifiers for the header). */
export type SortKey = 'name' | 'ext' | 'size' | 'mtime' | 'birthtime' | 'attrs' | 'taken' | 'dims' | 'duration'

/** 長さ as Explorer writes it: 00:03:25 (hours always there) */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`
}

/** `foldersFirst`: Explorer's way (folders on top whatever the sort); off mixes them (設定 → 一覧の見た目). */
export function sortEntries(entries: Entry[], key: SortKey, asc: boolean, foldersFirst = true): Entry[] {
  const dir = asc ? 1 : -1
  // 種類 by the type's name as the column shows it, then the extension (.txt and .log — both テキスト ドキュメント —
  // were apart, .jpg and .jpeg, .htm and .html too); one name per kind of item, worked out once. The extension is the
  // one Windows sees (typeKey), not `ext`: .env and x share an `ext` and are two types, a file named ".txt" is with
  // a.txt (xreview 2026-10-18). Per item once, not per comparison (100,000 items: 0.8 s against 0.6 s, measured)
  const types = new Map<string, string>()
  const kinds = new Map<Entry, { label: string; ext: string }>()
  const kindOf = (e: Entry): { label: string; ext: string } => {
    let kind = kinds.get(e)
    if (!kind) {
      const ext = typeKey(e.isDir, e.name)
      const k = (e.isDir ? (e.isLink ? 'l' : 'd') : 'f') + ext
      let label = types.get(k)
      if (label === undefined) types.set(k, (label = typeLabel(e)))
      kinds.set(e, (kind = { label, ext }))
    }
    return kind
  }
  const cmp = (a: Entry, b: Entry): number => {
    if (foldersFirst && a.isDir !== b.isDir) return a.isDir ? -1 : 1
    let r = 0
    switch (key) {
      case 'size':
        r = a.size - b.size
        break
      case 'mtime':
        r = a.mtime - b.mtime
        break
      case 'birthtime':
        r = a.birthtime - b.birthtime
        break
      case 'ext': {
        const ka = kindOf(a)
        const kb = kindOf(b)
        r = collator.compare(ka.label, kb.label) || collator.compare(ka.ext, kb.ext)
        break
      }
      case 'attrs':
        r = collator.compare(a.attrs, b.attrs)
        break
      case 'taken':
      case 'dims':
      case 'duration': {
        // not known yet, or none: after those that have one, whichever way the list runs (decided before the
        // direction is applied — sorting newest first put them all at the top). 寸法 by the pixels in all
        const val = (e: Entry): number => (key === 'taken' ? e.taken || 0 : key === 'dims' ? (e.w || 0) * (e.h || 0) : e.dur || 0)
        const at = val(a)
        const bt = val(b)
        if (!at !== !bt) return at ? -1 : 1
        r = at - bt
        break
      }
    }
    if (r === 0) r = collator.compare(a.name, b.name) * (key === 'name' ? 1 : dir)
    return r * dir
  }
  return [...entries].sort(cmp)
}

export function parentOf(p: string): string | null {
  if (isPagePath(p)) return null
  if (isMtpPath(p)) return mtpParent(p)
  const m = p.match(/^([A-Za-z]:\\)(.*)$/)
  if (!m) {
    // UNC: \\server\share\dir; a share's parent is its server (which lists the shares)
    const share = p.match(/^(\\\\[^\\]+)\\[^\\]+\\?$/)
    if (share) return share[1]
    const u = p.match(/^(\\\\[^\\]+\\[^\\]+\\)(.*)$/)
    if (!u || !u[2]) return null
    const parts = u[2].replace(/\\$/, '').split('\\')
    parts.pop()
    return u[1] + parts.join('\\')
  }
  if (!m[2]) return null
  const parts = m[2].replace(/\\$/, '').split('\\')
  parts.pop()
  return m[1] + parts.join('\\')
}

export function joinPath(dir: string, name: string): string {
  return dir.endsWith('\\') ? dir + name : dir + '\\' + name
}

export function normalizePath(p: string): string {
  if (isMtpPath(p)) return normalizeMtpPath(p)
  let s = p.trim().replace(/\//g, '\\').replace(/"/g, '')
  if (/^[A-Za-z]:$/.test(s)) s += '\\'
  // `C:\` keeps its backslash; `\\server\share\` and `\\server\` don't (so they compare equal to the bare forms)
  if (s.length > 3 && s.endsWith('\\') && !/^[A-Za-z]:\\$/.test(s)) s = s.slice(0, -1)
  return s
}

/** Virtual path of the start page (a tab whose "folder" is the dashboard). */
export const HOME_PATH = 'home:'
export function isHomePath(p: string): boolean {
  return p === HOME_PATH
}
/** Virtual path of the recycle bin page (0.16): its items from every drive, to put back or delete for good. */
export { TRASH_PATH }
export function isTrashPath(p: string): boolean {
  return p === TRASH_PATH
}
/**
 * A page of the app's own in a tab (the home page, the recycle bin) — no folder: nothing is listed, made, pasted or
 * dropped there, and it has no parent, size or properties.
 */
export function isPagePath(p: string): boolean {
  return isHomePath(p) || isTrashPath(p)
}

export function breadcrumbs(p: string): Array<{ label: string; path: string }> {
  const out: Array<{ label: string; path: string }> = []
  if (isHomePath(p)) return [{ label: t('ホーム'), path: HOME_PATH }]
  if (isTrashPath(p)) return [{ label: t('ごみ箱'), path: TRASH_PATH }]
  if (isMtpPath(p)) {
    const parsed = parseMtpPath(p)
    if (!parsed) return [{ label: p, path: p }]
    let cur = mtpDeviceRoot(parsed.deviceId)
    out.push({ label: mtpDeviceName(parsed.deviceId), path: cur })
    for (const part of parsed.segments) {
      cur = joinPath(cur, part)
      out.push({ label: part, path: cur })
    }
    return out
  }
  const m = p.match(/^([A-Za-z]:\\)(.*)$/)
  if (m) {
    out.push({ label: m[1].slice(0, 2), path: m[1] })
    let cur = m[1]
    for (const part of m[2].split('\\').filter(Boolean)) {
      cur = joinPath(cur, part)
      out.push({ label: part, path: cur })
    }
    return out
  }
  // UNC: the server (its share list), then the share and the folders below it
  const server = p.match(/^\\\\([^\\]+)\\?$/)
  if (server) return [{ label: '\\\\' + server[1], path: '\\\\' + server[1] }]
  const u = p.match(/^((\\\\[^\\]+)\\([^\\]+))\\?(.*)$/)
  if (u) {
    out.push({ label: u[2], path: u[2] }, { label: u[3], path: u[1] })
    let cur = u[1]
    for (const part of u[4].split('\\').filter(Boolean)) {
      cur = joinPath(cur, part)
      out.push({ label: part, path: cur })
    }
    return out
  }
  return [{ label: p, path: p }]
}

export function baseName(p: string): string {
  if (isHomePath(p)) return t('ホーム')
  if (isTrashPath(p)) return t('ごみ箱')
  if (isMtpPath(p)) {
    const parsed = parseMtpPath(p)
    if (!parsed) return p
    return parsed.segments.length ? parsed.segments[parsed.segments.length - 1] : mtpDeviceName(parsed.deviceId)
  }
  const s = p.replace(/\\$/, '')
  const i = s.lastIndexOf('\\')
  return i >= 0 ? s.slice(i + 1) || s : s
}

/** `c:` for a drive path, `\\server\share` for a network path, `mtp:\dev\storage` for MTP: what decides move vs. copy on a drag */
export function volumeOf(p: string): string {
  if (isMtpPath(p)) return mtpVolumeOf(p)
  const d = p.match(/^[A-Za-z]:/)
  if (d) return d[0].toLowerCase()
  const u = p.match(/^\\\\[^\\]+\\[^\\]+/)
  return u ? u[0].toLowerCase() : p.toLowerCase()
}
export function sameVolume(a: string, b: string): boolean {
  return volumeOf(a) === volumeOf(b)
}

export function isSamePath(a: string, b: string): boolean {
  return normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase()
}

/** Where each path went after some renames / moves: a function from an old path to its new one (unchanged when none
 *  of them touched it). */
export type PathMap = (p: string) => string

/**
 * Renames / moves as one mapping. A path goes through the pair that names it or the deepest folder above it, once:
 * so a rotation (01 → 02, 02 → 03, 03 → 04) or a swap (a ↔ b) sends every path where its own item ended up — applied
 * one pair after another, 01's path would follow 02's rename too, and so on down the chain.
 */
export function pathMapper(pairs: Array<{ from: string; to: string }>): PathMap {
  // looked up by the path itself and then each folder above it, deepest first: the pair that names it or the deepest
  // folder above it, in a few steps. Trying every pair on every path took seconds once both ran to thousands (5,000
  // items moved, with 20,000 labels and the search hits to follow them: R4)
  const byFrom = new Map<string, string>()
  for (const x of pairs) {
    const k = normalizePath(x.from).toLowerCase().replace(/\\+$/, '')
    if (k && !byFrom.has(k)) byFrom.set(k, x.to)
  }
  return (p) => {
    if (isPagePath(p) || !byFrom.size) return p
    const n = normalizePath(p)
    // the places counted in the path as it is, each folder lower-cased only to look it up: "İ" lower-cases to two
    // characters, and places counted in the lower-cased path cut the rest of it one off ("…\Trip\MG_0001.jpg": R5)
    const m = n.replace(/\\+$/, '')
    for (let at = m.length; at > 0; at = m.lastIndexOf('\\', at - 1)) {
      const to = byFrom.get(m.slice(0, at).toLowerCase())
      if (to !== undefined) return at === m.length ? to : joinPath(to, n.slice(at + 1))
    }
    return p
  }
}

/** True when `child` is `parent` itself or somewhere below it. */
/**
 * The one of `tops` (paths as `pathKey` makes them) that `p` is or is inside, by walking up its folders; null when
 * none. For many paths against many tops: `isInsideOf` against each top was paths × tops (4,000 labelled photos put
 * back out of the bin took 2 s: R5).
 */
export function topAmong(p: string, tops: ReadonlySet<string>): string | null {
  let q = pathKey(p)
  while (q) {
    if (tops.has(q)) return q
    const i = q.lastIndexOf('\\', q.endsWith('\\') ? q.length - 2 : q.length - 1)
    if (i < 0) return null
    // the folder above: "c:\a" → "c:\" (a root keeps its backslash, as normalizePath leaves it), "c:\a\b" → "c:\a"
    q = i === 2 && q[1] === ':' ? q.slice(0, 3) : q.slice(0, i)
  }
  return null
}
/** A path as topAmong compares it: normalizePath, lower case */
export const pathKey = (p: string): string => normalizePath(p).toLowerCase()

export function isInsideOf(child: string, parent: string): boolean {
  const c = normalizePath(child).toLowerCase()
  const p = normalizePath(parent).toLowerCase()
  if (c === p) return true
  const root = p.endsWith('\\') ? p : p + '\\'
  return c.startsWith(root)
}

/** A path in `folder`: directly in it, or (`deep`) anywhere below it. The folder itself is not in itself. */
export function underFolder(p: string, folder: string, deep: boolean): boolean {
  if (isSamePath(p, folder)) return false
  return deep ? isInsideOf(p, folder) : isSamePath(parentOf(p) ?? '', folder)
}

/** True when every path already lives directly in `dest` — the silent "nothing to do" case of transferProblem,
 *  broken out so callers can tell it apart from a real problem without comparing translated message text. */
export function isSameFolderTransfer(paths: string[], dest: string): boolean {
  return paths.every((p) => isSamePath(parentOf(p) ?? '', dest))
}

/**
 * Why a copy / move of `paths` into `dest` makes no sense, or null when it is fine.
 * Shared by list drops, sidebar drops and the tray so every entry point rejects the same cases.
 */
export function transferProblem(paths: string[], dest: string): string | null {
  if (!paths.length) return t('項目がありません')
  // a drive, a share or a portable device/storage root dropped in: cannot be copied/moved as a whole
  const root = paths.find((p) => /^[A-Za-z]:\\?$/.test(p) || /^\\\\[^\\]+(\\[^\\]+)?\\?$/.test(p) || mtpIsProtectedRoot(p))
  if (root) return t('ドライブやネットワークの共有そのものはコピー・移動できません: {name}', { name: baseName(root) || root })
  if (isMtpPath(dest)) {
    const parsed = parseMtpPath(dest)
    if (!parsed || parsed.segments.length === 0) return t('デバイスの直下にはコピーできません。内部ストレージなどを開いてください')
  }
  if (isSameFolderTransfer(paths, dest)) return t('同じフォルダーです')
  const self = paths.find((p) => isInsideOf(dest, p))
  if (self) return t('フォルダーを自分自身の中には入れられません: {name}', { name: baseName(self) })
  return null
}

/** Custom drag payload type for in-app MTP item drags (native OS CF_HDROP cannot hold virtual `mtp:\` paths). */
export const MTP_DRAG_TYPE = 'application/x-bipane-mtp'

export function hasDragPaths(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false
  return dt.types.includes('Files') || dt.types.includes(MTP_DRAG_TYPE)
}

export function readDragPaths(dt: DataTransfer | null | undefined, fromFiles: (files: File[]) => string[]): string[] {
  if (!dt) return []
  const raw = dt.getData(MTP_DRAG_TYPE)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string' && isMtpPath(x))
    } catch {
      /* ignore malformed drag payload */
    }
  }
  return fromFiles(Array.from(dt.files ?? []))
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** Windows file-name rules. Returns a Japanese reason, or null when the name is acceptable. */
export function validateName(name: string): string | null {
  if (!name) return t('名前を入力してください')
  if (name === '.' || name === '..') return t('その名前は使えません')
  const bad = name.match(/[\\/:*?"<>|]/)
  if (bad) return t('使えない文字が含まれています: {ch}', { ch: bad[0] })
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(name)) return t('制御文字は使えません')
  if (/[. ]$/.test(name)) return t('末尾のピリオドや空白は使えません')
  if (RESERVED_NAMES.test(name)) return t('{name} は Windows の予約名です', { name: name.split('.')[0].toUpperCase() })
  if (name.length > 255) return t('名前が長すぎます')
  return null
}

/** file:// URL for a Windows path (for <img>/<video> sources). */
export function fileUrl(p: string): string {
  return 'file:///' + encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F')
}

/** What the page can draw / play itself (the icon view's fallback when the helper is not running). */
export { IMAGE_EXTS as IMAGE_EXT, VIDEO_EXTS as VIDEO_EXT } from '@shared/formats'

/** A file name's extension as Entry.ext has it (".zip"; '' for none, and for a name that only starts with a dot). */
export function extOf(path: string): string {
  const name = baseName(path)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

/** A minimal Entry for things that are not from a listing (cards, tray, suggestions): enough for an icon. */
export function stubEntry(path: string, isDir: boolean, mtime = 0, ownIcon = false): Entry {
  const name = baseName(path)
  const ext = isDir ? '' : extOf(path)
  // ownIcon: a special folder / drive / pinned folder shows its own icon (Downloads' arrow, the drive, …):
  // the read-only bit is what makes icons.ts ask for the item's own icon instead of the generic folder
  return { name, path, isDir, isLink: false, hidden: false, system: false, size: 0, mtime, birthtime: 0, ext, attrs: '', attr: ownIcon ? 1 : 0, cloud: 0 }
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}
