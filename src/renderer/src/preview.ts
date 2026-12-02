import type { Entry, FileDetail, FolderPeek } from '@shared/types'
import { isMtpPath } from '@shared/mtp'
import { t } from '@shared/i18n'
import { formatKind } from '@shared/formats'
import { api } from './api'
import { baseName, fileUrl, formatDate, formatSize, parentOf, typeLabel } from './format'
import { iconEl } from './icons'
import { folderSize, onSizeUpdate, requestSize, type FolderSize } from './dirsize'
import { listedThumb } from './thumbs'
import { renderMarkdown } from './markdown'
import { localTarget } from './mdlinks'
import { settings } from './state'
import { tune } from './tune'
import { EASE, motionOk } from './motion'
import { button, el, type ViewCtx } from './viewers/ctx'
import { font, playable, putPicture, unplayable, wicImage } from './viewers/media'
import { archive } from './viewers/archive'
import { docx, pptx, xlsx } from './viewers/office'
import { epub, odf } from './viewers/books'
import { cert, exe, internetShortcut, shortcut } from './viewers/info'
import { csv, html, json, notebook, rtf } from './viewers/textual'

/** Windows' details that repeat what the preview already says (name, type, size, modified, where). */
const NAME_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const DETAIL_SKIP = new Set([
  'System.ItemNameDisplay', 'System.FileName', 'System.ItemTypeText', 'System.ItemType', 'System.Size', 'System.DateModified',
  'System.ItemFolderPathDisplay', 'System.ItemPathDisplay', 'System.DateAccessed', 'System.FileAttributes'
])

export class Preview {
  private head = el('div', 'pv-head')
  private stage = el('div', 'pv-stage')
  private meta = el('div', 'pv-meta')
  private current: Entry | null = null
  private seq = 0
  /** what to undo when the preview moves on (a listing to cancel, a font to drop) */
  private leaving: Array<() => void> = []
  /** the helper's queue keys of this file's requests (cancelled when the preview moves on) */
  private keys: string[] = []
  /** a link in a Markdown document points at a local file / folder: show it in the list */
  onReveal: ((path: string) => void) | null = null
  /** the items next to the one on show (decoded ahead: the next arrow key finds them ready) */
  neighbors: ((e: Entry) => Entry[]) | null = null
  /** a folder shows its first items (the preview pane); クイックルック turns it off: Space is for looking at files, and a
   *  folder there shows its icon and what is known about it, as PowerToys Peek does (the user's choice, 2026-10-04) */
  folderContents = true
  /** クイックルック's stage: a video or a song plays as it comes up (as macOS's Quick Look and Peek do), and its player
   *  is one of the controls Tab goes round. The preview pane waits for a click: it follows every arrow key */
  quickLook = false
  /** where 整形 ↔ ソース goes (クイックルック's bar: its stage has no header); the header when null */
  toggleHost: HTMLElement | null = null
  /** what is picked in the list when it is more than the item on show: said above the details */
  private picked: { count: number; bytes: number; files: number } | null = null
  private pickedRow = el('div', 'pv-picked')

  constructor(private root: HTMLElement) {
    root.append(this.head, this.stage, this.meta)
    onSizeUpdate((p, s) => {
      if (this.current?.isDir && !isMtpPath(this.current.path) && this.current.path.toLowerCase() === p.toLowerCase()) this.drawSize(this.current.path, s)
    })
  }
  private sizeCell = el('div', 'pv-v')

