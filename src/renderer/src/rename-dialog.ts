import type { Entry } from '@shared/types'
import { modal } from './dialog'
import { validateName } from './format'

export interface RenamePair {
  from: string
  to: string
  /** new file name (basename) */
  name: string
}

type Mode = 'seq' | 'replace' | 'affix'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

function splitExt(e: Entry): { base: string; ext: string } {
  if (e.isDir) return { base: e.name, ext: '' }
  const i = e.name.lastIndexOf('.')
  return i > 0 ? { base: e.name.slice(0, i), ext: e.name.slice(i) } : { base: e.name, ext: '' }
}

/**
 * 「まとめて名前を変更」: sequential numbering, search & replace, or prefix / suffix, with a live
 * preview that flags invalid names, duplicates and collisions with untouched siblings.
 * Resolves with the pairs that actually change, or null on cancel.
 */
export async function batchRenameDialog(entries: Entry[], siblings: Entry[]): Promise<RenamePair[] | null> {
  const others = new Set(siblings.filter((s) => !entries.includes(s)).map((s) => s.name.toLowerCase()))
  let mode: Mode = 'seq'
  let okBtn: HTMLButtonElement | null = null
  let pairs: RenamePair[] = []
  let problems = 0

  // ---- fields ----
  const f = {
    pattern: el('input', 'input'),
    start: el('input', 'input'),
    digits: el('input', 'input'),
    search: el('input', 'input'),
    replace: el('input', 'input'),
    regex: el('input'),
    caseSensitive: el('input'),
    withExt: el('input'),
    prefix: el('input', 'input'),
    suffix: el('input', 'input')
  }
  f.pattern.value = '{name} {n}'
  f.start.value = '1'
  f.start.type = 'number'
  f.digits.value = '2'
  f.digits.type = 'number'
  for (const c of [f.regex, f.caseSensitive, f.withExt]) c.type = 'checkbox'

  const preview = el('div', 'rn-preview')
  const summary = el('div', 'rn-summary')

  const compute = (): void => {
    const out: RenamePair[] = []
    const seen = new Set<string>()
    problems = 0
    preview.replaceChildren()
    let n = Number(f.start.value) || 0
    const digits = Math.max(0, Math.min(8, Number(f.digits.value) || 0))
    let re: RegExp | null = null
    if (mode === 'replace' && f.search.value) {
      try {
        re = new RegExp(f.regex.checked ? f.search.value : f.search.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), f.caseSensitive.checked ? 'g' : 'gi')
      } catch {
        re = null
        problems++
      }
    }
    for (const e of entries) {
      const { base, ext } = splitExt(e)
      let name: string
      if (mode === 'seq') {
        name = f.pattern.value.replace(/\{name\}/g, base).replace(/\{n\}/g, String(n++).padStart(digits, '0')) + ext
      } else if (mode === 'replace') {
        if (f.withExt.checked) name = re ? e.name.replace(re, f.replace.value) : e.name
        else name = (re ? base.replace(re, f.replace.value) : base) + ext
      } else {
        name = f.prefix.value + base + f.suffix.value + ext
      }
      const row = el('div', 'rn-row')
      row.append(el('span', 'rn-old', e.name), el('span', 'rn-arrow', '→'), el('span', 'rn-new', name))
      let why: string | null = null
      if (name === e.name) row.classList.add('same')
      else {
        why = validateName(name)
        const key = name.toLowerCase()
        if (!why && seen.has(key)) why = '同じ名前が重複します'
        if (!why && others.has(key)) why = '既にある名前です'
        if (why) {
          row.classList.add('conflict')
          row.append(el('span', 'rn-why', why))
          problems++
        } else out.push({ from: e.path, to: e.path.slice(0, e.path.length - e.name.length) + name, name })
      }
      seen.add(name.toLowerCase())
      preview.append(row)
    }
    pairs = out
    summary.textContent = `${out.length} 件変更` + (problems ? ` ／ ${problems} 件に問題` : '')
    summary.classList.toggle('bad', problems > 0)
    if (okBtn) okBtn.disabled = problems > 0 || out.length === 0
  }

  const r = await modal({
    title: `まとめて名前を変更（${entries.length} 件）`,
    wide: true,
    body: (c) => {
      const tabs = el('div', 'rn-modes')
      const panels: Record<Mode, HTMLElement> = { seq: el('div', 'rn-panel'), replace: el('div', 'rn-panel'), affix: el('div', 'rn-panel') }
      const labels: Array<[Mode, string]> = [
        ['seq', '連番'],
        ['replace', '検索と置換'],
        ['affix', '前後に追加']
      ]
      const setMode = (m: Mode): void => {
        mode = m
        for (const [k, b] of btns) b.classList.toggle('on', k === m)
        for (const k of Object.keys(panels) as Mode[]) panels[k].hidden = k !== m
        compute()
      }
      const btns: Array<[Mode, HTMLButtonElement]> = labels.map(([m, l]) => {
        const b = el('button', 'rn-mode', l)
        b.type = 'button'
        b.addEventListener('click', () => setMode(m))
        tabs.append(b)
        return [m, b]
      })
      const field = (label: string, input: HTMLElement): HTMLElement => {
        const w = el('label', 'rn-field')
        w.append(el('span', 'rn-label', label), input)
        return w
      }
      const check = (label: string, input: HTMLInputElement): HTMLElement => {
        const w = el('label', 'rn-check')
        w.append(input, el('span', '', label))
        return w
      }
      const numbers = el('div', 'rn-inline')
      numbers.append(field('開始', f.start), field('桁数', f.digits))
      panels.seq.append(field('パターン（{name} = 元の名前, {n} = 番号）', f.pattern), numbers)
      panels.replace.append(field('検索', f.search), field('置換', f.replace), check('正規表現', f.regex), check('大文字と小文字を区別', f.caseSensitive), check('拡張子も対象', f.withExt))
      panels.affix.append(field('先頭に追加', f.prefix), field('末尾に追加（拡張子の前）', f.suffix))
      c.append(tabs, panels.seq, panels.replace, panels.affix, preview, summary)
      for (const i of Object.values(f)) i.addEventListener('input', compute)
      setMode('seq')
    },
    buttons: [
      { label: 'キャンセル', value: 'cancel' },
      { label: '変更', value: 'ok', primary: true }
    ],
    isDisabled: (v) => v === 'ok' && (problems > 0 || pairs.length === 0),
    initialFocus: () => {
      setTimeout(() => {
        okBtn = document.querySelector<HTMLButtonElement>('.dialog.wide .btn.primary')
        compute()
        f.pattern.focus()
        f.pattern.select()
      }, 0)
      return f.pattern
    }
  })
  return r === 'ok' ? pairs : null
}
