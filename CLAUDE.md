# Explore Me — プロジェクト固有ルール

Electron 33 + electron-vite + TypeScript（レンダラーはフレームワーク不使用）。構成は `README.md`。

## 動作確認の手順

- ビルド: `npx electron-vite build`。型チェック: `npx tsc --noEmit -p tsconfig.json`
- 起動は Git Bash から `.cmd` 経由だと exit 127 で落ちる。PowerShell で `node_modules\electron\dist\electron.exe C:\dev\Explore-me` を `Start-Process` する
- 画面確認はスクリーンショット: PowerShell スクリプトは `SetProcessDPIAware` と `DwmGetWindowAttribute(9)` を使わないと 125% DPI で右側が切れる
- キー操作の自動化は `System.Windows.Forms.SendKeys`（`^l` → パス → `{ENTER}` でフォルダ移動）
- マウス操作（クリック・ダブルクリック）は `SetCursorPos` + `mouse_event` のスクリプトで実機に流す。キー操作だけで「動作確認済み」にしない（ダブルクリックが壊れていたのに気づかなかった実例あり）
- 仮想リストの行要素はパスをキーに使い回す（`rowEls`）。選択やカーソルの更新で行を作り直すと mousedown/mouseup が別要素になり click / dblclick が発火しない
- レンダラーの console.error / 未処理例外はメインの stderr に転送される（`console-message`）。起動後は必ず err ログを確認
- **キー操作の自動化で結果を読む前に、その時点のフォーカスを疑う。** ダイアログを閉じた直後・サイドバークリック後は一覧にフォーカスがない（D21/D2 で修正済みだが、テスト手順の前提として覚えておく）。SendKeys の `%{ENTER}` は届くが、Enter 単体は絞り込み欄では「一覧へ戻る」であって「開く」ではない
- ドラッグの自動化は `drag.ps1`（`mouse_event` の MOVE|ABSOLUTE で注入。`SetCursorPos` だと OLE ドラッグが追従しない）。ドロップ先は「フォルダ行」にすると 1 画面／2 画面のどちらでも成立する
- **アプリのウィンドウは `Get-Process` の `MainWindowTitle` で探さない。** ツールチップ（Chromium はタイトル無しの可視トップレベルウィンドウ）が出ていると、それが "main window" になって `NO_WINDOW` になる。`EnumWindows` で「可視かつタイトルに Explore Me を含む」ウィンドウを探す（scratchpad の `keys.ps1` `shot.ps1` `click.ps1` `drag.ps1` は対応済み）。クリック後はカーソルをタイトルバーへ退避させる
- Windows のプロパティシートは `Get-Process` の `MainWindowHandle` に出ない。存在確認は `EnumWindows` で「自プロセスの可視ウィンドウ数」を数える（`shellx.ts` の `PS_WINDOW_COUNT`）

## 設計上の約束

- vault への書き込みはしない。IPC は `src/shared/types.ts` の `ExploreApi` が契約。追加するときは types → preload → main の順で3か所そろえる
- ファイル操作は必ず `ops.ts` 経由（衝突確認・進捗トースト・エラー表示をまとめている）
- リストは仮想スクロール。表示方法（詳細 / 一覧 / アイコン）はセルのグリッドとして統一し、`pane.ts` の `CELL`（送り高さ・最小幅）と `styles.css` の `.list.mode-*` を同時に変える。行 DOM を直接保持せず `view` の index で扱う
- テーマは `styles.css` の CSS 変数だけで切り替える（`:root` = ライト、`:root[data-theme='dark']` = ダーク）。TS 側で色を直書きしない。ネイティブのキャプションボタン色は `win:setTheme` でメインに通知する
- 見た目の正本は Claude Design の「Explore Me - 新UI」（`design/` にエクスポートを置いてある）。数値はそこから取る
- `attrib` による隠し属性検出は `listDir` 内で stat と並行実行。遅延が問題になったら遅延適用に切り替える。**`attrib.exe` を直接 `execFile` する（cmd.exe を挟まない）。** cmd 経由だと `foo&calc&bar` のようなフォルダ名がコマンドとして実行される
- **外部プロセスの呼び出し方**: PowerShell は `runPowerShell()`（`listing.ts`）経由。stdout を UTF-8 に固定し、エラーレコードを exit 1 に変換している。長いパス列挙は一時ファイル経由（コマンドライン 32K 制限）。**コンソールアプリ（powershell / cmd）を `spawn` するとき `detached: true` を付けない**（コンソールを持てず 60ms で無言終了する。プロパティ画面が初期実装から開いていなかった原因）。GUI アプリ（rundll32 / wt）は付けてよい。fire-and-forget の子には必ず `.on('error')`
- **一覧の再描画は 2 段階**: `invalidateView()` = 並び・絞り込み・隠し表示・検索ヒット追加（viewCache だけ捨て、行 DOM は使い回す）／ `invalidate()` = `load`/`refresh` で中身が変わったとき（行 DOM を全破棄）。どちらも `clampIndices()` で cursor/anchor を範囲内に収める。`load` は `Tab.loadSeq` で古い応答を捨て boolean を返す
- **ドラッグ＆ドロップ**: `dragover` の `dropEffect` は `dropEffectFor(e)` で `effectAllowed` に合わせる（`startDrag` の許可は `copyLink` だけ。`move` を要求すると OS が ✖ で拒否し drop が来ない）。`dataTransfer.files` は `Array.from()` して File の配列で preload に渡す（FileList は contextBridge を越えると `{}` になる）
- **キャンセル可能な長い処理**は `fsops.registerJob(id, onCancel)` に登録し、renderer は `fs.cancel(id)` で止める（コピー／移動、今後の zip・フォルダサイズ）
- Electron の既定メニューは `Menu.setApplicationMenu(null)` で外している（Alt がメニューバーに取られ、Ctrl+R がリロードになるため）。DevTools は未パッケージ時の F12
- **ホーム画面はタブの path が仮想値 `home:`（`format.ts` の `HOME_PATH`）。** fs を呼ぶ処理（`load`・監視・貼り付け・作成・削除・ドロップ・反対側へ転送）は `isHome` / `isHomePath` でガードする。`breadcrumbs`／`baseName`／`parentOf` は対応済み。起動時の `fs.exists` チェックからも除外する
- お気に入り・最近・仮置きは `settings`（`state.ts`）が唯一の正で、サイドバー（`sidebar.ts` / `tray.ts`）とホーム画面（`home.ts`）は毎回そこから描く。変更したら `listsChanged()`（main.ts）で永続化と再描画をまとめて行う。名前変更・移動は `remapPath` で追従
- zip は `System32\tar.exe`（bsdtar）を引数配列で spawn。**作成時は `--options hdrcharset=UTF-8` を必ず付ける**（無いと日本語名が `?` になり展開で `_` に化ける）。進捗は `-v` の行数
- 列は `settings.columns`（全体設定）→ `columnTemplate()` を `:root` の `--cols` に流す。行は `dataset.sig` が違えば作り直す。名前列は `minmax(150px, 1fr)`
- 永続化は `localStorage`（`explore-me:state`）。タブのパス・アクティブペイン・分割比・1画面・プレビュー・隠し表示
- UI 文言は日本語。ショートカット追加時は `index.html` のヘルプとコンテキストメニューの表記も同時に更新する