  /** what was asked for (a closing pane stays in the DOM while it shrinks) */
  private shown = false
  private sliding: Animation | null = null
  get visible(): boolean {
    return this.shown
  }
  /**
   * Open / close the pane, its width sliding between 0 and its own; resolves when it has settled. `redraw` false: the
   * caller shows its own item next (クイックルック) — the one shown last time is not drawn again first (it may be a
   * big document read for nothing, or a file that went online-only since that Entry was made).
   */
  setVisible(on: boolean, animate = true, redraw = true): Promise<void> {
    const r = this.root
    const wasOpen = !r.hidden
    // toggled again half-way: carry on from the width it has reached instead of jumping to either end
    const mid = this.sliding && !r.hidden ? r.getBoundingClientRect().width : null
    this.shown = on
    this.sliding?.cancel()
    this.sliding = null
    if (on) {
      r.hidden = false
      if (redraw) void this.show(this.current, true)
    } else {
      // hidden (or クイックルック closed): what the file on show still has running stops now — an archive being
      // listed, a font added to the page, requests to the helper — not when the next file comes along
      this.releaseMedia()
      this.seq++
      this.moveOn()
    }
    if (!animate || !motionOk() || (mid === null && (wasOpen === on || (!on && r.hidden)))) {
      r.hidden = !on
      r.classList.remove('sliding')
      return Promise.resolve()
    }
    // the content keeps its full width and is clipped, so it slides in rather than re-wrapping every frame
    const w = r.offsetWidth
    const from = mid ?? (on ? 0 : w)
    r.style.setProperty('--pv-w', `${w}px`)
    r.classList.add('sliding')
    const frames = [
      { width: `${from}px`, opacity: w ? Math.min(1, from / w) : 0 },
      { width: on ? `${w}px` : '0px', opacity: on ? 1 : 0 }
    ]
    const a = r.animate(frames, { duration: on ? 240 : 200, easing: EASE, fill: 'forwards' })
    this.sliding = a
    return a.finished.then(
      () => {
        r.hidden = !on
        r.classList.remove('sliding')
        a.cancel()
        if (this.sliding === a) this.sliding = null
      },
      // cancelled by the next toggle, which takes over: the class is its business now (this runs after it started)
      () => {
        if (!this.sliding) r.classList.remove('sliding')
      }
    )
  }

  /** Stop playback and drop the file handle before a media element leaves the DOM; otherwise the file
   *  stays locked (delete / move fail with "使用中") and audio keeps playing invisibly. */
  releaseMedia(): void {
    for (const m of this.stage.querySelectorAll<HTMLMediaElement>('video, audio')) {
      m.pause()
      m.removeAttribute('src')
      m.load()
      this.released = true
    }
  }
  private released = false
  /** The operation that needed the file let go of was cancelled or failed: bring the player back. */
  resumeMedia(): void {
    if (!this.released) return
    this.released = false
    void this.show(this.current, true)
  }
  /** After an operation that may or may not have touched the file on show (an undo): play it again if it is still
   *  where it was; if it went away, the list's next cursor change shows what is there now. */
  async resumeIfPresent(): Promise<void> {
    const e = this.current
    if (!this.released || !e) return
    if (await api.fs.exists(e.path)) {
      if (this.current === e) this.resumeMedia()
    }
  }

  /** Leave the file on show: cancel what it still has running, undo what it added to the page. */
  private moveOn(): void {
    for (const fn of this.leaving.splice(0)) {
      try {
        fn()
      } catch {
        /* best effort */
      }
    }
    if (this.keys.length) void api.thumb.cancel(this.keys.splice(0))
  }

  /** what the empty stage says instead of 「ファイルを選ぶと…」 (the recycle bin page: there is nothing it shows) */
  private emptyText: string | null = null
  /** Nothing to show, and `text` says why — the stage drawn again when that changes. */
  setEmptyText(text: string | null): void {
    if (text === this.emptyText) return
    this.emptyText = text
    if (!this.current && this.visible) void this.show(null, true)
  }

