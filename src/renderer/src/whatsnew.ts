// 更新後の新しい点: once after an update, a notice of what the new version brought — the text ships with the app (no
// network). A profile that is new is not told (everything is new to it). 設定 → バージョン情報 can switch it off, and
// shows the notes of this version any time.
import { t } from '@shared/i18n'
import { api } from './api'
import { actionToast, modal } from './dialog'

/** the version the notes were last offered for (a key of its own: the settings' object is the main window's) */
const SEEN_KEY = 'explore-me:seen-version'

interface Notes {
  /** as in package.json */
  version: string
  items: () => string[]
}

/** What each version brought, newest first. */
const NOTES: Notes[] = [
  {
    version: '0.20.6',
    items: () => [
      t('ごみ箱の読み込みを高速化し、削除したフォルダーも正しく表示するようにしました（削除済み項目の一覧で不要な記録を読まない）')
    ]
  },
  {
    version: '0.20.5',
    items: () => [
      t('しばらく放置した後の最初のフォルダ表示が速くなりました（Windows の省電力スロットリングを解除。RAW の再表示 543→114ms、JPEG 498→99ms）')
    ]
  },
  {
    version: '0.20.4',
    items: () => [
      t('RAW の一覧サムネイルで、Windows のサムネイル キャッシュへの無駄な照会と裏方のキャッシュ生成をやめ、初回表示を速くしました（9 形式で 201→148ms）'),
      t('JPEG・PNG・WebP などの軽い形式の一覧サムネイルを、Windows キャッシュ経由より速い直接デコードに統一し、初回表示を約半分にしました（冷 JPEG 24 枚で 244→117ms）。HEIC・TIFF は従来どおりです')
    ]
  },
  {
    version: '0.20.3',
    items: () => [
      t('Ctrl+K のパレットで、読み上げ（スクリーン リーダー）に「タブ」「ピン留めと最近のフォルダー」「コマンド」の区切りが伝わるようにしました（見た目は変わりません）'),
      t('右ペインのホームに案内を追加しました。初回は「右のペインです。左と並べてフォルダーを表示できます」、左にフォルダーがあるときは「左で開いているフォルダーをここで開く」ボタンが出ます'),
      t('カメラ RAW（CR2/CR3/NEF/ARW/RAF/ORF/RW2/DNG など）の一覧サムネイルとクイックルック（Space）を、埋め込みプレビューを使って数十 ms で表示するようにしました。TIFF・HEIC は従来どおりです')
    ]
  },
  {
    version: '0.20.2',
    items: () => [
      t('更新の確認に使う YAML の読み込みライブラリ（js-yaml）を 4.3.3 に更新し、安全性を高めました')
    ]
  },
  {
    version: '0.20.1',
    items: () => [
      t('詳細ビューの既定の列幅を Explorer と同じ幅に戻し、既定の 2 ペインで横スクロールが出ないようにしました。列の仕切りをダブルクリックすると内容に合わせて幅が変わります（既定に戻すのは列見出しの右クリック メニューから）'),
      t('Ctrl+K を検索語なしで開いたとき、タブ → ピン留めと最近のフォルダー → コマンド の 3 つのまとまりで表示するようにしました。入力するとこれまでどおり全体から検索します'),
      t('サイドバーのドライブは PC のツリー側にまとめて表示するようにしました（ピン留めしていたドライブも PC 側だけに表示されます）'),
      t('依存関係を更新しました（Electron 44.13.3、Vite 7.3.8、semver 7.8.6）')
    ]
  },
  {
    version: '0.20.0',
    items: () => [
      t('書庫を選んだとき・開いているときにコマンドバーへ［ここに展開］が出るようになり、複数の書庫をまとめて順番に展開できるようになりました。パスワード付きの書庫は初回に自動で入力欄を開きます'),
      t('サブフォルダー検索を途中で止めても、それまでに見つかった結果を一覧に残せるようになりました（Esc 1 回目またはステータスバーの［検索を中止］）'),
      t('起動・大きなフォルダーの表示・日付や名前でのグループ化・選択移動の反応を速くし、ライトモードの文字の見やすさ、キーボード フォーカス、ハイコントラスト、狭いウィンドウでのダイアログ・設定画面・表プレビューの崩れを改善しました'),
      t('ポータブル デバイス（MTP）での上書き転送に一時退避とロールバックを追加し、大きな書庫の上限超過時の早期停止や配布版の Electron Fuses 有効化など、データ保護と安全性を強化しました')
    ]
  },
  {
    version: '0.19.0',
    items: () => [
      t('スマートフォンや携帯音楽プレーヤー、カメラなどのポータブル デバイス（MTP / PTP）を PC に接続すると、サイドバーとホームに表示され、中身を開いてコピー・移動・削除・プレビューできるようになりました'),
      t('BitLocker でロックされたドライブやアクセスできないドライブも一覧に表示するようにし、ドライブやデバイスの抜き差しがより確実に反映されるようになりました'),
      t('補助プロセス・書庫（7-Zip）・ネットワーク共有・ごみ箱・プレビュー・まとめて名前を変更・インストーラーの潜在的な不具合を多数修正しました'),
      t('Electron 44.11.6 に更新しました（Chromium・PDFium・V8 の修正と、Node.js 24.22.3 を含みます）')
    ]
  },
  {
    version: '0.18.1',
    items: () => [
      t('ダイアログ・メニュー・コマンドパレットは、閉じるときも短くフェードします。通知が出たり消えたりするとき、ほかの通知は跳ねずになめらかに場所を空け、詰めます'),
      t('Electron 44.11.1 に更新しました（Chromium・PDFium・V8 の修正と、Node.js 24.22.2 を含みます）')
    ]
  },
  {
    version: '0.18.0',
    items: () => [
      t('ごみ箱のページでもドラッグで範囲を選べます。大アイコンなどの表示では、絵や名前の外から押してドラッグすると範囲選択になります'),
      t('フォルダーの上で Space を押すと選択になり、クイックルックはファイルだけを順に見せます'),
      t('まとめて名前を変更で名前だけを打つと、エクスプローラーと同じく「名前 (1)」「名前 (2)」…と番号が付きます'),
      t('範囲選択が一覧の終わりで止まるようにし、ペインを切り替えたときや検索欄・メニューの後のキーボードの行き先など、使い心地の細かな所を約 50 か所直しました')
    ]
  },
  {
    version: '0.17.1',
    items: () => [t('Electron 44.9.3 に更新しました（Chromium・PDFium・V8 のセキュリティの修正を含みます）')]
  },
  {
    version: '0.17.0',
    items: () => [
      t('F6 でナビゲーション ウィンドウへ移り、↑↓ と → ← と Enter で操作できます。スクリーン リーダーにも、メニューやごみ箱の行が読まれるようになりました'),
      t('同じ名前の項目があるとき、［項目ごとに選ぶ…］で上書き・残す・スキップを 1 つずつ決められます。統合するフォルダーは、中の同じ名前のファイルの数も出ます'),
      t('外へのドラッグで、落とした先が「移動」も選べるようになりました（これまではコピーとリンクだけ）。ごみ箱へ落とすと、ごみ箱に入ります'),
      t('ドライブの直下で［上へ］を押すとホームへ。Esc で切り取りを取り消し、同じ名前への名前の変更では「(2)」を提案します。固定したタブには名前の頭が出ます'),
      t('Ctrl+Z で戻した項目が選ばれます。ほか、見つけた不具合を約 120 件直しました（ネットワークの共有の一覧・書庫・元に戻す・ごみ箱など）')
    ]
  },
  {
    version: '0.16.3',
    items: () => [t('拡張子のないファイルと、ドットで始まる名前（.env など）の種類とアイコンを、エクスプローラーと同じにしました')]
  },
  {
    version: '0.16.2',
    items: () => [
      t('更新を、いま起動している Bipane に入れるようにしました。2 か所にインストールされていると、更新が別の方に入り、起動する方が古い版のままになることがありました')
    ]
  },
  {
    version: '0.16.1',
    items: () => [
      t('ごみ箱のページを、ほかのフォルダーと同じ詳細表示の見た目にしました（列・選択・検索欄・ステータスバー）'),
      t('ごみ箱の操作はコマンドバーと右クリックに移りました: ごみ箱を空にする・元の場所に戻す（何も選んでいなければすべて）')
    ]
  },
  {
    version: '0.16.0',
    items: () => [
      t('ごみ箱を Bipane で開けるようになりました（ナビゲーション ウィンドウの「ごみ箱」）。すべてのドライブの項目を一覧し、元の場所に戻す・完全に削除・ごみ箱を空にするができます'),
      t('ほかのアプリから shell:RecycleBinFolder で渡されたときや、アドレス バーに「ごみ箱」と入力したときも、このページが開きます')
    ]
  },
  {
    version: '0.15.0',
    items: () => [
      t('メニューを整理しました: 表示・並べ替え・新規作成などは › のサブメニューに。アドレス バーの補完の一覧も見えるようになりました'),
      t('クイックルック: 動画と音声はすぐ再生、I で詳細欄を畳む、2 件以上選んでいれば選んだものだけを巡ります。写真を送っても画面が空になりません'),
      t('ホームのカードを選ぶとプレビューに出て、Space でクイックルックが開きます'),
      t('列見出し・メニュー・ボタンを押した後もキーボードが一覧に残ります。絞り込んでから ↓ を押すと最初の項目へ'),
      t('設定の検索は言い換え・選択肢・キーでも見つかります。ほかの設定が要る項目は隠さず薄く表示します'),
      t('拡張子を隠しているときは、名前の変更でも拡張子を出しません。1 画面から 2 画面に戻すと、右は前のタブのままです')
    ]
  },
  {
    version: '0.14.1',
    items: () => [
      t('右端のタブを閉じると、ほかのタブが一瞬右へ跳ねていたのを直しました'),
      t('Ctrl+W でタブを閉じたとき、ほかのタブが行って戻らずに寄ります。最後の 1 枚はその場でホームに替わります')
    ]
  },
  {
    version: '0.14.0',
    items: () => [
      t('設定に「高度な設定」: タブの幅・通知の時間・履歴の日数・ネットワークの待ち時間など約 25 個の値と、設定の書き出し・読み込み'),
      t('背景の画像をウィンドウ全体に敷けます（範囲・ぼかし・枠の濃さは高度な設定で）'),
      t('特大アイコンと並べて表示、寸法と長さの列、タブの固定、よく使うフォルダーへ移動（Ctrl+G）'),
      t('画像や文章を貼り付けてファイルに、画像の回転と変換、中身が同じファイルを探す、ブロックの解除'),
      t('PDF のプレビューが表示されなかったのを直しました')
    ]
  },
  {
    version: '0.13.1',
    items: () => [
      t('セキュリティの修正: 名前がドットだけの書庫の展開、名前の終わりがドットの項目の削除、細工したファイルでプレビューが固まる不具合など'),
      t('Electron 44.6.0 に更新しました（Chromium のセキュリティの修正を含みます）')
    ]
  },
  {
    version: '0.13.0',
    items: () => [
      t('写真のサムネイルが速くなりました。Windows がまだ作っていない写真（RAW も）も並べて作り、画面の上から順に出します'),
      t('大きなフォルダーが速く開きます（10 万項目で約 3.5 倍）。プレビューのフォルダーの中身もすぐ出ます'),
      t('ホームの項目はダブルクリック（または Enter）で開きます。クリックは選ぶだけです（「シングルクリックで開く」がオンなら 1 クリックで開きます）'),
      t('背景の画像の上では、選んだ項目に画像が透けて見えます'),
      t('タブを閉じるときの動き、2 画面にした瞬間の背景、Space の押しっぱなしの不具合を修正しました')
    ]
  },
  {
    version: '0.12.0',
    items: () => [
      t('クイックルックに選別のボタン（カラーラベル・ごみ箱へ）と等倍表示（クリックか Z、ドラッグで移動）'),
      t('書庫のスマート展開: 中身が 1 つのフォルダーなら、同じ名前のフォルダーを二重に作りません'),
      t('新しいフォルダー・新しいテキスト文書は、その場で名前を入力できます'),
      t('Ctrl+D でごみ箱へ（エクスプローラーと同じ。これまでのピン留めのキーはそのまま残ります）'),
      t('同じフォルダーへのコピーは「名前 - コピー」になります'),
      t('削除の確認は、エクスプローラーの設定に合わせます'),
      t('ごみ箱のないドライブ（USB メモリ・SD カード）での削除は、完全に削除されることを先に伝えます'),
      t('ファイル操作・書庫・元に戻す・キー操作の不具合を多数修正しました')
    ]
  }
]

