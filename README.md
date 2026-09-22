# Explore Me

Windows 向けのデュアルペイン・タブ式ファイルエクスプローラー（Electron + TypeScript）。

## 特徴

- 左右2ペイン（1画面に畳める）、ペインごとにタブ。`Ctrl+Shift+S` で片方の移動に反対側が追従
- ホーム画面（起動直後・新しいタブ）: クイックアクセス・お気に入り・最近のフォルダー・ドライブ・最近使ったファイルをカードで
- サイドバー: お気に入り（`Ctrl+D` / ドロップで追加）、仮置き（`Ctrl+S` で集めて「移動」「コピー」で一括投入）、最近のフォルダー、ドライブ
- 文字を打つだけで絞り込み。`Ctrl+Shift+F` でサブフォルダを含む検索（`*` `?` 対応、結果は逐次表示）。`Ctrl+L` のパス入力は Tab 補完・`%ENV%`・相対パス対応
- 表示: 詳細（列の表示切替・幅ドラッグ、作成日時・属性列）／一覧／アイコン（Windows のサムネイル。クラウドのみのファイルはダウンロードしない）。表示方法はフォルダーごとに記憶（未設定なら画像・動画の多いフォルダーはアイコン）。空白からのドラッグで範囲選択
- プレビューパネル（画像・動画・音声・テキスト（UTF-8 / UTF-16 / Shift_JIS）・PDF・Markdown）
- ファイル操作: `Ctrl+Z` で元に戻す、`F2` でその場の名前変更（複数選択はまとめて変更）、zip 圧縮・展開（Windows 標準の tar.exe）、`Alt+S` でフォルダーサイズ集計
- Windows との連携: 実アイコン、`Ctrl+C/V` がエクスプローラーと共有、ドラッグ＆ドロップ（アプリ内外）、ごみ箱、「プログラムから開く」、プロパティ、ターミナル起動、フォルダーのショートカットをアプリ内で開く
- フォルダ監視で自動更新。コピー／移動は進捗トースト付き、衝突時は上書き／スキップ／両方残す、失敗した項目は一覧で通知
- Windows 11 風のライト／ダークテーマ（システム追従、`Ctrl+Shift+L` で切替）。ウィンドウの位置・サイズを記憶、単一インスタンス（`explore-me <パス>` で既存ウィンドウに新しいタブ）
- ショートカットは `F1` で一覧、設定は `Ctrl+,`（起動時にホームだけで始めるか前回のタブを復元するか、隠しファイル、テーマ）

## 既知の制限

- zip: 日本語名は UTF-8 で書き込む。エクスプローラーが作った CP932 名の zip は日本語 Windows では正しく展開できるが、他ロケールでは化けることがある
- 別ドライブへの移動で「スキップ」を選んだときの元ファイル保持は実機未確認（コードレビューのみ）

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
  archive.ts   zip 圧縮・展開（System32\tar.exe）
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
design/        Claude Design からエクスポートした UI 設計（見た目の正本）
```
