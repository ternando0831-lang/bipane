import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'
import yauzl from 'yauzl'
import { randomBytes } from 'node:crypto'
import {
  aesInfo,
  aesOpens,
  aesStream,
  BadPassword,
  crcCheck,
  Damaged,
  formsOpening,
  headOpens,
  passwordCandidates,
  ZipCryptoKeys,
  zipCryptoCheckByte,
  zipCryptoOpens,
  zipCryptoStream,
  type EntryHead
} from '../src/main/zipcrypto'
import { paxRecord, tarHeaders, tarStream, type TarItem } from '../src/main/tarwriter'
import { failure, parseList, passwordState, skippedInputs } from '../src/main/sevenzip-text'
import { build, find, itemParts, type RawItem } from '../src/main/archivetree'
import { masked } from '../src/main/passwords'
import { diskName, isMacJunk } from '@shared/archives'
import { parseJournal, readEntry } from '../src/renderer/src/journal'
import type { UndoEntry } from '../src/renderer/src/undo'
import { aes128, aes256, zcDeflate, zcStore } from './fixtures/encrypted-zips'

const PW = new TextEncoder().encode('pass1234')
const A_TXT = 'PPAP の本文です。\n'.repeat(120)
const B_BIN = Buffer.from([0, 1, 2, 3, 250, 251, 252, 253, 254, 255])

/** The entries of a zip in memory, each with its raw (still encrypted) data. */
async function rawEntries(b64: string): Promise<Array<{ e: yauzl.Entry; raw: Buffer }>> {
  const z = await new Promise<yauzl.ZipFile>((res, rej) => yauzl.fromBuffer(Buffer.from(b64, 'base64'), { lazyEntries: true }, (err, zf) => (err ? rej(err) : res(zf))))
  const out: Array<{ e: yauzl.Entry; raw: Buffer }> = []
  await new Promise<void>((resolve, reject) => {
    z.on('entry', (e: yauzl.Entry) => {
      z.openReadStream(e, { decodeFileData: false }, (err, s) => {
        if (err) return reject(err)
        const chunks: Buffer[] = []
        s.on('data', (c: Buffer) => chunks.push(c))
        s.on('end', () => {
          out.push({ e, raw: Buffer.concat(chunks) })
          z.readEntry()
        })
      })
    })
    z.on('end', () => resolve())
    z.on('error', reject)
    z.readEntry()
  })
  return out
}

/** `raw` through the decrypter and (for deflate) inflate, `step` bytes at a time. */
async function decode(raw: Buffer, decrypt: NodeJS.ReadWriteStream, method: number, step = 64 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []
  const parts: Buffer[] = []
  for (let i = 0; i < raw.length; i += step) parts.push(raw.subarray(i, i + step))
  const sink = new Writable({
    write(c: Buffer, _e, cb) {
      chunks.push(c)
      cb()
    }
  })
  if (method === 8) await pipeline(Readable.from(parts), decrypt, zlib.createInflateRaw(), sink)
  else await pipeline(Readable.from(parts), decrypt, sink)
  return Buffer.concat(chunks)
}

test('ZipCrypto: 7-Zip made zips (deflate and stored) decrypt to their contents, the CRC matches', async () => {
  for (const zip of [zcDeflate, zcStore]) {
    for (const { e, raw } of await rawEntries(zip)) {
      assert.ok(e.isEncrypted())
      const check = zipCryptoCheckByte(e.generalPurposeBitFlag, e.crc32, e.lastModFileTime)
      assert.ok(zipCryptoOpens(PW, raw.subarray(0, 12), check))
      for (const step of [64 * 1024, 1, 7]) {
        const plain = await decode(raw, zipCryptoStream(PW, check), e.compressionMethod, step)
        assert.deepEqual(plain, e.fileName === 'a.txt' ? Buffer.from(A_TXT) : B_BIN, `${e.fileName}, ${step} bytes at a time`)
        assert.equal(zlib.crc32(plain), e.crc32)
      }
    }
  }
})

test('ZipCrypto: a wrong password fails at the check byte', async () => {
  const [{ e, raw }] = await rawEntries(zcDeflate)
  const check = zipCryptoCheckByte(e.generalPurposeBitFlag, e.crc32, e.lastModFileTime)
  const wrong = new TextEncoder().encode('pass1235')
  assert.equal(zipCryptoOpens(wrong, raw.subarray(0, 12), check), false)
  await assert.rejects(decode(raw, zipCryptoStream(wrong, check), 8), BadPassword)
  // too short to hold the header: damaged, not a wrong password
  await assert.rejects(decode(raw.subarray(0, 5), zipCryptoStream(PW, check), 0), Damaged)
})

