// Passwords typed for archives. Kept in this process's memory only — never written anywhere, never logged, never sent
// back to a page — and only for a while: 15 minutes after it was last used, when the app quits, or at once when the
// archive is not the same file any more (its size or time changed: another archive under that name).
import { promises as fs } from 'node:fs'

/** 15 minutes, or shorter (高度な設定 → 書庫). A development run may set it in ms with EXPLOREME_PASSWORD_IDLE_MS
 *  (index.ts reads that only when unpackaged: an installed copy took it from the environment too, which let anything
 *  that set the user's environment keep their passwords for days — B4, 2026-10-09). */
let IDLE_MS = 15 * 60_000
export function setPasswordIdle(ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0 || ms === IDLE_MS) return
  IDLE_MS = ms
  // those kept now go by the new time too, counted from now
  for (const [k, p] of kept) {
    clearTimeout(p.timer)
    p.timer = setTimeout(() => kept.delete(k), IDLE_MS)
    p.timer.unref?.()
  }
}

interface Kept {
  password: string
  /** a zip's: the byte form of the password that opened it (UTF-8, or Shift_JIS for one typed outside ASCII) */
  bytes?: Uint8Array
  /** size|mtime of the archive when the password was checked */
  stamp: string
  timer: ReturnType<typeof setTimeout>
}

const kept = new Map<string, Kept>()
const key = (file: string): string => file.toLowerCase()

/** Keep `password` for `file` (checked against it by the caller); for a zip, with the byte form that opened it. */
export function keepPassword(file: string, stamp: string, password: string, bytes?: Uint8Array): void {
  forgetPassword(file)
  const k = key(file)
  const timer = setTimeout(() => kept.delete(k), IDLE_MS)
  timer.unref?.()
  kept.set(k, { password, stamp, timer, ...(bytes ? { bytes } : {}) })
}

/** What is kept for `file` as it is now (`stamp`) — and the idle time starts over; undefined when nothing is. */
function use(file: string, stamp: string): Kept | undefined {
  const k = key(file)
  const p = kept.get(k)
  if (!p) return undefined
  if (p.stamp !== stamp) {
    forgetPassword(file)
    return undefined
  }
  clearTimeout(p.timer)
  p.timer = setTimeout(() => kept.delete(k), IDLE_MS)
  p.timer.unref?.()
  return p
}

/** The password kept for `file` as it is now (`stamp`); undefined when there is none. */
export const passwordFor = (file: string, stamp: string): string | undefined => use(file, stamp)?.password

/** The byte form of the password that opened the zip `file`, when 解除 found it; undefined otherwise. */
export const passwordBytesFor = (file: string, stamp: string): Uint8Array | undefined => use(file, stamp)?.bytes

export function forgetPassword(file: string): void {
  const k = key(file)
  const p = kept.get(k)
  if (!p) return
  clearTimeout(p.timer)
  kept.delete(k)
}

/** On quit. */
export function forgetAllPasswords(): void {
  for (const p of kept.values()) clearTimeout(p.timer)
  kept.clear()
}

/** A line of a tool's output with the password in it masked (it should never be there: 7-Zip does not echo its
 *  arguments). A very short one would only match ordinary words by chance and garble the message: left alone. */
export function masked(line: string, password: string | undefined): string {
  return password && password.length >= 4 ? line.split(password).join('***') : line
}

/** What tells one archive file from another under the same name: its size and modification time. */
export async function stampOf(file: string): Promise<string> {
  const st = await fs.stat(file)
  return `${st.size}|${st.mtimeMs}`
}
