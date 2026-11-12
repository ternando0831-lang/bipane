// English for 0.18 (2026-10-23): range selection on the Recycle Bin page, Space on folders, and the everyday rough edges
// found with them.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v018: Record<string, Phrase> = {
  // ---- what's new in 0.18.0 ----
  'ごみ箱のページでもドラッグで範囲を選べます。大アイコンなどの表示では、絵や名前の外から押してドラッグすると範囲選択になります':
    'You can select a range by dragging on the Recycle Bin page too. In the icon views, a drag that starts beside a picture or a name selects a range',
  'フォルダーの上で Space を押すと選択になり、クイックルックはファイルだけを順に見せます': 'Space on a folder selects it; Quick Look goes through files only',
  'まとめて名前を変更で名前だけを打つと、エクスプローラーと同じく「名前 (1)」「名前 (2)」…と番号が付きます':
    'Batch rename numbers a name typed over the pattern as File Explorer does: “Name (1)”, “Name (2)”…',
  '範囲選択が一覧の終わりで止まるようにし、ペインを切り替えたときや検索欄・メニューの後のキーボードの行き先など、使い心地の細かな所を約 50 か所直しました':
    'A range selection stops at the end of the list, and about 50 rough edges are fixed, such as where the keyboard goes when you switch panes or leave the search box or a menu',

  // ---- an operation under way, stopped from the keyboard ----
  '実行中の操作を中止': 'Stop the operation under way',
  '中止できる操作はありません': 'Nothing under way to stop',

  // ---- the command palette on the Recycle Bin page ----
  'ごみ箱を開いているときに使えます': 'Available when the Recycle Bin is open',

  // ---- the Recycle Bin page ----
  '「{name}」を元の場所に戻しています': 'Restoring “{name}”',
  '{n} 個の項目を元の場所に戻しています': (v) => `Restoring ${plural(v['n'] ?? '', 'item')}`,

  // ---- taken out of an archive ----
  '{name} を「{folder}」に取り出しました': 'Extracted {name} to “{folder}”',
  '{n} 個の項目を「{folder}」に取り出しました': (v) => `Extracted ${plural(v['n'] ?? '', 'item')} to “${v['folder'] ?? ''}”`,

  // ---- folder totals ----
  'その後に変更があった古い合計です（Alt+S で数え直します）': 'A total from before something in it changed (Alt+S counts again)',

  // ---- what's new in 0.18.1 ----
  'ダイアログ・メニュー・コマンドパレットは、閉じるときも短くフェードします。通知が出たり消えたりするとき、ほかの通知は跳ねずになめらかに場所を空け、詰めます':
    'Dialogs, menus and the command palette fade briefly as they close too. When a notification comes or goes, the others make room and close up smoothly instead of jumping',
  'Electron 44.11.1 に更新しました（Chromium・PDFium・V8 の修正と、Node.js 24.22.2 を含みます）':
    'Updated to Electron 44.11.1 (with fixes to Chromium, PDFium and V8, and Node.js 24.22.2)',

  // ---- search results ----
  '検索結果などの一覧には入れられません。フォルダーを開いてから操作してください': "You can't put items into search results or similar lists. Open a folder first"
}
