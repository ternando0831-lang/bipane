import type { Entry } from '@shared/types'
import { t } from '@shared/i18n'
import { modal } from './dialog'
import { validateName } from './format'
import { settings } from './state'
import { photoGroups } from './companions'
import { expandSeqPattern, formatSeqNum, numberAlike, usesDate, usesNumber } from './renamepattern'
import { setPressed } from './aria'

export interface RenameOptions {
  /** 撮影日時 into `taken` for these items (the pattern's {date}); resolves once they have it */
  loadDates?: (entries: Entry[]) => Promise<void>
}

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
export async function batchRenameDialog(entries: Entry[], siblings: Entry[], opts: RenameOptions = {}): Promise<RenamePair[] | null> {
  const selected = new Set(entries.map((e) => e.path.toLowerCase()))
  /** {date}: the pictures' times being read (OK waits for them: "{date}" must not become a name) */
  let reading = false
  let open = true
  const others = new Set(siblings.filter((s) => !selected.has(s.path.toLowerCase())).map((s) => s.name.toLowerCase()))
  /** the folder `siblings` were listed from */
  const siblingDir = siblings[0] ? siblings[0].path.slice(0, siblings[0].path.length - siblings[0].name.length).toLowerCase() : ''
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
  f.start.min = '0'
  f.digits.value = '2'
  f.digits.type = 'number'
  f.digits.min = '1'
  f.digits.max = '8'
  for (const c of [f.regex, f.caseSensitive, f.withExt]) c.type = 'checkbox'
  // what was used last time (a pattern made with {date:YYYYMMDD} was typed again every time: R4)
  const last = rememberedRename()
  if (last) {
    mode = last.mode
    f.pattern.value = last.pattern
    f.start.value = String(last.start)
    f.digits.value = String(last.digits)
    f.regex.checked = last.regex
    f.caseSensitive.checked = last.caseSensitive
    f.withExt.checked = last.withExt
  }

  const preview = el('div', 'rn-preview')
  const summary = el('div', 'rn-summary')

  const compute = (): void => {
    const out: RenamePair[] = []
    problems = 0
    preview.replaceChildren()
    const rawStart = f.start.value.trim() === '' ? 0 : Number(f.start.value)
    let n = Number.isFinite(rawStart) ? Math.trunc(rawStart) : 0
    const rawDigits = f.digits.value.trim() === '' ? 0 : Number(f.digits.value)
    const digits = Math.max(0, Math.min(8, Number.isFinite(rawDigits) ? Math.trunc(rawDigits) : 0))
    let re: RegExp | null = null
    // a pattern that is not a regular expression is said as that, at the box (it was "0 件変更 ／ 1 件に問題" with no row
    // marked: nothing told which)
    let badPattern = false
    if (mode === 'replace' && f.search.value) {
      try {
        re = new RegExp(f.regex.checked ? f.search.value : f.search.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), f.caseSensitive.checked ? 'g' : 'gi')
      } catch {
        re = null
        badPattern = true
        problems++
      }
    }
    if (badPattern) f.search.setAttribute('aria-invalid', 'true')
    else f.search.removeAttribute('aria-invalid')
    // 連番: a number (and {date}) per item — per picture with 写真の組, whose raw file and sidecars take its new name
    /** item → its new name without the extension (the ones that go with a picture are not in it) */
    const seqBase = new Map<Entry, string>()
    /** item → the picture it is named with */
    const withPicture = new Map<Entry, Entry>()
    /** items whose {date} is their modified time (no 撮影日時) */
    const byMtime = new Set<Entry>()
    let unread = false
    if (mode === 'seq') {
      const pattern = f.pattern.value
      const wantsDate = usesDate(pattern)
      if (wantsDate) readDates()
      const groups = settings.rawPairs ? photoGroups(entries) : null
      for (const e of entries) {
        const main = groups?.primaryOf.get(e.path.toLowerCase())
        if (main && selected.has(main.path.toLowerCase())) {
          withPicture.set(e, main)
          continue
        }
        const num = formatSeqNum(n++, digits)
        let date: number | null = null
        if (wantsDate) {
          // (not read yet: OK waits — unless nothing can read it, and the modified time stands in)
          if (e.taken === undefined && opts.loadDates) unread = true
          else if (e.taken) date = e.taken
          else {
            date = e.mtime
            byMtime.add(e)
          }
        }
        // one pass, values as they are: a name holding "$&" or "{n}" stays as written
        seqBase.set(e, expandSeqPattern(pattern, { base: splitExt(e).base, num, date }))
      }
      // the same name for several (no {n}: a name typed over the pattern, as in Explorer): numbered as Explorer numbers
      // them, 「旅行 (1)」「旅行 (2)」… — those that would collide (the folder, the name with its extension); a picture's
      // raw file and sidecars take its number with its name
      if (!usesNumber(pattern)) {
        const mains = [...seqBase.keys()]
        const compsOf = new Map<Entry, Entry[]>()
        for (const [comp, main] of withPicture) {
          let list = compsOf.get(main)
          if (!list) compsOf.set(main, (list = []))
          list.push(comp)
        }
        const named = numberAlike(
          mains.map((e) => seqBase.get(e)!),
          (i) => {
            const m = mains[i]
            const base = seqBase.get(m)!
            const mDir = m.path.slice(0, m.path.length - m.name.length)
            const mSplit = splitExt(m)
            const keys = [(mDir + base + mSplit.ext).toLowerCase()]
            for (const c of compsOf.get(m) ?? []) {
              const cDir = c.path.slice(0, c.path.length - c.name.length)
              keys.push((cDir + base + c.name.slice(mSplit.base.length)).toLowerCase())
            }
            return keys
          }
        )
        mains.forEach((e, i) => seqBase.set(e, named[i]))
      }
    }
    // every item's final name first: an item that keeps its name still occupies it, and names may rotate (a ↔ b)
    const finals = entries.map((e) => {
      const { base, ext } = splitExt(e)
      if (mode === 'seq') {
        const main = withPicture.get(e)
        // the picture's new name, and the rest of this one's after the part they share (IMG_0001.CR3.xmp → ….CR3.xmp)
        if (main) return seqBase.get(main)! + e.name.slice(splitExt(main).base.length)
        return seqBase.get(e)! + ext
      }
      if (mode === 'replace') {
        // plain text search: the replacement is plain text too ("$1" only means a group with 正規表現)
        const sub = (s: string): string => (!re ? s : f.regex.checked ? s.replace(re, f.replace.value) : s.replace(re, () => f.replace.value))
        if (f.withExt.checked) return sub(e.name)
        return sub(base) + ext
      }
      return f.prefix.value + base + f.suffix.value + ext
    })
    // names are unique per folder (search hits can come from several)
    const dirOf = (e: Entry): string => e.path.slice(0, e.path.length - e.name.length).toLowerCase()
    const taken = new Map<string, number>()
    entries.forEach((e, i) => {
      const k = dirOf(e) + finals[i].toLowerCase()
      taken.set(k, (taken.get(k) ?? 0) + 1)
    })
    entries.forEach((e, i) => {
      const name = finals[i]
      const row = el('div', 'rn-row')
      row.append(el('span', 'rn-old', e.name), el('span', 'rn-arrow', '→'), el('span', 'rn-new', name))
      if (byMtime.has(e)) row.append(el('span', 'rn-note', t('撮影日時なし: 更新日時')))
      if (name === e.name) row.classList.add('same')
      else {
        let why = validateName(name)
        const key = name.toLowerCase()
        if (!why && (taken.get(dirOf(e) + key) ?? 0) > 1) why = t('同じ名前が重複します')
        // untouched items of the folder the dialog was opened on (other folders are checked when renaming)
        if (!why && dirOf(e) === siblingDir && others.has(key)) why = t('既にある名前です')
        if (why) {
          row.classList.add('conflict')
          row.append(el('span', 'rn-why', why))
          problems++
        } else out.push({ from: e.path, to: e.path.slice(0, e.path.length - e.name.length) + name, name })
      }
      preview.append(row)
    })
    pairs = out
    waiting = unread
    summary.textContent = unread
      ? t('撮影日時を読んでいます…')
      : badPattern
        ? t('正規表現が正しくありません')
        : problems
        ? t('{n} 件変更 ／ {p} 件に問題', { n: out.length, p: problems })
        : t('{n} 件変更', { n: out.length })
    summary.classList.toggle('bad', problems > 0 && !unread)
    if (okBtn) okBtn.disabled = unread || problems > 0 || out.length === 0
  }
  /** {date} needs the pictures' times: read the ones not known yet (once), then work the names out again. */
  let waiting = false
  const readDates = (): void => {
    if (reading || !opts.loadDates) return
    const missing = entries.filter((e) => e.taken === undefined)
    if (!missing.length) return
    reading = true
    void opts
      .loadDates(missing)
      .catch(() => {
        for (const e of missing) e.taken ??= 0 // (not read: their modified time stands in, as for any file without one)
      })
      .finally(() => {
        if (open) compute()
      })
  }

  const r = await modal({
    title: t('まとめて名前を変更（{n} 件）', { n: entries.length }),
    wide: true,
    body: (c) => {
      const tabs = el('div', 'rn-modes')
      const panels: Record<Mode, HTMLElement> = { seq: el('div', 'rn-panel'), replace: el('div', 'rn-panel'), affix: el('div', 'rn-panel') }
      const labels: Array<[Mode, string]> = [
        ['seq', t('連番')],
        ['replace', t('検索と置換')],
        ['affix', t('前後に追加')]
      ]
      const setMode = (m: Mode): void => {
        mode = m
        for (const [k, b] of btns) setPressed(b, k === m)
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
      numbers.append(field(t('開始'), f.start), field(t('桁数'), f.digits))
      panels.seq.append(
        field(t('パターン（{name} = 元の名前、{n} = 番号、{date} = 撮影日時）'), f.pattern),
        // (the date's own form was nowhere on the screen)
        el('div', 'dialog-note rn-hint', t('日時の形は {date:YYYYMMDD_HHmmss} のように書けます（YYYY YY MM DD HH mm ss）')),
        numbers
      )
      panels.replace.append(
        field(t('検索する文字列'), f.search),
        field(t('置換'), f.replace),
        check(t('正規表現'), f.regex),
        check(t('大文字と小文字を区別'), f.caseSensitive),
        check(t('拡張子も対象'), f.withExt)
      )
      panels.affix.append(field(t('先頭に追加'), f.prefix), field(t('末尾に追加（拡張子の前）'), f.suffix))
      c.append(tabs, panels.seq, panels.replace, panels.affix, preview, summary)
      for (const i of Object.values(f)) i.addEventListener('input', compute)
      setMode(mode)
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('変更'), value: 'ok', primary: true }
    ],
    isDisabled: (v) => v === 'ok' && (waiting || problems > 0 || pairs.length === 0),
    initialFocus: () => {
      // the first box of the page on show: the mode remembered from last time may be 置換 or 追加, whose page hides the
      // pattern box — a focus there went nowhere and typing did nothing (R4 review)
      const first = mode === 'replace' ? f.search : mode === 'affix' ? f.prefix : f.pattern
      setTimeout(() => {
        okBtn = preview.closest('.dialog')?.querySelector<HTMLButtonElement>('.btn.primary') ?? null
        compute()
        first.focus()
        first.select()
      }, 0)
      return first
    }
  })
  open = false
  if (r === 'ok') {
    const startRaw = f.start.value.trim()
    const startNum = startRaw !== '' && Number.isFinite(Number(startRaw)) ? Math.max(0, Math.trunc(Number(startRaw))) : 1
    const digitsRaw = f.digits.value.trim()
    const digitsNum = digitsRaw !== '' && Number.isFinite(Number(digitsRaw)) ? Math.max(1, Math.min(8, Math.trunc(Number(digitsRaw)))) : 2
    rememberRename({
      mode,
      pattern: f.pattern.value,
      start: startNum,
      digits: digitsNum,
      regex: f.regex.checked,
      caseSensitive: f.caseSensitive.checked,
      withExt: f.withExt.checked
    })
  }
  return r === 'ok' ? pairs : null
}

