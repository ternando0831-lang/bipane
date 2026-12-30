import type { DriveInfo, QuickPlace } from '@shared/types'
import { t } from '@shared/i18n'
import { isArchiveExt } from '@shared/archives'
import { api } from './api'
import { baseName, isPagePath, HOME_PATH, parentOf, TRASH_PATH } from './format'
import { G } from './glyphs'
import { iconEl } from './icons'
import { alert, anyRunning, cancelNewest } from './dialog'
import type { PaneView } from './pane'
import { openPalette, otherLanguage, otherWords, type PaletteItem, type PaletteSource } from './palette'
import { forgetVisit, frequentFolders, visitScore } from './frecency'
import { COLUMN_ORDER, COLUMNS, feature, GROUP_KEYS, settings, shownRecent, VIEW_KEY, VIEW_LABEL, VIEW_MODES, type ColumnKey } from './state'
import type { FeatureKey } from './prefs'
import { keyLabel } from './keys'
import { apps, openInCode, openTerminal, shareFiles } from './apps'
import { stubEntry } from './format'
import { LABEL_COLORS, LABEL_NAME, type LabelColor } from './labels'
import { labelWithUndo } from './undo'
import { workspaces, workspaceSummary } from './workspaces'
import { networkDriveDialog } from './eject'
import { findDuplicates } from './dupes-panel'

/** What the command list needs from the window (main.ts). */
export interface CommandContext {
  active(): PaneView
  panes(): [PaneView, PaneView]
  activate(p: PaneView): void
  dual(): boolean
  setSingle(on: boolean): void
  previewVisible(): boolean
  togglePreview(): void
  setShowHidden(on: boolean): void
  setSyncNav(on: boolean): void
  swapPanes(): void
  cycleTheme(): void
  openSettings(): void
  toggleHelp(): void
  undo(): void
  redo(): void
  /** 操作の履歴, at its list of steps or at what was deleted from the active pane's folder */
  openHistory(page: 'steps' | 'deleted'): void
  quickLook(): void
  trayToggle(paths: string[]): void
  /** 仮置き: everything parked into the active pane's folder / cleared */
  trayTransfer(kind: 'move' | 'copy'): void
  trayClear(): void
  toggleFavorite(path: string): void
  revealInNav(path: string): void
  /** the keyboard into the navigation pane */
  focusNav(): void
  /** a folder out of the recent ones (the folder jump's Shift+Delete) */
  removeRecent(path: string): void
  places(): QuickPlace[]
  drives(): DriveInfo[]
  saveWorkspace(): void
  openWorkspace(id: string): void
  showLabel(color: LabelColor): void
  /** フォルダーの比較 (comparemode.ts) */
  compareOn(): boolean
  toggleCompare(): void
  compareOnlyDiff(): boolean
  setCompareOnlyDiff(on: boolean): void
  /** コピー先… / 移動先… (dest-picker.ts) */
  sendTo(kind: 'copy' | 'move'): void
  /** 前回のタブ (home.ts / main.ts): reopen the previous session's tabs */
  hasLastSession(): boolean
  reopenLastSession(): void
}

interface Cmd {
  id: string
  /** Japanese label key (translated with t(); the other language's wording is searchable too) */
  key: string
  /** a label built from several translated parts (view / sort choices) */
  label?: string
  /** more words it answers to in the palette (「日付」 for 更新日時) */
  words?: string[]
  icon?: string
  shortcut?: string
  /** false: shown dimmed (needs a folder, a selection, two panes …) */
  when?: () => boolean
  /** why it is dimmed now ('' when it can run): what `when` found missing (filled in by commandList) */
  why?: () => string
  /** belongs to a feature that 設定 → 機能 can switch off (then the command is gone: palette, keys) */
  feature?: FeatureKey
  run: () => void
}
export type Command = Cmd

/** A command that can run now: its feature is on and its condition holds. */
export function commandReady(cmd: Cmd): boolean {
  return (!cmd.feature || feature(cmd.feature)) && (!cmd.when || cmd.when())
}

