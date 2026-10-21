// English for 0.17 (2026-10-21): the fixes of the fifth look for hidden bugs (R5) and for how it feels to use.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v017: Record<string, Phrase> = {
  // ---- what's new in 0.17.1 ----
  'Electron 44.9.3 に更新しました（Chromium・PDFium・V8 のセキュリティの修正を含みます）':
    'Electron 44.9.3, with security fixes from Chromium, PDFium and V8',

  // ---- what's new in 0.17.0 ----
  'F6 でナビゲーション ウィンドウへ移り、↑↓ と → ← と Enter で操作できます。スクリーン リーダーにも、メニューやごみ箱の行が読まれるようになりました':
    "F6 takes you to the navigation pane, where ↑↓, → ← and Enter work. Screen readers now read out menus and the Recycle Bin's rows too",
  '同じ名前の項目があるとき、［項目ごとに選ぶ…］で上書き・残す・スキップを 1 つずつ決められます。統合するフォルダーは、中の同じ名前のファイルの数も出ます':
    'When a name is taken, Choose for each item… lets you replace, keep both or skip item by item. A folder to be merged says how many files in it have the same names',
  '外へのドラッグで、落とした先が「移動」も選べるようになりました（これまではコピーとリンクだけ）。ごみ箱へ落とすと、ごみ箱に入ります':
    'Where you drop what you drag out can now choose to move it (before, only a copy or a link). Dropped on the Recycle Bin, items go into it',
  'ドライブの直下で［上へ］を押すとホームへ。Esc で切り取りを取り消し、同じ名前への名前の変更では「(2)」を提案します。固定したタブには名前の頭が出ます':
    'Up from the top of a drive goes to Home. Esc calls off a cut, and a rename onto a name that is taken offers "(2)". Pinned tabs show the start of their names',
  'Ctrl+Z で戻した項目が選ばれます。ほか、見つけた不具合を約 120 件直しました（ネットワークの共有の一覧・書庫・元に戻す・ごみ箱など）':
    "What Ctrl+Z brings back is selected. And about 120 other bugs are fixed (a server's list of shares, archives, undo, the Recycle Bin and more)",

  // ---- the navigation pane by the keyboard ----
  'ナビゲーション ウィンドウ': 'Navigation pane',
  'ナビゲーション ウィンドウへ移動': 'Go to the navigation pane',
  '一覧とナビゲーション ウィンドウを行き来（↑↓ で移動、→← で開く／閉じる、Enter で開く、Esc で一覧へ）':
    'Between the list and the navigation pane (↑↓ to move, →← to expand / collapse, Enter to open, Esc back to the list)',

  // ---- the list ----
  'フォルダーを反対側で開く / ファイルはプログラムを選んで開く': 'Open a folder in the other pane / a file with an app you choose',
  'フォルダーを新しいタブで開く': 'Open a folder in a new tab',
  '反対側は検索結果です': 'The other side shows search results',
  'この場所には既に「{name}」という名前のファイルがあります。「{free}」に変更しますか？':
    'There is already a file named “{name}” in this location. Rename it to “{free}”?',
  '名前を直す': 'Change the name',
  '「{free}」にする': 'Use “{free}”',

  'フォルダーの中のファイルを数えています…': 'Counting the files in the folders…',
  'フォルダーの中にファイルがありません': 'There are no files in the folders',
  'ファイルが多いため、先頭の {n} 個までを対象にします。': 'There are many files: only the first {n} are done.',

  // ---- a name taken ----
  'フォルダーの中身を統合します（同じ名前のファイルはありません）': 'The folders will be merged (no files with the same names)',
  'フォルダーの中身を統合します（同じ名前のファイル {n} 個以上）': (v) => `The folders will be merged (${v['n'] ?? ''} or more files with the same names)`,
  'フォルダーの中身を統合します（同じ名前のファイル {n} 個）': (v) => `The folders will be merged (${plural(v['n'] ?? '', 'file')} with the same name)`,
  '種類が違うため、上書きできません': "A different kind of item: it can't be replaced",
  '項目ごとに選ぶ…': 'Choose for each item…',
  '同じ名前の項目をひとつずつ選ぶ': 'Choose for each item',
  '{dest} に既にある項目ごとに、どうするかを選びます。': 'Choose what to do with each item that already exists in {dest}.',
  'すべて上書き': 'Replace all',
  'すべてスキップ': 'Skip all',
  'すべて両方残す': 'Keep both for all',

  // ---- 元に戻す ----
  '元に戻す / やり直す（移動・コピー・名前変更・新規作成・圧縮・展開・ごみ箱への削除・画像の回転と変換・カラーラベル。戻した項目は選ばれます）':
    'Undo / redo (move, copy, rename, create, compress, extract, moving to the Recycle Bin, turning and converting pictures, color labels; what comes back is selected)',
  // (the step's own name has a colon in it: 「元に戻しました: 削除: 報告書.docx」 read as two)
  '元に戻す（{label}）': 'Undo ({label})',
  'やり直す（{label}）': 'Redo ({label})',
  '元に戻しました（{label}）': 'Undone ({label})',
  'やり直しました（{label}）': 'Redone ({label})',
  'ほかの項目は処理しました。原因（使用中のファイル、空き容量、ネットワークなど）を取り除いてから、もう一度「元に戻す」（Ctrl+Z）か「やり直す」（Ctrl+Y）を押すと、失敗した項目だけをもう一度処理します。':
    'The other items were done. Once the cause is gone (a file in use, no room, the network), press Undo (Ctrl+Z) or Redo (Ctrl+Y) again to do just the ones that failed.',
  '移動元のフォルダーがありません': 'The folder it was moved from is not there any more',
  '移動元のフォルダーが無くなったため {n} 件は移動先に残しました': (v) => `${plural(v['n'] ?? '', 'item')} left where they were moved to: the folder they came from is gone`,

  // ---- 中身が同じファイル ----
  '読み取れなかったファイル {n} 個は比べていません': (v) => `${plural(v['n'] ?? '', 'file')} that could not be read not compared`,
  '検索が途中で終わりました（{code}）': 'The search stopped part-way ({code})',
  '・日時も同じ（名前の短いものを残します）': ' · same date too (the one with the shorter name is kept)',
  'ダブルクリックで開く': 'Double-click to open',
  'クイック アクセスにピン留め／外す': 'Pin to / unpin from Quick access',
  'Shift+Delete で、この一覧から外します': 'Shift+Delete takes it off this list',

  // ---- pictures ----
  '「{name}」を回転しました': 'Turned “{name}”',
  '{n} 個の画像を回転しました': (v) => `Turned ${plural(v['n'] ?? '', 'picture')}`,
  '（回転できない形式の {n} 個はそのままです）': (v) => ` (${plural(v['n'] ?? '', 'file')} in formats that can't be turned left as they are)`,

  // ---- ごみ箱 ----
  'ごみ箱の中の項目はプレビューしません': "Items in the Recycle Bin aren't previewed",
  '元の場所にある項目の名前を変えるか移動してから、もう一度戻してください。':
    'Rename or move the item that is there now, then restore again.',

  // ---- 設定 ----
  'すべての設定（ショートカット・高度な設定・背景の画像を含む）を既定に戻しますか？ 背景の画像はアプリの中の写しも削除します。タブ・ピン留め・ラベルと、Windows に関わる設定（クイック アクセスとの共有・常駐とサインイン時の起動・既定のファイラー・Win+E）はそのままです。':
    "Reset all settings (shortcuts, Advanced and the background picture included) to their defaults? The background picture's copy in the app is deleted too. Tabs, pins and labels stay as they are, and so do the settings that reach into Windows (sharing with Quick access, staying in the notification area and starting at sign-in, the default file manager, Win+E).",

  '設定 → 機能 で「{name}」をオンにすると使えます': 'Available with “{name}” on in Settings → Features',
  '・': ' or ',
  '設定を読み込む': 'Import settings',
  'ファイルの設定で、今の設定を置き換えますか？ 背景の画像と、Windows に関わる設定（クイック アクセスとの共有・常駐とサインイン時の起動・既定のファイラー・Win+E）はそのままです。':
    "Replace the current settings with the ones in the file? The background picture stays as it is, and so do the settings that reach into Windows (sharing with Quick access, staying in the notification area and starting at sign-in, the default file manager, Win+E).",
  '読み込む': 'Import',

  // ---- the main process ----
  '「{name}」は、フォルダー「{folder}」の名前の終わりが「.」のため、ごみ箱に入れられません。フォルダーの名前を変えるか、完全に削除してください':
    "“{name}” can't go to the Recycle Bin: the folder “{folder}” it is in has a name ending in a dot. Rename that folder, or delete it permanently",
  'シンボリック リンク／ジャンクションは別のドライブへ移動できません': "A symbolic link or junction can't be moved to another drive"
}
