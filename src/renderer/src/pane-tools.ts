// ファイルのツール and the pictures' own (0.14 F4 / F5): what is done to the selected files themselves — turned, converted,
// unblocked, hashed — apart from the list (pane.ts), which they need only for its selection and for reading itself
// again after the operation. (Out of pane.ts in R5's tidying, 2026-10-21: nothing changed in what they do.)
import type { Entry } from '@shared/types'
import { isMtpPath } from '@shared/mtp'
import { entriesFromBatch } from '@shared/rows'
import { t } from '@shared/i18n'
import { isPictureOrVideo, MEDIA_VIDEO_EXTS } from '@shared/formats'
import { api } from './api'
import { alert, confirm, infoToast, modal, ProgressToast } from './dialog'
import { baseName, joinPath, parentOf, uid, VIDEO_EXT } from './format'
import { convertDialog } from './image-dialog'
import { settings, type Tab } from './state'
import { pushUndo } from './undo'

/** What the tools ask of the list they act from */
export interface ToolPane {
  readonly tab: Tab
  readonly selectedEntries: Entry[]
  /** a place that takes no change (an archive shown as a folder): said, true */
  readOnly(): boolean
  /** the list read again after the operation, then `select` (when it still shows `dir` in `tab`) */
  afterOp(tab: Tab, dir: string, select: () => void): Promise<void>
  selectPaths(paths: string[]): void
  /** these of `tab`'s results read again (time, size), their rows made again */
  restatHits(tab: Tab, paths: string[]): Promise<void>
  /** inside an archive: `message` said, true */
  notInArchive(message: string): boolean
  /** on a portable MTP device: `message` said, true */
  notInMtp(message?: string): boolean
}

/**
 * Videos: Explorer draws their thumbnails in a film strip (it is the view's doing — Windows hands out the frame
 * alone), so they are told from photos at a glance. The containers known as video, and .ts / .mts (a camcorder's; a
 * TypeScript file gets no thumbnail and never gets here).
 */
export const FILM_EXTS = new Set([...VIDEO_EXT, ...MEDIA_VIDEO_EXTS, '.ts', '.mts'])
/** 画像を回転 (F4): the formats Windows can write again (a JPEG's turn is its orientation tag, when it has one) */
export const ROTATABLE = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.bmp', '.gif', '.tif', '.tiff', '.jxr', '.wdp'])
/** 画像を変換 (F4): a picture Windows' codecs read (not a video, not SVG: drawn by Chromium, no codec) */
export const isPicture = (ext: string): boolean => isPictureOrVideo(ext) && !FILM_EXTS.has(ext) && ext !== '.svg'

/** ブロックの解除 at most this many files at once (the main process takes no more) */
const UNBLOCK_MAX = 20_000
/** Every file below `root`, by フラット表示's walk in the main process (hidden folders as the list shows them), up to
 *  `max`: what ブロックの解除 does to a folder. */
function filesUnder(root: string, max: number): Promise<{ paths: string[]; truncated: boolean }> {
  return new Promise((resolve) => {
    const id = uid()
    const paths: string[] = []
    const end = (truncated: boolean): void => {
      offBatch()
      offDone()
      resolve({ paths, truncated })
    }
    const offBatch = api.search.onBatch((b) => {
      if (b.id === id) for (const e of entriesFromBatch(b)) if (!e.isDir) paths.push(e.path)
    })
    const offDone = api.search.onDone((d) => d.id === id && end(d.truncated))
    api.search.start({ id, root, query: '', maxResults: Math.max(1, max), includeHidden: settings.showHidden, mode: 'flat', useEverything: false }).catch(() => end(false))
  })
}

/** F4 (0.14): the selected pictures a quarter turn (a JPEG's orientation tag where it has one: nothing lost); Ctrl+Z
 *  turns them back */
