import { createReadStream, createWriteStream, promises as fs, type WriteStream } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { app, WebContents } from 'electron'
import yazl from 'yazl'
import yauzl from 'yauzl'
import type { ArchiveEntry, ArchiveListing, OpProgress, ZipPart } from '@shared/types'
import { t } from '@shared/i18n'
import { safeName } from '@shared/archives'
import { normParts } from './archivetree'
import { describeError } from './listing'
import { partPath, registerJob, replaceFile } from './fsops'
import { markFromInternet, zoneOf } from './zone'

// zip is done in-process (yazl / yauzl) rather than with Windows' tar.exe: tar takes names through the ANSI code
// page, so a name outside it (an emoji, é on a Japanese system, Japanese on an English one) crashed it or failed.
// Names are written as UTF-8 with the zip's UTF-8 flag; big files and big archives use ZIP64 automatically.

/** Formats that are already compressed: stored as they are (deflating them only costs time). */
const STORE = new Set([
  '.zip', '.7z', '.rar', '.gz', '.bz2', '.xz', '.zst', '.cab', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.avif',
  '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv',
  '.docx', '.xlsx', '.pptx', '.epub', '.apk', '.jar'
])

type Send = (p: Partial<OpProgress>) => void
function sender(id: string, wc: WebContents): Send {
  return (p) => {
    if (!wc.isDestroyed()) wc.send('fs:progress', { id, done: 0, total: 0, current: '', finished: false, ...p })
  }
}

interface Item {
  abs: string
  /** path inside the archive, '/'-separated */
  rel: string
  isDir: boolean
  size: number
  mtime: Date
}

/** Everything under `sources`, parents before children. Links / junctions are not followed (noted instead). */
async function collect(sources: string[], state: { cancelled: boolean }, notes: string[]): Promise<Item[]> {
  const out: Item[] = []
  const walk = async (abs: string, rel: string): Promise<void> => {
    if (state.cancelled) return
    const st = await fs.lstat(abs)
    if (st.isSymbolicLink()) {
      notes.push(t('{name}: シンボリック リンク／ジャンクションは含めません', { name: rel }))
      return
    }
    if (st.isDirectory()) {
      out.push({ abs, rel, isDir: true, size: 0, mtime: st.mtime })
      for (const k of await fs.readdir(abs)) await walk(path.join(abs, k), `${rel}/${k}`)
    } else out.push({ abs, rel, isDir: false, size: st.size, mtime: st.mtime })
  }
  // items from different folders (search hits) may share a name: the second becomes "name (2)" — two entries of one
  // name make a zip that extracts only one of them
  const taken = new Set<string>()
  for (const s of sources) {
    const name = path.basename(s)
    const st = await fs.lstat(s).catch(() => null)
    const ext = st && !st.isDirectory() ? path.extname(name) : ''
    const stem = name.slice(0, name.length - ext.length)
    let top = name
    for (let i = 2; taken.has(top.toLowerCase()); i++) top = `${stem} (${i})${ext}`
    taken.add(top.toLowerCase())
    await walk(s, top)
  }
  return out
}

