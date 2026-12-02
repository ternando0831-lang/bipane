// 設定 window (settings.html): categories on the left, setting cards on the right, a search over all of them, every
// change applied at once (no OK / Cancel). The preferences belong to the main window; this page shows its snapshots
// and sends changes (api.prefs, relayed by the main process).
// first: the UI language is fixed before any other module builds its labels
import { applyStaticText, langSetting } from '../lang'
import { getLang, resolveLang, t } from '@shared/i18n'
import type { UpdateState } from '@shared/types'
import { COPYRIGHT, FEEDBACK_EMAIL, type FeedbackKind } from '@shared/app-info'
import '../styles.css'
import './settings.css'
import { api } from '../api'
import { commandList, type Command, type CommandContext } from '../commands'
import { confirm, isDialogOpen, modal } from '../dialog'
import { prepareLeave } from '../motion'
import { showNotes } from '../whatsnew'
import { fileUrl } from '../format'
import licenseJa from '../../../../build/license_ja.txt?raw'
import licenseEn from '../../../../build/license_en.txt?raw'
import thirdParty from '../../../../build/THIRD_PARTY_NOTICES.txt?raw'
import { assignable, comboOf, sameCombo } from '../keys'
import { fold } from '@shared/textmatch'
import { DEFAULT_PREFS, FEATURE_KEYS, sanitizePatch, sanitizePrefs, type FeatureKey, type Prefs } from '../prefs'
import { clampTuning, sanitizeSkipDirs, TUNING, TUNING_KEYS, type TuningGroup, type TuningKey, type TuningSpec, type TuningUnit } from '@shared/tuning'

applyStaticText()
prepareLeave()
document.title = `${t('設定')} — Bipane`

// ---------------------------------------------------------------- window: theme, accent, Mica
let prefs: Prefs | null = null
let systemDark = matchMedia('(prefers-color-scheme: dark)').matches
function applyTheme(): void {
  const theme = prefs?.theme ?? 'system'
  document.documentElement.dataset['theme'] = theme === 'dark' || (theme === 'system' && systemDark) ? 'dark' : 'light'
}
void api.win.systemDark().then((d) => {
  systemDark = d
  applyTheme()
})
api.win.onSystemTheme((d) => {
  systemDark = d
  applyTheme()
})
const setAccent = (c: string): void => {
  if (/^#[0-9a-f]{6}$/i.test(c)) document.documentElement.style.setProperty('--sys-accent', c)
}
void api.win.accent().then(setAccent)
api.win.onAccent(setAccent)
void api.win.hasMica().then((on) => document.documentElement.classList.toggle('no-mica', !on))

// ---------------------------------------------------------------- building blocks
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}
function icon(d: string, size = 16): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 16 16')
  s.setAttribute('width', String(size))
  s.setAttribute('height', String(size))
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  s.append(p)
  return s
}

/** Send a change to the main window; the page shows it at once and the next snapshot confirms it. */
function update(patch: Partial<Prefs>): void {
  if (!prefs) return
  prefs = { ...prefs, ...patch }
  api.prefs.set(patch)
  syncAll()
}
const setFeature = (k: FeatureKey, on: boolean): void => update({ features: { ...prefs!.features, [k]: on } })

/** Controls re-read the preferences through these after every change (theirs or the main window's). */
const syncers: Array<(p: Prefs) => void> = []
function syncAll(): void {
  if (!prefs) return
  for (const s of syncers) s(prefs)
  applyTheme()
}

/** Windows 11 toggle switch with its オン / オフ text. */
function toggle(get: (p: Prefs) => boolean, set: (on: boolean) => void, disabled?: (p: Prefs) => boolean): HTMLElement {
  const wrap = el('label', 's-toggle')
  const text = el('span', 's-toggle-text')
  const input = el('input')
  input.type = 'checkbox'
  input.setAttribute('role', 'switch')
  const track = el('span', 's-toggle-track')
  wrap.append(text, input, track)
  input.addEventListener('change', () => set(input.checked))
  syncers.push((p) => {
    input.checked = get(p)
    input.disabled = disabled?.(p) ?? false
    text.textContent = input.checked ? t('オン') : t('オフ')
  })
  return wrap
}

function select<T extends string>(options: Array<[T, string]>, get: (p: Prefs) => T, set: (v: T) => void): HTMLElement {
  const s = el('select', 's-select')
  // the default one says so: after trying another, which it was could not be told
  const def = get(DEFAULT_PREFS)
  for (const [value, label] of options) {
    const o = el('option', '', value === def ? t('{label}（既定）', { label }) : label)
    o.value = value
    o.dataset['label'] = label // (what the search reads: not "既定", which every list has)
    s.append(o)
  }
  s.addEventListener('change', () => set(s.value as T))
  syncers.push((p) => (s.value = get(p)))
  return s
}

interface CardOpts {
  title: string
  desc?: string
  /** extra words the search matches */
  keywords?: string
  control?: HTMLElement
  /** usable only while this holds: dimmed with its controls off otherwise, and `whenNote` says what makes it usable —
   *  hidden, the search found its page's heading and nothing under it (「自動起動」 with 常駐 off) */
  when?: (p: Prefs) => boolean
  whenNote?: string
  /** a block under the title row (radio lists, the shortcut table) */
  body?: HTMLElement
}
let cardSeq = 0
function card(o: CardOpts): HTMLElement {
  const c = el('div', 's-card')
  const row = el('div', 's-card-row')
  const text = el('div', 's-card-text')
  const id = `s-card-${++cardSeq}`
  const title = el('div', 's-card-title', o.title)
  title.id = id + '-t'
  text.append(title)
  let desc: HTMLElement | null = null
  if (o.desc) {
    desc = el('div', 's-card-desc', o.desc)
    desc.id = id + '-d'
    text.append(desc)
  }
  row.append(text)
  if (o.control) {
    const ctl = el('div', 's-card-ctl')
    ctl.append(o.control)
    row.append(ctl)
    // the switch / list is named by its card's title and described by its text: a screen reader said only "オン,
    // switch" or nothing at all for a list (R4)
    const named = o.control.matches('input, select, button') ? o.control : o.control.querySelector<HTMLElement>('input, select')
    if (named && !named.hasAttribute('aria-label')) {
      named.setAttribute('aria-labelledby', title.id)
      if (desc) named.setAttribute('aria-describedby', desc.id)
    }
  }
  c.append(row)
  if (o.body) c.append(o.body)
  // a wide control (a folder box, three buttons) on a line of its own under the text: beside it, the description was
  // squeezed into a column of seven characters a line
  if (o.control && (o.control.classList.contains('s-folder') || (o.control.classList.contains('s-actions') && o.control.querySelectorAll('button').length >= 3)))
    c.classList.add('s-card-wide')
  // the choices and the buttons are found too (「前回のタブ」, 「すべて既定に戻す」 found nothing), under the title row as
  // well (背景の画像's 「全体を覆う」「並べる」 found nothing: R5)
  const words = [o.control, o.body].flatMap((x) =>
    x ? [...x.querySelectorAll<HTMLElement>('option, button, .s-bg-label')].map((y) => y.dataset['label'] ?? y.textContent ?? '') : []
  )
  if (o.control?.matches('button')) words.push(o.control.textContent ?? '')
  c.dataset['search'] = fold([o.title, o.desc ?? '', o.keywords ?? '', ...words].join(' '), true)
  if (o.when) {
    const note = el('div', 's-card-off-note', o.whenNote ?? '')
    text.append(note)
    syncers.push((p) => {
      const on = o.when!(p)
      c.classList.toggle('s-off', !on)
      note.hidden = on || !o.whenNote
      for (const x of c.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement>('input, select, button, textarea')) x.disabled = !on
    })
  }
  return c
}
function group(title: string): HTMLElement {
  return el('h2', 's-group', title)
}

// ---------------------------------------------------------------- sections
interface Section {
  id: string
  title: string
  icon: string
  build(into: HTMLElement): void
}

const ICONS = {
  general: 'M6.63 2.88L6.9 1.09L9.1 1.09L9.37 2.88L10.65 3.41L12.11 2.34L13.66 3.89L12.59 5.35L13.12 6.63L14.91 6.9L14.91 9.1L13.12 9.37L12.59 10.65L13.66 12.11L12.11 13.66L10.65 12.59L9.37 13.12L9.1 14.91L6.9 14.91L6.63 13.12L5.35 12.59L3.89 13.66L2.34 12.11L3.41 10.65L2.88 9.37L1.09 9.1L1.09 6.9L2.88 6.63L3.41 5.35L2.34 3.89L3.89 2.34L5.35 3.41ZM10.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0Z',
  startup: 'M1.5 3.5h13v10h-13zM1.5 6h13M4 4.75h.01M6 4.75h.01',
  list: 'M5.5 4h9M5.5 8h9M5.5 12h9M2 4h1M2 8h1M2 12h1',
  behavior: 'M4 1.5v10l2.8-2.6 1.9 4.6 1.8-.8-1.9-4.5h3.9z',
  features: 'M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z',
  keys: 'M1.5 4h13v8.5h-13zM4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 10h6',
  advanced: 'M2 4h12M2 8h12M2 12h12M10.5 2.5v3M5 6.5v3M9 10.5v3',
  about: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM8 7.5V11M8 5h.01',
  feedback: 'M2 2.5h12v8.5H7.5L4.5 14v-3H2zM5 6h6M5 8.5h4'
}