  async show(e: Entry | null, force = false): Promise<void> {
    const same = !!e && !!this.current && e.path === this.current.path && e.mtime === this.current.mtime && e.size === this.current.size
    if (!force && (same || (!e && !this.current))) return
    const before = this.current
    this.current = e
    if (!this.visible) return
    const my = ++this.seq
    this.moveOn()
    this.releaseMedia()
    this.released = false
    // the same file drawn again (it grew: a log being written; or played again after an operation): where it was read
    // stays — it went back to the top. Another item starts at the top (one from the folders seen lately is drawn at once,
    // and came up scrolled as far as the one before)
    const again = !!e && !!before && e.path === before.path
    const scrolled = again ? this.stage.scrollTop : 0
    // the details keep their height until this item's come in: stepping through photos, the box shrank to three rows
    // and grew back, and the picture above it moved each time
    const metaH = e && before && this.meta.childElementCount ? this.meta.offsetHeight : 0
    // stepping from a picture to a picture: the one before stays until this one is ready (or the list's thumbnail of this
    // one stands in) — the stage went blank and faded in for every arrow key
    const downloaded = !!e && this.download.has(e.path.toLowerCase())
    const kind = e && !e.isDir && !e.virt && !isMtpPath(e.path) && (e.cloud !== 1 || downloaded) ? formatKind(e.ext) : null
    const prevPic = kind === 'image' || kind === 'wic' ? this.stage.querySelector<HTMLImageElement>(':scope > img.pv-image') : null
    this.head.replaceChildren()
    this.toggleHost?.replaceChildren()
    if (prevPic) {
      for (const c of [...this.stage.children]) if (c !== prevPic) c.remove()
      prevPic.classList.add('pv-prev')
      if (e) prevPic.dataset['path'] = e.path
    } else this.stage.replaceChildren()
    this.stage.scrollTop = scrolled
    this.meta.replaceChildren()
    this.meta.style.minHeight = metaH ? `${metaH}px` : ''
    if (metaH) setTimeout(() => this.releaseMeta(my), 800)
    if (!e) {
      this.head.append(el('div', 'pv-name muted', t('プレビュー')))
      this.stage.append(el('div', 'pv-empty', this.emptyText ?? t('ファイルを選ぶとここにプレビューが出ます')))
      return
    }
    // a file that takes its time (a network share, a big document): said, rather than an empty stage for seconds
    const loading = setTimeout(() => {
      if (my === this.seq && !this.stage.childElementCount) this.stage.append(el('div', 'pv-empty pv-loading', t('読み込み中…')))
    }, 400)
    this.leaving.push(() => clearTimeout(loading))
    // header: icon, name, size
    this.head.append(iconEl(e), el('div', 'pv-name', e.name))
    if (!e.isDir) this.head.append(el('span', 'pv-size', formatSize(e.size)))
    const rows = el('div', 'pv-rows')
    const shownKeys = new Set<string>()
    // 寸法 has its place, under 場所: it came from the picture or from Windows' details, whichever was first, and moved
    // with that
    const dims = kind === 'image' || kind === 'wic' || kind === 'video' ? [el('div', 'pv-k', t('寸法')), el('div', 'pv-v')] : null
    // a row for a Windows property (`key`) appears once: from the viewer or from Windows' details, whichever is first
    const addRow = (k: string, v: string, key?: string): void => {
      if (key && shownKeys.has(key)) return
      if (key) shownKeys.add(key)
      if (key === 'System.Image.Dimensions' && dims) {
        dims[1].textContent = v
        for (const d of dims) d.hidden = false
        return
      }
      rows.append(el('div', 'pv-k', k), el('div', 'pv-v', v))
    }
    addRow(t('種類'), typeLabel(e)) // Windows' own type name, as in the 種類 column
    addRow(t('更新日時'), formatDate(e.mtime))
    // the path wraps after its \ where it can (it broke anywhere: "bip|ane-e2e"); <wbr> leaves the copied text as it is
    const where = el('div', 'pv-v')
    e.path.split(/(?<=\\)/).forEach((part, i) => (i ? where.append(document.createElement('wbr'), part) : where.append(part)))
    rows.append(el('div', 'pv-k', t('場所')), where)
    if (dims) {
      for (const d of dims) d.hidden = true
      rows.append(...dims)
    }
    this.drawPicked()
    this.meta.append(this.pickedRow, rows)

    // inside an archive there is no file to read: what the archive says about it
    if (e.virt) {
      this.releaseMeta(my)
      if (!e.isDir && e.packed !== undefined) addRow(t('圧縮後のサイズ'), formatSize(e.packed))
      if (e.encrypted) addRow(t('状態'), t('パスワード付き'))
      this.stage.append(el('div', 'pv-empty', e.isDir ? t('書庫の中のフォルダーです') : t('書庫の中のファイルです。開くと一時フォルダーに取り出して開きます')))
      return
    }
    if (e.isDir) {
      this.showFolder(e, my, rows)
      return
    }
    // portable devices (MTP/WPD): cannot load file:/// directly; text-like small files use fs:readHead, media/binaries
    // show the device's own shell thumbnail without downloading huge files over USB
    if (isMtpPath(e.path)) {
      this.releaseMeta(my)
      const k = formatKind(e.ext)
      const ctx = this.context(e, my, addRow)
      if ((k === 'markdown' || k === 'json' || k === 'csv' || k === 'ipynb' || k === null) && e.size <= 256 * 1024) {
        try {
          if (k === 'markdown') await this.markdown(ctx)
          else if (k === 'json' && (await json(ctx))) return
          else if (k === 'csv') await csv(ctx)
          else if (k === 'ipynb' && (await notebook(ctx))) return
          else await this.text(ctx)
          return
        } catch {
          if (!ctx.alive()) return
          this.stage.replaceChildren()
        }
      }
      await this.shellThumb(e, my, t('ポータブル デバイス上のファイルです。開くと一時フォルダーに取り出して開きます'), 512)
      return
    }
    if (e.cloud) addRow(t('状態'), CLOUD_LABEL[e.cloud])
    const ctx = this.context(e, my, addRow)
    if (e.cloud === 1 && !this.download.has(e.path.toLowerCase())) {
      // online-only: reading it for a preview (or for its details) would download it. Show what Windows has cached,
      // and ask.
      this.releaseMeta(my)
      const box = el('div', 'pv-empty pv-cloud')
      box.append(
        el('div', '', t('クラウドにのみあるファイルです')),
        button(t('表示する（ダウンロードされます）'), () => {
          this.download.add(e.path.toLowerCase())
          void this.show(e, true)
        })
      )
      this.stage.append(box)
      void this.shellThumb(e, my, null, 300)
      return
    }
    // Windows' own details (duration, camera, author…) come in beside whatever the viewer shows
    void this.details(e, my, addRow)
    try {
      await this.render(ctx)
      if (scrolled && ctx.alive()) this.stage.scrollTop = scrolled
    } catch {
      // a viewer that could not read the file (an empty "new document", a broken zip): what it drew so far goes,
      // Windows' thumbnail and details stay
      if (!ctx.alive()) return
      this.releaseMedia()
      this.stage.replaceChildren()
      for (const b of (this.toggleHost ?? this.head).querySelectorAll('.pv-toggle')) b.remove()
      await ctx.fallback(t('読み込めませんでした'))
    }
  }

