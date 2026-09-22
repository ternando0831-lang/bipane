import { modal } from './dialog'
import { settings, type StartupMode, type Theme } from './state'

export interface SettingsResult {
  startup: StartupMode
  showHidden: boolean
  theme: Theme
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
  let hidden!: HTMLInputElement
  const r = await modal({
    title: '設定',
    body: (c) => {
      const sec = (title: string): HTMLElement => {
        const s = el('section', 'set-section')
        s.append(el('div', 'set-head', title))
        c.append(s)
        return s
      }
      getStartup = radios<StartupMode>(
        sec('起動時'),
        'startup',
        [
          ['home', 'ホーム画面だけで始める', '前回のタブは開きません'],
          ['restore', '前回のタブを復元する', '閉じたときのタブと表示中のタブをそのまま開きます']
        ],
        settings.startup
      )
      const view = sec('表示')
      const row = el('label', 'set-option')
      hidden = el('input')
      hidden.type = 'checkbox'
      hidden.checked = settings.showHidden
      row.append(hidden, el('span', 'set-option-text', '隠しファイルを表示する（Ctrl+H）'))
      view.append(row)
      getTheme = radios<Theme>(
        sec('テーマ'),
        'theme',
        [
          ['system', 'Windows の設定に合わせる'],
          ['light', 'ライト'],
          ['dark', 'ダーク']
        ],
        settings.theme
      )
    },
    buttons: [
      { label: 'キャンセル', value: 'cancel' },
      { label: 'OK', value: 'ok', primary: true }
    ]
  })
  if (r !== 'ok') return null
  return { startup: getStartup(), showHidden: hidden.checked, theme: getTheme() }
}
