// English for reliability, MTP guards, archive limits, accessibility, and UX improvements.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v020: Record<string, Phrase> = {
  // ---- MTP / portable device guards & verification ----
  'ポータブル デバイスではフォルダーのサイズを計算できません': "Can't calculate folder sizes on a portable device",
  'ポータブル デバイス上では新しいファイルを直接作成できません': "Can't create a new file directly on a portable device",
  'ポータブル デバイス上ではハッシュを計算できません': "Can't calculate hashes on a portable device",
  'ポータブル デバイス上ではこの操作は使えません': 'This action is not available on a portable device',
  'ポータブル デバイスではターミナルを開けません': "Can't open a terminal on a portable device",
  'ポータブル デバイスでは Windows のメニューを表示できません': "Can't show the Windows menu on a portable device",
  'ポータブル デバイス上では書庫を作成できません': "Can't create archives on a portable device",
  'ポータブル デバイス上では書庫を展開できません': "Can't extract archives on a portable device",
  'ポータブル デバイス上では使えません': 'Not available on a portable device',
  'ポータブル デバイスのルート直下では使えません': 'Not available at the root of a portable device',
  'ポータブル デバイスのルート直下ではこの操作は使えません。ストレージを開いてから操作してください':
    'This action is not available at the device root. Open a storage folder first',
  'ポータブル デバイスのパスはコピーできません': "Can't copy paths from a portable device",
  'ポータブル デバイスでは容量の内訳は使えません': 'Storage breakdown is not available on a portable device',
  'デバイスから取り出しています…': 'Fetching from device…',
  'ポータブル デバイスのファイルは、読み取り専用の一時的なコピーで開いています。変更するときは、PC にコピーしてから開いてください':
    'Files from a portable device open as a read-only temporary copy. Copy to your PC first to edit',
  'ポータブル デバイスのストレージ自体は名前を変更できません': "Can't rename a portable device storage root",
  'ポータブル デバイスのストレージ自体は削除できません': "Can't delete a portable device storage root",
  '反対側はデバイスのルートです': 'The other pane is at the device root',
  '反対側のペインでストレージを開いてから実行してください。': 'Open a storage folder in the other pane first.',
  'ポータブル デバイス上ではクリップボードの画像・テキストをファイルとして貼り付けできません':
    "Can't paste clipboard images or text as files on a portable device",
  'ポータブル デバイスのストレージ自体は切り取りできません': "Can't cut a portable device storage root",
  'ポータブル デバイス上では圧縮できません': "Can't compress files on a portable device",
  'ポータブル デバイスへは直接展開できません。先に PC へ展開してからコピーしてください':
    "Can't extract directly to a portable device. Extract to your PC first, then copy",
  '完了（ポータブル デバイスのため検証を省略）': 'Done (verification skipped for portable device)',
  '{name} を移動しました（ポータブル デバイスのため検証を省略）': 'Moved {name} (verification skipped for portable device)',
  '{n} 個の項目を移動しました（ポータブル デバイスのため検証を省略）': (v) =>
    `Moved ${plural(v['n'] ?? '', 'item')} (verification skipped for portable device)`,
  '{name} をコピーしました（ポータブル デバイスのため検証を省略）': 'Copied {name} (verification skipped for portable device)',
  '{n} 個の項目をコピーしました（ポータブル デバイスのため検証を省略）': (v) =>
    `Copied ${plural(v['n'] ?? '', 'item')} (verification skipped for portable device)`,

  // ---- archive limits, unlock & status ----
  '項目が多すぎるため（{n} 件超）、フォルダーとしては開けません。展開してから開いてください':
    'Too many items (over {n}) to browse as a folder. Extract the archive first',
  'パスワードが必要な書庫を開いているときに使えます': 'Available when viewing a password-protected archive',
  '書庫のパスワードを入力…': 'Enter archive password…',
  '読み取り専用（書庫）': 'Read-only (archive)',

  // ---- destination picker, compare confirmation, workspaces, tray ----
  '入力したパスへ: {path}': 'Go to typed path: {path}',
  '上書きしたファイルをごみ箱に移す設定がオフのため、上書きされる古いファイルは戻せません。続けますか？':
    '"Move replaced files to Recycle Bin" is off, so older files overwritten cannot be restored. Continue?',
  'ワークスペースを元に戻しました: {name}': 'Restored workspace: {name}',
  '開き直せる前回のタブはありません': 'No previous session tabs to reopen',
  '前回のタブを開き直す': 'Reopen previous session tabs',
  '仮置き中の項目が見つかりませんでした': 'No existing items found in the staging tray',

  // ---- search stop & settings a11y ----
  '（中止）': ' (stopped)',
  '今見つかっている結果を残して検索を中止します（Esc）': 'Stop searching and keep the results found so far (Esc)',
  '検索を中止': 'Stop search',
  'フィードバックの内容': 'Feedback details',

  // ---- what's new (0.20.0) ----
  '書庫を選んだとき・開いているときにコマンドバーへ［ここに展開］が出るようになり、複数の書庫をまとめて順番に展開できるようになりました。パスワード付きの書庫は初回に自動で入力欄を開きます':
    'Selecting or browsing an archive now shows "Extract here" on the command bar, multiple selected archives can be extracted in sequence, and password-protected archives prompt automatically on first open',
  'サブフォルダー検索を途中で止めても、それまでに見つかった結果を一覧に残せるようになりました（Esc 1 回目またはステータスバーの［検索を中止］）':
    'Stopping a subfolder search now keeps the matches found so far in the list (first Esc or "Stop search" on the status bar)',
  '起動・大きなフォルダーの表示・日付や名前でのグループ化・選択移動の反応を速くし、ライトモードの文字の見やすさ、キーボード フォーカス、ハイコントラスト、狭いウィンドウでのダイアログ・設定画面・表プレビューの崩れを改善しました':
    'Faster startup, large-folder opening, grouping and selection navigation, plus improved light-mode contrast, keyboard focus, high contrast, and narrow-window layouts for dialogs, Settings and spreadsheet previews',
  'ポータブル デバイス（MTP）での上書き転送に一時退避とロールバックを追加し、大きな書庫の上限超過時の早期停止や配布版の Electron Fuses 有効化など、データ保護と安全性を強化しました':
    'Stronger data safety and security: temporary backup and rollback on portable-device (MTP) overwrites, early stop on oversized archives, and Electron Fuses enabled in packaged builds',

  // ---- 0.20.1 ----
  '詳細ビューの既定の列幅を Explorer と同じ幅に戻し、既定の 2 ペインで横スクロールが出ないようにしました。列の仕切りをダブルクリックすると内容に合わせて幅が変わります（既定に戻すのは列見出しの右クリック メニューから）':
    'Restored the Explorer-measured default column widths in Details view so the default two-pane layout no longer overflows horizontally. Double-clicking a column divider now fits the column to its contents (reset widths from the column header context menu)',
  'Ctrl+K を検索語なしで開いたとき、タブ → ピン留めと最近のフォルダー → コマンド の 3 つのまとまりで表示するようにしました。入力するとこれまでどおり全体から検索します':
    'Opening Ctrl+K with no query now shows three groups: Tabs, Pinned and recent folders, and Commands. Typing searches everything as before',
  'サイドバーのドライブは PC のツリー側にまとめて表示するようにしました（ピン留めしていたドライブも PC 側だけに表示されます）':
    'Drives in the sidebar are now grouped under PC (a pinned drive also appears only under PC)',
  '依存関係を更新しました（Electron 44.13.3、Vite 7.3.8、semver 7.8.6）':
    'Updated dependencies (Electron 44.13.3, Vite 7.3.8, semver 7.8.6)',

  // ---- 0.20.2 ----
  '更新の確認に使う YAML の読み込みライブラリ（js-yaml）を 4.3.3 に更新し、安全性を高めました':
    'Updated the YAML parser used when checking for updates (js-yaml) to 4.3.3 for security',

  // ---- 0.20.3 ----
  'Ctrl+K のパレットで、読み上げ（スクリーン リーダー）に「タブ」「ピン留めと最近のフォルダー」「コマンド」の区切りが伝わるようにしました（見た目は変わりません）':
    'The Ctrl+K palette now announces the Tabs / Pinned and recent folders / Commands groups to screen readers (no visual change)',
  '右ペインのホームに案内を追加しました。初回は「右のペインです。左と並べてフォルダーを表示できます」、左にフォルダーがあるときは「左で開いているフォルダーをここで開く」ボタンが出ます':
    'Added a guide on the right pane home: a static note on first launch, or an "Open the folder shown on the left here" button when the left pane has a folder',
  'カメラ RAW（CR2/CR3/NEF/ARW/RAF/ORF/RW2/DNG など）の一覧サムネイルとクイックルック（Space）を、埋め込みプレビューを使って数十 ms で表示するようにしました。TIFF・HEIC は従来どおりです':
    'Camera RAW thumbnails (CR2/CR3/NEF/ARW/RAF/ORF/RW2/DNG and more) and Quick Look now use the embedded preview and appear in tens of milliseconds. TIFF and HEIC are unchanged',

  // ---- 0.20.4 ----
  'RAW の一覧サムネイルで、Windows のサムネイル キャッシュへの無駄な照会と裏方のキャッシュ生成をやめ、初回表示を速くしました（9 形式で 201→148ms）':
    'RAW thumbnails now skip the wasted Windows thumbnail-cache lookup and background cache generation, speeding up first display (9 formats: 201 -> 148 ms)',
  'JPEG・PNG・WebP などの軽い形式の一覧サムネイルを、Windows キャッシュ経由より速い直接デコードに統一し、初回表示を約半分にしました（冷 JPEG 24 枚で 244→117ms）。HEIC・TIFF は従来どおりです':
    'JPEG/PNG/WebP thumbnails now decode directly instead of going through the slower Windows cache, roughly halving first display (cold 24 JPEGs: 244 -> 117 ms). HEIC and TIFF are unchanged',

  // ---- 0.20.5 ----
  'しばらく放置した後の最初のフォルダ表示が速くなりました（Windows の省電力スロットリングを解除。RAW の再表示 543→114ms、JPEG 498→99ms）':
    'The first folder view after a while is now faster: the helper opts out of Windows power throttling (RAW re-display 543 -> 114 ms, JPEG 498 -> 99 ms)',

  // ---- 0.20.6 ----
  'ごみ箱の読み込みを高速化し、削除したフォルダーも正しく表示するようにしました（削除済み項目の一覧で不要な記録を読まない）':
    'Faster recycle bin loading, and deleted folders are listed correctly again (the bin no longer opens records without a matching item)',
}