/** Every command the palette can run. Kept next to their shortcuts so the palette doubles as a cheat sheet. */
export function commandList(c: CommandContext): Cmd[] {
  const a = (): PaneView => c.active()
  // what a command needs, each saying what is missing when it is not there: the palette shows it under a dimmed
  // command (it was dimmed without a word — R4). The first missing one of a condition is the one said
  let missing = ''
  const need = (ok: boolean, why: () => string): boolean => {
    if (!ok) missing = why()
    return ok
  }
  const folder = (): boolean => need(!a().isPage, () => t('フォルダーを開いているときに使えます'))
  const sel = (): boolean => folder() && need(a().selectedPaths.length > 0, () => t('項目を選んでいるときに使えます'))
  const cursor = (): boolean => folder() && need(!!a().cursorEntry, () => t('項目を選んでいるときに使えます'))
  /** …a file (クイックルック shows no folder; a folder has no hash) */
  const fileCursor = (): boolean => cursor() && need(!a().cursorEntry?.isDir, () => t('ファイルを選んでいるときに使えます'))
  /** the recycle bin page: the selection's commands act on its items there, as its keys and the command bar's do (they
   *  were dimmed with 「フォルダーを開いているときに使えます」) */
  const bin = (): boolean => a().isTrash
  const binPicked = (): boolean => need(a().trash.pickedCount > 0, () => t('項目を選んでいるときに使えます'))
  const onBin = (): boolean => need(bin(), () => t('ごみ箱を開いているときに使えます'))
  const dual = (): boolean => need(c.dual(), () => t('2 画面のときに使えます'))
  const comparing = (): boolean => need(c.compareOn(), () => t('左右のフォルダーを比較しているときに使えます'))
  const parked = (): boolean => need(settings.tray.length > 0, () => t('仮置きが空です'))
  /** …and the folder can be written to: not inside an archive, which is shown read-only */
  const writable =
    (cond: () => boolean) =>
    (): boolean =>
      cond() && need(!a().inArchive, () => t('書庫の中では使えません（読み取り専用）'))
  const notMtp = (): boolean => need(!a().inMtp, () => t('ポータブル デバイス上では使えません'))
  const notMtpRoot = (): boolean => need(!a().inMtpRoot, () => t('ポータブル デバイスのルート直下では使えません'))
  const writableLocal =
    (cond: () => boolean) =>
    (): boolean =>
      writable(cond)() && notMtp()
  const writableMtpOk =
    (cond: () => boolean) =>
    (): boolean =>
      writable(cond)() && notMtpRoot()
  const list: Cmd[] = [
    { id: 'quicklook', key: 'クイックルック', icon: G.preview, shortcut: 'Space', feature: 'quickLook', when: fileCursor, run: () => c.quickLook() },
    { id: 'newFolder', key: '新しいフォルダー', icon: G.newFolder, shortcut: 'Ctrl+Shift+N', when: writableMtpOk(folder), run: () => void a().createFolder() },
    { id: 'newFile', key: '新しいテキスト ドキュメント', icon: G.newFile, when: writableLocal(folder), run: () => void a().createFile() },
    { id: 'rename', key: '名前の変更', icon: G.rename, shortcut: 'F2', when: writableMtpOk(sel), run: () => void a().rename() },
    { id: 'delete', key: '削除', icon: G.delete, shortcut: 'Delete', when: () => (bin() ? binPicked() : writableMtpOk(sel)()), run: () => void a().deleteSelected(false) },
    { id: 'deletePermanent', key: '完全に削除', icon: G.delete, shortcut: 'Shift+Delete', when: () => (bin() ? binPicked() : writableMtpOk(sel)()), run: () => void a().deleteSelected(true) },
    { id: 'cut', key: '切り取り', icon: G.cut, shortcut: 'Ctrl+X', when: writableMtpOk(sel), run: () => void a().copySelection(true) },
    { id: 'copy', key: 'コピー', icon: G.copy, shortcut: 'Ctrl+C', when: sel, run: () => void a().copySelection(false) },
    { id: 'paste', key: '貼り付け', icon: G.paste, shortcut: 'Ctrl+V', when: writableMtpOk(folder), run: () => void a().paste() },
    { id: 'copyPath', key: 'パスのコピー', icon: G.link, shortcut: 'Ctrl+Shift+C', when: () => folder() && notMtp(), run: () => a().copyPaths(a().selectedPaths.join('\r\n') || a().tab.path) },
    { id: 'selectAll', key: 'すべて選択', icon: G.selectAll, shortcut: 'Ctrl+A', when: () => bin() || folder(), run: () => a().selectAll() },
    { id: 'invert', key: '選択の切り替え', icon: G.invert, shortcut: 'Ctrl+I', when: () => bin() || folder(), run: () => a().invertSelection() },
    { id: 'deselect', key: '選択の解除', icon: G.clear, shortcut: 'Ctrl+Shift+A', when: () => (bin() ? binPicked() : sel()), run: () => a().deselectAll() },
    // the recycle bin page's own (the command bar's two): what is selected — or with nothing selected, all of it (asked)
    { id: 'binRestore', key: '元の場所に戻す', icon: G.binRestore, when: () => onBin() && need(a().trash.count > 0, () => t('ごみ箱は空です')), run: () => void a().trash.restoreSelected() },
    { id: 'binEmpty', key: 'ごみ箱を空にする', icon: G.binEmpty, when: () => onBin() && need(a().trash.canEmpty, () => t('ごみ箱は空です')), run: () => void a().trash.empty() },
    // 0.14: F3, F2, E5
    { id: 'selectPattern', key: 'パターンで選択…', icon: G.pattern, when: folder, run: () => void a().selectByPattern() },
    { id: 'newFolderSel', key: '選択した項目を新しいフォルダーにまとめる', icon: G.newFolder, when: writableMtpOk(sel), run: () => void a().newFolderWithSelection() },
    // 0.14: F4, F5, F6
    { id: 'rotateRight', key: '右に回転', icon: G.rotate, when: writableLocal(sel), run: () => void a().rotateSelected(true) },
    { id: 'rotateLeft', key: '左に回転', icon: G.rotateLeft, when: writableLocal(sel), run: () => void a().rotateSelected(false) },
    { id: 'convertImage', key: '画像を変換…', icon: G.convert, when: writableLocal(sel), run: () => void a().convertSelected() },
    { id: 'unblock', key: 'ブロックの解除…', icon: G.unblock, when: writableLocal(sel), run: () => void a().unblockSelected() },
    { id: 'dupes', key: '中身が同じファイルを探す…', icon: G.twins, when: writableLocal(folder), run: () => void findDuplicates(a()) },
    { id: 'mapDrive', key: 'ネットワーク ドライブの割り当て…', icon: G.drive, run: () => void networkDriveDialog('map') },
    { id: 'disconnectDrive', key: 'ネットワーク ドライブの切断…', icon: G.drive, run: () => void networkDriveDialog('disconnectDialog') },
    // (a copy or a move under way, stopped from the keyboard: its 中止 is in a toast that never takes the keyboard — the
    // one started last; a key of one's own can be given to it in 設定 → ショートカット)
    { id: 'cancelOp', key: '実行中の操作を中止', icon: G.clear, when: () => need(anyRunning(), () => t('中止できる操作はありません')), run: () => void cancelNewest() },
    { id: 'undo', key: '元に戻す', icon: G.undo, shortcut: 'Ctrl+Z', run: () => c.undo() },
    { id: 'redo', key: 'やり直す', icon: G.redo, shortcut: 'Ctrl+Y', run: () => c.redo() },
    { id: 'history', key: '操作の履歴', icon: G.history, shortcut: 'Ctrl+Shift+H', feature: 'history', run: () => c.openHistory('steps') },
    { id: 'deletedHere', key: 'このフォルダーで削除した項目', icon: G.binRestore, feature: 'history', when: writableLocal(folder), run: () => c.openHistory('deleted') },
    { id: 'toOtherCopy', key: '反対側へコピー', icon: G.toOtherCopy, shortcut: 'Shift+F5', when: () => sel() && dual(), run: () => void a().transferToOther('copy') },
    { id: 'toOtherMove', key: '反対側へ移動', icon: G.toOtherMove, shortcut: 'Shift+F6', when: () => writableMtpOk(sel)() && dual(), run: () => void a().transferToOther('move') },
    { id: 'copyTo', key: 'コピー先…', icon: G.copy, when: cursor, run: () => c.sendTo('copy') },
    { id: 'moveTo', key: '移動先…', icon: G.cut, when: writableMtpOk(cursor), run: () => c.sendTo('move') },
    { id: 'tray', key: '仮置きに入れる／外す', icon: G.tray, shortcut: 'Ctrl+S', feature: 'tray', when: writable(sel), run: () => c.trayToggle(a().selectedPaths) },
    // (the tray's own buttons sit at the foot of the navigation pane, far below a big tree)
    { id: 'trayMove', key: '仮置きをこのフォルダーへ移動', icon: G.tray, feature: 'tray', when: writableMtpOk(() => folder() && parked()), run: () => c.trayTransfer('move') },
    { id: 'trayCopy', key: '仮置きをこのフォルダーへコピー', icon: G.tray, feature: 'tray', when: writableMtpOk(() => folder() && parked()), run: () => c.trayTransfer('copy') },
    { id: 'trayClear', key: '仮置きを空にする', icon: G.tray, feature: 'tray', when: parked, run: () => c.trayClear() },
    {
      id: 'pin',
      key: 'ナビゲーションにピン留め／外す',
      // (shared with Quick Access: named as the menus name it then — 「ナビゲーションにピン留め」 here and 「クイック アクセスに
      // ピン留め」 there were the same thing: R5)
      ...(settings.shareQuickAccess ? { label: t('クイック アクセスにピン留め／外す') } : {}),
      icon: G.star,
      when: writable(folder),
      run: () => c.toggleFavorite(a().tab.path)
    },
    { id: 'zip', key: '圧縮して zip にする', icon: G.zip, when: writableLocal(sel), run: () => void a().zipSelected() },
    { id: 'pack', key: 'その他の形式で圧縮…', icon: G.zip, when: writableLocal(sel), run: () => void a().packSelected() },
    {
      id: 'unzip',
      key: 'ここに展開',
      icon: G.zip,
      // (inside an archive: the selection taken out beside the archive)
      when: () =>
        a().inArchive ||
        (notMtp() &&
          need(
            a().selectedEntries.some((x) => !x.isDir && isArchiveExt(x.ext)) || (!a().cursorEntry?.isDir && isArchiveExt(a().cursorEntry?.ext ?? '')),
            () => t('書庫を選んでいるときに使えます')
          )),
      run: () => void a().unzipSelected(false)
    },
    {
      id: 'unlockArchive',
      key: '書庫のパスワードを入力…',
      icon: G.properties,
      when: () => need(a().inArchive && !!a().tab.locked, () => t('パスワードが必要な書庫を開いているときに使えます')),
      run: () => void a().unlockShown()
    },
    { id: 'size', key: 'フォルダーのサイズを計算', icon: G.size, shortcut: 'Alt+S', when: writableLocal(() => sel() && need(a().selectedEntries.some((e) => e.isDir), () => t('フォルダーを選んでいるときに使えます'))), run: () => a().computeSelectedSizes() },
    { id: 'properties', key: 'プロパティ', icon: G.properties, shortcut: 'Alt+Enter', when: writable(folder), run: () => a().showProperties() },
    { id: 'hash', key: 'ハッシュ (SHA-256) を計算', icon: G.hash, when: writableLocal(fileCursor), run: () => void a().computeHash() },
    { id: 'terminal', key: 'ターミナルで開く', icon: G.terminal, shortcut: 'Ctrl+`', when: writableLocal(folder), run: () => openTerminal(a().tab.path) },
    { id: 'vscode', key: 'VS Code で開く', icon: G.code, when: writableLocal(() => folder() && !!apps.code), run: () => openInCode(a().selectedPaths.length === 1 ? a().selectedPaths[0] : a().tab.path) },
    { id: 'share', key: '共有', icon: G.share, when: writableLocal(() => sel() && need(a().selectedEntries.every((e) => !e.isDir), () => t('ファイルだけを選んでいるときに使えます'))), run: () => shareFiles(a().selectedPaths) },
    { id: 'explorer', key: 'エクスプローラーで開く', icon: G.explorer, when: folder, run: () => void api.shell.openInExplorer(a().tab.path) },
    { id: 'address', key: 'アドレス バーに移動', icon: G.link, shortcut: 'Alt+D', run: () => a().beginPathEdit() },
    { id: 'filter', key: 'このフォルダーを絞り込み', icon: G.view, shortcut: 'Ctrl+E', when: () => bin() || folder(), run: () => a().focusFilter() },
    { id: 'searchSub', key: 'サブフォルダーも検索', icon: G.view, shortcut: 'Ctrl+Shift+F', when: writable(folder), run: () => a().toggleSearchMode() },
    { id: 'refresh', key: '最新の情報に更新', icon: G.refresh, shortcut: 'F5', run: () => void a().refreshOrSearch() },
    { id: 'back', key: '戻る', shortcut: 'Alt+←', run: () => a().back() },
    { id: 'forward', key: '進む', shortcut: 'Alt+→', run: () => a().forward() },
    { id: 'up', key: '上のフォルダーへ', shortcut: 'Alt+↑', when: folder, run: () => a().up() },
    { id: 'openLocation', key: 'ファイルの場所を開く', icon: G.open, when: () => need(!!a().tab.search, () => t('検索の結果を表示しているときに使えます')) && cursor(), run: () => void a().openLocation(a().cursorEntry!.path) },
    { id: 'newTab', key: '新しいタブ', icon: G.newTab, shortcut: 'Ctrl+T', run: () => void a().openTab(HOME_PATH) },
    // (0.16: the recycle bin's page, in a tab of its own — the one showing it already when there is one)
    {
      id: 'recycleBin',
      key: 'ごみ箱を開く',
      icon: G.delete,
      run: () => {
        const at = a().tabs.findIndex((x) => x.path === TRASH_PATH)
        if (at >= 0) a().switchTab(at)
        else void a().openTab(TRASH_PATH)
      }
    },
    { id: 'dupTab', key: 'このフォルダーを新しいタブで開く', icon: G.newTab, shortcut: 'Ctrl+N', when: folder, run: () => void a().openTab(a().tab.path) },
    // (the last tab closes into a home tab, as Ctrl+W does: only a lone home tab has nothing to close — R4 review)
    { id: 'closeTab', key: 'タブを閉じる', shortcut: 'Ctrl+W', when: () => need(a().tabs.length > 1 || !a().isHome, () => t('ホームのタブだけのときは使えません')), run: () => a().closeTab(a().active) },
    { id: 'reopenTab', key: '閉じたタブを開き直す', shortcut: 'Ctrl+Shift+T', run: () => a().reopenClosedTab() },
    {
      id: 'reopenLastSession',
      key: '前回のタブを開き直す',
      icon: G.history,
      when: () => need(c.hasLastSession(), () => t('開き直せる前回のタブはありません')),
      run: () => c.reopenLastSession()
    },
    { id: 'pinTab', key: 'タブを固定／固定を外す', icon: G.pin, run: () => a().togglePinTab(a().active) },
    { id: 'jump', key: 'よく使うフォルダーへ移動…', icon: G.jump, shortcut: 'Ctrl+G', feature: 'palette', run: () => openPalette(jumpSource(c), '', t('よく使うフォルダー・ピン留め・最近のフォルダーから探す')) },
    { id: 'hidden', key: '隠しファイルの表示を切り替え', icon: G.hidden, shortcut: 'Ctrl+H', run: () => c.setShowHidden(!settings.showHidden) },
    { id: 'preview', key: 'プレビュー ウィンドウの表示を切り替え', icon: G.preview, shortcut: 'Alt+P', run: () => c.togglePreview() },
    { id: 'layout', key: '1 画面 / 2 画面の切り替え', icon: G.otherPane, shortcut: 'Ctrl+Shift+D', run: () => c.setSingle(c.dual()) },
    { id: 'swap', key: '左右のペインを入れ替え', icon: G.otherPane, shortcut: 'Ctrl+U', when: dual, run: () => c.swapPanes() },
    { id: 'sync', key: 'ペインの同期ナビゲーション', icon: G.link, shortcut: 'Ctrl+Shift+S', feature: 'syncNav', when: dual, run: () => c.setSyncNav(!settings.syncNav) },
    // フォルダーの比較: on / off, then what it offers while on
    { id: 'compare', key: '左右のフォルダーを比較', icon: G.compare, shortcut: 'Shift+F2', feature: 'compare', when: dual, run: () => c.toggleCompare() },
    { id: 'compareOnlyDiff', key: '比較: 違いだけ表示', icon: G.compare, feature: 'compare', when: comparing, run: () => c.setCompareOnlyDiff(!c.compareOnlyDiff()) },
    { id: 'compareSelect', key: '比較: 違う項目を選ぶ', icon: G.compare, feature: 'compare', when: () => comparing() && folder(), run: () => a().selectCompared() },
    { id: 'compareNewer', key: '比較: 新しい方を反対側へコピー', icon: G.toOtherCopy, feature: 'compare', when: () => comparing() && folder(), run: () => void a().sendCompared('newer') },
    { id: 'compareOnly', key: '比較: こちらだけの項目を反対側へコピー', icon: G.toOtherCopy, feature: 'compare', when: () => comparing() && folder(), run: () => void a().sendCompared('only') },
    { id: 'revealNav', key: 'ナビゲーション ウィンドウで表示', shortcut: 'Ctrl+Shift+E', when: folder, run: () => c.revealInNav(a().tab.path) },
    { id: 'focusNav', key: 'ナビゲーション ウィンドウへ移動', words: ['sidebar', 'サイドバー'], shortcut: 'F6', run: () => c.focusNav() },
    { id: 'theme', key: 'テーマを切り替え（システム → ライト → ダーク）', icon: G.theme, shortcut: 'Ctrl+Shift+L', run: () => c.cycleTheme() },
    { id: 'settings', key: '設定', icon: G.settings, shortcut: 'Ctrl+,', run: () => c.openSettings() },
    { id: 'help', key: 'キーボード ショートカット', shortcut: 'F1', run: () => c.toggleHelp() }
  ]
  list.push({ id: 'wsSave', key: 'ワークスペースとして保存…', icon: G.newTab, feature: 'workspaces', run: () => c.saveWorkspace() })
  list.push({ id: 'usage', key: '容量の内訳', icon: G.size, feature: 'usage', when: writableLocal(folder), run: () => a().toggleUsage() })
  list.push({ id: 'flat', key: 'フラット表示', icon: G.list, feature: 'flat', when: writable(folder), run: () => void a().toggleFlat() })
  // カラーラベル: put one on the selection, take it off, list a color's items
  for (const col of LABEL_COLORS) {
    list.push({
      id: 'label-' + col,
      key: 'ラベル',
      label: `${t('ラベル')}: ${LABEL_NAME[col]}`,
      icon: G.label,
      feature: 'labels',
      when: writable(sel),
      run: () => labelWithUndo(a().selectedPaths, col)
    })
    list.push({
      id: 'labelled-' + col,
      key: 'ラベルの付いた項目',
      label: `${t('ラベルの付いた項目')}: ${LABEL_NAME[col]}`,
      icon: G.view,
      feature: 'labels',
      run: () => c.showLabel(col)
    })
  }
  list.push({ id: 'label-clear', key: 'ラベルを外す', icon: G.clear, feature: 'labels', when: writable(sel), run: () => labelWithUndo(a().selectedPaths, null) })
  // one entry per view mode and per sort column, so "large" / "日付" find them directly
  for (const m of VIEW_MODES) {
    list.push({
      id: 'view-' + m,
      key: '表示',
      label: `${t('表示')}: ${VIEW_LABEL[m]}`,
      icon: G[m],
      shortcut: `Ctrl+Shift+${VIEW_KEY[m]}`,
      when: folder,
      run: () => a().setView(m)
    })
  }
  for (const k of COLUMN_ORDER as ColumnKey[]) {
    list.push({
      id: 'sort-' + k,
      key: '並べ替え',
      label: `${t('並べ替え')}: ${COLUMNS[k].label}`,
      // (the comment above promised 「日付」: the column is 更新日時, and it found nothing)
      words: k === 'mtime' || k === 'birthtime' || k === 'taken' ? ['日付', 'date'] : [],
      icon: G.sort,
      when: folder,
      run: () => a().sortBy(k, k !== 'mtime' && k !== 'birthtime' && k !== 'size' && k !== 'taken' && k !== 'dims' && k !== 'duration')
    })
  }
  // グループで表示
  list.push({ id: 'group-none', key: 'グループなし', icon: G.sort, when: folder, run: () => a().setGroup(null) })
  for (const k of GROUP_KEYS) {
    list.push({
      id: 'group-' + k,
      key: 'グループ',
      label: t('グループ: {name}', { name: COLUMNS[k].label }),
      icon: G.sort,
      when: folder,
      run: () => a().setGroup(k)
    })
  }
  // each one's reason, asked when the palette draws it
  for (const cmd of list) {
    const when = cmd.when
    if (when)
      cmd.why = () => {
        missing = ''
        return when() ? '' : missing || t('今は使えません')
      }
  }
  return list
}

