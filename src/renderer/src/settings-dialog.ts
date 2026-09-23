import type { LangSetting } from '@shared/i18n'
import { t } from '@shared/i18n'
import { modal } from './dialog'
import { settings, type ExtMode, type StartupMode, type Theme } from './state'

export interface SettingsResult {
  startup: StartupMode
  showHidden: boolean
  theme: Theme
  lang: LangSetting
  extensions: ExtMode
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

/** 設定 (Ctrl+,): returns the new values, or null when cancelled. */
export async function settingsDialog(): Promise<SettingsResult | null> {
  let getStartup!: () => StartupMode
  let getTheme!: () => Theme
  let getLang!: () => LangSetting
  let getExt!: () => ExtMode
  let hidden!: HTMLInputElement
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
      const row = el('label', 'set-option')
      hidden = el('input')
      hidden.type = 'checkbox'
      hidden.checked = settings.showHidden
      row.append(hidden, el('span', 'set-option-text', t('隠しファイルを表示する（Ctrl+H）')))
      view.append(row)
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
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('OK'), value: 'ok', primary: true }
    ]
  })
  if (r !== 'ok') return null
  return { startup: getStartup(), showHidden: hidden.checked, theme: getTheme(), lang: getLang(), extensions: getExt() }
}