/** How the last batch rename was done (not its words to search and replace, nor what was added: those are per job).
 *  A key of its own in the page's storage, as その他の形式で圧縮 keeps its choices. */
interface RenameMemory {
  mode: Mode
  pattern: string
  start: number
  digits: number
  regex: boolean
  caseSensitive: boolean
  withExt: boolean
}
const RENAME_KEY = 'explore-me:rename'
function rememberedRename(): RenameMemory | null {
  try {
    const v = JSON.parse(localStorage.getItem(RENAME_KEY) ?? 'null') as Partial<RenameMemory> | null
    if (!v || typeof v !== 'object') return null
    const mode: Mode = v.mode === 'replace' || v.mode === 'affix' ? v.mode : 'seq'
    return {
      mode,
      pattern: typeof v.pattern === 'string' && v.pattern.length < 400 ? v.pattern : '{name} {n}',
      start: Number.isFinite(v.start) ? Math.max(0, Math.min(1e9, Number(v.start))) : 1,
      digits: Number.isFinite(v.digits) ? Math.max(1, Math.min(9, Number(v.digits))) : 2,
      regex: v.regex === true,
      caseSensitive: v.caseSensitive === true,
      withExt: v.withExt === true
    }
  } catch {
    return null
  }
}
function rememberRename(m: RenameMemory): void {
  try {
    localStorage.setItem(RENAME_KEY, JSON.stringify(m))
  } catch {
    /* no room: next time it starts from the defaults */
  }
}
