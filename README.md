# Bipane

Windows 向けのデュアルペイン・タブ式ファイルエクスプローラー（Electron + TypeScript）。

## 特徴

- Windows 11 のエクスプローラーに合わせた見た目と操作（Mica、Segoe UI / 游ゴシック UI、実アイコン、Windows のアクセント色、ライト / ダーク）。キー操作もエクスプローラー準拠（文字入力で名前ジャンプ、Backspace で戻る、F5 で更新、Alt+D でアドレスバー、Ctrl+E で検索、マウスの戻る / 進むボタン、Ctrl+ホイールで表示の大きさ）
- **Bipane の機能**: コマンドパレット（`Ctrl+K`、操作・タブ・フォルダーをあいまい検索、日本語／英語どちらの名前でも）、クイックルック（`Space` で大きなプレビュー、←→ で前後）、ワークスペース（左右のタブ一式を名前付きで保存・呼び出し）、カラーラベル（7 色、右クリックで付け外し、ナビから色ごとの一覧、名前変更・移動に追従）
- 日本語／英語の UI（Windows の表示言語に追従、設定で固定も可）
- 左右 2 ペイン（1 画面に畳める）、ペインごとにタブ。Shift+F5 / F6 で反対側へコピー / 移動、`Ctrl+Shift+S` で片方の移動に反対側が追従
- タイトルバーの行にコマンドバー（新規作成・切り取り・コピー・貼り付け・名前変更・削除・並べ替え・表示）
- ナビゲーション: ホーム、ピン留め（標準フォルダー + `Ctrl+D`）、PC のツリー（ドライブ → フォルダー）、仮置き（`Ctrl+S` で集めて「移動」「コピー」で一括投入）
- ピン留めは Windows のクイック アクセスと共有（既定。設定 → 全般）: エクスプローラーのナビゲーションやファイルを開くダイアログと同じピン留めになり、並びと名前もエクスプローラーと同じ。エクスプローラー側の変更はすぐ反映。ピン留めしたフォルダーの名前を変えてもクイック アクセスの位置のまま付いていく
- 常駐（設定 → 起動とウィンドウ、既定はオフ）: × で閉じても通知領域に残り、次に開くのがすぐ。サインイン時にウィンドウを出さずに起動しておくこともできる
- ホーム画面（起動直後・新しいタブ）: クイックアクセス・ピン留め・最近のフォルダー・ドライブ・最近使ったファイル
- 右クリックは Windows 11 風のメニュー。「その他のオプションを確認」/ Shift+右クリック / Shift+F10 で Windows 本来のメニュー（7-Zip・送る・新規作成など拡張もすべて）
- 検索欄で絞り込み、`Ctrl+Shift+F` でサブフォルダを含む検索（`*` `?` 対応、結果は逐次表示）。Everything（voidtools）が動いていればそのデータベースから、なければ Windows のインデックス、どちらも無い場所はフォルダーをたどって探す。アドレスバーは Tab 補完・`%ENV%`・相対パス対応
- 表示: 詳細（名前・更新日時・種類・サイズ、作成日時・属性列、列幅ドラッグ）／一覧／中アイコン／大アイコン（Windows のサムネイル。クラウドのみのファイルはダウンロードしない）。表示方法はフォルダーごとに記憶（未設定なら画像・動画の多いフォルダーはアイコン）。空白からのドラッグで範囲選択
- プレビュー ウィンドウ（画像・動画・音声・テキスト（UTF-8 / UTF-16 / Shift_JIS）・PDF・Markdown、それ以外は Windows のサムネイル）
- ファイル操作: `Ctrl+Z` で元に戻す、`F2` / 選択済みの名前のクリックでその場の名前変更（複数選択はまとめて変更）、zip 圧縮・展開（UTF-8 名・4 GB 超にも対応。圧縮済みの画像・動画は無圧縮で格納）、7z・rar・tar.gz などの展開（同梱の 7-Zip）、`Alt+S` でフォルダーサイズ集計
- Windows との連携: `Ctrl+C/V` がエクスプローラーと共有、ドラッグ＆ドロップ（アプリ内外）、ごみ箱、「プログラムから開く」、プロパティ（複数選択はまとめて）、ターミナル起動、フォルダーのショートカットをアプリ内で開く
- フォルダ監視で自動更新。コピー／移動は進捗トースト付き、衝突時は上書き／スキップ／両方残す、失敗した項目は一覧で通知
- ウィンドウの位置・サイズを記憶、単一インスタンス（`explore-me <パス>` で既存ウィンドウに新しいタブ）
- ショートカットは `F1` で一覧。設定は `Ctrl+,` で独立したウィンドウ（Windows 11 の設定アプリの形、検索付き、変更は即時反映）: テーマ・言語・既定のファイラー化／起動時に開くもの（ホーム・前回のタブ・指定フォルダー）・起動時の画面・新しいタブの位置／隠しファイル・拡張子・行の間隔・フォルダーを先頭に・サイズと日付の表示・項目チェック ボックス／ごみ箱の確認・シングルクリックで開く・空白のダブルクリックで上へ・Backspace・文字入力の動作／機能ごとのオン・オフ／ショートカットの変更／バージョン情報と更新／フィードバック（メールアプリに下書きを開く）
- 既定のファイラー化（設定で切り替え）: デスクトップ・スタート・ほかのアプリから開いたフォルダーやドライブも Bipane で開く。ユーザー単位のレジストリだけを使い、オフやアンインストールで元に戻す
- インストーラー（`npm run dist` → `dist/Bipane-Setup-<版>.exe`、ユーザー単位・インストール先を選べる）。自動更新の仕組み入り（配信先の設定は未定）

