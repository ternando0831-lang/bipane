// What the preview asks about a file beyond its bytes: Windows' details, pictures only WIC can decode, programs'
// version and signature, certificates, shortcuts. All through the helper; without it the preview simply shows less.
import { shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CertInfo, DecodedImage, ExeInfo, FileDetail, ShortcutInfo } from '@shared/types'
import * as host from './shellhost'
import { cancelThumbs } from './icons'
import { netCall } from './netguard'

/** A request that timed out is dropped in the helper too, so it does not keep a worker busy for nobody. */
async function queued<T>(op: string, args: { key: string } & Record<string, unknown>, timeoutMs: number): Promise<T | 'cancelled' | 'failed'> {
  if (!host.available()) return 'failed'
  try {
    const r = await host.call<T & { cancelled?: boolean }>(op, args, timeoutMs)
    return r && typeof r === 'object' && (r as { cancelled?: boolean }).cancelled ? 'cancelled' : r
  } catch (err) {
    if ((err as { code?: string }).code === 'ETIMEDOUT') void cancelThumbs([args.key])
    if (host.isHostFailure(err)) return 'failed'
    throw err
  }
}

export async function details(req: { key: string; path: string }): Promise<FileDetail[] | null> {
  try {
    const r = await queued<FileDetail[]>('details', { key: req.key, path: req.path }, 30_000)
    return Array.isArray(r) ? r : null
  } catch {
    return null
  }
}

export async function image(req: { key: string; path: string; px: number; urgent?: boolean }): Promise<DecodedImage> {
  try {
    const r = await queued<DecodedImage>('image', { key: req.key, path: req.path, px: req.px, urgent: req.urgent === true }, 60_000)
    if (r === 'failed') return { fallback: true }
    if (r === 'cancelled') return { cancelled: true }
    return r
  } catch {
    // ENOCODEC (no codec on this PC), EBADIMAGE, unreadable: the preview falls back to Windows' thumbnail
    return { none: true }
  }
}

/** What WIC decodes on a PC with no extra codecs (the helper answers with this PC's own list). */
const BUILTIN_WIC = ['.bmp', '.dib', '.gif', '.ico', '.cur', '.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.tif', '.tiff', '.jxr', '.wdp', '.hdp', '.dds', '.dng']
let exts: Promise<string[]> | null = null
export function imageExts(): Promise<string[]> {
  exts ??= (async () => {
    if (host.available()) {
      try {
        const r = await host.call<string[]>('imageExts', {}, 15_000)
        if (Array.isArray(r) && r.length) return r
      } catch {
        /* the fixed list */
      }
    }
    exts = null // ask again next time: the helper may be up by then
    return BUILTIN_WIC
  })()
  return exts
}

/** A program's version, kind and signature. `key`: the preview's queue key — moving on to another file withdraws the
 *  request (checking a signature reads the whole file: selecting installer after installer stacked them up). */
export async function exe(req: { key: string; path: string }): Promise<ExeInfo | null> {
  try {
    const r = await queued<ExeInfo>('fileInfo', { key: req.key, path: req.path }, 60_000)
    return r === 'cancelled' || r === 'failed' ? null : r
  } catch {
    return null
  }
}

/** The certificates in a file. (They take turns with fileInfo on one worker: a signature being checked may come
 *  first, hence the long wait.) */
export async function certs(req: { key: string; path: string }): Promise<{ certs: CertInfo[]; count: number } | null> {
  try {
    const r = await queued<{ certs: CertInfo[]; count: number }>('certs', { key: req.key, path: req.path }, 30_000)
    return r === 'cancelled' || r === 'failed' ? null : r
  } catch {
    return null
  }
}

/** Where a `.lnk` points, also when the target is gone (Electron reads the link without touching the target). */
export async function shortcut(p: string): Promise<ShortcutInfo | null> {
  if (path.extname(p).toLowerCase() !== '.lnk') return null
  try {
    const link = shell.readShortcutLink(p)
    if (!link.target) return null
    // a shortcut is anyone's to make: one pointing at \\some-server\x would have Windows connect (and offer the
    // user's sign-in) to that server the moment it is selected. Only local targets are looked at, briefly (a
    // drive that does not answer must not hold up the file-system threads the rest of the app needs)
    if (/^[\\/]{2}/.test(link.target)) return { target: link.target, args: link.args ?? '', exists: null, isDir: false }
    // (a mapped network drive through netCall: one that does not answer is asked once, not once per shortcut — R5)
    const target = link.target
    const st = await Promise.race([netCall(target, () => fs.stat(target)).catch(() => null), new Promise<'slow'>((r) => setTimeout(() => r('slow'), 1500))])
    if (st === 'slow') return { target: link.target, args: link.args ?? '', exists: null, isDir: false }
    return { target: link.target, args: link.args ?? '', exists: !!st, isDir: !!st?.isDirectory() }
  } catch {
    return null
  }
}

const BYTES_MAX = 64 * 1024 * 1024
export async function bytes(p: string, maxBytes: number): Promise<Uint8Array> {
  const fh = await fs.open(p, 'r')
  try {
    const st = await fh.stat()
    const n = Math.min(st.size, Number.isFinite(maxBytes) ? Math.max(0, maxBytes) : BYTES_MAX, BYTES_MAX)
    const buf = Buffer.alloc(n)
    const { bytesRead } = await fh.read(buf, 0, n, 0)
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead)
  } finally {
    await fh.close()
  }
}