const sections: Section[] = [
  {
    id: 'general',
    title: t('全般'),
    icon: ICONS.general,
    build(into) {
      into.append(
        card({
          title: t('テーマ'),
          desc: t('Windows の設定に合わせるか、ライト／ダークに固定します'),
          keywords: 'theme dark light mode ダークモード ライトモード 外観 色',
          control: select(
            [
              ['system', t('Windows の設定に合わせる')],
              ['light', t('ライト')],
              ['dark', t('ダーク')]
            ],
            (p) => p.theme,
            (v) => update({ theme: v })
          )
        }),
        card({
          title: t('言語 / Language'),
          desc: t('変更すると、開いているウィンドウを読み込み直します（タブはそのまま）'),
          keywords: 'language 言語 english 日本語',
          control: select(
            [
              ['auto', t('Windows の表示言語に合わせる')],
              ['ja', '日本語'],
              ['en', 'English']
            ],
            (p) => p.lang,
            (v) => update({ lang: v })
          )
        }),
        group(t('既定のアプリ')),
        defaultFmCard(),
        winECard(),
        group(t('ピン留め')),
        shareCard()
      )
    }
  },
  {
    id: 'startup',
    title: t('起動とウィンドウ'),
    icon: ICONS.startup,
    build(into) {
      const folder = el('div', 's-folder')
      const input = el('input', 's-input')
      input.type = 'text'
      input.spellcheck = false
      input.placeholder = 'C:\\Users\\…'
      const browse = el('button', 's-button', t('参照…'))
      folder.append(input, browse)
      // saved as it is typed (a moment after the last key) as well: closing the window straight after typing fires
      // no change event, and the path was lost
      let timer: ReturnType<typeof setTimeout> | null = null
      const save = (): void => {
        if (timer) clearTimeout(timer)
        timer = null
        if (prefs && input.value.trim() !== prefs.startupFolder) update({ startupFolder: input.value.trim() })
      }
      input.addEventListener('input', () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(save, 500)
      })
      input.addEventListener('change', save)
      window.addEventListener('pagehide', save)
      browse.addEventListener('click', () =>
        void api.prefs.pickFolder().then((p) => {
          if (p) update({ startupFolder: p })
        })
      )
      syncers.push((p) => {
        if (document.activeElement !== input) input.value = p.startupFolder
      })
      into.append(
        card({
          title: t('起動時に開くもの'),
          desc: t('アプリを起動したときに、左右のペインに何を開くか'),
          keywords: 'startup スタートアップ 起動 復元',
          control: select(
            [
              ['home', t('ホーム画面')],
              ['restore', t('前回のタブ')],
              ['folder', t('指定したフォルダー')]
            ],
            (p) => p.startup,
            (v) => update({ startup: v })
          )
        }),
        card({
          title: t('起動時に開くフォルダー'),
          desc: t('左のペインに開きます（右のペインはホーム画面）。見つからないときはホーム画面になります'),
          control: folder,
          when: (p) => p.startup === 'folder',
          whenNote: t('「起動時に開くもの」を「指定したフォルダー」にすると使えます')
        }),
        card({
          title: t('起動時の画面'),
          desc: t('2 画面で始めるか 1 画面で始めるか（あとでいつでも切り替えられます）'),
          keywords: 'layout single dual pane ペイン 二画面 一画面',
          control: select(
            [
              ['last', t('前回と同じ')],
              ['dual', t('2 画面')],
              ['single', t('1 画面')]
            ],
            (p) => p.startupLayout,
            (v) => update({ startupLayout: v })
          )
        }),
        card({
          title: t('新しいタブを開く位置'),
          desc: t('新しいタブ（＋）・中クリック・「新しいタブで開く」で開くタブ'),
          keywords: 'tab',
          control: select(
            [
              ['next', t('今のタブの右')],
              ['end', t('いちばん右')]
            ],
            (p) => (p.newTabAtEnd ? 'end' : 'next'),
            (v) => update({ newTabAtEnd: v === 'end' })
          )
        }),
        group(t('常駐')),
        card({
          title: t('閉じても通知領域に残す'),
          desc: t(
            '× で閉じてもバックグラウンドで待機し、次に開くのがすぐになります。終了するときは、通知領域のアイコンを右クリックして「終了」を選びます。オンにすると、サインイン時に起動するかも選べます'
          ),
          keywords: 'resident tray background notification area 常駐 タスクトレイ バックグラウンド',
          control: toggle(
            (p) => p.resident,
            (on) => update({ resident: on })
          )
        }),
        loginItemCard()
      )
    }
  },
  {
    id: 'list',
    title: t('一覧の見た目'),
    icon: ICONS.list,
    build(into) {
      into.append(
        card({
          title: t('隠しファイルを表示する'),
          desc: t('Windows の保護されたファイルは表示しません'),
          keywords: 'hidden 隠し 隠しファイル',
          control: toggle(
            (p) => p.showHidden,
            (on) => update({ showHidden: on })
          )
        }),
        card({
          title: t('ファイル名拡張子'),
          desc: t('表示しないときは、名前の変更でも拡張子はそのまま残ります（エクスプローラーと同じ）。拡張子を変えるときは表示にしてください'),
          keywords: 'extension 拡張子 ファイル名拡張子',
          control: select(
            [
              ['auto', t('エクスプローラーの設定に合わせる')],
              ['show', t('常に表示する')],
              ['hide', t('表示しない')]
            ],
            (p) => p.extensions,
            (v) => update({ extensions: v })
          )
        }),
        card({
          title: t('行の間隔'),
          desc: t('詳細表示と一覧表示の行の高さ'),
          keywords: 'density compact コンパクト 行間',
          control: select(
            [
              ['normal', t('標準')],
              ['compact', t('詰める')]
            ],
            (p) => p.density,
            (v) => update({ density: v })
          )
        }),
        card({
          title: t('フォルダーを先頭に並べる'),
          desc: t('オフにすると、並べ替えの順にファイルと混ぜて並べます'),
          keywords: 'sort folders first',
          control: toggle(
            (p) => p.foldersFirst,
            (on) => update({ foldersFirst: on })
          )
        }),
        card({
          title: t('サイズの表示'),
          desc: t('サイズ列のファイルの大きさ（フォルダーの合計は常に読みやすい単位）'),
          keywords: 'size kb',
          control: select(
            [
              ['auto', t('読みやすい単位（2.4 MB）')],
              ['kb', t('エクスプローラーと同じ（2,458 KB）')]
            ],
            (p) => p.sizeFormat,
            (v) => update({ sizeFormat: v })
          )
        }),
        card({
          title: t('日付の表示'),
          desc: t('更新日時・作成日時の列とプレビュー'),
          keywords: 'date time',
          control: select(
            [
              ['full', t('日付と時刻（2026/09/23 6:09）')],
              ['relative', t('今日・昨日は短く（今日 6:09）')]
            ],
            (p) => p.dateFormat,
            (v) => update({ dateFormat: v })
          )
        }),
        card({
          title: t('項目チェック ボックス'),
          desc: t('項目にチェック ボックスを出して、マウスだけで複数の項目を選べるようにします'),
          keywords: 'checkbox select チェックボックス',
          control: toggle(
            (p) => p.checkboxes,
            (on) => update({ checkboxes: on })
          )
        }),
        backgroundCard()
      )
    }
  },
  {
    id: 'behavior',
    title: t('操作'),
    icon: ICONS.behavior,
    build(into) {
      // (in groups, as 全般 and 起動とウィンドウ are: eleven cards in one column read as one list)
      into.append(
        group(t('削除とコピー')),
        card({
          title: t('ごみ箱に移動する前に確認する'),
          desc: t(
            '「エクスプローラーに合わせる」は、ごみ箱のプロパティの「削除の確認メッセージを表示する」に従います（Windows の既定は確認しません。消した後は「元に戻す」と Ctrl+Z で戻せます）。完全に削除（Shift+Delete）するときは、この設定にかかわらず確認します'
          ),
          keywords: 'delete recycle confirm explorer 削除 ゴミ箱',
          control: select<Prefs['confirmTrash']>(
            [
              ['explorer', t('エクスプローラーに合わせる')],
              ['always', t('確認する')],
              ['never', t('確認しない')]
            ],
            (p) => p.confirmTrash,
            (v) => update({ confirmTrash: v })
          )
        }),
        card({
          title: t('上書きしたファイルをごみ箱に移す'),
          desc: t('コピーや移動で置き換えた元のファイルを、ごみ箱から戻せるようにします（「元に戻す」でも戻ります）。USB メモリやネットワーク上のフォルダーにはごみ箱がないため対象外です'),
          keywords: 'overwrite replace recycle bin undo',
          control: toggle(
            (p) => p.binReplaced,
            (on) => update({ binReplaced: on })
          )
        }),
        card({
          title: t('コピーしたファイルを検証する'),
          desc: t('コピーや別のドライブへの移動のあと、書き込んだファイルを読み直して元のファイルと比べます（そのぶん時間がかかります）。一致しなかったファイルは失敗として報告し、再試行できます。移動では、一致を確かめてから元のファイルを消します'),
          keywords: 'verify copy check compare integrity',
          control: toggle(
            (p) => p.verifyCopies,
            (on) => update({ verifyCopies: on })
          )
        }),
        group(t('写真と書庫')),
        card({
          title: t('写真の RAW と JPEG を組にする'),
          desc: t(
            'クイックルックでの写真の選別で、同じ名前の JPEG／HEIC と RAW・.xmp・.aae・Live Photo の .mov を 1 枚として表示し、削除とカラーラベルを組ごとに行います。まとめて名前を変更（連番）でも同じ名前にします。一覧ではそれぞれ表示します'
          ),
          keywords: 'raw jpeg heic pair photo cull quick look live photo',
          control: toggle(
            (p) => p.rawPairs,
            (on) => update({ rawPairs: on })
          )
        }),
        card({
          title: t('Mac の付属ファイルを除く'),
          desc: t(
            'Mac で作った書庫を展開するときや中を表示するときに、__MACOSX フォルダー・.DS_Store・「._」で始まるファイルを除き、Mac 流に分解された文字（「が」が「か」と「゛」になっているもの）の名前を元に戻します'
          ),
          keywords: 'mac macos zip __macosx ds_store nfd nfc archive extract',
          control: toggle(
            (p) => p.macZipCleanup,
            (on) => update({ macZipCleanup: on })
          )
        }),
        card({
          title: t('書庫のスマート展開'),
          desc: t(
            '書庫の中身が 1 つのフォルダー（または 1 つのファイル）だけなら、書庫と同じ名前のフォルダーを作らずに、そのまま展開します（photos.zip が「photos」の中の「photos」にならない）。同じ名前の項目が既にあるときは、これまでどおりフォルダーの中に展開します'
          ),
          keywords: 'smart extract unzip archive folder double nested',
          control: toggle(
            (p) => p.smartExtract,
            (on) => update({ smartExtract: on })
          )
        }),
        group(t('マウスとキーボード')),
        card({
          title: t('シングルクリックで開く'),
          desc: t('クリックでフォルダーやファイルを開きます。選ぶときは Ctrl か Shift を押しながらクリック'),
          keywords: 'single click open',
          control: toggle(
            (p) => p.singleClick,
            (on) => update({ singleClick: on })
          )
        }),
        card({
          title: t('空いているところのダブルクリックで上のフォルダーへ'),
          desc: t('一覧の項目がない部分をダブルクリックすると、ひとつ上のフォルダーに移動します'),
          keywords: 'double click up parent',
          control: toggle(
            (p) => p.dblClickUp,
            (on) => update({ dblClickUp: on })
          )
        }),
        card({
          title: t('Backspace キー'),
          desc: t('エクスプローラーでは「戻る」です'),
          keywords: 'backspace back up',
          control: select(
            [
              ['back', t('戻る')],
              ['up', t('上のフォルダーへ')]
            ],
            (p) => (p.backspaceUp ? 'up' : 'back'),
            (v) => update({ backspaceUp: v === 'up' })
          )
        }),
        card({
          title: t('一覧で文字を入力したとき'),
          desc: t('エクスプローラーでは、その文字で始まる項目に移動します'),
          keywords: 'type ahead filter',
          control: select(
            [
              ['jump', t('その文字で始まる項目へ移動')],
              ['filter', t('絞り込み欄に入力する')]
            ],
            (p) => (p.typeToFilter ? 'filter' : 'jump'),
            (v) => update({ typeToFilter: v === 'filter' })
          )
        }),
        card({
          title: t('ひらがなとカタカナ、全角と半角を区別しない'),
          desc: t('絞り込み・名前への移動・コマンドパレットで、「ふぁいる」「ファイル」「ﾌｧｲﾙ」を同じものとして探します（サブフォルダーの検索では、Everything や Windows のインデックスを使わずにたどるときだけ）'),
          keywords: 'kana katakana hiragana width full half search filter',
          control: toggle(
            (p) => p.foldKana,
            (on) => update({ foldKana: on })
          )
        })
      )
    }
  },
  {
    id: 'features',
    title: t('機能'),
    icon: ICONS.features,
    build(into) {
      into.append(el('p', 's-lead', t('使わない機能はオフにすると、キー・メニュー・コマンドパレット・ナビゲーションから消えます。')))
      // the key in the text is the user's own (ショートカット, further down, can move it — or take it off)
      const keyNote = (p: Prefs | null, id: string, def: string): string => {
        const k = p && id in p.keymap ? p.keymap[id] : def
        return k ? t('（{key}）', { key: k }) : ''
      }
      const historyDesc = (p: Prefs | null): string =>
        t(
          'コピー・移動・削除などの操作を {days} 日分記録し、アプリを閉じた後でも一覧から元に戻せます{key}。フォルダーごとに、削除してごみ箱にある項目も一覧できます。オフにすると以後は記録しません（記録した分は残り、オンに戻すと使えます。消すときはオフにする前に履歴の「履歴を消去」で）',
          { key: keyNote(p, 'history', 'Ctrl+Shift+H'), days: p?.tuning.historyDays ?? TUNING.historyDays.def }
        )
      const compareDesc = (p: Prefs | null): string =>
        t('2 画面で、左右のフォルダーの違い（片側だけ・新しい・古い・大きさ違い）に印を付け、違う項目だけを反対側へコピーできます{key}', {
          key: keyNote(p, 'compare', 'Shift+F2')
        })
      const keyed: Partial<Record<FeatureKey, (p: Prefs | null) => string>> = { history: historyDesc, compare: compareDesc }
      const FEATURES: Record<FeatureKey, [string, string]> = {
        quickLook: [t('クイックルック'), t('Space でファイルの大きなプレビュー（フォルダーでは選択）。オフにすると Space は項目の選択になります')],
        palette: [t('コマンドパレット'), t('操作・タブ・フォルダーを名前で探して実行（よく使うフォルダーへ移動 Ctrl+G も含みます）')],
        labels: [t('カラーラベル'), t('項目に色を付けて、ナビゲーションから色ごとに一覧できます')],
        workspaces: [t('ワークスペース'), t('開いているタブ一式に名前を付けて保存し、あとで丸ごと開き直せます')],
        tray: [t('仮置き'), t('項目を集めておき、あとでまとめて移動・コピーできます')],
        syncNav: [t('同期ナビゲーション'), t('2 画面で、片方のフォルダー移動に反対側を追従させます')],
        usage: [t('容量の内訳'), t('フォルダーの中身を、占めている容量の大きい順に並べます')],
        flat: [t('フラット表示'), t('サブフォルダーの中のファイルも 1 つの一覧にまとめて表示します')],
        everything: [
          t('Everything で検索'),
          t('Everything（voidtools）が動いていれば、サブフォルダーの検索にそのデータベースを使います。ドライブ全体でもすぐに見つかります')
        ],
        indexSearch: [t('Windows のインデックスで検索'), t('対象の場所はすぐに見つかり、ファイルの中身も検索できます。オフにすると毎回フォルダーをたどります')],
        thumbnails: [
          t('サムネイル'),
          t('アイコン表示（中・大・特大）と並べて表示で、画像や動画の縮小版と、フォルダーの中身の絵を表示します。オフにするとアイコンだけ')
        ],
        history: [t('操作の履歴'), historyDesc(prefs)],
        compare: [t('フォルダーの比較'), compareDesc(prefs)]
      }
      for (const k of FEATURE_KEYS) {
        const [title, desc] = FEATURES[k]
        const c = card({ title, desc, keywords: k, control: toggle((p) => p.features[k] !== false, (on) => setFeature(k, on)) })
        if (k === 'everything') c.querySelector('.s-card-text')!.append(everythingNote())
        const live = keyed[k]
        if (live)
          syncers.push((p) => {
            const d = c.querySelector('.s-card-desc')
            if (d) d.textContent = live(p)
          })
        into.append(c)
      }
    }
  },
  {
    id: 'keys',
    title: t('ショートカット'),
    icon: ICONS.keys,
    build: buildShortcuts
  },
  {
    id: 'advanced',
    title: t('高度な設定'),
    icon: ICONS.advanced,
    build: buildAdvanced
  },
  {
    id: 'about',
    title: t('バージョン情報'),
    icon: ICONS.about,
    build: buildAbout
  },
  {
    id: 'feedback',
    title: t('フィードバック'),
    icon: ICONS.feedback,
    build: buildFeedback
  }
]

