import type { ConflictInfo, ConflictPolicy } from '@shared/types'
import { t } from '@shared/i18n'
import { timeOrder } from '@shared/compare'
import { formatDate, formatSize } from './format'
import { closeMenu } from './menu'
import { tune } from './tune'
import { TUNING } from '@shared/tuning'
import { EASE, leave, motionOk } from './motion'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export interface ModalOpts {
  title: string
  body: (content: HTMLElement) => void
  /** wider box for tables / previews */
  wide?: boolean
  buttons: Array<{ label: string; value: string; primary?: boolean; danger?: boolean }>
  initialFocus?: () => HTMLElement | null
  /** Keyboard Enter must respect a disabled primary button */
  isDisabled?: (value: string) => boolean
  /** a class of its own for the box (a panel's size and layout) */
  className?: string
  /** hands the body a way to close the dialog itself (a row's 場所を開く in a list), with the value to resolve with */
  controller?: (close: (value: string) => void) => void
  /** Asked before the dialog closes with a value other than 'cancel' (a button, Enter): false keeps it open (a password
   *  checked in the main process that did not open the archive). The buttons are off while it answers. */
  beforeClose?: (value: string) => Promise<boolean> | boolean
  /** It comes up on its own (a question at start-up, the report of a copy that ran in the background), not from what the
   *  user just did: Enter does not press the primary button until the user has turned to it (a Tab, a click) — an Enter
   *  meant for something else answered "共有する" or "再試行" unasked (R4) */
  passive?: boolean
}

/** Open dialogs, bottom first. Only the top one reacts to keys: every dialog listens on `document` in the capture
 *  phase, so without this the one opened first (underneath) would take Enter / Esc meant for an alert on top. */
const stack: HTMLElement[] = []
let dialogSeq = 0
export function isDialogOpen(): boolean {
  return stack.length > 0
}

