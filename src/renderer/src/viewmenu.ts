import { t } from '@shared/i18n'
import { G } from './glyphs'
import { keyLabel } from './keys'
import type { MenuItem } from './menu'
import { hideExtensions, settings, VIEW_KEY, VIEW_LABEL, VIEW_MODES, type ViewMode } from './state'

/** What 「表示」 acts on: the pane's way of showing its folder, and the window's switches (Explorer's 「表示 › 表示 ›」). */
export interface ViewMenuHost {
  view(): ViewMode
  setView(m: ViewMode): void
  setShowHidden(on: boolean): void
  previewVisible(): boolean
  togglePreview(): void
  /** a list preference changed from a menu, as 設定 would change it (saved, and the settings window follows) */
  setListPrefs(patch: { extensions?: 'show' | 'hide'; checkboxes?: boolean }): void
}

export const VIEW_ICON = { details: G.details, list: G.list, icons: G.icons, large: G.large, xlarge: G.xlarge, tiles: G.tiles } as const

/**
 * 「表示」 — the command bar's button and the list's 「表示 ›」 alike: the six views with their keys, then the switches
 * Explorer has there (プレビュー ウィンドウ, 項目チェック ボックス, ファイル名拡張子, 隠しファイル). The last two were only in 設定.
 */
export function viewMenuItems(h: ViewMenuHost): MenuItem[] {
  const view = h.view()
  return [
    ...[...VIEW_MODES].reverse().map((m) => ({
      label: VIEW_LABEL[m],
      icon: VIEW_ICON[m],
      checked: view === m ? true : undefined,
      shortcut: keyLabel('view-' + m, `Ctrl+Shift+${VIEW_KEY[m]}`),
      action: () => h.setView(m)
    })),
    { separator: true },
    { label: t('プレビュー ウィンドウ'), checked: h.previewVisible(), shortcut: keyLabel('preview', 'Alt+P'), action: () => h.togglePreview() },
    { label: t('項目チェック ボックス'), checked: settings.checkboxes, action: () => h.setListPrefs({ checkboxes: !settings.checkboxes }) },
    // (shown or hidden from here on, whatever Explorer's own setting says: 設定 → 一覧の見た目 can follow it again)
    { label: t('ファイル名拡張子'), checked: !hideExtensions(), action: () => h.setListPrefs({ extensions: hideExtensions() ? 'show' : 'hide' }) },
    { label: t('隠しファイル'), checked: settings.showHidden, shortcut: keyLabel('hidden', 'Ctrl+H'), action: () => h.setShowHidden(!settings.showHidden) }
  ]
}