// ---------------------------------------------------------------- 高度な設定
/** The unit after a number box (`n`: the value — one of them is "1 item", not "1 items") */
function unitLabel(u: TuningUnit, n?: number): string {
  const s = {
    ms: t('ミリ秒'),
    s: t('秒'),
    px: 'px',
    '%': '%',
    items: t('件'),
    photos: t('枚'),
    days: t('日'),
    times: t('回'),
    KB: 'KB',
    min: t('分'),
    jobs: t('個')
  }[u]
  // (English counts: the words above end in "s" there; Japanese has no plural)
  return n === 1 && getLang() === 'en' && ['items', 'photos', 'days', 'times'].includes(u) ? s.replace(/s$/, '') : s
}

/** What each number is, in words (@shared/tuning has the numbers) */
function tuningText(k: TuningKey): [string, string] {
  switch (k) {
    case 'tabMax':
      return [t('タブの幅'), t('ゆとりがあるときのタブの幅です（既定はエクスプローラーと同じ）')]
    case 'tabMin':
      return [t('タブの最小の幅'), t('タブが増えたとき、ここまで縮みます。その先はタブの並びがスクロールします（タブの幅より大きくはできません）')]
    case 'driveWarn':
      return [t('ドライブの残りが少ない印'), t('使用量がこの割合を超えたドライブの棒を赤くします')]
    case 'typeAheadMs':
      return [t('文字を打って項目へ移動するときの区切り'), t('一覧で文字を打って項目へ移動するとき、この時間を空けると新しい名前の入力になります')]
    case 'renameClickMs':
      return [t('クリックで名前の変更に入るまで'), t('選んである項目の名前をもう一度クリックしてから、名前の変更になるまでの時間')]
    case 'dragHoverMs':
      return [t('ドラッグ中に開くまでの時間'), t('項目をドラッグしたまま、タブ・フォルダー・ナビゲーションの上でこの時間待つと開きます')]
    case 'undoToastS':
      return [t('「元に戻す」の通知を出しておく時間'), t('削除・移動・コピーの直後に出る［元に戻す］の通知')]
    case 'doneToastS':
      return [t('完了の通知を出しておく時間'), t('コピーの完了や「パスをコピーしました」などの短い通知')]
    case 'recentMax':
      return [t('最近のフォルダーの数'), t('ホームと移動先の候補に出す、最近開いたフォルダー')]
    case 'historyDays':
      return [t('操作の履歴を残す日数'), t('これより古い操作は履歴から消えます（1,000 件を超えた分も古い順に消えます）')]
    case 'undoMax':
      return [t('Ctrl+Z で戻せる回数'), t('アプリを起動してから、続けて元に戻せる操作の数')]
    case 'closedTabsMax':
      return [t('閉じたタブを覚える数'), t('Ctrl+Shift+T で開き直せるタブの数（ペインごと）')]
    case 'searchMax':
      return [t('検索結果の上限'), t('サブフォルダーの検索で、これ以上は見つけても出しません')]
    case 'liveSearchMs':
      return [t('入力しながら検索の待ち'), t('打ち終えてから検索を始めるまでの時間（Everything かインデックスが使える場所）')]
    case 'textPreviewKB':
      return [t('テキストのプレビューで読む量'), t('ファイルの先頭からこの大きさまでを表示します')]
    case 'qlPrefetch':
      return [t('クイックルックの先読み'), t('前後この数の写真をあらかじめ読み込んでおきます（0 で読みません）')]
    case 'thumbWorkers':
      return [t('サムネイルを同時に作る数'), t('写真のサムネイルをいくつ同時に作るか。自動は CPU の半分（3〜6）。次の起動から反映します')]
    case 'dirSizeJobs':
      return [t('大きさを同時に数えるフォルダーの数'), t('容量の内訳などで、いくつのフォルダーの大きさを同時に数えるか')]
    case 'netListS':
      return [t('一覧の応答を待つ時間'), t('ネットワーク上のフォルダーの一覧を待つ時間。過ぎると「応答がありません」になります')]
    case 'netItemS':
      return [t('項目 1 つの確認の応答を待つ時間'), t('ネットワーク上の項目 1 つについての確認（あるかどうか・大きさなど）を待つ時間')]
    case 'netDownS':
      return [t('応答しないサーバーを休ませる時間'), t('応答しなかったサーバーへは、この時間だけ問い合わせを止めます')]
    case 'pollS':
      return [t('ウィンドウが後ろにある間に変更を確かめる間隔'), t('ウィンドウが前面にない間、開いているフォルダーの変更をこの間隔で確かめます（ネットワーク上に限りません）')]
    case 'mtimeSlackS':
      return [
        t('同じ時刻とみなす差'),
        t('フォルダーの比較と「新しい方だけ上書き」で、更新日時の差がこれ以内なら同じとみなします（FAT・USB メモリは 2 秒単位）')
      ]
    case 'passwordMin':
      return [t('書庫のパスワードを覚えておく時間'), t('入力したパスワードは、使わないままこの時間が過ぎるとメモリから消えます（最大 15 分）')]
  }
}

