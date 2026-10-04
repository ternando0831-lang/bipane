import type { DriveInfo, QuickPlace, RecentFile } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from './api'
import { ejectable, ejectDrive } from './eject'
import { existsCached } from './exists'
import { baseName, formatDate, formatSize, parentOf, stubEntry } from './format'
import { iconEl } from './icons'
import { showMenu, type MenuItem } from './menu'
import { ICON_CLOCK, ICON_DRIVE, ICON_FOLDER, ICON_STAR, icon, PLACE_ICONS, type NavWhere } from './sidebar'
import { isFavorite, settings } from './state'

export interface HomeHost {
  /** open a folder in this pane / a new tab / the other pane */
  open(path: string, where: NavWhere): void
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

  constructor(private host: HomeHost) {
    this.root.tabIndex = 0
    this.root.addEventListener('keydown', (e) => this.onKey(e))
  }

  focus(): void {
    const first = this.root.querySelector<HTMLElement>('.hcard')
    ;(first ?? this.root).focus({ preventScroll: true })
  }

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
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return go(cur + 1)
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return go(cur - 1)
    if (e.key === 'Home') return go(0)
    if (e.key === 'End') return go(cards.length - 1)
    if (e.key === 'Enter' && cur >= 0) {
      e.preventDefault()
      cards[cur].click()
    }
  }

  private card(opts: { label: string; sub?: string; path: string; isDir: boolean; icon: Node; menu?: MenuItem[]; fill?: number }): HTMLElement {
    const c = el('div', 'hcard')
    c.tabIndex = 0
    c.title = opts.path
    c.dataset['path'] = opts.path
    const ic = el('div', 'hcard-icon')
    ic.append(opts.icon)
    const text = el('div', 'hcard-text')
    text.append(el('div', 'hcard-name', opts.label))
    if (opts.fill !== undefined) {
      const bar = el('div', 'hbar' + (opts.fill > 0.9 ? ' warn' : ''))
      const inner = document.createElement('div')
      inner.style.width = Math.round(opts.fill * 100) + '%'
      bar.append(inner)
      text.append(bar)
    }
    if (opts.sub) text.append(el('div', 'hcard-sub', opts.sub))
    c.append(ic, text)
    const open = (where: NavWhere): void => (opts.isDir ? this.host.open(opts.path, where) : this.host.openFile(opts.path))
    c.addEventListener('click', (e) => open(e.ctrlKey ? 'tab' : 'active'))
    c.addEventListener('auxclick', (e) => e.button === 1 && open('tab'))
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const items: MenuItem[] = opts.isDir
        ? [
            { label: t('開く'), action: () => open('active') },
            { label: t('新しいタブで開く'), action: () => open('tab') },
            { label: t('反対側のペインで開く'), action: () => open('other') },
            { separator: true },
            {
              label: settings.shareQuickAccess
                ? isFavorite(opts.path)
                  ? t('クイック アクセスから外す')
                  : t('クイック アクセスにピン留め')
                : isFavorite(opts.path)
                  ? t('お気に入りから削除')
                  : t('お気に入りに追加'),
              action: () => this.host.toggleFavorite(opts.path)
            }
          ]
        : [
            { label: t('開く'), action: () => open('active') },
            // (with the file selected there, as from the tray, the history and the palette: R4)
            { label: t('フォルダーを開く'), action: () => (this.host.reveal ? this.host.reveal(opts.path) : this.host.open(parentOf(opts.path) ?? opts.path, 'active')) }
          ]
      if (opts.menu) items.push({ separator: true }, ...opts.menu)
      items.push({ separator: true }, { label: t('プロパティ'), action: () => void api.shell.properties([opts.path]) })
      showMenu(e.clientX, e.clientY, items)
    })
    void existsCached(opts.path).then((ok) => c.classList.toggle('missing', !ok))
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
    const h = el('div', 'hsec-head')
    h.append(icon(iconPath), el('span', '', title))
    const grid = el('div', 'hgrid')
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
    const recent = settings.recent.map((p) =>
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
    const sections = [
      this.section(t('クイックアクセス'), PLACE_ICONS.home, quick),
      this.section(t('お気に入り'), ICON_STAR, favs),
      this.section(t('最近のフォルダー'), ICON_CLOCK, recent)
    ]
    // the keyboard on a card stays on that card (or at its place) once the page is rebuilt: the card it was on leaves
    // the page, and the focus with it — to <body> (every switch back to a home tab rebuilds it, and so does any change
    // to the pins or the recent folders)
    const had = document.activeElement
    const kept = had instanceof HTMLElement && this.root.contains(had) ? { path: had.dataset['path'], index: this.cards().indexOf(had) } : null
    const last = this.host.lastSession?.()
    this.root.replaceChildren(greeting, ...(last ? [this.lastStrip(last)] : []), ...sections.filter((s): s is HTMLElement => !!s))
    if (kept) {
      const cards = this.cards()
      const same = cards[kept.index]?.dataset['path'] === kept.path ? cards[kept.index] : cards.find((c) => c.dataset['path'] === kept.path)
      ;(same ?? cards[Math.min(Math.max(kept.index, 0), cards.length - 1)] ?? this.root).focus({ preventScroll: true })
    }
    // slower sources arrive later; ignore them if the page was rebuilt meanwhile
    const [drives, files] = await Promise.all([api.fs.drives().catch((): DriveInfo[] => []), api.fs.recentFiles(12).catch((): RecentFile[] => [])])
    if (my !== this.seq) return
    const driveCards = drives.map((d) =>
      this.card({
        label: `${d.label} (${d.path.slice(0, 2)})`,
        sub: d.total ? t('空き {free} / {total}', { free: formatSize(d.free), total: formatSize(d.total) }) : undefined,
        path: d.path,
        isDir: true,
        icon: iconEl(stubEntry(d.path, true, 0, true), 32),
        fill: d.total ? (d.total - d.free) / d.total : undefined,
        ...(ejectable(d) ? { menu: [{ label: t('取り出す'), action: () => void ejectDrive(d.path) }] } : {})
      })
    )
    const fileCards = files.map((f) => {
      const icon = iconEl(stubEntry(f.path, f.isDir, f.at), 32)
      return this.card({ label: f.name, sub: `${parentOf(f.path) ?? ''}  ·  ${formatDate(f.at)}`, path: f.path, isDir: f.isDir, icon })
    })
    const more = [this.section(t('ドライブ'), ICON_DRIVE, driveCards), this.section(t('最近使った項目'), ICON_CLOCK, fileCards, 'hsec-files')]
    this.root.append(...more.filter((s): s is HTMLElement => !!s))
    // the card it was on was one of these (a drive, a recent item): back on it now that it is here again — it had been
    // left on the last card above (a USB stick plugged in redraws the page: R4). Not when the keyboard went elsewhere
    if (kept?.path) {
      const card = this.cards().find((c) => c.dataset['path'] === kept.path)
      const at = document.activeElement
      if (card && card !== at && (at === document.body || this.root.contains(at))) card.focus({ preventScroll: true })
    }
  }
}
