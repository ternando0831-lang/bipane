import { G } from './glyphs'
import { closeMenu, isMenuOpen, showMenu, svgIcon, type MenuItem } from './menu'
import { canPaste } from './ops'
import type { PaneView } from './pane'
import { COLUMNS, feature, GROUP_KEYS, type ColumnKey } from './state'
import { viewMenuItems } from './viewmenu'
import { keyLabel, withKey } from './keys'
import { apps, openInCode, openTerminal } from './apps'
import { t } from '@shared/i18n'
import { newFileTypes } from './newtypes'
import { networkDriveDialog } from './eject'
import { findDuplicates } from './dupes-panel'

export interface CommandHost {
  active(): PaneView
  /** false while the layout is collapsed to one pane */
  otherVisible(): boolean
  setShowHidden(on: boolean): void
  previewVisible(): boolean
  togglePreview(): void
  /** ファイル名拡張子 / 項目チェック ボックス from 「表示」, as 設定 changes them */
  setListPrefs(patch: { extensions?: 'show' | 'hide'; checkboxes?: boolean }): void
  openSettings(): void
  openHistory(page: 'steps' | 'deleted'): void
  /** フォルダーの比較 (comparemode.ts) */
  compareOn(): boolean
  toggleCompare(): void
  compareOnlyDiff(): boolean
  setCompareOnlyDiff(on: boolean): void
  /** 同期ナビゲーション: on, and switch it (it belongs with the comparison: going into a folder on both sides) */
  syncNavOn(): boolean
  setSyncNav(on: boolean): void
}

const SORT_KEYS: ColumnKey[] = ['name', 'mtime', 'ext', 'size', 'birthtime', 'taken', 'dims', 'duration']

/**
 * The command bar in the title-bar row (Windows 11 Explorer's toolbar): 新規作成 / cut copy paste rename delete /
 * 並べ替え / 表示 / … — always acting on the active pane. Buttons follow its selection (`update`).
 */
export class CommandBar {
  private btns = new Map<string, HTMLButtonElement>()
  /** each button's icon, and a menu button's items (what … shows for a button that did not fit) */
  private icons = new Map<string, string>()
  private menus = new Map<string, () => MenuItem[]>()
  private dual: HTMLElement[] = []
  /** 元の場所に戻す / ごみ箱を空にする and the line before them: only on the recycle bin page */
  private trashBtns: HTMLElement[] = []
  /** ここに展開 / 書庫と同じフォルダーに取り出す and the line before it: only for selected archives or inside an archive */
  private archiveBtns: HTMLElement[] = []