/** the numbers that serve a feature (設定 → 機能) only: usable while one of these is on */
const TUNING_FEATURE: Partial<Record<TuningKey, FeatureKey[]>> = {
  qlPrefetch: ['quickLook'],
  historyDays: ['history'],
  thumbWorkers: ['thumbnails'],
  liveSearchMs: ['everything', 'indexSearch']
}
/** a feature's name, as 設定 → 機能 calls it */
function featureName(k: FeatureKey): string {
  switch (k) {
    case 'quickLook':
      return t('クイックルック')
    case 'history':
      return t('操作の履歴')
    case 'thumbnails':
      return t('サムネイル')
    case 'everything':
      return t('Everything で検索')
    case 'indexSearch':
      return t('Windows のインデックスで検索')
    default:
      return k
  }
}

const TUNING_GROUPS: Array<[TuningGroup, () => string]> = [
  ['look', () => t('見た目')],
  ['timing', () => t('操作のタイミング')],
  ['memory', () => t('記録と上限')],
  ['search', () => t('検索')],
  ['preview', () => t('プレビュー')],
  ['speed', () => t('速さ')],
  ['network', () => t('ネットワーク')],
  ['compare', () => t('フォルダーの比較')],
  ['archive', () => t('書庫')]
]

/** A number with its unit, a reset to its default, and the range in the tooltip */
function numberBox(k: TuningKey): HTMLElement {
  const spec: TuningSpec = TUNING[k]
  const wrap = el('div', 's-num')
  const input = el('input', 's-input s-num-input')
  input.type = 'number'
  input.min = String(spec.min)
  input.max = String(spec.max)
  input.step = String(spec.step)
  const unit = el('span', 's-num-unit', unitLabel(spec.unit))
  const auto = el('span', 's-num-auto', t('自動'))
  const reset = el('button', 's-icon-button s-num-reset')
  reset.append(icon('M3 8a5 5 0 1 0 1.5-3.5M3 2.5v2.5h2.5'))
  reset.title = t('既定に戻す')
  reset.setAttribute('aria-label', t('既定に戻す'))
  // what a value out of range was made: said where it was typed (1000 became 400 with nothing to tell why)
  const said = el('div', 's-num-note')
  said.setAttribute('role', 'status')
  wrap.append(input, unit, auto, reset, said)
  wrap.title = rangeText(k)
  const commit = (): void => {
    if (!prefs) return
    const typed = input.value === '' ? spec.def : Number(input.value)
    let v = clampTuning(k, typed)
    // (the tabs' least width above their width was set back silently by the main window: here, and said)
    if (k === 'tabMin' && v > prefs.tuning.tabMax) v = prefs.tuning.tabMax
    said.textContent = v !== typed && input.value !== '' ? t('{value} にしました（{range}）', { value: v, range: rangeText(k) }) : ''
    input.value = spec.auto && v === 0 ? '' : String(v)
    // the width below the least width: the least width comes down with it (it stayed above, the page saying both while
    // the window used the smaller: R5)
    const least = k === 'tabMax' && v < prefs.tuning.tabMin ? { tabMin: clampTuning('tabMin', v) } : {}
    if (v !== prefs.tuning[k] || 'tabMin' in least) update({ tuning: { ...prefs.tuning, [k]: v, ...least } })
  }
  input.addEventListener('change', commit)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit()
  })
  // the wheel over a focused box scrolls the page (it changed the value, applied at once: the tabs grew as the page was
  // scrolled)
  input.addEventListener('wheel', () => {
    if (document.activeElement === input) input.blur()
  }, { passive: true })
  reset.addEventListener('click', () => {
    said.textContent = ''
    if (prefs) update({ tuning: { ...prefs.tuning, [k]: spec.def } })
  })
  syncers.push((p) => {
    // 自動 (0): the word in the empty box, no unit — it read "0 個 自動" (R5). Emptied, the box goes back to it
    const isAuto = !!spec.auto && p.tuning[k] === 0
    if (document.activeElement !== input) input.value = isAuto ? '' : String(p.tuning[k])
    input.placeholder = spec.auto ? t('自動') : ''
    unit.textContent = unitLabel(spec.unit, p.tuning[k])
    auto.hidden = true
    unit.hidden = isAuto
    reset.hidden = p.tuning[k] === spec.def
  })
  return wrap
}

/** A number's range and default, in words: "160〜400 px（既定 240）" */
function rangeText(k: TuningKey): string {
  const spec: TuningSpec = TUNING[k]
  return t('{min}〜{max} {unit}（既定 {def}）', {
    min: spec.auto && spec.min === 0 ? t('自動') : spec.min,
    max: spec.max,
    unit: unitLabel(spec.unit),
    def: spec.auto && spec.def === 0 ? t('自動') : spec.def
  })
}

/** 背景の画像's finer points: where it shows, a blur, the frame's own strength */
function backgroundAdvanced(): HTMLElement[] {
  const scope = card({
    title: t('背景の画像の範囲'),
    desc: t('「ウィンドウ全体」はタブ・アドレス・ナビゲーション・プレビューの後ろにも敷きます'),
    keywords: 'background wallpaper scope 背景 壁紙',
    control: select<Prefs['bgScope']>(
      [
        ['window', t('ウィンドウ全体')],
        ['list', t('一覧とホームだけ')]
      ],
      (p) => p.bgScope,
      (v) => update({ bgScope: v })
    ),
    when: (p) => !!p.bgImage,
    whenNote: t('背景の画像を選ぶと使えます（一覧の見た目 → 背景の画像）')
  })
  const slider = (min: number, max: number, step: number, get: (p: Prefs) => number, set: (v: number) => void, show: (v: number) => string, label: string): HTMLElement => {
    const row = el('label', 's-bg-row')
    const range = el('input', 's-range')
    range.type = 'range'
    range.min = String(min)
    range.max = String(max)
    range.step = String(step)
    range.setAttribute('aria-label', label)
    const value = el('span', 's-range-value')
    range.addEventListener('input', () => {
      value.textContent = show(Number(range.value))
      set(Number(range.value))
    })
    syncers.push((p) => {
      range.value = String(get(p))
      value.textContent = show(get(p))
    })
    row.append(range, value)
    return row
  }
  const blur = card({
    title: t('背景の画像のぼかし'),
    desc: t('画像をぼかして、上の文字を読みやすくします'),
    keywords: 'background blur 背景 ぼかし',
    control: slider(0, 40, 2, (p) => p.bgBlur, (v) => update({ bgBlur: v }), (v) => (v ? `${v} px` : t('なし')), t('ぼかし')),
    when: (p) => !!p.bgImage,
    whenNote: t('背景の画像を選ぶと使えます（一覧の見た目 → 背景の画像）')
  })
  const frame = card({
    title: t('枠の画像の濃さ'),
    desc: t('タイトル・タブ・アドレスの行での濃さ。左端は一覧と同じです'),
    keywords: 'background frame tabs 背景 枠 タブ',
    control: slider(
      0,
      100,
      5,
      (p) => Math.round(p.bgFrameOpacity * 100),
      (v) => update({ bgFrameOpacity: v ? Math.max(5, v) / 100 : 0 }),
      (v) => (v ? `${Math.max(5, v)}%` : t('一覧と同じ')),
      t('枠の画像の濃さ')
    ),
    when: (p) => !!p.bgImage && p.bgScope === 'window',
    whenNote: t('背景の画像を選び、範囲を「ウィンドウ全体」にすると使えます')
  })
  const motion = card({
    title: t('このアプリだけ動きを減らす'),
    desc: t('タブ・プレビュー・ホームの出入りの動きを止めます（Windows のアニメーション効果をオフにしたときと同じ）'),
    keywords: 'animation motion アニメーション',
    control: toggle(
      (p) => p.reduceMotion,
      (on) => update({ reduceMotion: on })
    )
  })
  return [scope, blur, frame, motion]
}

/** たどる検索で入らないフォルダー: names, one list (Windows' own are always left out) */
function skipDirsCard(): HTMLElement {
  const input = el('input', 's-input s-skip-input')
  input.type = 'text'
  input.spellcheck = false
  input.placeholder = 'node_modules, .git'
  input.setAttribute('aria-label', t('検索で入らないフォルダー'))
  const commit = (): void => {
    if (!prefs) return
    const names = sanitizeSkipDirs(input.value.split(/[,、\n]/))
    input.value = names.join(', ')
    if (JSON.stringify(names) !== JSON.stringify(prefs.searchSkip)) update({ searchSkip: names })
  }
  input.addEventListener('change', commit)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit()
  })
  syncers.push((p) => {
    if (document.activeElement !== input) input.value = p.searchSkip.join(', ')
  })
  const body = el('div', 's-card-body')
  body.append(input)
  return card({
    title: t('検索で入らないフォルダー'),
    desc: t('フォルダーをたどる検索で、この名前のフォルダーの中は探しません（カンマで区切る）。ごみ箱など Windows のフォルダーには常に入りません'),
    keywords: 'search skip exclude node_modules 除外',
    body
  })
}

