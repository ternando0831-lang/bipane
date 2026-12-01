// What 7-Zip prints, read: its listings (`l -slt`) and its messages. Pure — no Electron, no worker — so the unit tests
// read the lines 7-Zip gave in the real runs (sevenzip.ts runs it).
import { t } from '@shared/i18n'

/** A run's output: its lines, and the exit code (0 fine, 1 warnings, 2 failed; absent when it threw) */
export interface RunText {
  out: string[]
  err: string[]
  rc?: number
}

export interface Item {
  path: string
  isDir: boolean
  size: number
  encrypted: boolean
  link: boolean
  packed?: number
  /** "2026-09-23 21:10:00" (local time, as 7-Zip prints it) → epoch ms */
  mtime?: number
  /** a 7z's solid block the item is in (items of one block are decoded one after another from its start) */
  block?: number
}

const modified = (s: string | undefined): number | undefined => {
  const m = s && /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s)
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : undefined
}

/** `7z l -slt`: one "Key = value" block per item after the "----------" line. */
export function parseList(out: string[]): Item[] {
  const items: Item[] = []
  const start = out.indexOf('----------')
  if (start < 0) return items
  let cur: Record<string, string> = {}
  const flush = (): void => {
    if (cur['Path'] === undefined) return
    const attr = cur['Attributes'] ?? ''
    // the POSIX mode after the Windows letters: "D drwxr-xr-x", "A -rw-r--r--", "lrwxrwxrwx" for a link
    const mode = /(?:^|\s)([-dlcbps][-rwxsStT]{9})/.exec(attr)?.[1] ?? ''
    items.push({
      path: cur['Path'],
      isDir: cur['Folder'] === '+' || /^D/.test(attr) || mode.startsWith('d'),
      size: Number(cur['Size']) || 0,
      encrypted: cur['Encrypted'] === '+',
      link: mode.startsWith('l') || !!cur['Symbolic Link'] || !!cur['Link'] || !!cur['Hard Link'],
      packed: cur['Packed Size'] ? Number(cur['Packed Size']) || 0 : undefined,
      mtime: modified(cur['Modified']),
      block: cur['Block'] ? Number(cur['Block']) : undefined
    })
    cur = {}
  }
  for (const line of out.slice(start + 1)) {
    if (!line.trim()) {
      flush()
      continue
    }
    const i = line.indexOf(' = ')
    if (i > 0) cur[line.slice(0, i)] = line.slice(i + 3)
  }
  flush()
  return items
}

