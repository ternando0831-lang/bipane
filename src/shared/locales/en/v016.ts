// English for 0.16's recycle bin page (2026-10-12): the page in a tab (its list, 元の場所に戻す, 完全に削除, ごみ箱を空にする),
// its place in the navigation pane and the palette, the main process's word when the helper is not there for it, and
// what's new in 0.16.0; 0.16.1 drew the page as a folder (its columns, the command bar's two buttons) and said so;
// 0.16.2 said that updates go into the copy that runs; 0.16.3 that types and icons are Explorer's.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v016: Record<string, Phrase> = {
  // ---- the main process ----
  '補助プロセスが動いていないため、ごみ箱を操作できません': "Can't change the Recycle Bin: the helper process isn't running",

  // ---- the page, the navigation pane, the palette ----
  ごみ箱: 'Recycle Bin',
  ごみ箱を開く: 'Open the Recycle Bin',
  反対側はごみ箱です: 'The other side shows the Recycle Bin',
  ごみ箱は空です: 'The Recycle Bin is empty',
  元の場所に戻す: 'Put Back',
  元の場所を開く: 'Open Original Location',
  選んだ項目を元の場所に戻す: 'Put back the selected items',
  ごみ箱を空にする: 'Empty Recycle Bin',
  // (0.16.1: the page drawn as a folder — Explorer's columns there, its button for every item)
  '元の場所': 'Original Location',
  '削除日時': 'Date Deleted',
  'すべての項目を元の場所に戻す': 'Put back all items',
  'すべて元の場所に戻す': 'Put Back All',
  '{n} 項目をすべて元の場所に戻します。': (v) => `This will put all ${plural(v['n'] ?? '', 'item')} back where they were.`,

  // ---- what the actions say ----
  '元の場所に戻しました: {label}': 'Put back: {label}',
  '{n} 項目を元の場所に戻しました': (v) => `Put back ${plural(v['n'] ?? '', 'item')}`,
  元の場所に戻せませんでした: "Couldn't put it back",
  一部を元の場所に戻せませんでした: "Some items couldn't be put back",
  '完全に削除しました: {label}': 'Deleted permanently: {label}',
  '{n} 項目を完全に削除しました': (v) => `Deleted ${plural(v['n'] ?? '', 'item')} permanently`,
  ごみ箱から削除できませんでした: "Couldn't delete it from the Recycle Bin",
  一部を削除できませんでした: "Some items couldn't be deleted",
  'ごみ箱の {n} 項目（{size}）を完全に削除します。この操作は元に戻せません。': (v) =>
    `This will permanently delete the ${plural(v['n'] ?? '', 'item')} (${v['size'] ?? ''}) in the Recycle Bin. This cannot be undone.`,
  ごみ箱を空にできませんでした: "Couldn't empty the Recycle Bin",
  '試験の実行のため、ごみ箱は空にしていません': 'Test run: the Recycle Bin was not emptied',
  ごみ箱を空にしました: 'Emptied the Recycle Bin',

  // ---- what's new in 0.16.0 ----
  'ごみ箱を Bipane で開けるようになりました（ナビゲーション ウィンドウの「ごみ箱」）。すべてのドライブの項目を一覧し、元の場所に戻す・完全に削除・ごみ箱を空にするができます':
    'The Recycle Bin opens in Bipane (Recycle Bin in the navigation pane): the items of every drive, to put back, delete permanently, or empty all at once',
  'ほかのアプリから shell:RecycleBinFolder で渡されたときや、アドレス バーに「ごみ箱」と入力したときも、このページが開きます':
    'It also opens when another app hands Bipane shell:RecycleBinFolder, or when you type Recycle Bin in the address bar',

  // ---- what's new in 0.16.1 ----
  'ごみ箱のページを、ほかのフォルダーと同じ詳細表示の見た目にしました（列・選択・検索欄・ステータスバー）':
    'The Recycle Bin page now looks like any folder in Details view (its columns, selection, search box and status bar)',
  'ごみ箱の操作はコマンドバーと右クリックに移りました: ごみ箱を空にする・元の場所に戻す（何も選んでいなければすべて）':
    'Its actions are in the command bar and the right-click menu: Empty Recycle Bin, and Put Back (everything when nothing is selected)',

  // ---- what's new in 0.16.2 ----
  '更新を、いま起動している Bipane に入れるようにしました。2 か所にインストールされていると、更新が別の方に入り、起動する方が古い版のままになることがありました':
    'Updates now go into the copy of Bipane you are running. With Bipane installed in two folders, an update could go into the other one, and the copy you start stayed on its old version',

  // ---- what's new in 0.16.3 ----
  '拡張子のないファイルと、ドットで始まる名前（.env など）の種類とアイコンを、エクスプローラーと同じにしました':
    'Files without an extension, and names that start with a dot (.env and the like), now have the type and the icon Explorer gives them'
}