export function modal(opts: ModalOpts): Promise<string> {
  // a menu left open underneath would go on taking the arrows and Enter meant for this dialog
  closeMenu()
  return new Promise((resolve) => {
    const overlay = el('div', 'overlay')
    const box = el('div', 'dialog acrylic' + (opts.wide ? ' wide' : '') + (opts.className ? ' ' + opts.className : ''))
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    const main = el('div', 'dialog-main')
    const title = el('div', 'dialog-title', opts.title)
    title.id = `dialog-title-${++dialogSeq}`
    box.setAttribute('aria-labelledby', title.id) // a screen reader names the dialog by its title
    main.append(title)
    const content = el('div', 'dialog-body')
    opts.body(content)
    // and describes it by what it says first: a question's words were not read out with its title (R5)
    const said = content.querySelector<HTMLElement>('.dialog-text, p')
    if (said) {
      said.id ||= `dialog-text-${dialogSeq}`
      box.setAttribute('aria-describedby', said.id)
    }
    main.append(content)
    box.append(main)
    const row = el('div', 'dialog-buttons')
    // whatever had the keyboard (usually a file list) gets it back when the dialog goes away
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    let closed = false
    let checking = false
    const shut = (v: string): void => {
      if (closed) return
      closed = true
      leave(overlay)
      const at = stack.indexOf(box)
      if (at >= 0) stack.splice(at, 1)
      document.removeEventListener('keydown', onKey, true)
      // (also into a dialog still open under this one: a question over 操作の履歴 gave the keyboard to <body>, and the
      // next Tab went to the panel's first tab, far from the row it was on)
      if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true })
      resolve(v)
    }
    const close = (v: string): void => {
      // (cancel goes at once, also while a check is running: the user need not wait for it)
      if (closed || (checking && v !== 'cancel')) return
      if (!opts.beforeClose || v === 'cancel') return shut(v)
      checking = true
      const buttons = [...row.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.dataset['value'] !== 'cancel')
      const was = buttons.map((b) => b.disabled)
      for (const b of buttons) b.disabled = true
      void Promise.resolve()
        .then(() => opts.beforeClose!(v))
        .catch(() => false)
        .then((ok) => {
          checking = false
          buttons.forEach((b, i) => (b.disabled = was[i]))
          if (ok) shut(v)
        })
    }
    opts.controller?.(close)
    // Windows order: the primary action comes first, cancel last
    const ordered = [...opts.buttons.filter((b) => b.primary), ...opts.buttons.filter((b) => !b.primary)]
    for (const b of ordered) {
      const btn = el('button', 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''), b.label)
      btn.dataset['value'] = b.value
      btn.addEventListener('click', () => close(b.value))
      row.append(btn)
    }
    box.append(row)
    overlay.append(box)
    let engaged = !opts.passive
    box.addEventListener('pointerdown', () => (engaged = true))
    const onKey = (ev: KeyboardEvent): void => {
      if (stack[stack.length - 1] !== box) return // a dialog on top of this one owns the keyboard
      // a key consumed by the IME (Japanese conversion) must not confirm or cancel the dialog
      if (ev.isComposing || ev.keyCode === 229) return
      if (ev.key === 'Enter' && !engaged) {
        // (a passive dialog: not answered by an Enter typed for something else)
        ev.preventDefault()
        ev.stopImmediatePropagation()
        return
      }
      if (ev.key === 'Tab') {
        engaged = true
        // keep the focus inside the dialog (the list underneath must not receive typing)
        const f = [...box.querySelectorAll<HTMLElement>('button, input, textarea, select, [tabindex]:not([tabindex="-1"])')].filter(
          (x) => !(x as HTMLButtonElement).disabled && x.offsetParent !== null
        )
        if (!f.length) return
        const i = f.indexOf(document.activeElement as HTMLElement)
        const next = ev.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : i < 0 || i === f.length - 1 ? 0 : i + 1
        ev.preventDefault()
        ev.stopImmediatePropagation()
        f[next].focus()
        return
      }
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopImmediatePropagation()
        close('cancel')
      } else if (ev.key === 'Enter' && !(ev.target instanceof HTMLTextAreaElement)) {
        // Enter on a focused button activates that button, not the primary one
        if (ev.target instanceof HTMLButtonElement && box.contains(ev.target)) return
        const primary = opts.buttons.find((b) => b.primary)
        if (primary && !opts.isDisabled?.(primary.value)) {
          ev.preventDefault()
          ev.stopImmediatePropagation()
          close(primary.value)
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    stack.push(box)
    document.body.append(overlay)
    // (a passive one holds the keyboard on itself, on no button: Space would press that one)
    if (opts.passive) box.tabIndex = -1
    const f = opts.passive ? box : (opts.initialFocus?.() ?? (row.querySelector('.primary') as HTMLElement | null) ?? (row.firstElementChild as HTMLElement))
    f?.focus()
  })
}

let hintSeq = 0

/**
 * Text prompt. With `validate`, the reason is shown under the field while typing and OK stays disabled
 * until the value is acceptable.
 */
export async function prompt(
  title: string,
  initial = '',
  selectRange?: [number, number],
  validate?: (value: string) => string | null
): Promise<string | null> {
  let input!: HTMLInputElement
  let hint!: HTMLElement
  let okBtn: HTMLButtonElement | null = null
  let problem: string | null = validate ? validate(initial) : null
  const hintId = `dialog-hint-${++hintSeq}`
  const check = (): void => {
    problem = validate ? validate(input.value) : null
    hint.textContent = problem ?? ''
    hint.hidden = !problem
    if (problem) {
      input.setAttribute('aria-invalid', 'true')
      input.setAttribute('aria-describedby', hintId)
    } else {
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-describedby')
    }
    if (okBtn) okBtn.disabled = !!problem
  }
  const r = await modal({
    title,
    body: (c) => {
      input = el('input', 'input')
      input.value = initial
      hint = el('div', 'dialog-hint')
      hint.id = hintId
      hint.setAttribute('role', 'alert')
      hint.hidden = true
      c.append(input, hint)
      if (validate) input.addEventListener('input', check)
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('OK'), value: 'ok', primary: true }
    ],
    isDisabled: (v) => v === 'ok' && !!problem,
    initialFocus: () => {
      setTimeout(() => {
        okBtn = input.closest('.dialog')?.querySelector<HTMLButtonElement>('.btn.primary') ?? null
        check()
        input.focus()
        if (selectRange) input.setSelectionRange(selectRange[0], selectRange[1])
        else input.select()
      }, 0)
      return input
    }
  })
  return r === 'ok' ? input.value : null
}

