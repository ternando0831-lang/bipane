// Small file routines of the copy / move (fsops.ts) that need nothing but Node: tested without Electron.
import { promises as fs, type Dirent, type Stats } from 'node:fs'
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

async function there(p: string): Promise<boolean> {
  try {
    await fs.lstat(p)
    return true
  } catch {
    return false
  }
}

/**
 * 書庫のスマート展開: an archive extracted into `folder` (a new folder named after it) put one item there — "photos.zip"
 * holding "photos\…", "report.pdf.zip" holding report.pdf — so that item comes up into `folder`'s parent instead of
 * sitting in a folder of its own (photos\photos\…). Nothing is replaced: with an item of its name in the parent
 * already, it stays inside. Every item counts, hidden and system ones too (a folder that only looked empty is never
 * removed: `rmdir` takes nothing with it). Returns where the item is now — or `folder`, unchanged. `around`: lets go
 * of the folder watches meanwhile (fsops.ts `releaseWatches`).
 */
export async function liftSingle(
  folder: string,
  around: <T>(paths: string[], fn: () => Promise<T>) => Promise<T> = (_p, fn) => fn()
): Promise<{ path: string; isDir: boolean }> {
  const stay = { path: folder, isDir: true }
  const parent = path.dirname(folder)
  if (parent === folder) return stay
  let names: string[]
  try {
    names = await fs.readdir(folder)
  } catch {
    return stay
  }
  if (names.length !== 1) return stay
  const name = names[0]
  const inner = path.join(folder, name)
  const target = path.join(parent, name)
  let st: Stats
  try {
    st = await fs.lstat(inner)
  } catch {
    return stay
  }
  if (st.isSymbolicLink()) return stay
  const isDir = st.isDirectory()
  return around([folder], async () => {
    if (target.toLowerCase() === folder.toLowerCase()) {
      // photos\photos: the outer folder steps aside first, then gives its item up and goes
      let aside = ''
      for (let n = 1; n < 100 && !aside; n++) {
        const p = path.join(parent, `${name}.~unpack${n}`)
        if (!(await there(p))) aside = p
      }
      if (!aside) return stay
      try {
        await fs.rename(folder, aside)
      } catch {
        return stay
      }
      try {
        await fs.rename(path.join(aside, name), target)
      } catch {
        await fs.rename(aside, folder).catch(() => undefined)
        return stay
      }
      await fs.rmdir(aside).catch(() => undefined)
      return { path: target, isDir }
    }
    if (await there(target)) return stay
    try {
      await fs.rename(inner, target)
    } catch {
      return stay
    }
    await fs.rmdir(folder).catch(() => undefined)
    return { path: target, isDir }
  })
}
