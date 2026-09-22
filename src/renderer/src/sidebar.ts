import type { DriveInfo, QuickPlace } from '@shared/types'
import { api } from './api'
import { baseName, formatSize, HOME_PATH, isSamePath } from './format'
import { showMenu, type MenuItem } from './menu'
import { dropEffectFor } from './pane'
import { prompt } from './dialog'
import { settings } from './state'
import type { TrayPanel } from './tray'

export type NavWhere = 'active' | 'other' | 'tab'

export interface SidebarHost {
  navigate(path: string, where: NavWhere): void
  /** files dropped onto a folder item */
  drop(paths: string[], dest: string, forceCopy: boolean): void
  /** folders dropped onto the お気に入り section */
  pin(paths: string[]): void
  /** favorites / recent were edited here: persist and re-render whatever else shows them */
  listsChanged(): void
  tray: TrayPanel
}

export const PLACE_ICONS: Record<QuickPlace['kind'], string> = {
  home: 'M2 8l6-5 6 5v6H9v-4H7v4H2z',
  desktop: 'M2 3h12v8H2zM6 13h4M8 11v2',
  documents: 'M4 1h5l3 3v11H4zM9 1v3h3M6 8h4M6 11h4',
  downloads: 'M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13h10',
  pictures: 'M2 3h12v10H2zM2 11l4-4 3 3 2-2 3 3M11 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2',
  music: 'M6 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 11V3l5-1v7M13 9a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  videos: 'M2 4h9v8H2zM11 7l3-2v6l-3-2'
}
/** 最近のフォルダー rows in the sidebar (the home page lists all RECENT_MAX) */
const SIDEBAR_RECENT = 5

export const ICON_FOLDER ='M1.5 4.2h4.2l1.4 1.8h7.4v7.3a.8.8 0 0 1-.8.8H2.3a.8.8 0 0 1-.8-.8z'
export const ICON_STAR = 'M8 1.8l1.9 4 4.4.6-3.2 3 .8 4.4L8 11.7l-3.9 2.1.8-4.4-3.2-3 4.4-.6z'
export const ICON_CLOCK = 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM8 4.5V8l2.5 1.5'
export const ICON_DRIVE = 'M2 4h12v8H2zM4 10h1M11 10h1'
export const ICON_TRAY = 'M2 9v4h12V9M2 9l2-6h8l2 6M2 9h3.5l1 2h3l1-2H14'

export function icon(d: string): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 16 16')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  s.append(p)
  return s
}

