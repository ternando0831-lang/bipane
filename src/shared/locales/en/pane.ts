// Text used only in the file pane (src/renderer/src/pane.ts): the toolbar, address / filter / search boxes,
// tab bar, context menus, in-place rename and new-item dialogs, and the status bar.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const pane: Record<string, Phrase> = {
  // open confirmation
  まとめて開く: 'Open all',
  '{n} 個のファイルをそれぞれのアプリで開きます。よろしいですか？': (v) => `This opens ${plural(v['n'] ?? '', 'file')}, each in its own app. Continue?`,
  開けませんでした: "Couldn't open",
  // toolbar
  戻る: 'Back',
  進む: 'Forward',
  上へ: 'Up',
  更新: 'Refresh',
  // filter / search box
  絞り込み: 'Filter',
  '{where} とサブフォルダーを検索（Enter）': 'Search {where} and subfolders (Enter)',
  '{where} を絞り込み': 'Filter {where}',
  // column header
  'ドラッグで幅を変更（ダブルクリックで内容に合わせる）': 'Drag to resize (double-click to fit contents)',
  'ドラッグで幅を変更（ダブルクリックで既定）': 'Drag to resize (double-click for default)',
  列幅をリセット: 'Reset column widths',
  // crumbs / tab bar context menus
  タブを複製: 'Duplicate tab',
  タブを閉じる: 'Close tab',
  他のタブを閉じる: 'Close other tabs',
  '新しいタブ（ホーム）': 'New tab (Home)',
  // path bar
  パスが見つかりません: 'The path was not found',
  // new folder / new file
  作成できませんでした: "Couldn't create it",
  '新しいフォルダー: {name}': 'New folder: {name}',
  '新しいファイル: {name}': 'New file: {name}',
  // rename
  その名前は使えません: "That name can't be used",
  '名前の変更: {name}': 'Rename: {name}',
  名前を変更できませんでした: "Couldn't rename it",
  '{done} / {total} 件まで完了\n{message}': 'Completed {done} / {total}\n{message}',
  '名前の変更 {n} 件': (v) => `Rename ${plural(v['n'] ?? '', 'item')}`,
  まとめて名前を変更: 'Batch rename',
  // transfer to the other pane
  '右上の［1 画面 / 2 画面の切り替え］{key}で 2 画面にすると、反対側へのコピー／移動ができます。':
    'Switch to two panes with “Switch between one and two panes” at the top right{key} to copy or move items to the other pane.',
  反対側はホーム画面です: 'The other pane is on Home',
  '反対側のペインでフォルダーを開いてから実行してください。': 'Open a folder in the other pane first.',
  同じフォルダーです: 'Same folder',
  '反対側のペインが同じフォルダーを表示しています。': 'The other pane is showing the same folder.',
  // zip / unzip
  '圧縮: {name}': 'Compress: {name}',
  反対側のペインにフォルダーがありません: 'No folder in the other pane',
  '2 画面にして反対側でフォルダーを開いてから実行してください。': 'Switch to two-pane view and open a folder in the other pane first.',
  '展開: {name}': 'Extract: {name}',
  // entry context menu
  このフォルダーに貼り付け: 'Paste into this folder',
  // Windows' own menu
  'Windows のメニューを表示できません': "Can't show the Windows menu",
  '補助プロセスが動いていません。アプリを再起動してください。': "The helper process isn't running. Restart the app.",
  コマンドを実行できませんでした: "Couldn't run the command",
  // list state / status bar
  '読み込み中…': 'Loading…',
  '検索中…': 'Searching…',
  '検索できませんでした: {error}': "Couldn't search: {error}",
  見つかりませんでした: 'No results',
  このフォルダーは空です: 'This folder is empty',
  '（上限で打ち切り）': ' (stopped at the limit)',
  ' / {n} 項目を走査': ' / Scanned {n} items',
  '（{n} 個中）': ' (of {n})'
}