  /** The details may take their own height again (this item's came in, or they were not coming). */
  private releaseMeta(my: number): void {
    if (my === this.seq) this.meta.style.minHeight = ''
  }

  /**
   * What is picked in the list, when it is more than the one item on show: its count and size above the details (the
   * preview shows the item under the cursor — for the photo being looked at among those picked). Kept up to date
   * without drawing the item again.
   */
  setPicked(p: { count: number; bytes: number; files: number } | null): void {
    const was = this.picked
    this.picked = p && p.count > 1 ? p : null
    if (was?.count === this.picked?.count && was?.bytes === this.picked?.bytes) return
    this.drawPicked()
  }
  private drawPicked(): void {
    const p = this.picked
    this.pickedRow.hidden = !p
    if (!p) return void this.pickedRow.replaceChildren()
    this.pickedRow.textContent = p.files
      ? t('{n} 個の項目を選択中（ファイルの合計 {size}）', { n: p.count.toLocaleString(), size: formatSize(p.bytes) })
      : t('{n} 個の項目を選択中', { n: p.count.toLocaleString() })
  }

  /** The viewer for the file's kind; anything unknown is looked at: text, or Windows' thumbnail. */
  private async render(ctx: ViewCtx): Promise<void> {
    const e = ctx.e
    switch (formatKind(e.ext)) {
      case 'image':
        return this.image(ctx)
      case 'wic':
        return wicImage(ctx)
      case 'video':
        return playable(ctx, true)
      case 'audio':
        return playable(ctx, false)
      case 'media':
        return unplayable(ctx)
      case 'pdf': {
        // Chromium's built-in viewer (webPreferences.plugins); the frame owns the keyboard while focused
        const f = el('iframe', 'pv-pdf')
        f.src = fileUrl(e.path) + '#toolbar=0'
        f.tabIndex = -1
        this.stage.append(f)
        return
      }
      case 'markdown':
        return this.markdown(ctx)
      case 'html':
        return html(ctx)
      case 'font':
        return font(ctx)
      case 'archive':
        return archive(ctx)
      case 'office':
        return /^\.(docx|docm|dotx|dotm)$/.test(e.ext) ? docx(ctx) : /^\.xl/.test(e.ext) ? xlsx(ctx) : pptx(ctx)
      case 'odf':
        return odf(ctx)
      case 'epub':
        return epub(ctx)
      case 'exe':
        return exe(ctx)
      case 'shortcut':
        return shortcut(ctx)
      case 'url':
        return internetShortcut(ctx)
      case 'csv':
        return csv(ctx)
      case 'rtf':
        return rtf(ctx)
      case 'cert':
        if (await cert(ctx)) return
        break
      case 'json':
        if (await json(ctx)) return
        break
      case 'ipynb':
        if (await notebook(ctx)) return
        break
    }
    if (ctx.alive()) await this.text(ctx)
  }