export async function rotateSelected(p: ToolPane, cw: boolean): Promise<void> {
  if (p.readOnly() || p.notInMtp()) return
  if (p.selectedEntries.some((e) => isMtpPath(e.path))) return void infoToast(t('ポータブル デバイス上ではこの操作は使えません'), 3500)
  const files = p.selectedEntries.filter((e) => !e.isDir)
  const pics = files.filter((e) => ROTATABLE.has(e.ext.toLowerCase()))
  if (!pics.length) return void infoToast(t('回転できる画像（JPEG・PNG・BMP・GIF・TIFF）を選んでください'), 3000)
  // the rest left as they are, said (HEIC, RAW: passed over without a word: R5)
  const passed = files.length - pics.length
  const tab = p.tab
  const dir = tab.path
  const done: string[] = []
  const failed: string[] = []
  for (const e of pics) {
    try {
      await api.shell.rotateImage(e.path, cw)
      done.push(e.path)
    } catch (err) {
      failed.push(`${e.name}: ${(err as Error).message}`)
    }
  }
  if (done.length) pushUndo({ kind: 'rotate', paths: done, cw, label: cw ? t('右に回転') : t('左に回転') })
  if (failed.length) void alert(t('回転できなかった画像があります'), failed.join('\n'))
  // (done: said, as a conversion is — a picture whose list shows no thumbnail changed with nothing to see: R5)
  else if (done.length)
    infoToast(
      (done.length === 1 ? t('「{name}」を回転しました', { name: baseName(done[0]) }) : t('{n} 個の画像を回転しました', { n: done.length })) +
        (passed ? t('（回転できない形式の {n} 個はそのままです）', { n: passed }) : ''),
      passed ? 4000 : 2000
    )
  // a list of results (search, フラット表示, a label's items): its items are not read again with the folder — their
  // new time and size, so the rows' pictures are the new ones (the old picture stayed, and a second turn looked due: R5)
  if (tab.search && done.length) await p.restatHits(tab, done)
  // (the same names: the rows show the new pictures once the list is read again)
  await p.afterOp(tab, dir, () => p.selectPaths(done))
}

/** F5 (0.14): ブロックの解除 — the internet's mark taken off the selected files (asked first: it is what makes Windows
 *  warn before a downloaded program runs) */
export async function unblockSelected(p: ToolPane): Promise<void> {
  if (p.readOnly() || p.notInMtp()) return
  if (p.selectedEntries.some((e) => isMtpPath(e.path))) return void infoToast(t('ポータブル デバイス上ではこの操作は使えません'), 3500)
  const sel = p.selectedEntries
  const files = sel.filter((e) => !e.isDir).map((e) => e.path)
  // a folder: the files in it, all the way down (an extracted download is a folder of marked files — a folder did
  // nothing: R5). Found by フラット表示's walk, in the main process
  const dirs = sel.filter((e) => e.isDir)
  let cut = false
  if (dirs.length) {
    const slow = setTimeout(() => infoToast(t('フォルダーの中のファイルを数えています…'), 3000), 400)
    try {
      for (const d of dirs) {
        const r = await filesUnder(d.path, UNBLOCK_MAX - files.length)
        files.push(...r.paths)
        cut ||= r.truncated
        if (files.length >= UNBLOCK_MAX) break
      }
    } finally {
      clearTimeout(slow)
    }
  }
  if (!files.length) return void infoToast(dirs.length ? t('フォルダーの中にファイルがありません') : t('ファイルを選んでください'), 2500)
  const ok = await confirm(
    t('ブロックの解除'),
    t('{n} 個のファイルから「インターネットから入手した」印を外しますか？ 外すと、プログラムを開くときの Windows の警告や Office の保護ビューが出なくなります。入手元を信頼できるファイルだけにしてください。', { n: files.length }) +
      (cut ? '\n' + t('ファイルが多いため、先頭の {n} 個までを対象にします。', { n: UNBLOCK_MAX.toLocaleString() }) : ''),
    t('解除する')
  )
  if (!ok) return
  const r = await api.fs.unblock(files).catch((err: Error) => {
    void alert(t('ブロックを解除できませんでした'), err.message)
    return null
  })
  if (!r) return
  if (r.failed) void alert(t('ブロックを解除できませんでした'), t('{n} 個のファイルは変更できませんでした（使用中か、アクセスが拒否されました）', { n: r.failed }))
  infoToast(r.unblocked ? t('{n} 個のファイルのブロックを解除しました', { n: r.unblocked }) : t('ブロックされたファイルはありませんでした'), 2500)
}