test('ZipCrypto: with the sizes after the data (bit 3) the check byte is the time’s high byte', async () => {
  assert.equal(zipCryptoCheckByte(0x1, 0xab123456, 0x321c), 0xab)
  assert.equal(zipCryptoCheckByte(0x9, 0xab123456, 0x321c), 0x32)
  // an entry encrypted the way a streaming zipper does it (check byte = time), stored
  const plain = Buffer.from('streamed\n'.repeat(50))
  const head = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0x32])
  const data = Buffer.concat([head, plain])
  new ZipCryptoKeys(PW).encrypt(data)
  assert.deepEqual(await decode(data, zipCryptoStream(PW, zipCryptoCheckByte(0x9, 0, 0x321c)), 0, 5), plain)
})

test('WinZip AES: 7-Zip made AES-256 (deflate) and AES-128 (stored) zips decrypt; the authentication is checked', async () => {
  for (const zip of [aes256, aes128]) {
    for (const { e, raw } of await rawEntries(zip)) {
      assert.equal(e.compressionMethod, 99)
      const info = aesInfo(e.extraFields)
      assert.ok(info)
      assert.equal(info.strength, zip === aes256 ? 3 : 1)
      assert.equal(info.version, 2) // AE-2: no CRC (it is 0), the authentication code checks the data
      assert.equal(e.crc32, 0)
      assert.ok(aesOpens(PW, info.strength, raw))
      for (const step of [64 * 1024, 1, 13]) {
        const plain = await decode(raw, aesStream(PW, info.strength, raw.length), info.method, step)
        assert.deepEqual(plain, e.fileName === 'a.txt' ? Buffer.from(A_TXT) : B_BIN, `${e.fileName}, ${step} bytes at a time`)
      }
    }
  }
})

test('crcCheck: an encrypted entry that holds more than it says stops there, not after writing it all', async () => {
  // what the free space was checked against is what the entries say: an understated size (and AE-2 has no CRC to
  // catch it at the end) let a small zip fill the disk
  for (const zip of [zcDeflate, aes256]) {
    const { e, raw } = (await rawEntries(zip)).find((x) => x.e.fileName === 'a.txt')!
    const aes = aesInfo(e.extraFields)
    const method = aes ? aes.method : e.compressionMethod
    const expect = aes ? null : e.crc32
    let out = 0
    const run = async (declared: number): Promise<number> => {
      out = 0
      const decrypt = aes ? aesStream(PW, aes.strength, raw.length) : zipCryptoStream(PW, zipCryptoCheckByte(e.generalPurposeBitFlag, e.crc32, e.lastModFileTime))
      const parts = [...Array(Math.ceil(raw.length / 64))].map((_, i) => raw.subarray(i * 64, i * 64 + 64))
      const sink = new Writable({
        write(c: Buffer, _e, cb) {
          out += c.length
          cb()
        }
      })
      const stages: NodeJS.ReadWriteStream[] = [decrypt, ...(method === 8 ? [zlib.createInflateRaw()] : []), crcCheck(expect, declared)]
      await pipeline(Readable.from(parts), ...(stages as [NodeJS.ReadWriteStream]), sink)
      return out
    }
    assert.equal(await run(e.uncompressedSize), Buffer.byteLength(A_TXT), `${zip === aes256 ? 'AES' : 'ZipCrypto'}: the whole entry`)
    let wrote = -1
    await assert.rejects(
      run(100).then((n) => (wrote = n)),
      (err) => err instanceof Damaged
    )
    assert.equal(wrote, -1, 'it failed instead of finishing')
    assert.ok(out <= 100, `${out} bytes went out before it stopped`)
  }
})

test('WinZip AES: a wrong password fails at the verifier; a changed byte fails the authentication', async () => {
  const [{ e, raw }] = await rawEntries(aes256)
  const info = aesInfo(e.extraFields)!
  const wrong = new TextEncoder().encode('pass1235')
  assert.equal(aesOpens(wrong, info.strength, raw), false)
  await assert.rejects(decode(raw, aesStream(wrong, info.strength, raw.length), info.method), BadPassword)
  const bent = Buffer.from(raw)
  bent[30] ^= 1 // inside the encrypted data (after the 16-byte salt and the verifier)
  await assert.rejects(decode(bent, aesStream(PW, info.strength, bent.length), 0), Damaged)
  // cut short
  await assert.rejects(decode(raw.subarray(0, raw.length - 4), aesStream(PW, info.strength, raw.length), 0), Damaged)
})

