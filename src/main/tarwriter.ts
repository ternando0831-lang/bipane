// tar (and tar.gz, the same stream through gzip) written here rather than by 7-Zip: 7-Zip's tar puts a name outside
// ASCII into the header as raw UTF-8, which Windows' own tar — libarchive, what Explorer opens archives with — cannot
// read ("empty or unreadable filename": every item skipped, measured 2026-09-27). A POSIX (PAX) extended header holds
// the name as UTF-8 by definition: an item gets one when its name is not plain ASCII or does not fit, or its size or
// time does not fit the old fields. Pure: the items' bytes come through a callback (the unit tests give them).

export interface TarItem {
  /** its path in the archive, '/'-separated (a folder's without the trailing "/") */
  path: string
  isDir: boolean
  size: number
  /** ms */
  mtime: number
}

const BLOCK = 512
/** the largest number an octal field of 12 bytes (11 digits) holds: 8 GiB − 1 bytes, or the year 2242 in seconds */
const OCTAL_MAX = 0o77777777777

/** "<length> key=value\n", the length counting its own digits. */
export function paxRecord(key: string, value: string): Buffer {
  const body = Buffer.from(` ${key}=${value}\n`, 'utf8')
  let digits = String(body.length).length
  while (String(body.length + digits).length !== digits) digits++
  return Buffer.concat([Buffer.from(String(body.length + digits), 'ascii'), body])
}

const octal = (n: number, width: number): string => Math.trunc(n).toString(8).padStart(width - 1, '0') + '\0'

/** The size field: octal, or GNU's base-256 past 8 GiB (the PAX header carries the size too). */
function sizeField(h: Buffer, size: number): void {
  if (size <= OCTAL_MAX) {
    h.write(octal(size, 12), 124, 'ascii')
    return
  }
  h[124] = 0x80
  let v = BigInt(size)
  for (let i = 135; i > 124; i--) {
    h[i] = Number(v & 0xffn)
    v >>= 8n
  }
}

/** A name for the old header when the real one goes in the PAX header: ASCII, and at most 100 bytes. */
// eslint-disable-next-line no-control-regex
const asciiName = (name: string): string => name.replace(/[^\x20-\x7e]/g, '_').slice(0, 100)

function ustar(name: string, size: number, mtimeSec: number, type: '0' | '5' | 'x'): Buffer {
  const h = Buffer.alloc(BLOCK)
  h.write(name, 0, 100, 'utf8')
  h.write(octal(type === '5' ? 0o755 : 0o644, 8), 100, 'ascii')
  h.write(octal(0, 8), 108, 'ascii') // uid
  h.write(octal(0, 8), 116, 'ascii') // gid
  sizeField(h, size)
  h.write(octal(Math.min(Math.max(0, mtimeSec), OCTAL_MAX), 12), 136, 'ascii')
  h.write('        ', 148, 'ascii') // the checksum counts its own field as spaces
  h.write(type, 156, 'ascii')
  h.write('ustar\0', 257, 'ascii')
  h.write('00', 263, 'ascii')
  let sum = 0
  for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return h
}

/** Zero bytes up to the next 512-byte boundary after `n` bytes of data. */
export const padding = (n: number): Buffer => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK)

/** Two empty blocks end an archive. */
export const END_OF_ARCHIVE = Buffer.alloc(BLOCK * 2)

/** What goes in front of an item's data: its PAX header when one is needed, then its ustar header. */
export function tarHeaders(item: TarItem): Buffer {
  const name = item.isDir ? item.path + '/' : item.path
  const sec = Math.floor(item.mtime / 1000)
  const size = item.isDir ? 0 : item.size
  const records: Buffer[] = []
  // eslint-disable-next-line no-control-regex
  if (!/^[\x20-\x7e]*$/.test(name) || Buffer.byteLength(name) > 100) records.push(paxRecord('path', name))
  if (size > OCTAL_MAX) records.push(paxRecord('size', String(size)))
  if (sec < 0 || sec > OCTAL_MAX) records.push(paxRecord('mtime', String(sec)))
  const own = ustar(records.length ? asciiName(name) : name, size, sec, item.isDir ? '5' : '0')
  if (!records.length) return own
  const pax = Buffer.concat(records)
  const base = asciiName(item.path.split('/').pop() ?? '').slice(0, 80)
  return Buffer.concat([ustar(`PaxHeader/${base}`, pax.length, sec, 'x'), pax, padding(pax.length), own])
}

export interface TarSource {
  /** just before the item's turn: its size and time as they are now (it may have changed since it was counted) */
  fresh?(item: TarItem): Promise<void>
  /** the file's bytes: at most `size` + 1 of them (one more says it grew while it was being read) */
  read(item: TarItem): AsyncIterable<Buffer>
  /** the file changed while it was read: what went in is cut at, or filled up with zeros to, the size in its header */
  changed(item: TarItem): void
  onBytes?(n: number): void
}

/**
 * The archive as a stream of buffers: each item's headers, then (a file) exactly `size` bytes of it. A header's size
 * must hold, or everything after it is read wrong: a file that shrank while it was read is filled up with zeros, one
 * that grew is cut, and both are named.
 */
export async function* tarStream(items: TarItem[], src: TarSource): AsyncGenerator<Buffer> {
  for (const item of items) {
    if (!item.isDir) await src.fresh?.(item)
    yield tarHeaders(item)
    if (item.isDir) continue
    let left = item.size
    let grew = false
    for await (const chunk of src.read(item)) {
      if (chunk.length > left) grew = true
      if (!left) continue
      const c = chunk.length > left ? chunk.subarray(0, left) : chunk
      left -= c.length
      src.onBytes?.(c.length)
      yield c
    }
    if (left > 0 || grew) src.changed(item)
    if (left > 0) {
      const zeros = Buffer.alloc(Math.min(left, 1 << 20))
      while (left > 0) {
        const n = Math.min(left, zeros.length)
        left -= n
        yield n === zeros.length ? zeros : zeros.subarray(0, n)
      }
    }
    const pad = padding(item.size)
    if (pad.length) yield pad
  }
  yield END_OF_ARCHIVE
}