/** A password box (what is typed is not shown; no suggestions, no spelling marks) with its label above it. */
export function passwordField(label: string): { root: HTMLElement; input: HTMLInputElement } {
  const root = el('label', 'rn-field')
  const input = el('input', 'input')
  input.type = 'password'
  input.autocomplete = 'off'
  input.spellcheck = false
  root.append(el('span', 'rn-label', label), input)
  return { root, input }
}

/** 「パスワードを表示」: the password boxes show what was typed while it is checked. */
export function showPasswordToggle(inputs: HTMLInputElement[]): HTMLElement {
  const row = el('label', 'rn-check')
  const box = el('input')
  box.type = 'checkbox'
  box.addEventListener('change', () => {
    for (const i of inputs) i.type = box.checked ? 'text' : 'password'
  })
  row.append(box, el('span', '', t('パスワードを表示')))
  return row
}

/**
 * The password of an archive, tried (`check`: the main process opens the archive with it) before the dialog closes: a
 * wrong one is said under the box and the dialog stays. True once one opened it; false when the user gave up.
 */
export async function passwordPrompt(
  title: string,
  message: string,
  check: (password: string) => Promise<string | null>,
  note = ''
): Promise<boolean> {
  let input!: HTMLInputElement
  let hint!: HTMLElement
  const hintId = `dialog-hint-${++hintSeq}`
  const r = await modal({
    title,
    body: (c) => {
      c.append(el('p', 'dialog-text', message))
      const f = passwordField(t('パスワード'))
      input = f.input
      hint = el('div', 'dialog-hint')
      hint.id = hintId
      hint.setAttribute('role', 'alert')
      hint.hidden = true
      c.append(f.root, showPasswordToggle([input]), hint)
      if (note) c.append(el('p', 'dialog-note', note))
      input.addEventListener('input', () => {
        hint.hidden = true
        input.removeAttribute('aria-invalid')
        input.removeAttribute('aria-describedby')
      })
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('OK'), value: 'ok', primary: true }
    ],
    isDisabled: (v) => v === 'ok' && !input.value,
    initialFocus: () => input,
    beforeClose: async () => {
      if (!input.value) return false
      hint.hidden = false
      hint.classList.add('pending')
      hint.setAttribute('role', 'status')
      hint.textContent = t('確かめています…')
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-describedby')
      const problem = await check(input.value)
      hint.classList.remove('pending')
      if (!problem) return true
      hint.setAttribute('role', 'alert')
      hint.textContent = problem
      input.setAttribute('aria-invalid', 'true')
      input.setAttribute('aria-describedby', hintId)
      input.focus()
      input.select()
      return false
    }
  })
  return r === 'ok'
}

export async function confirm(title: string, message: string, okLabel = t('OK'), danger = false): Promise<boolean> {
  const r = await modal({
    title,
    body: (c) => c.append(el('p', 'dialog-text', message)),
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: okLabel, value: 'ok', primary: true, danger }
    ]
  })
  return r === 'ok'
}

export async function alert(title: string, message: string): Promise<void> {
  await modal({
    title,
    body: (c) => c.append(el('p', 'dialog-text', message)),
    buttons: [{ label: t('OK'), value: 'ok', primary: true }]
  })
}