/** A 7-Zip message with the worker's mount points (/a…/ = the archive's folder, /d/ = the destination) taken out. */
export const clean = (line: string): string => line.replace(/(^|[\s'"])\/(a[0-9a-f]*|d)\//g, '$1').trim()

/** 7-Zip does not recognise the file as an archive at all (rather than finding a damaged one). */
export function notAnArchive(r: RunText): boolean {
  return [...r.err, ...r.out].map(clean).some((l) => /^Open ERROR: Can ?not open the file as (\[[^\]]*\] )?archive/i.test(l) || /^Is not archive$/.test(l))
}

/**
 * Whether a run failed over the password: 'needed' — it asked for one (no terminal to type into: "Enter password:",
 * then an exception), 'wrong' — the one it was given does not open it. Only 7-Zip's own message lines count: the
 * archive's name and the item names are printed too, and "Wrong password.txt" is a name, not a message.
 */
export function passwordState(r: RunText): 'needed' | 'wrong' | null {
  const lines = [...r.err, ...r.out].map(clean)
  if (lines.some((l) => /^Enter password/.test(l))) return 'needed'
  // "ERROR: x.7z : Cannot open encrypted archive. Wrong password?" (the names are encrypted too),
  // "ERROR: Data Error in encrypted file. Wrong password? : a.txt" (7z, rar), "ERROR: Wrong password : a.txt" (zip)
  // (and "CRC Failed in encrypted file. Wrong password?": a stored item has no decoder to trip over, only its CRC)
  if (
    lines.some(
      (l) =>
        /^(Open )?ERROR: (.* : )?Can ?not open encrypted archive\b/i.test(l) ||
        /^ERROR: (?:(?:Data Error|CRC Failed|Headers Error|Unexpected end of data) in encrypted file\. )?Wrong password\b/.test(l)
    )
  )
    return 'wrong'
  return null
}

/**
 * The message 7-Zip gave for a failure, in words the user can act on. Only its own message lines count (anchored at
 * the start): the archive's name and the item names are printed too, and "encrypted-backup.rar" is not a password.
 */
export function failure(r: RunText): string {
  const lines = [...r.err, ...r.out].map(clean)
  const has = (re: RegExp): boolean => lines.some((l) => re.test(l))
  const pw = passwordState(r)
  if (pw === 'needed') return t('パスワードが必要です')
  if (pw === 'wrong') return t('パスワードが違います')
  if (notAnArchive(r)) return t('書庫として開けませんでした（壊れているか、対応していない形式です）')
  if (has(/^ERROR: (CRC Failed|Data Error|Unexpected end of data|Headers Error)\b/) || has(/^(Unexpected end of archive|There are data after the end of archive|Headers Error)$/))
    return t('書庫が壊れています')
  if (has(/No space left on device|ENOSPC/)) return t('ディスクの空き容量が足りません')
  const line = lines.find((l) => /^(Open |System )?ERROR:\s*\S/.test(l) && !namedTwice(l)) ?? r.err.map(clean).find((l) => l && !/^\d+$/.test(l))
  return line?.replace(/^(Open |System )?ERROR:\s*/, '') || t('7-Zip がエラーを返しました（{rc}）', { rc: r.rc ?? '?' })
}

const isSymlinkErr = (l: string): boolean => /^ERROR: Cannot create symbolic link\b/.test(l)
const isSummaryNoise = (l: string): boolean => /^(?:Sub items Errors|Archives with Errors|Warnings):\s*\d+$/.test(l)

/** The item a 7-Zip error names as not taken out whole ("CRC Failed : docs/a.txt"), without its "ERROR: "; else null. */
export function damagedItem(error: string): string | null {
  const m = /^(?:CRC Failed|Data Error|Unexpected end of data|Wrong password)[^:]* : (.+)$/.exec(error)
  return m ? m[1] : null
}

/**
 * True ONLY when stderr contains at least one refused-symlink error and every other non-empty line is another
 * refused-symlink error or 7-Zip summary count line. System ERROR, Open ERROR, worker crashes, or empty stderr never
 * qualify as harmless.
 */
export function onlyRefusedSymlinks(err: string[]): boolean {
  const lines = err.map(clean).filter(Boolean)
  return lines.some(isSymlinkErr) && lines.every((l) => isSymlinkErr(l) || isSummaryNoise(l))
}

/** True ONLY when every non-summary stderr line is either a refused-symlink error or a per-item damagedItem error. */
export function onlyDamagedOrSymlink(err: string[]): boolean {
  const lines = err.map(clean).filter(Boolean)
  const allowed = (l: string): boolean =>
    isSymlinkErr(l) || isSummaryNoise(l) || (/^ERROR:\s*\S/.test(l) && damagedItem(l.replace(/^ERROR:\s*/, '')) !== null)
  return lines.some((l) => !isSummaryNoise(l)) && lines.every(allowed)
}

/** "ERROR: name : name": 7-Zip naming an item twice and giving no reason. Compared as strings: the backreference
 *  /^ERROR: (.+) : \1$/ tried every split of the line (an item's name is the archive's to choose: 1 MB took ~8 s). */
function namedTwice(l: string): boolean {
  if (!l.startsWith('ERROR: ')) return false
  const s = l.slice(7)
  const n = (s.length - 3) / 2
  return Number.isInteger(n) && n >= 1 && s.slice(n, n + 3) === ' : ' && s.slice(0, n) === s.slice(n + 3)
}

/**
 * The items a 7z made of: "WARNING: errno=13 : Permission denied" and on the next line the item it was about
 * ("/i/0/photos/a.jpg" — the mount of the item picked, then its path in the archive): 7-Zip carried on without it.
 */
export function skippedInputs(err: string[]): Array<{ name: string; reason: string }> {
  const out: Array<{ name: string; reason: string }> = []
  for (let i = 0; i < err.length; i++) {
    const w = /^WARNING: (?:errno=\d+ : )?(.+)$/.exec(clean(err[i]))
    const next = err[i + 1] === undefined ? '' : clean(err[i + 1])
    if (w && /^\/i\/\d+\//.test(next)) out.push({ name: next.replace(/^\/i\/\d+\//, ''), reason: w[1] })
  }
  return out
}