/** Create `out` from `sources`: each source keeps its own name at the top of the archive. */
export async function zipPaths(req: { id: string; sources: string[]; out: string }, wc: WebContents): Promise<void> {
  const send = sender(req.id, wc)
  const state = { cancelled: false }
  let abort: (() => void) | null = null
  const unregister = registerJob(
    req.id,
    () => {
      state.cancelled = true
      abort?.()
    },
    true
  )
  const notes: string[] = []
  let done = 0
  let total = 0
  // the name is taken before anything is counted: a second archive of the same items started meanwhile (the other
  // pane, a double click) picks the next free name instead of failing on this one and deleting it on its way out
  let outPath = req.out
  let created = false
  let out: WriteStream | null = null
  /** Drop the archive being made: its handle closed first (Windows keeps a file that is still open, and the handle
   *  would leak), then the file — only one this job made. */
  const discard = async (): Promise<void> => {
    const o = out
    if (o && !o.closed) await new Promise<void>((resolve) => (o.once('close', () => resolve()), o.destroy()))
    if (created) await fs.rm(outPath, { force: true }).catch(() => undefined)
  }
  try {
    const reserved = await reserveName(req.out)
    outPath = reserved.path
    created = true
    out = createWriteStream('', { fd: reserved.handle })
    const stream = out
    send({ current: t('項目を数えています…') })
    const items = await collect(req.sources, state, notes)
    total = items.length
    if (state.cancelled) {
      await discard()
      send({ finished: true, cancelled: true })
      return
    }
    const zip = new yazl.ZipFile()
    let lastSent = 0
    const tick = (name: string): void => {
      done++
      if (done - lastSent >= 8 || done === total) {
        lastSent = done
        send({ done, total, current: name })
      }
    }
    for (const it of items) {
      if (it.isDir) {
        zip.addEmptyDirectory(it.rel, { mtime: it.mtime })
        tick(it.rel)
        continue
      }
      const compress = !STORE.has(path.extname(it.abs).toLowerCase())
      // no `size`: yazl counts the bytes itself (and still switches to ZIP64 where needed) — a file that grew
      // after it was counted (a log being written) failed the whole archive with "unexpected number of bytes"
      zip.addReadStreamLazy(it.rel, { mtime: it.mtime, compress }, (cb) => {
        const rs = createReadStream(it.abs)
        rs.once('end', () => tick(it.rel))
        // a file that cannot be opened (in use, no permission, gone since it was counted): the archive fails, and
        // says which file. yazl listens on a stream only when it opened it itself: without this the error was an
        // uncaught exception and the job never ended
        rs.once('error', (err) => zip.emit('error', new Error(`${it.rel.replace(/\//g, '\\')}: ${describeError(err)}`)))
        cb(null, rs)
      })
    }
    zip.end()
    const finished = pipeline(zip.outputStream, stream)
    // (on, not once: a second failing file must still find a listener — an 'error' event with none throws)
    const failed = new Promise<never>((_, reject) => zip.on('error', reject))
    abort = () => {
      const err = new Error('cancelled')
      ;(zip.outputStream as unknown as { destroy(e: Error): void }).destroy(err)
      stream.destroy(err)
    }
    try {
      await Promise.race([finished, failed])
    } catch (err) {
      await discard()
      if (state.cancelled) send({ done, total, finished: true, cancelled: true })
      else send({ done, total, finished: true, error: describeError(err) })
      return
    }
    // where it went (another name when the asked one was taken meanwhile)
    send({ done: total, total, finished: true, errors: notes.length ? notes : undefined, results: [{ src: req.out, dest: outPath, overwrote: false, skipped: false }] })
  } catch (err) {
    await discard() // (counting failed, e.g. a folder that cannot be read)
    send({ done, total, finished: true, error: describeError(err) })
  } finally {
    unregister()
  }
}

/** Create `p` exclusively, or "name (2).zip", "name (3).zip"… when it exists by now. */
async function reserveName(p: string): Promise<{ path: string; handle: fs.FileHandle }> {
  const ext = path.extname(p)
  const stem = p.slice(0, p.length - ext.length)
  for (let i = 1; ; i++) {
    const cand = i === 1 ? p : `${stem} (${i})${ext}`
    try {
      return { path: cand, handle: await fs.open(cand, 'wx') }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || i >= 999) throw err
    }
  }
}

// ---- reading ----

const oemJapanese = (): boolean => (app.getSystemLocale?.() || app.getLocale()).toLowerCase().startsWith('ja')

/**
 * The entry's name. Zips without the UTF-8 flag carry names in whatever code page made them: try UTF-8 first
 * (many tools write it without saying so), then the code page Explorer would read them with — Shift_JIS on a
 * Japanese system (zips made by Explorer here), CP437 elsewhere.
 */
