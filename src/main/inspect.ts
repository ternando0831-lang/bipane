// What the preview asks about a file beyond its bytes: Windows' details, pictures only WIC can decode, programs'
// version and signature, certificates, shortcuts. All through the helper; without it the preview simply shows less.
import { shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CertInfo, DecodedImage, ExeInfo, FileDetail, ShortcutInfo } from '@shared/types'
import * as host from './shellhost'
import { cancelThumbs } from './icons'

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

export async function image(req: { key: string; path: string; px: number }): Promise<DecodedImage> {
  try {
    const r = await queued<DecodedImage>('image', { key: req.key, path: req.path, px: req.px }, 60_000)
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

export async function exe(p: string): Promise<ExeInfo | null> {
  if (!host.available()) return null
  try {
    return await host.call<ExeInfo>('fileInfo', { path: p }, 60_000)
  } catch {
    return null
  }
}

export async function certs(p: string): Promise<{ certs: CertInfo[]; count: number } | null> {
  if (!host.available()) return null
  try {
    return await host.call<{ certs: CertInfo[]; count: number }>('certs', { path: p }, 15_000)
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
    let exists = false
    let isDir = false
    try {
      const st = await fs.stat(link.target)
      exists = true
      isDir = st.isDirectory()
    } catch {
      /* broken, or on a drive that is not there */
    }
    return { target: link.target, args: link.args ?? '', exists, isDir }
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
