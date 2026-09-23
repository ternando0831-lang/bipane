// Picks the UI language before any other module runs (main.ts imports this first), so labels built at module level
// (view names, column titles) already come out in the right language. Switching languages reloads the page.
import { getLang, resolveLang, setLang, t, type LangSetting } from '@shared/i18n'

/** the saved choice, read straight from the persisted state (state.ts is not loaded yet) */
function savedSetting(): LangSetting {
  try {
    const s = JSON.parse(localStorage.getItem('explore-me:state') ?? 'null') as { lang?: unknown } | null
    return s?.lang === 'ja' || s?.lang === 'en' ? s.lang : 'auto'
  } catch {
    return 'auto'
  }
}

export const langSetting: LangSetting = savedSetting()
setLang(resolveLang(langSetting, navigator.language))
document.documentElement.lang = getLang()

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