  private context(e: Entry, my: number, addRow: (k: string, v: string, key?: string) => void): ViewCtx {
    const alive = (): boolean => my === this.seq
    return {
      e,
      stage: this.stage,
      head: this.head,
      row: (k, v, key) => {
        if (alive()) addRow(k, v, key)
      },
      alive,
      onLeave: (fn) => {
        if (alive()) this.leaving.push(fn)
        else fn()
      },
      fallback: async (note, open, extra) => {
        if (!alive()) return
        // (the picture before this one, kept while this one was tried as a picture)
        for (const p of this.stage.querySelectorAll(':scope > .pv-prev')) p.remove()
        const box = el('div', 'pv-fallback')
        if (note) box.append(el('div', 'pv-empty', note))
        if (extra) box.append(extra)
        if (open) box.append(button(t('既定のアプリで開く'), () => void api.shell.open(e.path)))
        this.stage.append(box)
        await this.shellThumb(e, my, null, this.stagePx(), box)
      },
      toggle: (a, b) => {
        b.hidden = true
        const btn = button(t('ソース'), () => {
          const raw = !b.hidden
          b.hidden = raw
          a.hidden = !raw
          btn.textContent = raw ? t('ソース') : t('整形')
        }, 'pv-btn pv-toggle')
        ;(this.toggleHost ?? this.head).append(btn)
      },
      quickLook: this.quickLook,
      px: () => this.stagePx(),
      key: (tag) => {
        const k = `pv|${tag}|${e.path.toLowerCase()}|${e.mtime}|${my}`
        this.keys.push(k)
        return k
      },
      reveal: (p) => this.onReveal?.(p),
      neighbors: () => this.neighbors?.(e) ?? []
    }
  }

  /** The stage's longer side in device pixels (what a decoded picture / Windows' thumbnail should be made at). */
  private stagePx(): number {
    const r = this.stage.getBoundingClientRect()
    const css = Math.max(r.width, r.height, 240)
    return Math.round(Math.min(css * (window.devicePixelRatio || 1), 2560))
  }

  /**
   * Pictures Chromium draws; one it cannot after all (a broken or unusual variant) goes to Windows' codecs. Stepping
   * from a picture, the one before stays — with the list's thumbnail of this one in it at once — until this one is
   * decoded, and it comes in without fading (it went blank, then faded in, for every arrow key).
   */
  private image(ctx: ViewCtx): void {
    const e = ctx.e
    const img = el('img', 'pv-image')
    img.alt = e.name
    img.dataset['path'] = e.path
    let failed = false
    img.addEventListener('load', () => ctx.row(t('寸法'), `${img.naturalWidth} × ${img.naturalHeight}`, 'System.Image.Dimensions'))
    img.addEventListener('error', () => {
      failed = true
      if (!ctx.alive()) return
      img.remove()
      void wicImage(ctx).catch(() => {
        if (ctx.alive()) void ctx.fallback(t('読み込めませんでした'))
      })
    })
    img.addEventListener('dblclick', () => {
      const p = img.dataset['path']
      if (p) void api.shell.open(p)
    })
    img.src = fileUrl(e.path)
    const prev = this.stage.querySelector<HTMLImageElement>(':scope > img.pv-prev')
    if (!prev) return void this.stage.append(img)
    prev.dataset['path'] = e.path
    img.classList.add('instant')
    const listed = listedThumb(e)
    if (listed) {
      prev.src = listed
      prev.classList.add('pv-placeholder', 'instant')
    } else {
      // no thumbnail of it in the list (詳細): the picture before fades while this one decodes — it stood under the new
      // name, as if it were this one (R5) — and Windows' cached one stands in when it has it (a few ms)
      prev.classList.add('pv-stale')
      void api.thumb.get({ key: ctx.key('ph'), path: e.path, px: 256, cacheOnly: true, urgent: true }).then((th) => {
        if (!ctx.alive() || !th.url || !prev.isConnected || img.isConnected) return
        prev.src = th.url
        prev.classList.remove('pv-stale')
        prev.classList.add('pv-placeholder', 'instant')
      })
    }
    void img.decode().then(
      () => {
        if (ctx.alive() && !failed && prev.isConnected) putPicture(this.stage, img)
      },
      () => undefined // (the error event takes it from here: Windows' codecs)
    )
  }

