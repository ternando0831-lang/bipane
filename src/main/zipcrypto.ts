// Password-protected zip entries, decrypted here rather than by 7-Zip: their names then come through yauzl and
// archive.ts `entryName` — a zip made on Japanese Windows (Shift_JIS names, no UTF-8 flag) stays readable, where the
// WebAssembly 7-Zip garbles them (it has no legacy code pages). Two kinds of encryption:
//  - ZipCrypto (PKWARE's traditional one): what Japan's PPAP mails carry, what Windows itself opens with a password
//  - WinZip AES (AE-1 / AE-2): what 7-Zip, WinZip, Lhaplus… make when asked for AES
// Pure: Node's crypto and streams only (the unit tests run it on zips the real 7-Zip made).
import { createCipheriv, createHmac, pbkdf2Sync, timingSafeEqual, type Hmac } from 'node:crypto'
import { Transform, type TransformCallback } from 'node:stream'
import zlib from 'node:zlib'

/** The password does not open the entry: its check value did not match (or AES's verifier, or its authentication). */
export class BadPassword extends Error {
  constructor() {
    super('wrong password')
  }
}

/** The entry's data does not decrypt to what it says it holds (its CRC, AES's authentication code): the password is
 *  wrong (ZipCrypto's one-byte check lets a wrong one through once in 256) or the archive is damaged. */
export class Damaged extends Error {}

/**
 * An entry's contents checked on the way out (archive.ts): the CRC at the end, with the size — a wrong password that
 * slipped past ZipCrypto's one-byte check, or a damaged entry, stops there instead of leaving a file of garbage.
 * `expect` null (AE-2 keeps no CRC): the size alone. More than the entry says it holds stops at once: the free space
 * is checked against what the entries say, and an encrypted entry is read raw — yauzl's own count does not watch it —
 * so a small zip whose entries understate their size would fill the disk before the check at the end.
 */
export function crcCheck(expect: number | null, size: number): Transform {
  let crc = 0
  let n = 0
  return new Transform({
    transform(c: Buffer, _e, cb: TransformCallback) {
      n += c.length
      if (n > size) return cb(new Damaged('size'))
      if (expect !== null) crc = zlib.crc32(c, crc)
      cb(null, c)
    },
    flush(cb) {
      cb(n === size && (expect === null || crc >>> 0 === expect >>> 0) ? null : new Damaged('crc'))
    }
  })
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

/** ZipCrypto's three keys, started from the password (each entry starts from it again). */
export class ZipCryptoKeys {
  private k0 = 0x12345678
  private k1 = 0x23456789
  private k2 = 0x34567890
  constructor(password: Uint8Array) {
    for (const b of password) this.update(b)
  }
  private update(b: number): void {
    this.k0 = (this.k0 >>> 8) ^ CRC_TABLE[(this.k0 ^ b) & 0xff]
    this.k1 = (Math.imul(this.k1 + (this.k0 & 0xff), 134775813) + 1) >>> 0
    this.k2 = (this.k2 >>> 8) ^ CRC_TABLE[(this.k2 ^ (this.k1 >>> 24)) & 0xff]
  }
  /** Decrypt `buf` in place. */
  decrypt(buf: Uint8Array): void {
    for (let i = 0; i < buf.length; i++) {
      const t = (this.k2 | 2) & 0xffff
      const p = buf[i] ^ (((t * (t ^ 1)) >>> 8) & 0xff)
      buf[i] = p
      this.update(p)
    }
  }
  /** Encrypt `buf` in place (the tests make zips with it). */
  encrypt(buf: Uint8Array): void {
    for (let i = 0; i < buf.length; i++) {
      const t = (this.k2 | 2) & 0xffff
      const p = buf[i]
      buf[i] = p ^ (((t * (t ^ 1)) >>> 8) & 0xff)
      this.update(p)
    }
  }
}

/**
 * What the last of the 12 bytes in front of a ZipCrypto entry's data must decrypt to: the high byte of its CRC — or,
 * when its sizes and CRC come after the data (general purpose bit 3: written as a stream), the high byte of its
 * modification time.
 */
export function zipCryptoCheckByte(flags: number, crc32: number, dosTime: number): number {
  return flags & 0x8 ? (dosTime >>> 8) & 0xff : (crc32 >>> 24) & 0xff
}

/** Whether `password` opens a ZipCrypto entry whose data starts with `head` (its first 12 bytes, left as they are). */
export function zipCryptoOpens(password: Uint8Array, head: Uint8Array, check: number): boolean {
  if (head.length < 12) return false
  const h = Uint8Array.from(head.subarray(0, 12))
  new ZipCryptoKeys(password).decrypt(h)
  return h[11] === check
}

/** A ZipCrypto entry's raw data in, its plain (still compressed) data out; BadPassword when the check byte differs. */
export function zipCryptoStream(password: Uint8Array, check: number): Transform {
  const keys = new ZipCryptoKeys(password)
  let head: Buffer = Buffer.alloc(0)
  let started = false
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      let buf: Buffer = Buffer.from(chunk) // (a copy: decrypted in place)
      if (!started) {
        head = Buffer.concat([head, buf])
        if (head.length < 12) return cb()
        const h = head.subarray(0, 12)
        keys.decrypt(h)
        if (h[11] !== check) return cb(new BadPassword())
        started = true
        buf = head.subarray(12)
      }
      keys.decrypt(buf)
      cb(null, buf)
    },
    flush(cb) {
      cb(started ? null : new Damaged('the entry ends before its encryption header'))
    }
  })
}