function entryName(e: yauzl.Entry): string {
  const raw = e.fileNameRaw
  if (e.generalPurposeBitFlag & 0x800 || e.extraFields.some((f) => f.id === 0x7075)) {
    return yauzl.getFileNameLowLevel(e.generalPurposeBitFlag, raw, e.extraFields, false)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/\\/g, '/')
  } catch {
    /* not UTF-8 */
  }
  if (oemJapanese()) {
    try {
      // decode first, then turn separators around: 0x5C inside a Shift_JIS character is not a backslash
      return new TextDecoder('shift_jis').decode(raw).replace(/\\/g, '/')
    } catch {
      /* fall through */
    }
  }
  return yauzl.getFileNameLowLevel(0, raw, [], false)
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** `s` without the characters of `chars` at its end. By hand: `/[. ]+$/` on an entry name (untrusted, up to 64 KB)
 *  retries from every character of a long run that does not end the name — quadratic, a second per entry. */
function trimEnd(s: string, chars: string): string {
  let end = s.length
  while (end > 0 && chars.includes(s[end - 1])) end--
  return s.slice(0, end)
}

/**
 * A safe relative Windows path for an entry name, or null to skip it. Leading "/" and drive letters are dropped,
 * ".." segments reject the entry (it would land outside the target), and characters Windows does not allow in
 * names become "_".
 */
function safeRelative(name: string): string | null {
  const parts = name
    .replace(/^[A-Za-z]:/, '')
    .split('/')
    .filter((p) => p && p !== '.')
  if (!parts.length || parts.some((p) => p === '..')) return null
  return parts
    .map((p) => {
      // eslint-disable-next-line no-control-regex
      let s = trimEnd(p.replace(/[<>:"|?*\x00-\x1f]/g, '_'), '. ')
      if (!s) s = '_'
      if (RESERVED.test(s)) s = '_' + s
      return s
    })
    .join('\\')
}

function openZip(zip: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) =>
    yauzl.open(zip, { lazyEntries: true, decodeStrings: false, autoClose: false }, (err, z) => (err ? reject(err) : resolve(z)))
  )
}
function nextEntry(z: yauzl.ZipFile): Promise<yauzl.Entry | null> {
  return new Promise((resolve, reject) => {
    const onEntry = (e: yauzl.Entry): void => {
      cleanup()
      resolve(e)
    }
    const onEnd = (): void => {
      cleanup()
      resolve(null)
    }
    const onError = (err: Error): void => {
      cleanup()
      reject(err)
    }
    const cleanup = (): void => {
      z.off('entry', onEntry)
      z.off('end', onEnd)
      z.off('error', onError)
    }
    z.once('entry', onEntry)
    z.once('end', onEnd)
    z.once('error', onError)
    z.readEntry()
  })
}
function entryStream(z: yauzl.ZipFile, e: yauzl.Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => z.openReadStream(e, (err, s) => (err ? reject(err) : resolve(s))))
}

/** The items of a zip (or a zip-based format: jar, apk, docx…) for the preview: the first `max`, and the totals. */
export async function zipEntries(zip: string, max: number, state: { cancelled: boolean }): Promise<ArchiveListing | null> {
  const z = await openZip(zip)
  try {
    const entries: ArchiveEntry[] = []
    let count = 0
    let totalSize = 0
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      if (state.cancelled) return null
      count++
      totalSize += e.uncompressedSize
      if (entries.length >= max) continue
      const name = entryName(e)
      entries.push({
        path: trimEnd(name, '/'),
        isDir: name.endsWith('/'),
        size: e.uncompressedSize,
        packed: e.compressedSize,
        mtime: e.getLastModDate().getTime(),
        encrypted: (e.generalPurposeBitFlag & 1) !== 0
      })
    }
    return { entries, count, totalSize, truncated: count > entries.length }
  } finally {
    z.close()
  }
}

