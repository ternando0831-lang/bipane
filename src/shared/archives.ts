// Which files ここに展開 offers for: zip (in-process, archive.ts) and what 7-Zip opens (sevenzip.ts).

/** Opened by 7-Zip. `.zip` is not in it. */
export const SEVEN_ZIP_EXTS = new Set([
  '.7z', '.rar', '.tar', '.gz', '.tgz', '.bz2', '.tbz', '.tbz2', '.xz', '.txz', '.zst', '.tzst', '.lzma', '.z', '.taz',
  '.cab', '.iso', '.lzh', '.lha', '.arj', '.wim', '.cpio', '.rpm', '.deb'
])

/** `ext`: lower-case with the dot, as Entry.ext has it */
export const isArchiveExt = (ext: string): boolean => ext === '.zip' || SEVEN_ZIP_EXTS.has(ext)

/** Single-stream wrappers: what 7-Zip lists for them is the one file inside ("x.tar" for "x.tar.gz") */
export const STREAM_EXTS = new Set(['.gz', '.tgz', '.bz2', '.tbz', '.tbz2', '.xz', '.txz', '.zst', '.tzst', '.lzma', '.z', '.taz'])

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * One name from an archive as Windows can hold it: characters it does not allow (and "\", which it would take as a
 * separator) become "_", trailing dots and spaces go, device names get a "_" in front. The same name always gives
 * the same answer; a valid name comes back unchanged.
 */
export function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let s = name.replace(/[<>:"|?*\\\x00-\x1f]/g, '_')
  // trailing dots and spaces, trimmed by hand: /[. ]+$/ retries from every dot of a long run that does not end the
  // name (an archive's entry name can be 64 KB of them) — quadratic
  let end = s.length
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === ' ')) end--
  s = s.slice(0, end)
  if (!s) s = '_'
  if (RESERVED.test(s)) s = '_' + s
  return s
}

/**
 * What a Mac leaves in the archives it makes, nothing a Windows user wants: the `__MACOSX` folder (resource forks and
 * attributes, as `._name` files), Finder's `.DS_Store`, and `._name` files beside the real ones (a tar made on a Mac).
 * `parts`: the item's path in the archive as parts. A folder named `._something` is not one of them.
 */
export function isMacJunk(parts: readonly string[], isDir: boolean): boolean {
  if (parts.some((p) => p === '__MACOSX')) return true
  if (isDir) return false
  const last = parts[parts.length - 1] ?? ''
  return last === '.DS_Store' || (last.startsWith('._') && last.length > 2)
}

/**
 * A name as it goes on the disk. A Mac writes names decomposed (NFD: か + ゛ for が): on Windows they look the same but
 * are other names — a search for が does not find them, and が.txt and が.txt can sit side by side. `nfc` puts them
 * back together (設定 → 操作 → Mac の付属ファイルを除く, on by default).
 */
export const diskName = (name: string, nfc: boolean): string => (nfc ? name.normalize('NFC') : name)

/**
 * Why an extraction must not go to `dest`, or false. A part "." or ".." (an archive named "...zip" asked for
 * "Downloads\.." — the folder above, always there, which 上書き then filled), or a last part ending in a dot or a space
 * (Windows drops those, so the folder would be another one than the one named). Relative paths are refused too.
 */
export function extractDestProblem(dest: string): boolean {
  if (!/^([A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(dest)) return true
  const parts = dest.split(/[\\/]+/).filter(Boolean)
  if (parts.some((p) => p === '.' || p === '..')) return true
  const last = parts[parts.length - 1] ?? ''
  return parts.length > 1 && /[. ]$/.test(last)
}

/** The folder name an archive extracts into: "photos.tar.gz" → "photos", "notes.7z" → "notes". As a name Windows holds
 *  (safeName): "...zip" gave "..", the folder above; "a..zip" gave "a.", which Windows reads as "a". */
export function archiveBase(name: string): string {
  const m = /^(.+?)(\.tar\.(gz|bz2|xz|zst|lzma|z)|\.[^.]+)$/i.exec(name)
  return safeName(m && m[1] ? m[1] : name)
}
