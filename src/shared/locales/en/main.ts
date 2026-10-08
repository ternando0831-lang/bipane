// Main-process text: file-operation errors and progress notes. English follows the wording of Windows' own
// system messages ("Access is denied", "The path was not found") wherever it says the same thing.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const main: Record<string, Phrase> = {
  // describeError (listing.ts) — Node error codes
  パスが見つかりません: 'The path was not found',
  アクセスが拒否されました: 'Access is denied',
  ファイルが使用中です: 'The file is in use by another program',
  同じ名前が既に存在します: 'An item with the same name already exists',
  フォルダが空ではありません: 'The folder is not empty',
  名前または引数が正しくありません: 'The name or argument is not valid',
  フォルダではありません: 'Not a folder',
  フォルダです: 'This is a folder',
  空き容量が足りません: 'There is not enough free space',
  ドライブをまたぐ操作に失敗しました: 'The operation failed across drives',
  デバイスの準備ができていません: 'The device is not ready',
  '応答がありません（ネットワークや外付けドライブを確認してください）': 'Not responding (check the network or an external drive)',
  // netguard.ts
  '{server} から応答がありません': '{server} is not responding',
  'ごみ箱に移動できませんでした ({code})': 'Could not move to the Recycle Bin ({code})',
  // drive type labels (listing.ts)
  'リムーバブル ディスク': 'Removable disk',
  'ネットワーク ドライブ': 'Network drive',
  'CD ドライブ': 'CD drive',
  'RAM ディスク': 'RAM disk',
  'ローカル ディスク': 'Local disk',
  // fsops.ts
  一意な名前を作れませんでした: 'Could not create a unique name',
  '項目を数えています…': 'Counting items…',
  フォルダを自分自身の中にはコピーできません: 'A folder cannot be copied into itself',
  フォルダを自分自身の中には移動できません: 'A folder cannot be moved into itself',
  種類が異なる同名の項目があります: 'An item with the same name but a different type already exists',
  '{name}: シンボリック リンク／ジャンクションはコピーしません': '{name}: symbolic links / junctions are not copied',
  '検証しています: {name}': 'Verifying: {name}',
  '補助プロセスが動いていないため、ごみ箱を読めません': "Can't read the Recycle Bin: the helper process isn't running",
  'コピーしたファイルが元のファイルと一致しません（読み直して比べました）': "The copy doesn't match the original (read back and compared)",
  ドライブのルートは削除できません: 'A drive root cannot be deleted',
  開けない場所です: "This location can't be opened",
  '「{name}」は、名前の終わりが「.」か空白のため、ごみ箱に入れられません。名前を変えるか、完全に削除してください':
    "“{name}” can't go to the Recycle Bin: its name ends in a dot or a space. Rename it, or delete it permanently",
  '{n} 件を削除できませんでした\n{list}': (v) => `Could not delete ${plural(v['n'] ?? '', 'item')}\n${v['list']}`,
  // archive.ts
  '{name}: シンボリック リンク／ジャンクションは含めません': '{name}: symbolic links / junctions are not included',
  '{name}: 展開先の外を指しているため展開しません': '{name}: not extracted, it points outside the destination folder',
  展開先のフォルダー名に使えない名前です: "The folder to extract into has a name that can't be used",
  '項目が多すぎるため扱えません（{n} 項目まで）': 'Too many items to handle (up to {n})',
  'ドライブの空きが残り 1 GB を切ったため中止しました（中身が大きすぎる書庫です）':
    "Stopped: less than 1 GB was left on the drive (the archive's contents are too big)",
  '一時フォルダーのドライブに空きが足りないため開けません。ほかの場所へコピーしてから開いてください':
    "There isn't enough free space on the temporary folder's drive to open it. Copy it somewhere else first, then open it",
  '{name}: パスワード付きの項目は展開できません': '{name}: password-protected items cannot be extracted',
  '{name}: シンボリック リンクは展開しません': '{name}: symbolic links are not extracted',
  '{name}: 読んでいる間に変わったため、書庫の中のこのファイルは途中までか、読み始めたときの大きさまでです':
    '{name}: it changed while it was being read, so the archive holds it only up to the size it had when reading began',
  '{name}: 見つかりません': '{name}: not found',
  圧縮できる項目がありませんでした: 'There was nothing that could be compressed',
  '{name}: パスワードが違います': '{name}: the password is incorrect',
  パスワードが違います: 'The password is incorrect',
  'パスワードが違うか、中身が壊れています': 'The password is incorrect, or the contents are damaged',
  // archivefs.ts
  'パスワードで保護されています（名前も暗号化されています）': 'Password-protected (the names are encrypted too)',
  // sevenzip.ts
  '書庫を読んでいます…': 'Reading the archive…',
  パスワードが必要です: 'A password is needed',
  '{name}: 読み取れなかったため含めていません（{reason}）': '{name}: not included, it could not be read ({reason})',
  '書庫として開けませんでした（壊れているか、対応していない形式です）': 'Could not open it as an archive (it is damaged or in a format that is not supported)',
  書庫が壊れています: 'The archive is damaged',
  ディスクの空き容量が足りません: 'There is not enough free disk space',
  '7-Zip がエラーを返しました（{rc}）': '7-Zip reported an error ({rc})',
  '{name}: 中身が壊れています（元の書庫が壊れている可能性があります）': '{name}: its contents are damaged (the archive may be damaged)',
  対応していない形式です: 'This format is not supported',
  '{name}: Windows で使えない文字を含むため「{safe}」として展開しました': '{name}: extracted as "{safe}" (the name has characters Windows does not allow)',
  展開できる項目がありませんでした: 'There was nothing that could be extracted',
  // updater.ts
  インターネットに接続できません: 'Cannot connect to the internet',
  配信元が見つかりません: 'The download location was not found',
  公開されている版がまだありません: 'No version has been published yet',
  'ダウンロードしたファイルが壊れていました。次の確認でやり直します': 'The download was damaged; it will be tried again at the next check',
  '名前の文字コードを読み取れない項目が {n} 件あります（古い日本語の書庫など）。名前が正しく展開されていない可能性があります':
    '{n} item names are in an encoding that could not be read (an old Japanese archive, for example). Their names may not have come out right',
  // v0.10.0: Quick Access, the notification area
  フォルダーではありません: 'This is not a folder',
  'Bipane を開く': 'Open Bipane',
  '再起動して更新 ({version})': 'Restart to update ({version})',
  終了: 'Exit',
  // v0.12 (R4)
  "中身が壊れています（元の書庫が壊れている可能性があります）": "The contents are damaged (the archive itself may be damaged)",
  "{name}: 取り出せませんでした（書庫全体を展開する空き容量がありません）": "{name}: Couldn't take it out (not enough free space to extract the whole archive)",
  "この形式の画像は使えません（JPEG・PNG・WebP・GIF・BMP・AVIF）": "This kind of picture can't be used (JPEG, PNG, WebP, GIF, BMP or AVIF)",
  "ファイルを選んでください": "Choose a file",
  "画像が大きすぎます（64 MB まで）": "The picture is too large (64 MB at most)",
  " - コピー": " - Copy",
  "画像": "Pictures",
  "Bipane は通知領域で動いています。終了するには、通知領域のアイコンを右クリックして「終了」を選んでください。": "Bipane keeps running in the notification area. To quit, right-click its icon there and choose Exit.",
  "{name}: 中身が壊れているため、既にあるファイルを残しました": "{name}: Its contents are damaged, so the file already there was kept"
}