  private async markdown(ctx: ViewCtx): Promise<void> {
    const e = ctx.e
    try {
      const r = await api.fs.readHead(e.path, 256 * 1024)
      if (!ctx.alive()) return
      const dir = parentOf(e.path) ?? ''
      // local pictures load only once their files are known not to be online-only (OneDrive would download each one)
      const local = new Map<string, string>() // file URL → path
      const rendered = renderMarkdown(r.text, {
        deferImages: true,
        resolve: (href) => {
          if (/^data:image\//i.test(href)) return href
          const p = localTarget(dir, href, true)
          if (!p) return null // web images are blocked by the CSP anyway; network paths never load
          const url = fileUrl(p)
          local.set(url, p)
          return url
        },
        onLink: (href) => {
          if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
            window.open(href) // main hands it to the browser / mail app
            return
          }
          // a file next to the document: show it in the list, never run it (a README linking to setup.exe
          // must not start it on one click)
          const p = localTarget(dir, href)
          if (p) ctx.reveal(p)
        }
      })
      const source = el('pre', 'pv-text', r.text)
      this.stage.append(rendered, source)
      if (r.truncated) this.stage.append(el('div', 'pv-more', t('… 先頭 256 KB のみ表示')))
      ctx.toggle(rendered, source)
      void this.loadMarkdownImages(ctx, rendered, local)
    } catch {
      if (ctx.alive()) this.stage.append(el('div', 'pv-empty', t('読み込めませんでした')))
    }
  }

  /** Give a rendered Markdown's pictures their sources: data: ones at once, files once they are known to be on this
   *  PC (an online-only one says so instead of being downloaded). */
  private async loadMarkdownImages(ctx: ViewCtx, root: HTMLElement, local: Map<string, string>): Promise<void> {
    const imgs = [...root.querySelectorAll<HTMLImageElement>('img[data-src]')]
    const files = imgs.filter((i) => local.has(i.dataset['src']!))
    for (const i of imgs) if (!local.has(i.dataset['src']!)) i.src = i.dataset['src']!
    if (!files.length) return
    let states: number[]
    try {
      states = await api.fs.cloud(files.map((i) => local.get(i.dataset['src']!)!))
    } catch {
      return // not known: leave them out
    }
    if (!ctx.alive()) return
    files.forEach((img, k) => {
      if (states[k] === 1) img.replaceWith(el('span', 'md-img-cloud', t('（クラウドにのみある画像: {name}）', { name: img.alt || baseName(local.get(img.dataset['src']!)!) })))
      else img.src = img.dataset['src']!
    })
  }

  /** Whatever it is called, text shows as text; anything else gets Windows' thumbnail and details. */
  private async text(ctx: ViewCtx): Promise<void> {
    try {
      const r = await api.fs.readHead(ctx.e.path, tune.textPreviewKB * 1024)
      if (!ctx.alive()) return
      if (r.binary) return ctx.fallback(t('プレビューに対応していない形式です'))
      this.stage.append(el('pre', 'pv-text', r.text))
      if (r.encoding && r.encoding !== 'UTF-8') ctx.row(t('文字コード'), r.encoding)
      // (高度な設定 → テキストのプレビューで読む量: said as it is set)
      if (r.truncated) this.stage.append(el('div', 'pv-more', t('… 先頭 {n} KB のみ表示', { n: tune.textPreviewKB })))
    } catch {
      if (ctx.alive()) this.stage.append(el('div', 'pv-empty', t('読み込めませんでした')))
    }
  }

