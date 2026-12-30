import { isDriveRoot } from '@shared/drives'
import type { DriveInfo, QuickPlace } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { existsCached, forgetExists, noteDrives } from './exists'
import { baseName, hasDragPaths, HOME_PATH, isInsideOf, isPagePath, isSamePath, joinPath, parentOf, readDragPaths, stubEntry, TRASH_PATH } from './format'
import { isMtpPath, mtpIsDeviceRoot, noteMtpDevices } from '@shared/mtp'
import { iconEl } from './icons'
import { G } from './glyphs'
import { showMenu, type MenuItem } from './menu'
import { binDropEffect, dropEffectFor } from './pane'
import { confirm, infoToast, prompt } from './dialog'
import { driveMenu, forgetEjectFor, probeEject } from './eject'
import { settings } from './state'
import type { TrayPanel } from './tray'
import { LABEL_COLORS, LABEL_HEX, LABEL_NAME, labelCounts, onLabelsChanged, type LabelColor } from './labels'
import { deleteWorkspace, onWorkspacesChanged, renameWorkspace, workspaceNameTaken, workspaces, workspaceSummary } from './workspaces'

const ICON_SPACE = 'M2 4.5h8.5v7H2zM5.5 2.5H14v7h-1.5'

/** where a place opens: this pane, the other one, a new tab in front, or one behind (a middle / Ctrl click, as in the list) */
export type NavWhere = 'active' | 'other' | 'tab' | 'bgtab'

export interface SidebarHost {
  navigate(path: string, where: NavWhere): void
  /** two panes shown (「反対側のペインで開く」 means nothing with one: it opened in the pane out of sight) */
  otherVisible(): boolean
  /** files dropped onto a folder item */
  drop(paths: string[], dest: string, mode: 'copy' | 'move' | null): void
  /** files dropped onto ごみ箱: into the bin (`permanent`: Shift held, for good) */
  binDrop(paths: string[], permanent: boolean): void
  /** folders dropped onto the pinned section */
  pin(paths: string[]): void
  /** a pin's ピン留めを外す (from Quick Access while sharing) */
  unpin(path: string): void
  /** favorites were edited here: persist and re-render whatever else shows them */
  listsChanged(): void
  tray: TrayPanel
  /** ワークスペース: open one (replaces the tabs), save the current tabs as a new one / over an existing one */
  openWorkspace(id: string): void
  saveWorkspace(): void
  overwriteWorkspace(id: string): void
  /** カラーラベル: list every item with this color in the active pane */
  showLabel(color: LabelColor): void
  /** the keyboard back to the active pane's list (Esc, F6, Tab) */
  focusList(): void
  /** called whenever drives were re-read (changed, or window regained focus): keeps Home cards & open tabs in sync */
  onDrivesUpdated?(drives: DriveInfo[], changed: boolean, focused: boolean): void
}

export const PLACE_ICONS: Record<QuickPlace['kind'], string> = {
  home: 'M2 7.5 8 2.5l6 5V14H9.5v-4h-3v4H2z',
  desktop: 'M2 3h12v8H2zM6 13.5h4M8 11v2.5',
  documents: 'M4 1.5h5l3 3v10H4zM9 1.5v3h3M6 8h4M6 11h4',
  downloads: 'M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13.5h10',
  pictures: 'M2 3h12v10H2zM2 11l4-4 3 3 2-2 3 3M11 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2',
  music: 'M6 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 11V3l5-1v7M13 9a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  videos: 'M2 4h9v8H2zM11 7l3-2v6l-3-2'
}
export const ICON_FOLDER = 'M1.5 4.2h4.2l1.4 1.8h7.4v7.3a.8.8 0 0 1-.8.8H2.3a.8.8 0 0 1-.8-.8z'
export const ICON_STAR = 'M8 1.8l1.9 4 4.4.6-3.2 3 .8 4.4L8 11.7l-3.9 2.1.8-4.4-3.2-3 4.4-.6z'
export const ICON_CLOCK = 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM8 4.5V8l2.5 1.5'
export const ICON_DRIVE = 'M2 4h12v8H2zM4 10h1M11 10h1'
export const ICON_TRAY = 'M2 9v4h12V9M2 9l2-6h8l2 6M2 9h3.5l1 2h3l1-2H14'
const ICON_PC = 'M1.5 2.5h13v8.5h-13zM5.5 14h5M8 11v3'
const ICON_PIN = 'M9.5 2 14 6.5l-3 1.5-2.5 4.5-5-5L8 5z M5.5 10.5 2 14'
const CHEVRON = 'M6 3.5 10.5 8 6 12.5'
/** three dots: the rest of a long list of folders */
const ICON_MORE = 'M3.5 8h.01M8 8h.01M12.5 8h.01'
/** subfolders drawn under one folder of the tree at most */
const TREE_KIDS_MAX = 500
/** the virtual root of the drive tree */
const PC_PATH = 'pc:'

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

