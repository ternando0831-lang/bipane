import { createReadStream, createWriteStream, promises as fs, type ReadStream, type WriteStream } from 'node:fs'
import path from 'node:path'
import { pipeline as chainStreams, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'
import type { WebContents } from 'electron'
import yazl from 'yazl'
import yauzl from 'yauzl'
import type { ArchiveCreateRequest, ArchiveEntry, ArchiveListing, OpProgress, ZipPart } from '@shared/types'
import { t } from '@shared/i18n'
import { isMacJunk, safeName } from '@shared/archives'
import { itemParts } from './archivetree'
import { decoderLabel, oemCodePage } from './codepages'
import { describeError } from './listing'
import { partPath, registerJob, replaceFile } from './fsops'
import { forgetPassword, passwordBytesFor, passwordFor, stampOf } from './passwords'
import { archiveOptions, pack7z } from './sevenzip'
import { tarStream, type TarItem } from './tarwriter'
import {
  aesHeadLength,
  aesInfo,
  aesStream,
  BadPassword,
  crcCheck,
  Damaged,
  formsOpening,
  passwordCandidates,
  zipCryptoCheckByte,
  zipCryptoStream,
  type EntryHead
} from './zipcrypto'
import { markFromInternet, zoneOf } from './zone'
import { noteProgress } from './taskbar'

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
    const msg: OpProgress = { id, done: 0, total: 0, current: '', finished: false, ...p }
    noteProgress(msg) // (the taskbar button too)
    if (!wc.isDestroyed()) wc.send('fs:progress', msg)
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

/**
 * The name each source gets at the top of the archive: its own. Items from different folders (search hits, the tray)
 * may share one: the second becomes "name (2)" — two entries of one name make an archive that extracts only one.
 */
async function topNames(sources: string[]): Promise<Array<{ abs: string; top: string }>> {
  const taken = new Set<string>()
  const out: Array<{ abs: string; top: string }> = []
  for (const s of sources) {
    const name = path.basename(s)
    const st = await fs.lstat(s).catch(() => null)
    const ext = st && !st.isDirectory() ? path.extname(name) : ''
    const stem = name.slice(0, name.length - ext.length)
    let top = name
    for (let i = 2; taken.has(top.toLowerCase()); i++) top = `${stem} (${i})${ext}`
    taken.add(top.toLowerCase())
    out.push({ abs: s, top })
  }
  return out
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
  for (const { abs, top } of await topNames(sources)) await walk(abs, top)
  return out
}

/** zlib's level for 高速 / 標準 / 最高 (7z's -mx 1 / 5 / 9) */
const zlibLevel = (level: number | undefined): number => (level === undefined ? 6 : level <= 1 ? 1 : level >= 9 ? 9 : 6)

/** Make an archive of `sources` at `req.out` (the next free name when that one is taken): zip (yazl), tar and tar.gz
 *  (tarwriter.ts), 7z (7-Zip). Progress and the end on `fs:progress`, cancel via `fs.cancel`. */
export function createArchive(req: ArchiveCreateRequest, wc: WebContents): Promise<void> {
  if (req.format === '7z') return sevenZipPaths(req, wc)
  if (req.format === 'tar' || req.format === 'tgz') return tarPaths(req, wc)
  return zipPaths(req, wc)
}

/** Create `out` from `sources`: each source keeps its own name at the top of the archive. */
async function zipPaths(req: ArchiveCreateRequest, wc: WebContents): Promise<void> {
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
  /** the files being read into it: yazl leaves a stream it was handed open when the archive stops (中止, a write that
   *  failed) — the file's handle stayed until the app quit, and its folder could not be renamed or ejected (R4) */
  const reading = new Set<ReadStream>()
  /** Drop the archive being made: its handle closed first (Windows keeps a file that is still open, and the handle
   *  would leak), then the file — only one this job made. */
  const discard = async (): Promise<void> => {
    for (const rs of reading) rs.destroy()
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
    const level = zlibLevel(req.level)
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
      zip.addReadStreamLazy(it.rel, { mtime: it.mtime, compressionLevel: compress ? level : 0 }, (cb) => {
        const rs = createReadStream(it.abs)
        reading.add(rs)
        rs.once('close', () => reading.delete(rs))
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
    void finished.catch(() => undefined)
    // (on, not once: a second failing file must still find a listener — an 'error' event with none throws)
    const failed = new Promise<never>((_, reject) => zip.on('error', reject))
    void failed.catch(() => undefined)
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

/** Create `p` exclusively, or "name (2).zip", "name (3).zip"… when it exists by now. "x.tar.gz" goes "x (2).tar.gz". */
async function reserveName(p: string): Promise<{ path: string; handle: fs.FileHandle }> {
  const ext = /\.tar\.gz$/i.test(p) ? p.slice(-7) : path.extname(p)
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

/**
 * tar / tar.gz: the items one after another, each with a POSIX header that holds its name as UTF-8 (tarwriter.ts: 7-Zip's
 * tar has names Windows' own tar cannot read). A file that cannot be read fails the archive and says which, as zip does.
 */
async function tarPaths(req: ArchiveCreateRequest, wc: WebContents): Promise<void> {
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
  let outPath = req.out
  let created = false
  let out: WriteStream | null = null
  let done = 0
  let total = 0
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
    send({ current: t('項目を数えています…') })
    const items = await collect(req.sources, state, notes)
    if (state.cancelled) {
      await discard()
      send({ finished: true, cancelled: true })
      return
    }
    const files = items.filter((i) => !i.isDir)
    total = files.length
    let bytes = 0
    const bytesTotal = files.reduce((s, i) => s + i.size, 0)
    const abs = new Map<TarItem, string>()
    const list: TarItem[] = items.map((i) => {
      const x = { path: i.rel, isDir: i.isDir, size: i.size, mtime: i.mtime.getTime() }
      abs.set(x, i.abs)
      return x
    })
    let lastSent = 0
    let current = ''
    const gen = tarStream(list, {
      fresh: async (it) => {
        const st = await fs.stat(abs.get(it)!).catch(() => null)
        if (st) {
          it.size = st.size
          it.mtime = st.mtimeMs
        }
      },
      read: async function* (it) {
        done++
        current = it.path
        try {
          // one byte more than the header says: its coming means the file grew while it was read
          yield* createReadStream(abs.get(it)!, { start: 0, end: it.size }) as AsyncIterable<Buffer>
        } catch (err) {
          throw new Error(`${it.path.replace(/\//g, '\\')}: ${describeError(err)}`)
        }
      },
      changed: (it) => notes.push(t('{name}: 読んでいる間に変わったため、書庫の中のこのファイルは途中までか、読み始めたときの大きさまでです', { name: it.path.replace(/\//g, '\\') })),
      onBytes: (n) => {
        bytes += n
        const now = Date.now()
        if (now - lastSent >= 150) {
          lastSent = now
          send({ done, total, current, bytesDone: bytes, bytesTotal })
        }
      }
    })
    const source = Readable.from(gen)
    abort = () => source.destroy(new Error('cancelled'))
    try {
      if (req.format === 'tgz') await pipeline(source, zlib.createGzip({ level: zlibLevel(req.level) }), out)
      else await pipeline(source, out)
    } catch (err) {
      await discard()
      if (state.cancelled) send({ done, total, finished: true, cancelled: true })
      else send({ done, total, finished: true, error: err instanceof Error ? err.message : describeError(err) })
      return
    }
    send({ done: total, total, finished: true, errors: notes.length ? notes : undefined, results: [{ src: req.out, dest: outPath, overwrote: false, skipped: false }] })
  } catch (err) {
    await discard()
    send({ done, total, finished: true, error: describeError(err) })
  } finally {
    unregister()
  }
}

/**
 * 7z through 7-Zip (sevenzip.ts pack7z). The name is taken first (an empty file), then the archive made beside it
 * replaces that at the end. The password, if any, goes to 7-Zip with this job and is kept nowhere.
 */
async function sevenZipPaths(req: ArchiveCreateRequest, wc: WebContents): Promise<void> {
  const send = sender(req.id, wc)
  let job: ReturnType<typeof pack7z> | null = null
  let cancelled = false
  const unregister = registerJob(
    req.id,
    () => {
      cancelled = true
      job?.cancel()
    },
    true
  )
  let outPath: string | null = null
  const notes: string[] = []
  let done = 0
  let total = 0
  try {
    const reserved = await reserveName(req.out)
    outPath = reserved.path
    await reserved.handle.close()
    send({ current: t('項目を数えています…') })
    // links and junctions picked themselves are left out here; the ones inside folders, by the worker
    const inputs: Array<{ real: string; top: string }> = []
    for (const { abs, top } of await topNames(req.sources)) {
      const st = await fs.lstat(abs).catch(() => null)
      if (!st) notes.push(t('{name}: 見つかりません', { name: top }))
      else if (st.isSymbolicLink()) notes.push(t('{name}: シンボリック リンク／ジャンクションは含めません', { name: top }))
      else inputs.push({ real: abs, top })
    }
    if (cancelled || !inputs.length) {
      await fs.rm(outPath, { force: true }).catch(() => undefined)
      send(cancelled ? { finished: true, cancelled: true } : { finished: true, error: t('圧縮できる項目がありませんでした'), errors: notes.length ? notes : undefined })
      return
    }
    job = pack7z({ inputs, out: outPath, level: req.level ?? 5, password: req.password || undefined, encryptNames: req.encryptNames }, (p) => {
      done = p.done
      total = p.total
      send({ done: p.done, total: p.total, current: p.current, bytesDone: p.bytes, bytesTotal: p.totalBytes })
    })
    if (cancelled) job.cancel()
    const r = await job.result
    if ('notes' in r) {
      notes.push(...r.notes)
      send({ done: total, total, finished: true, errors: notes.length ? notes : undefined, results: [{ src: req.out, dest: outPath, overwrote: false, skipped: false }] })
      return
    }
    await fs.rm(outPath, { force: true }).catch(() => undefined)
    if ('cancelled' in r) send({ done, total, finished: true, cancelled: true })
    else send({ done, total, finished: true, error: r.error, errors: notes.length ? notes : undefined })
  } catch (err) {
    if (outPath) await fs.rm(outPath, { force: true }).catch(() => undefined)
    send({ done, total, finished: true, error: describeError(err) })
  } finally {
    unregister()
  }
}

// ---- reading ----

/** The system's code page for what is not Unicode is Japanese (codepages.ts: the system locale, not the formats). */
const oemJapanese = (): boolean => oemCodePage() === 932

/**
 * The entry's name. Zips without the UTF-8 flag carry names in whatever code page made them: try UTF-8 first
 * (many tools write it without saying so), then the code page Explorer would read them with — the system locale's OEM
 * code page: Shift_JIS on a Japanese system (zips made by Explorer and Japanese tools here), GBK, Big5, EUC-KR on
 * Chinese and Korean ones, CP437 elsewhere.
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
  const label = decoderLabel(oemCodePage())
  if (label) {
    try {
      // decode first, then turn separators around: 0x5C inside a Shift_JIS (or GBK, Big5) character is not a backslash
      return new TextDecoder(label).decode(raw).replace(/\\/g, '/')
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
 * names become "_". `nfc`: a Mac's decomposed names put together.
 */
function safeRelative(name: string, nfc = false): string | null {
  const parts = itemParts(name, nfc)
  if (!parts) return null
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

/** A plain (not encrypted) entry's contents, checked against its CRC at the end: yauzl does not check it, and a damaged
 *  zip was written out as garbage without a word — over a good file, extracting with 上書き (R4). */
async function checkedStream(z: yauzl.ZipFile, e: yauzl.Entry): Promise<NodeJS.ReadableStream> {
  return chain(await entryStream(z, e), [crcCheck(e.crc32, e.uncompressedSize)])
}

/** `src` through `stages`, as one stream (the last stage): one that fails — or is destroyed, by a 中止 — takes all the
 *  others with it. Piped by hand, destroying the last left yauzl's stream open, and with it the zip's handle (R4). */
function chain(src: NodeJS.ReadableStream, stages: NodeJS.ReadWriteStream[]): NodeJS.ReadableStream {
  const all = [src, ...stages] as unknown as NodeJS.ReadWriteStream[]
  // (the error reaches whoever reads the last stage; this callback only keeps it from being thrown)
  return chainStreams(all, () => undefined) as unknown as NodeJS.ReadableStream
}

// ---- password-protected entries (zipcrypto.ts decrypts: the names stay yauzl's and entryName's) ----

/** An encrypted entry this app cannot open itself: PKWARE's "strong encryption", or AES around a method other than
 *  stored / deflate. Such a zip goes to 7-Zip (its names may come out garbled: 7-Zip has no legacy code pages). */
function needs7zToDecrypt(e: yauzl.Entry): boolean {
  if (!e.isEncrypted()) return false
  if (e.generalPurposeBitFlag & 0x40) return true
  const aes = e.compressionMethod === 99 ? aesInfo(e.extraFields) : null
  const method = aes ? aes.method : e.compressionMethod
  return (e.compressionMethod === 99 && !aes) || (method !== 0 && method !== 8)
}

/** The method the entry's data really uses (AES says 99 and keeps the real one in its extra field). */
const realMethod = (e: yauzl.Entry): number => (e.compressionMethod === 99 ? (aesInfo(e.extraFields)?.method ?? 99) : e.compressionMethod)

/** The entry's raw (still encrypted, still compressed) bytes from `start` to `end` of its data. */
function rawStream(z: yauzl.ZipFile, e: yauzl.Entry, start?: number, end?: number): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) =>
    z.openReadStream(e, { decodeFileData: false, ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) }, (err, s) =>
      err ? reject(err) : resolve(s)
    )
  )
}
async function readAll(s: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of s as AsyncIterable<Buffer>) chunks.push(c)
  return Buffer.concat(chunks)
}

/** What stands in front of the entry's data, to try a password on; null when it is too short to hold that. */
async function entryHead(z: yauzl.ZipFile, e: yauzl.Entry): Promise<EntryHead | null> {
  const aes = e.compressionMethod === 99 ? aesInfo(e.extraFields) : null
  const n = aes ? aesHeadLength(aes.strength) : 12
  if (e.compressedSize < n) return null
  const head = await readAll(await rawStream(z, e, 0, n))
  return aes ? { head, aes: aes.strength } : { head, check: zipCryptoCheckByte(e.generalPurposeBitFlag, e.crc32, e.lastModFileTime) }
}

/** The byte form of the password that opens the entry, or null. Once 解除 found the form that opens the zip, that one
 *  alone is tried (passwords.ts keeps it): trying each form again per entry would let a wrong one through now and then. */
async function openingPassword(z: yauzl.ZipFile, e: yauzl.Entry, candidates: Uint8Array[]): Promise<Uint8Array | null> {
  const h = await entryHead(z, e)
  return h ? (formsOpening(candidates, [h])[0] ?? null) : null
}

/** zlib's own failure (a wrong password's garbage, or a damaged entry, being inflated). */
const zlibFailure = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && code.startsWith('Z_')
}


/**
 * An encrypted entry's contents: decrypted with `password` (ZipCrypto or WinZip AES), inflated, checked (the CRC, or
 * AES's authentication code). Rejects with BadPassword when the password does not open it; the stream fails with
 * Damaged when its contents do not check out.
 */
async function decryptedStream(z: yauzl.ZipFile, e: yauzl.Entry, password: Uint8Array): Promise<NodeJS.ReadableStream> {
  const aes = e.compressionMethod === 99 ? aesInfo(e.extraFields) : null
  const method = realMethod(e)
  const raw = await rawStream(z, e)
  const decrypt = aes ? aesStream(password, aes.strength, e.compressedSize) : zipCryptoStream(password, zipCryptoCheckByte(e.generalPurposeBitFlag, e.crc32, e.lastModFileTime))
  const stages: NodeJS.ReadWriteStream[] = [decrypt]
  if (method === 8) stages.push(zlib.createInflateRaw())
  // AE-2 keeps no CRC (it is 0): the authentication code is the check then (and the size, here)
  stages.push(crcCheck(!aes || aes.version === 1 ? e.crc32 : null, e.uncompressedSize))
  return chain(raw, stages)
}

/**
 * A zip's password check for 解除: the check values in front of up to 8 encrypted entries narrow down the password's byte
 * forms (UTF-8, and Shift_JIS for one outside ASCII on a Japanese system) — a wrong form gets past one ZipCrypto check
 * once in 256, rarely past several — then the smallest entry up to 16 MB is decrypted whole and checked. The byte form
 * that opens the zip (passwords.ts keeps it with the password), or false; null when nothing in it is encrypted, or only
 * what 7-Zip has to open.
 */
export async function checkZipPassword(zip: string, password: string): Promise<Uint8Array | false | null> {
  const z = await openZip(zip)
  try {
    const candidates = passwordCandidates(password, oemJapanese())
    const locked: yauzl.Entry[] = []
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      if (e.isEncrypted() && !entryName(e).endsWith('/') && !needs7zToDecrypt(e)) locked.push(e)
    }
    if (!locked.length) return null
    const heads: EntryHead[] = []
    for (const e of locked.slice(0, 8)) {
      const h = await entryHead(z, e)
      if (!h) return false
      heads.push(h)
    }
    const forms = formsOpening(candidates, heads)
    if (!forms.length) return false
    // (one with something in it: an empty entry — a .gitkeep — decrypts to nothing, and its CRC of 0 passed any form the
    // check value let through: R5)
    const small = locked
      .filter((e) => e.compressedSize <= 16 * 1024 * 1024)
      .sort((a, b) => Number(a.uncompressedSize === 0) - Number(b.uncompressedSize === 0) || a.compressedSize - b.compressedSize)[0]
    if (!small) return forms[0]
    for (const pw of forms) {
      try {
        for await (const _ of (await decryptedStream(z, small, pw)) as AsyncIterable<Buffer>) void _
        return pw
      } catch (err) {
        // (a wrong form's garbage fails at the check value, in inflate, or at the CRC)
        if (!(err instanceof BadPassword || err instanceof Damaged || zlibFailure(err))) throw err
      }
    }
    return false
  } finally {
    z.close()
  }
}

/** The password kept for `zip` as the byte forms to try: the one 解除 found to open it, else each form it may have been
 *  made with; null when none is kept. */
async function zipPassword(zip: string): Promise<Uint8Array[] | null> {
  try {
    const stamp = await stampOf(zip)
    const form = passwordBytesFor(zip, stamp)
    if (form) return [form]
    const pw = passwordFor(zip, stamp)
    return pw ? passwordCandidates(pw, oemJapanese()) : null
  } catch {
    return null
  }
}

/** Whether anything in the zip is encrypted (the central directory only: nothing is decrypted). */
async function zipHasEncrypted(zip: string): Promise<boolean> {
  const z = await openZip(zip)
  try {
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) if (e.isEncrypted() && !entryName(e).endsWith('/')) return true
    return false
  } finally {
    z.close()
  }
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

/** An entry only 7-Zip can take out: a compression method other than stored / deflate (AES's own 99 counts by the
 *  method inside it), or an encryption this app does not decrypt itself. */
const onlySevenZip = (e: yauzl.Entry): boolean => needs7zToDecrypt(e) || (realMethod(e) !== 0 && realMethod(e) !== 8)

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
      if (!isDir && onlySevenZip(e)) needs7z = true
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
 * Take the entries `want` accepts (by their parts, as archivetree's itemParts gives them) out of `zip` into `dest`, a
 * folder of its own: each part made Windows-safe, as the tree names it. Password-protected entries come out with the
 * password kept for the zip; without one (or with one that does not open them) they and links are left out with a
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
  const candidates = await zipPassword(zip)
  let wrong = false
  try {
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      if (state.cancelled) return null
      const name = entryName(e)
      const parts = itemParts(name, archiveOptions.mac)
      if (!parts || !want(parts)) continue
      const target = path.join(dest, ...parts.map(safeName))
      if (name.endsWith('/')) {
        await fs.mkdir(target, { recursive: true }).catch((err: unknown) => notes.push(`${name}: ${describeError(err)}`))
        continue
      }
      onEntry(name)
      let pw: Uint8Array | null = null
      if (e.isEncrypted()) {
        pw = candidates && !wrong ? await openingPassword(z, e, candidates) : null
        if (!pw) {
          if (candidates) wrong = true
          notes.push(candidates ? t('{name}: パスワードが違います', { name }) : t('{name}: パスワード付きの項目は展開できません', { name }))
          continue
        }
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
        const rs = pw ? await decryptedStream(z, e, pw) : await checkedStream(z, e)
        state.stop = () => (rs as unknown as { destroy?: (e: Error) => void }).destroy?.(new Error('cancelled'))
        await pipeline(rs, createWriteStream(target, { flags: 'wx' }))
        state.stop = undefined
        const when = e.getLastModDate()
        await fs.utimes(target, when, when).catch(() => undefined)
        written.push(target)
      } catch (err) {
        state.stop = undefined
        // (never one that was not written here: 'wx' found it there)
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(target, { force: true }).catch(() => undefined)
        if (state.cancelled) return null
        notes.push(`${name}: ${zipError(err, e.isEncrypted())}`)
      }
    }
    if (wrong) forgetPassword(zip)
    return state.cancelled ? null : written
  } finally {
    z.close()
  }
}

/** Why an entry did not come out, in words: a password that does not open it or contents that do not check out come
 *  from zipcrypto.ts, a failed inflate from zlib (a wrong password's garbage, or damage: `encrypted` tells which may
 *  be), the rest from the disk. */
function zipError(err: unknown, encrypted: boolean): string {
  if (err instanceof BadPassword) return t('パスワードが違います')
  // (a plain entry's CRC that does not match: no password involved)
  if (err instanceof Damaged && !encrypted) return t('中身が壊れています（元の書庫が壊れている可能性があります）')
  if (err instanceof Damaged || (encrypted && zlibFailure(err))) return t('パスワードが違うか、中身が壊れています')
  if (zlibFailure(err)) return t('書庫が壊れています')
  return describeError(err)
}

/**
 * The zip uses a compression method yauzl cannot read (only stored and deflate): Deflate64, BZip2, LZMA, PPMd… which
 * 7-Zip and WinZip write when asked to. Those go to the bundled 7-Zip rather than failing item by item.
 */
export async function zipNeeds7z(zip: string): Promise<boolean> {
  // yauzl's own refusals (PKWARE's strong encryption, which it throws on before the entry is handed over; a header it
  // does not take) go to 7-Zip, as opening one as a folder does — they failed with yauzl's words (R5). The disk's
  // (no such file, no access: a code) stay with unzip, which says so
  const toSevenZip = (err: unknown): boolean => !(err as NodeJS.ErrnoException | null)?.code
  let z: yauzl.ZipFile
  try {
    z = await openZip(zip)
  } catch (err) {
    return toSevenZip(err)
  }
  try {
    for (let e = await nextEntry(z); e; e = await nextEntry(z)) {
      if (!entryName(e).endsWith('/') && onlySevenZip(e)) return true
    }
    return false
  } catch (err) {
    return toSevenZip(err)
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
  let wrong = false
  let junk = 0
  try {
    // password-protected entries need the password kept for the zip: without one nothing is written — not even the
    // folder (the page asks, then starts over; a folder made now would stand in the way as "already there")
    const candidates = await zipPassword(req.zip)
    if (!candidates && (await zipHasEncrypted(req.zip))) {
      send({ finished: true, needPassword: req.zip })
      return
    }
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
    const mac = archiveOptions.mac
    for (let e = await nextEntry(z); e && !state.cancelled; e = await nextEntry(z)) {
      const name = entryName(e)
      const rel = safeRelative(name, mac)
      done++
      if (done - lastSent >= 8 || done === total) {
        lastSent = done
        send({ done, total, current: name })
      }
      if (!rel) {
        notes.push(t('{name}: 展開先の外を指しているため展開しません', { name }))
        continue
      }
      // what a Mac leaves (__MACOSX, .DS_Store, ._name): left out, counted
      if (mac && isMacJunk(rel.split('\\'), name.endsWith('/'))) {
        if (!name.endsWith('/')) junk++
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
      let pw: Uint8Array | null = null
      if (e.isEncrypted()) {
        pw = candidates && !wrong ? await openingPassword(z, e, candidates) : null
        if (!pw) {
          // (one entry the password does not open: the rest are not tried with it — a zip has one password)
          if (candidates) wrong = true
          notes.push(candidates ? t('{name}: パスワードが違います', { name }) : t('{name}: パスワード付きの項目は展開できません', { name }))
          continue
        }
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
        const rs = pw ? await decryptedStream(z, e, pw) : await checkedStream(z, e)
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
        // no half-written file (never the one it replaces) — nor one that was not this job's: a second extraction into
        // the same new folder made it first ('wx' said EEXIST), and removing it lost hundreds of files (R4)
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(into, { force: true }).catch(() => undefined)
        if (state.cancelled) break
        notes.push(`${name}: ${zipError(err, e.isEncrypted())}`)
      }
    }
    // the password kept did not open everything: forgotten, so the next try asks again
    if (wrong) forgetPassword(req.zip)
    const macJunk = junk ? { macJunk: junk } : {}
    if (state.cancelled) send({ done, total, finished: true, cancelled: true, errors: notes.length ? notes : undefined })
    else send({ done: total, total, finished: true, errors: notes.length ? notes : undefined, ...macJunk })
  } catch (err) {
    send({ done, total, finished: true, error: describeError(err), errors: notes.length ? notes : undefined })
  } finally {
    z?.close()
    unregister()
  }
}
