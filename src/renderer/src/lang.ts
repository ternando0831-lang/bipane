// Picks the UI language before any other module runs (main.ts imports this first), so labels built at module level
// (view names, column titles) already come out in the right language. Switching languages reloads the page.
import { getLang, resolveLang, setLang, t, type LangSetting } from '@shared/i18n'

/** Cached first parse of `explore-me:state` so state.ts avoids redundant JSON.parse during boot. */
let initialParsed: { raw: string; parsed: Record<string, unknown> } | null = null

export function takeInitialState(raw: string): Record<string, unknown> | null {
  if (initialParsed && initialParsed.raw === raw) {
    const out = initialParsed.parsed
    initialParsed = null
    return out
  }
  return null
}

/** the saved choice, read straight from the persisted state (state.ts is not loaded yet) */
function savedSetting(): LangSetting {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('explore-me:state') : null
    if (!raw) return 'auto'
    const s = JSON.parse(raw) as Record<string, unknown> | null
    if (s && typeof s === 'object') initialParsed = { raw, parsed: s }
    return s?.lang === 'ja' || s?.lang === 'en' ? s.lang : 'auto'
  } catch {
    return 'auto'
  }
}

export const langSetting: LangSetting = savedSetting()
setLang(resolveLang(langSetting, typeof navigator !== 'undefined' ? navigator.language : 'ja'))
if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = getLang()

/**
 * The fixed text in index.html. An element marked `data-i18n` has its own text as the key (and gets it replaced);
 * `data-i18n-title` / `data-i18n-placeholder` / `data-i18n-aria` hold the key of that attribute.
 */
export function applyStaticText(root: ParentNode = document): void {
  if (getLang() === 'ja') return
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset['i18n'] || el.textContent?.trim() || ''
    if (key) el.textContent = t(key)
  }
  for (const [attr, data] of [
    ['title', 'i18nTitle'],
    ['placeholder', 'i18nPlaceholder'],
    ['aria-label', 'i18nAria']
  ] as const) {
    for (const el of root.querySelectorAll<HTMLElement>(`[data-${attr === 'aria-label' ? 'i18n-aria' : 'i18n-' + attr}]`)) {
      const key = el.dataset[data]
      if (key) el.setAttribute(attr, t(key))
    }
  }
}
