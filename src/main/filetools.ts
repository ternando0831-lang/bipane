// Small file routines of the copy / move (fsops.ts) that need nothing but Node: tested without Electron.
import { promises as fs, type Dirent } from 'node:fs'
import path from 'node:path'

const CHUNK = 1 << 20

async function readFull(fh: fs.FileHandle, buf: Buffer, want: number, pos: number): Promise<number> {
  let got = 0
  while (got < want) {
    const { bytesRead } = await fh.read(buf, got, want - got, pos + got)
    if (!bytesRead) break
    got += bytesRead
  }
  return got
}

/**
 * Whether two files hold the same bytes, read side by side a chunk at a time — through Windows' cache: the helper reads
 * a copy past it (VerifyOp.cs), this is what is left when the helper is not running. `onProgress` gets the bytes
 * compared so far; `stopped()` true ends it (rejects with ECANCELED).
 */
export async function sameBytes(a: string, b: string, onProgress?: (done: number) => void, stopped?: () => boolean): Promise<boolean> {
  const fa = await fs.open(a, 'r')
  try {
    const fb = await fs.open(b, 'r')
    try {
      const [sa, sb] = await Promise.all([fa.stat(), fb.stat()])
      if (sa.size !== sb.size) return false
      const ba = Buffer.allocUnsafe(CHUNK)
      const bb = Buffer.allocUnsafe(CHUNK)
      let pos = 0
      while (pos < sa.size) {
        if (stopped?.()) throw Object.assign(new Error('cancelled'), { code: 'ECANCELED' })
        const want = Math.min(CHUNK, sa.size - pos)
        const [ra, rb] = await Promise.all([readFull(fa, ba, want, pos), readFull(fb, bb, want, pos)])
        if (ra !== rb || !ba.subarray(0, ra).equals(bb.subarray(0, rb))) return false
        if (!ra) break // both shrank the same way meanwhile
        pos += ra
        onProgress?.(pos)
      }
      return true
    } finally {
      await fb.close().catch(() => undefined)
    }
  } finally {
    await fa.close().catch(() => undefined)
  }
}

/**
 * Remove the empty folders in `dir`, and `dir` itself once it is empty: what a move leaves behind of a folder when a
 * retry has taken the rest of it. A folder with anything in it stays, and links are never followed (a junction inside
 * counts as content).
 */
export async function removeEmptyFolders(dir: string): Promise<void> {
  let kids: Dirent[]
  try {
    const st = await fs.lstat(dir)
    if (!st.isDirectory()) return
    kids = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const k of kids) if (k.isDirectory()) await removeEmptyFolders(path.join(dir, k.name))
  await fs.rmdir(dir).catch(() => undefined) // (refused while anything is left)
}
