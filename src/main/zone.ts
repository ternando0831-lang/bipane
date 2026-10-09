// Mark of the Web: a file downloaded from the internet carries a Zone.Identifier stream (ZoneId=3). Explorer copies it
// onto what it extracts from such an archive, so SmartScreen asks before an .exe runs and Office opens documents in
// Protected View. Extraction here does the same — otherwise extracting a downloaded archive would wash the mark off.
import { promises as fs } from 'node:fs'

/** A real Zone.Identifier is a few hundred bytes; this much is read of one (the stream is the archive's to say). */
const ZONE_MAX = 64 * 1024

/**
 * The zone a Zone.Identifier's text names when it is the internet's or a restricted one (3 / 4); null otherwise.
 * Line by line: one regex over the whole text (/^\s*ZoneId\s*=\s*[34]\s*$/m) went back over all the line breaks
 * after each line's start — 80 KB of them took 2.5 s, on the main process. Windows reads the key in any case.
 */
export function internetZone(text: string): 3 | 4 | null {
  for (const line of text.split('\n')) {
    const m = /^ZoneId\s*=\s*([34])$/i.exec(line.trim())
    if (m) return m[1] === '3' ? 3 : 4
  }
  return null
}

/** The archive's Zone.Identifier when it came from the internet or a restricted zone (3 / 4); null otherwise. A stream
 *  bigger than a real one is not copied as it is onto every file extracted: they get the zone alone. */
export async function zoneOf(file: string): Promise<string | null> {
  let h: fs.FileHandle | null = null
  try {
    h = await fs.open(file + ':Zone.Identifier', 'r')
    const buf = Buffer.alloc(ZONE_MAX + 1)
    const { bytesRead } = await h.read(buf, 0, buf.length, 0)
    const z = buf.subarray(0, Math.min(bytesRead, ZONE_MAX)).toString('utf8')
    const zone = internetZone(z)
    if (!zone) return null
    return bytesRead > ZONE_MAX ? `[ZoneTransfer]\r\nZoneId=${zone}\r\n` : z
  } catch {
    return null // no stream (a local file), or a file system without streams (FAT, network shares)
  } finally {
    await h?.close().catch(() => undefined)
  }
}

/**
 * ブロックの解除 (F5, 0.14): the mark taken off these files, as the checkbox in Explorer's properties does — the
 * stream deleted, the file's modified time and read-only attribute as they were. How many had one (and lost it).
 */
export async function unblockFiles(files: string[]): Promise<{ unblocked: number; failed: number }> {
  let unblocked = 0
  let failed = 0
  for (const f of files) {
    let st
    try {
      st = await fs.stat(f)
      if (!st.isFile()) continue
      await fs.access(f + ':Zone.Identifier')
    } catch {
      continue // gone, a folder, or no mark
    }
    const readOnly = !(st.mode & 0o200)
    try {
      if (readOnly) await fs.chmod(f, 0o666)
      try {
        await fs.unlink(f + ':Zone.Identifier')
        await fs.utimes(f, st.atime, st.mtime)
        unblocked++
      } finally {
        if (readOnly) await fs.chmod(f, 0o444).catch(() => undefined)
      }
    } catch {
      failed++
    }
  }
  return { unblocked, failed }
}

/**
 * Give each existing file (not folder) the mark. Writing a stream of a missing path would create the file: check.
 * Writing it also moves the file's modified time to now: put back the one the archive gave it.
 * A read-only file refuses a new stream (EPERM), and an archive can mark any entry read-only (7-Zip applies a tar's
 * 0444): lift the attribute for the write and put it back, or that entry would come out without the mark — the
 * way around SmartScreen Explorer itself once had (CVE-2022-41049).
 */
export async function markFromInternet(zone: string | null, files: string[]): Promise<void> {
  if (!zone) return
  for (const f of files) {
    try {
      const st = await fs.stat(f)
      if (!st.isFile()) continue
      const readOnly = !(st.mode & 0o200)
      if (readOnly) await fs.chmod(f, 0o666)
      try {
        await fs.writeFile(f + ':Zone.Identifier', zone)
        await fs.utimes(f, st.atime, st.mtime)
      } finally {
        if (readOnly) await fs.chmod(f, 0o444).catch(() => undefined)
      }
    } catch {
      /* gone, or a destination without streams */
    }
  }
}