const PART_IMAGE: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp', '.webp': 'image/webp', '.svg': 'image/svg+xml'
}
const PART_MAX = 16 * 1024 * 1024
const PARTS_TOTAL = 48 * 1024 * 1024

/** An entry's bytes, or null past `limit` (the entry lied about its size, or is simply too big to show). */
async function readEntry(s: NodeJS.ReadableStream, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of s as AsyncIterable<Buffer>) {
    n += c.length
    if (n > limit) {
      ;(s as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.()
      return null
    }
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

/**
 * Named parts of a zip-based document (word/document.xml, xl/sharedStrings.xml, the EPUB's cover…) for the preview.
 * Names match as OPC does, ignoring case. Pictures come back as data URLs, everything else as text; each part at most
 * `maxBytes` (16 MB) and 48 MB together — an entry whose data runs past its declared size stops there (yauzl checks).
 */
export async function readZipParts(zip: string, names: string[], maxBytes: number): Promise<Record<string, ZipPart>> {
  const want = new Map<string, string>() // lower-case → the name as asked for
  for (const n of names.slice(0, 400)) want.set(n.toLowerCase(), n)
  const limit = Math.max(1, Math.min(Number.isFinite(maxBytes) ? maxBytes : PART_MAX, PART_MAX))
  let budget = PARTS_TOTAL
  const out: Record<string, ZipPart> = {}
  const z = await openZip(zip)
  try {
    for (let e = await nextEntry(z); e && want.size; e = await nextEntry(z)) {
      const key = entryName(e).toLowerCase()
      const asked = want.get(key)
      if (asked === undefined) continue
      want.delete(key)
      if (e.uncompressedSize > limit || e.uncompressedSize > budget) {
        out[asked] = { tooBig: true }
        continue
      }
      let buf: Buffer | null
      try {
        buf = await readEntry(await entryStream(z, e), Math.min(limit, budget))
      } catch {
        out[asked] = { missing: true } // encrypted, or a broken entry
        continue
      }
      if (!buf) {
        out[asked] = { tooBig: true }
        continue
      }
      budget -= buf.length
      const mime = PART_IMAGE[path.extname(key)]
      if (mime) out[asked] = { dataUrl: `data:${mime};base64,${buf.toString('base64')}` }
      else if (buf[0] === 0xff && buf[1] === 0xfe) out[asked] = { text: buf.subarray(2).toString('utf16le') }
      else out[asked] = { text: new TextDecoder('utf-8').decode(buf) } // drops a UTF-8 BOM
    }
  } finally {
    z.close()
  }
  for (const n of want.values()) out[n] = { missing: true }
  return out
}

/** Names at the top of the archive and the number of entries (without extracting anything). */
export async function listZip(zip: string): Promise<{ names: string[]; count: number }> {
  const z = await openZip(zip)
  try {
    const top = new Set<string>()
    let count = 0
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      count++
      const rel = safeRelative(entryName(e))
      if (rel) top.add(rel.split('\\')[0])
    }
    return { names: [...top], count }
  } finally {
    z.close()
  }
}

const isSymlinkEntry = (e: yauzl.Entry): boolean => ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000

// ---- 書庫をフォルダーのように (archivefs.ts) ----

export interface ZipItem {
  /** as stored, '/'-separated */
  path: string
  isDir: boolean
  size: number
  packed: number
  mtime: number
  encrypted: boolean
  link: boolean
}

/** A zip's items, the first `max`, and how many there are; `needs7z`: one uses a compression method only 7-Zip reads
 *  (its items are taken out through 7-Zip then). Throws when yauzl cannot read it at all. */
export async function zipItems(zip: string, max: number): Promise<{ items: ZipItem[]; count: number; needs7z: boolean }> {
  const z = await openZip(zip)
  try {
    const items: ZipItem[] = []
    let count = 0
    let needs7z = false
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      count++
      if (items.length >= max) continue
      const name = entryName(e)
      const isDir = name.endsWith('/')
      if (!isDir && e.compressionMethod !== 0 && e.compressionMethod !== 8) needs7z = true
      items.push({
        path: name,
        isDir,
        size: e.uncompressedSize,
        packed: e.compressedSize,
        mtime: e.getLastModDate().getTime(),
        encrypted: e.isEncrypted(),
        link: isSymlinkEntry(e)
      })
    }
    return { items, count, needs7z }
  } finally {
    z.close()
  }
}