/** what the keyboard walks in the navigation pane, in order: its rows, and the buttons among them (ワークスペース's ＋,
 *  仮置き's 移動 / コピー / クリア) */
const KEY_ROWS = '.side-item, .side-head-btn, .tray-btn'
const shown = (e: HTMLElement): boolean => e.getClientRects().length > 0
const focusKey = (e: HTMLElement): string | null => e.dataset['key'] ?? e.dataset['path'] ?? null

/**
 * Rebuild a group of the navigation pane (`build`) and keep the keyboard where it was: on the row of the same key (its
 * path), else on the one now in its place. The rows are made anew, and the focus went with them to <body> — the keys
 * went nowhere after a click on PC or › (the branch opened), a workspace saved or a shelf item taken out (R5).
 */
export function keepFocus(group: HTMLElement, build: () => void): void {
  const a = document.activeElement
  if (!(a instanceof HTMLElement) || !group.contains(a)) return build()
  const key = focusKey(a)
  const at = [...group.querySelectorAll<HTMLElement>(KEY_ROWS)].indexOf(a)
  build()
  if (a.isConnected && shown(a)) return // (not made anew: a button of the group's)
  const now = [...group.querySelectorAll<HTMLElement>(KEY_ROWS)].filter(shown)
  const back = (key !== null ? now.find((x) => focusKey(x) === key) : undefined) ?? now[Math.min(Math.max(at, 0), now.length - 1)]
  // (the group emptied: the pane's first row)
  ;(back ?? group.closest('#sidebar')?.querySelector<HTMLElement>('.side-item'))?.focus({ preventScroll: true })
}

interface ItemOpts {
  sub?: string
  fill?: number
  menu?: MenuItem[]
  folderDrop?: boolean
  /** tree: indentation level (0 = top) and expandability */
  depth?: number
  expandable?: boolean
  expanded?: boolean
  onToggle?: () => void
  pinned?: boolean
  /** ごみ箱: files dropped on it go into the bin, as onto Explorer's (it took no drop: R5) */
  binDrop?: boolean
}

/**
 * Explorer's navigation pane: ホーム, the pinned folders (standard places + the user's favorites), PC (a lazily
 * expanded drive → folder tree) and Bipane's own 仮置き. Recently visited folders live on the home page.
 */
export class Sidebar {
  private currentPath = ''
  private top = el('side-group')
  private pinned = el('side-group')
  private tree = el('side-group')
  private placeList: QuickPlace[] = []
  private drives: DriveInfo[] = []
  private driveSig = ''
  private driveSeq = 0
  /** expanded tree nodes (lower-cased paths) and their loaded children */
  private expanded = new Set<string>([PC_PATH])
  private children = new Map<string, string[]>()