/**
 * The names already taken where items are going. With the details (`ConflictInfo`), each row compares the incoming
 * item with the one there (size, date, which is newer) as Explorer's 「ファイルの置換またはスキップ」 does, and
 * 「新しい方だけ上書き」 replaces only what is older.
 */
/** The conflict dialog's answer: one way for all, and (項目ごとに選ぶ) a way of each name's own, by lower-cased name */
export interface ConflictChoice {
  policy: ConflictPolicy
  each?: Map<string, ConflictPolicy>
}

/** A conflict's row: the name, then both sides' size and date (files), or what merging does (folders) */
function conflictRow(x: string | ConflictInfo): HTMLLIElement {
  const info = typeof x === 'string' ? null : x
  const li = el('li', 'conflict-row')
  li.append(el('span', 'conflict-name', typeof x === 'string' ? x : x.name))
  if (info && !info.src.isDir && !info.dest.isDir) {
    const side = (label: string, s: ConflictInfo['src'], newer: boolean): HTMLElement => {
      const d = el('span', 'conflict-side' + (newer ? ' newer' : ''))
      d.append(el('span', 'conflict-label', label), el('span', '', `${formatSize(s.size)} · ${formatDate(s.mtime)}`))
      if (newer) d.append(el('span', 'conflict-badge', t('新しい')))
      return d
    }
    // (the 2 seconds 新しい方だけ上書き and フォルダーの比較 go by: @shared/compare)
    const newer = timeOrder(info.src.mtime, info.dest.mtime)
    li.append(side(t('入ってくる項目'), info.src, newer > 0), side(t('既にある項目'), info.dest, newer < 0))
  } else if (info?.src.isDir && info.dest.isDir) {
    // and how many of the files in it meet one of their name (it said only "merged": R5)
    const n = info.inner
    li.append(
      el(
        'span',
        'conflict-note muted',
        !n
          ? t('フォルダーの中身を統合します')
          : !n.same && !n.more
            ? t('フォルダーの中身を統合します（同じ名前のファイルはありません）')
            : n.more
              ? t('フォルダーの中身を統合します（同じ名前のファイル {n} 個以上）', { n: n.same.toLocaleString() })
              : t('フォルダーの中身を統合します（同じ名前のファイル {n} 個）', { n: n.same.toLocaleString() })
      )
    )
  } else if (info) li.append(el('span', 'conflict-note muted', t('種類が違うため、上書きできません')))
  return li
}

export async function conflict(items: Array<string | ConflictInfo>, destDir: string, note = ''): Promise<ConflictChoice | null> {
  const infos = items.map((x) => (typeof x === 'string' ? null : x))
  // 新しい方だけ上書き for folders too: they merge, and the files inside are compared by date (fsops.ts does that) — it
  // was offered only when a file met a file, and a backup copied again to a USB stick could not use it
  const anyInfo = infos.some(Boolean)
  const anyFolder = infos.some((x) => x?.src.isDir && x.dest.isDir)
  for (;;) {
    const r = await modal({
      title: t('同じ名前の項目があります'),
      wide: infos.some(Boolean),
      body: (c) => {
        c.append(el('p', 'dialog-text', t('{dest} に既に存在します:', { dest: destDir })))
        // (a drive without a recycle bin: what 上書き replaces is gone for good there — 上書きした側をごみ箱へ can't keep it)
        if (note) c.append(el('p', 'dialog-note', note))
        if (anyFolder) c.append(el('p', 'dialog-note', t('フォルダーは中身を統合します。［新しい方だけ上書き］は、中のファイルを日時で比べます。')))
        const ul = el('ul', 'dialog-list conflict-list')
        for (const x of items.slice(0, 8)) ul.append(conflictRow(x))
        if (items.length > 8) ul.append(el('li', 'muted', t('…他 {n} 件', { n: items.length - 8 })))
        c.append(ul)
      },
      buttons: [
        { label: t('上書き'), value: 'overwrite', primary: true, danger: true },
        ...(anyInfo ? [{ label: t('新しい方だけ上書き'), value: 'newer' }] : []),
        { label: t('両方残す'), value: 'rename' },
        { label: t('スキップ'), value: 'skip' },
        // (one way for them all only: the user's choice 2026-10-21 — one to replace, one to keep, could not be had)
        ...(anyInfo && items.length > 1 ? [{ label: t('項目ごとに選ぶ…'), value: 'each' }] : []),
        { label: t('キャンセル'), value: 'cancel' }
      ]
    })
    if (r === 'cancel') return null
    if (r !== 'each') return { policy: r as ConflictPolicy }
    const each = await chooseEach(infos.filter((x): x is ConflictInfo => !!x), destDir)
    // (戻る: the dialog for all again)
    if (each) return { policy: 'overwrite', each }
  }
}

