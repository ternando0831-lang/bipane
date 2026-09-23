// English for the settings dialog, クイックルック, the command palette and its command list.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const features: Record<string, Phrase> = {
  // settings
  起動時: 'On startup',
  ホーム画面だけで始める: 'Start with Home only',
  前回のタブは開きません: "Last session's tabs are not reopened",
  前回のタブを復元する: 'Restore last session',
  閉じたときのタブと表示中のタブをそのまま開きます: 'Reopens the tabs that were open when the app was closed',
  '隠しファイルを表示する（Ctrl+H）': 'Show hidden items (Ctrl+H)',
  テーマ: 'Theme',
  'Windows の設定に合わせる': 'Use Windows setting',
  ライト: 'Light',
  ダーク: 'Dark',
  '言語 / Language': '言語 / Language',
  'Windows の表示言語に合わせる': 'Use Windows display language',
  // help (index.html)
  'Explore Me の機能': 'Explore Me extras',
  'コマンドパレット（操作・タブ・フォルダーを名前で探して実行。パスを入力すると移動）':
    'Command palette (find any command, tab or folder by name; type a path to go there)',
  'クイックルック（大きなプレビュー。←→ で前後の項目、Enter で開く、Space / Esc で閉じる）':
    'Quick Look (large preview; ←→ for the previous / next item, Enter to open, Space / Esc to close)',
  コマンドパレット: 'Command palette',
  項目: 'Items',
  // クイックルック
  クイックルック: 'Quick Look',
  前へ: 'Previous',
  次へ: 'Next',
  // palette
  'コマンド・タブ・フォルダーを検索（パスを入力して移動）': 'Search commands, tabs and folders (type a path to go there)',
  一致するものがありません: 'No matches',
  'タブ': 'Tab',
  新しいタブ: 'New tab',
  左: 'Left',
  右: 'Right',
  '移動: {path}': 'Go to {path}',
  // カラーラベル
  赤: 'Red',
  オレンジ: 'Orange',
  黄: 'Yellow',
  緑: 'Green',
  青: 'Blue',
  紫: 'Purple',
  グレー: 'Gray',
  // ワークスペース
  '{n} タブ': (v) => plural(v['n'] ?? '', 'tab'),
  '{a} + {b} タブ': (v) => `${v['a']} + ${v['b']} tabs`,
  // commands
  すべて選択: 'Select all',
  選択の切り替え: 'Invert selection',
  選択の解除: 'Select none',
  '仮置きに入れる／外す': 'Add to / remove from Shelf',
  'ナビゲーションにピン留め／外す': 'Pin to / unpin from navigation pane',
  'アドレス バーに移動': 'Go to address bar',
  このフォルダーを絞り込み: 'Filter this folder',
  サブフォルダーも検索: 'Search subfolders',
  上のフォルダーへ: 'Up to parent folder',
  このフォルダーを新しいタブで開く: 'Open this folder in a new tab',
  閉じたタブを開き直す: 'Reopen closed tab',
  隠しファイルの表示を切り替え: 'Show / hide hidden items',
  'プレビュー ウィンドウの表示を切り替え': 'Show / hide preview pane',
  '2 画面と 1 画面を切り替え': 'Switch between two panes and one',
  左右のペインを入れ替え: 'Swap panes',
  'ナビゲーション ウィンドウで表示': 'Show in navigation pane',
  'テーマを切り替え（システム → ライト → ダーク）': 'Switch theme (system → light → dark)'
}