test('aesInfo: only a well-formed 0x9901 field', () => {
  const field = (bytes: number[]): Array<{ id: number; data: Buffer }> => [{ id: 0x9901, data: Buffer.from(bytes) }]
  assert.deepEqual(aesInfo(field([2, 0, 0x41, 0x45, 3, 8, 0])), { version: 2, strength: 3, method: 8 })
  assert.equal(aesInfo(field([2, 0, 0x41, 0x46, 3, 8, 0])), null, 'vendor is not AE')
  assert.equal(aesInfo(field([2, 0, 0x41, 0x45, 4, 8, 0])), null, 'no such strength')
  assert.equal(aesInfo(field([2, 0, 0x41, 0x45])), null, 'too short')
  assert.equal(aesInfo([{ id: 0x7075, data: Buffer.alloc(9) }]), null)
})

test('formsOpening: a byte form that gets past one entry by chance is not taken for the right one', () => {
  const [utf8, sjis] = passwordCandidates('パスワード', true) // the zip was made with the Shift_JIS form
  /** a ZipCrypto head encrypted with the Shift_JIS form, on which the UTF-8 form passes (or not) */
  const head = (utf8Passes: boolean): EntryHead => {
    for (let i = 0; i < 100_000; i++) {
      const h = randomBytes(12)
      h[11] = 0x47
      new ZipCryptoKeys(sjis).encrypt(h)
      const e: EntryHead = { head: h, check: 0x47 }
      if (headOpens(utf8, e) === utf8Passes) return e
    }
    throw new Error('no such head')
  }
  const lucky = head(true) // the UTF-8 form gets past this one's one-byte check (once in 256)
  const other = head(false)
  assert.ok(headOpens(sjis, lucky) && headOpens(sjis, other))
  // picking the first form that opens the first entry takes the wrong one — and then the right password "fails"
  assert.equal([utf8, sjis].find((pw) => headOpens(pw, lucky)), utf8)
  assert.deepEqual(formsOpening([utf8, sjis], [lucky, other]), [sjis])
  assert.deepEqual(formsOpening([utf8, sjis], [lucky]), [utf8, sjis]) // one entry alone cannot tell
  assert.deepEqual(formsOpening([utf8], [lucky, other]), [])
})

test('passwordCandidates: UTF-8, then Shift_JIS for a non-ASCII password on a Japanese system', () => {
  const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex')
  assert.deepEqual(passwordCandidates('pass1234', true).map(hex), ['7061737331323334'])
  assert.deepEqual(passwordCandidates('パスワード', false).map(hex), [Buffer.from('パスワード').toString('hex')])
  // パ 8370 ス 8358 ワ 838f ー 815b ド 8368
  assert.deepEqual(passwordCandidates('パスワード', true).map(hex), [Buffer.from('パスワード').toString('hex'), '83708358838f815b8368'])
  assert.deepEqual(passwordCandidates('ｱ漢1', true).map(hex).slice(1), ['b18abf31'])
  // a character Shift_JIS does not have: UTF-8 only
  assert.equal(passwordCandidates('パス😀', true).length, 1)
})

// ---- tar ----

interface Read {
  name: string
  type: string
  size: number
  mtime: number
  data: Buffer
}
/** A small tar reader for the tests: checks every header's checksum, applies PAX records (path, size, mtime). */
function readTar(buf: Buffer): Read[] {
  assert.equal(buf.length % 512, 0, 'whole blocks')
  const out: Read[] = []
  let pax: Record<string, string> = {}
  let off = 0
  for (; off + 512 <= buf.length; ) {
    const h = buf.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i]
    assert.equal(parseInt(h.toString('ascii', 148, 154), 8), sum, 'checksum')
    assert.equal(h.toString('ascii', 257, 263), 'ustar\0')
    const type = String.fromCharCode(h[156])
    let size = 0
    if (h[124] & 0x80) for (let i = 125; i < 136; i++) size = size * 256 + h[i]
    else size = parseInt(h.toString('ascii', 124, 135), 8)
    const name = h.toString('utf8', 0, 100).split('\0')[0]
    const mtime = parseInt(h.toString('ascii', 136, 147), 8)
    off += 512
    if (type === 'x') {
      const recs = buf.subarray(off, off + size)
      for (let i = 0; i < recs.length; ) {
        const sp = recs.indexOf(0x20, i)
        const len = Number(recs.toString('ascii', i, sp))
        const rec = recs.toString('utf8', sp + 1, i + len - 1)
        const eq = rec.indexOf('=')
        pax[rec.slice(0, eq)] = rec.slice(eq + 1)
        i += len
      }
      off += Math.ceil(size / 512) * 512
      continue
    }
    const real = pax['size'] ? Number(pax['size']) : size
    out.push({ name: pax['path'] ?? name, type, size: real, mtime: pax['mtime'] ? Number(pax['mtime']) : mtime, data: buf.subarray(off, off + real) })
    off += Math.ceil(real / 512) * 512
    pax = {}
  }
  assert.ok(buf.subarray(off).every((b) => b === 0) && buf.length - off >= 1024, 'two empty blocks at the end')
  return out
}

