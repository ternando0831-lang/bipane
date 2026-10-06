import type { Entry, FileDetail, FolderPeek } from '@shared/types'
import { t } from '@shared/i18n'
import { formatKind } from '@shared/formats'
import { api } from './api'
import { baseName, fileUrl, formatDate, formatSize, parentOf, typeLabel } from './format'
import { iconEl } from './icons'
import { folderSize, onSizeUpdate, requestSize } from './dirsize'
import { renderMarkdown } from './markdown'
import { settings } from './state'
import { EASE, motionOk } from './motion'
import { button, el, type ViewCtx } from './viewers/ctx'
import { font, playable, unplayable, wicImage } from './viewers/media'
import { archive } from './viewers/archive'
import { docx, pptx, xlsx } from './viewers/office'
import { epub, odf } from './viewers/books'
import { cert, exe, internetShortcut, shortcut } from './viewers/info'
import { csv, html, json, notebook, rtf } from './viewers/textual'

/**
 * A Markdown link / image target as a local path: relative to the document's folder, or an absolute drive path.
 * Network locations (UNC, file://host/…) give null — loading them would make Windows sign in to that server.
 */
function localTarget(dir: string, href: string): string | null {
  let h = href.replace(/[?#].*$/, '')
  try {
    h = decodeURIComponent(h)
  } catch {
    /* keep as written */
  }
  const fileUrl = h.match(/^file:(\/*)(.*)$/i)
  if (fileUrl) {
    // file:///C:/x is local; file://server/share/x is not
    if (fileUrl[1].length !== 3 && fileUrl[1].length !== 1) return null
    h = fileUrl[2]
  }
  h = h.replace(/\//g, '\\')
  if (!h || h.startsWith('\\\\')) return null
  if (/^[A-Za-z]:\\/.test(h)) return h
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return null // some other scheme
  if (h.startsWith('\\')) {
    // root-relative: the root of the document's drive, or of its share (\\server\share) — never "\\" + the path,
    // which a document on a share would turn into another server's name ("/attacker/x.png" → \\\attacker\x.png)
    const share = /^\\\\[^\\]+\\[^\\]+/.exec(dir)
    if (share) return share[0] + h
    return /^[A-Za-z]:/.test(dir) ? dir.slice(0, 2) + h : null
  }
  return dir.endsWith('\\') ? dir + h : dir + '\\' + h
}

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

  constructor(private root: HTMLElement) {
    root.append(this.head, this.stage, this.meta)
    onSizeUpdate((p, s) => {
      if (this.current?.isDir && this.current.path.toLowerCase() === p.toLowerCase()) {
        this.sizeCell.textContent = t('{size}{ellipsis}（ファイル {files}、フォルダー {dirs}）', {
          size: formatSize(s.bytes),
          ellipsis: s.done ? '' : '…',
          files: s.files.toLocaleString(),
          dirs: s.dirs.toLocaleString()
        })
      }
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

  async show(e: Entry | null, force = false): Promise<void> {
    const same = !!e && !!this.current && e.path === this.current.path && e.mtime === this.current.mtime && e.size === this.current.size
    if (!force && (same || (!e && !this.current))) return
    this.current = e
    if (!this.visible) return
    const my = ++this.seq
    this.moveOn()
    this.releaseMedia()
    this.released = false
    this.head.replaceChildren()
    this.stage.replaceChildren()
    this.meta.replaceChildren()
    if (!e) {
      this.head.append(el('div', 'pv-name muted', t('プレビュー')))
      this.stage.append(el('div', 'pv-empty', t('ファイルを選ぶとここにプレビューが出ます')))
      return
    }
    // header: icon, name, size
    this.head.append(iconEl(e), el('div', 'pv-name', e.name))
    if (!e.isDir) this.head.append(el('span', 'pv-size', formatSize(e.size)))
    const rows = el('div', 'pv-rows')
    const shownKeys = new Set<string>()
    // a row for a Windows property (`key`) appears once: from the viewer or from Windows' details, whichever is first
    const addRow = (k: string, v: string, key?: string): void => {
      if (key && shownKeys.has(key)) return
      if (key) shownKeys.add(key)
      rows.append(el('div', 'pv-k', k), el('div', 'pv-v', v))
    }
    addRow(t('種類'), typeLabel(e)) // Windows' own type name, as in the 種類 column
    addRow(t('更新日時'), formatDate(e.mtime))
    addRow(t('場所'), e.path)
    this.meta.append(rows)

    // inside an archive there is no file to read: what the archive says about it
    if (e.virt) {
      if (!e.isDir && e.packed !== undefined) addRow(t('圧縮後のサイズ'), formatSize(e.packed))
      if (e.encrypted) addRow(t('状態'), t('パスワード付き'))
      this.stage.append(el('div', 'pv-empty', e.isDir ? t('書庫の中のフォルダーです') : t('書庫の中のファイルです。開くと一時フォルダーに取り出して開きます')))
      return
    }
    if (e.isDir) {
      this.showFolder(e, my, rows)
      return
    }
    if (e.cloud) addRow(t('状態'), CLOUD_LABEL[e.cloud])
    const ctx = this.context(e, my, addRow)
    if (e.cloud === 1 && !this.download.has(e.path.toLowerCase())) {
      // online-only: reading it for a preview (or for its details) would download it. Show what Windows has cached,
      // and ask.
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
    void this.details(e, my, addRow, shownKeys)
    try {
      await this.render(ctx)
    } catch {
      // a viewer that could not read the file (an empty "new document", a broken zip): what it drew so far goes,
      // Windows' thumbnail and details stay
      if (!ctx.alive()) return
      this.releaseMedia()
      this.stage.replaceChildren()
      for (const b of this.head.querySelectorAll('.pv-toggle')) b.remove()
      await ctx.fallback(t('読み込めませんでした'))
    }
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
        this.head.append(btn)
      },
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

  /** Pictures Chromium draws; one it cannot after all (a broken or unusual variant) goes to Windows' codecs. */
  private image(ctx: ViewCtx): void {
    const e = ctx.e
    const img = el('img', 'pv-image')
    img.alt = e.name
    img.src = fileUrl(e.path)
    img.addEventListener('load', () => ctx.row(t('寸法'), `${img.naturalWidth} × ${img.naturalHeight}`, 'System.Image.Dimensions'))
    img.addEventListener('error', () => {
      if (!ctx.alive()) return
      img.remove()
      void wicImage(ctx)
    })
    img.addEventListener('dblclick', () => void api.shell.open(e.path))
    this.stage.append(img)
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
          const p = localTarget(dir, href)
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
      const r = await api.fs.readHead(ctx.e.path, 64 * 1024)
      if (!ctx.alive()) return
      if (r.binary) return ctx.fallback(t('プレビューに対応していない形式です'))
      this.stage.append(el('pre', 'pv-text', r.text))
      if (r.encoding && r.encoding !== 'UTF-8') ctx.row(t('文字コード'), r.encoding)
      if (r.truncated) this.stage.append(el('div', 'pv-more', t('… 先頭 64 KB のみ表示')))
    } catch {
      if (ctx.alive()) this.stage.append(el('div', 'pv-empty', t('読み込めませんでした')))
    }
  }

  /** Windows' details for the file (Explorer's details pane), under the preview's own rows. */
  private async details(e: Entry, my: number, addRow: (k: string, v: string, key?: string) => void, shown: Set<string>): Promise<void> {
    const key = `pv|details|${e.path.toLowerCase()}|${e.mtime}|${my}`
    this.keys.push(key)
    let list: FileDetail[] | null
    try {
      list = await api.inspect.details({ key, path: e.path })
    } catch {
      return
    }
    if (my !== this.seq || !list) return
    for (const d of list) {
      if (DETAIL_SKIP.has(d.key)) continue
      // the viewer said it already (a picture's size): Windows' frame size says the same for videos
      if ((d.key === 'System.Video.FrameWidth' || d.key === 'System.Video.FrameHeight') && shown.has('System.Image.Dimensions')) continue
      addRow(d.label, d.ms !== undefined ? formatDate(d.ms) : d.value, d.key)
    }
  }

  private showFolder(e: Entry, my: number, rows: HTMLElement): void {
    if (!this.folderContents) {
      const icon = iconEl(e, 128)
      icon.classList.add('pv-folder-icon')
      this.stage.append(icon)
    }
    // size on demand: counting a big tree costs time, so it is a button until asked
    const s = folderSize(e.path)
    this.sizeCell = el('div', 'pv-v')
    if (s)
      this.sizeCell.textContent = t('{size}{ellipsis}（ファイル {files}、フォルダー {dirs}）', {
        size: formatSize(s.bytes),
        ellipsis: s.done ? '' : '…',
        files: s.files.toLocaleString(),
        dirs: s.dirs.toLocaleString()
      })
    else {
      this.sizeCell.append(
        button(t('計算する'), () => {
          requestSize(e.path, true)
          this.sizeCell.textContent = t('計算中…')
        })
      )
    }
    rows.append(el('div', 'pv-k', t('サイズ')), this.sizeCell)
    // (after the size: the item count comes last whenever it is known)
    if (this.folderContents) this.folderItems(e, my, rows)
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

  /** Windows' thumbnail at `px` device pixels in the stage (before `before`, or first); `fallback` text when there is none. */
  private async shellThumb(e: Entry, my: number, fallback: string | null, px: number, before?: HTMLElement): Promise<void> {
    const r = await api.thumb.get({ key: `pv|${e.path.toLowerCase()}|${e.mtime}|${px}`, path: e.path, px, cacheOnly: e.cloud === 1, urgent: true })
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

const CLOUD_LABEL = { 0: '', 1: t('クラウドのみ'), 2: t('このデバイスで使用可能'), 3: t('常にこのデバイスに保持') } as const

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