/** F4 (0.14): 画像を変換 — new JPEG / PNG copies, upright, smaller if asked, beside the originals */
export async function convertSelected(p: ToolPane): Promise<void> {
  if (p.readOnly() || p.notInMtp()) return
  if (p.selectedEntries.some((e) => isMtpPath(e.path))) return void infoToast(t('ポータブル デバイス上ではこの操作は使えません'), 3500)
  const pics = p.selectedEntries.filter((e) => !e.isDir && e.cloud !== 1 && isPicture(e.ext))
  if (!pics.length) return void infoToast(t('変換する画像を選んでください'), 2500)
  const choice = await convertDialog(pics.length)
  if (!choice) return
  const tab = p.tab
  const dir = tab.path
  const ext = choice.format === 'png' ? '.png' : '.jpg'
  const made: Array<{ from: string; to: string; made: number; size: number }> = []
  const failed: string[] = []
  // progress, and a way to stop (100 photos ran with nothing on screen and no way out); the one being made finishes
  let stop = false
  const toast = pics.length > 1 ? new ProgressToast(t('画像を変換: {n} 個', { n: pics.length }), () => (stop = true)) : null
  for (const [k, e] of pics.entries()) {
    if (stop) break
    toast?.update(k, pics.length, e.name)
    const folder = parentOf(e.path) ?? dir
    // a JPEG made from a JPEG (made smaller, mostly): named for what it is — as "(2)" it read as a copy (R5)
    const stem = e.ext ? e.name.slice(0, e.name.length - e.ext.length) : e.name
    const base = e.ext.toLowerCase() === ext ? `${stem} (${choice.max ? `${choice.max}px` : choice.format === 'png' ? 'PNG' : 'JPEG'})` : stem
    let out: string | null = null
    for (let n = 1; n < 100 && !out; n++) {
      const name = n === 1 ? `${base}${ext}` : `${base} (${n})${ext}`
      const dest = joinPath(folder, name)
      try {
        await api.shell.convertImage({ path: e.path, dest, format: choice.format, max: choice.max, quality: choice.quality })
        out = dest
      } catch (err) {
        if (/EEXIST|already exists|既に存在/i.test((err as Error).message)) continue
        failed.push(`${e.name}: ${(err as Error).message}`)
        break
      }
    }
    if (out) made.push({ from: e.path, to: out, made: Date.now(), size: (await api.fs.stat(out))?.size ?? 0 })
  }
  if (toast) toast.finish(stop ? t('中止しました（{n} 個は作成済み）', { n: made.length }) : t('完了'))
  // one step for them all (one per picture filled the undo list and pushed out the steps before)
  if (made.length)
    pushUndo({
      kind: 'convert',
      items: made,
      format: choice.format,
      max: choice.max,
      quality: choice.quality,
      label: made.length === 1 ? t('変換: {name}', { name: baseName(made[0].to) }) : t('変換 {n} 件', { n: made.length })
    })
  if (failed.length) void alert(t('変換できなかった画像があります'), failed.join('\n'))
  if (made.length && !toast) infoToast(t('{n} 個の画像を作りました', { n: made.length }))
  await p.afterOp(tab, dir, () => p.selectPaths(made.map((m) => m.to)))
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * A file's SHA-256 (to compare with the one a download page gives): computed with a progress toast that can stop it,
 * then shown to copy. An online-only file would be downloaded for it: asked first.
 */
export async function computeHash(p: ToolPane, e: Entry | null): Promise<void> {
  if (!e || e.isDir || p.notInArchive(t('書庫の中の項目のハッシュは計算できません。取り出してから計算してください'))) return
  if (isMtpPath(e.path)) {
    infoToast(t('ポータブル デバイス上ではハッシュを計算できません'), 3500)
    return
  }
  if (e.cloud === 1 && !(await confirm(t('クラウドにのみあるファイルです'), t('ハッシュを計算するにはダウンロードが必要です。続けますか？'), t('続ける')))) return
  const id = uid()
  const toast = new ProgressToast(t('SHA-256 を計算: {name}', { name: e.name }), () => void api.fs.cancel(id))
  toast.update(0, 1, e.name)
  let hex: string
  try {
    hex = await api.fs.hash({ id, path: e.path })
  } catch (err) {
    const msg = (err as Error).message
    toast.finish(msg === t('中止しました') ? msg : t('エラー: {msg}', { msg }), msg !== t('中止しました'))
    return
  }
  toast.finish(t('完了'))
  // 照合: the value the download page gave, pasted — said whether it is the same (case and spaces do not count)
  const expected = el('input', 'input hash-expected', { placeholder: t('照合する値を貼り付け（任意）'), spellcheck: 'false', 'aria-label': t('照合する値') })
  const verdict = el('div', 'hash-verdict', { role: 'status' })
  expected.addEventListener('input', () => {
    const v = expected.value.replace(/\s+/g, '').toLowerCase()
    verdict.className = 'hash-verdict' + (!v ? '' : v === hex.toLowerCase() ? ' ok' : ' bad')
    verdict.textContent = !v ? '' : v === hex.toLowerCase() ? t('一致しました') : t('一致しません')
  })
  const r = await modal({
    title: 'SHA-256',
    wide: true,
    body: (c) => c.append(el('p', 'dialog-text', {}, e.name), el('code', 'hash-value', {}, hex), expected, verdict),
    buttons: [
      { label: t('コピー'), value: 'copy', primary: true },
      { label: t('閉じる'), value: 'close' }
    ]
  })
  if (r === 'copy') await api.shell.copyText(hex)
}