async function collectTar(items: TarItem[], data: Map<string, Buffer>, changed: string[] = []): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const b of tarStream(items, {
    // eslint-disable-next-line require-yield
    read: async function* (it) {
      const d = data.get(it.path) ?? Buffer.alloc(0)
      for (let i = 0; i < d.length; i += 300) yield d.subarray(i, i + 300)
    },
    changed: (it) => changed.push(it.path)
  }))
    parts.push(b)
  return Buffer.concat(parts)
}

test('paxRecord: the length counts its own digits, across the places where it gains one', () => {
  for (let n = 0; n < 1200; n++) {
    const r = paxRecord('path', 'x'.repeat(n))
    const declared = Number(r.toString('ascii', 0, r.indexOf(0x20)))
    assert.equal(declared, r.length, `value of ${n} characters`)
    assert.equal(r[r.length - 1], 0x0a)
  }
  assert.equal(paxRecord('path', 'あ').toString('utf8'), '12 path=あ\n') // counted in bytes (あ is 3), not characters
})

test('tarStream: names outside ASCII and long names come back through PAX; data, sizes and times are kept', async () => {
  const t = Date.UTC(2026, 8, 27, 12, 0, 0)
  const long = 'deep/'.repeat(30) + 'file.txt'
  const items: TarItem[] = [
    { path: '資料フォルダー', isDir: true, size: 0, mtime: t },
    { path: '資料フォルダー/日本語の名前.txt', isDir: false, size: 11, mtime: t },
    { path: '😀 emoji.txt', isDir: false, size: 513, mtime: t + 5000 },
    { path: 'empty.txt', isDir: false, size: 0, mtime: t },
    { path: 'plain.txt', isDir: false, size: 1, mtime: t },
    { path: long, isDir: false, size: 3, mtime: t }
  ]
  const data = new Map<string, Buffer>([
    ['資料フォルダー/日本語の名前.txt', Buffer.from('こんにちは', 'utf8').subarray(0, 11)],
    ['😀 emoji.txt', Buffer.alloc(513, 7)],
    ['plain.txt', Buffer.from('z')],
    [long, Buffer.from('abc')]
  ])
  const got = readTar(await collectTar(items, data))
  assert.deepEqual(
    got.map((r) => [r.name, r.type, r.size, r.mtime]),
    [
      ['資料フォルダー/', '5', 0, t / 1000],
      ['資料フォルダー/日本語の名前.txt', '0', 11, t / 1000],
      ['😀 emoji.txt', '0', 513, t / 1000 + 5],
      ['empty.txt', '0', 0, t / 1000],
      ['plain.txt', '0', 1, t / 1000],
      [long, '0', 3, t / 1000]
    ]
  )
  for (const r of got) if (r.type === '0') assert.deepEqual(r.data, data.get(r.name) ?? Buffer.alloc(0), r.name)
  // a plain ASCII name that fits needs no PAX header (one 512-byte header)
  assert.equal(tarHeaders({ path: 'plain.txt', isDir: false, size: 1, mtime: t }).length, 512)
  assert.ok(tarHeaders({ path: '日本.txt', isDir: false, size: 1, mtime: t }).length > 512)
})