/** 設定の管理: to a file and back, and everything back to the defaults */
function manageCard(): HTMLElement {
  const note = el('div', 's-card-note', '')
  const exportBtn = el('button', 's-button', t('書き出す…'))
  const importBtn = el('button', 's-button', t('読み込む…'))
  const resetBtn = el('button', 's-button', t('すべての設定を既定に戻す'))
  const actions = el('div', 's-actions')
  actions.append(exportBtn, importBtn, resetBtn)
  exportBtn.addEventListener('click', () => {
    if (!prefs) return
    note.textContent = ''
    // (the background picture is this PC's copy in the profile: not carried to another)
    const { bgImage: _bg, ...rest } = prefs
    const json = JSON.stringify({ app: 'Bipane', kind: 'settings', version: 1, prefs: rest }, null, 2)
    void api.prefs.exportFile(json).then(
      (p) => {
        if (p) note.textContent = t('書き出しました: {path}', { path: p })
      },
      (err: unknown) => (note.textContent = t('書き出せませんでした: {message}', { message: (err as Error).message }))
    )
  })
  importBtn.addEventListener('click', () => {
    note.textContent = ''
    void api.prefs.importFile().then(
      (text) => {
        if (text === null) return
        let raw: unknown
        try {
          raw = JSON.parse(text)
        } catch {
          note.textContent = t('設定ファイルとして読めませんでした')
          return
        }
        const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
        if (body['app'] !== 'Bipane' || body['kind'] !== 'settings' || !body['prefs'] || typeof body['prefs'] !== 'object') {
          note.textContent = t('Bipane の設定ファイルではありません')
          return
        }
        // only what this version knows, each value checked; the background picture stays as it is here, and so does what
        // reaches into Windows (as 既定に戻す leaves it: from another PC's file, the pins were written into this one's
        // Quick Access and the sign-in start was switched — R5)
        const patch = sanitizePatch(body['prefs'])
        delete patch.bgImage
        delete patch.shareQuickAccess
        delete patch.resident
        // (asked first: every setting here is replaced)
        void confirm(
          t('設定を読み込む'),
          t('ファイルの設定で、今の設定を置き換えますか？ 背景の画像と、Windows に関わる設定（クイック アクセスとの共有・常駐とサインイン時の起動・既定のファイラー・Win+E）はそのままです。'),
          t('読み込む')
        ).then((ok) => {
          if (!ok) return
          update(patch)
          note.textContent = t('読み込みました')
        })
      },
      (err: unknown) => (note.textContent = t('読み込めませんでした: {message}', { message: (err as Error).message }))
    )
  })
  resetBtn.addEventListener('click', () => {
    void confirm(
      t('すべての設定を既定に戻す'),
      t(
        'すべての設定（ショートカット・高度な設定・背景の画像を含む）を既定に戻しますか？ 背景の画像はアプリの中の写しも削除します。タブ・ピン留め・ラベルと、Windows に関わる設定（クイック アクセスとの共有・常駐とサインイン時の起動・既定のファイラー・Win+E）はそのままです。'
      ),
      t('戻す')
    ).then((ok) => {
      if (!ok || !prefs) return
      // what reaches into Windows stays as it is: back to the default, the Bipane-only pins were written into Quick
      // Access (and Explorer's), and the sign-in start was taken off, with nothing in the question to say so. The
      // background picture goes with the rest (it stayed, its strength and fit back to the default under it, and the
      // question did not say so: R5, the user's choice 2026-10-21)
      const { shareQuickAccess: _qa, resident: _res, ...defaults } = DEFAULT_PREFS
      update(JSON.parse(JSON.stringify(defaults)) as Partial<Prefs>)
      note.textContent = t('既定に戻しました')
    })
  })
  const c = card({
    title: t('設定の管理'),
    desc: t('設定をファイルに書き出して、別の PC やあとで読み込めます。ピン留め・カラーラベル・ワークスペース・列・フォルダーごとの表示方法と、背景の画像は含みません'),
    keywords: 'export import backup reset 書き出し 読み込み バックアップ 初期化 リセット エクスポート インポート',
    control: actions
  })
  c.append(note)
  return c
}

function buildAdvanced(into: HTMLElement): void {
  into.append(el('p', 's-lead', t('ふだんは変える必要のない細かな値です。変えた値には既定に戻すボタンが出ます。')))
  for (const [g, title] of TUNING_GROUPS) {
    into.append(group(title()))
    if (g === 'look') into.append(...backgroundAdvanced())
    for (const k of TUNING_KEYS) {
      if (TUNING[k].group !== g) continue
      const [title, desc] = tuningText(k)
      // one that serves a feature switched off: dimmed, and said (it looked in force: R5)
      const off = TUNING_FEATURE[k]
      const c = card({
        title,
        desc,
        keywords: k,
        control: numberBox(k),
        ...(off ? { when: (p: Prefs) => off.some((f) => p.features[f] !== false), whenNote: t('設定 → 機能 で「{name}」をオンにすると使えます', { name: off.map(featureName).join(t('・')) }) } : {})
      })
      // (the range and the default in the text — only the pointer's tooltip had them, never the keyboard — on a line of
      // their own: after the description they ran into its brackets)
      c.querySelector('.s-card-desc')?.after(el('div', 's-card-desc s-card-range', rangeText(k)))
      into.append(c)
    }
    if (g === 'search') into.append(skipDirsCard())
  }
  into.append(group(t('設定の管理')), manageCard())
}

// ---------------------------------------------------------------- フィードバック
/** A draft in the mail app to FEEDBACK_EMAIL (no server behind the app: nothing is sent from here). */
function buildFeedback(into: HTMLElement): void {
  into.append(el('p', 's-lead', t('気づいた不具合や、あったら便利な機能を開発者に送れます。メールアプリに下書きが開くので、内容を確かめてから送信してください。')))
  let kind: FeedbackKind = 'bug'
  const kindSel = el('select', 's-select')
  for (const [v, label] of [
    ['bug', t('不具合の報告')],
    ['idea', t('要望')],
    ['other', t('その他（質問・感想など）')]
  ] as Array<[FeedbackKind, string]>) {
    const o = el('option', '', label)
    o.value = v
    kindSel.append(o)
  }
  kindSel.addEventListener('change', () => (kind = kindSel.value as FeedbackKind))
  const text = el('textarea', 's-textarea')
  text.rows = 7
  text.spellcheck = false
  text.maxLength = 1500
  text.setAttribute('aria-label', t('フィードバックの内容'))
  text.placeholder = t('不具合: どんな操作をしたら何が起きたか（期待していた動き）\n要望: どんなときに、何ができると便利か')
  const body = el('div', 's-card-body')
  body.append(text)
  let includeInfo = true
  const info = el('label', 's-check')
  const infoBox = el('input')
  infoBox.type = 'checkbox'
  infoBox.checked = true
  infoBox.addEventListener('change', () => (includeInfo = infoBox.checked))
  info.append(infoBox, el('span', '', t('アプリと Windows のバージョンを含める（ファイル名や場所は含めません）')))
  body.append(info)
  const actions = el('div', 's-actions')
  const send = el('button', 's-button primary', t('メールを作成'))
  const copy = el('button', 's-button', t('アドレスをコピー'))
  const note = el('div', 's-card-note', '')
  actions.append(send, copy, el('span', 's-actions-hint', `${t('宛先')}: ${FEEDBACK_EMAIL}`))
  body.append(actions)
  send.addEventListener('click', () => {
    note.textContent = ''
    send.disabled = true
    void api.app
      .composeFeedback({ kind, text: text.value, includeInfo })
      .then(() => (note.textContent = t('メールアプリで下書きを開きました。内容を確かめて送信してください')))
      .catch(() => (note.textContent = t('メールアプリを開けませんでした。アドレスをコピーして、お使いのメールから送ってください')))
      .finally(() => (send.disabled = false))
  })
  copy.addEventListener('click', () => void api.shell.copyText(FEEDBACK_EMAIL).then(() => (note.textContent = t('アドレスをコピーしました'))))
  const c = card({ title: t('フィードバックを送る'), keywords: 'feedback bug report mail 不具合 要望', control: kindSel, body })
  c.append(note)
  into.append(c)
}

// ---------------------------------------------------------------- 既定のファイラー (the registry, not a preference)
function defaultFmCard(): HTMLElement {
  const wrap = el('label', 's-toggle')
  const text = el('span', 's-toggle-text')
  const input = el('input')
  input.type = 'checkbox'
  input.setAttribute('role', 'switch')
  const track = el('span', 's-toggle-track')
  wrap.append(text, input, track)
  const note = el('div', 's-card-note')
  const show = (on: boolean): void => {
    input.checked = on
    text.textContent = on ? t('オン') : t('オフ')
  }
  void api.app.isDefaultFileManager().then(show)
  // (read again when the window comes back: changed meanwhile — another copy, an uninstall — it said what it read when
  // it opened)
  window.addEventListener('focus', () => void (input.disabled || api.app.isDefaultFileManager().then((on) => input.disabled || show(on))))
  input.addEventListener('change', () => {
    const on = input.checked
    input.disabled = true
    note.textContent = ''
    void api.app
      .setDefaultFileManager(on)
      .then(() => {
        show(on)
        note.textContent = on ? t('フォルダーを Bipane で開くようにしました') : t('フォルダーをエクスプローラーで開くように戻しました')
      })
      .catch((err: Error) => {
        void api.app.isDefaultFileManager().then(show)
        note.textContent = `${t('既定のファイラーを変更できませんでした')}: ${err.message}`
      })
      .finally(() => (input.disabled = false))
  })
  const c = card({
    title: t('フォルダーを Bipane で開く'),
    desc: t('デスクトップ・スタート・ほかのアプリから開いたフォルダーも Bipane で開きます。エクスプローラーは右クリックの「エクスプローラーで開く」から使えます'),
    keywords: 'default file manager explorer',
    control: wrap
  })
  c.append(note)
  return c
}