## 既知の制限

- zip: 名前は UTF-8 で書き込む。UTF-8 の印が無い zip（エクスプローラーが作ったもの等）は、UTF-8 として読めなければシステム ロケールの OEM コードページ（日本語なら Shift_JIS、`codepages.ts`）、読めない表なら CP437 として読む。パスワード付き（ZipCrypto・WinZip AES）は自前で復号する。AES の中の方式が deflate／格納以外・PKWARE の強力な暗号化は 7-Zip へ回す（名前が化けることがある）。パスワード付きの zip は作れない
- 7z・rar など: 作れるのは 7z・tar・tar.gz だけ。7z は 1 スレッド（標準で 1 GB あたり約 4 分）。古い日本語の書庫（Shift_JIS の名前の tar・lzh・古い rar）は名前が化ける（件数を知らせる）。Windows で使えない文字を含む名前は `_` に置き換えて展開する
- クイック アクセスと共有: 並べ替えと名前の変更は Bipane からはできない（エクスプローラーで行う）。ピン留めしたフォルダーを別の場所へ移動すると、クイック アクセスの末尾に付け直す（名前の変更はシェルの名前変更を使うので位置が保たれる）。ごみ箱やライブラリのピン留めは Bipane には出さない
- Everything 連携: 実物の Everything では未確認（IPC を模した検証用のサーバーでのみ確認）
- 別ドライブへの移動で「スキップ」を選んだときの元ファイル保持は実機未確認（コードレビューのみ）
- モニター 2 台で最大化したとき、Mica の枠が隣のモニターに漏れないかは未確認（最大化中も Mica にしたのは Electron 44 から）

## 開発

```bash
npm install
npm run dev        # ホットリロード付きで起動
npm run build      # out/ にビルド
npm start          # ビルド済みを起動
npm run typecheck
npm run dist       # electron-builder で dist/ に配布フォルダを生成
```

初回のみ、`npm install` 後に Electron の実バイナリが未取得のことがあります。その場合は `npx electron --version`（または `npm run build`）を一度実行すると取得してから起動します。

## 構成

