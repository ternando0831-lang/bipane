// コピー先… / 移動先…: a place picked from the ones at hand — the other pane, the open tabs, the pins, the recent folders,
// the drives — or a path typed (resolved as the address bar does), or browsed for. Explorer's "Copy to / Move to",
// with the places this app knows instead of a tree to dig through.
import { t } from '@shared/i18n'
import { fold } from '@shared/textmatch'
import { api } from './api'
import { modal } from './dialog'
import { baseName, stubEntry } from './format'
import { iconEl } from './icons'
import { looksLikePath, resolveDestPickerRow, type DestPickerRow } from './pane-logic'

export interface DestChoice {
  path: string
  name: string
  /** the heading it comes under (反対側のペイン, 開いているタブ…) */
  group: string
}

/** picked this session, newest first: offered on top the next time */
const lastPicked: string[] = []
const LAST_MAX = 5

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * Ask where the items go. `choices`: the places to offer, in order (each place once, under the first heading it comes
 * under); `base`: what a relative path typed is taken against; `skip`: a place picked before that is no place for these
 * items (the folder they are in). Null when cancelled.
 */
export async function pickDestination(kind: 'copy' | 'move', choices: DestChoice[], base: string, skip: (path: string) => boolean = () => false): Promise<string | null> {
  const seen = new Set<string>()
  const all: DestChoice[] = []
  const recent = lastPicked.filter((p) => !skip(p)).map((p) => ({ path: p, name: baseName(p) || p, group: t('最近の行き先') }))
  for (const c of [...recent, ...choices]) {
    const k = c.path.toLowerCase().replace(/\\+$/, '')
    if (seen.has(k)) continue
    seen.add(k)
    all.push(c)
  }
  const input = el('input', 'input dp-input')
  input.placeholder = t('名前で絞り込むか、パスを入力')
  input.spellcheck = false
  input.setAttribute('aria-label', t('行き先'))
  const list = el('div', 'dp-list')
  list.setAttribute('role', 'listbox')
  list.id = 'dp-list'
  input.setAttribute('aria-controls', list.id)
  const note = el('div', 'dialog-hint')
  note.hidden = true
  let rows: Array<{ el: HTMLElement; row: DestPickerRow<DestChoice> }> = []
  let at = 0
  let picked: string | null = null
  let close: (v: string) => void = () => undefined

  const highlight = (): void => {
    rows.forEach((r, i) => {
      r.el.classList.toggle('on', i === at)
      r.el.setAttribute('aria-selected', String(i === at))
    })
    const on = rows[at]
    if (on) {
      on.el.scrollIntoView({ block: 'nearest' })
      input.setAttribute('aria-activedescendant', on.el.id)
    } else input.removeAttribute('aria-activedescendant')
  }
  const render = (): void => {
    const typed = input.value.trim()
    const pathTyped = !!typed && looksLikePath(typed)
    // a path typed: the places are not narrowed by it; insert a dedicated top row for the typed path so
    // arrowing / clicking a candidate below unambiguously picks that candidate instead of the typed path
    const q = typed && !pathTyped ? fold(typed) : ''
    const out: HTMLElement[] = []
    rows = []
    if (pathTyped) {
      const r = el('div', 'dp-row')
      r.id = 'dp-row-0'
      r.setAttribute('role', 'option')
      r.title = typed
      const text = el('div', 'dp-text')
      text.append(el('div', 'dp-name', t('入力したパスへ: {path}', { path: typed })), el('div', 'dp-path', typed))
      r.append(iconEl(stubEntry(typed, true, 0, true), 16), text)
      r.addEventListener('mousedown', (e) => e.preventDefault())
      r.addEventListener('click', () => {
        at = 0
        highlight()
      })
      r.addEventListener('dblclick', () => {
        at = 0
        close('ok')
      })
      rows.push({ el: r, row: { kind: 'typed', typed } })
      out.push(r)
    }
    let group = ''
    for (const c of all) {
      if (q && !fold(`${c.name}\n${c.path}`).includes(q)) continue
      if (c.group !== group) out.push(el('div', 'dp-group', (group = c.group)))
      const r = el('div', 'dp-row')
      r.id = `dp-row-${rows.length}`
      r.setAttribute('role', 'option')
      r.title = c.path
      const text = el('div', 'dp-text')
      text.append(el('div', 'dp-name', c.name), el('div', 'dp-path', c.path))
      r.append(iconEl(stubEntry(c.path, true, 0, true), 16), text)
      const i = rows.length
      // (the keyboard stays in the box: a click picks the row, a double click goes)
      r.addEventListener('mousedown', (e) => e.preventDefault())
      r.addEventListener('click', () => {
        at = i
        highlight()
      })
      r.addEventListener('dblclick', () => {
        picked = c.path
        close('ok')
      })
      rows.push({ el: r, row: { kind: 'choice', path: c.path, item: c } })
      out.push(r)
    }
    if (!rows.length) out.push(el('div', 'dp-empty', t('一致する場所はありません')))
    list.replaceChildren(...out)
    at = Math.max(0, Math.min(at, rows.length - 1))
    highlight()
  }
  input.addEventListener('input', () => {
    at = 0
    note.hidden = true
    render()
  })
  input.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : e.key === 'PageDown' ? 8 : e.key === 'PageUp' ? -8 : 0
    if (!step || !rows.length) return
    e.preventDefault()
    at = Math.max(0, Math.min(rows.length - 1, at + step))
    highlight()
  })

  const r = await modal({
    title: kind === 'copy' ? t('コピー先を選ぶ') : t('移動先を選ぶ'),
    className: 'dest-picker',
    body: (c) => {
      c.append(input, note, list)
      render()
    },
    buttons: [
      { label: kind === 'copy' ? t('コピー') : t('移動'), value: 'ok', primary: true },
      { label: t('参照…'), value: 'browse' },
      { label: t('キャンセル'), value: 'cancel' }
    ],
    initialFocus: () => input,
    controller: (fn) => (close = fn),
    beforeClose: async (v) => {
      if (v === 'browse') {
        const p = await api.prefs.pickFolder().catch(() => null)
        if (p) picked = p
        return !!p
      }
      if (v !== 'ok' || picked) return true
      const choice = resolveDestPickerRow(
        rows.map((x) => x.row),
        at
      )
      if (!choice) return false
      if (choice.action === 'resolve') {
        // resolved as the address bar does: C:/x, %USERPROFILE%, ~, a path relative to the folder on show
        const got = await api.fs.resolve(choice.typed, base).catch(() => null)
        if (got?.kind === 'dir') {
          picked = got.path
          return true
        }
        note.textContent = got?.kind === 'file' ? t('フォルダーを指定してください') : t('そのフォルダーは見つかりません')
        note.hidden = false
        return false
      }
      picked = choice.path
      return true
    }
  })
  if (r === 'cancel' || !picked) return null
  const at0 = lastPicked.findIndex((p) => p.toLowerCase() === picked!.toLowerCase())
  if (at0 >= 0) lastPicked.splice(at0, 1)
  lastPicked.unshift(picked)
  lastPicked.length = Math.min(lastPicked.length, LAST_MAX)
  return picked
}