  constructor(
    private root: HTMLElement,
    private host: SidebarHost,
    opts?: { deferPlaces?: boolean }
  ) {
    root.append(this.top, el('side-sep'), this.pinned, el('side-sep'), this.tree, el('side-sep'), this.spaces, this.labelGroup, host.tray.root)
    // the keyboard (F6 comes here from the list, main.ts): ↑ ↓ through every row, → ← open and close a branch or go in
    // and out of it, Enter opens — there was no way here without the mouse (R5)
    root.setAttribute('role', 'navigation')
    root.setAttribute('aria-label', t('ナビゲーション ウィンドウ'))
    const groups: Array<[HTMLElement, string]> = [
      [this.top, t('ホーム')],
      [this.pinned, t('ピン留め')],
      [this.tree, t('PC')],
      [this.spaces, t('ワークスペース')],
      [this.labelGroup, t('カラーラベル')]
    ]
    for (const [g, name] of groups) {
      g.setAttribute('role', 'tree')
      g.setAttribute('aria-label', name)
    }
    root.addEventListener('keydown', (e) => this.onKey(e))
    root.addEventListener('focusin', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(KEY_ROWS)
      if (row) this.lastFocused = row
    })
    this.renderWorkspaces()
    this.renderLabels()
    onWorkspacesChanged(() => this.renderWorkspaces())
    onLabelsChanged(() => this.renderLabels())
    // a folder on show changed: the tree's branch for it follows (folders made, renamed, deleted in the list)
    api.fs.onChanged((dir) => this.branchChanged(dir))
    this.top.append(this.item(t('ホーム'), HOME_PATH, icon(PLACE_ICONS.home)), this.item(t('ごみ箱'), TRASH_PATH, icon(G.delete), { binDrop: true }))
    // dropping folders on the pinned list pins them
    this.pinned.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files') || (e.target as HTMLElement).closest('.side-item')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'link'
      this.pinned.classList.add('drop-target')
    })
    this.pinned.addEventListener('dragleave', (e) => {
      if (!this.pinned.contains(e.relatedTarget as Node)) this.pinned.classList.remove('drop-target')
    })
    this.pinned.addEventListener('drop', (e) => {
      if ((e.target as HTMLElement).closest('.side-item')) return
      e.preventDefault()
      this.pinned.classList.remove('drop-target')
      const paths = api.pathsFromFiles(Array.from(e.dataTransfer?.files ?? []))
      if (paths.length) host.pin(paths)
    })
    this.renderFavorites()
    if (!opts?.deferPlaces) {
      void api.fs
        .places()
        .then((p) => this.setPlaces(p))
        .catch(() => undefined)
    }
    void this.loadDrives(false)
    // drives come and go (USB sticks, MTP devices, network): Windows says so when a device arrives or leaves (main.ts
    // WM_DEVICECHANGE + helper WPD/This PC watcher); a slow poll and window focus catch the rest
    api.fs.onDrivesChanged(() => void this.loadDrives(false))
    setInterval(() => void this.loadDrives(false), 60_000)
    window.addEventListener('focus', () => {
      forgetExists()
      void this.loadDrives(true)
      this.markMissing(this.pinned)
    })
  }

  get driveList(): DriveInfo[] {
    return this.drives
  }
  get placesList(): QuickPlace[] {
    return this.placeList
  }
  setPlaces(p: QuickPlace[]): void {
    this.placeList = p
    this.renderFavorites()
  }

  /** Highlight the item for the active pane's folder; the tree opens down to it when it is already expanded. */
  setCurrent(path: string): void {
    this.currentPath = path
    for (const e of this.root.querySelectorAll<HTMLElement>('.side-item')) {
      const on = isSamePath(e.dataset['path'] ?? '', path)
      // the bar grows in where the place changed to — only here: rows made anew (a branch opened, the pins redrawn)
      // come with it already there, and replayed it every time (R4)
      if (on && !e.classList.contains('current')) {
        e.classList.add('just-current')
        window.setTimeout(() => e.classList.remove('just-current'), 300)
      }
      e.classList.toggle('current', on)
      if (e.getAttribute('role') === 'treeitem') e.setAttribute('aria-selected', String(on))
    }
  }

  // ---------- the keyboard ----------
  /** the row the keyboard was on here last */
  private lastFocused: HTMLElement | null = null
  private keyRows(): HTMLElement[] {
    return [...this.root.querySelectorAll<HTMLElement>(KEY_ROWS)].filter(shown)
  }
  /** F6 from the list: onto the row of the folder on show, else the one the keyboard left, else the first. False when
   *  there is nothing to go to. */
  focus(): boolean {
    const rows = this.keyRows()
    const to =
      rows.find((r) => r.classList.contains('current')) ?? (this.lastFocused && rows.includes(this.lastFocused) ? this.lastFocused : undefined) ?? rows[0]
    if (!to) return false
    to.focus({ preventScroll: true })
    to.scrollIntoView({ block: 'nearest' })
    return true
  }
  /** a letter typed: the next row whose name starts with what was typed in the last second */
  private typed = ''
  private typedAt = 0
  private onKey(e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return
    const at = e.target as HTMLElement
    const rows = this.keyRows()
    const i = rows.indexOf(at)
    if (i < 0) return
    const row = at.classList.contains('side-item') ? at : null
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey
    const go = (n: number): void => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, n))]
      r.focus({ preventScroll: true })
      r.scrollIntoView({ block: 'nearest' })
    }
    const path = row?.dataset['path']
    if (plain && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) go(i + (e.key === 'ArrowDown' ? 1 : -1))
    else if (plain && !e.shiftKey && (e.key === 'Home' || e.key === 'End')) go(e.key === 'Home' ? 0 : rows.length - 1)
    else if (plain && !e.shiftKey && e.key === 'ArrowRight' && row) {
      // closed: opened; open: into its first folder
      const open = row.getAttribute('aria-expanded')
      if (open === 'false') this.toggleRow(row)
      else if (open === 'true') go(i + 1)
    } else if (plain && !e.shiftKey && e.key === 'ArrowLeft' && row) {
      // open: closed; else up to the folder it is in
      if (row.getAttribute('aria-expanded') === 'true') this.toggleRow(row)
      else {
        const depth = Number(row.dataset['depth'] ?? -1)
        const up = depth > 0 ? rows.slice(0, i).reverse().find((r) => Number(r.dataset['depth'] ?? -1) === depth - 1) : undefined
        if (up) go(rows.indexOf(up))
      }
    } else if ((e.key === 'Enter' || e.key === ' ') && !e.altKey && row) {
      // (as in the list: Ctrl+Enter the other pane, Ctrl+Shift+Enter a new tab)
      if (path && path !== PC_PATH && e.key === 'Enter' && e.ctrlKey) this.host.navigate(path, e.shiftKey ? 'tab' : this.host.otherVisible() ? 'other' : 'tab')
      else if (!e.ctrlKey && !e.shiftKey) row.click()
      else return
    } else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey && !e.ctrlKey && !e.altKey)) && row) {
      const r = row.getBoundingClientRect()
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.bottom - 4 }))
    } else if (plain && !e.shiftKey && e.key === 'Delete' && row?.classList.contains('tray-item')) {
      // a shelf item: out of the shelf (not deleted: what its × does)
      row.querySelector<HTMLElement>('.tray-x')?.click()
    } else if (plain && !e.shiftKey && e.key === 'Escape') this.host.focusList()
    else if (plain && e.key.length === 1 && e.key !== ' ') {
      const now = performance.now()
      this.typed = (now - this.typedAt < 1000 ? this.typed : '') + e.key.toLowerCase()
      this.typedAt = now
      const name = (r: HTMLElement): string => (r.querySelector('.side-label')?.textContent ?? r.textContent ?? '').toLowerCase()
      // (the same letter again: the next one with it; more letters: from this one on)
      const from = this.typed.length === 1 ? i + 1 : i
      const order = [...rows.slice(from), ...rows.slice(0, from)]
      const hit = order.find((r) => name(r).startsWith(this.typed)) ?? (this.typed.length > 1 ? undefined : order.find((r) => name(r).startsWith(e.key.toLowerCase())))
      if (hit) go(rows.indexOf(hit))
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  /** a tree row's branch opened or closed, as its › does */
  private toggleRow(row: HTMLElement): void {
    if (row.dataset['path'] === PC_PATH) row.click()
    else row.querySelector<HTMLElement>('.side-chevron')?.click()
  }

  private item(label: string, path: string, ic: Element, opts: ItemOpts = {}): HTMLElement {
    const row = document.createElement('div')
    row.className = 'side-item' + (opts.fill !== undefined ? ' drive' : '') + (isSamePath(path, this.currentPath) ? ' current' : '') + (opts.expanded ? ' expanded' : '')
    row.title = isPagePath(path) ? baseName(path) : path === PC_PATH ? t('PC') : path
    row.dataset['path'] = path
    // (focusable by the keyboard's own moves and a click, not a Tab stop: Tab goes back to the list)
    row.tabIndex = -1
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-selected', String(isSamePath(path, this.currentPath)))
    if (opts.expandable) row.setAttribute('aria-expanded', String(!!opts.expanded))
    if (opts.depth !== undefined) {
      row.dataset['depth'] = String(opts.depth)
      row.setAttribute('aria-level', String(opts.depth + 1))
      // steps narrow past the fourth level: 14 px a level left a name 3 px wide at depth 10 in a 216 px pane
      row.style.paddingLeft = 10 + Math.min(opts.depth, 4) * 14 + Math.max(0, opts.depth - 4) * 6 + 'px'
      const chev = el('side-chevron' + (opts.expandable ? '' : ' leaf'))
      chev.append(icon(CHEVRON))
      chev.addEventListener('click', (e) => {
        e.stopPropagation()
        opts.onToggle?.()
      })
      row.append(chev)
    }
    row.append(ic)
    const text = el('side-text')
    text.append(el('side-label', label))
    if (opts.fill !== undefined) {
      const bar = el('side-bar' + (opts.fill > settings.tuning.driveWarn / 100 ? ' warn' : ''))
      const inner = document.createElement('div')
      inner.style.width = Math.round(opts.fill * 100) + '%'
      bar.append(inner)
      text.append(bar)
    }
    if (opts.sub) text.append(el('side-sub', opts.sub))
    row.append(text)
    if (opts.pinned) {
      const pin = icon(ICON_PIN)
      pin.classList.add('side-pin')
      row.append(pin)
    }
    // (a Ctrl or middle click: a new tab behind the current one, as from the list — here it came to the front)
    row.addEventListener('click', (e) => {
      if (path === PC_PATH) return opts.onToggle?.()
      this.host.navigate(path, e.ctrlKey ? 'bgtab' : 'active')
    })
    row.addEventListener('dblclick', () => opts.onToggle?.())
    row.addEventListener('auxclick', (e) => e.button === 1 && path !== PC_PATH && this.host.navigate(path, 'bgtab'))
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      if (path === PC_PATH) return
      showMenu(e.clientX, e.clientY, [
        { label: t('開く'), action: () => this.host.navigate(path, 'active') },
        { label: t('新しいタブで開く'), action: () => this.host.navigate(path, 'tab') },
        ...(this.host.otherVisible() ? [{ label: t('反対側のペインで開く'), action: () => this.host.navigate(path, 'other') }] : []),
        ...(opts.menu ? [{ separator: true } as MenuItem, ...opts.menu] : []),
        // (as from the list, the home page and the tabs: it had no パスのコピー here; nor the recycle bin)
        ...(isPagePath(path)
          ? []
          : isMtpPath(path)
            ? [{ separator: true } as MenuItem, { label: t('プロパティ'), action: () => void api.shell.properties([path]) }]
            : [
                { separator: true } as MenuItem,
                { label: t('パスのコピー'), action: () => void api.shell.copyText(path).then(() => infoToast(t('パスをコピーしました'), 1500)) },
                { label: t('プロパティ'), action: () => void api.shell.properties([path]) }
              ])
      ])
    })
    if (opts.folderDrop) {
      // files held over a place for a moment: it opens in the active pane, and the drag goes on there (E2, as the tabs
      // and the list's folders)
      let spring = 0
      const stopSpring = (): void => {
        clearTimeout(spring)
        spring = 0
      }
      row.addEventListener('dragover', (e) => {
        if (!hasDragPaths(e.dataTransfer) || mtpIsDeviceRoot(path)) return
        e.preventDefault()
        e.dataTransfer!.dropEffect = dropEffectFor(e)
        row.classList.add('drop-target')
        if (!spring && path !== PC_PATH)
          spring = window.setTimeout(() => {
            spring = 0
            if (row.isConnected && row.classList.contains('drop-target')) this.host.navigate(path, 'active')
          }, settings.tuning.dragHoverMs)
      })
      row.addEventListener('dragleave', (e) => {
        if (!row.contains(e.relatedTarget as Node)) {
          row.classList.remove('drop-target')
          stopSpring()
        }
      })
      row.addEventListener('drop', (e) => {
        e.preventDefault()
        stopSpring()
        row.classList.remove('drop-target')
        const paths = readDragPaths(e.dataTransfer, api.pathsFromFiles)
        if (paths.length) this.host.drop(paths, path, e.ctrlKey ? 'copy' : e.shiftKey ? 'move' : null)
      })
    }
    if (opts.binDrop) {
      row.addEventListener('dragover', (e) => {
        if (!hasDragPaths(e.dataTransfer)) return
        e.preventDefault()
        e.dataTransfer!.dropEffect = binDropEffect(e)
        row.classList.add('drop-target')
      })
      row.addEventListener('dragleave', (e) => {
        if (!row.contains(e.relatedTarget as Node)) row.classList.remove('drop-target')
      })
      row.addEventListener('drop', (e) => {
        e.preventDefault()
        row.classList.remove('drop-target')
        const paths = readDragPaths(e.dataTransfer, api.pathsFromFiles)
        if (paths.length) this.host.binDrop(paths, e.shiftKey)
      })
    }
    return row
  }

  /** Standard places and the user's pinned folders, with their Windows icons. Shared with Quick Access (設定 → 全般):
   *  Windows' pins only, in Explorer's order and names — the standard places are among them when they are pinned there,
   *  and the order and names are changed in Explorer. */
  renderFavorites(): void {
    const rows: HTMLElement[] = []
    const shared = settings.shareQuickAccess
    for (const p of shared ? [] : this.placeList) {
      if (p.kind === 'home') continue
      rows.push(this.item(p.name, p.path, iconEl(stubEntry(p.path, true, 0, true), 16), { folderDrop: true, pinned: true }))
    }
    // drives are listed under PC in the tree; keep them out of the pinned list even if Windows pins them
    const list = settings.favorites.filter((f) => !isDriveRoot(f.path))
    const unpin: (f: { path: string }) => MenuItem = (f) => ({
      label: shared ? t('クイック アクセスから外す') : t('ピン留めを外す'),
      action: () => this.host.unpin(f.path)
    })
    list.forEach((f, i) => {
      if (shared) {
        // the order and the names are Windows' (クイック アクセスと共有): said where 上へ移動 / 名前の変更 would be, with
        // the way there — Explorer's home, where the pins are dragged and renamed (R4)
        const explorerHome: MenuItem = {
          label: t('並べ替え・名前の変更（エクスプローラーで）'),
          icon: G.explorer,
          action: () => void api.shell.openInExplorer('shell:::{f874310e-b6b7-47dc-bc84-b9e6b38f5903}')
        }
        rows.push(this.item(f.name, f.path, iconEl(stubEntry(f.path, true, 0, true), 16), { folderDrop: true, pinned: true, menu: [explorerHome, { separator: true }, unpin(f)] }))
        return
      }
      // the pin this row stands for, found again when its menu acts: the list may have been rebuilt meanwhile (a
      // folder renamed elsewhere remaps every pin), so neither this object nor this position is reliable by then
      const pinPath = f.path.toLowerCase()
      const isPin = (x: { path: string }): boolean => x === f || x.path.toLowerCase() === pinPath
      rows.push(
        this.item(f.name, f.path, iconEl(stubEntry(f.path, true, 0, true), 16), {
          folderDrop: true,
          pinned: true,
          menu: [
            {
              label: t('名前の変更…'),
              action: () =>
                void prompt(t('ピン留めの名前'), f.name, undefined, (v) => (v.trim() ? null : t('名前を入力してください'))).then((n) => {
                  const name = n?.trim()
                  if (!name) return // (spaces only made an empty row in the sidebar, the home page and the palette)
                  settings.favorites = settings.favorites.map((x) => (isPin(x) ? { ...x, name } : x))
                  this.host.listsChanged()
                })
            },
            {
              label: t('上へ移動'),
              disabled: i === 0,
              action: () => {
                const a = [...settings.favorites]
                const at = a.findIndex(isPin)
                if (at > 0) [a[at - 1], a[at]] = [a[at], a[at - 1]]
                settings.favorites = a
                this.host.listsChanged()
              }
            },
            {
              label: t('下へ移動'),
              disabled: i === list.length - 1,
              action: () => {
                const a = [...settings.favorites]
                const at = a.findIndex(isPin)
                if (at >= 0 && at < a.length - 1) [a[at + 1], a[at]] = [a[at], a[at + 1]]
                settings.favorites = a
                this.host.listsChanged()
              }
            },
            { separator: true },
            unpin(f)
          ]
        })
      )
    })
    keepFocus(this.pinned, () => {
      this.pinned.replaceChildren(...rows)
      if (!list.length) this.pinned.append(el('side-hint', t('フォルダーをここにドロップしてピン留め')))
    })
    this.markMissing(this.pinned)
  }

  /** Recently visited folders are on the home page only; kept for callers that redraw every list. */
  renderRecent(): void {}

  private spaces = el('side-group side-spaces')
  private labelGroup = el('side-group side-labels')

  /** A row that runs something instead of opening a folder (workspaces, labels). */
  private actionItem(label: string, ic: Element, run: () => void, opts: { sub?: string; menu?: MenuItem[]; title?: string; key: string }): HTMLElement {
    const row = document.createElement('div')
    row.className = 'side-item'
    row.tabIndex = -1
    row.setAttribute('role', 'treeitem')
    row.dataset['key'] = opts.key
    if (opts.title) row.title = opts.title
    const text = el('side-text')
    text.append(el('side-label', label))
    if (opts.sub) text.append(el('side-sub', opts.sub))
    row.append(ic, text)
    row.addEventListener('click', run)
    if (opts.menu) {
      const menu = opts.menu
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        showMenu(e.clientX, e.clientY, menu)
      })
    }
    return row
  }

  /** ワークスペース: the saved tab sets, most recently used first, and a + to save the current one. */
  renderWorkspaces(): void {
    const head = el('side-head side-head-row')
    head.append(el('side-head-text', t('ワークスペース')))
    const add = document.createElement('button')
    add.className = 'side-head-btn'
    add.title = t('今のタブをワークスペースとして保存')
    add.setAttribute('aria-label', add.title)
    add.dataset['key'] = 'ws-add'
    add.tabIndex = -1
    add.append(icon('M8 3v10M3 8h10'))
    add.addEventListener('click', () => this.host.saveWorkspace())
    head.append(add)
    const rows: HTMLElement[] = [head]
    for (const w of workspaces()) {
      rows.push(
        this.actionItem(w.name, icon(ICON_SPACE), () => this.host.openWorkspace(w.id), {
          key: 'ws:' + w.id,
          sub: workspaceSummary(w),
          title: w.panes.flatMap((p) => p.tabs.map((x) => (isPagePath(x) ? baseName(x) : x))).join('\n'),
          menu: [
            { label: t('開く'), action: () => this.host.openWorkspace(w.id) },
            { label: t('今のタブで上書き'), action: () => this.host.overwriteWorkspace(w.id) },
            {
              label: t('名前の変更…'),
              action: () =>
                void prompt(t('ワークスペースの名前'), w.name, undefined, (v) =>
                  !v.trim() ? t('名前を入力してください') : workspaceNameTaken(v, w.id) ? t('同じ名前のワークスペースがあります') : null
                ).then((n) => {
                  if (n?.trim()) renameWorkspace(w.id, n.trim())
                })
            },
            { separator: true },
            {
              label: t('削除'),
              danger: true,
              action: () =>
                void confirm(t('ワークスペースを削除'), t('「{name}」を削除しますか？（フォルダーやファイルは消えません）', { name: w.name }), t('削除'), true).then(
                  (ok) => ok && deleteWorkspace(w.id)
                )
            }
          ]
        })
      )
    }
    if (!workspaces().length) {
      const hint = el('side-hint', t('タブ一式を保存'))
      hint.title = t('今開いているタブ一式に名前を付けて保存し、あとで丸ごと開き直せます')
      rows.push(hint)
    }
    keepFocus(this.spaces, () => this.spaces.replaceChildren(...rows))
  }

  /** カラーラベル: one row per color in use, with its count. Hidden while nothing is labeled. */
  renderLabels(): void {
    const counts = labelCounts()
    const used = LABEL_COLORS.filter((c) => counts[c] > 0)
    const rows: HTMLElement[] = used.length ? [el('side-head', t('カラーラベル'))] : []
    for (const c of used) {
      const dot = el('side-swatch')
      dot.style.setProperty('--sw', LABEL_HEX[c])
      const row = this.actionItem(LABEL_NAME[c], dot, () => this.host.showLabel(c), { key: 'label:' + c, title: t('{name} のラベルが付いた項目', { name: LABEL_NAME[c] }) })
      row.append(el('side-count', String(counts[c])))
      rows.push(row)
    }
    keepFocus(this.labelGroup, () => {
      this.labelGroup.hidden = !used.length
      this.labelGroup.replaceChildren(...rows)
    })
  }

  /** Pinned folders that no longer exist get dimmed (not removed: a network drive may just be offline). Asked through
   *  existsCached: this runs on every folder change, and a pin to a sleeping NAS answered only after ~20 s each time. */
  private markMissing(group: HTMLElement): void {
    for (const row of group.querySelectorAll<HTMLElement>('.side-item')) {
      const p = row.dataset['path']
      if (!p || isPagePath(p)) continue
      void existsCached(p).then((ok) => row.classList.toggle('missing', !ok))
    }
  }

  /** the drives read again now (one mapped or let go: Windows does not always say so) */
  reloadDrives(): void {
    void this.loadDrives(false)
  }
  private async loadDrives(focused = false): Promise<void> {
    const my = ++this.driveSeq
    let list: DriveInfo[]
    try {
      list = await api.fs.drives()
    } catch {
      return
    }
    // Discard stale responses overtaken by a newer loadDrives() call
    if (my !== this.driveSeq) return
    this.drives = list
    noteDrives(this.drives)
    noteMtpDevices(this.drives)
    // (which of them offer 取り出す: asked once per drive, in the background)
    void probeEject(this.drives).then((found) => found && this.renderTree())
    // rebuilding the rows mid-drag would swallow a drop: only touch the DOM when something changed
    const sig = JSON.stringify(this.drives.map((d) => [d.path.toLowerCase(), d.label, d.type ?? 0, d.kind ?? 'drive', d.ready ?? true, !!d.locked]))
    const changed = sig !== this.driveSig
    if (changed) {
      this.driveSig = sig
      // a drive that went away, or came back as another one under the same letter (the next USB stick): what the tree
      // knew of it (folders read, branches open) was the old one's — its names led nowhere
      const now = new Map(this.drives.map((d) => [d.path.toLowerCase(), `${d.type ?? ''}|${d.kind ?? 'drive'}|${d.label}`]))
      const dropped: string[] = []
      for (const [root, info] of this.driveLabels) {
        if (now.get(root) === info) continue
        dropped.push(root)
        for (const k of [...this.children.keys()]) if (isInsideOf(k, root)) this.children.delete(k)
        for (const k of [...this.expanded]) if (k !== PC_PATH && isInsideOf(k, root)) this.expanded.delete(k)
      }
      if (dropped.length) forgetEjectFor(dropped)
      this.driveLabels = now
      this.renderTree()
    }
    if (changed || focused) this.host.onDrivesUpdated?.(this.drives, changed, focused)
  }
  /** each drive's fingerprint as last seen (root lower-cased → type|kind|label) */
  private driveLabels = new Map<string, string>()

  private toggle(path: string): void {
    const key = path.toLowerCase()
    if (this.expanded.has(key)) {
      this.expanded.delete(key)
      this.renderTree()
      return
    }
    this.expanded.add(key)
    if (path === PC_PATH) {
      this.renderTree()
      return
    }
    // what was read last time shows at once; the folder is read again every time it opens (folders come and go)
    if (this.children.has(key)) this.renderTree()
    const before = JSON.stringify(this.children.get(key) ?? null)
    void api.fs
      .subdirs(path, settings.showHidden)
      .then((names) => this.children.set(key, names))
      .catch(() => this.children.set(key, []))
      .then(() => {
        if (JSON.stringify(this.children.get(key)) !== before) this.renderTree()
      })
  }

  /** PC → drives → folders, expanded where the user opened them. */
  private renderTree(): void {
    const rows: HTMLElement[] = []
    const pcOpen = this.expanded.has(PC_PATH)
    rows.push(this.item(t('PC'), PC_PATH, icon(ICON_PC), { depth: 0, expandable: true, expanded: pcOpen, onToggle: () => this.toggle(PC_PATH) }))
    if (pcOpen) {
      for (const d of this.drives) {
        const label =
          d.kind === 'portable'
            ? d.label
            : d.locked
              ? `${d.label} (${d.path.slice(0, 2)}) — ${t('ロック済み')}`
              : `${d.label} (${d.path.slice(0, 2)})`
        const menu: MenuItem[] | undefined = driveMenu(d)
        this.addNode(rows, d.path, label, 1, iconEl(stubEntry(d.path, true, 0, true), 16), menu)
      }
    }
    keepFocus(this.tree, () => this.tree.replaceChildren(...rows))
  }

  private addNode(rows: HTMLElement[], path: string, label: string, depth: number, ic?: Element, menu?: MenuItem[]): void {
    const key = path.toLowerCase()
    const open = this.expanded.has(key)
    const kids = this.children.get(key)
    rows.push(
      this.item(label, path, ic ?? iconEl(stubEntry(path, true, 0), 16), {
        depth,
        expandable: !kids || kids.length > 0,
        expanded: open,
        folderDrop: true,
        onToggle: () => this.toggle(path),
        ...(menu ? { menu } : {})
      })
    )
    if (open && kids) {
      // a folder of tens of thousands of folders (C:\Windows\WinSxS) became as many rows, and everything below the
      // tree (workspaces, labels, the tray) a long way off: the first ones, then a row that opens the folder itself
      for (const name of kids.slice(0, TREE_KIDS_MAX)) this.addNode(rows, joinPath(path, name), name, depth + 1)
      if (kids.length > TREE_KIDS_MAX) {
        const more = this.item(t('ほか {n} 個のフォルダー…', { n: kids.length - TREE_KIDS_MAX }), path, icon(ICON_MORE), { depth: depth + 1 })
        more.classList.add('side-more')
        delete more.dataset['path'] // (not "the current folder" when that one is open)
        rows.push(more)
      }
    }
  }

  /**
   * A folder changed (a pane's watch, or the app moved / renamed something there): its branch, when the tree has read
   * it, is read again — a folder made, renamed or deleted in the list stayed as it was in the tree until the branch was
   * closed and opened, and the old name led to 「パスが見つかりません」.
   */
  branchChanged(dir: string): void {
    const key = dir.toLowerCase()
    if (!this.children.has(key)) return
    const was = this.branchTimers.get(key)
    if (was) clearTimeout(was)
    this.branchTimers.set(
      key,
      setTimeout(() => {
        this.branchTimers.delete(key)
        const before = JSON.stringify(this.children.get(key) ?? null)
        void api.fs
          .subdirs(dir, settings.showHidden)
          .then(
            (names) => void this.children.set(key, names),
            () => void this.children.set(key, [])
          )
          .then(() => {
            if (JSON.stringify(this.children.get(key)) !== before) this.renderTree()
          })
      }, 300)
    )
  }
  private branchTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Folders moved or renamed: the branches open (and read) under the old paths go with them, and the folders on both
   *  sides are read again. */
  followMoves(map: (p: string) => string, pairs: Array<{ from: string; to: string }>): void {
    const re = (k: string): string => (k === PC_PATH ? k : map(k).toLowerCase())
    this.expanded = new Set([...this.expanded].map(re))
    this.children = new Map([...this.children].map(([k, v]) => [re(k), v]))
    for (const p of pairs) for (const d of [parentOf(p.from), parentOf(p.to)]) if (d) this.branchChanged(d)
  }

  /** Drawn again (a monitor of another scale: the icons at its size) */
  redraw(): void {
    this.renderFavorites()
    this.renderTree()
    this.host.tray.render()
  }

  /** 隠しファイル shown / hidden: the open branches are read again (hidden folders come or go with it). */
  refreshTree(): void {
    const open = [...this.expanded].filter((k) => k !== PC_PATH)
    void Promise.all(
      open.map((k) =>
        api.fs.subdirs(k, settings.showHidden).then(
          (names) => void this.children.set(k, names),
          () => void this.children.set(k, [])
        )
      )
    ).then(() => this.renderTree())
  }

  /** Open the tree down to `path` (for "show in the navigation pane"). */
  async reveal(path: string): Promise<void> {
    const drive = this.drives.find((d) => isInsideOf(path, d.path))
    if (!drive) return
    this.expanded.add(PC_PATH)
    let cur = drive.path
    const parts = path.slice(drive.path.length).split('\\').filter(Boolean)
    for (const part of parts) {
      const key = cur.toLowerCase()
      if (!this.children.has(key)) this.children.set(key, await api.fs.subdirs(cur, settings.showHidden).catch(() => []))
      this.expanded.add(key)
      cur = joinPath(cur, part)
    }
    this.renderTree()
    this.setCurrent(this.currentPath)
    this.root.querySelector<HTMLElement>(`.side-item[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'nearest' })
  }
}