// ---- WinZip AES ----

export interface AesInfo {
  /** 1 AE-1 (the CRC is kept and checked), 2 AE-2 (the CRC is 0: the authentication code alone checks the data) */
  version: 1 | 2
  /** 1 AES-128, 2 AES-192, 3 AES-256 */
  strength: 1 | 2 | 3
  /** the compression method the entry really uses (its own method field says 99) */
  method: number
}

/** The entry's AES extra field (0x9901), or null when it has none (it is not AES-encrypted). */
export function aesInfo(extraFields: ReadonlyArray<{ id: number; data: Uint8Array }>): AesInfo | null {
  const f = extraFields.find((x) => x.id === 0x9901)
  if (!f || f.data.length < 7) return null
  const d = Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength)
  const version = d.readUInt16LE(0)
  const strength = d[4]
  if ((version !== 1 && version !== 2) || d.toString('latin1', 2, 4) !== 'AE' || strength < 1 || strength > 3) return null
  return { version, strength: strength as 1 | 2 | 3, method: d.readUInt16LE(5) }
}

const SALT = [0, 8, 12, 16]
const KEY = [0, 16, 24, 32]
/** the authentication code at the end of the data */
const MAC = 10

/** The salt and the two-byte verifier in front of an AES entry's data: how many bytes they take. */
export const aesHeadLength = (strength: 1 | 2 | 3): number => SALT[strength] + 2

function aesKeys(password: Uint8Array, strength: 1 | 2 | 3, salt: Uint8Array): { enc: Buffer; mac: Buffer; verifier: Buffer } {
  const n = KEY[strength]
  const k = pbkdf2Sync(password, salt, 1000, 2 * n + 2, 'sha1')
  return { enc: k.subarray(0, n), mac: k.subarray(n, 2 * n), verifier: k.subarray(2 * n) }
}

/** Whether `password` opens an AES entry whose data starts with `head` (salt + verifier). One in 65,536 wrong ones
 *  pass; the authentication code at the end tells those. */
export function aesOpens(password: Uint8Array, strength: 1 | 2 | 3, head: Uint8Array): boolean {
  const s = SALT[strength]
  if (head.length < s + 2) return false
  return aesKeys(password, strength, head.subarray(0, s)).verifier.equals(head.subarray(s, s + 2))
}

/**
 * An AES entry's raw data in (`size`: all of it, the entry's compressed size), its plain (still compressed) data out.
 * AES in CTR mode with WinZip's counter (little-endian, from 1); the HMAC-SHA1 of the encrypted data is checked
 * against the 10 bytes at the end. BadPassword when the verifier differs, Damaged when the authentication fails.
 */