test('tarStream: a file that shrank is filled up with zeros, one that grew is cut — both named, the rest still reads', async () => {
  const items: TarItem[] = [
    { path: 'shrank.log', isDir: false, size: 1000, mtime: 0 },
    { path: 'grew.log', isDir: false, size: 10, mtime: 0 },
    { path: 'after.txt', isDir: false, size: 5, mtime: 0 }
  ]
  const data = new Map([
    ['shrank.log', Buffer.alloc(600, 1)],
    ['grew.log', Buffer.alloc(11, 2)],
    ['after.txt', Buffer.from('after')]
  ])
  const changed: string[] = []
  const got = readTar(await collectTar(items, data, changed))
  assert.deepEqual(changed, ['shrank.log', 'grew.log'])
  assert.deepEqual(got[0].data, Buffer.concat([Buffer.alloc(600, 1), Buffer.alloc(400)]))
  assert.deepEqual(got[1].data, Buffer.alloc(10, 2))
  assert.equal(got[2].data.toString(), 'after')
})

test('tarHeaders: past 8 GiB the size goes in PAX and in base-256', () => {
  const big = 10 * 1024 ** 3
  const h = tarHeaders({ path: 'disk.img', isDir: false, size: big, mtime: 0 })
  assert.match(h.toString('utf8'), / size=10737418240\n/)
  const own = h.subarray(h.length - 512)
  assert.equal(own[124], 0x80)
  let size = 0
  for (let i = 125; i < 136; i++) size = size * 256 + own[i]
  assert.equal(size, big)
})

// ---- 7-Zip's messages (the lines are the ones 7-Zip 24.09 printed in the runs of 2026-09-27) ----

test('passwordState: asked for one, a wrong one, and a name that only looks like the message', () => {
  assert.equal(passwordState({ out: ['Listing archive: enc.7z', 'Enter password:'], err: ['263048'] }), 'needed')
  assert.equal(passwordState({ out: [], err: ['', 'ERROR: /a0123abcd/enc.7z : Cannot open encrypted archive. Wrong password?', ''] }), 'wrong')
  assert.equal(passwordState({ out: [], err: ['ERROR: Data Error in encrypted file. Wrong password? : 資料/日本語の名前.txt'] }), 'wrong')
  assert.equal(passwordState({ out: [], err: ['ERROR: CRC Failed in encrypted file. Wrong password? : a.bin'] }), 'wrong')
  assert.equal(passwordState({ out: [], err: ['ERROR: Wrong password : 資料/日本語の名前.txt'] }), 'wrong')
  // item names are printed too: "Wrong password.txt" is not the message
  assert.equal(passwordState({ out: ['- Wrong password.txt', 'T Enter password.txt'], err: ['ERROR: CRC Failed : Wrong password.txt'] }), null)
  assert.equal(failure({ out: [], err: ['ERROR: CRC Failed : Wrong password.txt'], rc: 2 }), '書庫が壊れています')
  assert.equal(failure({ out: ['Enter password:'], err: [], rc: 2 }), 'パスワードが必要です')
  assert.equal(failure({ out: [], err: ['ERROR: Wrong password : a.txt'], rc: 2 }), 'パスワードが違います')
})

test('parseList: the solid block of each 7z item (a password is tried on the first item of a block)', () => {
  const items = parseList(['--', 'Path = x.7z', 'Type = 7z', '', '----------', 'Path = a.txt', 'Size = 6', 'Encrypted = +', 'Block = 0', '', 'Path = b.txt', 'Size = 9', 'Encrypted = +', 'Block = 0', '', 'Path = dir', 'Folder = +', 'Encrypted = -', ''])
  assert.deepEqual(
    items.map((i) => [i.path, i.encrypted, i.block, i.isDir]),
    [
      ['a.txt', true, 0, false],
      ['b.txt', true, 0, false],
      ['dir', false, undefined, true]
    ]
  )
})

test('skippedInputs: a file 7-Zip could not read while making a 7z, by its path in the archive', () => {
  assert.deepEqual(skippedInputs(['', 'WARNING: errno=10 : Device or resource busy', '/i/0/写真/a.jpg', 'WARNING: errno=13 : Permission denied', '/i/12/b.txt', 'WARNING: something else']), [
    { name: '写真/a.jpg', reason: 'Device or resource busy' },
    { name: 'b.txt', reason: 'Permission denied' }
  ])
})

test('masked: a password in a line of output is never shown (a very short one would only garble words)', () => {
  assert.equal(masked('ERROR: s3cret-pw : x', 's3cret-pw'), 'ERROR: *** : x')
  assert.equal(masked('ERROR: abc', 'ab'), 'ERROR: abc')
  assert.equal(masked('ERROR: abc', undefined), 'ERROR: abc')
})

// ---- a Mac's leftovers (設定 → Mac の付属ファイルを除く) ----