/**
 * Take the entries `want` accepts (by their parts, as normParts gives them) out of `zip` into `dest`, a folder of its
 * own: each part made Windows-safe, as the tree names it. Password-protected entries and links are left out with a
 * note. The files written; null when cancelled (what was written stays for the caller to remove with `dest`).
 */
export async function extractZipItems(
  zip: string,
  dest: string,
  want: (parts: string[]) => boolean,
  state: { cancelled: boolean; stop?: () => void },
  onEntry: (name: string) => void,
  notes: string[]
): Promise<string[] | null> {
  const z = await openZip(zip)
  const written: string[] = []
  const taken = new Set<string>()
  try {
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      if (state.cancelled) return null
      const name = entryName(e)
      const parts = normParts(name)
      if (!parts || !want(parts)) continue
      const target = path.join(dest, ...parts.map(safeName))
      if (name.endsWith('/')) {
        await fs.mkdir(target, { recursive: true }).catch((err: unknown) => notes.push(`${name}: ${describeError(err)}`))
        continue
      }
      onEntry(name)
      if (e.isEncrypted()) {
        notes.push(t('{name}: パスワード付きの項目は展開できません', { name }))
        continue
      }
      if (isSymlinkEntry(e)) {
        notes.push(t('{name}: シンボリック リンクは展開しません', { name }))
        continue
      }
      // (two names that are one on Windows: the first, as the tree shows it)
      if (taken.has(target.toLowerCase())) continue
      taken.add(target.toLowerCase())
      try {
        await fs.mkdir(path.dirname(target), { recursive: true })
        const rs = await entryStream(z, e)
        state.stop = () => (rs as unknown as { destroy?: (e: Error) => void }).destroy?.(new Error('cancelled'))
        await pipeline(rs, createWriteStream(target, { flags: 'wx' }))
        state.stop = undefined
        const when = e.getLastModDate()
        await fs.utimes(target, when, when).catch(() => undefined)
        written.push(target)
      } catch (err) {
        state.stop = undefined
        await fs.rm(target, { force: true }).catch(() => undefined)
        if (state.cancelled) return null
        notes.push(`${name}: ${describeError(err)}`)
      }
    }
    return state.cancelled ? null : written
  } finally {
    z.close()
  }
}

/**
 * The zip uses a compression method yauzl cannot read (only stored and deflate): Deflate64, BZip2, LZMA, PPMd… which
 * 7-Zip and WinZip write when asked to. Those go to the bundled 7-Zip rather than failing item by item.
 */
export async function zipNeeds7z(zip: string): Promise<boolean> {
  let z: yauzl.ZipFile
  try {
    z = await openZip(zip)
  } catch {
    return false // not readable by yauzl at all: unzip reports it
  }
  try {
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      if (!entryName(e).endsWith('/') && e.compressionMethod !== 0 && e.compressionMethod !== 8) return true
    }
    return false
  } catch {
    return false
  } finally {
    z.close()
  }
}

