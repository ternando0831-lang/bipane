// UI language. The Japanese text itself is the key: t('新しいフォルダー') returns it unchanged in Japanese and looks it
// up in the English table otherwise (a missing entry falls back to the Japanese, so nothing ever shows blank).
// `{name}` placeholders are filled from `vars`. The language is fixed for the life of a page: the renderer picks it
// before any other module runs (lang.ts) and reloads to switch, so module-level labels can call t() too.
import { en } from './locales/en'

export type Lang = 'ja' | 'en'
/** the setting: follow Windows' display language, or a fixed one */
export type LangSetting = 'auto' | Lang
export type Vars = Record<string, string | number>
export type Phrase = string | ((v: Vars) => string)

let lang: Lang = 'ja'

export function setLang(l: Lang): void {
  lang = l
}
export function getLang(): Lang {
  return lang
}

/** 'auto' → Japanese on a Japanese Windows, English everywhere else */
export function resolveLang(setting: LangSetting | undefined, systemLocale: string): Lang {
  if (setting === 'ja' || setting === 'en') return setting
  return systemLocale.toLowerCase().startsWith('ja') ? 'ja' : 'en'
}

export function t(ja: string, vars?: Vars): string {
  const p: Phrase | undefined = lang === 'ja' ? undefined : en[ja]
  // a translation written as a function has put the values in itself: substituting again would turn a folder named
  // "{n}" in one of them into a number
  if (typeof p === 'function') return p(vars ?? {})
  const s = p ?? ja
  if (!vars) return s
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

export { plural } from './plural'

/** locale tag for Intl (dates, numbers, collation) */
export function intlLocale(): string {
  return lang === 'ja' ? 'ja-JP' : 'en-US'
}