  /** Windows' details for the file (Explorer's details pane), under the preview's own rows. */
  private async details(e: Entry, my: number, addRow: (k: string, v: string, key?: string) => void): Promise<void> {
    const key = `pv|details|${e.path.toLowerCase()}|${e.mtime}|${my}`
    this.keys.push(key)
    let list: FileDetail[] | null
    try {
      list = await api.inspect.details({ key, path: e.path })
    } catch {
      return this.releaseMeta(my)
    }
    if (my !== this.seq) return
    if (!list) return this.releaseMeta(my)
    // a video's frame size is one 寸法, said as the picture's is (two rows of Windows' own, and the same again when the
    // player had said it first)
    const frame = { w: '', h: '' }
    for (const d of list) {
      if (DETAIL_SKIP.has(d.key)) continue
      if (d.key === 'System.Video.FrameWidth') frame.w = d.value
      else if (d.key === 'System.Video.FrameHeight') frame.h = d.value
      // (Windows' "4032 x 3024" under its own name: the same words as the picture's own row)
      else if (d.key === 'System.Image.Dimensions') addRow(t('寸法'), d.value.replace(/\s*[x×]\s*/i, ' × '), d.key)
      else addRow(d.label, d.ms !== undefined ? formatDate(d.ms) : d.value, d.key)
    }
    if (frame.w && frame.h) addRow(t('寸法'), `${frame.w} × ${frame.h}`, 'System.Image.Dimensions')
    this.releaseMeta(my)
  }

  private showFolder(e: Entry, my: number, rows: HTMLElement): void {
    if (!this.folderContents) {
      // クイックルック: the folder's own picture as Windows draws it (what is in it, when it has pictures), the icon until
      // it comes
      const icon = iconEl(e, 128)
      icon.classList.add('pv-folder-icon')
      this.stage.append(icon)
      const key = `pv|dir|${e.path.toLowerCase()}|${e.mtime}|${my}`
      this.keys.push(key)
      void api.thumb.get({ key, path: e.path, px: 256, cacheOnly: e.cloud === 1, urgent: true }).then((r) => {
        if (my !== this.seq || !r.url || !icon.isConnected) return
        const img = el('img', 'pv-folder-pic')
        img.alt = e.name
        img.src = r.url
        icon.replaceWith(img)
      })
    }
    this.releaseMeta(my)
    // size on demand: counting a big tree costs time, so it is a button until asked (not supported on MTP)
    if (!isMtpPath(e.path)) {
      this.sizeCell = el('div', 'pv-v')
      this.drawSize(e.path, folderSize(e.path))
      rows.append(el('div', 'pv-k', t('サイズ')), this.sizeCell)
    }
    // (after the size: the item count comes last whenever it is known)
    if (this.folderContents) this.folderItems(e, my, rows)
  }

  /**
   * A folder's size: the total counted (with 数え直す once it is done — a total counted before stayed on show however
   * the folder changed, with no way to count again from here), or the button that counts it.
   */
  private drawSize(path: string, s: FolderSize | undefined): void {
    const cell = this.sizeCell
    const count = (): void => {
      requestSize(path, true)
      cell.textContent = t('計算中…')
    }
    cell.replaceChildren()
    if (!s) return void cell.append(button(t('計算する'), count))
    if (s.error) return void cell.append(el('span', 'pv-stale', s.error))
    cell.append(
      t('{size}{ellipsis}（ファイル {files}、フォルダー {dirs}）', {
        size: formatSize(s.bytes),
        ellipsis: s.done ? '' : '…',
        files: s.files.toLocaleString(),
        dirs: s.dirs.toLocaleString()
      })
    )
    if (!s.done) return
    // (something in it changed since: the total is from before that)
    if (s.stale) cell.append(el('span', 'pv-stale', t('（その後に変更あり）')))
    cell.append(' ', button(t('数え直す'), count, 'btn-link pv-recount'))
  }

