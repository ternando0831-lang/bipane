// Keyboard shortcuts as text ("Ctrl+Shift+N", "Alt+←", "F2") and the user's own assignments (設定 → ショートカット).
// The commands and their default keys are commands.ts' list; a command id in `settings.keymap` has its key replaced
// ('' = none). main.ts runs those ahead of the built-in handlers.
import { t } from '@shared/i18n'
import { settings } from './state'

const NAMED: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Delete: 'Delete',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Escape: 'Esc',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert'
}

/**
 * The key combination of a keydown, in the same text the command list uses; null for a lone modifier. Letters and
 * digits by their position (Ctrl+Shift+2 stays "2" whatever the layout puts on Shift), other keys by what they type.
 */
export function comboOf(e: KeyboardEvent): string | null {
  if (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta' || e.key === 'Process' || e.isComposing) return null
  let key: string | null = null
  const code = e.code
  let m: RegExpMatchArray | null
  if ((m = code.match(/^Key([A-Z])$/))) key = m[1]
  else if ((m = code.match(/^(?:Digit|Numpad)(\d)$/))) key = m[1]
  else if (/^F\d{1,2}$/.test(code)) key = code
  else if (NAMED[code]) key = NAMED[code]
  else if (e.key.length === 1) key = e.key.toUpperCase()
  if (!key) return null
  const mods = [e.ctrlKey ? 'Ctrl' : '', e.shiftKey ? 'Shift' : '', e.altKey ? 'Alt' : ''].filter(Boolean)
  return [...mods, key].join('+')
}

/** Whether a combination is worth assigning: a bare letter or digit would take typing (name jump) away. */
export function assignable(combo: string): boolean {
  const parts = combo.split('+')
  const key = parts[parts.length - 1]
  const mods = parts.slice(0, -1)
  if (mods.includes('Ctrl') || mods.includes('Alt')) return true
  return /^F\d{1,2}$/.test(key) || ['Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', 'Space', 'Backspace'].includes(key)
}

/** The key a command runs on now: the user's, else its default (for menus, the palette, tooltips). */
export function keyLabel(id: string, fallback = ''): string {
  const own = settings.keymap[id]
  return own === undefined ? fallback : own
}

/** "（Ctrl+Shift+D）" for a sentence that names a key: the user's own key, or nothing when they took it off. */
export function keyNote(id: string, fallback: string): string {
  const k = keyLabel(id, fallback)
  return k ? t('（{key}）', { key: k }) : ''
}

/** A tooltip with its key: "コピー  Ctrl+C", or the name alone when the command has no key (設定 took it off). */
export function withKey(label: string, key: string): string {
  return key ? `${label}  ${key}` : label
}

/** Same combination, whatever the case of the letters ("ctrl+k" = "Ctrl+K"). */
export function sameCombo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}