export function aesStream(password: Uint8Array, strength: 1 | 2 | 3, size: number): Transform {
  const s = SALT[strength]
  const payload = size - s - 2 - MAC
  let head: Buffer = Buffer.alloc(0)
  let ecb: ReturnType<typeof createCipheriv> | null = null
  let hmac: Hmac | null = null
  let seen = 0 // payload bytes decrypted
  let counter = 1
  let ks: Buffer = Buffer.alloc(0) // keystream bytes made and not used yet
  const tail: Buffer[] = [] // the authentication code as it arrives
  const keystream = (n: number): Buffer => {
    while (ks.length < n) {
      const blocks = Math.max(1, Math.ceil((n - ks.length) / 16))
      const ctr = Buffer.alloc(blocks * 16)
      for (let i = 0; i < blocks; i++, counter++) {
        ctr.writeUInt32LE(counter % 0x100000000, i * 16)
        ctr.writeUInt32LE(Math.floor(counter / 0x100000000), i * 16 + 4)
      }
      ks = Buffer.concat([ks, ecb!.update(ctr)])
    }
    const out = ks.subarray(0, n)
    ks = ks.subarray(n)
    return out
  }
  const decrypt = (buf: Buffer): Buffer => {
    hmac!.update(buf)
    const k = keystream(buf.length)
    const out = Buffer.allocUnsafe(buf.length)
    for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ k[i]
    return out
  }
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      let buf = chunk
      if (!ecb) {
        if (payload < 0) return cb(new Damaged('the entry is too short for AES'))
        head = Buffer.concat([head, buf])
        if (head.length < s + 2) return cb()
        const keys = aesKeys(password, strength, head.subarray(0, s))
        if (!keys.verifier.equals(head.subarray(s, s + 2))) return cb(new BadPassword())
        ecb = createCipheriv(`aes-${KEY[strength] * 8}-ecb`, keys.enc, null)
        ecb.setAutoPadding(false)
        hmac = createHmac('sha1', keys.mac)
        buf = head.subarray(s + 2)
      }
      const take = Math.max(0, Math.min(buf.length, payload - seen))
      const out = take ? decrypt(buf.subarray(0, take)) : null
      seen += take
      if (take < buf.length) tail.push(buf.subarray(take))
      cb(null, out ?? undefined)
    },
    flush(cb) {
      if (!ecb || seen < payload) return cb(new Damaged('the entry ends early'))
      const code = Buffer.concat(tail)
      const want = hmac!.digest().subarray(0, MAC)
      cb(code.length === MAC && timingSafeEqual(code, want) ? null : new Damaged('the authentication code does not match'))
    }
  })
}

// ---- which byte form of a password opens a zip ----

/** What stands in front of an encrypted entry's data: its first bytes, and what they must decrypt to (ZipCrypto) or
 *  which AES it is. */
export type EntryHead = { head: Uint8Array; check: number; aes?: undefined } | { head: Uint8Array; aes: 1 | 2 | 3 }

/** Whether one byte form of the password opens the entry (the check value in front of its data). */
export function headOpens(password: Uint8Array, h: EntryHead): boolean {
  return h.aes ? aesOpens(password, h.aes, h.head) : zipCryptoOpens(password, h.head, h.check)
}

/**
 * The byte forms of a password that open every one of `heads`. A check value is short — ZipCrypto's one byte lets a
 * wrong form through once in 256 — so a form is never picked on one entry alone: one that got past an entry by chance
 * fails the next, and the right form is not thrown away for it.
 */
export function formsOpening(candidates: Uint8Array[], heads: EntryHead[]): Uint8Array[] {
  return candidates.filter((pw) => heads.every((h) => headOpens(pw, h)))
}

// ---- the password as bytes ----

let sjisTable: Map<string, number[]> | null = null
/** Shift_JIS (CP932) bytes of `s`, or null when a character has none. Built once from the decoder (Node encodes UTF-8
 *  only): every single byte and every lead / trail pair. */
function shiftJis(s: string): Uint8Array | null {
  if (!sjisTable) {
    sjisTable = new Map()
    const dec = new TextDecoder('shift_jis')
    const add = (bytes: number[]): void => {
      const ch = dec.decode(Uint8Array.from(bytes))
      if (ch.length === 1 && ch !== '�' && !sjisTable!.has(ch)) sjisTable!.set(ch, bytes)
    }
    for (let b = 0; b < 0x80; b++) add([b])
    for (let b = 0xa1; b <= 0xdf; b++) add([b])
    for (let lead = 0x81; lead <= 0xfc; lead++) {
      if (lead > 0x9f && lead < 0xe0) continue
      for (let trail = 0x40; trail <= 0xfc; trail++) if (trail !== 0x7f) add([lead, trail])
    }
  }
  const out: number[] = []
  for (const ch of s) {
    const b = sjisTable.get(ch)
    if (!b) return null
    out.push(...b)
  }
  return Uint8Array.from(out)
}

/**
 * The byte forms a typed password may have been made with, most likely first: UTF-8 (7-Zip, WinZip's AES) — and, for
 * a password with characters outside ASCII on a Japanese system, Shift_JIS (a zip tool on Japanese Windows).
 */
export function passwordCandidates(password: string, legacyJapanese: boolean): Uint8Array[] {
  const utf8 = new TextEncoder().encode(password)
  // eslint-disable-next-line no-control-regex
  if (!legacyJapanese || /^[\x00-\x7f]*$/.test(password)) return [utf8]
  const sjis = shiftJis(password)
  return sjis ? [utf8, sjis] : [utf8]
}
