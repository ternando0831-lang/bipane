// English for 0.18 (2026-10-23): range selection on the Recycle Bin page, Space on folders, and the everyday rough edges
// found with them.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v018: Record<string, Phrase> = {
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

  // ---- search results ----
  '検索結果などの一覧には入れられません。フォルダーを開いてから操作してください': "You can't put items into search results or similar lists. Open a folder first"
}
