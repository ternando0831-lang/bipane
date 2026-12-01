import type { DecodedImage, Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { formatKind } from '@shared/formats'
import { api } from '../api'
import { fileUrl } from '../format'
import { listedThumb } from '../thumbs'
import { el, type ViewCtx } from './ctx'

const CANNOT_PLAY = (): string => t('このアプリでは再生できない形式です')

/**
 * The picture in the stage: in place of the one before (kept while this one was decoded, stepping with the arrows),
 * or added.
 */
export function putPicture(stage: HTMLElement, img: HTMLImageElement): void {
  const prev = stage.querySelector(':scope > .pv-prev')
  if (prev && prev !== img) prev.replaceWith(img)
  else if (!img.isConnected) stage.append(img)
}

// the volume and 消音 last set on a player: the next file plays at it (each came at 100%, sound on)
const VOLUME_KEY = 'explore-me:volume'
let volume = ((): { v: number; muted: boolean } => {
  try {
    const s = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? 'null') as { v?: unknown; muted?: unknown } | null
    return { v: typeof s?.v === 'number' && s.v >= 0 && s.v <= 1 ? s.v : 1, muted: s?.muted === true }
  } catch {
    return { v: 1, muted: false }
  }
})()

/**
 * Video / audio Chromium may play. Tried first: when it cannot (the container or codec is not in Chromium, or a video
 * decodes with no picture — Theora, HEVC without the hardware), the player goes and Windows' thumbnail and details
 * stand in, with a button to open it in its own app. A song plays under its album art (Windows' thumbnail of it).
 */
export function playable(ctx: ViewCtx, video: boolean): void {
  const player = (tag: 'video' | 'audio'): HTMLMediaElement => {
    const m = el(tag, 'pv-media')
    m.controls = true
    m.preload = 'metadata'
    // (the menu's ダウンロード did nothing: downloads are stopped in this app)
    m.setAttribute('controlslist', 'nodownload')
    m.volume = volume.v
    m.muted = volume.muted
    m.addEventListener('volumechange', () => {
      volume = { v: m.volume, muted: m.muted }
      try {
        localStorage.setItem(VOLUME_KEY, JSON.stringify(volume))
      } catch {
        /* a convenience only */
      }
    })
    // クイックルック: it plays as it comes up, and Tab reaches its controls (Space there plays and pauses)
    if (ctx.quickLook) {
      m.autoplay = true
      m.tabIndex = 0
    }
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
  // the sound alone, under Windows' thumbnail (a song's album art); one that will not play either gives its box up to
  // the plain one
  const soundOnly = (note: string | null): void => {
    const a = player('audio')
    a.addEventListener('error', () => {
      const box = a.closest('.pv-fallback')
      giveUp(a)
      box?.remove()
    })
    void ctx.fallback(note, !!note, a)
  }
  if (!video) return soundOnly(null)
  const m = player('video')
  m.addEventListener('error', () => giveUp(m))
  m.addEventListener('loadedmetadata', () => {
    if (!ctx.alive() || !(m instanceof HTMLVideoElement)) return
    if (m.videoWidth) return ctx.row(t('寸法'), `${m.videoWidth} × ${m.videoHeight}`, 'System.Image.Dimensions')
    // no picture Chromium can decode (Theora, HEVC without the hardware) — or a sound-only .mp4 / .webm: the sound
    // plays (said so: "映像は再生できません" read as a broken video for a file that has none)
    drop(m)
    soundOnly(t('音声のみを再生します'))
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
function decode(e: Entry, px: number, key: string, urgent: boolean, alive?: () => boolean): Promise<DecodedImage> {
  const k = decodeKey(e, px)
  const hit = decoded.get(k)
  if (hit) {
    decoded.delete(k) // most recent last
    decoded.set(k, hit)
    return Promise.resolve(hit)
  }
  // already on its way (decoded ahead): wait for that one; if it was dropped before it started, ask again only if caller is still alive
  const running = decoding.get(k)
  if (running) return running.then((r) => (r.cancelled && alive?.() !== false ? decode(e, px, key, urgent, alive) : r))
  const p = api.inspect
    .image({ key, path: e.path, px, urgent })
    .then((r) => {
      if (r.url) {
        decoded.set(k, r)
        while (decoded.size > DECODED_MAX) decoded.delete(decoded.keys().next().value!)
      }
      return r
    })
    .finally(() => {
      if (decoding.get(k) === p) decoding.delete(k)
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
  img.dataset['path'] = e.path
  img.addEventListener('dblclick', () => {
    const p = img.dataset['path']
    if (p) void api.shell.open(p)
  })
  // (stepping from a picture: it takes that one's place without fading in)
  if (ctx.stage.querySelector(':scope > .pv-prev')) img.classList.add('instant')
  if (!decoded.has(decodeKey(e, px))) {
    // while it is decoded: the list's thumbnail of it, or the one Windows has cached (a few ms), shown soft
    const listed = listedThumb(e)
    const soft = (url: string): void => {
      img.src = url
      img.classList.add('pv-placeholder')
      putPicture(ctx.stage, img)
    }
    if (listed) soft(listed)
    else
      void api.thumb.get({ key: ctx.key('ph'), path: e.path, px: 256, cacheOnly: true, urgent: true }).then((th) => {
        if (ctx.alive() && th.url && !img.src) soft(th.url)
      })
  }
  const r = await decode(e, px, ctx.key('img'), true, ctx.alive)
  if (!ctx.alive() || r.cancelled) return
  if (!r.url) {
    img.remove()
    return ctx.fallback(t('この形式の画像を表示できませんでした'))
  }
  img.src = r.url
  img.classList.remove('pv-placeholder')
  putPicture(ctx.stage, img)
  if (r.w && r.h) {
    ctx.row(t('寸法'), `${r.w} × ${r.h}`, 'System.Image.Dimensions')
    // its own size (decoded to fit, it is smaller): クイックルックの等倍 shows it at this size
    img.dataset['w'] = String(r.w)
    img.dataset['h'] = String(r.h)
  }
  if (r.frames && r.frames > 1) ctx.row(t('ページ'), t('{n} ページ（1 ページ目を表示）', { n: r.frames }))
  // the pictures either side of it in the list, for the next arrow key (after this one: they never hold it up)
  const near = new Set([decodeKey(e, px)])
  const next: Entry[] = []
  for (const n of ctx.neighbors())
    if (!n.isDir && n.cloud !== 1 && formatKind(n.ext) === 'wic') {
      near.add(decodeKey(n, px))
      next.push(n)
    }
  const gone = [...ahead].filter(([k]) => !near.has(k))
  for (const [k] of gone) ahead.delete(k)
  if (gone.length) void api.thumb.cancel(gone.map(([, key]) => key))
  for (const n of next) {
    const k = decodeKey(n, px)
    if (decoded.has(k) || decoding.has(k)) continue
    const key = 'pv|ahead|' + k
    ahead.set(k, key)
    void decode(n, px, key, false, () => ahead.get(k) === key)
      .catch(() => undefined)
      .finally(() => ahead.get(k) === key && ahead.delete(k))
  }
}
/** the neighbours being decoded ahead (decodeKey → the helper's key), not under the keys of the picture on show: the
 *  arrow key onto one cancelled it mid-decode as the preview left the one before, and it was decoded again (a RAW:
 *  0.3 s twice, R5). Those no longer next to the one on show are cancelled when it changes */
const ahead = new Map<string, string>()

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