  constructor(
    private root: HTMLElement,
    private host: CommandHost
  ) {
    const p = (): PaneView => host.active()
    this.menuButton('new', G.add, t('新規作成'), t('新規作成'), () => [
      { label: t('フォルダー'), icon: G.newFolder, shortcut: keyLabel('newFolder', 'Ctrl+Shift+N'), action: () => void p().createFolder() },
      ...(p().inMtp
        ? []
        : [
            { label: t('テキスト ドキュメント'), icon: G.newFile, shortcut: keyLabel('newFile', ''), action: () => void p().createFile() },
            // Windows' own 「新規作成」 kinds on this PC (Word, Excel…)
            ...(newFileTypes().length ? [{ separator: true }] : []),
            ...newFileTypes().map((k) => ({ label: k.name, icon: G.newFile, action: () => void p().createFile(k) }))
          ])
    ])
    this.sep()
    this.button('cut', G.cut, () => withKey(t('切り取り'), keyLabel('cut', 'Ctrl+X')), () => void p().copySelection(true))
    this.button('copy', G.copy, () => withKey(t('コピー'), keyLabel('copy', 'Ctrl+C')), () => void p().copySelection(false))
    this.button('paste', G.paste, () => withKey(t('貼り付け'), keyLabel('paste', 'Ctrl+V')), () => void p().paste())
    this.button('rename', G.rename, () => withKey(t('名前の変更'), keyLabel('rename', 'F2')), () => void p().rename())
    this.button('delete', G.delete, () => withKey(t('削除'), keyLabel('delete', 'Delete')), () => void p().deleteSelected(false))
    this.sep()
    this.menuButton('sort', G.sort, t('並べ替え'), t('並べ替え'), () => {
      const tab = p().tab
      // (the recycle bin page: its own columns — 元の場所, 削除日時)
      if (p().isTrash) return p().trash.sortMenu()
      return [
        ...SORT_KEYS.map((k) => ({ label: COLUMNS[k].label, checked: tab.sortKey === k, action: () => p().sortBy(k, tab.sortAsc) })),
        { separator: true },
        { label: t('昇順'), checked: tab.sortAsc, action: () => p().sortBy(tab.sortKey, true) },
        { label: t('降順'), checked: !tab.sortAsc, action: () => p().sortBy(tab.sortKey, false) },
        // Explorer's 「グループで表示」
        { separator: true },
        { label: t('グループなし'), checked: !tab.group, action: () => p().setGroup(null) },
        ...GROUP_KEYS.map((k) => ({ label: t('グループ: {name}', { name: COLUMNS[k].label }), checked: tab.group === k, action: () => p().setGroup(k) }))
      ]
    })
    this.menuButton('view', G.view, t('表示'), t('表示'), () => {
      const tab = p().tab
      return [
        ...viewMenuItems({
          view: () => p().tab.view,
          setView: (m) => p().setView(m),
          setShowHidden: (on) => host.setShowHidden(on),
          previewVisible: () => host.previewVisible(),
          togglePreview: () => host.togglePreview(),
          setListPrefs: (patch) => host.setListPrefs(patch)
        }),
        // Bipane's own ways of looking at a folder (設定 → 機能 can switch them off)
        ...(feature('flat') || feature('usage') ? [{ separator: true }] : []),
        ...(feature('flat') ? [{ label: t('フラット表示'), checked: !!tab.search?.flat, disabled: p().inArchive, action: () => void p().toggleFlat() }] : []),
        ...(feature('usage') ? [{ label: t('容量の内訳'), checked: !!tab.usage, disabled: p().inArchive || p().inMtp, action: () => p().toggleUsage() }] : [])
      ]
    })
    // the recycle bin page: Explorer's own two buttons there (shown only on it)
    this.trashBtns.push(this.sep())
    this.trashBtns.push(this.button('binEmpty', G.binEmpty, () => t('ごみ箱を空にする'), () => void p().trash.empty(), t('ごみ箱を空にする')))
    this.trashBtns.push(this.button('binRestore', G.binRestore, () => this.binRestoreTitle(), () => void p().trash.restoreSelected(), this.binRestoreLabel()))
    for (const el of this.trashBtns) el.hidden = true
    // archives selected (in a local folder) or browsing inside an archive: promote extraction to the bar
    this.archiveBtns.push(this.sep())
    this.archiveBtns.push(
      this.button(
        'extract',
        G.zip,
        () => withKey(this.extractLabel(), keyLabel('unzip', '')),
        () => void p().unzipSelected(false),
        this.extractLabel()
      )
    )
    for (const el of this.archiveBtns) el.hidden = true
    this.menuButton('more', G.more, '', t('その他'), () => {
      const pane = p()
      // the home page and the recycle bin are no folders (their paths are the virtual `home:`, `trash:`): nothing here
      // that acts on "this folder" — it handed home: to the terminal, the clipboard and VS Code
      const home = pane.isPage
      const sel = home ? [] : pane.selectedPaths
      // (inside an archive nothing is written, and nothing there is a folder a program can be opened in)
      const ro = pane.inArchive
      const mtp = pane.inMtp
      // (the recycle bin page selects its items as a folder does)
      const noPick = home && !pane.isTrash
      return [
        // the bar's own buttons that did not fit (fit()), in the bar's order
        ...this.overflowItems(),
        ...(this.overflowed.length ? [{ separator: true }] : []),
        { label: t('すべて選択'), icon: G.selectAll, shortcut: keyLabel('selectAll', 'Ctrl+A'), disabled: noPick, action: () => pane.selectAll() },
        { label: t('選択の解除'), icon: G.clear, shortcut: keyLabel('deselect', 'Ctrl+Shift+A'), disabled: noPick, action: () => pane.deselectAll() },
        { label: t('選択の切り替え'), icon: G.invert, shortcut: keyLabel('invert', 'Ctrl+I'), disabled: noPick, action: () => pane.invertSelection() },
        { label: t('パターンで選択…'), icon: G.selectAll, shortcut: keyLabel('selectPattern', ''), disabled: home, action: () => void pane.selectByPattern() },
        { separator: true },
        { label: t('パスのコピー'), icon: G.link, shortcut: keyLabel('copyPath', 'Ctrl+Shift+C'), disabled: home || mtp, action: () => pane.copyPaths(sel.join('\r\n') || pane.tab.path) },
        ...(ro && !this.overflowed.includes('extract') ? [{ label: t('書庫と同じフォルダーに取り出す'), icon: G.zip, disabled: !!pane.tab.locked, action: () => void pane.unzipSelected(false) }] : []),
        { label: t('圧縮して zip にする'), icon: G.zip, shortcut: keyLabel('zip', ''), disabled: !sel.length || ro || mtp, action: () => void pane.zipSelected() },
        { label: t('その他の形式で圧縮…'), icon: G.zip, shortcut: keyLabel('pack', ''), disabled: !sel.length || ro || mtp, action: () => void pane.packSelected() },
        // (folders only: with files alone picked it could be pressed and did nothing)
        { label: t('フォルダーのサイズを計算'), icon: G.size, shortcut: keyLabel('size', 'Alt+S'), disabled: !pane.selectedEntries.some((e) => e.isDir) || ro || mtp, action: () => pane.computeSelectedSizes() },
        { label: t('中身が同じファイルを探す…'), icon: G.twins, shortcut: keyLabel('dupes', ''), disabled: home || ro || mtp, action: () => void findDuplicates(pane) },
        { label: t('ターミナルで開く'), icon: G.terminal, shortcut: keyLabel('terminal', 'Ctrl+`'), disabled: home || ro || mtp, action: () => openTerminal(pane.tab.path) },
        ...(apps.code ? [{ label: t('{app} で開く', { app: apps.code }), icon: G.code, shortcut: keyLabel('vscode', ''), disabled: home || ro || mtp, action: () => openInCode(pane.tab.path) }] : []),
        ...(feature('history')
          ? [
              { separator: true },
              { label: t('操作の履歴…'), icon: G.history, shortcut: keyLabel('history', 'Ctrl+Shift+H'), action: () => host.openHistory('steps') },
              { label: t('このフォルダーで削除した項目…'), icon: G.binRestore, shortcut: keyLabel('deletedHere', ''), disabled: home || ro || mtp, action: () => host.openHistory('deleted') }
            ]
          : []),
        // the home page is this app's この PC: Explorer's …　there has these two (E5)
        ...(home
          ? [
              { separator: true },
              { label: t('ネットワーク ドライブの割り当て…'), icon: G.drive, shortcut: keyLabel('mapDrive', ''), action: () => void networkDriveDialog('map') },
              { label: t('ネットワーク ドライブの切断…'), icon: G.drive, shortcut: keyLabel('disconnectDrive', ''), action: () => void networkDriveDialog('disconnectDialog') }
            ]
          : []),
        { separator: true },
        { label: t('プロパティ'), icon: G.properties, shortcut: keyLabel('properties', 'Alt+Enter'), disabled: home, action: () => pane.showProperties() },
        { label: t('設定'), icon: G.settings, shortcut: keyLabel('settings', 'Ctrl+,'), action: () => host.openSettings() }
      ]
    })
    // Bipane's own: the two-pane transfers (only while two panes are shown)
    this.dual.push(this.sep())
    this.dual.push(
      this.button('toOtherCopy', G.toOtherCopy, () => withKey(t('反対側へコピー'), keyLabel('toOtherCopy', 'Shift+F5')), () => void p().transferToOther('copy'), t('反対側へコピー'))
    )
    this.dual.push(
      this.button('toOtherMove', G.toOtherMove, () => withKey(t('反対側へ移動'), keyLabel('toOtherMove', 'Shift+F6')), () => void p().transferToOther('move'), t('反対側へ移動'))
    )
    // フォルダーの比較: on / off, and while on what it offers
    this.dual.push(
      this.menuButton('compare', G.compare, t('比較'), t('左右のフォルダーを比較'), () => {
        const on = host.compareOn()
        const items: MenuItem[] = [
          { label: on ? t('比較をやめる') : t('左右のフォルダーを比較'), icon: G.compare, shortcut: keyLabel('compare', 'Shift+F2'), action: () => host.toggleCompare() }
        ]
        if (!on) return items
        // which way the copies go, said in the items: the pane the keyboard is in is "this side" (R4)
        const way = p().index === 0 ? t('左 → 右') : t('右 → 左')
        return [
          ...items,
          { separator: true },
          { label: t('違いだけ表示'), checked: host.compareOnlyDiff(), action: () => host.setCompareOnlyDiff(!host.compareOnlyDiff()) },
          { label: t('違う項目を選ぶ'), disabled: p().isPage, action: () => p().selectCompared() },
          // (the folders on both sides are not compared inside: going into one on both sides at once is this — while
          // 設定 → 機能 has it: switched off there, it came on from here all the same, R5)
          ...(feature('syncNav') ? [{ label: t('同期ナビゲーション'), checked: host.syncNavOn(), action: () => host.setSyncNav(!host.syncNavOn()) }] : []),
          { separator: true },
          { label: t('新しい方を反対側へコピー（{way}）', { way }), icon: G.toOtherCopy, disabled: p().isPage, action: () => void p().sendCompared('newer') },
          { label: t('こちらだけの項目を反対側へコピー（{way}）', { way }), icon: G.toOtherCopy, disabled: p().isPage, action: () => void p().sendCompared('only') }
        ]
      })
    )
    // buttons are not focus stops: keyboard focus stays in the file list — nor is the bar itself (a press between two
    // buttons put the keyboard on <body>)
    root.addEventListener('mousedown', (e) => e.preventDefault())
    // (a frame later: fitting changes the bar's own width, which would otherwise report back in the same frame)
    const scheduleFit = (): void => {
      if (this.fitRaf) return
      this.fitRaf = requestAnimationFrame(() => {
        this.fitRaf = 0
        this.fit()
      })
    }
    new ResizeObserver(scheduleFit).observe(root)
    window.addEventListener('resize', scheduleFit)
  }

