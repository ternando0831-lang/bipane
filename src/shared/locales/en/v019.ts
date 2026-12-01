// English for portable device (MTP/WPD) support, drive visibility, and reliability fixes.
import type { Phrase } from '../../i18n'
import { plural } from '../../plural'

export const v019: Record<string, Phrase> = {
  // ---- portable devices (MTP / WPD) & drives ----
  'ポータブル デバイス': 'Portable device',
  'デバイスとドライブ': 'Devices and drives',
  'BitLocker でロックされています': 'Locked with BitLocker',
  'ロック済み': 'Locked',
  'この場所では空のファイルを直接作成できません': "Can't create an empty file directly in this location",
  '補助プロセスが動いていないためデバイスを開けません': "Can't open the device because the helper process is not running",
  'この場所にはフォルダーを作成できません': "Can't create a folder in this location",
  'この項目は名前を変更できません': "Can't rename this item",
  'デバイスやストレージそのものは削除できません': "Can't delete a device or its storage root",
  '一時フォルダーの空き容量が足りません': 'Not enough free space in the temporary folder',
  '補助プロセスが動いていないため開けません': "Can't open this file because the helper process is not running",
  'サイズが大きすぎるため一時展開できません': 'Too large to extract to a temporary folder',
  '補助プロセスが動いていないためデバイスとの転送ができません': "Can't transfer files with the device because the helper process is not running",
  'デバイスの直下にはコピーできません。内部ストレージなどを開いてください': "Can't copy directly to the device root. Open a storage folder such as Internal storage first",
  'デバイスやストレージそのものはコピー・移動できません: {name}': "Can't copy or move a device or storage root: {name}",
  'コピー先の空き容量が足りません': 'Not enough free space at the destination',
  'ドライブまたはデバイスが見つからなくなったため、ホームを開きました': 'Opened Home because the drive or device is no longer available',
  'ポータブル デバイス上のファイルです。開くと一時フォルダーに取り出して開きます':
    'A file on a portable device. Opening it extracts a copy to a temporary folder first',

  // ---- mixed-drive delete & MTP undo permanent delete ----
  '一部の項目はごみ箱のないドライブ上にあるため、完全に削除されます。残りの項目はごみ箱に移動します。':
    'Some items are on a drive without a Recycle Bin and will be permanently deleted. The rest will be moved to the Recycle Bin.',
  '完全に削除しますか？': 'Permanently delete?',
  '{name} の中身ごと完全に削除しますか？この操作は元に戻せません。': 'Permanently delete {name} and everything inside it? This cannot be undone.',
  '{name} を完全に削除しますか？この操作は元に戻せません。': 'Permanently delete {name}? This cannot be undone.',
  '{name} はコピーした後に変更されています。完全に削除しますか？この操作は元に戻せません。':
    '{name} has changed since it was copied. Permanently delete it? This cannot be undone.',
  '{n} 個の項目はコピーした後に変更されています。完全に削除しますか？この操作は元に戻せません。': (v) =>
    `${plural(v['n'] ?? '', 'item')} changed since copying. Permanently delete them? This cannot be undone.`,
  '{name} をデバイスから完全に削除しますか？この操作は元に戻せません。': 'Permanently delete {name} from the device? This cannot be undone.',
  '{n} 個の項目をデバイスから完全に削除しますか？この操作は元に戻せません。': (v) =>
    `Permanently delete ${plural(v['n'] ?? '', 'item')} from the device? This cannot be undone.`
}