```
native/exploreme-shell/  Windows 補助プロセス（C#、Windows 標準の csc でビルド → resources/exploreme-shell.exe）
                         一覧・アイコン・サムネイル（Windows のキャッシュに無い写真は WIC で並行にデコード）・
                         シェルメニュー・プロパティ・クリップボード・ごみ箱
scripts/build-native.mjs 補助プロセスのビルド（npm run dev / build / dist の前に自動）
src/main/      メインプロセス（IPC ハンドラ）
  shellhost.ts 補助プロセスの起動・要求・異常時のフォールバック判定
  listing.ts   一覧取得（補助プロセス、失敗時は readdir + stat + attrib.exe）・ドライブ・クイックアクセス・最近使ったファイル
  rows.ts      補助プロセスの行 → 項目（パスの組み立て）、プレビュー用にフォルダーの先頭 200 件を選ぶ（fs:peek）
  fsops.ts     コピー／移動／削除／監視、キャンセル可能なジョブ登録、失敗の記録と検証（filetools.ts: 比較・空フォルダーの片付け）
  netguard.ts  ほかの PC のパスへの呼び出し（サーバーごとの同時数・期限・応答しないサーバーを休ませる）
  archive.ts   圧縮（zip は yazl、tar・tar.gz は tarwriter.ts、7z は sevenzip.ts へ）・zip の展開（yauzl。tar.exe は範囲外の名前で落ちるため使わない）
  zipcrypto.ts パスワード付き zip の復号（ZipCrypto と WinZip AES。名前は yauzl のまま読むので Shift_JIS も化けない）
  tarwriter.ts tar の書き出し（名前は PAX の見出しに UTF-8 で）
  passwords.ts 入力された書庫のパスワード（main のメモリだけ、15 分）
  sevenzip.ts  zip 以外の展開と 7z の作成（7-Zip の WebAssembly 版を sevenzip-worker.ts のスレッドで実行。出力の読み取りは sevenzip-text.ts、パスワードを試す項目の選び方は probe.ts＝ワーカーだけが使う）
  archivefs.ts / archivetree.ts 書庫をフォルダーのように開く（読み取り専用）
  dirsize.ts   フォルダーサイズ集計
  search.ts    再帰検索（Everything → Windows のインデックス → 幅優先でたどる。バッチ送信・キャンセル可）
  shellx.ts    シェル連携（プロパティ・クリップボード・ターミナル・ショートカット解決）
  quickaccess.ts Windows のクイック アクセス（補助プロセスの QuickAccess.cs で読み書き、ジャンプリストのファイルを監視）
  resident.ts  常駐（通知領域のアイコン）とサインイン時の起動（引数は loginargs.ts）
  winstate.ts  ウィンドウ位置・サイズの保存
  icons.ts     アイコン・サムネイルの取得（補助プロセス、失敗時は app.getFileIcon）
src/preload/   contextBridge で window.explore を公開
src/renderer/  UI（フレームワーク不使用の TypeScript）
  pane.ts      ペイン: タブ・パスバー（補完）・仮想リスト・列・選択（範囲選択）・その場の名前変更・キー操作・DnD・検索
  home.ts      ホーム画面（カード）
  sidebar.ts   お気に入り・クイックアクセス・最近のフォルダー・ドライブ
  sharing.ts   ピン留めとクイック アクセスの共有（変換は qapins.ts）
  tray.ts      仮置き
  preview.ts   プレビューパネル（markdown.ts で Markdown を描画）
  ops.ts       ファイル操作の進行管理（衝突ダイアログ・進捗・完了通知・失敗の報告と再試行＝opreport.ts）
  undo.ts      元に戻す／やり直す
  journal.ts   操作の履歴の保存（前のセッションの分も）。history-panel.ts がその一覧と「このフォルダーで削除した項目」
  comparemode.ts フォルダーの比較（Shift+F2）の状態。判定は src/shared/compare.ts
  quicklook.ts クイックルック（写真の選別: Delete・1〜7 のラベル。companions.ts が RAW＋JPEG などの組）
  pack-dialog.ts その他の形式で圧縮（7z・zip・tar・tar.gz、強さ、7z のパスワード）
  thumbs.ts    サムネイルの要求（画面の行から上から順に、補助プロセスへは数本ずつ）
  listfolder.ts 一覧の取得（main から行のまま届いたものを項目にする。api.fs.list を直接使わない）
  settings-dialog.ts / rename-dialog.ts（renamepattern.ts: {date}）/ dirsize.ts / dialog.ts / menu.ts / icons.ts / format.ts / state.ts
src/shared/    型定義（IPC の契約）、compare.ts（「新しい」の 2 秒と比較の判定）、rows.ts（一覧の行 → 項目。main とページの両方で使う）
design/        旧デザイン（Claude Design「新UI」）の記録。現在の見た目の基準は Windows 11 のエクスプローラー
```