/** Palette contents: commands, the open tabs, and places to go. */
/** The folders the palette offers: pins, Windows' places, the recent and the most used ones (F8), the drives — each
 *  once, ranked up by how much it is used */
function folderItems(c: CommandContext): PaletteItem[] {
  const out: PaletteItem[] = []
  const seen = new Set<string>()
  const go = (path: string, label: string, hint: string, kind: string, own = false): void => {
    const k = path.toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push({
      id: `${kind}:${k}`,
      label,
      hint,
      icon: iconEl(stubEntry(path, true, 0, own), 16),
      keywords: [path],
      // (a folder opened every day comes before one opened once: up to the weight of a command used just now)
      boost: Math.min(60, Math.round(visitScore(path) * 6)),
      // a recent or a frequent one: out of both (in one only, it came back under the other)
      ...(kind === 'recent' || kind === 'freq'
        ? {
            forget: () => {
              forgetVisit(path)
              c.removeRecent(path)
            }
          }
        : {}),
      run: () => {
        void c.active().navigate(path)
        c.active().focus()
      }
    })
  }
  for (const f of settings.favorites) go(f.path, f.name, f.path, 'pin')
  for (const p of c.places()) go(p.path, p.name, p.path, 'place', true)
  for (const r of shownRecent()) go(r, baseName(r) || r, `${t('最近のフォルダー')} · ${parentOf(r) ?? ''}`, 'recent')
  for (const v of frequentFolders(40)) go(v.path, baseName(v.path) || v.path, `${t('よく使うフォルダー')} · ${parentOf(v.path) ?? ''}`, 'freq')
  for (const d of c.drives())
    go(d.path, d.kind === 'portable' ? d.label : `${d.label} (${d.path.slice(0, 2)})`, d.kind === 'portable' ? t('ポータブル デバイス') : t('ドライブ'), 'drive', true)
  return out
}

