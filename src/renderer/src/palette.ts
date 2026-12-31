import { getLang, t } from '@shared/i18n'
import { en } from '@shared/locales/en'
import { fold } from '@shared/textmatch'
import { closeMenu, svgIcon } from './menu'
import { isDialogOpen } from './dialog'
import { leave } from './motion'

/**
 * コマンドパレット (Ctrl+K / Ctrl+Shift+P): every command, the open tabs, pinned / recent folders and the drives in
 * one box. Typing narrows by a fuzzy match (letters in order, word starts and runs score higher); a command is also
 * found by its name in the other language (「コピー」 by "copy" and the other way round). Commands used recently come
 * first. A typed path offers to go there.
 */
export interface PaletteItem {
  /** stable id for the recently-used ranking */
  id: string
  label: string
  /** second line / dim text: a folder's path, a command's group */
  hint?: string
  shortcut?: string
  /** a glyph path (glyphs.ts) or a ready element (a shell icon) */
  icon?: string | Element
  /** more words it answers to */
  keywords?: string[]
  disabled?: boolean
  /** ranked up by this much (よく使うフォルダー: how much the folder is used — F8) */
  boost?: number
  /** Shift+Delete on it: taken out of what put it here (a folder out of the recent / frequent ones — there was no way
   *  to: R5) */
  forget?: () => void
  run(): void
}

export interface PaletteSource {
  items(): PaletteItem[]
  /** an item for going to a typed path, or null when the text does not look like one */
  pathItem(text: string): PaletteItem | null
}

/** The label's key in the other language, as extra words to match: a command labelled t('コピー') is also "Copy". */
export function otherLanguage(key: string): string[] {
  if (getLang() === 'ja') {
    const e = en[key]
    return typeof e === 'string' ? [e] : []
  }
  return [key]
}

/** English → the Japanese key, made when first asked (the table is the other way round) */
let toJa: Map<string, string> | null = null
/**
 * A label built from translated parts ("表示: 大アイコン", "Sort: Date modified") in the other language, part by part:
 * a choice of view or sort was found by its group's name only.
 */
export function otherWords(label: string): string[] {
  const parts = label.split(/:\s*/).filter(Boolean)
  if (getLang() === 'ja') return parts.map((p) => en[p]).filter((x): x is string => typeof x === 'string')
  toJa ??= new Map(Object.entries(en).flatMap(([k, v]): Array<[string, string]> => (typeof v === 'string' ? [[v, k]] : [])))
  return parts.map((p) => toJa!.get(p)).filter((x): x is string => !!x)
}

const MRU_KEY = 'explore-me:palette-mru'
/** rows drawn at most (the commands alone are over 80; tabs, pins, places and drives come on top) */
const SHOW_MAX = 200
function loadMru(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(MRU_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : []
  } catch {
    return []
  }
}
function noteMru(id: string): void {
  try {
    localStorage.setItem(MRU_KEY, JSON.stringify([id, ...loadMru().filter((x) => x !== id)].slice(0, 50)))
  } catch {
    /* ignore */
  }
}

