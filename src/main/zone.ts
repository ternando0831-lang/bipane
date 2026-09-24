// Mark of the Web: a file downloaded from the internet carries a Zone.Identifier stream (ZoneId=3). Explorer copies it
// onto what it extracts from such an archive, so SmartScreen asks before an .exe runs and Office opens documents in
// Protected View. Extraction here does the same — otherwise extracting a downloaded archive would wash the mark off.
import { promises as fs } from 'node:fs'

/** The archive's Zone.Identifier when it came from the internet or a restricted zone (3 / 4); null otherwise. */
export async function zoneOf(file: string): Promise<string | null> {
  try {
    const z = await fs.readFile(file + ':Zone.Identifier', 'utf8')
    return /^\s*ZoneId\s*=\s*[34]\s*$/m.test(z) ? z : null
  } catch {
    return null // no stream (a local file), or a file system without streams (FAT, network shares)
  }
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