/** よく使うフォルダーへ移動 (F8, Ctrl+G): the palette with the folders only, the most used first */
export function jumpSource(c: CommandContext): PaletteSource {
  return {
    items: () => folderItems(c).sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0)),
    pathItem: (text) => paletteSource(c).pathItem(text)
  }
}

export function paletteSource(c: CommandContext): PaletteSource {
  return {
    items: (): PaletteItem[] => {
      const cmds = commandList(c).filter((cmd) => !cmd.feature || feature(cmd.feature))
      const out: PaletteItem[] = cmds.map((cmd) => {
        // (dimmed with what is missing under it: "2 画面のときに使えます")
        const why = cmd.why?.() ?? ''
        return {
          id: 'cmd:' + cmd.id,
          label: cmd.label ?? t(cmd.key),
          icon: cmd.icon,
          shortcut: keyLabel(cmd.id, cmd.shortcut) || undefined,
          // (the parts of a built label in the other language too: "large", "medium" found no view on a Japanese screen)
          keywords: [...otherLanguage(cmd.key), cmd.id, ...(cmd.label ? otherWords(cmd.label) : []), ...(cmd.words ?? [])],
          disabled: !!why,
          ...(why ? { hint: why } : {}),
          // asked again when it runs: the palette may have stayed open while things changed (a feature switched off in
          // 設定, the pane went home)
          run: () => {
            if ((cmd.feature && !feature(cmd.feature)) || (cmd.when && !cmd.when())) return
            cmd.run()
          }
        }
      })
      for (const w of feature('workspaces') ? workspaces() : []) {
        out.push({
          id: 'ws:' + w.id,
          label: w.name,
          hint: `${t('ワークスペース')} · ${workspaceSummary(w)}`,
          icon: G.newTab,
          keywords: [t('ワークスペース'), ...otherLanguage('ワークスペース')],
          run: () => c.openWorkspace(w.id)
        })
      }
      const [left, right] = c.panes()
      for (const p of [left, right]) {
        if (!c.dual() && p !== c.active()) continue
        p.tabs.forEach((tab, i) => {
          const name = baseName(tab.path) || tab.path
          out.push({
            id: 'tab:' + tab.path.toLowerCase(),
            label: name,
            hint: [t('タブ'), c.dual() ? (p.index === 0 ? t('左') : t('右')) : '', isPagePath(tab.path) ? '' : tab.path].filter(Boolean).join(' · '),
            icon: G.newTab,
            keywords: [tab.path],
            run: () => {
              c.activate(p)
              p.switchTab(i)
              p.focus()
            }
          })
        })
      }
      out.push(...folderItems(c))
      return out
    },
    pathItem: (text: string): PaletteItem | null => {
      // looks like a location: a drive, a network path, ~, %VAR%, or anything with a backslash
      if (!/^([A-Za-z]:|\\\\|~|%)/.test(text) && !text.includes('\\')) return null
      return {
        id: 'path',
        label: t('移動: {path}', { path: text }),
        icon: G.open,
        run: () =>
          void api.fs.resolve(text, c.active().isPage ? (c.places().find((p) => p.kind === 'home')?.path ?? 'C:\\') : c.active().tab.path).then((r) => {
            if (r.kind === 'dir') void c.active().navigate(r.path)
            else if (r.kind === 'file') {
              const parent = parentOf(r.path)
              if (parent) void c.active().navigate(parent).then(() => c.active().focusName(baseName(r.path)))
            }
            // same words as the address bar: the palette has closed, so say why nothing opened
            else if (r.kind === 'denied') void alert(t('{path} にアクセスできません', { path: r.path }), t('アクセスが拒否されました'))
            else void alert(t('パスが見つかりません'), r.path)
          })
      }
    }
  }
}
