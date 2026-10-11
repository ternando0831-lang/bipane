// English for what the round of small fixes after 0.14.1 added or reworded (2026-10-10/11): menus and their submenus,
// the preview and Quick Look, deleting with a progress notice, the settings window's search and its notes, the window
// at startup, one wording for the same thing (ピン留め, クイック アクセス, 1 画面 / 2 画面, キーボード ショートカット).
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v015: Record<string, Phrase> = {
  // ---- the main process ----
  'ファイルが大きすぎて、コピー先のファイル システム（{fs}）に置けません（上限 4 GB）': 'Too large for the destination’s file system ({fs}: 4 GB at most)',
  '使える名前を作れませんでした': 'Could not find a name that can be used',
  'パスが長すぎます': 'The path is too long',
  'ファイルが大きすぎます': 'The file is too large',
  'ごみ箱に移動できませんでした（{code}）': 'Could not move to the Recycle Bin ({code})',
  '再起動して更新（{version}）': 'Restart to update ({version})',
  '更新の仕組みを読み込めませんでした。最新版をダウンロードしてインストールし直してください':
    'The updater could not be loaded. Download the latest version and install it again',

  // ---- F1's help ----
  'キーボード ショートカット  F1': 'Keyboard shortcuts  F1',
  'キーボード ショートカット': 'Keyboard shortcuts',
  'アドレス バー（Tab / ↑↓ で候補を補完。%ENV% や ~、相対パス可。ファイルならそれを開く）':
    "Address bar (Tab / ↑↓ to cycle suggestions; %ENV%, ~, and relative paths all work; opens the item directly if it's a file)",
  '次 / 前のタブ（Ctrl+PgDn / PgUp でも。一覧の中ではカーソルを 1 ページ移動）': 'Next / previous tab (Ctrl+PgDn / PgUp too; in the list they move the cursor a page)',
  'この項目の選択と解除': 'Select / clear this item',

  // ---- operations, their questions and notices ----
  'フォルダーは中身を統合します。［新しい方だけ上書き］は、中のファイルを日時で比べます。': 'Folders are merged. Replace older only compares the files inside by their dates.',
  '{n} 個の項目をコピーできませんでした': (v) => `Couldn't copy ${plural(v['n'] ?? '', 'item')}`,
  '{n} 個の項目を移動できませんでした': (v) => `Couldn't move ${plural(v['n'] ?? '', 'item')}`,
  'できませんでした: {title}': 'Could not finish: {title}',
  'パスワードは保存しません。アプリを閉じるか、{min} 分使わないと忘れます。': (v) =>
    `The password isn't saved. It's forgotten when the app closes, or after ${plural(v['min'] ?? '', 'minute')} unused.`,
  '同じ名前のフォルダーがあります': 'A folder of that name is there',
  '「{name}」は既にあります。': '“{name}” is there already.',
  '［中に展開］は、同じ名前のファイルを置き換えます（置き換えたファイルはごみ箱に入らず、元に戻せません）。':
    "Extract into it replaces the files of the same name (they don't go to the Recycle Bin and can't be brought back).",
  '別の名前で展開': 'Extract under another name',
  '中に展開': 'Extract into it',
  '「{name}」をごみ箱に移動しますか？': 'Move “{name}” to the Recycle Bin?',
  '{n} 個の項目をごみ箱に移動しますか？': (v) => `Move ${plural(v['n'] ?? '', 'item')} to the Recycle Bin?`,
  '「{name}」を完全に削除します。この操作は元に戻せません。': 'This will permanently delete “{name}”. This cannot be undone.',
  '{n} 個の項目を完全に削除します。この操作は元に戻せません。': (v) => `This will permanently delete ${plural(v['n'] ?? '', 'item')}. This cannot be undone.`,
  'しばらくお待ちください…': 'Please wait…',
  '「{name}」を完全に削除しています': 'Deleting “{name}” permanently',
  '{n} 個の項目を完全に削除しています': (v) => `Deleting ${plural(v['n'] ?? '', 'item')} permanently`,
  '「{name}」をごみ箱に移動しています': 'Moving “{name}” to the Recycle Bin',
  '{n} 個の項目をごみ箱に移動しています': (v) => `Moving ${plural(v['n'] ?? '', 'item')} to the Recycle Bin`,
  '{n} 個のファイルが作成後に変更されています。ごみ箱に移動しますか？': (v) => `${plural(v['n'] ?? '', 'file')} changed after being made. Move them to the Recycle Bin?`,
  '確認のため、もう一度入力してください': 'Type it again to confirm',
  '画像を変換: {n} 個': (v) => `Converting ${plural(v['n'] ?? '', 'picture')}`,
  '中止しました（{n} 個は作成済み）': (v) => `Stopped (${plural(v['n'] ?? '', 'file')} made)`,
  '中止しました（{n} 個はコピー済み）': (v) => `Stopped (${plural(v['n'] ?? '', 'item')} copied)`,
  '中止しました（{n} 個は移動済み）': (v) => `Stopped (${plural(v['n'] ?? '', 'item')} moved)`,
  'アプリを起動してから元に戻せる操作はありません。前回までの操作は「操作の履歴」から戻せます':
    'Nothing to undo since the app started. Earlier operations can be undone from Activity history',
  '補助プロセスを使えないため、サムネイルや Windows のメニューなど一部の機能が使えません。アプリを再起動しても直らないときは、入れ直してください。':
    "The helper process can't be used, so some features (thumbnails, Windows' own menus and others) are unavailable. If restarting the app doesn't help, install it again.",
  'メニューの表示中に補助プロセスが終了しました。もう一度お試しください。': 'The helper process ended while the menu was up. Please try again.',

  // ---- 操作の履歴 ----
  '変換 {n} 件': (v) => `Convert ${plural(v['n'] ?? '', 'picture')}`,
  'ラベル: {color}': 'Label: {color}',
  '{what} {n} 件': (v) => `${v['what'] ?? ''}: ${plural(v['n'] ?? '', 'item')}`,
  '記録された操作の一覧を消去します。ファイルは変わりません（アプリを起動してからの操作は、これまでどおり Ctrl+Z で元に戻せます）。':
    "Clears the list of recorded activity. Your files don't change (what you did since the app started can still be undone with Ctrl+Z).",

  // ---- pins, the home page ----
  'クイック アクセス': 'Quick access',
  'ピン留めしました: {name}': 'Pinned: {name}',
  'ピン留めを外しました: {name}': 'Unpinned: {name}',
  '{n} 個のフォルダーをピン留めしました': (v) => `Pinned ${plural(v['n'] ?? '', 'folder')}`,

  // ---- the list and its menus ----
  'このフォルダーの絞り込み / サブフォルダーも検索の切り替え': 'Switch between filtering this folder and searching subfolders',
  'この列の幅を内容に合わせる': 'Size column to fit',
  '表示していたフォルダーがなくなったため、{name} を開きました': 'The folder on show is gone: opened {name}',
  '検索結果などの一覧には作れません。フォルダーを開いてから操作してください': 'Nothing can be made in search results or other lists. Open a folder first',
  'ファイル名には次の文字は使えません:': "A file name can't contain any of these characters:",
  '圧縮先': 'Compress to',
  'ZIP ファイル': 'ZIP file',
  'その他の形式…': 'Another format…',
  'ファイルのツール': 'File tools',
  '検索「{query}」: {n} 件': (v) => `Search “${v['query'] ?? ''}”: ${plural(v['n'] ?? '', 'result')}`,
  'プレビュー ウィンドウの幅（ダブルクリックで元に戻す）': 'Preview pane width (double-click to reset)',

  // ---- the preview, Quick Look ----
  '{n} 個の項目を選択中（ファイルの合計 {size}）': (v) => `${plural(v['n'] ?? '', 'item')} selected (files: ${v['size'] ?? ''} in total)`,
  '{n} 個の項目を選択中': (v) => `${plural(v['n'] ?? '', 'item')} selected`,
  '… 先頭 {n} KB のみ表示': '… showing the first {n} KB only',
  '（その後に変更あり）': ' (changed since)',
  '数え直す': 'Count again',
  'Shift キーを押しながらクリックすると完全に削除': 'Shift+click to delete permanently',
  '… 文書の先頭だけを表示しています': '… showing the start of the document only',
  '音声のみを再生します': 'Playing the sound only',
  '… 先頭 {rows} 行・{cols} 列までを表示しています': '… showing the first {rows} rows and {cols} columns only',
  '… 先頭 {rows} 行までを表示しています': '… showing the first {rows} rows only',
  '… {cols} 列目までを表示しています': '… showing up to column {cols} only',

  // ---- まとめて名前を変更 ----
  '正規表現が正しくありません': 'Not a valid regular expression',
  '検索する文字列': 'Find',

  // ---- the settings window ----
  '{label}（既定）': '{label} (default)',
  '「起動時に開くもの」を「指定したフォルダー」にすると使えます': 'Available when “On startup, open” is set to “A specific folder”',
  '× で閉じてもバックグラウンドで待機し、次に開くのがすぐになります。終了するときは、通知領域のアイコンを右クリックして「終了」を選びます。オンにすると、サインイン時に起動するかも選べます':
    'Closing the window with × leaves Bipane waiting in the background, so it opens again at once. To exit, right-click its icon in the notification area and choose Exit. With it on, Bipane can also start when you sign in',
  'ファイル名拡張子': 'File name extensions',
  '削除とコピー': 'Deleting and copying',
  '写真と書庫': 'Photos and archives',
  'マウスとキーボード': 'Mouse and keyboard',
  '操作・タブ・フォルダーを名前で探して実行（よく使うフォルダーへ移動 Ctrl+G も含みます）': 'Find any command, tab or folder by name (going to a frequent folder, Ctrl+G, too)',
  'アイコン表示（中・大・特大）と並べて表示で、画像や動画の縮小版と、フォルダーの中身の絵を表示します。オフにするとアイコンだけ':
    "Show pictures and videos as thumbnails, and what's in each folder, in the icon views (medium, large, extra large) and Tiles. When off, icons only",
  '枚': 'photos',
  '個': 'at a time',
  'ゆとりがあるときのタブの幅です（既定はエクスプローラーと同じ）': "A tab's width when there is room (the default is File Explorer's)",
  'タブが増えたとき、ここまで縮みます。その先はタブの並びがスクロールします（タブの幅より大きくはできません）':
    "With many tabs they shrink down to this; past it the tab strip scrolls (it can't be more than the tab width)",
  '文字を打って項目へ移動するときの区切り': 'Type-ahead pause',
  '一覧で文字を打って項目へ移動するとき、この時間を空けると新しい名前の入力になります': 'When typing in the list to jump to an item, a pause this long starts a new name',
  'アプリを起動してから、続けて元に戻せる操作の数': 'How many steps since the app started can be undone in a row',
  'サムネイルを同時に作る数': 'Thumbnails made at once',
  '写真のサムネイルをいくつ同時に作るか。自動は CPU の半分（3〜6）。次の起動から反映します':
    'How many photo thumbnails are made at the same time. Auto: half the processors (3–6). Takes effect at the next start',
  '大きさを同時に数えるフォルダーの数': 'Folder sizes counted at once',
  '容量の内訳などで、いくつのフォルダーの大きさを同時に数えるか': 'How many folders Disk usage and the like count at the same time',
  '項目 1 つの確認の応答を待つ時間': 'Wait for a check on one item',
  'ネットワーク上の項目 1 つについての確認（あるかどうか・大きさなど）を待つ時間':
    'How long a check on one item on the network (whether it is there, its size…) is waited for',
  'ウィンドウが後ろにある間に変更を確かめる間隔': 'Check for changes in the background every',
  'ウィンドウが前面にない間、開いているフォルダーの変更をこの間隔で確かめます（ネットワーク上に限りません）':
    'While the window is not in front, the open folders are checked this often (not only on the network)',
  '{value} にしました（{range}）': 'Set to {value} ({range})',
  '「ウィンドウ全体」はタブ・アドレス・ナビゲーション・プレビューの後ろにも敷きます': '“The whole window” lays it behind the tabs, the address, the navigation and the preview too',
  'ウィンドウ全体': 'The whole window',
  '背景の画像を選ぶと使えます（一覧の見た目 → 背景の画像）': 'Available once a picture is chosen (File list → Background picture)',
  '背景の画像を選び、範囲を「ウィンドウ全体」にすると使えます': 'Available with a background picture laid behind “The whole window”',
  'すべての設定を既定に戻す': 'Reset all settings',
  'すべての設定（ショートカットと高度な設定を含む）を既定に戻しますか？ タブ・ピン留め・ラベルと、Windows に関わる設定（クイック アクセスとの共有・常駐とサインイン時の起動・既定のファイラー・Win+E）はそのままです。':
    'Reset all settings (shortcuts and Advanced included) to their defaults? Tabs, pins and labels stay as they are, and so do the settings that reach into Windows (sharing with Quick access, staying in the notification area and starting at sign-in, the default file manager, Win+E).',
  '設定をファイルに書き出して、別の PC やあとで読み込めます。ピン留め・カラーラベル・ワークスペース・列・フォルダーごとの表示方法と、背景の画像は含みません':
    "Export the settings to a file, to import them on another PC or later. Pins, color labels, workspaces, columns, each folder's view and the background picture are not included",
  'その他（質問・感想など）': 'Other (a question, a comment…)',
  '「閉じても通知領域に残す」をオンにすると選べます': 'Available with “Stay in the notification area when closed” on',
  'アドレス バー': 'Address bar',
  '背景の画像をなしにする': 'Remove the background picture',
  '背景の画像を外しますか？ アプリの中の写しも削除します（元の画像はそのままです）。': "Remove the background picture? The app's copy of it is deleted too (the original stays where it is).",
  '外す': 'Remove',
  'ショートカットをすべて既定に戻す': 'Reset all shortcuts',
  '{key} は使えません。Ctrl か Alt と組み合わせるか、F キーなどを使ってください': "{key} can't be used. Add Ctrl or Alt, or use a key like F2",
  '更新を自動的に確認する': 'Check for updates automatically',
  '起動したときと、その後 12 時間ごとに確認し、新しいバージョンを裏でダウンロードします': 'At startup and every 12 hours after; a new version downloads in the background',
  '検索をクリア': 'Clear search',

  // ---- what's new in 0.15.0 ----
  'メニューを整理しました: 表示・並べ替え・新規作成などは › のサブメニューに。アドレス バーの補完の一覧も見えるようになりました':
    'Tidier menus: View, Sort by, New and more open as submenus (›). The address bar’s completion list shows again',
  'クイックルック: 動画と音声はすぐ再生、I で詳細欄を畳む、2 件以上選んでいれば選んだものだけを巡ります。写真を送っても画面が空になりません':
    'Quick Look: video and sound play at once, I folds the details away, and with two or more items picked it goes through those only. Stepping through photos no longer blanks the picture',
  'ホームのカードを選ぶとプレビューに出て、Space でクイックルックが開きます': 'A card picked on Home shows in the preview, and Space opens it in Quick Look',
  '列見出し・メニュー・ボタンを押した後もキーボードが一覧に残ります。絞り込んでから ↓ を押すと最初の項目へ':
    'The keyboard stays with the list after a column header, a menu or a button. Filter, then Down: the first match',
  '設定の検索は言い換え・選択肢・キーでも見つかります。ほかの設定が要る項目は隠さず薄く表示します':
    'Settings search also finds other words for a setting, its options and its keys. A setting that needs another one is shown dimmed, not hidden',
  '拡張子を隠しているときは、名前の変更でも拡張子を出しません。1 画面から 2 画面に戻すと、右は前のタブのままです':
    'With extensions hidden, Rename does not show the extension either. Back from one pane to two, the right pane shows the tab it had'
}
