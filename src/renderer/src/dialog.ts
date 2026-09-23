import type { ConflictPolicy } from '@shared/types'
import { t } from '@shared/i18n'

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
}

/** Open dialogs, bottom first. Only the top one reacts to keys: every dialog listens on `document` in the capture
 *  phase, so without this the one opened first (underneath) would take Enter / Esc meant for an alert on top. */
const stack: HTMLElement[] = []
export function isDialogOpen(): boolean {
  return stack.length > 0
}

export function modal(opts: ModalOpts): Promise<string> {
  return new Promise((resolve) => {
    const overlay = el('div', 'overlay')
    const box = el('div', 'dialog acrylic' + (opts.wide ? ' wide' : ''))
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    const main = el('div', 'dialog-main')
    main.append(el('div', 'dialog-title', opts.title))
    const content = el('div', 'dialog-body')
    opts.body(content)
    main.append(content)
    box.append(main)
    const row = el('div', 'dialog-buttons')
    // whatever had the keyboard (usually a file list) gets it back when the dialog goes away
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const close = (v: string): void => {
      overlay.remove()
      const at = stack.indexOf(box)
      if (at >= 0) stack.splice(at, 1)
      document.removeEventListener('keydown', onKey, true)
      if (prevFocus?.isConnected && !prevFocus.closest('.dialog')) prevFocus.focus({ preventScroll: true })
      resolve(v)
    }
    // Windows order: the primary action comes first, cancel last
    const ordered = [...opts.buttons.filter((b) => b.primary), ...opts.buttons.filter((b) => !b.primary)]
    for (const b of ordered) {
      const btn = el('button', 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''), b.label)
      btn.addEventListener('click', () => close(b.value))
      row.append(btn)
    }
    box.append(row)
    overlay.append(box)
    const onKey = (ev: KeyboardEvent): void => {
      if (stack[stack.length - 1] !== box) return // a dialog on top of this one owns the keyboard
      // a key consumed by the IME (Japanese conversion) must not confirm or cancel the dialog
      if (ev.isComposing || ev.keyCode === 229) return
      if (ev.key === 'Tab') {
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
    const f = opts.initialFocus?.() ?? (row.querySelector('.primary') as HTMLElement | null) ?? (row.firstElementChild as HTMLElement)
    f?.focus()
  })
}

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
  const check = (): void => {
    problem = validate ? validate(input.value) : null
    hint.textContent = problem ?? ''
    hint.hidden = !problem
    if (okBtn) okBtn.disabled = !!problem
  }
  const r = await modal({
    title,
    body: (c) => {
      input = el('input', 'input')
      input.value = initial
      hint = el('div', 'dialog-hint')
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

export async function conflict(names: string[], destDir: string): Promise<ConflictPolicy | null> {
  const r = await modal({
    title: t('同じ名前の項目があります'),
    body: (c) => {
      c.append(el('p', 'dialog-text', t('{dest} に既に存在します:', { dest: destDir })))
      const ul = el('ul', 'dialog-list')
      for (const n of names.slice(0, 8)) ul.append(el('li', '', n))
      if (names.length > 8) ul.append(el('li', 'muted', t('…他 {n} 件', { n: names.length - 8 })))
      c.append(ul)
    },
    buttons: [
      { label: t('上書き'), value: 'overwrite', primary: true, danger: true },
      { label: t('両方残す'), value: 'rename' },
      { label: t('スキップ'), value: 'skip' },
      { label: t('キャンセル'), value: 'cancel' }
    ]
  })
  return r === 'cancel' ? null : (r as ConflictPolicy)
}

/** Short non-modal notice (no progress bar), e.g. 「元に戻しました」. */
export function infoToast(message: string, ms = 1800): void {
  const root = el('div', 'toast acrylic info')
  root.append(el('div', 'toast-label', message))
  document.getElementById('toasts')!.append(root)
  setTimeout(() => root.remove(), ms)
}

/** A notice that stays until acted on or dismissed (e.g. an update ready to install). */
export function actionToast(message: string, actionLabel: string, onAction: () => void): void {
  const root = el('div', 'toast acrylic info')
  // like a Windows notification: the message gets the full width, the buttons their own row (never wrapped)
  const act = el('button', 'btn primary', actionLabel)
  act.addEventListener('click', () => {
    root.remove()
    onAction()
  })
  const later = el('button', 'btn', t('あとで'))
  later.addEventListener('click', () => root.remove())
  const actions = el('div', 'toast-actions')
  actions.append(act, later)
  root.append(el('div', 'toast-msg', message), actions)
  document.getElementById('toasts')!.append(root)
}

/** Non-modal progress toast bound to an operation id. */
export class ProgressToast {
  private root = el('div', 'toast acrylic')
  private bar = el('div', 'toast-bar')
  private label = el('div', 'toast-label')
  private sub = el('div', 'toast-sub')
  constructor(title: string, onCancel: () => void) {
    const head = el('div', 'toast-head')
    head.append(el('span', '', title))
    const x = el('button', 'toast-cancel', t('中止'))
    x.addEventListener('click', onCancel)
    head.append(x)
    const track = el('div', 'toast-track')
    track.append(this.bar)
    this.root.append(head, this.label, track, this.sub)
    document.getElementById('toasts')!.append(this.root)
  }
  update(done: number, total: number, current: string): void {
    const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0
    this.bar.style.width = pct + '%'
    this.label.textContent = `${done} / ${total}`
    this.sub.textContent = current
  }
  finish(message: string, isError = false): void {
    this.root.classList.add(isError ? 'error' : 'done')
    this.bar.style.width = isError ? this.bar.style.width : '100%'
    this.label.textContent = message
    this.sub.textContent = ''
    this.root.querySelector('.toast-cancel')?.remove()
    setTimeout(() => this.root.remove(), isError ? 6000 : 1800)
  }
}