test('isMacJunk: __MACOSX anywhere, .DS_Store, ._name files — not a folder named ._something', () => {
  assert.ok(isMacJunk(['__MACOSX'], true))
  assert.ok(isMacJunk(['__MACOSX', 'photos', '._a.jpg'], false))
  assert.ok(isMacJunk(['photos', '.DS_Store'], false))
  assert.ok(isMacJunk(['photos', '._a.jpg'], false))
  assert.equal(isMacJunk(['photos', '._build'], true), false)
  assert.equal(isMacJunk(['photos', '._'], false), false)
  assert.equal(isMacJunk(['photos', 'a._b.jpg'], false), false)
  assert.equal(isMacJunk(['DS_Store'], false), false)
})

test('build with the Mac option: leftovers left out and counted, decomposed names put together', () => {
  const nfd = 'か\u3099.txt' // が as a Mac writes it
  const item = (path: string, isDir = false): RawItem => ({ path, isDir, size: 1, encrypted: false, link: false })
  const items = [item('photos/', true), item('photos/a.jpg'), item('photos/._a.jpg'), item('photos/.DS_Store'), item('__MACOSX/', true), item('__MACOSX/photos/._a.jpg'), item(nfd), item('が.txt')]
  const plain = build(items)
  assert.equal(plain.junk, 0)
  assert.deepEqual([...plain.kids!.keys()].sort(), ['__macosx', 'photos', nfd, 'が.txt'].sort())
  const mac = build(items, { mac: true })
  assert.equal(mac.junk, 3) // ._a.jpg, .DS_Store, __MACOSX/photos/._a.jpg (the folders are not counted)
  assert.deepEqual([...mac.kids!.keys()].sort(), ['photos', 'が.txt'].sort())
  assert.deepEqual([...find(mac, ['photos'])!.kids!.keys()], ['a.jpg'])
  // the first of the two names stays (the decomposed one), under the composed name; taking it out asks 7-Zip for it
  const ga = find(mac, ['が.txt'])!
  assert.equal(ga.raw, nfd)
  assert.deepEqual(ga.parts, ['が.txt'])
  assert.deepEqual(itemParts('dir/' + nfd, true), ['dir', 'が.txt'])
  assert.deepEqual(itemParts('dir/' + nfd, false), ['dir', nfd])
  assert.equal(diskName(nfd, true), 'が.txt')
})

// ---- 操作の履歴: the new archive step ----

test('journal: その他の形式で圧縮 comes back with its format, strength, name and lock; the old zip step still reads', () => {
  const NOW = Date.UTC(2026, 8, 27, 12)
  const entries: UndoEntry[] = [
    {
      id: 'p',
      at: NOW,
      label: 'p',
      kind: 'archive',
      path: 'C:\\a\\写真.7z',
      isDir: false,
      redo: { op: 'pack', sources: ['C:\\a\\写真'], dir: 'C:\\a', oneIsDir: true, format: '7z', level: 9, name: '写真', locked: true, encryptNames: false }
    },
    { id: 't', at: NOW, label: 't', kind: 'archive', path: 'C:\\a\\x.tar.gz', isDir: false, redo: { op: 'pack', sources: ['C:\\a\\x'], dir: 'C:\\a', oneIsDir: true, format: 'tgz', level: 5 } },
    { id: 'z', at: NOW, label: 'z', kind: 'archive', path: 'C:\\a\\a.zip', isDir: false, redo: { op: 'zip', sources: ['C:\\a\\p'], dir: 'C:\\a', oneIsDir: false } }
  ]
  const raw = JSON.stringify({ v: 1, records: entries.map((entry) => ({ id: entry.id, at: entry.at, session: 's', entry, state: 'done' })) })
  assert.deepEqual(
    parseJournal(raw, NOW).map((r) => r.entry),
    entries
  )
  // an unknown format or strength: the step is not read / the strength is the default
  assert.equal(readEntry({ id: 'q', at: NOW, label: '', kind: 'archive', path: 'C:\\x.rar', isDir: false, redo: { op: 'pack', sources: ['C:\\x'], dir: 'C:\\', format: 'rar', level: 5 } }), null)
  const odd = readEntry({ id: 'r', at: NOW, label: '', kind: 'archive', path: 'C:\\x.7z', isDir: false, redo: { op: 'pack', sources: ['C:\\x'], dir: 'C:\\', format: '7z', level: 7 } })
  assert.ok(odd && odd.kind === 'archive' && odd.redo.op === 'pack' && odd.redo.level === 5)
  // a password is never part of the step
  assert.ok(!JSON.stringify(parseJournal(raw, NOW)).includes('password'))
})