/** 項目ごとに選ぶ: each name taken, with what to do about it; null: back */
async function chooseEach(infos: ConflictInfo[], destDir: string): Promise<Map<string, ConflictPolicy> | null> {
  const picks: Array<{ name: string; sel: HTMLSelectElement }> = []
  const all = (p: ConflictPolicy): void => {
    for (const x of picks) if ([...x.sel.options].some((o) => o.value === p)) x.sel.value = p
  }
  const r = await modal({
    title: t('同じ名前の項目をひとつずつ選ぶ'),
    wide: true,
    className: 'conflict-each',
    body: (c) => {
      c.append(el('p', 'dialog-text', t('{dest} に既にある項目ごとに、どうするかを選びます。', { dest: destDir })))
      const quick = el('div', 'conflict-quick')
      for (const [p, label] of [
        ['overwrite', t('すべて上書き')],
        ['skip', t('すべてスキップ')],
        ['rename', t('すべて両方残す')]
      ] as Array<[ConflictPolicy, string]>) {
        const b = el('button', 'btn', label)
        b.type = 'button'
        b.addEventListener('click', () => all(p))
        quick.append(b)
      }
      const ul = el('ul', 'dialog-list conflict-list conflict-each-list')
      for (const info of infos) {
        const li = conflictRow(info)
        const sel = el('select', 'input conflict-pick')
        sel.setAttribute('aria-label', info.name)
        // (a file and a folder of one name: neither replaces the other)
        const same = info.src.isDir === info.dest.isDir
        const options: Array<[ConflictPolicy, string]> = [
          ...(same
            ? ([
                ['overwrite', t('上書き')],
                ['newer', t('新しい方だけ上書き')]
              ] as Array<[ConflictPolicy, string]>)
            : []),
          ['rename', t('両方残す')],
          ['skip', t('スキップ')]
        ]
        for (const [v, label] of options) {
          const o = el('option', '', label)
          o.value = v
          sel.append(o)
        }
        sel.value = same ? 'overwrite' : 'rename'
        li.append(sel)
        picks.push({ name: info.name, sel })
        ul.append(li)
      }
      c.append(quick, ul)
    },
    buttons: [
      { label: t('OK'), value: 'ok', primary: true },
      { label: t('戻る'), value: 'cancel' }
    ]
  })
  if (r !== 'ok') return null
  return new Map(picks.map((x) => [x.name.toLowerCase(), x.sel.value as ConflictPolicy]))
}

