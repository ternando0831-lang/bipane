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
- **キー操作の自動化で結果を読む前に、その時点のフォーカスを疑う。** ダイアログを閉じた直後・サイドバークリック後は一覧にフォーカスがない（D21/D2 で修正済みだが、テスト手順の前提として覚えておく）。SendKeys の `%{ENTER}` は届くが、Enter 単体は検索欄では「一覧へ戻る」であって「開く」ではない
- **レンダラーの状態確認と操作はデバッグポート経由が速く確実**: `--remote-debugging-port=9229` で起動し、`http://127.0.0.1:9229/json` の WebSocket に `Runtime.evaluate` を送る（scratchpad の `cdp.mjs`）。行の選択・カーソル・表示方法・タブを DOM から読める。マウスの X ボタンは `mouse_event(0x80/0x100, …, 1|2)`、Ctrl+ホイールは `keybd_event(VK_CONTROL)` + `mouse_event(0x800)`
- **実機の比較対象はエクスプローラー本体**: 同じフォルダーを `explorer.exe <path>` で開いて撮影し、画素を拾う（EnumWindows でタイトル `… - エクスプローラー` を探す）
- 設定ウィンドウは CDP の `/json` で URL に `settings.html` を含むページ（scratchpad の `cdp.mjs` は `CDP_URL=settings.html`、`shot.ps1` は `EM_TITLE` でウィンドウをタイトルの一部で選ぶ）
- ドラッグの自動化は `drag.ps1`（`mouse_event` の MOVE|ABSOLUTE で注入。`SetCursorPos` だと OLE ドラッグが追従しない）。ドロップ先は「フォルダ行」にすると 1 画面／2 画面のどちらでも成立する
- **アプリのウィンドウは `Get-Process` の `MainWindowTitle` で探さない。** ツールチップ（Chromium はタイトル無しの可視トップレベルウィンドウ）が出ていると、それが "main window" になって `NO_WINDOW` になる。`EnumWindows` で「可視かつタイトルに Explore Me を含む」ウィンドウを探す（scratchpad の `keys.ps1` `shot.ps1` `click.ps1` `drag.ps1` は対応済み）。クリック後はカーソルをタイトルバーへ退避させる
- Windows のプロパティシートは `Get-Process` の `MainWindowHandle` に出ない。存在確認は `EnumWindows` で「自プロセスの可視ウィンドウ数」を数える（`shellx.ts` の `PS_WINDOW_COUNT`）
- **ユーザーが Explore Me を使っている間は、試験用に別のインスタンスを立てる。** `--user-data-dir=<scratchpad>\profile` を付けると単一インスタンスのロック・localStorage・ウィンドウ位置が別になり、ユーザーのタブや設定を汚さない。ウィンドウはタイトルではなく**起動した PID のもの**を EnumWindows で探す（タイトルは両方 `… — Explore Me`）。ユーザーのインスタンスを止めない
- 補助プロセスの exe はユーザーのインスタンスがロックしている。開発時は環境変数 `EXPLOREME_SHELL_EXE` で別の場所にビルドした exe を使える（`shellhost.ts`、未パッケージ時のみ）。csc は PowerShell から Windows パスで呼ぶ（Git Bash の `native/*.cs` は csc が解釈できない）
- **インストール版でしか出ない不具合がある**（2026-09-23: 自動更新の読み込み失敗、配信先の自動検出、アンインストール後に残るフォルダー）。配布前は `npm run dist` → `/S` でサイレントインストール → **`--user-data-dir` を付けて起動**（付けないとユーザーの `%APPDATA%\Explore Me` を使う）→ `Uninstall Explore Me.exe /S /currentuser` まで通す。インストール先は `%LOCALAPPDATA%\Programs\Explore Me`
- **自動更新は配信先が無くても試せる**: electron-builder の設定を一時ファイルにして `publish: { provider: 'generic', url: 'http://127.0.0.1:8765/' }` と `extraMetadata.version` を変えた 2 版を作り、新しい方のフォルダーを 127.0.0.1 だけで配る（scratchpad の `feed.mjs`）。古い方を入れて起動 → 検出・ダウンロード → 終了で更新まで確かめる
- Git Bash から `\\server` のような引数を渡すと MSYS の変換で `\server` に化ける。UNC を引数で試すときは PowerShell ツールから渡す
- **Bash ツールのヒアドキュメントでは `\\` が `\` に潰れる**（`'C:\\Windows'` が `C:Windows` になった）。バックスラッシュを含む試験用 JS は Write ツールでファイルに書く

## 補助プロセス（exploreme-shell.exe）

- `native/exploreme-shell/*.cs`（C# 5）を Windows 標準の .NET Framework csc でビルドし `resources/exploreme-shell.exe` に置く（`scripts/build-native.mjs`。`npm run dev` / `build` / `dist` の前に自動、ソースが新しいときだけ）。配布時は `extraResources` で同梱。exe は git 管理外
- main の `shellhost.ts` が 1 本だけ spawn し、stdin/stdout の改行区切り JSON で要求する。一覧（FindFirstFileEx）・アイコン（システムイメージリスト）・サムネイル（IShellItemImageFactory）・シェルの右クリックメニュー・プロパティ・クリップボード・ごみ箱・ドライブ・「プログラムから開く」・元に戻した後の Mica の掛け直しを担う
- **op を足すときは C# の `Dispatch` → `shellhost.call()` → 呼び出し側で `isHostFailure(err)` なら Node 実装へフォールバック**の順。起動できない・1 分に 3 回落ちたら Node 実装に固定される。ユーザー操作を待つ op（menu / props / openWith / trash）は `timeoutMs = null`
- **アプリ起動中は exe がロックされてビルドが失敗する**（CS0016）。ビルド前にアプリを終了する（補助プロセスは stdin が閉じると自分で終わる）
- **IShellItemImageFactory のサムネイルは DIB ヘッダーが下から（biHeight > 0）と言うのに実データは上から並ぶ。** 反転させない（元画像の上端・下端の明るさで確認済み）。HBITMAP は `Image.FromHbitmap` だとアルファが落ちるので行を手でコピーする
- 補助プロセスは裏のプロセスなので、自分のウィンドウ（プロパティ・メニュー）を前面に出すのは `ShellMenu.ForceForeground`（UI スレッドで呼ぶ）。素の `SetForegroundWindow` は拒否されてアプリの裏に出る
- 名前を `shellhost.exe` にしない（Windows 自身の `C:\Windows\System32\ShellHost.exe` と紛らわしい）

## 設計上の約束

- vault への書き込みはしない。IPC は `src/shared/types.ts` の `ExploreApi` が契約。追加するときは types → preload → main の順で3か所そろえる
- **main の IPC は `ipc.handle` / `ipc.on`（`index.ts`）で登録し、`ipcMain` を直接使わない。** 送信元がアプリ自身のページ（最上位フレーム・アプリのファイル）であることを確かめてから呼ぶ。プレビューの PDF の枠などからは何も呼べない
- **レンダラーはサンドボックス有効（`sandbox: true`）。** preload で `require` できるのは `electron`（contextBridge / ipcRenderer / webUtils）だけ。Node のモジュールを preload に持ち込まない
- **プレビューに出すファイルの中身は信用しない。** Markdown のリンクは http(s) / mailto だけ外へ渡し、ローカルのファイルは一覧で選ぶだけ（実行しない。README の `[手順](setup.exe)` を 1 クリックで起動させない）。画像は同じドライブのローカルパスか data: だけ（`file://サーバー/` や UNC は Windows がそのサーバーへサインインしに行く）
- ファイル操作は必ず `ops.ts` 経由（衝突確認・進捗トースト・エラー表示をまとめている）
- リストは仮想スクロール。表示方法（詳細 / 一覧 / 中アイコン / 大アイコン）はセルのグリッドとして統一し、`pane.ts` の `CELL`（送り高さ・最小幅）と `styles.css` の `.list.mode-*` を同時に変える。行 DOM を直接保持せず `view` の index で扱う
- テーマは `styles.css` の CSS 変数だけで切り替える（`:root` = ライト、`:root[data-theme='dark']` = ダーク）。TS 側で色を直書きしない。`win:setTheme` はモード（system / light / dark）をメインへ渡し、`nativeTheme.themeSource` が Mica の色味・キャプションボタン・補助プロセスのメニューをそろえる。アクセント色は Windows の設定色（`--sys-accent`、`win:accent`）
- **Mica はダークだけ**: `backgroundMaterial: 'mica'` + 透明なページ。枠（タイトルバー行・タブ帯・アドレス行）だけ透け、ナビ・一覧・プレビューは不透明の `--surface`。ライトの Mica は白い面とほぼ見分けられない（枠 `#f2f3f9` 対 `#ffffff`）ので、ライトは常に Mica の既定色（`--mica-solid`）を塗る
- **Electron 33 は最大化するとフレームレスウィンドウの枠の設定（DWM の glass margins）を外し、元に戻しても掛け直さない。** 最大化中は真っ黒（mica / tabbed / acrylic・frame の有無・`setBackgroundMaterial` の再設定のどれでも同じ）、**元に戻した後も黒いまま**（最大化で起動した場合も同じ）。最大化中は `html.maximized` で既定色を塗り、元に戻したら main の `refreshMica()` → 補助プロセスの `mica`（`DwmExtendFrameIntoClientArea(-1)`）で掛け直す。補助プロセスが使えなければ `win:mica` → `html.no-mica` で以後ずっと塗る。最大化中に掛け直すと Mica は出るが、`maximize` イベントの後でまた外されるうえ、画面外にはみ出した枠が隣のモニターに漏れる（Electron が外している理由）ので採らない。**Mica を確かめるときは「最大化 → 元に戻す」まで撮る**
- **見た目の正本は Windows 11 のエクスプローラー**（2026-09-23 に Claude Design の「新UI」から切り替え。`design/` は旧デザインの記録）。寸法・色は実物を同じ DPI で撮影して画素を測って決める（125% で行送り 30px・選択の帯 26px・12px、ダークの選択 `#333333` / ホバー `#4D4D4D` / 選択中ホバー `#505050`）。値は vault のデザインコンセプトノートにある
- `attrib` による隠し属性検出は `listDir` 内で stat と並行実行。遅延が問題になったら遅延適用に切り替える。**`attrib.exe` を直接 `execFile` する（cmd.exe を挟まない）。** cmd 経由だと `foo&calc&bar` のようなフォルダ名がコマンドとして実行される
- **外部プロセスの呼び出し方**: Windows API で済むものは補助プロセスへ（上記）。PowerShell は補助プロセスが使えないときのフォールバックだけに残っている。PowerShell は `runPowerShell()`（`listing.ts`）経由。stdout を UTF-8 に固定し、エラーレコードを exit 1 に変換している。長いパス列挙は一時ファイル経由（コマンドライン 32K 制限）。**コンソールアプリ（powershell / cmd）を `spawn` するとき `detached: true` を付けない**（コンソールを持てず 60ms で無言終了する。プロパティ画面が初期実装から開いていなかった原因）。GUI アプリ（rundll32 / wt）は付けてよい。fire-and-forget の子には必ず `.on('error')`
- **一覧の再描画は 3 段階**: `invalidateView()` = 並び・絞り込み・隠し表示・検索ヒット追加（viewCache だけ捨て、行 DOM は使い回す）／ `invalidateChanged(prev)` = `refresh`（同じフォルダーの読み直し）で、項目が変わった行（`rowSig`）・消えた行・フォルダーの行だけ捨てる ／ `invalidate()` = フォルダーを開いたとき・タブ切替（行 DOM を全破棄）。どれも `clampIndices()` で cursor/anchor を範囲内に収める。`load` は `Tab.loadSeq` で古い応答を捨て boolean を返す
- **`refresh` で行を全部作り直さない。** 全行作り直すとサムネイルのフェードインがやり直しになってちらつく（削除のたびに全部光った）。しかも **Windows がサムネイルを作るためにファイルを読むと最終アクセス日時が変わり、`fs.watch` が発火する**（OneDrive の DNG で 1 枚作るごとに refresh が走り、スクロールするたびずっとちらついた）。キャッシュ済みのサムネイルはフェードさせない（`.thumb-img.instant`）
- サムネイルの枠 `.thumb` は grid の行と列を枠に固定する（`grid-template: minmax(0, 1fr) / minmax(0, 1fr)`）。auto の行だと画像に合わせて伸び、`max-height: 100%` が効かず 4:3・縦長の画像が名前に重なる。**確かめるときは 3:2 以外（4:3・縦長）の画像も入れる**
- **ドラッグ＆ドロップ**: `dragover` の `dropEffect` は `dropEffectFor(e)` で `effectAllowed` に合わせる（`startDrag` の許可は `copyLink` だけ。`move` を要求すると OS が ✖ で拒否し drop が来ない）。`dataTransfer.files` は `Array.from()` して File の配列で preload に渡す（FileList は contextBridge を越えると `{}` になる）
- **キャンセル可能な長い処理**は `fsops.registerJob(id, onCancel)` に登録し、renderer は `fs.cancel(id)` で止める（コピー／移動、今後の zip・フォルダサイズ）
- Electron の既定メニューは `Menu.setApplicationMenu(null)` で外している（Alt がメニューバーに取られ、Ctrl+R がリロードになるため）。DevTools は未パッケージ時の F12
- **ホーム画面はタブの path が仮想値 `home:`（`format.ts` の `HOME_PATH`）。** fs を呼ぶ処理（`load`・監視・貼り付け・作成・削除・ドロップ・反対側へ転送）は `isHome` / `isHomePath` でガードする。`breadcrumbs`／`baseName`／`parentOf` は対応済み。起動時の `fs.exists` チェックからも除外する
- お気に入り・最近・仮置きは `settings`（`state.ts`）が唯一の正で、サイドバー（`sidebar.ts` / `tray.ts`）とホーム画面（`home.ts`）は毎回そこから描く。変更したら `listsChanged()`（main.ts）で永続化と再描画をまとめて行う。名前変更・移動は `remapPath` で追従
- zip は **yazl / yauzl（プロセス内）**。`System32\tar.exe` は使わない: 名前をコマンドラインの ANSI コードページで受けるため、絵文字など範囲外の名前で**クラッシュする**（0xC0000005、2026-09-23 に再現）。作成は UTF-8 名＋ZIP64 自動、圧縮済みの形式（jpg・mp4・zip 等）は無圧縮で格納。展開は UTF-8 フラグ → UTF-8 として読めるか → 日本語環境なら Shift_JIS → CP437 の順で名前を読み、`..`・絶対パス・シンボリックリンク・パスワード付きは展開しない
- **サブフォルダーの検索は Everything → Windows のインデックス → たどる の順**（`search.ts`）。Everything は補助プロセスの `Everything.cs` が IPC（クラス `EVERYTHING_TASKBAR_NOTIFICATION` のウィンドウへ WM_COPYDATA の QUERY2、返事は UI スレッドのメッセージ専用ウィンドウに LIST2）で問い合わせる。検索文字列は `path:"<フォルダー>\" nowfn:"<語>"`（ワイルドカードありは `wfn:`）。**Everything からはパスだけ受け取り、属性・サイズ・日時は `GetFileAttributesEx`（`\\?\` 付き）で読む**（Everything が属性を索引していなくても隠し／システムの判定が正しい。消えたファイルも落ちる）。**たどる検索が入らないフォルダー（隠し〔表示中でなければ〕・隠し+システム・リンク・`SKIP_DIRS`）の中の結果は捨てる**（ごみ箱や AppData・node_modules が混ざらないように。上限は 2 倍取って捨てた後に切る）。返事を受けるウィンドウは専用スレッド（UI スレッドがシェル拡張で止まっても返事が届く）。Everything が管理者で動いていると UIPI でメッセージが届かない（`blocked` として設定に表示）。0 件・起動していない・DB 読み込み中はインデックスへ回す（索引していないフォルダーが空に見えるため）。中身も検索・フラット表示・UNC では使わない。**実物の Everything では未確認**: `native/test-tools/FakeEverything.cs`（IPC を模した検証用。`csc -target:exe -platform:x64` で単体ビルドし `FakeEverything.exe <フォルダー> [split] [slow]` で起動）で確かめただけ
- **zip 以外の書庫（7z・rar・tar.gz など、`@shared/archives` の `SEVEN_ZIP_EXTS`）は 7-Zip の WebAssembly 版（7z-wasm）で展開する**（`sevenzip.ts`）。7-Zip のコマンドは同期で main を止めるので、1 ジョブ 1 本の `worker_threads`（`sevenzip-worker.ts`、electron-vite の `?modulePath`）で動かし、書庫のフォルダーを推測できない名前（`/a<乱数>`）に、展開先を `/d` に NODEFS でマウントする。**展開先を守るのは名前の照合ではなくワーカーのファイルシステム**（`guardNodefs`）: Linux 版の 7-Zip は `\` を普通の文字として扱い名前も Windows 向けに直さないので、NODEFS の名前を受け取る操作（lookup / mknod / rename / unlink / rmdir）で `safeName`（`@shared/archives`）を通し、シンボリックリンクは作らせず、`realPath` はマウント先の外を拒否する。先に `l -slt` で一覧を取り、`..`・リンク・パスワード付きは除外リスト（`-x@`、`*` `?` を含む名前はワイルドカードになるので入れない）に入れて理由を、名前を直した項目もその旨を報告する（`runJob` がダイアログに出す）。圧縮 tar（外側が `STREAM_EXTS` で中身が `.tar` 1 つ）は外側だけ一時フォルダー（同じドライブなら `%TEMP%`）に展開して展開し直す。tar として開けなければその `.tar` をそのまま出す。**インターネットから来た書庫（`Zone.Identifier` の ZoneId 3/4）は展開したファイルにも印を付ける**（`zone.ts`、zip も。エクスプローラーと同じ。書くと更新日時が変わるので戻す）。古い文字コード（Shift_JIS の tar・lzh・rar）の名前はこの 7-Zip が UTF-8 として読んで元に戻せない（`-mcp` は効かない）ので、読めない名前の件数を報告するだけ。**中止は SharedArrayBuffer のフラグを `FS.read` / `FS.write` の差し替えで見て例外で抜ける**（`worker.terminate()` だと NODEFS が開いた実ファイルのハンドルが閉じられずロックが残る）。抜けた後に開いたままのストリームを閉じ、書きかけのファイルを消す。パスワードは入力できない（標準入力は EOF。「Enter password:」を検出して「パスワード付き」と報告）。**配布では 7-Zip は app.asar に入れず `resources\7z` に別ファイルで置く**（LGPL: 利用者が差し替えられること。LGPL 全文 `build/licenses/LGPL-2.1.txt` も同梱。利用規約の第 3 条に差し替え・解析を妨げない例外を入れてある）。7z-wasm は devDependencies
- **フォルダーの監視（`fs.watch`）はウィンドウが前面の間だけハンドルを持つ。** NTFS は配下にハンドルが開いているフォルダーの名前変更・移動を拒否する（子フォルダーを表示していると、もう片方のペインやエクスプローラーから親の名前変更ができず、USB も取り外せなかった）。裏にある間はフォルダーの更新日時を 1.5 秒ごとに見る。アプリ自身の名前変更・移動・削除は `releaseWatches(paths, fn)` の中で行う（`fsops.ts`）
- 列は `settings.columns`（全体設定）→ `columnTemplate()` を `:root` の `--cols` に流す。行は `dataset.sig` が違えば作り直す。**名前列も含めて固定幅**（エクスプローラーと同じく伸ばさない。名前 120〜900・他 40〜400 でドラッグ、境界のダブルクリックで既定）。並びは 名前・更新日時・種類・サイズ。種類は `DirListing.types`（補助プロセスの `typeNames`＝Windows の種類名）
- 永続化は `localStorage`（`explore-me:state`）。タブのパス・アクティブペイン・分割比・1画面・プレビュー・フォルダーごとの表示方法と、設定（`Prefs`、最上位に平らに置く）
- **設定は独立ウィンドウ**（`settings.html` + `src/settings/page.ts`、Ctrl+, / 歯車）。設定の正はメインウィンドウの `settings`（型・既定・検証は `prefs.ts` の `Prefs`）。設定ウィンドウは main 経由で中継する: メインが `prefs:publish` でスナップショットを渡し → 設定ウィンドウが `prefs:set` で変更を送り → メインの `applyPrefs` が反映・保存して再び publish。設定ウィンドウは localStorage を書かない。**設定を足すときは `prefs.ts`（型・`DEFAULT_PREFS`・`sanitizePrefs`）→ `page.ts` のカード → `main.ts` の `applyPrefs`（反映）→ 使う側 → `en/settings.ts` の訳**。言語を変えると両方のウィンドウが読み直す。設定ウィンドウは最大化させない（Mica が黒くなる問題を避ける）
- **機能のオン・オフは `feature(k)`**（`prefs.ts` の `FEATURE_KEYS`）。入口すべて（キー・メニュー・コマンドパレット＝`Cmd.feature`・サイドバー）で見る。サイドバーやボタンは `html.feat-off-<k>` のクラスで隠す
- **ショートカットの変更**: コマンドは `commands.ts` の `id` と既定キー（`shortcut`）。ユーザーの割り当ては `settings.keymap`（id → キー、`''` はなし）で、`main.ts` の window 捕捉フェーズの keydown が既存の処理より先に走らせる（既定キーを外したコマンドはそのキーを握りつぶす）。キーの文字列は `keys.ts` の `comboOf`。**メニュー・コマンドバーのショートカット表記は `keyLabel(id, 既定)` を通す**（変更後のキーが出る）
- **動きは控えめに**（ユーザー方針「ゴテゴテにしなくていい」）: 83〜260ms、動かすのはフェード・数 px・幅だけ。出入りするもの（新しいタブ・閉じるタブ・プレビュー・2 画面目・ホーム画面・設定のページ）にだけ付ける。**描画のたびに作り直す要素に入場アニメーションを付けない**（毎回やり直してちらつく。タブは要素をタブの ID で使い回して解決）。幅の開閉は Web Animations（`motion.ts` の `motionOk()` でアニメーション効果オフの Windows では止める。CSS 側は `prefers-reduced-motion` で全停止）。終わった後に `relayout()`
- タブはエクスプローラーと同じ幅 240px（125% で実測 300px）＋フォルダーのアイコン、入りきらないと 88px まで縮む
- **配布**: `build.publish` は配信先が決まるまで `null`（無いと electron-builder が git のリモート＝非公開リポジトリを配信先にして `app-update.yml` を作る）。electron-updater は CommonJS で `autoUpdater` が getter なので、動的 import では `mod.default.autoUpdater` から取る。アンインストーラーの後始末は `build/installer.nsh` の `customUnInstall`（既定のファイラーの登録・更新用キャッシュ・空のインストール先。更新時は何もしない）。利用規約は `build/license_ja.txt` / `license_en.txt`（BOM 付き UTF-8、インストーラーが言語で選ぶ）、同梱ライブラリのライセンスは `npm run notices` で `build/THIRD_PARTY_NOTICES.txt` を作り直す
- **フィードバック**は設定ウィンドウから、メールアプリの下書き（`mailto:`、宛先は `src/shared/app-info.ts` の `FEEDBACK_EMAIL`＝配布物で公開される）。アプリから直接は送らない（サーバー無し）。添えるのはアプリ・Windows・Electron の版と言語だけ（パスやファイル名は入れない）
- **起動時は既定で左右ともホームタブ 1 枚**（`settings.startup = 'home'`）。設定で `restore`（前回のタブ）/ `folder`（左に指定フォルダー）、起動時の画面（前回・2 画面・1 画面）を選べる。起動のたびにホームタブを「足す」実装にしない（起動ごとにタブが 1 枚ずつ増えた）
- **既定のファイラー化**は HKCU の `Directory\shell` / `Drive\shell` の既定の動詞を `ExploreMe` にする（補助プロセスの `DefaultFm.cs`。reg.exe は未設定の既定値を「(値が設定されていません)」と表示名で返すので使わない）。元の既定値は `ExploreMePrevious` に保存し、オフとアンインストール（`build/installer.nsh`、更新時は除く）で戻す。空になったキーは消す。**アプリ自身がフォルダーをエクスプローラーで開くときは `shell.openInExplorer`（explorer.exe を直接）**。`shell.open` はフォルダーの既定の動詞＝自分に戻ってくる。登録コマンドは起動時の `--user-data-dir` を引き継ぐ（検証用インスタンスで試すとき、ユーザーのプロファイルで別のアプリが立ち上がらない）。**オンにできるのはインストール版（exe の隣に `Uninstall *.exe`）と開発版だけ**: アンインストーラーの無いフォルダー版を消すと、登録が消えた exe を指したまま残り、Windows からフォルダーが一切開けなくなる。別のフォルダーへ入れ直したとき（古い方のアンインストーラーは「更新」扱いで登録を残す）に備え、インストール版は起動時に `defaultFmRepair` で「消えた exe を指す登録」を自分へ付け替える
- **表示方法はフォルダーごと**（`settings.folderViews`、小文字パス → ViewMode、上限 1000）。`navigate` が `tab.viewAuto` を立て、`load` が記憶値か中身からの推定（画像・動画が 6 割以上ならアイコン）を適用する。`setView` がそのフォルダーに記憶する
- 隠しファイルはエクスプローラーと同じ: 隠し属性だけで判定（`.git` のようなドット名は表示）、隠し + システム（保護された OS ファイル）は隠しファイル表示中も出さない
- **OneDrive のクラウドのみのファイル（`Entry.cloud === 1`）は中身を読まない。** サムネイルは Windows のキャッシュだけ（`cacheOnly`）、プレビューは「表示する（ダウンロードされます）」を押したときだけ
- **UI 文言は日本語で書き、必ず `t('日本語', { vars })`（`@shared/i18n`）を通す。** 日本語がそのままキーで、英語は `src/shared/locales/en/*.ts`（領域ごと。新機能は `features.ts`、設定ウィンドウは `settings.ts`）。文を訳した断片の連結で作らない（`{n}` などのプレースホルダーで 1 キーに）。ショートカット表記はキーの外（`t('コピー') + '  Ctrl+C'`）。`index.html` の固定文言は `data-i18n` / `data-i18n-title`。main の文言は関数の中で `t()`（言語はレンダラーから `app:setLang` で届く）。変更したら `npm run i18n` で訳の抜け・食い違い（同じ日本語で意味が違う語は別のキーにする: 「更新」→「更新日時」）を 0 にする。**`pane.ts` などで局所変数に `t` を使わない**（`const t = this.tab` が `t()` を隠す）
- 言語は起動時に `lang.ts` が決める（ほかのモジュールより先に import）。切り替えはタブを保ったまま再読み込み
- ショートカット追加時は `index.html` のヘルプ、コンテキストメニュー（`pane.ts` の `showEntryMenu` / `showBackgroundMenu`）、コマンドバー（`commandbar.ts`）、コマンドパレットの操作一覧（`commands.ts`）の表記も同時に更新する
- **Space はクイックルック**（名前ジャンプの入力から 1 秒以内は名前の一部）、Ctrl+Space が選択の切り替え（エクスプローラーと同じ）。Ctrl+K / Ctrl+Shift+P がコマンドパレット。クイックルックはプレビュー（`Preview`）をもう 1 つ大きな枠に作って描画を共有している（クラウドのみのファイルを読まない約束もそのまま効く）
- **キー操作はエクスプローラー準拠**（文字入力＝名前ジャンプ、Backspace＝戻る、F5＝更新、F4 / Alt+D＝アドレスバー、F3 / Ctrl+E＝検索、Ctrl+Shift+2/3/5/6＝表示）。独自機能は衝突しないキーへ（2 画面の転送は Shift+F5 / F6）。矢印キーの分岐は Alt 付きを除外する（Alt+↑ がカーソル移動に吸われていた）
- 右クリックは自前の Windows 11 風メニュー（`menu.ts`、上にアイコン列）。Shift+右クリック / Shift+F10 /「その他のオプションを確認」は補助プロセスの `menu`（Windows 本来のメニュー）。rename / delete / paste / newfolder / フォルダーを開く は補助プロセスが実行せずにアプリへ返し、アプリの処理（undo・その場の名前変更）で行う
