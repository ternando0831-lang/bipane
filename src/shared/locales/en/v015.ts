// English for what the round of small fixes after 0.14.1 added or reworded (2026-10-10/11): menus and their submenus,
// the preview and Quick Look, deleting with a progress notice, the settings window's search and its notes, the window
// at startup, one wording for the same thing (ピン留め, クイック アクセス, 1 画面 / 2 画面, キーボード ショートカット).
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v015: Record<string, Phrase> = {
  // ---- the main process ----
  'ファイルが大きすぎて、コピー先のファイル システム（{fs}）に置けません（上限 4 GB）': "The file is too large for the destination's file system ({fs}; the limit is 4 GB)",
  '使える名前を作れませんでした': "Couldn't create a name that can be used",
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
  '次 / 前のタブ（Ctrl+PgDn / PgUp でも。一覧の中ではカーソルを 1 ページ移動）': 'Next / previous tab (Ctrl+PgDn / PgUp too; in the list, they move the cursor by one page)',
  'この項目の選択と解除': 'Select / clear this item',

  // ---- operations, their questions and notices ----
  'フォルダーは中身を統合します。［新しい方だけ上書き］は、中のファイルを日時で比べます。': 'Folders are merged. Replace older only compares the files inside by date.',
  '{n} 個の項目をコピーできませんでした': (v) => `Couldn't copy ${plural(v['n'] ?? '', 'item')}`,
  '{n} 個の項目を移動できませんでした': (v) => `Couldn't move ${plural(v['n'] ?? '', 'item')}`,
  'できませんでした: {title}': 'Could not finish: {title}',
  'パスワードは保存しません。アプリを閉じるか、{min} 分使わないと忘れます。': (v) =>
    `The password isn't saved. It's forgotten when you close the app or if it isn't used for ${plural(v['min'] ?? '', 'minute')}.`,
  '同じ名前のフォルダーがあります': 'A folder with that name already exists',
  '「{name}」は既にあります。': '“{name}” already exists.',
  '［中に展開］は、同じ名前のファイルを置き換えます（置き換えたファイルはごみ箱に入らず、元に戻せません）。':
    "Extract into it replaces files with the same name (the replaced files don't go to the Recycle Bin, and this can't be undone).",
  '別の名前で展開': 'Extract with a different name',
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
  '{n} 個のファイルが作成後に変更されています。ごみ箱に移動しますか？': (v) => `${plural(v['n'] ?? '', 'file')} changed after being created. Move them to the Recycle Bin?`,
  '確認のため、もう一度入力してください': 'Type it again to confirm',
  '画像を変換: {n} 個': (v) => `Converting ${plural(v['n'] ?? '', 'picture')}`,
  '中止しました（{n} 個は作成済み）': (v) => `Stopped (${plural(v['n'] ?? '', 'file')} created)`,
  '中止しました（{n} 個はコピー済み）': (v) => `Stopped (${plural(v['n'] ?? '', 'item')} copied)`,
  '中止しました（{n} 個は移動済み）': (v) => `Stopped (${plural(v['n'] ?? '', 'item')} moved)`,
  'アプリを起動してから元に戻せる操作はありません。前回までの操作は「操作の履歴」から戻せます':
    "There's nothing to undo since the app started. Actions from earlier sessions can be undone in Activity history",
  '補助プロセスを使えないため、サムネイルや Windows のメニューなど一部の機能が使えません。アプリを再起動しても直らないときは、入れ直してください。':
    "The helper process isn't available, so some features, such as thumbnails and the Windows menus, can't be used. If restarting the app doesn't fix this, reinstall it.",
  'メニューの表示中に補助プロセスが終了しました。もう一度お試しください。': 'The helper process stopped while the menu was open. Please try again.',

  // ---- 操作の履歴 ----
  '変換 {n} 件': (v) => `Convert ${plural(v['n'] ?? '', 'picture')}`,
  'ラベル: {color}': 'Label: {color}',
  '{what} {n} 件': (v) => `${v['what'] ?? ''}: ${plural(v['n'] ?? '', 'item')}`,
  '記録された操作の一覧を消去します。ファイルは変わりません（アプリを起動してからの操作は、これまでどおり Ctrl+Z で元に戻せます）。':
    "Clears the list of recorded activity. Your files aren't affected (actions since the app started can still be undone with Ctrl+Z).",

  // ---- pins, the home page ----
  'クイック アクセス': 'Quick access',
  'ピン留めしました: {name}': 'Pinned: {name}',
  'ピン留めを外しました: {name}': 'Unpinned: {name}',
  '{n} 個のフォルダーをピン留めしました': (v) => `Pinned ${plural(v['n'] ?? '', 'folder')}`,

  // ---- the list and its menus ----
  'このフォルダーの絞り込み / サブフォルダーも検索の切り替え': 'Switch between filtering this folder and searching subfolders',
  'この列の幅を内容に合わせる': 'Size column to fit',
  '表示していたフォルダーがなくなったため、{name} を開きました': 'The folder you were viewing no longer exists, so {name} was opened',
  '検索結果などの一覧には作れません。フォルダーを開いてから操作してください': "You can't create items in search results or similar lists. Open a folder first",
  'ファイル名には次の文字は使えません:': "A file name can't contain any of the following characters:",
  '圧縮先': 'Compress to',
  'ZIP ファイル': 'ZIP file',
  'その他の形式…': 'Other formats…',
  'ファイルのツール': 'File tools',
  '検索「{query}」: {n} 件': (v) => `Search “${v['query'] ?? ''}”: ${plural(v['n'] ?? '', 'result')}`,
  'プレビュー ウィンドウの幅（ダブルクリックで元に戻す）': 'Preview pane width (double-click to reset)',

  // ---- the preview, Quick Look ----
  '{n} 個の項目を選択中（ファイルの合計 {size}）': (v) => `${plural(v['n'] ?? '', 'item')} selected (files total ${v['size'] ?? ''})`,
  '{n} 個の項目を選択中': (v) => `${plural(v['n'] ?? '', 'item')} selected`,
  '… 先頭 {n} KB のみ表示': '… showing the first {n} KB only',
  '（その後に変更あり）': ' (changed since then)',
  '数え直す': 'Recount',
  'Shift キーを押しながらクリックすると完全に削除': 'Shift+click to delete permanently',
  '… 文書の先頭だけを表示しています': '… showing only the beginning of the document',
  '音声のみを再生します': 'Playing audio only',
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
    'When you close the window with ×, Bipane keeps running in the background, so it opens instantly next time. To exit, right-click its icon in the notification area and choose Exit. When this is on, you can also choose whether Bipane starts when you sign in',
  'ファイル名拡張子': 'File name extensions',
  '削除とコピー': 'Deleting and copying',
  '写真と書庫': 'Photos and archives',
  'マウスとキーボード': 'Mouse and keyboard',
  '操作・タブ・フォルダーを名前で探して実行（よく使うフォルダーへ移動 Ctrl+G も含みます）': 'Find and run commands, tabs and folders by name (includes Go to a folder you use often, Ctrl+G)',
  'アイコン表示（中・大・特大）と並べて表示で、画像や動画の縮小版と、フォルダーの中身の絵を表示します。オフにするとアイコンだけ':
    "In the icon views (Medium, Large, Extra large) and Tiles, shows thumbnails of pictures and videos, and previews of what's inside folders. When off, only icons are shown",
  '枚': 'photos',
  '個': 'at a time',
  'ゆとりがあるときのタブの幅です（既定はエクスプローラーと同じ）': "Tab width when there's enough room (the default matches File Explorer)",
  'タブが増えたとき、ここまで縮みます。その先はタブの並びがスクロールします（タブの幅より大きくはできません）':
    "As more tabs open, they shrink down to this width; beyond that, the tab row scrolls (this can't be larger than the tab width)",
  '文字を打って項目へ移動するときの区切り': 'Type-ahead pause',
  '一覧で文字を打って項目へ移動するとき、この時間を空けると新しい名前の入力になります': 'When you type in the list to jump to an item, pausing for this long starts a new name',
  'アプリを起動してから、続けて元に戻せる操作の数': 'How many actions since the app started can be undone in a row',
  'サムネイルを同時に作る数': 'Thumbnails generated at once',
  '写真のサムネイルをいくつ同時に作るか。自動は CPU の半分（3〜6）。次の起動から反映します':
    'How many photo thumbnails are generated at the same time. Auto: half the number of processors (3–6). Takes effect the next time the app starts',
  '大きさを同時に数えるフォルダーの数': 'Folder sizes counted at once',
  '容量の内訳などで、いくつのフォルダーの大きさを同時に数えるか': 'How many folder sizes are counted at the same time (in Disk usage and elsewhere)',
  '項目 1 つの確認の応答を待つ時間': 'Single-item check timeout',
  'ネットワーク上の項目 1 つについての確認（あるかどうか・大きさなど）を待つ時間':
    'How long to wait for a check on a single network item (whether it exists, its size…)',
  'ウィンドウが後ろにある間に変更を確かめる間隔': 'Check for changes in the background every',
  'ウィンドウが前面にない間、開いているフォルダーの変更をこの間隔で確かめます（ネットワーク上に限りません）':
    "While the window isn't in the foreground, open folders are checked for changes this often (not just network folders)",
  '{value} にしました（{range}）': 'Set to {value} ({range})',
  '「ウィンドウ全体」はタブ・アドレス・ナビゲーション・プレビューの後ろにも敷きます': '“The whole window” also puts it behind the tabs, address bar, navigation pane and preview pane',
  'ウィンドウ全体': 'The whole window',
  '背景の画像を選ぶと使えます（一覧の見た目 → 背景の画像）': 'Available once you choose a background picture (File list → Background picture)',
  '背景の画像を選び、範囲を「ウィンドウ全体」にすると使えます': 'Available when a background picture is chosen and its area is set to “The whole window”',
  'すべての設定を既定に戻す': 'Reset all settings',
  '設定をファイルに書き出して、別の PC やあとで読み込めます。ピン留め・カラーラベル・ワークスペース・列・フォルダーごとの表示方法と、背景の画像は含みません':
    "Export your settings to a file to import them later or on another PC. Pinned items, color labels, workspaces, columns, per-folder views and the background picture aren't included",
  'その他（質問・感想など）': 'Other (questions, comments, etc.)',
  '「閉じても通知領域に残す」をオンにすると選べます': 'Available when “Stay in the notification area when closed” is on',
  'アドレス バー': 'Address bar',
  '背景の画像をなしにする': 'Remove the background picture',
  '背景の画像を外しますか？ アプリの中の写しも削除します（元の画像はそのままです）。': "Remove the background picture? The app's copy of it is deleted too (the original stays where it is).",
  '外す': 'Remove',
  'ショートカットをすべて既定に戻す': 'Reset all shortcuts',
  '{key} は使えません。Ctrl か Alt と組み合わせるか、F キーなどを使ってください': "{key} can't be used. Combine it with Ctrl or Alt, or use a function key such as F2",
  '更新を自動的に確認する': 'Check for updates automatically',
  '起動したときと、その後 12 時間ごとに確認し、新しいバージョンを裏でダウンロードします': 'Checks at startup and every 12 hours after that, and downloads new versions in the background',
  '検索をクリア': 'Clear search',

  // ---- what's new in 0.15.0 ----
  'メニューを整理しました: 表示・並べ替え・新規作成などは › のサブメニューに。アドレス バーの補完の一覧も見えるようになりました':
    "Tidier menus: View, Sort by, New and more are now submenus (›). The address bar's suggestion list is now visible too",
  'クイックルック: 動画と音声はすぐ再生、I で詳細欄を畳む、2 件以上選んでいれば選んだものだけを巡ります。写真を送っても画面が空になりません':
    'Quick Look: videos and audio play right away, I collapses the details, and with two or more items selected it cycles through only those. Moving between photos no longer blanks the screen',
  'ホームのカードを選ぶとプレビューに出て、Space でクイックルックが開きます': 'Selecting a card on Home shows it in the preview pane, and Space opens it in Quick Look',
  '列見出し・メニュー・ボタンを押した後もキーボードが一覧に残ります。絞り込んでから ↓ を押すと最初の項目へ':
    'Keyboard focus stays in the list after you use a column header, a menu or a button. After filtering, press Down to go to the first item',
  '設定の検索は言い換え・選択肢・キーでも見つかります。ほかの設定が要る項目は隠さず薄く表示します':
    'Settings search now also matches other wordings, options and keys. Settings that depend on another setting are dimmed instead of hidden',
  '拡張子を隠しているときは、名前の変更でも拡張子を出しません。1 画面から 2 画面に戻すと、右は前のタブのままです':
    "When file name extensions are hidden, renaming doesn't show the extension either. When you switch from one pane back to two, the right pane keeps the tab it had"
}