// Toasts come and go in a stack: the others make room for a new one and close up after one that left, instead of
// jumping by its height (the gap between two goes with it: styles.css `#toasts { gap: 8px }`)
const TOAST_GAP = 8
const folded = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: `-${TOAST_GAP}px`, borderTopWidth: '0px', borderBottomWidth: '0px' }
const unfolded = (root: HTMLElement): Keyframe => {
  const cs = getComputedStyle(root)
  return { height: cs.height, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, marginTop: '0px', borderTopWidth: cs.borderTopWidth, borderBottomWidth: cs.borderBottomWidth }
}
function showToast(root: HTMLElement): void {
  const stack = document.getElementById('toasts')!
  const others = !!stack.querySelector('.toast:not(.leaving)')
  stack.prepend(root) // (the stack is column-reverse: first = drawn last, at the bottom)
  if (!others || !motionOk()) return
  root.style.overflow = 'hidden'
  const done = (): void => void (root.style.overflow = '')
  root.animate([folded, unfolded(root)], { duration: 167, easing: EASE }).finished.then(done, done)
}
/** A toast whose time is up, or that was answered: it fades and the stack closes over it */
function hideToast(root: HTMLElement): void {
  if (root.classList.contains('leaving')) return
  root.inert = true
  for (const b of root.querySelectorAll<HTMLButtonElement>('button')) b.disabled = true
  if (!root.isConnected || !motionOk()) return root.remove()
  root.classList.add('leaving')
  const gone = (): void => root.remove()
  // (the fade at an even pace, as the other things that leave: on the fold's curve it was over within a frame)
  root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 83, easing: 'linear', fill: 'forwards' })
  root.animate([unfolded(root), folded], { duration: 167, easing: EASE, fill: 'forwards' }).finished.then(gone, gone)
}

/** Short non-modal notice (no progress bar), e.g. 「元に戻しました」. */
export function infoToast(message: string, ms?: number): void {
  const root = el('div', 'toast acrylic info')
  root.append(el('div', 'toast-label', message))
  showToast(root)
  // long enough to read (a sentence of 30 characters went in 1.8 s), and held while the pointer is on it, as the
  // 元に戻す toast is. A time given (「パスをコピーしました」 1.5 s) goes with 高度な設定 → 完了の通知を出しておく時間 too, as
  // its default (1.8 s) is to the one set — it named them and changed none of them (R5)
  const time = ms !== undefined ? Math.round((ms * tune.doneToastS) / TUNING.doneToastS.def) : Math.min(6000, Math.max(tune.doneToastS * 1000, 1200 + [...message].length * 70))
  let timer = window.setTimeout(() => hideToast(root), time)
  root.addEventListener('mouseenter', () => clearTimeout(timer))
  root.addEventListener('mouseleave', () => {
    if (root.classList.contains('leaving')) return
    clearTimeout(timer)
    timer = window.setTimeout(() => hideToast(root), 1500)
  })
}

/** A notice that stays until acted on or dismissed (e.g. an update ready to install) — or, with `ms`, goes after that
 *  long (a hint). The same notice again takes the old one's place rather than piling up under it. */
// a press on a toast's button (元に戻す, 中止, 再起動して更新…) leaves the keyboard where it was — the list, クイックルック:
// the button took it, and as it went away with its toast the focus fell to <body>, where no key reached the list (nor
// クイックルック: Esc no longer closed it)
document.getElementById('toasts')?.addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault()
})

export function actionToast(message: string, actionLabel: string, onAction: () => void, ms?: number): void {
  for (const old of document.querySelectorAll<HTMLElement>('#toasts > .toast.action')) if (old.dataset['msg'] === message) old.remove()
  const root = el('div', 'toast acrylic info action')
  root.dataset['msg'] = message
  if (ms) setTimeout(() => hideToast(root), ms)
  // like a Windows notification: the message gets the full width, the buttons their own row (never wrapped)
  let acted = false
  const act = el('button', 'btn primary', actionLabel)
  act.addEventListener('click', () => {
    if (acted) return
    acted = true
    hideToast(root)
    onAction()
  })
  const later = el('button', 'btn', t('あとで'))
  later.addEventListener('click', () => hideToast(root))
  const actions = el('div', 'toast-actions')
  actions.append(act, later)
  root.append(el('div', 'toast-msg', message), actions)
  showToast(root)
}

