import { G } from './glyphs'
import { closeMenu, isMenuOpen, showMenu, svgIcon, type MenuItem } from './menu'
import { copyToClipboard } from './ops'
import type { PaneView } from './pane'
import { COLUMNS, feature, settings, VIEW_LABEL, VIEW_MODES, type ColumnKey } from './state'
import { keyLabel } from './keys'
import { apps, openInCode } from './apps'
import { api } from './api'
import { t } from '@shared/i18n'

export interface CommandHost {
  active(): PaneView
  /** false while the layout is collapsed to one pane */
  otherVisible(): boolean
  setShowHidden(on: boolean): void
  previewVisible(): boolean
  togglePreview(): void
  openSettings(): void
}

const VIEW_ICON = { details: G.details, list: G.list, icons: G.icons, large: G.large } as const
const SORT_KEYS: ColumnKey[] = ['name', 'mtime', 'ext', 'size', 'birthtime']

/**
 * The command bar in the title-bar row (Windows 11 Explorer's toolbar): 新規作成 / cut copy paste rename delete /
 * 並べ替え / 表示 / … — always acting on the active pane. Buttons follow its selection (`update`).
 */
export class CommandBar {
  private btns = new Map<string, HTMLButtonElement>()
  private dual: HTMLElement[] = []

  constructor(
    private root: HTMLElement,
    private host: CommandHost
  ) {
    const p = (): PaneView => host.active()
    this.menuButton('new', G.add, t('新規作成'), t('新規作成'), () => [
      { label: t('フォルダー'), icon: G.newFolder, shortcut: keyLabel('newFolder', 'Ctrl+Shift+N'), action: () => void p().createFolder() },
      { label: t('テキスト ドキュメント'), icon: G.newFile, action: () => void p().createFile() }
    ])
    this.sep()
    this.button('cut', G.cut, t('切り取り') + '  Ctrl+X', () => void copyToClipboard(p().selectedPaths, true))
    this.button('copy', G.copy, t('コピー') + '  Ctrl+C', () => void copyToClipboard(p().selectedPaths, false))
    this.button('paste', G.paste, t('貼り付け') + '  Ctrl+V', () => void p().paste())
    this.button('rename', G.rename, t('名前の変更') + '  F2', () => void p().rename())
    this.button('delete', G.delete, t('削除') + '  Delete', () => void p().deleteSelected(false))
    this.sep()
    this.menuButton('sort', G.sort, t('並べ替え'), t('並べ替え'), () => {
      const tab = p().tab
      return [
        ...SORT_KEYS.map((k) => ({ label: COLUMNS[k].label, checked: tab.sortKey === k, action: () => p().sortBy(k, tab.sortAsc) })),
        { separator: true },
        { label: t('昇順'), checked: tab.sortAsc, action: () => p().sortBy(tab.sortKey, true) },
        { label: t('降順'), checked: !tab.sortAsc, action: () => p().sortBy(tab.sortKey, false) }
      ]
    })
    this.menuButton('view', G.view, t('表示'), t('表示'), () => {
      const tab = p().tab
      return [
        ...[...VIEW_MODES].reverse().map((m) => ({
          label: VIEW_LABEL[m],
          icon: VIEW_ICON[m],
          checked: tab.view === m ? true : undefined,
          shortcut: VIEW_SHORTCUT[m],
          action: () => p().setView(m)
        })),
        { separator: true },
        { label: t('隠しファイル'), checked: settings.showHidden, shortcut: keyLabel('hidden', 'Ctrl+H'), action: () => host.setShowHidden(!settings.showHidden) },
        { label: t('プレビュー ウィンドウ'), checked: host.previewVisible(), shortcut: keyLabel('preview', 'Alt+P'), action: () => host.togglePreview() },
        // Explore Me's own ways of looking at a folder (設定 → 機能 can switch them off)
        ...(feature('flat') || feature('usage') ? [{ separator: true }] : []),
        ...(feature('flat') ? [{ label: t('フラット表示'), checked: !!tab.search?.flat, action: () => void p().toggleFlat() }] : []),
        ...(feature('usage') ? [{ label: t('容量の内訳'), checked: !!tab.usage, action: () => p().toggleUsage() }] : [])
      ]
    })
    this.menuButton('more', G.more, '', t('その他'), () => {
      const pane = p()
      const sel = pane.selectedPaths
      return [
        { label: t('すべて選択'), icon: G.selectAll, shortcut: keyLabel('selectAll', 'Ctrl+A'), action: () => pane.selectAll() },
        { label: t('選択の解除'), icon: G.clear, shortcut: keyLabel('deselect', 'Ctrl+Shift+A'), action: () => pane.deselectAll() },
        { label: t('選択の切り替え'), icon: G.invert, shortcut: keyLabel('invert', 'Ctrl+I'), action: () => pane.invertSelection() },
        { separator: true },
        { label: t('パスのコピー'), icon: G.link, shortcut: keyLabel('copyPath', 'Ctrl+Shift+C'), action: () => void api.shell.copyText(sel.join('\r\n') || pane.tab.path) },
        { label: t('圧縮して zip にする'), icon: G.zip, disabled: !sel.length, action: () => void pane.zipSelected() },
        { label: t('フォルダーのサイズを計算'), icon: G.size, shortcut: keyLabel('size', 'Alt+S'), disabled: !sel.length, action: () => pane.computeSelectedSizes() },
        { label: t('ターミナルで開く'), icon: G.terminal, shortcut: keyLabel('terminal', 'Ctrl+`'), action: () => void api.shell.openTerminal(pane.tab.path) },
        ...(apps.code ? [{ label: t('{app} で開く', { app: apps.code }), icon: G.code, action: () => openInCode(pane.tab.path) }] : []),
        { separator: true },
        { label: t('プロパティ'), icon: G.properties, shortcut: keyLabel('properties', 'Alt+Enter'), action: () => pane.showProperties() },
        { label: t('設定'), icon: G.settings, shortcut: keyLabel('settings', 'Ctrl+,'), action: () => host.openSettings() }
      ]
    })
    // Explore Me's own: the two-pane transfers (only while two panes are shown)
    this.dual.push(this.sep())
    this.dual.push(this.button('toOtherCopy', G.toOtherCopy, t('反対側へコピー') + '  Shift+F5', () => void p().transferToOther('copy'), t('反対側へコピー')))
    this.dual.push(this.button('toOtherMove', G.toOtherMove, t('反対側へ移動') + '  Shift+F6', () => void p().transferToOther('move'), t('反対側へ移動')))
    // buttons are not focus stops: keyboard focus stays in the file list
    root.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('button')) e.preventDefault()
    })
  }

  private sep(): HTMLElement {
    const s = document.createElement('div')
    s.className = 'cmd-sep'
    this.root.append(s)
    return s
  }

  private button(id: string, icon: string, title: string, fn: () => void, label?: string): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'cmd' + (label ? ' labeled' : '')
    b.title = title
    b.append(svgIcon(icon))
    if (label) b.append(Object.assign(document.createElement('span'), { textContent: label }))
    b.addEventListener('click', () => {
      fn()
      this.host.active().focus()
    })
    this.root.append(b)
    this.btns.set(id, b)
    return b
  }

  private menuButton(id: string, icon: string, label: string, title: string, items: () => MenuItem[]): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'cmd' + (label ? ' labeled' : '') + ' has-menu'
    b.title = title
    b.append(svgIcon(icon))
    if (label) {
      b.append(Object.assign(document.createElement('span'), { textContent: label }))
      b.append(svgIcon(G.chevronDown, 12))
    }
    // a second click on the same button closes its menu. By the time `click` arrives the press has already
    // closed the menu (menu.ts closes on any mousedown outside it) and cleared `open`, so remember the state at
    // pointerdown, which comes before both
    let wasOpen = false
    b.addEventListener('pointerdown', () => (wasOpen = b.classList.contains('open')))
    b.addEventListener('click', () => {
      if (wasOpen) {
        wasOpen = false
        if (isMenuOpen()) closeMenu()
        return
      }
      const r = b.getBoundingClientRect()
      showMenu(r.left, r.bottom + 4, items())
      b.classList.add('open')
      const clear = (): void => b.classList.remove('open')
      setTimeout(() => document.addEventListener('mousedown', clear, { once: true, capture: true }), 0)
    })
    this.root.append(b)
    this.btns.set(id, b)
    return b
  }

  /** Enable what makes sense for the active pane's current state. */
  update(): void {
    const pane = this.host.active()
    const home = pane.isHome
    const sel = home ? 0 : pane.selectedPaths.length
    const set = (id: string, on: boolean): void => {
      const b = this.btns.get(id)
      if (b) b.disabled = !on
    }
    set('new', !home)
    set('cut', sel > 0)
    set('copy', sel > 0)
    set('paste', !home)
    set('rename', sel > 0)
    set('delete', sel > 0)
    set('sort', !home)
    set('view', !home)
    set('toOtherCopy', sel > 0)
    set('toOtherMove', sel > 0)
    for (const el of this.dual) el.hidden = !this.host.otherVisible()
  }
}

const VIEW_SHORTCUT: Record<string, string> = { large: 'Ctrl+Shift+2', icons: 'Ctrl+Shift+3', list: 'Ctrl+Shift+5', details: 'Ctrl+Shift+6' }