/** 1 when `a` is the later version, -1 when `b` is, 0 when they are the same ("0.12.0" against "0.11.2"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

/** The notes of the versions after `from` up to `to`, newest first. */
export function notesBetween(from: string, to: string): Notes[] {
  return NOTES.filter((n) => compareVersions(n.version, from) > 0 && compareVersions(n.version, to) <= 0)
}

/**
 * At startup: the first start of a newer version offers its notes (a notice, not a dialog in the way). `hadProfile`:
 * a profile from before (one saved before this notice existed counts as 0.11). Remembered at once, offered or not.
 */
export async function offerWhatsNew(hadProfile: boolean, enabled: boolean): Promise<void> {
  const version = await api.app.version().catch(() => '')
  if (!version) return
  let seen: string | null
  try {
    seen = localStorage.getItem(SEEN_KEY)
    localStorage.setItem(SEEN_KEY, version)
  } catch {
    return // (no storage: never told, rather than at every start)
  }
  const from = seen ?? (hadProfile ? '0.11.0' : null)
  if (!from || !enabled || compareVersions(version, from) <= 0) return
  const notes = notesBetween(from, version)
  if (!notes.length) return
  actionToast(t('Bipane {version} に更新しました', { version }), t('新しい点を見る'), () => void showNotes(notes))
}

/** The notes in a dialog; with none given, this version's — with the ones of its series up to it (0.14.1 had two lines
 *  of its own, and what 0.14.0 brought could no longer be read once its notice was put off) */
export async function showNotes(notes?: Notes[]): Promise<void> {
  if (!notes) {
    const version = await api.app.version().catch(() => '')
    const series = version.split('.').slice(0, 2).join('.')
    notes = NOTES.filter((n) => n.version.split('.').slice(0, 2).join('.') === series && compareVersions(n.version, version) <= 0)
    if (!notes.length) notes = NOTES.slice(0, 1)
  }
  await modal({
    title: t('新しい点'),
    wide: true,
    body: (c) => {
      for (const n of notes) {
        const head = document.createElement('div')
        head.className = 'dialog-text whatsnew-version'
        head.textContent = `Bipane ${n.version}`
        const ul = document.createElement('ul')
        ul.className = 'dialog-list whatsnew-list'
        for (const item of n.items()) {
          const li = document.createElement('li')
          li.textContent = item
          ul.append(li)
        }
        c.append(head, ul)
      }
    },
    buttons: [{ label: t('OK'), value: 'ok', primary: true }]
  })
}
