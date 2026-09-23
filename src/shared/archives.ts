// Which files ここに展開 offers for: zip (in-process, archive.ts) and what 7-Zip opens (sevenzip.ts).

/** Opened by 7-Zip. `.zip` is not in it. */
export const SEVEN_ZIP_EXTS = new Set([
  '.7z', '.rar', '.tar', '.gz', '.tgz', '.bz2', '.tbz', '.tbz2', '.xz', '.txz', '.zst', '.tzst', '.lzma', '.z', '.taz',
  '.cab', '.iso', '.lzh', '.lha', '.arj', '.wim', '.cpio', '.rpm', '.deb'
])

/** `ext`: lower-case with the dot, as Entry.ext has it */
export const isArchiveExt = (ext: string): boolean => ext === '.zip' || SEVEN_ZIP_EXTS.has(ext)

/** The folder name an archive extracts into: "photos.tar.gz" → "photos", "notes.7z" → "notes". */
export function archiveBase(name: string): string {
  const m = /^(.+?)(\.tar\.(gz|bz2|xz|zst|lzma|z)|\.[^.]+)$/i.exec(name)
  return m && m[1] ? m[1] : name
}
