import type { DecodedImage, Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { formatKind } from '@shared/formats'
import { api } from '../api'
import { fileUrl } from '../format'
import { listedThumb } from '../thumbs'
import { el, type ViewCtx } from './ctx'

const CANNOT_PLAY = (): string => t('このアプリでは再生できない形式です')

/**
 * Video / audio Chromium may play. Tried first: when it cannot (the container or codec is not in Chromium, or a video
 * decodes with no picture — Theora, HEVC without the hardware), the player goes and Windows' thumbnail and details
 * stand in, with a button to open it in its own app.
 */
export function playable(ctx: ViewCtx, video: boolean): void {
  const player = (tag: 'video' | 'audio'): HTMLMediaElement => {
    const m = el(tag, 'pv-media')
    m.controls = true
    m.preload = 'metadata'
    m.src = fileUrl(ctx.e.path)
    return m
  }
  // let go of the file before the element leaves (it stays locked otherwise)
  const drop = (m: HTMLMediaElement): void => {
    m.pause()
    m.removeAttribute('src')
    m.load()
    m.remove()
  }
  let gaveUp = false
  const giveUp = (m: HTMLMediaElement): void => {
    drop(m)
    if (gaveUp) return
    gaveUp = true
    if (ctx.alive()) void ctx.fallback(CANNOT_PLAY(), true)
  }
  const m = player(video ? 'video' : 'audio')
  m.addEventListener('error', () => giveUp(m))
  // a video with no picture Chromium can decode (Theora, HEVC without the hardware) — or a sound-only .mp4: the
  // sound may still play, under Windows' thumbnail
  if (m instanceof HTMLVideoElement)
    m.addEventListener('loadedmetadata', () => {
      if (m.videoWidth || !ctx.alive()) return
      drop(m)
      const a = player('audio')
      a.addEventListener('error', () => {
        const box = a.closest('.pv-fallback') // the sound will not play either: this box gives way to the plain one
        giveUp(a)
        box?.remove()
      })
      void ctx.fallback(t('映像はこのアプリでは再生できません（音声は再生できます）'), true, a)
    })
  ctx.stage.append(m)
}

/** Media Chromium does not play at all (avi, wmv, wma…): Windows' thumbnail and details straight away. */
export function unplayable(ctx: ViewCtx): Promise<void> {
  return ctx.fallback(CANNOT_PLAY(), true)
}

// ---- pictures decoded by the helper: remembered, and the neighbours decoded ahead ----
// A RAW file costs its codec about 0.3 s whatever size is asked for (it develops the whole picture first; measured
// on a 12 MP phone DNG). Going back to one is instant from here, and stepping through a folder finds the next one
// ready when the previous one stayed on screen that long.
const decoded = new Map<string, DecodedImage>()
const decoding = new Map<string, Promise<DecodedImage>>()
const DECODED_MAX = 24
const decodeKey = (e: Entry, px: number): string => `${e.path.toLowerCase()}|${e.mtime}|${e.size}|${px}`

/** `urgent`: the picture on show (before the list's thumbnails in the helper), not one decoded ahead */
function decode(e: Entry, px: number, key: string, urgent: boolean): Promise<DecodedImage> {
  const k = decodeKey(e, px)
  const hit = decoded.get(k)
  if (hit) {
    decoded.delete(k) // most recent last
    decoded.set(k, hit)
    return Promise.resolve(hit)
  }
  // already on its way (decoded ahead): wait for that one; if it was dropped before it started, ask again
  const running = decoding.get(k)
  if (running) return running.then((r) => (r.cancelled ? decode(e, px, key, urgent) : r))
  const p = api.inspect.image({ key, path: e.path, px, urgent }).then((r) => {
    decoding.delete(k)
    if (r.url) {
      decoded.set(k, r)
      while (decoded.size > DECODED_MAX) decoded.delete(decoded.keys().next().value!)
    }
    return r
  })
  decoding.set(k, p)
  return p
}

/** A picture only Windows' codecs can decode (HEIC, camera RAW, TIFF, JPEG XR, DDS…), decoded to fit the stage. */
export async function wicImage(ctx: ViewCtx): Promise<void> {
  const e = ctx.e
  // in steps of 256: the stage changes height by a row or two as details come in, and a picture decoded ahead at
  // 1442 px would not be found again at 1373
  const px = Math.ceil(ctx.px() / 256) * 256
  const img = el('img', 'pv-image')
  img.alt = e.name
  img.addEventListener('dblclick', () => void api.shell.open(e.path))
  if (!decoded.has(decodeKey(e, px))) {
    // while it is decoded: the list's thumbnail of it, or the one Windows has cached (a few ms), shown soft
    const listed = listedThumb(e)
    const soft = (url: string): void => {
      img.src = url
      img.classList.add('pv-placeholder')
      ctx.stage.append(img)
    }
    if (listed) soft(listed)
    else
      void api.thumb.get({ key: ctx.key('ph'), path: e.path, px: 256, cacheOnly: true, urgent: true }).then((th) => {
        if (ctx.alive() && th.url && !img.src) soft(th.url)
      })
  }
  const r = await decode(e, px, ctx.key('img'), true)
  if (!ctx.alive() || r.cancelled) return
  if (!r.url) {
    img.remove()
    return ctx.fallback(t('この形式の画像を表示できませんでした'))
  }
  img.src = r.url
  img.classList.remove('pv-placeholder')
  if (!img.isConnected) ctx.stage.append(img)
  if (r.w && r.h) {
    ctx.row(t('寸法'), `${r.w} × ${r.h}`, 'System.Image.Dimensions')
    // its own size (decoded to fit, it is smaller): クイックルックの等倍 shows it at this size
    img.dataset['w'] = String(r.w)
    img.dataset['h'] = String(r.h)
  }
  if (r.frames && r.frames > 1) ctx.row(t('ページ'), t('{n} ページ（1 ページ目を表示）', { n: r.frames }))
  // the pictures either side of it in the list, for the next arrow key (after this one: they never hold it up)
  for (const n of ctx.neighbors())
    if (!n.isDir && n.cloud !== 1 && formatKind(n.ext) === 'wic') void decode(n, px, ctx.key('ahead|' + n.path.toLowerCase()), false)
}

const FONT_SIZES = [12, 18, 24, 36, 48, 72]

/**
 * A font's own glyphs at several sizes, like Windows' font viewer. The bytes come over IPC and load as a FontFace
 * (Chromium's sanitizer rejects a broken font); it is dropped again when the preview moves on.
 */
export async function font(ctx: ViewCtx): Promise<void> {
  let face: FontFace
  const family = `pv-font-${Math.random().toString(36).slice(2)}`
  try {
    const data = await api.inspect.bytes(ctx.e.path, 64 * 1024 * 1024)
    if (!ctx.alive()) return
    face = new FontFace(family, data as Uint8Array<ArrayBuffer>)
    await face.load()
  } catch {
    if (ctx.alive()) await ctx.fallback(t('フォントを読み込めませんでした'))
    return
  }
  if (!ctx.alive()) return
  document.fonts.add(face)
  ctx.onLeave(() => document.fonts.delete(face))
  const box = el('div', 'pv-doc pv-font')
  box.style.fontFamily = `"${family}"`
  const block = (text: string, size: number): HTMLElement => {
    const d = el('div', 'pv-font-line', text)
    d.style.fontSize = `${size}px`
    return d
  }
  box.append(
    block('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 20),
    block('abcdefghijklmnopqrstuvwxyz', 20),
    block('0123456789 .,:;!?()[]{}&@#%$*+-=/', 20),
    block('あいうえお アイウエオ 永東京', 20)
  )
  for (const s of FONT_SIZES) {
    const row = el('div', 'pv-font-size')
    row.append(el('span', 'pv-font-pt', String(s)), block('The quick brown fox jumps over the lazy dog. 1234567890', s))
    box.append(row)
  }
  ctx.stage.append(box)
}
