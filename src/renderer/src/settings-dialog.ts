import type { LangSetting } from '@shared/i18n'
import { t } from '@shared/i18n'
import type { UpdateState } from '@shared/types'
import { api } from './api'
import { modal } from './dialog'
import { settings, type ExtMode, type StartupMode, type Theme } from './state'

export interface SettingsResult {
  startup: StartupMode
  showHidden: boolean
  theme: Theme
  lang: LangSetting
  extensions: ExtMode
  defaultFileManager: boolean
  autoUpdate: boolean
}

/** What the dialog shows that lives outside the page (the registry, the updater). */
export interface SettingsContext {
  defaultFileManager: boolean
  version: string
  update: UpdateState
}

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

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** A group of radio buttons; returns a getter for the chosen value. */
function radios<T extends string>(parent: HTMLElement, name: string, options: Array<[T, string, string?]>, current: T): () => T {
  const group = el('div', 'set-options')
  for (const [value, label, hint] of options) {
    const row = el('label', 'set-option')
    const input = el('input')
    input.type = 'radio'
    input.name = name
    input.value = value
    input.checked = value === current
    const text = el('span', 'set-option-text')
    text.append(el('span', '', label))
    if (hint) text.append(el('span', 'set-hint', hint))
    row.append(input, text)
    group.append(row)
  }
  parent.append(group)
  return () => (group.querySelector<HTMLInputElement>('input:checked')?.value ?? current) as T
}

function checkbox(parent: HTMLElement, label: string, checked: boolean, hint?: string): HTMLInputElement {
  const row = el('label', 'set-option')
  const input = el('input')
  input.type = 'checkbox'
  input.checked = checked
  const text = el('span', 'set-option-text')
  text.append(el('span', '', label))
  if (hint) text.append(el('span', 'set-hint', hint))
  row.append(input, text)
  parent.append(row)
  return input
}

/** 設定 (Ctrl+,): returns the new values, or null when cancelled. */
export async function settingsDialog(ctx: SettingsContext): Promise<SettingsResult | null> {
  let getStartup!: () => StartupMode
  let getTheme!: () => Theme
  let getLang!: () => LangSetting
  let getExt!: () => ExtMode
  let hidden!: HTMLInputElement
  let defaultFm!: HTMLInputElement
  let autoUpdate!: HTMLInputElement
  let offUpdate = (): void => undefined
  const r = await modal({
    title: t('設定'),
    body: (c) => {
      const sec = (title: string): HTMLElement => {
        const s = el('section', 'set-section')
        s.append(el('div', 'set-head', title))
        c.append(s)
        return s
      }
      getStartup = radios<StartupMode>(
        sec(t('起動時')),
        'startup',
        [
          ['home', t('ホーム画面だけで始める'), t('前回のタブは開きません')],
          ['restore', t('前回のタブを復元する'), t('閉じたときのタブと表示中のタブをそのまま開きます')]
        ],
        settings.startup
      )
      const view = sec(t('表示'))
      hidden = checkbox(view, t('隠しファイルを表示する（Ctrl+H）'), settings.showHidden)
      view.append(el('div', 'set-sub', t('ファイル名の拡張子')))
      getExt = radios<ExtMode>(
        view,
        'ext',
        [
          ['auto', t('エクスプローラーの設定に合わせる')],
          ['show', t('常に表示する')],
          ['hide', t('表示しない（名前の変更では拡張子も編集できます）')]
        ],
        settings.extensions
      )
      getTheme = radios<Theme>(
        sec(t('テーマ')),
        'theme',
        [
          ['system', t('Windows の設定に合わせる')],
          ['light', t('ライト')],
          ['dark', t('ダーク')]
        ],
        settings.theme
      )
      // each language names itself, so whoever cannot read the current one still finds theirs
      getLang = radios<LangSetting>(
        sec(t('言語 / Language')),
        'lang',
        [
          ['auto', t('Windows の表示言語に合わせる')],
          ['ja', '日本語'],
          ['en', 'English']
        ],
        settings.lang
      )
      defaultFm = checkbox(
        sec(t('既定のファイラー')),
        t('フォルダーを Explore Me で開く'),
        ctx.defaultFileManager,
        t('デスクトップ・スタート・ほかのアプリから開いたフォルダーも Explore Me で開きます。エクスプローラーは右クリックの「エクスプローラーで開く」から使えます')
      )
      const about = sec(t('バージョン情報'))
      about.append(el('div', 'set-version', `Explore Me ${ctx.version}`))
      autoUpdate = checkbox(about, t('起動時に更新を確認する'), settings.autoUpdate)
      const status = el('div', 'set-hint set-update', updateText(ctx.update))
      const check = el('button', 'set-button', t('今すぐ確認'))
      const unavailable = ctx.update.status === 'unavailable'
      autoUpdate.disabled = unavailable
      check.disabled = unavailable
      check.addEventListener('click', () => void api.app.checkForUpdates().then((s) => (status.textContent = updateText(s))))
      offUpdate = api.app.onUpdateState((s) => (status.textContent = updateText(s)))
      about.append(check, status)
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('OK'), value: 'ok', primary: true }
    ]
  })
  offUpdate()
  if (r !== 'ok') return null
  return {
    startup: getStartup(),
    showHidden: hidden.checked,
    theme: getTheme(),
    lang: getLang(),
    extensions: getExt(),
    defaultFileManager: defaultFm.checked,
    autoUpdate: autoUpdate.checked
  }
}