// ---------------------------------------------------------------- Win+E (the registry too)
function winECard(): HTMLElement {
  const wrap = el('label', 's-toggle')
  const text = el('span', 's-toggle-text')
  const input = el('input')
  input.type = 'checkbox'
  input.setAttribute('role', 'switch')
  const track = el('span', 's-toggle-track')
  wrap.append(text, input, track)
  const note = el('div', 's-card-note')
  const show = (on: boolean): void => {
    input.checked = on
    text.textContent = on ? t('オン') : t('オフ')
  }
  void api.app.isWinE().then(show)
  window.addEventListener('focus', () => void (input.disabled || api.app.isWinE().then((on) => input.disabled || show(on))))
  input.addEventListener('change', () => {
    const on = input.checked
    input.disabled = true
    note.textContent = ''
    void api.app
      .setWinE(on)
      .then(() => {
        show(on)
        // (the Explorer that answers Win+E reads the setting when it starts: until then it goes on as it was)
        note.textContent = on
          ? t('Win+E で Bipane が開くようにしました。サインインし直すか PC を再起動すると反映されます')
          : t('Win+E でエクスプローラーが開くように戻しました。サインインし直すか PC を再起動すると反映されます')
      })
      .catch((err: Error) => {
        void api.app.isWinE().then(show)
        note.textContent = `${t('Win+E の設定を変更できませんでした')}: ${err.message}`
      })
      .finally(() => (input.disabled = false))
  })
  const c = card({
    title: t('Win+E で Bipane を開く'),
    desc: t('Windows キー + E で、エクスプローラーの代わりに Bipane が開きます（起動中なら新しいタブ）。切り替えは、サインインし直すか PC を再起動すると反映されます'),
    keywords: 'win+e windows key shortcut explorer',
    control: wrap
  })
  c.append(note)
  return c
}

// ---------------------------------------------------------------- サインイン時に起動 (the registry too: HKCU\…\Run)
function loginItemCard(): HTMLElement {
  const wrap = el('label', 's-toggle')
  const text = el('span', 's-toggle-text')
  const input = el('input')
  input.type = 'checkbox'
  input.setAttribute('role', 'switch')
  const track = el('span', 's-toggle-track')
  wrap.append(text, input, track)
  const note = el('div', 's-card-note')
  // (shown with 常駐 off too, switched off with what turns it on: hidden, a search for 自動起動 found nothing)
  let resident: boolean | null = null
  let last: { on: boolean; blocked: boolean; allowed: boolean } | null = null
  const show = (s: { on: boolean; blocked: boolean; allowed: boolean }): void => {
    last = s
    input.checked = s.on
    input.disabled = !s.allowed || !resident
    text.textContent = s.on ? t('オン') : t('オフ')
    note.textContent = !s.allowed
      ? t('インストールした Bipane でだけ設定できます')
      : !resident
        ? t('「閉じても通知領域に残す」をオンにすると選べます')
        : s.blocked
          ? t('Windows の設定（アプリ → スタートアップ）でオフになっているため、サインイン時には起動しません')
          : ''
  }
  let readSeq = 0
  const read = (): Promise<void> => {
    const seq = ++readSeq
    return api.app
      .loginItem()
      .then((s) => {
        if (seq === readSeq) show(s)
      })
      .catch(() => {
        if (seq === readSeq) input.disabled = !resident || (last ? !last.allowed : false)
      })
  }
  void read()
  // (read again when the window comes back: switched off in Windows' 設定 → スタートアップ meanwhile, it still said on)
  let changing = false
  window.addEventListener('focus', () => changing || void read())
  // (turning 常駐 off takes this off too, in the main process)
  syncers.push((p) => {
    const was = resident
    resident = p.resident
    if (last) show(last)
    if (was !== null && was !== p.resident) setTimeout(() => void read(), 300)
  })
  input.addEventListener('change', () => {
    const on = input.checked
    input.disabled = true
    note.textContent = ''
    changing = true
    void api.app
      .setLoginItem(on)
      .then(() => read())
      .catch(async (err: Error) => {
        await read()
        note.textContent = `${t('サインイン時の起動を変更できませんでした')}: ${err.message}`
      })
      .finally(() => (changing = false))
  })
  const c = card({
    title: t('サインイン時に起動する'),
    desc: t('Windows にサインインしたとき、ウィンドウを出さずに起動して通知領域で待機します'),
    keywords: 'startup login sign in background スタートアップ 自動起動',
    control: wrap
  })
  c.append(note)
  return c
}

// ---------------------------------------------------------------- ショートカット
/** The command list with no window behind it: only ids, labels and default keys are read here. */
function commands(): Command[] {
  const noop = new Proxy({}, { get: () => () => undefined }) as CommandContext
  return commandList(noop)
}
const effectiveKey = (cmd: Command, p: Prefs): string => (cmd.id in p.keymap ? p.keymap[cmd.id] : (cmd.shortcut ?? ''))

/** Keys the app handles itself that are not commands in the list (main.ts and the list's own keys): a command given one
 *  of them takes it over. Named for the question asked then. */
const BUILTIN_KEYS: Array<[string, () => string]> = [
  ['Ctrl+K', () => t('コマンドパレット')],
  ['Ctrl+Shift+P', () => t('コマンドパレット')],
  ['Ctrl+Tab', () => t('次のタブ')],
  ['Ctrl+Shift+Tab', () => t('前のタブ')],
  // (in the list they move the cursor a page, as Windows' lists do: the tabs then are Ctrl+Tab's)
  ['Ctrl+PageDown', () => t('次のタブ（一覧ではカーソルを 1 ページ移動）')],
  ['Ctrl+PageUp', () => t('前のタブ（一覧ではカーソルを 1 ページ移動）')],
  ...Array.from({ length: 9 }, (_, i): [string, () => string] => [`Ctrl+${i + 1}`, () => t('タブへ移動')]),
  ['Tab', () => t('もう一方のペインへ')],
  ['Alt+1', () => t('左のペインへ')],
  ['Alt+2', () => t('右のペインへ')],
  ['Ctrl+L', () => t('アドレス バー')],
  ['F4', () => t('アドレス バー')],
  ['Ctrl+F', () => t('検索')],
  ['F3', () => t('検索')],
  ['Enter', () => t('開く')],
  ['Backspace', () => t('戻る')],
  ['Escape', () => t('取り消し')],
  ['Home', () => t('先頭の項目へ')],
  ['End', () => t('最後の項目へ')],
  ['PageUp', () => t('前のページへ')],
  ['PageDown', () => t('次のページへ')],
  // the list's own keys besides (given to a command, they did nothing of theirs any more, unasked: R4)
  ['Ctrl+Enter', () => t('反対側のペインで開く')],
  ['Ctrl+Shift+Enter', () => t('新しいタブで開く')],
  ['Ctrl+Alt+Enter', () => t('プロパティ')],
  ['Ctrl+Space', () => t('この項目の選択と解除')],
  ['Shift+F10', () => t('Windows 本来のメニュー')],
  ['Alt+Home', () => t('ユーザー フォルダーへ')],
  ['Alt+O', () => t('反対側のペインで同じフォルダーを開く')],
  ['Ctrl+R', () => t('更新')],
  ['Ctrl+D', () => t('ごみ箱へ')],
  ...[4, 8].map((n): [string, () => string] => [`Ctrl+Shift+${n}`, () => t('表示方法の切り替え')])
]

/** クイック アクセスと共有: its switch, and — when switching it on did not go through (Quick Access could not be read) —
 *  a word under it where it was switched: the reason went to the main window only, and here the switch just went back
 *  off (R4). */
/**
 * 背景の画像: a picture behind the lists and the home pages — picked with Windows' file picker (the main process copies
 * it into the profile), how strongly it shows, how it fits. The lists show each change at once.
 */
function backgroundCard(): HTMLElement {
  const pick = el('button', 's-button', t('画像を選ぶ…'))
  const clear = el('button', 's-button', t('なし'))
  const actions = el('div', 's-actions')
  actions.append(pick, clear)
  const note = el('div', 's-card-note', '')
  pick.addEventListener('click', () => {
    note.textContent = ''
    void api.prefs.pickBackground().then(
      (p) => {
        if (p) update({ bgImage: p })
      },
      (err: unknown) => (note.textContent = t('この画像は使えません: {message}', { message: (err as Error).message }))
    )
  })
  // (the copy in the app goes with it: asked — one whose original was deleted since cannot be picked again)
  clear.addEventListener(
    'click',
    () =>
      void confirm(t('背景の画像をなしにする'), t('背景の画像を外しますか？ アプリの中の写しも削除します（元の画像はそのままです）。'), t('外す')).then((ok) => {
        if (ok) update({ bgImage: '' })
      })
  )
  // the picture, small; its strength (5–100 %) and fit
  const thumb = el('div', 's-bg-thumb')
  thumb.setAttribute('aria-hidden', 'true')
  const range = el('input', 's-range')
  range.type = 'range'
  range.min = '5'
  range.max = '100'
  range.step = '5'
  range.setAttribute('aria-label', t('濃さ'))
  const pct = el('span', 's-range-value')
  range.addEventListener('input', () => {
    pct.textContent = `${range.value}%`
    update({ bgOpacity: Number(range.value) / 100 })
  })
  const strength = el('label', 's-bg-row')
  strength.append(el('span', 's-bg-label', t('濃さ')), range, pct)
  const fit = select<Prefs['bgFit']>(
    [
      ['cover', t('全体を覆う')],
      ['contain', t('全体を収める')],
      ['center', t('中央（元の大きさ）')],
      ['tile', t('並べる')]
    ],
    (p) => p.bgFit,
    (v) => update({ bgFit: v })
  )
  fit.setAttribute('aria-label', t('合わせ方'))
  const fitting = el('label', 's-bg-row')
  fitting.append(el('span', 's-bg-label', t('合わせ方')), fit)
  const body = el('div', 's-bg-body')
  const rows = el('div', 's-bg-rows')
  rows.append(strength, fitting)
  body.append(thumb, rows)
  syncers.push((p) => {
    const on = !!p.bgImage
    thumb.style.backgroundImage = on ? `url("${fileUrl(p.bgImage)}")` : ''
    body.hidden = !on
    clear.disabled = !on
    range.value = String(Math.round(p.bgOpacity * 100))
    pct.textContent = `${range.value}%`
  })
  const c = card({
    title: t('背景の画像'),
    desc: t('ウィンドウの後ろに、好きな画像を薄く敷きます。選んだ画像はアプリの中に写して使います（元の画像を動かしても消えません）。範囲・ぼかしは「高度な設定」で変えられます'),
    keywords: 'background image wallpaper picture theme skin 着せ替え 壁紙 背景',
    control: actions,
    body
  })
  c.append(note)
  return c
}

