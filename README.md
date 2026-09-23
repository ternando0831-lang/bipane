# Explore Me

Windows 向けのデュアルペイン・タブ式ファイルエクスプローラー（Electron + TypeScript）。

## 特徴

- Windows 11 のエクスプローラーに合わせた見た目と操作（Mica、Segoe UI / 游ゴシック UI、実アイコン、Windows のアクセント色、ライト / ダーク）。キー操作もエクスプローラー準拠（文字入力で名前ジャンプ、Backspace で戻る、F5 で更新、Alt+D でアドレスバー、Ctrl+E で検索、マウスの戻る / 進むボタン、Ctrl+ホイールで表示の大きさ）
- 左右 2 ペイン（1 画面に畳める）、ペインごとにタブ。Shift+F5 / F6 で反対側へコピー / 移動、`Ctrl+Shift+S` で片方の移動に反対側が追従
- タイトルバーの行にコマンドバー（新規作成・切り取り・コピー・貼り付け・名前変更・削除・並べ替え・表示）
- ナビゲーション: ホーム、ピン留め（標準フォルダー + `Ctrl+D`）、PC のツリー（ドライブ → フォルダー）、仮置き（`Ctrl+S` で集めて「移動」「コピー」で一括投入）
- ホーム画面（起動直後・新しいタブ）: クイックアクセス・ピン留め・最近のフォルダー・ドライブ・最近使ったファイル
- 右クリックは Windows 11 風のメニュー。「その他のオプションを確認」/ Shift+右クリック / Shift+F10 で Windows 本来のメニュー（7-Zip・送る・新規作成など拡張もすべて）
- 検索欄で絞り込み、`Ctrl+Shift+F` でサブフォルダを含む検索（`*` `?` 対応、結果は逐次表示）。アドレスバーは Tab 補完・`%ENV%`・相対パス対応
- 表示: 詳細（名前・更新日時・種類・サイズ、作成日時・属性列、列幅ドラッグ）／一覧／中アイコン／大アイコン（Windows のサムネイル。クラウドのみのファイルはダウンロードしない）。表示方法はフォルダーごとに記憶（未設定なら画像・動画の多いフォルダーはアイコン）。空白からのドラッグで範囲選択
- プレビュー ウィンドウ（画像・動画・音声・テキスト（UTF-8 / UTF-16 / Shift_JIS）・PDF・Markdown、それ以外は Windows のサムネイル）
- ファイル操作: `Ctrl+Z` で元に戻す、`F2` / 選択済みの名前のクリックでその場の名前変更（複数選択はまとめて変更）、zip 圧縮・展開（UTF-8 名・4 GB 超にも対応。圧縮済みの画像・動画は無圧縮で格納）、`Alt+S` でフォルダーサイズ集計
- Windows との連携: `Ctrl+C/V` がエクスプローラーと共有、ドラッグ＆ドロップ（アプリ内外）、ごみ箱、「プログラムから開く」、プロパティ（複数選択はまとめて）、ターミナル起動、フォルダーのショートカットをアプリ内で開く
- フォルダ監視で自動更新。コピー／移動は進捗トースト付き、衝突時は上書き／スキップ／両方残す、失敗した項目は一覧で通知
- ウィンドウの位置・サイズを記憶、単一インスタンス（`explore-me <パス>` で既存ウィンドウに新しいタブ）
- ショートカットは `F1` で一覧、設定は `Ctrl+,`（起動時にホームだけで始めるか前回のタブを復元するか、隠しファイル、テーマ）

## 既知の制限

- zip: 名前は UTF-8 で書き込む。UTF-8 の印が無い zip（エクスプローラーが作ったもの等）は、UTF-8 として読めなければ日本語 Windows では Shift_JIS、それ以外では CP437 として読む。パスワード付きの項目は展開できない
- 別ドライブへの移動で「スキップ」を選んだときの元ファイル保持は実機未確認（コードレビューのみ）
- 最大化中は Mica が描かれない（Electron 33 の制約）。その間は Mica の既定色で塗る

## 開発

```bash
npm install
npm run dev        # ホットリロード付きで起動
npm run build      # out/ にビルド
npm start          # ビルド済みを起動
npm run typecheck
npm run dist       # electron-builder で dist/ に配布フォルダを生成
```

## 構成

```
native/exploreme-shell/  Windows 補助プロセス（C#、Windows 標準の csc でビルド → resources/exploreme-shell.exe）
                         一覧・アイコン・サムネイル・シェルメニュー・プロパティ・クリップボード・ごみ箱
scripts/build-native.mjs 補助プロセスのビルド（npm run dev / build / dist の前に自動）
src/main/      メインプロセス（IPC ハンドラ）
  shellhost.ts 補助プロセスの起動・要求・異常時のフォールバック判定
  listing.ts   一覧取得（補助プロセス、失敗時は readdir + stat + attrib.exe）・ドライブ・クイックアクセス・最近使ったファイル
  fsops.ts     コピー／移動／削除／監視、キャンセル可能なジョブ登録
  archive.ts   zip 圧縮・展開（yazl / yauzl。tar.exe は範囲外の名前で落ちるため使わない）
  dirsize.ts   フォルダーサイズ集計
  search.ts    再帰検索（幅優先・バッチ送信・キャンセル可）
  shellx.ts    シェル連携（プロパティ・クリップボード・ターミナル・ショートカット解決）
  winstate.ts  ウィンドウ位置・サイズの保存
  icons.ts     アイコン・サムネイルの取得（補助プロセス、失敗時は app.getFileIcon）
src/preload/   contextBridge で window.explore を公開
src/renderer/  UI（フレームワーク不使用の TypeScript）
  pane.ts      ペイン: タブ・パスバー（補完）・仮想リスト・列・選択（範囲選択）・その場の名前変更・キー操作・DnD・検索
  home.ts      ホーム画面（カード）
  sidebar.ts   お気に入り・クイックアクセス・最近のフォルダー・ドライブ
  tray.ts      仮置き
  preview.ts   プレビューパネル（markdown.ts で Markdown を描画）
  ops.ts       ファイル操作の進行管理（衝突ダイアログ・進捗・完了通知）
  undo.ts      元に戻す／やり直す
  settings-dialog.ts / rename-dialog.ts / dirsize.ts / thumbs.ts / dialog.ts / menu.ts / icons.ts / format.ts / state.ts
src/shared/    型定義（IPC の契約）
design/        旧デザイン（Claude Design「新UI」）の記録。現在の見た目の基準は Windows 11 のエクスプローラー
```
