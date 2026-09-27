// English for the 設定 window (src/renderer/src/settings/page.ts) and the preferences it edits.
import type { Phrase } from '../../i18n'

export const settings: Record<string, Phrase> = {
  設定の検索: 'Find a setting',
  オン: 'On',
  オフ: 'Off',
  一致する設定がありません: 'No settings match',
  // 全般
  全般: 'General',
  'Windows の設定に合わせるか、ライト／ダークに固定します': 'Follow Windows, or always use light or dark',
  '変更すると、開いているウィンドウを読み込み直します（タブはそのまま）': 'The windows reload when you change it (your tabs stay)',
  '表示言語は、実行中の処理が終わってから切り替わります':'The language changes once the running operations finish',
  既定のアプリ: 'Default apps',
  'インストールした Explore Me でだけ設定できます': 'Only an installed Explore Me can do this',
  'Win+E で Explore Me を開く': 'Open Explore Me with Win+E',
  'Windows キー + E で、エクスプローラーの代わりに Explore Me が開きます（起動中なら新しいタブ）。切り替えは、サインインし直すか PC を再起動すると反映されます':
    'Windows key + E opens Explore Me instead of File Explorer (a new tab when it is running). The change takes effect once you sign in again or restart the PC',
  'Win+E で Explore Me が開くようにしました。サインインし直すか PC を再起動すると反映されます':
    'Win+E will open Explore Me. Sign in again or restart the PC for it to take effect',
  'Win+E でエクスプローラーが開くように戻しました。サインインし直すか PC を再起動すると反映されます':
    'Win+E will open File Explorer again. Sign in again or restart the PC for it to take effect',
  'Win+E の設定を変更できませんでした': "Couldn't change what Win+E opens",
  // 起動とウィンドウ
  起動とウィンドウ: 'Startup and windows',
  '参照…': 'Browse…',
  起動時に開くもの: 'On startup, open',
  'アプリを起動したときに、左右のペインに何を開くか': 'What the two panes show when the app starts',
  ホーム画面: 'Home',
  前回のタブ: 'Tabs from last time',
  指定したフォルダー: 'A specific folder',
  起動時に開くフォルダー: 'Folder to open on startup',
  '左のペインに開きます（右のペインはホーム画面）。見つからないときはホーム画面になります':
    "Opens in the left pane (the right one shows Home). If it can't be found, Home opens instead",
  起動時の画面: 'Layout on startup',
  '2 画面で始めるか 1 画面で始めるか（あとでいつでも切り替えられます）': 'Start with two panes or one (you can switch any time)',
  前回と同じ: 'Same as last time',
  '2 画面': 'Two panes',
  '1 画面': 'One pane',
  新しいタブを開く位置: 'Where new tabs open',
  '新しいタブ（＋）・中クリック・「新しいタブで開く」で開くタブ': 'Tabs opened with +, a middle click or "Open in new tab"',
  今のタブの右: 'Next to the current tab',
  いちばん右: 'At the end',
  // 一覧の見た目
  一覧の見た目: 'File list',
  隠しファイルを表示する: 'Show hidden items',
  'Windows の保護されたファイルは表示しません': 'Protected Windows files stay hidden',
  '名前の変更では、表示しない設定でも拡張子を編集できます': 'Renaming always shows the whole name, extension included',
  表示しない: 'Hide',
  行の間隔: 'Row spacing',
  詳細表示と一覧表示の行の高さ: 'Row height in the Details and List views',
  標準: 'Standard',
  詰める: 'Compact',
  フォルダーを先頭に並べる: 'Keep folders on top',
  'オフにすると、並べ替えの順にファイルと混ぜて並べます': 'When off, folders and files are sorted together',
  サイズの表示: 'File sizes',
  'サイズ列のファイルの大きさ（フォルダーの合計は常に読みやすい単位）': 'How the Size column shows files (folder totals always use readable units)',
  '読みやすい単位（2.4 MB）': 'Readable units (2.4 MB)',
  'エクスプローラーと同じ（2,458 KB）': 'Like File Explorer (2,458 KB)',
  日付の表示: 'Dates',
  '更新日時・作成日時の列とプレビュー': 'The Date modified / Date created columns and the preview',
  '日付と時刻（2026/09/23 6:09）': 'Date and time (9/23/2026 6:09 AM)',
  '今日・昨日は短く（今日 6:09）': 'Today and yesterday in short (Today 6:09 AM)',
  '今日 {time}': 'Today {time}',
  '昨日 {time}': 'Yesterday {time}',
  '項目チェック ボックス': 'Item check boxes',
  '項目にチェック ボックスを出して、マウスだけで複数の項目を選べるようにします': 'Show check boxes to pick several items with the mouse alone',
  // 操作
  操作: 'Behavior',
  ごみ箱に移動する前に確認する: 'Ask before moving to the Recycle Bin',
  '完全に削除（Shift+Delete）するときは、この設定にかかわらず確認します': 'Deleting permanently (Shift+Delete) always asks',
  上書きしたファイルをごみ箱に移す: 'Move replaced files to the Recycle Bin',
  'コピーや移動で置き換えた元のファイルを、ごみ箱から戻せるようにします（「元に戻す」でも戻ります）。USB メモリやネットワーク上のフォルダーにはごみ箱がないため対象外です':
    'A file replaced by a copy or move can come back from the Recycle Bin (Undo brings it back too). Not on USB drives or network folders: they have no Recycle Bin',
  コピーしたファイルを検証する: 'Verify copied files',
  'コピー・移動・削除などの操作を 60 日分記録し、アプリを閉じた後でも一覧から元に戻せます（Ctrl+Shift+H）。フォルダーごとに、削除してごみ箱にある項目も一覧できます。オフにすると以後は記録しません（記録した分は残り、オンに戻すと使えます。消すときはオフにする前に履歴の「履歴を消去」で）':
    'Keeps 60 days of copies, moves, deletes and more, to undo from a list even after the app was closed (Ctrl+Shift+H). Also lists, folder by folder, what was deleted and is still in the Recycle Bin. Off: nothing more is recorded (what was kept stays, for when it is on again; to remove it, use Clear history in the list before turning this off)',
  'コピーや別のドライブへの移動のあと、書き込んだファイルを読み直して元のファイルと比べます（そのぶん時間がかかります）。一致しなかったファイルは失敗として報告し、再試行できます。移動では、一致を確かめてから元のファイルを消します':
    'After a copy, or a move to another drive, each file written is read back and compared with its original (this takes longer). A file that does not match is reported as failed and can be tried again. A move removes the original only once its copy matched',
  シングルクリックで開く: 'Open items with a single click',
  'クリックでフォルダーやファイルを開きます。選ぶときは Ctrl か Shift を押しながらクリック': 'A click opens folders and files. Hold Ctrl or Shift to select instead',
  空いているところのダブルクリックで上のフォルダーへ: 'Double-click empty space to go up',
  '一覧の項目がない部分をダブルクリックすると、ひとつ上のフォルダーに移動します': 'Double-clicking an empty part of the list opens the parent folder',
  'Backspace キー': 'Backspace key',
  'エクスプローラーでは「戻る」です': 'File Explorer goes back',
  一覧で文字を入力したとき: 'Typing in the file list',
  'エクスプローラーでは、その文字で始まる項目に移動します': 'File Explorer jumps to the item starting with those letters',
  その文字で始まる項目へ移動: 'Jump to a matching name',
  絞り込み欄に入力する: 'Type into the filter box',
  'ひらがなとカタカナ、全角と半角を区別しない': 'Treat hiragana and katakana, and full-width and half-width characters, as the same',
  '絞り込み・名前への移動・コマンドパレットで、「ふぁいる」「ファイル」「ﾌｧｲﾙ」を同じものとして探します（サブフォルダーの検索では、Everything や Windows のインデックスを使わずにたどるときだけ）':
    'The filter, jumping to a name and the command palette find ＡＢＣ with abc, and ファイル with ﾌｧｲﾙ or ふぁいる (in a search through subfolders, only when it walks the folders instead of asking Everything or the Windows index)',
  // 機能
  機能: 'Features',
  '使わない機能はオフにすると、キー・メニュー・コマンドパレット・ナビゲーションから消えます。':
    'Features you turn off leave the keys, menus, command palette and navigation pane.',
  'Space で大きなプレビュー。オフにすると Space は項目の選択になります': 'A large preview on Space. When off, Space selects the item',
  コマンドパレット: 'Command palette',
  '操作・タブ・フォルダーを名前で探して実行': 'Find any command, tab or folder by name',
  カラーラベル: 'Color labels',
  '項目に色を付けて、ナビゲーションから色ごとに一覧できます': 'Color items and list them by color from the navigation pane',
  '開いているタブ一式に名前を付けて保存し、あとで丸ごと開き直せます': 'Save the open tabs under a name and reopen them together later',
  '項目を集めておき、あとでまとめて移動・コピーできます': 'Collect items, then move or copy them together',
  同期ナビゲーション: 'Synced navigation',
  '2 画面で、片方のフォルダー移動に反対側を追従させます': 'With two panes, one follows the other into folders',
  'フォルダーの中身を、占めている容量の大きい順に並べます': 'List what a folder holds by the room it takes, biggest first',
  'サブフォルダーの中のファイルも 1 つの一覧にまとめて表示します': 'Show the files of all subfolders in one list',
  'Windows のインデックスで検索': "Search with Windows' index",
  'Everything で検索': 'Search with Everything',
  'Everything（voidtools）が動いていれば、サブフォルダーの検索にそのデータベースを使います。ドライブ全体でもすぐに見つかります':
    'When Everything (voidtools) is running, searches through subfolders use its database: even a whole drive answers at once',
  'Everything {version} が動いています': 'Everything {version} is running',
  'Everything がデータベースを読み込んでいます': 'Everything is loading its database',
  'Everything が管理者として動いているため使えません（Everything のサービスを使う設定にしてください）':
    'Everything runs as administrator, so it cannot be used (set Everything to use its service)',
  'Everything が見つかりません（インストールして起動しておくと使われます）': 'Everything is not running (install and start it to use it)',
  '対象の場所はすぐに見つかり、ファイルの中身も検索できます。オフにすると毎回フォルダーをたどります':
    'Indexed places answer at once, file contents included. When off, every search walks the folders',
  サムネイル: 'Thumbnails',
  '中／大アイコンで、画像や動画の縮小版を表示します。オフにするとアイコンだけ': 'Show pictures and videos as thumbnails in the icon views. When off, icons only',
  // ショートカット
  ショートカット: 'Keyboard shortcuts',
  '変えたい操作の「変更」を押してから、新しいキーを押します（Esc でやめる）。': 'Press "Change" next to a command, then the new keys (Esc cancels).',
  すべて既定に戻す: 'Reset all',
  '変更したショートカットをすべて既定のキーに戻しますか？': 'Put every shortcut back to its default keys?',
  戻す: 'Reset',
  キーを外す: 'Remove shortcut',
  既定に戻す: 'Reset to default',
  なし: 'None',
  変更: 'Change',
  'キーを押してください…': 'Press the keys…',
  'Ctrl か Alt と組み合わせるか、F キーなどを使ってください': 'Add Ctrl or Alt, or use a key like F2',
  キーが重なっています: 'Shortcut already in use',
  '{key} は「{name}」に割り当てられています。「{target}」に付け替えますか？': '{key} is assigned to "{name}". Give it to "{target}" instead?',
  付け替える: 'Reassign',
  '{key} はアプリの「{name}」に使われています。「{target}」に割り当てると、{key} ではその操作ができなくなります。割り当てますか？':
    'The app uses {key} for "{name}". Given to "{target}", {key} will no longer do that. Assign it?',
  割り当てる: 'Assign',
  // (the keys the app handles itself, named in that question)
  次のタブ: 'Next tab',
  前のタブ: 'Previous tab',
  タブへ移動: 'Go to a tab',
  もう一方のペインへ: 'The other pane',
  左のペインへ: 'The left pane',
  右のペインへ: 'The right pane',
  アドレスバー: 'Address bar',
  取り消し: 'Cancel',
  先頭の項目へ: 'First item',
  最後の項目へ: 'Last item',
  前のページへ: 'Page up',
  次のページへ: 'Page down',
  // フィードバック
  フィードバック: 'Feedback',
  フィードバックを送る: 'Send feedback',
  '気づいた不具合や、あったら便利な機能を開発者に送れます。メールアプリに下書きが開くので、内容を確かめてから送信してください。':
    'Tell the developer about a bug or a feature you would like. A draft opens in your mail app: check it, then send it.',
  不具合の報告: 'Bug report',
  要望: 'Feature request',
  '不具合: どんな操作をしたら何が起きたか（期待していた動き）\n要望: どんなときに、何ができると便利か':
    'Bug: what you did, what happened (and what you expected)\nIdea: when it would help, and what it should do',
  'アプリと Windows のバージョンを含める（ファイル名や場所は含めません）': 'Include the app and Windows versions (no file names or locations)',
  メールを作成: 'Write email',
  アドレスをコピー: 'Copy address',
  宛先: 'To',
  言語: 'Language',
  'メールアプリで下書きを開きました。内容を確かめて送信してください': 'A draft is open in your mail app. Check it and send it',
  'メールアプリを開けませんでした。アドレスをコピーして、お使いのメールから送ってください': "Couldn't open a mail app. Copy the address and write from your own mail",
  アドレスをコピーしました: 'Address copied',
  // ライセンス
  ライセンス: 'License',
  利用規約: 'Terms of use',
  サードパーティのライセンス: 'Third-party licenses',
  '無料で使えます。再配布・改変・販売はできません。無保証です': 'Free to use. No redistribution, modification or resale. No warranty',
  // バージョン情報
  'Windows のための、タブと 2 画面のファイラー': 'A tabbed, two-pane file manager for Windows',
  'バージョン {version}': 'Version {version}',
  アプリの更新: 'App updates',
  '新しいバージョンは裏でダウンロードし、アプリを終了したときに更新します': 'New versions download in the background and install when you quit the app',
  // v0.8.0
  '写真の RAW と JPEG を組にする': "Keep a photo's RAW and JPEG together",
  'クイックルックでの写真の選別で、同じ名前の JPEG／HEIC と RAW・.xmp・.aae・Live Photo の .mov を 1 枚として表示し、削除とカラーラベルを組ごとに行います。まとめて名前を変更（連番）でも同じ名前にします。一覧ではそれぞれ表示します':
    'When culling photos in Quick Look, a JPEG / HEIC and the RAW, .xmp, .aae and Live Photo .mov of the same name show as one photo and are deleted and labelled together. Batch renaming (numbering) gives them one name too. The list still shows each file',
  // v0.9.0
  'Mac の付属ファイルを除く': 'Leave out the files a Mac adds',
  'Mac で作った書庫を展開するときや中を表示するときに、__MACOSX フォルダー・.DS_Store・「._」で始まるファイルを除き、Mac 流に分解された文字（「が」が「か」と「゛」になっているもの）の名前を元に戻します':
    'When an archive made on a Mac is extracted or shown, the __MACOSX folder, .DS_Store and files starting with "._" are left out, and names a Mac wrote with decomposed characters (an accent stored apart from its letter) are put back together',
  フォルダーの比較: 'Folder comparison',
  '2 画面で、左右のフォルダーの違い（片側だけ・新しい・古い・大きさ違い）に印を付け、違う項目だけを反対側へコピーできます（Shift+F2）':
    'In two panes, marks how the two folders differ (only on one side, newer, older, another size) and copies just what differs to the other side (Shift+F2)',
  // v0.10.0
  ピン留め: 'Pins',
  'Windows のクイック アクセスと共有する': "Share with Windows' Quick access",
  'ピン留めをエクスプローラーのクイック アクセスと同じにします（ファイルを開く・保存するダイアログにも出ます）。並びと名前はエクスプローラーと同じで、変えるときはエクスプローラーで変えます。オフにすると、そのときのピン留めを Explore Me だけのものとして残します':
    "Your pins are File Explorer's Quick access (they show in the Open and Save dialogs too), in File Explorer's order and under its names — change those in File Explorer. Turned off, the pins you have then stay as Explore Me's own",
  常駐: 'Keep running',
  閉じても通知領域に残す: 'Stay in the notification area when closed',
  '× で閉じてもバックグラウンドで待機し、次に開くのがすぐになります。終了するときは、通知領域のアイコンを右クリックして「終了」を選びます':
    'Closing the window with × leaves Explore Me waiting in the background, so it opens again at once. To exit, right-click its icon in the notification area and choose Exit',
  'Windows の設定（アプリ → スタートアップ）でオフになっているため、サインイン時には起動しません':
    "It's turned off in Windows Settings (Apps → Startup), so it won't start when you sign in",
  サインイン時の起動を変更できませんでした: "Couldn't change starting at sign-in",
  サインイン時に起動する: 'Start when I sign in',
  'Windows にサインインしたとき、ウィンドウを出さずに起動して通知領域で待機します': 'When you sign in to Windows, Explore Me starts without a window and waits in the notification area'
}
