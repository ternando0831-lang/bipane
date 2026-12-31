import type { DriveInfo, QuickPlace, RecentFile } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { driveMenu } from './eject'
import { existsCached } from './exists'
import { baseName, formatDate, formatSize, hasDragPaths, isHomePath, parentOf, readDragPaths, stubEntry } from './format'
import { isMtpPath, mtpIsDeviceRoot, noteMtpDevices } from '@shared/mtp'
import { infoToast } from './dialog'
import { fold } from '@shared/textmatch'
import { isHeld } from './held'
import { iconEl } from './icons'
import { dropEffectFor } from './pane'
import { showMenu, type MenuItem } from './menu'
import { ICON_CLOCK, ICON_DRIVE, ICON_STAR, icon, PLACE_ICONS, type NavWhere } from './sidebar'
import { pinLabel, settings, shownRecent } from './state'

export interface HomeHost {
  /** open a folder in this pane / a new tab / the other pane */
  open(path: string, where: NavWhere): void
  /** two panes shown (「反対側のペインで開く」 is offered only then) */
  otherVisible?(): boolean
  openFile(path: string): void
  toggleFavorite(path: string): void
  removeRecent(path: string): void
  /** the pane wants keyboard focus back on a card */
  places(): QuickPlace[]
  /** the pane's own keys here (Backspace / Alt+← → back and forward, Alt+Home the user folder); true when it took it */
  navKey?(e: KeyboardEvent): boolean
  /** open the folder a file is in, with the file selected */
  reveal?(path: string): void
  /** 前回のタブ: what the last session had open (this start was on the home page), until it is reopened */
  lastSession?(): { tabs: number; names: string[] } | null
  reopenLast?(): void
  /** true when this home view belongs to the right pane (for the two-pane start hint) */
  isRightPane?(): boolean
  /** folder open in the left pane (only when the other pane is visible and shows a folder) */
  otherPaneFolder?(): string | null
  /** the card picked (a click, the keys): what the preview shows, as for an item of the list; null: none any more */
  picked?(path: string | null, isDir: boolean): void
  /** Space: クイックルック on the card picked */
  quickLook?(): void
  /** files dropped on a folder's or a drive's card: into it (Ctrl a copy, Shift a move, else as Explorer chooses) */
  drop?(paths: string[], dest: string, force: 'copy' | 'move' | null): void
}