  private fitRaf = 0
  /** signature of button visibility & label lengths so update() skips fit() (and layout reads) on cursor/selection moves */
  private lastFitSig = ''
  /** ids of the buttons moved into … because the bar ran out of room (last first) */
  private overflowed: string[] = []
  /**
   * Explorer's way when the window is narrow: first the labels go (icons only), then buttons from the end move into
   * the … menu. Without it they were cut off one by one without a sign (below 1218px 反対側へ…, below 860 並べ替え).
   */
  private fit(): void {
    const root = this.root
    const fits = (): boolean => root.scrollWidth <= root.clientWidth + 1
    root.classList.remove('compact')
    for (const id of this.overflowed) this.btns.get(id)?.classList.remove('overflowed')
    this.overflowed = []
    if (fits()) return
    root.classList.add('compact')
    for (const id of ['compare', 'toOtherMove', 'toOtherCopy', 'extract', 'binRestore', 'binEmpty', 'view', 'sort', 'delete', 'rename', 'paste', 'copy', 'cut', 'new']) {
      if (fits()) break
      const b = this.btns.get(id)
      if (!b || b.hidden) continue
      b.classList.add('overflowed')
      this.overflowed.push(id)
    }
  }
  /** The buttons in … : a button runs as it would from the bar, a menu button opens its menu beside it (a submenu). */
  private overflowItems(): MenuItem[] {
    return [...this.overflowed].reverse().map((id): MenuItem => {
      const b = this.btns.get(id)!
      const [label, key] = b.title.split('  ')
      const items = this.menus.get(id)
      return {
        label,
        icon: this.icons.get(id),
        shortcut: items ? undefined : key || undefined,
        disabled: b.disabled,
        ...(items ? { submenu: items } : { action: () => b.click() })
      }
    })
  }