/**
 * 元に戻す offered for a moment right after an operation. One at a time: a newer step takes its place (only the latest
 * can be undone from here). It takes the place of the finished progress toast too, which said the same. It stays
 * while the pointer is on it — reaching for the button must not race the timer.
 */
let undoOffer: { root: HTMLElement; timer: number } | null = null
export function undoToast(message: string, onUndo: () => void, ms = tune.undoToastS * 1000): void {
  dismissUndoToast(true) // (this one takes its place: nothing to close up)
  for (const done of document.querySelectorAll('#toasts > .toast.done')) done.remove()
  const root = el('div', 'toast acrylic undo')
  let acted = false
  const act = el('button', 'toast-cancel', t('元に戻す'))
  act.addEventListener('click', () => {
    if (acted) return
    acted = true
    dismissUndoToast()
    onUndo()
  })
  const msg = el('div', 'toast-label', message)
  msg.title = message
  root.append(msg, act)
  showToast(root)
  const offer = { root, timer: 0 }
  offer.timer = window.setTimeout(() => {
    if (undoOffer === offer) dismissUndoToast()
  }, ms)
  root.addEventListener('mouseenter', () => clearTimeout(offer.timer))
  root.addEventListener('mouseleave', () => {
    if (undoOffer !== offer || root.classList.contains('leaving')) return
    clearTimeout(offer.timer)
    offer.timer = window.setTimeout(() => {
      if (undoOffer === offer) dismissUndoToast()
    }, 3000)
  })
  undoOffer = offer
}
/** The step it offered is gone (undone with Ctrl+Z, or another came after it). `now`: without the fade. */
export function dismissUndoToast(now = false): void {
  if (!undoOffer) return
  clearTimeout(undoOffer.timer)
  if (now) undoOffer.root.remove()
  else hideToast(undoOffer.root)
  undoOffer = null
}

/** "約 5 秒" / "2 分 10 秒" / "1 時間 5 分" */
function formatDuration(sec: number): string {
  const s = Math.max(1, Math.round(sec))
  if (s < 60) return t('約 {n} 秒', { n: s })
  if (s < 3600) return t('{m} 分 {s} 秒', { m: Math.floor(s / 60), s: s % 60 })
  return t('{h} 時間 {m} 分', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) })
}

/** Non-modal progress toast bound to an operation id. */
/** the 中止 of the operations under way, the newest last: the palette's 実行中の操作を中止 reaches them from the keyboard
 *  (the button lives in a toast that never takes the keyboard) */
const running: Array<() => void> = []
/** Stop the operation started last that can be stopped; false when none is under way. */
export function cancelNewest(): boolean {
  const cancel = running.pop()
  cancel?.()
  return !!cancel
}
export const anyRunning = (): boolean => running.length > 0