/** パスのコピー from a card, as from the list */
function copyPath(path: string): void {
  void api.shell.copyText(path).then(() => infoToast(t('パスをコピーしました'), 1500))
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * The start page shown in a tab whose path is `home:`: quick access, favorites, recent folders, drives and
 * recently opened files as cards. Rebuilt from `settings` on every show, so it always matches the sidebar.
 */
export class HomeView {
  readonly root = el('div', 'home')
  private seq = 0

  /** 名前ジャンプ: what was typed, and when */
  private typed = ''
  private typedAt = 0

  constructor(private host: HomeHost) {
    this.root.tabIndex = 0
    this.root.addEventListener('keydown', (e) => this.onKey(e))
    // a press on the page's empty part lets go of the card picked, as a folder's list and Explorer's home do: it stayed
    // marked and in the preview, while Space and Enter acted on nothing
    this.root.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.hcard, button, a, input')) return
      const had = this.root.querySelectorAll<HTMLElement>('.hcard.selected')
      if (!had.length) return
      for (const x of had) {
        x.classList.remove('selected')
        x.setAttribute('aria-selected', 'false')
      }
      this.lastPath = null
      this.host.picked?.(null, false)
    })
  }

  /** The keyboard to the card it was on last (Tab back from the other pane, 1 画面 / 2 画面): it went to the first one. */
  focus(): void {
    const cards = this.cards()
    const last = this.lastPath ? cards.find((c) => c.dataset['path'] === this.lastPath) : undefined
    ;(last ?? cards[0] ?? this.root).focus({ preventScroll: true })
  }
  /** the card picked last on this page (by path: the page is rebuilt) */
  private lastPath: string | null = null

  private cards(): HTMLElement[] {
    return Array.from(this.root.querySelectorAll<HTMLElement>('.hcard'))
  }
  private onKey(e: KeyboardEvent): void {
    // back / forward / the user folder work here too: Alt+← moved between the cards, Alt+Home went to the first (R4)
    if (this.host.navKey?.(e)) return
    const cards = this.cards()
    if (!cards.length) return
    const cur = cards.indexOf(document.activeElement as HTMLElement)
    const go = (i: number): void => {
      e.preventDefault()
      cards[Math.max(0, Math.min(cards.length - 1, i))].focus()
    }
    // Alt+Enter: the card's properties, as its menu has them and as on an item of the list (it did nothing)
    if (e.altKey && !e.ctrlKey && e.key === 'Enter' && cur >= 0) {
      e.preventDefault()
      const path = cards[cur].dataset['path']
      if (path && !isHomePath(path)) void api.shell.properties([path])
      return
    }
    if (e.altKey) return
    // PageUp / PageDown: a pageful of cards on (they scrolled the page and left the card picked out of sight)
    if (!e.ctrlKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
      e.preventDefault()
      if (cur < 0) return go(0)
      const rows = Math.max(1, Math.floor(this.root.clientHeight / Math.max(1, cards[cur].offsetHeight)) - 1)
      let at = cur
      for (let k = 0; k < rows; k++) {
        const next = vertical(cards, at, e.key === 'PageDown' ? 1 : -1)
        if (next < 0) break
        at = next
      }
      return go(at)
    }
    // 名前ジャンプ, as in the list: letters go to the next card whose name starts so (they did nothing)
    const typing = performance.now() - this.typedAt < settings.tuning.typeAheadMs && this.typed !== ''
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && (e.key !== ' ' || typing)) {
      e.preventDefault()
      const ch = e.key
      this.typed = typing ? this.typed + ch : ch
      this.typedAt = performance.now()
      const again = this.typed.length > 1 && [...this.typed].every((c) => c === ch)
      const want = fold(again ? ch : this.typed)
      const from = this.typed.length === 1 || again ? cur + 1 : Math.max(0, cur)
      for (let n = 0; n < cards.length; n++) {
        const i = (from + n) % cards.length
        if (fold(cards[i].querySelector('.hcard-name')?.textContent ?? '').startsWith(want)) return go(i)
      }
      return
    }
    if (e.key === 'ArrowRight') return go(cur + 1)
    if (e.key === 'ArrowLeft') return go(cur - 1)
    // ↑ ↓: the card above / below in the grid, as in the list's icons and Explorer's home (↓ went to the card on the
    // right); at the top or the bottom it stays
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (cur < 0) return go(0)
      const next = vertical(cards, cur, e.key === 'ArrowDown' ? 1 : -1)
      if (next >= 0) cards[next].focus()
      return
    }
    if (e.key === 'Home') return go(0)
    if (e.key === 'End') return go(cards.length - 1)
    // Space: クイックルック, as on an item of the list (it scrolled the page) — once for a key held down, as there
    if (e.key === ' ' && !e.ctrlKey) {
      e.preventDefault()
      if (cur >= 0 && !isHeld(e)) this.host.quickLook?.()
      return
    }
    if (e.key === 'Enter' && cur >= 0) {
      e.preventDefault()
      // the list's keys: Ctrl+Enter the other pane (a new tab with one pane), Ctrl+Shift+Enter a new tab behind
      const where: NavWhere = !e.ctrlKey ? 'active' : e.shiftKey ? 'bgtab' : this.host.otherVisible?.() ? 'other' : 'tab'
      openers.get(cards[cur])?.(where)
    }
  }

  /** The card the click or the keys are on: selected, as an item in Explorer's home (the others not). */
  private select(c: HTMLElement): void {
    for (const x of this.root.querySelectorAll<HTMLElement>('.hcard.selected')) {
      if (x !== c) {
        x.classList.remove('selected')
        x.setAttribute('aria-selected', 'false')
      }
    }
    c.classList.add('selected')
    c.setAttribute('aria-selected', 'true')
    const path = c.dataset['path']
    if (!path) return
    this.lastPath = path
    this.host.picked?.(path, c.dataset['dir'] === '1')
  }

  private card(opts: { label: string; sub?: string; path: string; isDir: boolean; icon: Node; menu?: MenuItem[]; menuFn?: () => MenuItem[] | undefined; fill?: number; pinnable?: boolean }): HTMLElement {
    const c = el('div', 'hcard')
    c.tabIndex = 0
    c.setAttribute('role', 'option')
    c.setAttribute('aria-selected', 'false')
    c.title = opts.path
    c.dataset['path'] = opts.path
    c.dataset['dir'] = opts.isDir ? '1' : '0'
    const ic = el('div', 'hcard-icon')
    ic.append(opts.icon)
    const text = el('div', 'hcard-text')
    text.append(el('div', 'hcard-name', opts.label))
    if (opts.fill !== undefined) {
      const bar = el('div', 'hbar' + (opts.fill > settings.tuning.driveWarn / 100 ? ' warn' : ''))
      const inner = document.createElement('div')
      inner.style.width = Math.round(opts.fill * 100) + '%'
      bar.append(inner)
      text.append(bar)
    }
    if (opts.sub) text.append(el('div', 'hcard-sub', opts.sub))
    c.append(ic, text)
    const open = (where: NavWhere): void => (opts.isDir ? this.host.open(opts.path, where) : this.host.openFile(opts.path))
    openers.set(c, open)
    // a click selects and a double click opens, as in Explorer's home: one click opened, and a slip of the mouse opened a
    // folder or a file (the user, 2026-10-07) — or the second click of a double click landed on an item of the folder
    // the first had opened. 設定「シングルクリックで開く」 opens on one click here too, as in the list
    c.addEventListener('focus', () => this.select(c))
    // (a Ctrl or middle click: a new tab behind the current one, as from the list — here it came to the front)
    c.addEventListener('click', (e) => {
      this.select(c)
      if (settings.singleClick && e.detail === 1) open(e.ctrlKey ? 'bgtab' : 'active')
    })
    c.addEventListener('dblclick', (e) => {
      if (!settings.singleClick) open(e.ctrlKey ? 'bgtab' : 'active')
    })
    // (a folder's: a new tab behind. A file's does nothing, as in the list — it started the file)
    c.addEventListener('auxclick', (e) => e.button === 1 && opts.isDir && open('bgtab'))
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const items: MenuItem[] = opts.isDir
        ? [
            { label: t('開く'), action: () => open('active') },
            { label: t('新しいタブで開く'), action: () => open('tab') },
            // (one pane: the other is out of sight — it opened there unseen)
            ...(this.host.otherVisible?.() ?? true ? [{ label: t('反対側のペインで開く'), action: () => open('other') }] : []),
            ...(opts.pinnable === false
              ? []
              : [
                  { separator: true } as MenuItem,
                  // (the same words as the list's and the navigation pane's: here it said 「お気に入りに追加」 for the same pin)
                  { label: pinLabel(opts.path), action: () => this.host.toggleFavorite(opts.path) },
                  ...(isHomePath(opts.path) || isMtpPath(opts.path) ? [] : [{ label: t('パスのコピー'), action: () => copyPath(opts.path) }])
                ])
          ]
        : [
            { label: t('開く'), action: () => open('active') },
            // (with the file selected there, as from the tray, the history and the palette: R4 — named as there too)
            { label: t('ファイルの場所を開く'), action: () => (this.host.reveal ? this.host.reveal(opts.path) : this.host.open(parentOf(opts.path) ?? opts.path, 'active')) },
            { label: t('パスのコピー'), action: () => copyPath(opts.path) }
          ]
      const extraMenu = opts.menuFn ? opts.menuFn() : opts.menu
      if (extraMenu?.length) items.push({ separator: true }, ...extraMenu)
      items.push({ separator: true }, { label: t('プロパティ'), action: () => void api.shell.properties([opts.path]) })
      showMenu(e.clientX, e.clientY, items)
    })
    // files dropped on a folder's or a drive's card go into it, as onto the same place in the navigation pane (the page
    // refused them)
    if (opts.isDir && !isHomePath(opts.path) && !mtpIsDeviceRoot(opts.path) && this.host.drop) {
      c.addEventListener('dragover', (e) => {
        if (!hasDragPaths(e.dataTransfer)) return
        e.preventDefault()
        e.dataTransfer!.dropEffect = dropEffectFor(e)
        c.classList.add('drop-target')
      })
      c.addEventListener('dragleave', (e) => {
        if (!c.contains(e.relatedTarget as Node)) c.classList.remove('drop-target')
      })
      c.addEventListener('drop', (e) => {
        e.preventDefault()
        c.classList.remove('drop-target')
        const paths = readDragPaths(e.dataTransfer, api.pathsFromFiles)
        if (paths.length) this.host.drop?.(paths, opts.path, e.ctrlKey ? 'copy' : e.shiftKey ? 'move' : null)
      })
    }
    if (!isMtpPath(opts.path)) void existsCached(opts.path).then((ok) => c.classList.toggle('missing', !ok))
    return c
  }

  /** 前回のタブ: the last session's tabs by name, brought back with one click (this start was on the home page) */
  private lastStrip(last: { tabs: number; names: string[] }): HTMLElement {
    const s = el('div', 'hlast')
    const shown = last.names.slice(0, 3).join(t('、'))
    const text =
      last.tabs > 3 ? t('前回のタブ: {names} ほか {n} 個', { names: shown, n: last.tabs - 3 }) : t('前回のタブ: {names}', { names: shown })
    const label = el('span', 'hlast-text', text)
    label.title = last.names.join('\n')
    const b = el('button', 'btn hlast-btn', t('開き直す'))
    b.addEventListener('click', () => this.host.reopenLast?.())
    s.append(icon(ICON_CLOCK), label, b)
    return s
  }

  private section(title: string, iconPath: string, cards: HTMLElement[], cls = ''): HTMLElement | null {
    if (!cards.length) return null
    const s = el('section', 'hsec ' + cls)
    const headId = `hsec-${++homeSecSeq}`
    const h = el('h2', 'hsec-head')
    h.id = headId
    h.append(icon(iconPath), el('span', '', title))
    const grid = el('div', 'hgrid')
    grid.setAttribute('role', 'listbox')
    grid.setAttribute('aria-labelledby', headId)
    grid.append(...cards)
    s.append(h, grid)
    return s
  }

  /** Rebuild everything. Drives and recent files come from IPC; the rest from `settings`. */
  async render(): Promise<void> {
    const my = ++this.seq
    const pinCards = settings.favorites.map((f) => this.card({ label: f.name, sub: f.path, path: f.path, isDir: true, icon: iconEl(stubEntry(f.path, true, 0, true), 32) }))
    // shared with Quick Access (設定 → 全般): クイックアクセス is Windows' pins, as in Explorer's home — no お気に入り of
    // its own then
    const shared = settings.shareQuickAccess
    const quick = shared
      ? pinCards
      : this.host.places().map((p) =>
          this.card({
            label: p.kind === 'home' ? t('ユーザー フォルダー') : p.name,
            sub: p.path,
            path: p.path,
            isDir: true,
            icon: iconEl(stubEntry(p.path, true, 0, true), 32)
          })
        )
    const favs = shared ? [] : pinCards
    const recent = shownRecent().map((p) =>
      this.card({
        label: baseName(p) || p,
        sub: parentOf(p) ?? '',
        path: p,
        isDir: true,
        icon: iconEl(stubEntry(p, true, 0, true), 32),
        menu: [{ label: t('最近から削除'), action: () => this.host.removeRecent(p) }]
      })
    )
    const greeting = el('div', 'hgreet')
    greeting.append(el('div', 'hgreet-title', t('ホーム')), el('div', 'hgreet-sub', t('よく使う場所と最近の項目')))
    let guide: HTMLElement | null = null
    if (this.host.isRightPane?.()) {
      const other = this.host.otherPaneFolder?.() ?? null
      if (other) {
        guide = el('div', 'hguide')
        guide.append(el('span', 'hguide-text', t('左で開いているフォルダーをここで開く')))
        const openBtn = el('button', 'hguide-btn', t('開く'))
        openBtn.type = 'button'
        openBtn.setAttribute('aria-label', t('左のフォルダーを右のペインで開く'))
        openBtn.addEventListener('click', () => this.host.open(other, 'active'))
        guide.append(openBtn)
      } else {
        guide = el('div', 'hguide hguide-static', t('右のペインです。左と並べてフォルダーを表示できます'))
      }
    }
    const sections = [
      this.section(t('クイック アクセス'), PLACE_ICONS.home, quick),
      // (named as the navigation pane names them: 「お気に入り」 here and 「ピン留め」 there were the same folders)
      this.section(t('ピン留め'), ICON_STAR, favs),
      this.section(t('最近のフォルダー'), ICON_CLOCK, recent)
    ]
    // the keyboard on a card stays on that card (or at its place) once the page is rebuilt: the card it was on leaves
    // the page, and the focus with it — to <body> (every switch back to a home tab rebuilds it, and so does any change
    // to the pins or the recent folders)
    const had = document.activeElement
    const kept = had instanceof HTMLElement && this.root.contains(had) ? { path: had.dataset['path'], index: this.cards().indexOf(had) } : null
    const last = this.host.lastSession?.()
    // the drives and recent files as they were last time go up with the rest (every switch to a home tab draws the page
    // again, and they came 25–60 ms after it, pushing nothing but popping in); what they are now replaces them below
    const known = slower
    const shownMore = known ? this.more(known.drives, known.files) : []
    this.root.replaceChildren(greeting, ...(guide ? [guide] : []), ...(last ? [this.lastStrip(last)] : []), ...sections.filter((s): s is HTMLElement => !!s), ...shownMore)
    if (kept) {
      const cards = this.cards()
      const same = cards[kept.index]?.dataset['path'] === kept.path ? cards[kept.index] : cards.find((c) => c.dataset['path'] === kept.path)
      ;(same ?? cards[Math.min(Math.max(kept.index, 0), cards.length - 1)] ?? this.root).focus({ preventScroll: true })
    }
    // slower sources arrive later; ignore them if the page was rebuilt meanwhile
    const [drives, files] = await Promise.all([api.fs.drives().catch((): DriveInfo[] => []), api.fs.recentFiles(12).catch((): RecentFile[] => [])])
    if (my !== this.seq) return
    noteMtpDevices(drives)
    slower = { drives, files }
    if (known && JSON.stringify(known) === JSON.stringify(slower)) return
    // the keyboard on one of the cards being replaced stays on that card (or on the page)
    const at = document.activeElement
    const onMore = at instanceof HTMLElement && shownMore.some((s) => s.contains(at)) ? at.dataset['path'] : undefined
    for (const s of shownMore) s.remove()
    this.root.append(...this.more(drives, files))
    // the card it was on was one of these (a drive, a recent item): back on it now that it is here again — it had been
    // left on the last card above (a USB stick plugged in redraws the page: R4). Not when the keyboard went elsewhere
    const want = onMore ?? kept?.path
    if (want) {
      const card = this.cards().find((c) => c.dataset['path'] === want)
      const now = document.activeElement
      if (card && card !== now && (now === document.body || this.root.contains(now))) card.focus({ preventScroll: true })
    }
  }

  /** The drives and portable devices, plus recently used files, as sections (none for an empty one). */
  private more(drives: DriveInfo[], files: RecentFile[]): HTMLElement[] {
    const driveCards = drives.map((d) => {
      const portable = d.kind === 'portable'
      const label = portable ? d.label : `${d.label} (${d.path.slice(0, 2)})`
      const sub = d.total
        ? t('空き {free} / {total}', { free: formatSize(d.free), total: formatSize(d.total) })
        : d.locked
          ? t('BitLocker でロックされています')
          : portable
            ? d.desc || t('ポータブル デバイス')
            : undefined
      return this.card({
        label,
        sub,
        path: d.path,
        isDir: true,
        icon: iconEl(stubEntry(d.path, true, 0, true), 32),
        fill: d.total ? (d.total - d.free) / d.total : undefined,
        // Evaluated dynamically at right-click time so background probeEject() results show up immediately
        menuFn: () => driveMenu(d),
        pinnable: !portable
      })
    })
    const fileCards = files.map((f) => {
      const icon = iconEl(stubEntry(f.path, f.isDir, f.at), 32)
      return this.card({ label: f.name, sub: `${parentOf(f.path) ?? ''}  ·  ${formatDate(f.at)}`, path: f.path, isDir: f.isDir, icon })
    })
    const hasPortable = drives.some((d) => d.kind === 'portable')
    const more = [this.section(hasPortable ? t('デバイスとドライブ') : t('ドライブ'), ICON_DRIVE, driveCards), this.section(t('最近使った項目'), ICON_CLOCK, fileCards, 'hsec-files')]
    return more.filter((s): s is HTMLElement => !!s)
  }
}