/** Fuzzy score of `q` in `s` (both lower case): -1 when the letters are not all there in order. */
export function fuzzy(q: string, s: string): number {
  if (!q) return 0
  const at = s.indexOf(q)
  if (at >= 0) return 1000 - at * 2 + (at === 0 ? 300 : /[\s\\/_\-.（(]/.test(s[at - 1] ?? '') ? 150 : 0) - s.length * 0.1
  let score = 0
  let prev = -2
  let i = 0
  for (const ch of q) {
    const j = s.indexOf(ch, i)
    if (j < 0) return -1
    score += j === prev + 1 ? 12 : 1
    if (j === 0 || /[\s\\/_\-.（(]/.test(s[j - 1] ?? '')) score += 8
    prev = j
    i = j + 1
  }
  return score - s.length * 0.1
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export interface PaletteSection {
  heading: string
  items: PaletteItem[]
}

/** Empty-query palette layout: Tabs → Pinned and recent folders → Commands (each capped at 12, MRU-ranked, no disabled). */
export function emptyQuerySections(all: PaletteItem[], mru: string[]): PaletteSection[] {
  const rank = (it: PaletteItem): number => {
    const r = mru.indexOf(it.id)
    return it.disabled ? -1 : (r < 0 ? 0 : 60 - r) + (it.boost ?? 0)
  }
  const active = all.filter((it) => !it.disabled)
  const tabs = active.filter((it) => it.id.startsWith('tab:'))
  const folders = active.filter((it) => /^(pin|place|recent|freq|drive):/.test(it.id)).sort((a, b) => rank(b) - rank(a))
  const cmds = active.filter((it) => it.id.startsWith('cmd:') || it.id.startsWith('ws:')).sort((a, b) => rank(b) - rank(a))
  const sections: PaletteSection[] = []
  if (tabs.length) sections.push({ heading: t('タブ'), items: tabs.slice(0, 12) })
  if (folders.length) sections.push({ heading: t('ピン留めと最近のフォルダー'), items: folders.slice(0, 12) })
  if (cmds.length) sections.push({ heading: t('コマンド'), items: cmds.slice(0, 12) })
  return sections
}

let current: { close(): void } | null = null
export function isPaletteOpen(): boolean {
  return !!current
}

/** `placeholder`: what the box says when empty (the folder jump's own words) */
export function openPalette(src: PaletteSource, initial = '', placeholder?: string): void {
  current?.close()
  closeMenu() // an open menu would go on taking the arrows and Enter
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const overlay = el('div', 'pal-overlay')
  const box = el('div', 'pal flyout')
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-modal', 'true')
  box.setAttribute('aria-label', placeholder ?? t('コマンドパレット'))
  const input = el('input', 'pal-input')
  input.spellcheck = false
  input.placeholder = placeholder ?? t('コマンド・タブ・フォルダーを検索（パスを入力して移動）')
  input.value = initial
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-controls', 'pal-list')
  input.setAttribute('aria-expanded', 'true')
  input.setAttribute('aria-autocomplete', 'list')
  input.setAttribute('aria-label', input.placeholder)
  const list = el('div', 'pal-list')
  list.id = 'pal-list'
  list.setAttribute('role', 'listbox')
  const status = el('div', 'pal-status')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.hidden = true
  box.append(input, list, status)
  overlay.append(box)

  let all = src.items()
  const mru = loadMru()
  let shown: PaletteItem[] = []
  let sel = 0
  let totalScored = 0

  const updateStatus = (): void => {
    if (!shown.length) {
      input.removeAttribute('aria-activedescendant')
      status.className = 'pal-empty'
      status.textContent = t('一致するものがありません')
      status.hidden = false
      return
    }
    input.setAttribute('aria-activedescendant', `pal-opt-${sel}`)
    const notes: string[] = []
    if (totalScored > shown.length) notes.push(t('ほか {n} 件（入力して絞り込めます）', { n: totalScored - shown.length }))
    if (shown[sel]?.forget) notes.push(t('Shift+Delete で、この一覧から外します'))
    status.className = 'pal-status'
    status.textContent = notes.join(' / ')
    status.hidden = notes.length === 0
  }

  // the names as they are compared (textmatch.ts fold: ﾌｫﾙﾀﾞｰ finds フォルダー), once per opening
  let foldedAll = all.map((it) => ({ label: fold(it.label), keys: (it.keywords ?? []).map((k) => fold(k)) }))
  const render = (fresh = false): void => {
    const q = fold(input.value.trim())
    const rank = (it: PaletteItem): number => {
      const r = mru.indexOf(it.id)
      // (one used lately that cannot run now does not come first: Enter on it did nothing)
      return it.disabled ? -1 : (r < 0 ? 0 : 60 - r) + (it.boost ?? 0)
    }
    interface Section { heading: string; items: PaletteItem[] }
    const sections: Section[] = []
    if (!q) {
      sections.push(...emptyQuerySections(all, mru))
      totalScored = all.filter((it) => !it.disabled).length
    } else {
      const scored: Array<{ it: PaletteItem; s: number }> = []
      all.forEach((it, n) => {
        // letters-in-order matching only for names; a path must contain the text as typed (scattered letters
        // turn up somewhere in almost any long path)
        let best = fuzzy(q, foldedAll[n].label)
        for (const l of foldedAll[n].keys) {
          const s = l.length > 32 || l.includes('\\') ? (l.includes(q) ? fuzzy(q, l) - 200 : -1) : fuzzy(q, l)
          best = Math.max(best, s)
        }
        if (best >= 0) scored.push({ it, s: best })
      })
      scored.sort((a, b) => b.s + rank(b.it) - (a.s + rank(a.it)))
      totalScored = scored.length
      sections.push({ heading: '', items: scored.slice(0, SHOW_MAX).map((x) => x.it) })
    }
    const p = src.pathItem(input.value.trim())
    if (p) {
      if (!sections.length) sections.push({ heading: '', items: [] })
      sections[0].items.unshift(p)
    }
    shown = sections.flatMap((sec) => sec.items)
    sel = Math.min(sel, Math.max(0, shown.length - 1))
    // the highlight on one that can run (a dimmed one first: Enter did nothing) — as the list is made, not when the
    // arrows go onto a dimmed one on purpose
    if (fresh && shown[sel]?.disabled) {
      const ok = shown.findIndex((x) => !x.disabled)
      if (ok >= 0) sel = ok
    }
    list.replaceChildren()
    let i = -1
    for (const sec of sections) {
      let host: HTMLElement = list
      if (sec.heading) {
        const group = el('div', 'pal-group')
        group.setAttribute('role', 'group')
        group.setAttribute('aria-label', sec.heading)
        const hd = el('div', 'pal-head', sec.heading)
        hd.setAttribute('role', 'presentation')
        group.append(hd)
        list.append(group)
        host = group
      }
      for (const it of sec.items) {
        i += 1
        const row = el('div', 'pal-item' + (i === sel ? ' sel' : '') + (it.disabled ? ' disabled' : ''))
        row.id = `pal-opt-${i}`
        row.setAttribute('role', 'option')
        row.setAttribute('aria-selected', String(i === sel))
        if (it.disabled) row.setAttribute('aria-disabled', 'true')
        const ic = el('span', 'pal-icon')
        if (typeof it.icon === 'string') ic.append(svgIcon(it.icon))
        else if (it.icon) ic.append(it.icon.cloneNode(true))
        const text = el('span', 'pal-text')
        text.append(el('span', 'pal-label', it.label))
        if (it.hint) text.append(el('span', 'pal-hint', it.hint))
        row.append(ic, text)
        if (it.shortcut) row.append(el('span', 'pal-key', it.shortcut))
        row.addEventListener('mousemove', () => {
          if (sel === i) return
          sel = i
          const rows = [...list.querySelectorAll<HTMLElement>('.pal-item')]
          rows.forEach((r, k) => {
            r.classList.toggle('sel', k === i)
            r.setAttribute('aria-selected', String(k === i))
          })
          updateStatus()
        })
        row.addEventListener('click', () => run(i))
        host.append(row)
      }
    }
    updateStatus()
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
  }

  const close = (): void => {
    leave(overlay)
    document.removeEventListener('keydown', onKey, true)
    current = null
    if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true })
  }
  const run = (i: number): void => {
    const it = shown[i]
    if (!it || it.disabled) return
    close()
    noteMru(it.id)
    it.run()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.isComposing || e.keyCode === 229) return
    // a dialog that came up over the palette (a command's question, a failure) owns the keyboard: its Enter must
    // not also run the palette's highlighted command
    if (isDialogOpen()) return
    const move = (d: number): void => {
      e.preventDefault()
      e.stopPropagation()
      if (!shown.length) return
      // ↑↓ go round from one end to the other; a page stops at the ends (a jump past an end landed on a row that
      // did not exist — nothing selected, Enter did nothing — or went round to somewhere unexpected)
      sel = Math.abs(d) === 1 ? (sel + d + shown.length) % shown.length : Math.max(0, Math.min(shown.length - 1, sel + d))
      render()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      run(sel)
    } else if (e.key === 'Delete' && e.shiftKey && !e.ctrlKey && !e.altKey && shown[sel]?.forget) {
      e.preventDefault()
      e.stopPropagation()
      const it = shown[sel]
      it.forget!()
      const at = all.indexOf(it)
      if (at >= 0) {
        all = all.filter((_, k) => k !== at)
        foldedAll = foldedAll.filter((_, k) => k !== at)
      }
      render()
    } else if (e.key === 'ArrowDown') move(1)
    else if (e.key === 'ArrowUp') move(-1)
    else if (e.key === 'PageDown') move(8)
    else if (e.key === 'PageUp') move(-8)
    // Tab / Shift+Tab move through the list as ↓ ↑ do (Tab left the box, and nothing typed went in any more)
    else if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) move(e.shiftKey ? -1 : 1)
    else e.stopPropagation() // typing goes to the box, not to the window's shortcuts
  }
  input.addEventListener('input', () => {
    sel = 0
    render(true)
  })
  // (the press's own focusing held back, as クイックルック's: the backdrop goes, and the keyboard went to <body>)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target !== overlay) return
    e.preventDefault()
    close()
  })
  document.addEventListener('keydown', onKey, true)
  document.body.append(overlay)
  current = { close }
  render(true)
  input.focus()
  input.select()
}