export class ProgressToast {
  private root = el('div', 'toast acrylic')
  private bar = el('div', 'toast-bar')
  private label = el('div', 'toast-label')
  private sub = el('div', 'toast-sub')
  /** set while the toast waits to be shown (`delayMs`) */
  private waiting: number | null = null
  /** its 中止, while the operation is under way */
  private cancel: (() => void) | null = null
  /** `onCancel` null: no 中止 (the recycle bin's own operation cannot be stopped from outside). `delayMs`: shown only
   *  once it has run that long — a small copy flashed a toast for a moment before the 元に戻す one took its place */
  constructor(title: string, onCancel: (() => void) | null, delayMs = 0) {
    const head = el('div', 'toast-head')
    head.append(el('span', '', title))
    if (onCancel) {
      const x = el('button', 'toast-cancel', t('中止'))
      x.addEventListener('click', onCancel)
      head.append(x)
      this.cancel = onCancel
      running.push(onCancel)
    }
    const track = el('div', 'toast-track')
    track.append(this.bar)
    this.root.append(head, this.label, track, this.sub)
    // the stack is a live region: busy while it runs, so a screen reader does not read every step of the count out (it
    // reads the end, when finish() clears it)
    this.root.setAttribute('aria-busy', 'true')
    if (delayMs > 0) this.waiting = window.setTimeout(() => this.attach(), delayMs)
    else this.attach()
  }
  private attach(): void {
    this.waiting = null
    showToast(this.root)
  }
  private started = performance.now()
  /** [time, bytes] of the last few seconds: the speed is what they span */
  private samples: Array<[number, number]> = []
  /**
   * Items done of all, and for a copy / move the bytes too: then the bar follows the bytes (one big file moves it),
   * with the speed and the time left once a couple of seconds tell them.
   */
  update(done: number, total: number, current: string, bytesDone?: number, bytesTotal?: number): void {
    const byBytes = bytesDone !== undefined && !!bytesTotal && bytesTotal > 0
    const frac = byBytes ? bytesDone / bytesTotal : total ? done / total : 0
    this.bar.style.width = Math.min(100, Math.round(frac * 1000) / 10) + '%'
    // still counting what there is: words, not "0 / 0" (a big folder over the network showed that for tens of seconds)
    if (!total && !done) {
      this.label.textContent = t('項目を数えています…')
      this.sub.textContent = current
      return
    }
    let text = `${done.toLocaleString()} / ${total.toLocaleString()}`
    if (byBytes) {
      text += ` · ${formatSize(bytesDone)} / ${formatSize(bytesTotal)}`
      const now = performance.now()
      this.samples.push([now, bytesDone])
      while (this.samples.length > 2 && now - this.samples[0][0] > 5000) this.samples.shift()
      const [t0, b0] = this.samples[0]
      const span = now - t0
      const speed = span >= 1000 ? ((bytesDone - b0) / span) * 1000 : 0
      if (speed > 0) {
        text += ` · ${formatSize(speed)}/s`
        if (now - this.started > 2000) text += ' · ' + t('残り {time}', { time: formatDuration((bytesTotal - bytesDone) / speed) })
      }
    }
    this.label.textContent = text
    this.sub.textContent = current
  }
  /** A count or a phase in words instead of "n / total", with the bar at `frac` (0–1; undefined: left as it is) */
  status(label: string, sub = '', frac?: number): void {
    if (frac !== undefined) this.bar.style.width = Math.min(100, Math.round(frac * 1000) / 10) + '%'
    this.label.textContent = label
    this.sub.textContent = sub
  }
  /** No count to show (a delete runs as one operation): the bar sweeps, the words say what is happening */
  busy(label: string): void {
    this.root.classList.add('indeterminate')
    this.label.textContent = label
  }
  /** Gone without a word (what comes next says how it ended: the list, the 元に戻す toast) */
  dismiss(): void {
    if (this.waiting !== null) clearTimeout(this.waiting)
    this.waiting = null
    this.ended()
    this.root.remove()
  }
  /** no longer under way: nothing left to stop */
  private ended(): void {
    const at = this.cancel ? running.indexOf(this.cancel) : -1
    if (at >= 0) running.splice(at, 1)
    this.cancel = null
  }
  /** `quiet`: a plain success that something else tells (the 元に戻す toast) — not shown at all if it was still
   *  waiting to be */
  finish(message: string, isError = false, quiet = false): void {
    this.ended()
    if (this.waiting !== null) {
      if (quiet && !isError) return this.dismiss()
      clearTimeout(this.waiting)
      this.attach()
    }
    this.root.classList.remove('indeterminate')
    this.root.removeAttribute('aria-busy')
    this.root.classList.add(isError ? 'error' : 'done')
    this.bar.style.width = isError ? this.bar.style.width : '100%'
    this.label.textContent = message
    this.sub.textContent = ''
    this.root.querySelector('.toast-cancel')?.remove()
    setTimeout(() => hideToast(this.root), isError ? Math.max(6000, tune.doneToastS * 1000) : tune.doneToastS * 1000)
  }
}