  private sep(): HTMLElement {
    const s = document.createElement('div')
    s.className = 'cmd-sep'
    this.root.append(s)
    return s
  }

  /** `title` is read each time the pointer comes over the button: the shortcut in it follows 設定 → ショートカット. */
  private button(id: string, icon: string, title: () => string, fn: () => void, label?: string): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'cmd' + (label ? ' labeled' : '')
    const tip = title()
    b.title = tip
    b.setAttribute('aria-label', label ?? tip.split('  ')[0])
    b.addEventListener('pointerenter', () => {
      const next = title()
      b.title = next
      if (!label) b.setAttribute('aria-label', next.split('  ')[0])
    })
    b.append(svgIcon(icon))
    if (label) b.append(Object.assign(document.createElement('span'), { textContent: label }))
    b.addEventListener('click', () => {
      // the button never takes the focus (mousedown below): the keyboard goes back to the list — unless the command
      // put it somewhere itself (名前の変更's box, a dialog), which pulling it back would cancel
      const before = document.activeElement
      fn()
      if (document.activeElement === before) this.host.active().focus()
    })
    this.root.append(b)
    this.btns.set(id, b)
    this.icons.set(id, icon)
    return b
  }

  private menuButton(id: string, icon: string, label: string, title: string, items: () => MenuItem[]): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'cmd' + (label ? ' labeled' : '') + ' has-menu'
    b.title = title
    b.setAttribute('aria-label', label || title)
    b.setAttribute('aria-haspopup', 'menu')
    b.setAttribute('aria-expanded', 'false')
    b.append(svgIcon(icon))
    if (label) {
      b.append(Object.assign(document.createElement('span'), { textContent: label }))
      b.append(svgIcon(G.chevronDown, 12))
    }
    // a second click on the same button closes its menu. By the time `click` arrives the press has already
    // closed the menu (menu.ts closes on any mousedown outside it) and cleared `open`, so remember the state at
    // pointerdown, which comes before both
    let wasOpen = false
    // (a menu closed by Esc, a key or another window leaves `open` behind: only a menu really up counts)
    b.addEventListener('pointerdown', () => (wasOpen = b.classList.contains('open') && isMenuOpen()))
    b.addEventListener('click', () => {
      if (wasOpen) {
        wasOpen = false
        if (isMenuOpen()) closeMenu()
        return
      }
      const r = b.getBoundingClientRect()
      for (const x of this.btns.values()) {
        x.classList.remove('open')
        if (x.hasAttribute('aria-expanded')) x.setAttribute('aria-expanded', 'false')
      }
      // pressed while its menu is up — and no longer once the menu goes, however it goes (Esc, an item chosen with
      // Enter, another window: the button stayed pressed until the next click anywhere)
      showMenu(r.left, r.bottom + 4, items(), undefined, {
        onClose: () => {
          b.classList.remove('open')
          b.setAttribute('aria-expanded', 'false')
        }
      })
      b.classList.add('open')
      b.setAttribute('aria-expanded', 'true')
    })
    this.root.append(b)
    this.btns.set(id, b)
    this.icons.set(id, icon)
    this.menus.set(id, items)
    return b
  }

  /** 元の場所に戻す on the recycle bin page: the items selected, or with none selected every item (Explorer's two) — short
   *  in the bar, said whole in its tooltip */
  private binRestoreLabel(): string {
    const p = this.host.active()
    return p.isTrash && p.trash.pickedCount ? t('元の場所に戻す') : t('すべて元の場所に戻す')
  }
  private binRestoreTitle(): string {
    const p = this.host.active()
    return p.isTrash && p.trash.pickedCount ? t('選んだ項目を元の場所に戻す') : t('すべての項目を元の場所に戻す')
  }
  private extractLabel(): string {
    return this.host.active().inArchive ? t('書庫と同じフォルダーに取り出す') : t('ここに展開')
  }

  /** Enable what makes sense for the active pane's current state. */
  update(): void {
    const pane = this.host.active()
    const home = pane.isPage
    const bin = pane.isTrash
    const sel = home ? 0 : pane.selectedCount
    // inside an archive (shown read-only) only what reads: copy, and taking items to the other side
    const ro = pane.inArchive
    const mtpRoot = pane.inMtpRoot
    const set = (id: string, on: boolean): void => {
      const b = this.btns.get(id)
      if (b) b.disabled = !on
    }
    // (a list of results — search, フラット表示, a label's — has no folder of its own to make or paste into: off, as
    // Explorer's are in search results; on, they were pressed and refused)
    const found = !home && !!pane.tab.search
    set('new', !home && !ro && !found && !mtpRoot)
    set('cut', sel > 0 && !ro && !mtpRoot)
    set('copy', sel > 0)
    set('paste', !home && !ro && !found && !mtpRoot && canPaste()) // (on only with something to paste, as in Explorer)
    set('rename', sel > 0 && !ro && !mtpRoot)
    // (the recycle bin page: 削除 is out of the bin for good, for the items selected there)
    set('delete', bin ? pane.trash.pickedCount > 0 : sel > 0 && !ro && !mtpRoot)
    set('sort', !home || bin)
    set('view', !home)
    set('toOtherCopy', sel > 0)
    set('toOtherMove', sel > 0 && !ro && !mtpRoot)
    for (const el of this.trashBtns) el.hidden = !bin
    if (bin) {
      const restore = this.btns.get('binRestore')!
      const label = this.binRestoreLabel()
      const span = restore.querySelector('span')
      if (span && span.textContent !== label) span.textContent = label
      restore.setAttribute('aria-label', label)
      restore.title = this.binRestoreTitle()
      restore.disabled = !pane.trash.count
      this.btns.get('binEmpty')!.disabled = !pane.trash.canEmpty
    }
    const showExtract = !home && !pane.inMtp && (ro || pane.allSelectedArchives)
    for (const el of this.archiveBtns) el.hidden = !showExtract
    if (showExtract) {
      const btn = this.btns.get('extract')!
      const label = this.extractLabel()
      const span = btn.querySelector('span')
      if (span && span.textContent !== label) span.textContent = label
      btn.setAttribute('aria-label', label)
      btn.title = withKey(label, keyLabel('unzip', ''))
      btn.disabled = ro && !!pane.tab.locked
    }
    // (the two-pane buttons act on a folder's items: on the recycle bin page they make room for its own two, which in an
    // icons-only bar stood next to 削除 as a second bin)
    for (const el of this.dual) el.hidden = !this.host.otherVisible() || bin
    // (設定 → 機能 can switch フォルダーの比較 off)
    const cmp = this.btns.get('compare')
    if (cmp) {
      cmp.hidden ||= !feature('compare')
      cmp.classList.toggle('on', this.host.compareOn())
      // (a screen reader says whether it is on: the look alone told it)
      cmp.setAttribute('aria-pressed', String(this.host.compareOn()))
    }
    let fitSig = ''
    for (const [id, b] of this.btns) fitSig += `${id}:${b.hidden ? 0 : 1}:${b.textContent?.length ?? 0};`
    if (fitSig !== this.lastFitSig) {
      this.lastFitSig = fitSig
      this.fit() // only when button visibility or label length actually changed
    }
  }
}