function shareCard(): HTMLElement {
  let askedAt = 0
  const note = el('div', 's-card-status', '')
  note.hidden = true
  const c = card({
    title: t('Windows のクイック アクセスと共有する'),
    desc: t(
      'ピン留めをエクスプローラーのクイック アクセスと同じにします（ファイルを開く・保存するダイアログにも出ます）。並びと名前はエクスプローラーと同じで、変えるときはエクスプローラーで変えます。オフにすると、そのときのピン留めを Bipane だけのものとして残します'
    ),
    keywords: 'quick access pin pinned favorites explorer クイックアクセス お気に入り',
    control: toggle(
      (p) => p.shareQuickAccess,
      (on) => {
        askedAt = on ? Date.now() : 0
        note.hidden = true
        update({ shareQuickAccess: on })
      }
    )
  })
  // (this page shows the switch on at once, before the main window has tried: only a later "off" is the answer)
  syncers.push((p) => {
    if (p.shareQuickAccess) note.hidden = true
    else if (askedAt && Date.now() - askedAt < 30_000) {
      note.textContent = t('共有できませんでした。理由はメインのウィンドウに表示しています')
      note.hidden = false
    }
  })
  c.append(note)
  return c
}

/** Whether Everything is there: asked when the page is built and whenever this window comes back to the front (it
 *  may have been started meanwhile). */
function everythingNote(): HTMLElement {
  const note = el('div', 's-card-status', '')
  const refresh = (): void =>
    void api.search.everything().then((s) => {
      note.textContent =
        s.status === 'ready'
          ? t('Everything {version} が動いています', { version: s.version ?? '' })
          : s.status === 'loading'
            ? t('Everything がデータベースを読み込んでいます')
            : s.status === 'blocked'
              ? t('Everything が管理者として動いているため使えません（Everything のサービスを使う設定にしてください）')
              : t('Everything が見つかりません（インストールして起動しておくと使われます）')
    })
  refresh()
  window.addEventListener('focus', refresh)
  return note
}

/** the shortcut recorder that is waiting for a key, if any */
let stopRecording: (() => void) | null = null
function buildShortcuts(into: HTMLElement): void {
  const cmds = commands()
  const head = el('div', 's-keys-head')
  // (「ショートカットキー」「キー割り当て」 found nothing: the rows are named for what they do). Words of the page, as
  // its title is: they bring every row. As a result of its own the block was found and hidden by the search's style
  // — the title alone, Enter on its hidden button (R5)
  head.dataset['pageWords'] = fold('shortcut keys keyboard ショートカット ショートカットキー キー割り当て キーボード キーの変更', true)
  head.append(el('p', 's-lead', t('変えたい操作の「変更」を押してから、新しいキーを押します（Esc でやめる）。')))
  // (named for what it resets: two buttons were 「すべて既定に戻す」, one of them for every setting)
  const resetAll = el('button', 's-button', t('ショートカットをすべて既定に戻す'))
  resetAll.addEventListener(
    'click',
    () =>
      void confirm(t('ショートカットをすべて既定に戻す'), t('変更したショートカットをすべて既定のキーに戻しますか？'), t('戻す')).then((ok) => {
        if (ok) update({ keymap: {} })
      })
  )
  syncers.push((p) => (resetAll.disabled = !Object.keys(p.keymap).length))
  head.append(resetAll)
  into.append(head)
  const table = el('div', 's-keys')
  let recording: { id: string; chip: HTMLElement; stop: () => void } | null = null
  for (const cmd of cmds) {
    const label = cmd.label ?? t(cmd.key)
    const row = el('div', 's-key-row')
    row.dataset['search'] = fold(`${label} ${cmd.id}`, true)
    const name = el('div', 's-key-name', label)
    name.title = label // (a long name is cut in a narrow window)
    // what the key just pressed cannot be (a letter alone): its own line under the row — in the key's box it was cut
    // short, and squeezed the name to a few characters
    const hint = el('div', 's-key-hint')
    hint.hidden = true
    const chip = el('kbd', 's-key-chip')
    const change = el('button', 's-button small', t('変更'))
    // (each row's buttons say which command they are for: read out, they were all just 変更)
    change.setAttribute('aria-label', `${t('変更')}: ${label}`)
    const clear = el('button', 's-icon-button', '')
    clear.title = t('キーを外す')
    clear.setAttribute('aria-label', `${t('キーを外す')}: ${label}`)
    clear.append(icon('M4 4l8 8M12 4l-8 8', 12))
    const reset = el('button', 's-icon-button', '')
    reset.title = t('既定に戻す')
    reset.setAttribute('aria-label', `${t('既定に戻す')}: ${label}`)
    reset.append(icon('M3 8a5 5 0 1 0 1.5-3.6M3 2.5v2.5h2.5', 14))
    row.append(name, chip, change, clear, reset, hint)
    table.append(row)
    syncers.push((p) => {
      const key = effectiveKey(cmd, p)
      // (found by its key too: what Ctrl+G does could not be looked up)
      row.dataset['search'] = fold(`${label} ${cmd.id} ${key}`, true)
      if (recording?.id !== cmd.id) chip.textContent = key || t('なし')
      chip.classList.toggle('none', !key)
      row.classList.toggle('changed', cmd.id in p.keymap)
      reset.hidden = !(cmd.id in p.keymap)
      clear.hidden = !key
      row.classList.toggle('off', !!cmd.feature && p.features[cmd.feature] === false)
    })
    clear.addEventListener('click', () => {
      const next = { ...prefs!.keymap }
      if (cmd.shortcut) next[cmd.id] = ''
      else delete next[cmd.id]
      update({ keymap: next })
    })
    // back to the default key: through assign(), so a command that took that key meanwhile gives it up (after asking)
    reset.addEventListener('click', () => {
      if (cmd.shortcut) return void assign(cmd, cmd.shortcut)
      const next = { ...prefs!.keymap }
      delete next[cmd.id]
      update({ keymap: next })
    })
    change.addEventListener('click', () => {
      recording?.stop()
      chip.textContent = t('キーを押してください…')
      chip.classList.add('recording')
      const onKey = (e: KeyboardEvent): void => {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') return stop()
        const combo = comboOf(e)
        if (!combo) return
        if (!assignable(combo)) {
          hint.textContent = t('{key} は使えません。Ctrl か Alt と組み合わせるか、F キーなどを使ってください', { key: combo })
          hint.hidden = false
          return
        }
        stop()
        void assign(cmd, combo)
      }
      // a click anywhere else, another page, the search or leaving the window ends it: keys typed afterwards (into
      // the search box, a dialog) must not become a shortcut
      const onPointer = (e: PointerEvent): void => {
        if (!change.contains(e.target as Node)) stop()
      }
      const stop = (): void => {
        window.removeEventListener('keydown', onKey, true)
        window.removeEventListener('pointerdown', onPointer, true)
        window.removeEventListener('blur', stop)
        hint.hidden = true
        chip.classList.remove('recording')
        recording = null
        stopRecording = null
        syncAll()
      }
      recording = { id: cmd.id, chip, stop }
      stopRecording = stop
      window.addEventListener('keydown', onKey, true)
      window.addEventListener('pointerdown', onPointer, true)
      window.addEventListener('blur', stop)
    })
  }
  into.append(table)

  /** Give `cmd` the key; a command that has it now loses it (after asking), and so does one of the app's own keys. */
  async function assign(cmd: Command, combo: string): Promise<void> {
    const p = prefs!
    const other = cmds.find((c) => c.id !== cmd.id && sameCombo(effectiveKey(c, p), combo))
    const next = { ...p.keymap, [cmd.id]: combo }
    if (other) {
      const ok = await confirm(
        t('キーが重なっています'),
        t('{key} は「{name}」に割り当てられています。「{target}」に付け替えますか？', { key: combo, name: other.label ?? t(other.key), target: cmd.label ?? t(cmd.key) }),
        t('付け替える')
      )
      if (!ok) return
      if (other.shortcut) next[other.id] = ''
      else delete next[other.id]
    } else {
      // a key the app handles itself (not a command above): the assignment runs first and the key stops doing that —
      // Ctrl+K and Ctrl+Shift+P both taken left no way back to the palette
      const own = BUILTIN_KEYS.find(([k]) => sameCombo(k, combo))
      if (own) {
        const ok = await confirm(
          t('キーが重なっています'),
          t('{key} はアプリの「{name}」に使われています。「{target}」に割り当てると、{key} ではその操作ができなくなります。割り当てますか？', {
            key: combo,
            name: own[1](),
            target: cmd.label ?? t(cmd.key)
          }),
          t('割り当てる')
        )
        if (!ok) return
      }
    }
    // the default key again: no entry needed — taken back from another command too (its own entry, '', says it gave the
    // key up; this one's left behind kept 変更あり and the reset button on a row at its default: R5)
    if (sameCombo(combo, cmd.shortcut ?? '')) delete next[cmd.id]
    update({ keymap: next })
  }
}

// ---------------------------------------------------------------- バージョン情報
function updateText(s: UpdateState): string {
  switch (s.status) {
    case 'unavailable':
      return t('この版は自動更新に対応していません（開発版・フォルダー版）')
    case 'idle':
      return ''
    case 'checking':
      return t('更新を確認しています…')
    case 'latest':
      return t('最新の状態です')
    case 'downloading':
      return s.version ? t('バージョン {version} をダウンロードしています（{percent}%）', { version: s.version, percent: s.percent ?? 0 }) : t('ダウンロードしています…')
    case 'ready':
      return t('バージョン {version} の準備ができました。終了すると更新されます', { version: s.version })
    case 'error':
      return t('更新を確認できませんでした: {message}', { message: s.message })
  }
}