/** each card's way of opening what it shows (Enter, the double click) */
const openers = new WeakMap<HTMLElement, (where: NavWhere) => void>()
let homeSecSeq = 0

/**
 * The card in the nearest row below (`dir` 1) or above (-1) the one at `cur`, the one closest under / over its middle —
 * rows of one section, or the next section's first row. -1 when there is none.
 */
function vertical(cards: HTMLElement[], cur: number, dir: 1 | -1): number {
  const r = cards[cur].getBoundingClientRect()
  const mid = r.left + r.width / 2
  const middle = r.top + r.height / 2
  let best = -1
  let bestRow = Infinity
  let bestDx = Infinity
  cards.forEach((c, i) => {
    if (i === cur) return
    const q = c.getBoundingClientRect()
    if (dir > 0 ? q.top <= middle : q.bottom >= middle) return
    // how far the row is (smaller: nearer); cards of one row share it within a pixel
    const row = dir > 0 ? q.top : -q.bottom
    const dx = Math.abs(q.left + q.width / 2 - mid)
    if (row < bestRow - 1 || (Math.abs(row - bestRow) <= 1 && dx < bestDx)) {
      best = i
      bestRow = row
      bestDx = dx
    }
  })
  return best
}

/** what the drives and the recent files were when a home page last asked (both home pages share it) */
let slower: { drives: DriveInfo[]; files: RecentFile[] } | null = null

/** A drive came or went: the next home page waits for the drives as they are now (not one that was just taken out). */
export function forgetHomeDrives(): void {
  slower = null
}