export async function unzip(req: { id: string; zip: string; destDir: string; overwrite: boolean }, wc: WebContents): Promise<void> {
  const send = sender(req.id, wc)
  const state = { cancelled: false }
  let current: NodeJS.ReadableStream | null = null
  const unregister = registerJob(
    req.id,
    () => {
      state.cancelled = true
      ;(current as unknown as { destroy?: (e: Error) => void } | null)?.destroy?.(new Error('cancelled'))
    },
    true
  )
  const notes: string[] = []
  let done = 0
  let total = 0
  let z: yauzl.ZipFile | null = null
  try {
    // a downloaded zip passes its mark on to what comes out of it, as Explorer's extraction does (zone.ts)
    const zone = await zoneOf(req.zip)
    z = await openZip(req.zip)
    total = z.entryCount
    const root = path.resolve(req.destDir)
    await fs.mkdir(root, { recursive: true })
    // what everything must start with: a drive's root already ends in "\" ("D:\" + "\" matched nothing)
    const inside = (root.endsWith(path.sep) ? root : root + path.sep).toLowerCase()
    /** lower-cased target → the entry name that went there (this run) */
    const written = new Map<string, string>()
    let lastSent = 0
    for (let e = await nextEntry(z); e && !state.cancelled; e = await nextEntry(z)) {
      const name = entryName(e)
      const rel = safeRelative(name)
      done++
      if (done - lastSent >= 8 || done === total) {
        lastSent = done
        send({ done, total, current: name })
      }
      if (!rel) {
        notes.push(t('{name}: 展開先の外を指しているため展開しません', { name }))
        continue
      }
      const target = path.join(root, rel)
      if (!target.toLowerCase().startsWith(inside)) {
        notes.push(t('{name}: 展開先の外を指しているため展開しません', { name }))
        continue
      }
      if (name.endsWith('/')) {
        // a file of that name in the way ("README" and "readme/x.txt"): this item fails, the rest carry on
        await fs.mkdir(target, { recursive: true }).catch(async (err: unknown) => notes.push(`${name}: ${describeError(err)}`))
        continue
      }
      if (e.isEncrypted()) {
        notes.push(t('{name}: パスワード付きの項目は展開できません', { name }))
        continue
      }
      if (isSymlinkEntry(e)) {
        notes.push(t('{name}: シンボリック リンクは展開しません', { name }))
        continue
      }
      // "Foo.txt" and "foo.txt" in one zip (made on Linux) are one name here: the first stays, the rest are named
      const key = target.toLowerCase()
      if (written.has(key)) {
        notes.push(t('{name}: 「{first}」と同じ名前になるため展開しません（Windows では大文字と小文字を区別しません）', { name, first: written.get(key)! }))
        continue
      }
      try {
        await fs.mkdir(path.dirname(target), { recursive: true })
      } catch (err) {
        notes.push(`${name}: ${describeError(err)}`)
        continue
      }
      let replacing = false
      try {
        await fs.lstat(target)
        if (!req.overwrite) continue // keep what is already there
        replacing = true
      } catch {
        /* free */
      }
      // replacing a file: write beside it and swap at the end, so a failure (an unsupported compression method, a
      // damaged entry, a cancel) leaves the file that was there as it was instead of deleting it
      const into = replacing ? partPath(target) : target
      try {
        const rs = await entryStream(z, e)
        current = rs
        await pipeline(rs, createWriteStream(into, { flags: 'wx' }))
        current = null
        await markFromInternet(zone, [into])
        const when = e.getLastModDate()
        await fs.utimes(into, when, when).catch(() => undefined)
        if (replacing) await replaceFile(into, target)
        written.set(key, name)
      } catch (err) {
        current = null
        await fs.rm(into, { force: true }).catch(() => undefined) // no half-written file (never the one it replaces)
        if (state.cancelled) break
        notes.push(`${name}: ${describeError(err)}`)
      }
    }
    if (state.cancelled) send({ done, total, finished: true, cancelled: true, errors: notes.length ? notes : undefined })
    else send({ done: total, total, finished: true, errors: notes.length ? notes : undefined })
  } catch (err) {
    send({ done, total, finished: true, error: describeError(err), errors: notes.length ? notes : undefined })
  } finally {
    z?.close()
    unregister()
  }
}