function buildAbout(into: HTMLElement): void {
  const hero = el('div', 's-card s-about')
  const brand = document.querySelector('.s-brand')!.cloneNode(true) as SVGElement
  brand.setAttribute('class', 's-about-icon')
  const text = el('div', 's-card-text')
  text.append(el('div', 's-about-name', 'Bipane'))
  const ver = el('div', 's-card-desc', '')
  text.append(ver, el('div', 's-card-desc', t('Windows のための、タブと 2 画面のファイラー')), el('div', 's-card-desc', COPYRIGHT))
  hero.append(brand, text)
  hero.dataset['search'] = fold('bipane explore me version バージョン', true)
  void api.app.version().then((v) => (ver.textContent = t('バージョン {version}', { version: v })))

  const status = el('div', 's-card-note', '')
  const check = el('button', 's-button', t('今すぐ確認'))
  const updates = card({
    title: t('アプリの更新'),
    desc: t('新しいバージョンは裏でダウンロードし、アプリを終了したときに更新します'),
    keywords: 'update アップデート 更新',
    control: check
  })
  const auto = card({
    // (it checks at the start and every 12 hours, and downloads what it finds: 「起動時に」 said less than it does)
    title: t('更新を自動的に確認する'),
    desc: t('起動したときと、その後 12 時間ごとに確認し、新しいバージョンを裏でダウンロードします'),
    keywords: 'update auto アップデート 自動更新',
    control: toggle(
      (p) => p.autoUpdate,
      (on) => update({ autoUpdate: on }),
      () => unavailable
    )
  })
  const notesBtn = el('button', 's-button', t('この版の新しい点'))
  notesBtn.addEventListener('click', () => void showNotes())
  // (in the card's body as the other cards' controls below their text: it sat on the card's edge, in its round corner)
  const notesBody = el('div', 's-card-body')
  notesBody.append(notesBtn)
  const whatsNew = card({
    title: t('更新後に新しい点を表示する'),
    desc: t('更新した後の最初の起動で、その版で変わったことを 1 回だけお知らせします'),
    keywords: 'whats new release notes changelog update',
    control: toggle(
      (p) => p.whatsNew,
      (on) => update({ whatsNew: on })
    ),
    body: notesBody
  })
  updates.append(status)
  let unavailable = false
  let ready = false
  const show = (s: UpdateState): void => {
    unavailable = s.status === 'unavailable'
    // downloaded: the button installs it (今すぐ確認 did nothing then, and the main window's offer may have been put off)
    ready = s.status === 'ready'
    check.textContent = ready ? t('再起動して更新') : t('今すぐ確認')
    check.classList.toggle('primary', ready)
    check.disabled = unavailable || s.status === 'checking' || s.status === 'downloading'
    status.textContent = updateText(s)
    syncAll()
  }
  void api.app.updateState().then(show)
  api.app.onUpdateState(show)
  check.addEventListener('click', () => (ready ? api.app.installUpdate() : void api.app.checkForUpdates().then(show)))

  // the terms (free to use; no redistribution or modification) and what the bundled packages are licensed under
  const terms = el('button', 's-button', t('利用規約'))
  const notices = el('button', 's-button', t('サードパーティのライセンス'))
  const buttons = el('div', 's-actions')
  buttons.append(terms, notices)
  terms.addEventListener('click', () => void showText(t('利用規約'), getLang() === 'ja' ? licenseJa : licenseEn))
  notices.addEventListener('click', () => void showText(t('サードパーティのライセンス'), thirdParty))
  const license = card({
    title: t('ライセンス'),
    desc: t('無料で使えます。再配布・改変・販売はできません。無保証です'),
    keywords: 'license terms eula 利用規約',
    control: buttons
  })
  into.append(hero, updates, auto, whatsNew, license)
}

/** A long text (the terms, the notices) in a dialog that scrolls. */
async function showText(title: string, text: string): Promise<void> {
  await modal({
    title,
    wide: true,
    body: (c) => c.append(el('pre', 's-license', text.replace(/^﻿/, '').replace(/\r\n/g, '\n'))),
    buttons: [{ label: t('閉じる'), value: 'ok', primary: true }]
  })
}

// ---------------------------------------------------------------- layout: nav, pages, search
const nav = document.getElementById('s-nav-items')!
const content = document.getElementById('s-content')!
const main = document.getElementById('s-main')!
const search = document.getElementById('s-search') as HTMLInputElement
search.setAttribute('aria-label', t('設定の検索'))
const pages = new Map<string, HTMLElement>()
const navItems = new Map<string, HTMLElement>()
let current = sections[0].id

for (const s of sections) {
  const page = el('section', 's-page')
  page.id = `s-panel-${s.id}`
  page.setAttribute('role', 'tabpanel')
  page.setAttribute('aria-labelledby', `s-tab-${s.id}`)
  page.dataset['id'] = s.id
  page.append(el('h1', 's-title', s.title))
  const body = el('div', 's-page-body')
  s.build(body)
  page.append(body)
  content.append(page)
  pages.set(s.id, page)
  const item = el('button', 's-nav-item')
  item.id = `s-tab-${s.id}`
  item.setAttribute('role', 'tab')
  item.setAttribute('aria-controls', page.id)
  item.dataset['id'] = s.id
  item.append(icon(s.icon), el('span', '', s.title))
  item.addEventListener('click', () => {
    search.value = ''
    show(s.id)
  })
  nav.append(item)
  navItems.set(s.id, item)
}
// the categories are one stop for Tab, and ↑ ↓ Home End go through them (as in Windows' Settings): Tab went through
// all nine before the page
nav.setAttribute('role', 'tablist')
nav.setAttribute('aria-orientation', 'vertical')
nav.addEventListener('keydown', (e) => {
  const items = [...navItems.values()]
  const at = items.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null
  if (to === null) return
  e.preventDefault()
  const next = items[(to + items.length) % items.length]
  next.focus()
  search.value = ''
  show(next.dataset['id']!)
})

/** the page last shown: the next opening of this window starts there (it started on 全般 every time) */
const PAGE_KEY = 'explore-me:settings-page'

function show(id: string): void {
  stopRecording?.()
  if (!pages.has(id)) id = sections[0].id
  current = id
  content.classList.remove('searching')
  for (const [k, page] of pages) {
    page.hidden = k !== id
    for (const c of page.querySelectorAll<HTMLElement>('[data-search]')) c.classList.remove('miss')
  }
  for (const [k, item] of navItems) {
    item.classList.toggle('on', k === id)
    item.setAttribute('aria-selected', String(k === id))
    item.tabIndex = k === id ? 0 : -1
  }
  empty.hidden = true
  clearSearch.hidden = !search.value
  main.scrollTop = 0
  try {
    localStorage.setItem(PAGE_KEY, id)
  } catch {
    /* a convenience only */
  }
}

/**
 * Search: every page at once, only the cards (and shortcut rows) that match, each under its page's title. Each word
 * must be there (in any order); spaces do not count — the app writes 「2 画面」「チェック ボックス」, and 「2画面」
 * found nothing.
 */
function runSearch(): void {
  stopRecording?.()
  // (hiragana and katakana, full and half width alike — ゴミ箱 finds ごみ箱 — whatever the list's own setting: R4)
  const words = fold(search.value, true).split(/\s+/).filter(Boolean)
  if (!words.length) return show(current)
  content.classList.add('searching')
  for (const item of navItems.values()) {
    item.classList.remove('on')
    item.setAttribute('aria-selected', 'false')
  }
  const bare = (s: string): string => s.replace(/\s+/g, '')
  let any = false
  for (const page of pages.values()) {
    let hits = 0
    const pageWords = [...page.querySelectorAll<HTMLElement>('[data-page-words]')].map((x) => x.dataset['pageWords']).join('')
    const title = bare(fold(page.querySelector('.s-title')?.textContent ?? '', true)) + bare(pageWords)
    for (const c of page.querySelectorAll<HTMLElement>('[data-search]')) {
      const text = bare(c.dataset['search']!)
      const hit = !c.hidden && words.every((w) => text.includes(w) || title.includes(w))
      c.classList.toggle('miss', !hit)
      if (hit) hits++
    }
    page.hidden = hits === 0
    any ||= hits > 0
  }
  empty.hidden = any
  main.scrollTop = 0
}
const empty = el('p', 's-empty', t('一致する設定がありません'))
empty.hidden = true
content.append(empty)
// × in the box while it has words (there was none: the built-in one is hidden under the magnifier)
const clearSearch = el('button', 's-search-clear')
clearSearch.type = 'button'
clearSearch.title = t('検索をクリア')
clearSearch.setAttribute('aria-label', t('検索をクリア'))
clearSearch.append(icon('M3 3l10 10M13 3 3 13', 10))
clearSearch.hidden = true
clearSearch.addEventListener('mousedown', (e) => e.preventDefault())
clearSearch.addEventListener('click', () => {
  search.value = ''
  clearSearch.hidden = true
  show(changedOn ?? current)
  changedOn = null
  search.focus()
})
search.parentElement?.append(clearSearch)
search.addEventListener('input', () => {
  clearSearch.hidden = !search.value
  runSearch()
})
/** the page of the setting last changed from the search's results: Esc goes there (it went back to the page the
 *  search started on, not to the setting just changed) */
let changedOn: string | null = null
content.addEventListener('change', (e) => {
  if (!content.classList.contains('searching')) return
  const page = (e.target as HTMLElement).closest<HTMLElement>('.s-page')
  if (page?.dataset['id']) changedOn = page.dataset['id']
})
search.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && search.value) {
    e.preventDefault()
    search.value = ''
    show(changedOn ?? current)
    changedOn = null
  }
  // Enter: to the first setting found (it did nothing)
  if (e.key === 'Enter' && content.classList.contains('searching')) {
    e.preventDefault()
    const first = [...content.querySelectorAll<HTMLElement>('.s-page:not([hidden]) [data-search]:not(.miss)')]
      .map((c) => c.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), button:not([disabled]), textarea:not([disabled])'))
      .find((x) => !!x)
    first?.focus()
  }
})
// Ctrl+F / Ctrl+E: the search box, as in Windows' Settings — not under a dialog (the keys went into the box behind the
// shade, and Enter then pressed the dialog's button)
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.altKey && (e.key === 'f' || e.key === 'e')) {
    if (isDialogOpen()) return
    e.preventDefault()
    search.focus()
    search.select()
  }
})

// ---------------------------------------------------------------- start
const lastPage = ((): string | null => {
  try {
    return localStorage.getItem(PAGE_KEY)
  } catch {
    return null
  }
})()
show(decodeURIComponent(location.hash.slice(1)) || lastPage || sections[0].id)
api.prefs.onSection((id) => {
  search.value = ''
  show(id)
})

function receive(raw: unknown): void {
  if (!raw) return
  const next = sanitizePrefs(raw)
  // a language switch reloads the main window; this one follows (its labels are built in the old language) — not for a
  // choice that comes to the language already on show
  if (next.lang !== langSetting && resolveLang(next.lang, navigator.language) !== getLang()) {
    location.reload()
    return
  }
  prefs = next
  // 高度な設定 → このアプリだけ動きを減らす: this window too (only the main window took it; the bars and toggles here
  // went on moving)
  document.documentElement.classList.toggle('reduce-motion', prefs.reduceMotion)
  document.body.classList.add('ready')
  syncAll()
}
api.prefs.onState(receive)
void api.prefs.get().then(receive)
