// Text specific to the static page shell (index.html) and the command bar (commandbar.ts): title-bar button
// tooltips, the F1 keyboard-shortcut help dialog, and command-bar menu items not already in common.ts.
import type { Phrase } from '../../i18n'

export const page: Record<string, Phrase> = {
  // title-bar button tooltips (include their shortcut, so they don't match the bare common.ts entries)
  '1画面 / 2画面の切替  Ctrl+Shift+D': 'Switch between single pane and two-pane view  Ctrl+Shift+D',
  'ペインの同期ナビゲーション  Ctrl+Shift+S': 'Sync navigation between panes  Ctrl+Shift+S',
  '隠しファイルを表示 / 隠す  Ctrl+H': 'Show / hide hidden items  Ctrl+H',
  'プレビュー ウィンドウ  Alt+P': 'Preview pane  Alt+P',
  '設定  Ctrl+,': 'Settings  Ctrl+,',
  'キーボードショートカット  F1': 'Keyboard shortcuts  F1',
  // help dialog: headings
  キーボードショートカット: 'Keyboard shortcuts',
  '移動（エクスプローラーと同じ）': 'Navigation (same as File Explorer)',
  検索: 'Search',
  'タブと 2 画面': 'Tabs and two-pane view',
  選択: 'Selection',
  ファイル操作: 'File operations',
  右クリックメニュー: 'Right-click menu',
  // help dialog: navigation
  マウスの戻るボタン: 'mouse Back button',
  戻る: 'Back',
  マウスの進むボタン: 'mouse Forward button',
  進む: 'Forward',
  上のフォルダーへ: 'Up to parent folder',
  'ユーザー フォルダーへ': 'To your user folder',
  'アドレスバー（Tab / ↑↓ で候補を補完。%ENV% や ~、相対パス可。ファイルならそれを開く）':
    "Address bar (Tab / ↑↓ to cycle suggestions; %ENV%, ~, and relative paths all work; opens the item directly if it's a file)",
  文字キー: 'Letter keys',
  'その名前の項目へジャンプ（同じ文字の連打で順に送る）': 'Jump to an item with that name (press the same letter again to cycle through matches)',
  // help dialog: search
  '検索欄（このフォルダーを絞り込み。Esc で解除）': 'Search box (filters this folder; Esc to clear)',
  'サブフォルダーも含めて検索（Enter で実行、* ? 使用可）': 'Search subfolders (Enter to run; * and ? wildcards supported)',
  // help dialog: view
  '特大アイコン / 大アイコン / 中アイコン / 一覧 / 詳細 / 並べて表示（フォルダーごとに記憶。未設定なら画像・動画の多いフォルダーはアイコン）':
    'Extra large icons / Large icons / Medium icons / List / Details / Tiles (remembered per folder; folders that are mostly pictures or videos default to icons unless set)',
  'よく使うフォルダーへ移動（使う回数の多い順。数文字で絞り込み）': 'Go to a folder you use often (most used first; type a few letters to narrow)',
  マウスホイール: 'mouse wheel',
  表示の大きさを切り替え: 'Change the size of items',
  列見出し: 'Column headers',
  'クリックで並べ替え、右クリックで列の表示切替、境界のドラッグで幅（ダブルクリックで既定）':
    'Click to sort, right-click to toggle columns, drag a border to resize (double-click for the default width)',
  隠しファイルの表示切替: 'Toggle hidden items',
  'プレビュー ウィンドウ': 'Preview pane',
  'ナビゲーション ウィンドウで今のフォルダーを展開': 'Expand the current folder in the navigation pane',
  'テーマの切替（システム → ライト → ダーク）': 'Switch theme (System → Light → Dark)',
  '設定（別のウィンドウ。表示・操作・機能のオン／オフ・ショートカットの変更など）': 'Settings (its own window: display, behavior, features on / off, keyboard shortcuts and more)',
  // help dialog: tabs and two-pane view
  '新しいタブ（ホーム）/ 今のフォルダーを新しいタブで / タブを閉じる': 'New tab (Home) / open the current folder in a new tab / close tab',
  '中クリック（フォルダー）': 'Middle-click (a folder)',
  '次 / 前のタブ': 'Next / previous tab',
  'N 番目のタブ / 最後のタブ': 'The Nth tab / the last tab',
  閉じたタブを開き直す: 'Reopen closed tab',
  '1 画面 / 2 画面の切替': 'Switch between single pane and two-pane view',
  'ペインの切替 / 左 / 右': 'Switch panes / left / right',
  '選択項目を反対側へコピー / 移動': 'Copy / move the selection to the other pane',
  フォルダーを反対側で開く: 'Open the folder in the other pane',
  '左右を入れ替え / 反対側を同じフォルダーにする': 'Swap left and right / match the other pane to this folder',
  'ペインの同期ナビゲーション（サブフォルダーへ入る / 上へ戻る操作に反対側が追従）':
    'Sync navigation between panes (the other pane follows when you go into a subfolder or go up a level)',
  '選択項目を仮置きに入れる / 外す（ナビゲーションの「仮置き」からまとめて移動・コピー）':
    'Add the selection to the Shelf / remove it (move or copy them all at once from Shelf in the navigation pane)',
  // help dialog: selection
  範囲選択: 'Select a range',
  空白からドラッグ: 'Drag from empty space',
  '四角で囲んで範囲選択（Ctrl で追加・解除、Esc で取消）': 'Select a range by dragging a box (Ctrl to add/remove, Esc to cancel)',
  クリック: 'Click',
  選択の切替: 'Toggle selection',
  すべて選択: 'Select all',
  選択の解除: 'Select none',
  選択の切り替え: 'Invert selection',
  選択したフォルダーのサイズを集計: 'Calculate the size of the selected folders',
  // help dialog: file operations
  'コピー / 切り取り / 貼り付け（エクスプローラーと共有）': 'Copy / cut / paste (shared with File Explorer)',
  選択済みの名前をクリック: 'click a selected name',
  '名前の変更（その場で編集、Tab で次へ）。複数選択は連番・置換・前後追加のまとめて変更':
    'Rename (edit in place; Tab for the next item). With multiple items selected, rename them all at once — numbering, find and replace, or add a prefix/suffix',
  '元に戻す / やり直す（移動・コピー・名前変更・新規作成・圧縮・展開・ごみ箱への削除）':
    'Undo / redo (move, copy, rename, create, compress, extract, and moving to the Recycle Bin)',
  ドラッグ: 'Drag',
  '同じドライブ内は移動、別ドライブはコピー（Ctrl でコピー、Shift で移動）': 'Same drive moves, different drive copies (Ctrl to copy, Shift to move)',
  // help dialog: right-click menu
  '右クリック / メニューキー': 'Right-click / Menu key',
  'Windows 11 風のメニュー（上の列: 切り取り・コピー・名前の変更・削除）': 'Windows 11-style menu (top row: cut, copy, rename, delete)',
  右クリック: 'Right-click',
  'Windows 本来のメニュー（7-Zip・送る・新規作成など、拡張も含めてすべて）。通常のメニューの「その他のオプションを確認」からも':
    'Windows’ own menu (7-Zip, Send to, New, and everything else, including extensions). Also available from "Show more options" in the regular menu',
  この一覧: 'This list',
  'F1 または Esc で閉じる': 'Press F1 or Esc to close',
  // command bar (commandbar.ts): items not already in common.ts
  'テキスト ドキュメント': 'Text document',
  昇順: 'Ascending',
  降順: 'Descending',
  その他: 'More',
  // v0.12 (R4)
  "クイックルックで写真を等倍表示（ドラッグで移動、もう一度で全体に戻す）": "Show a photo at actual size in Quick Look (drag to move around; again to fit it back)",
  "絞り込みの書き方": "Filter syntax",
  "名前の一部・ワイルドカード（* ?）・拡張子。語を並べるとすべてに当てはまるもの": "Part of a name, wildcards (* ?) and extensions. Several words find the items that fit them all",
  "種類（画像・動画・音楽・文書・書庫・フォルダー）と大きさ（KB / MB / GB で、より大きい・より小さい）": "Kind (picture, video, music, document, archive, folder) and size (larger or smaller than, in KB / MB / GB)",
  "更新日時（今日・昨日・今週・今月・今年、2026-10 など）とカラーラベル（なし・あり も）": "Date modified (today, yesterday, this week, this month, this year, 2026-10 …) and color label (none and any too)",
  "右クリック → ピン留め": "Right-click → Pin",
  "今のフォルダーをナビゲーションにピン留め / 外す（キーは 設定 → ショートカット で割り当てられます）": "Pin the current folder to the navigation pane / unpin it (a key can be assigned in Settings → Shortcuts)",
  "右クリック → コピー先… / 移動先…": "Right-click → Copy to… / Move to…",
  "反対側・開いているタブ・ピン留め・最近のフォルダー・ドライブから行き先を選ぶ（パスの入力も可）": "Choose where items go from the other pane, the open tabs, pinned and recent folders or the drives (or type a path)",
  "変更したキー": "Keys you changed"
}