  /**
   * A look inside the folder: its first items (the listing reads names only — nothing is downloaded or opened). The
   * main process picks them (fs.peek): a folder of 100,000 items costs the page 200 of them, not the whole listing.
   * One seen lately shows at once while it is read again; stepping through folders with a key held down, the ones the
   * cursor only passes are not read (one read at a time, then the latest).
   */
  private folderItems(e: Entry, my: number, rows: HTMLElement): void {
    const inside = el('div', 'pv-folder')
    this.stage.append(inside)
    let count: HTMLElement | null = null
    let shown: FolderPeek | null = null
    const draw = (r: FolderPeek): void => {
      shown = r
      inside.replaceChildren()
      if (r.error) return void inside.append(el('div', 'pv-empty', r.error))
      if (!r.total) return void inside.append(el('div', 'pv-empty', t('このフォルダーは空です')))
      // (the main process picked them in the list's order; the same order here as before it did)
      const items = [...r.entries].sort((a, b) => Number(b.isDir) - Number(a.isDir) || NAME_ORDER.compare(a.name, b.name))
      for (const x of items) {
        const row = el('div', 'pv-folder-row' + (x.hidden ? ' hidden' : ''))
        row.append(iconEl(x), el('span', 'pv-folder-name', x.name))
        inside.append(row)
      }
      if (r.total > items.length) inside.append(el('div', 'pv-more', t('…他 {n} 件', { n: (r.total - items.length).toLocaleString() })))
      const text = t('{n} 個の項目', { n: r.total.toLocaleString() })
      if (count) count.textContent = text
      else rows.append(el('div', 'pv-k', t('項目')), (count = el('div', 'pv-v', text)))
    }
    const key = `${e.path.toLowerCase()}|${settings.showHidden ? 1 : 0}`
    const known = peeks.get(key)
    if (known && known.mtime === e.mtime) draw(known.r)
    // seen moments ago and unchanged since (a folder's time moves when an item in it is added, removed or renamed)
    if (known && known.mtime === e.mtime && performance.now() - known.at < PEEK_FRESH_MS) return
    peekInTurn(async () => {
      if (my !== this.seq) return // passed by
      const r = await api.fs.peek(e.path, PEEK_SHOW, settings.showHidden).catch((err: unknown) => ({
        path: e.path,
        entries: [],
        total: 0,
        error: err instanceof Error ? err.message : String(err)
      }))
      if (!r.error) {
        peeks.delete(key)
        peeks.set(key, { mtime: e.mtime, at: performance.now(), r })
        while (peeks.size > PEEK_KEEP) peeks.delete(peeks.keys().next().value!)
      }
      if (my !== this.seq || (shown && samePeek(shown, r))) return
      draw(r)
    })
  }

  /** Online-only files the user chose to open here anyway (this session). */
  private download = new Set<string>()
  /** True when the user explicitly opted to download and view this cloud-only file in this session. */
  isDownloaded(path: string): boolean {
    return this.download.has(path.toLowerCase())
  }

  /** Windows' thumbnail at `px` device pixels in the stage (before `before`, or first); `fallback` text when there is none. */
  private async shellThumb(e: Entry, my: number, fallback: string | null, px: number, before?: HTMLElement): Promise<void> {
    const key = `pv|thumb|${e.path.toLowerCase()}|${e.mtime}|${px}|${my}`
    this.keys.push(key)
    const cacheOnly = e.cloud === 1 && !this.download.has(e.path.toLowerCase())
    const r = await api.thumb.get({ key, path: e.path, px, cacheOnly, urgent: true })
    if (my !== this.seq) return
    if (r.url) {
      const img = el('img', 'pv-image')
      img.alt = e.name
      img.src = r.url
      if (before) before.prepend(img)
      else this.stage.prepend(img)
    } else if (fallback) this.stage.append(el('div', 'pv-empty', fallback))
  }
}

const CLOUD_LABEL = { 0: '', 1: t('オンライン時に利用可能'), 2: t('このデバイスで使用可能'), 3: t('常にこのデバイスに保持') } as const

// ---- looks into folders ----
const PEEK_SHOW = 200
/** folders looked into lately (path and whether hidden items show → what was found), the oldest dropped past this */
const PEEK_KEEP = 64
/** one found this long ago is shown and not read again, when the folder's time is the same */
const PEEK_FRESH_MS = 30_000
const peeks = new Map<string, { mtime: number; at: number; r: FolderPeek }>()
let peeking = false
let peekNext: (() => Promise<void>) | null = null
/** One read at a time; a newer one waiting replaces the one that waited before it (that folder was passed by). */
function peekInTurn(run: () => Promise<void>): void {
  if (peeking) {
    peekNext = run
    return
  }
  peeking = true
  void run().finally(() => {
    peeking = false
    const next = peekNext
    peekNext = null
    if (next) peekInTurn(next)
  })
}
function samePeek(a: FolderPeek, b: FolderPeek): boolean {
  if (a.total !== b.total || a.error !== b.error || a.entries.length !== b.entries.length) return false
  return a.entries.every((x, i) => x.name === b.entries[i].name && x.hidden === b.entries[i].hidden && x.attr === b.entries[i].attr)
}