function el(cls: string, text?: string): HTMLDivElement {
  const e = document.createElement('div')
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** Left column: お気に入り / クイックアクセス / 仮置き / 最近のフォルダー / ドライブ. Each section re-renders on its own. */
export class Sidebar {
  private currentPath = ''
  private favHead = el('side-head', 'お気に入り')
  private favs = el('side-group')
  private places = el('side-group')
  private recentHead = el('side-head', '最近のフォルダー')
  private recent = el('side-group')
  private drives = el('side-group')
  private driveSig = ''
  private placeList: QuickPlace[] = []

  constructor(
    private root: HTMLElement,
    private host: SidebarHost
  ) {
    const placesHead = el('side-head', 'クイックアクセス')
    const drivesHead = el('side-head', 'ドライブ')
    root.append(this.favHead, this.favs, placesHead, this.places, host.tray.root, this.recentHead, this.recent, drivesHead, this.drives)
    // whole お気に入り section is a drop target for folders to pin
    for (const zone of [this.favHead, this.favs]) {
      zone.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'link'
        this.favHead.classList.add('drop-target')
      })
      zone.addEventListener('dragleave', (e) => {
        if (!zone.contains(e.relatedTarget as Node)) this.favHead.classList.remove('drop-target')
      })
      zone.addEventListener('drop', (e) => {
        e.preventDefault()
        this.favHead.classList.remove('drop-target')
        const paths = api.pathsFromFiles(Array.from(e.dataTransfer?.files ?? []))
        if (paths.length) host.pin(paths)
      })
    }
    this.renderFavorites()
    this.renderRecent()
    void api.fs
      .places()
      .then((p) => {
        this.placeList = p
        this.renderPlaces()
      })
      .catch(() => undefined)
    void this.renderDrives()
    // drive info costs a PowerShell process: poll slowly, and refresh when the window regains focus
    setInterval(() => void this.renderDrives(), 60_000)
    window.addEventListener('focus', () => void this.renderDrives())
  }

  get placesList(): QuickPlace[] {
    return this.placeList
  }

  /** Highlight the place / drive that matches the active pane's folder. */
  setCurrent(path: string): void {
    this.currentPath = path
    for (const el of this.root.querySelectorAll<HTMLElement>('.side-item')) {
      el.classList.toggle('current', isSamePath(el.dataset['path'] ?? '', path))
    }
  }

  private item(label: string, path: string, ic: SVGSVGElement, opts: { sub?: string; fill?: number; menu?: MenuItem[]; folderDrop?: boolean } = {}): HTMLElement {
    const el = document.createElement('div')
    el.className = 'side-item' + (opts.fill !== undefined ? ' drive' : '') + (isSamePath(path, this.currentPath) ? ' current' : '')
    el.title = path === HOME_PATH ? 'ホーム' : path
    el.dataset['path'] = path
    el.append(ic)
    const text = document.createElement('div')
    text.className = 'side-text'
    const l = document.createElement('div')
    l.className = 'side-label'
    l.textContent = label
    text.append(l)
    if (opts.fill !== undefined) {
      const bar = document.createElement('div')
      bar.className = 'side-bar' + (opts.fill > 0.9 ? ' warn' : '')
      const inner = document.createElement('div')
      inner.style.width = Math.round(opts.fill * 100) + '%'
      bar.append(inner)
      text.append(bar)
    }
    if (opts.sub) {
      const s = document.createElement('div')
      s.className = 'side-sub'
      s.textContent = opts.sub
      text.append(s)
    }
    el.append(text)
    el.addEventListener('click', (e) => this.host.navigate(path, e.ctrlKey ? 'tab' : 'active'))
    el.addEventListener('auxclick', (e) => e.button === 1 && this.host.navigate(path, 'tab'))
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      showMenu(e.clientX, e.clientY, [
        { label: '開く', action: () => this.host.navigate(path, 'active') },
        { label: '新しいタブで開く', action: () => this.host.navigate(path, 'tab') },
        { label: '反対側のペインで開く', action: () => this.host.navigate(path, 'other') },
        ...(opts.menu ? [{ separator: true } as MenuItem, ...opts.menu] : []),
        ...(path === HOME_PATH ? [] : [{ separator: true } as MenuItem, { label: 'プロパティ', action: () => void api.shell.properties([path]) }])
      ])
    })
    if (opts.folderDrop) {
      el.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = dropEffectFor(e)
        el.classList.add('drop-target')
      })
      el.addEventListener('dragleave', (e) => {
        if (!el.contains(e.relatedTarget as Node)) el.classList.remove('drop-target')
      })
      el.addEventListener('drop', (e) => {
        e.preventDefault()
        el.classList.remove('drop-target')
        const paths = api.pathsFromFiles(Array.from(e.dataTransfer?.files ?? []))
        if (paths.length) this.host.drop(paths, path, e.ctrlKey)
      })
    }
    return el
  }

  /** Paths that no longer exist get dimmed (not removed: a network drive may just be offline). */
  private markMissing(group: HTMLElement): void {
    for (const el of group.querySelectorAll<HTMLElement>('.side-item')) {
      const p = el.dataset['path']
      if (!p || p === HOME_PATH) continue
      void api.fs.exists(p).then((ok) => el.classList.toggle('missing', !ok))
    }
  }

  renderFavorites(): void {
    const list = settings.favorites
    this.favs.replaceChildren(
      ...list.map((f, i) =>
        this.item(f.name, f.path, icon(ICON_FOLDER), {
          folderDrop: true,
          menu: [
            {
              label: '名前の変更…',
              action: () =>
                void prompt('お気に入りの名前', f.name).then((n) => {
                  if (!n) return
                  settings.favorites = settings.favorites.map((x) => (x === f ? { ...x, name: n } : x))
                  this.host.listsChanged()
                })
            },
            {
              label: '上へ',
              disabled: i === 0,
              action: () => {
                const a = [...settings.favorites]
                ;[a[i - 1], a[i]] = [a[i], a[i - 1]]
                settings.favorites = a
                this.host.listsChanged()
              }
            },
            {
              label: '下へ',
              disabled: i === list.length - 1,
              action: () => {
                const a = [...settings.favorites]
                ;[a[i + 1], a[i]] = [a[i], a[i + 1]]
                settings.favorites = a
                this.host.listsChanged()
              }
            },
            { separator: true },
            {
              label: 'お気に入りから削除',
              action: () => {
                settings.favorites = settings.favorites.filter((x) => x !== f)
                this.host.listsChanged()
              }
            }
          ]
        })
      )
    )
    if (!list.length) this.favs.append(el('side-hint', 'フォルダーをここにドロップ、または Ctrl+D'))
    this.markMissing(this.favs)
  }

  private renderPlaces(): void {
    this.places.replaceChildren(
      ...this.placeList.map((p) =>
        p.kind === 'home'
          ? this.item('ホーム', HOME_PATH, icon(PLACE_ICONS.home))
          : this.item(p.name, p.path, icon(PLACE_ICONS[p.kind]), { folderDrop: true })
      )
    )
  }

  renderRecent(): void {
    // the sidebar keeps it short; the home page shows the full list
    const list = settings.recent.slice(0, SIDEBAR_RECENT)
    this.recentHead.hidden = !list.length
    this.recent.replaceChildren(
      ...list.map((p) =>
        this.item(baseName(p) || p, p, icon(ICON_CLOCK), {
          folderDrop: true,
          menu: [
            {
              label: '最近から削除',
              action: () => {
                settings.recent = settings.recent.filter((x) => x !== p)
                this.host.listsChanged()
              }
            }
          ]
        })
      )
    )
    // folders that vanished are dropped from the list (see pruneRecent in main.ts), not struck through
  }

  private async renderDrives(): Promise<void> {
    let drives: DriveInfo[] = []
    try {
      drives = await api.fs.drives()
    } catch {
      return
    }
    // rebuilding the rows mid-drag would swallow a drop: only touch the DOM when something changed
    const sig = JSON.stringify(drives)
    if (sig === this.driveSig) return
    this.driveSig = sig
    this.drives.replaceChildren(
      ...drives.map((d) => {
        const used = d.total ? (d.total - d.free) / d.total : undefined
        const sub = d.total ? `空き ${formatSize(d.free)} / ${formatSize(d.total)}` : undefined
        return this.item(`${d.label} (${d.path.slice(0, 2)})`, d.path, icon(ICON_DRIVE), { sub, fill: used, folderDrop: true })
      })
    )
  }
}
