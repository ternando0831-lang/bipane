import type { Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { fileUrl, formatDate, formatSize, IMAGE_EXT, parentOf, typeLabel, VIDEO_EXT } from './format'
import { iconEl } from './icons'
import { folderSize, onSizeUpdate, requestSize } from './dirsize'
import { renderMarkdown } from './markdown'
import { settings } from './state'
import { EASE, motionOk } from './motion'

const MARKDOWN_EXT = new Set(['.md', '.markdown'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac'])
const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss', '.html', '.htm',
  '.xml', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.log', '.csv', '.tsv', '.bat', '.cmd', '.ps1', '.sh',
  '.py', '.rb', '.php', '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cs', '.go', '.rs', '.sql', '.env', '.gitignore',
  '.editorconfig', '.svg', '.vue', '.svelte', '.lua', '.r', '.pl', '.swift', '.gradle', '.properties'
])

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
  if (h.startsWith('\\')) return dir.slice(0, 2) + h // root-relative on the document's drive
  return dir.endsWith('\\') ? dir + h : dir + '\\' + h
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export class Preview {
  private head = el('div', 'pv-head')
  private stage = el('div', 'pv-stage')
  private meta = el('div', 'pv-meta')
  private current: Entry | null = null
  private seq = 0
  /** a link in a Markdown document points at a local file / folder: show it in the list */
  onReveal: ((path: string) => void) | null = null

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
  /** Open / close the pane, its width sliding between 0 and its own; resolves when it has settled. */
  setVisible(on: boolean, animate = true): Promise<void> {
    const r = this.root
    const wasOpen = !r.hidden
    // toggled again half-way: carry on from the width it has reached instead of jumping to either end
    const mid = this.sliding && !r.hidden ? r.getBoundingClientRect().width : null
    this.shown = on
    this.sliding?.cancel()
    this.sliding = null
    if (on) {
      r.hidden = false
      void this.show(this.current, true)
    } else this.releaseMedia()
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

  async show(e: Entry | null, force = false): Promise<void> {
    const same = !!e && !!this.current && e.path === this.current.path && e.mtime === this.current.mtime && e.size === this.current.size
    if (!force && (same || (!e && !this.current))) return
    this.current = e
    if (!this.visible) return
    const my = ++this.seq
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
    const addRow = (k: string, v: string): void => {
      rows.append(el('div', 'pv-k', k), el('div', 'pv-v', v))
    }
    addRow(t('種類'), typeLabel(e)) // Windows' own type name, as in the 種類 column
    addRow(t('更新日時'), formatDate(e.mtime))
    addRow(t('場所'), e.path)
    this.meta.append(rows)

    if (e.isDir) {
      // a look inside: its first items (the listing reads names only — nothing is downloaded or opened)
      const inside = el('div', 'pv-folder')
      this.stage.append(inside)
      void api.fs.list(e.path).then((r) => {
        if (my !== this.seq) return
        if (r.error) return void inside.append(el('div', 'pv-empty', r.error))
        const items = r.entries
          .filter((x) => !x.system && (settings.showHidden || !x.hidden))
          .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
        if (!items.length) return void inside.append(el('div', 'pv-empty', t('このフォルダーは空です')))
        const SHOW = 200
        for (const x of items.slice(0, SHOW)) {
          const row = el('div', 'pv-folder-row' + (x.hidden ? ' hidden' : ''))
          row.append(iconEl(x), el('span', 'pv-folder-name', x.name))
          inside.append(row)
        }
        if (items.length > SHOW) inside.append(el('div', 'pv-more', t('…他 {n} 件', { n: (items.length - SHOW).toLocaleString() })))
        addRow(t('項目'), t('{n} 個の項目', { n: items.length.toLocaleString() }))
      })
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
        const btn = el('button', 'pv-btn', t('計算する'))
        btn.addEventListener('click', () => {
          requestSize(e.path, true)
          this.sizeCell.textContent = t('計算中…')
        })
        this.sizeCell.append(btn)
      }
      rows.append(el('div', 'pv-k', t('サイズ')), this.sizeCell)
      return
    }
    if (e.cloud) addRow(t('状態'), CLOUD_LABEL[e.cloud])
    if (e.cloud === 1 && !this.download.has(e.path.toLowerCase())) {
      // online-only: reading it for a preview would download it. Show what Windows has cached, and ask.
      const box = el('div', 'pv-empty pv-cloud')
      const btn = el('button', 'pv-btn', t('表示する（ダウンロードされます）'))
      btn.addEventListener('click', () => {
        this.download.add(e.path.toLowerCase())
        void this.show(e, true)
      })
      box.append(el('div', '', t('クラウドにのみあるファイルです')), btn)
      this.stage.append(box)
      void this.shellThumb(e, my, null)
      return
    }
    if (IMAGE_EXT.has(e.ext)) {
      const img = el('img', 'pv-image')
      img.alt = e.name
      img.src = fileUrl(e.path)
      img.addEventListener('load', () => {
        if (my === this.seq) addRow(t('寸法'), `${img.naturalWidth} × ${img.naturalHeight}`)
      })
      img.addEventListener('error', () => {
        if (my === this.seq) this.stage.replaceChildren(el('div', 'pv-empty', t('画像を読み込めませんでした')))
      })
      img.addEventListener('dblclick', () => void api.shell.open(e.path))
      this.stage.append(img)
      return
    }
    if (VIDEO_EXT.has(e.ext) || AUDIO_EXT.has(e.ext)) {
      const m = el(VIDEO_EXT.has(e.ext) ? 'video' : 'audio', 'pv-media') as HTMLMediaElement
      m.controls = true
      m.preload = 'metadata'
      m.src = fileUrl(e.path)
      this.stage.append(m)
      return
    }
    if (e.ext === '.pdf') {
      // Chromium's built-in viewer (webPreferences.plugins); the frame owns the keyboard while focused
      const f = el('iframe', 'pv-pdf')
      f.src = fileUrl(e.path) + '#toolbar=0'
      f.tabIndex = -1
      this.stage.append(f)
      return
    }
    if (MARKDOWN_EXT.has(e.ext)) {
      try {
        const r = await api.fs.readHead(e.path, 256 * 1024)
        if (my !== this.seq) return
        const dir = parentOf(e.path) ?? ''
        const rendered = renderMarkdown(r.text, {
          resolve: (href) => {
            if (/^data:image\//i.test(href)) return href
            const p = localTarget(dir, href)
            return p ? fileUrl(p) : null // web images are blocked by the CSP anyway; network paths never load
          },
          onLink: (href) => {
            if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
              window.open(href) // main hands it to the browser / mail app
              return
            }
            // a file next to the document: show it in the list, never run it (a README linking to setup.exe
            // must not start it on one click)
            const p = localTarget(dir, href)
            if (p) this.onReveal?.(p)
          }
        })
        const source = el('pre', 'pv-text', r.text)
        source.hidden = true
        this.stage.append(rendered, source)
        if (r.truncated) this.stage.append(el('div', 'pv-more', t('… 先頭 256 KB のみ表示')))
        // ソース / 整形 toggle in the header
        const toggle = el('button', 'pv-btn pv-toggle', t('ソース'))
        toggle.addEventListener('click', () => {
          const raw = !source.hidden
          source.hidden = raw
          rendered.hidden = !raw
          toggle.textContent = raw ? t('ソース') : t('整形')
        })
        this.head.append(toggle)
      } catch {
        if (my === this.seq) this.stage.append(el('div', 'pv-empty', t('読み込めませんでした')))
      }
      return
    }
    if (TEXT_EXT.has(e.ext) || !e.ext || e.size < 256 * 1024) {
      try {
        const r = await api.fs.readHead(e.path, 64 * 1024)
        if (my !== this.seq) return
        if (r.binary) {
          this.stage.append(el('div', 'pv-empty', t('バイナリファイル')))
          return
        }
        const pre = el('pre', 'pv-text', r.text)
        this.stage.append(pre)
        if (r.encoding && r.encoding !== 'UTF-8') addRow(t('文字コード'), r.encoding)
        if (r.truncated) this.stage.append(el('div', 'pv-more', t('… 先頭 64 KB のみ表示')))
      } catch {
        if (my === this.seq) this.stage.append(el('div', 'pv-empty', t('読み込めませんでした')))
      }
      return
    }
    // anything else: Windows' own thumbnail (Office documents, PSD, 3D models… whatever has a handler)
    await this.shellThumb(e, my, t('プレビューに対応していない形式です'))
  }

  /** Online-only files the user chose to open here anyway (this session). */
  private download = new Set<string>()

  /** The shell thumbnail in the stage; `fallback` text (or nothing) when there is none. */
  private async shellThumb(e: Entry, my: number, fallback: string | null): Promise<void> {
    const px = Math.round(300 * (window.devicePixelRatio || 1))
    const r = await api.thumb.get({ key: `pv|${e.path.toLowerCase()}|${e.mtime}|${px}`, path: e.path, px, cacheOnly: e.cloud === 1 })
    if (my !== this.seq) return
    if (r.url) {
      const img = el('img', 'pv-image')
      img.alt = e.name
      img.src = r.url
      this.stage.prepend(img)
    } else if (fallback) this.stage.append(el('div', 'pv-empty', fallback))
  }
}

const CLOUD_LABEL = { 0: '', 1: t('クラウドのみ'), 2: t('このデバイスで使用可能'), 3: t('常にこのデバイスに保持') } as const
