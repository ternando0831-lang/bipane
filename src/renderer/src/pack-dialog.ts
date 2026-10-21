// その他の形式で圧縮…: the name, the format (7z, zip, tar, tar.gz), how hard to compress, and for 7z a password. The
// one-click 圧縮して zip にする stays as it is; this is Explorer 24H2's 「追加のオプション」. The format and the strength
// chosen last are remembered (never the password).
import { t } from '@shared/i18n'
import { modal, passwordField, showPasswordToggle } from './dialog'
import { validateName } from './format'
import { setPressed } from './aria'

export type PackFormat = 'zip' | '7z' | 'tar' | 'tgz'
/** 7z's -mx: 1 高速, 5 標準, 9 最高 (zip and tar.gz take zlib's 1 / 6 / 9) */
export type PackLevel = 1 | 5 | 9

export const PACK_EXT: Record<PackFormat, string> = { zip: '.zip', '7z': '.7z', tar: '.tar', tgz: '.tar.gz' }

export interface PackChoice {
  format: PackFormat
  level: PackLevel
  /** the name without its extension */
  name: string
  /** 7z only */
  password?: string
  encryptNames: boolean
}

const KEY = 'explore-me:pack'
function remembered(): { format: PackFormat; level: PackLevel; encryptNames: boolean } {
  const d = { format: '7z' as PackFormat, level: 5 as PackLevel, encryptNames: true }
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<typeof d> | null
    return {
      format: v && ['zip', '7z', 'tar', 'tgz'].includes(v.format as string) ? (v.format as PackFormat) : d.format,
      level: v && [1, 5, 9].includes(v.level as number) ? (v.level as PackLevel) : d.level,
      encryptNames: typeof v?.encryptNames === 'boolean' ? v.encryptNames : d.encryptNames
    }
  } catch {
    return d
  }
}
function remember(c: PackChoice): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ format: c.format, level: c.level, encryptNames: c.encryptNames }))
  } catch {
    /* a convenience only */
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** Why Windows would not take the name with the format's extension ("" when it would). */
const nameProblem = (name: string, format: PackFormat): string => validateName(name.trim() ? name.trim() + PACK_EXT[format] : '') ?? ''

/**
 * The dialog. `base`: the name it suggests (the item's, or the folder's for several). Resolves with what was chosen, or
 * null when cancelled.
 */
export async function packDialog(base: string, count: number): Promise<PackChoice | null> {
  const last = remembered()
  let format = last.format
  let level = last.level
  const name = el('input', 'input')
  name.value = base
  name.spellcheck = false
  const ext = el('span', 'pk-ext')
  const hint = el('div', 'dialog-hint')
  hint.hidden = true
  const pw1 = passwordField(t('パスワード（空のままならなし）'))
  const pw2 = passwordField(t('パスワード（確認）'))
  const encryptNames = el('input')
  encryptNames.type = 'checkbox'
  encryptNames.checked = last.encryptNames
  const note = el('p', 'dialog-note')
  const formats = el('div', 'rn-modes')
  const levels = el('div', 'rn-modes')
  const strength = el('div', 'rn-field')
  const lock = el('div', 'pk-lock')
  let okBtn: HTMLButtonElement | null = null

  const FORMATS: Array<[PackFormat, string]> = [
    ['7z', '7z'],
    ['zip', 'zip'],
    ['tar', 'tar'],
    ['tgz', 'tar.gz']
  ]
  const LEVELS: Array<[PackLevel, string]> = [
    [1, t('高速')],
    [5, t('標準')],
    [9, t('最高')]
  ]
  const formatBtns = new Map<PackFormat, HTMLButtonElement>()
  const levelBtns = new Map<PackLevel, HTMLButtonElement>()
  const problem = (): string => {
    const n = nameProblem(name.value, format)
    if (n) return n
    // (not "一致しません" from the first letter typed, before the second box was reached: the first one asks for the
    // second, then the two are compared)
    if (format === '7z' && pw1.input.value && !pw2.input.value) return t('確認のため、もう一度入力してください')
    if (format === '7z' && pw2.input.value && pw1.input.value !== pw2.input.value) return t('パスワードが一致しません')
    return ''
  }
  const refresh = (): void => {
    for (const [k, b] of formatBtns) setPressed(b, k === format)
    for (const [k, b] of levelBtns) setPressed(b, k === level)
    ext.textContent = PACK_EXT[format]
    // tar only puts the items together; the others compress
    strength.hidden = format === 'tar'
    lock.hidden = format !== '7z'
    note.textContent =
      format === '7z'
        ? pw1.input.value
          ? t('パスワード付きの 7z は AES-256 で暗号化します。開くには 7-Zip などが要ります（エクスプローラーでは開けません）。')
          : t('7z は zip より小さくなりますが、作るのに時間がかかります（標準で 1 GB あたり約 4 分、高速なら約 1 分）。')
        : format === 'tar'
          ? t('tar は項目をまとめるだけで、圧縮しません。')
          : format === 'tgz'
            ? t('tar.gz は Linux や Mac でよく使われる形式です。')
            : // (the password fields are 7z's: their going away is said, not left a puzzle — R4)
              t('zip はどの PC でもそのまま開けます。パスワードを付けるときは 7z を選んでください。')
    const p = problem()
    hint.textContent = p
    hint.hidden = !p || (!name.value && p === t('名前を入力してください'))
    if (okBtn) okBtn.disabled = !!p
  }
  for (const [k, label] of FORMATS) {
    const b = el('button', 'rn-mode', label)
    b.type = 'button'
    b.addEventListener('click', () => {
      format = k
      refresh()
    })
    formatBtns.set(k, b)
    formats.append(b)
  }
  for (const [k, label] of LEVELS) {
    const b = el('button', 'rn-mode', label)
    b.type = 'button'
    b.addEventListener('click', () => {
      level = k
      refresh()
    })
    levelBtns.set(k, b)
    levels.append(b)
  }
  for (const i of [name, pw1.input, pw2.input]) i.addEventListener('input', refresh)

  const r = await modal({
    title: count === 1 ? t('その他の形式で圧縮') : t('その他の形式で圧縮（{n} 項目）', { n: count }),
    body: (c) => {
      const nameRow = el('label', 'rn-field')
      const nameLine = el('div', 'pk-name')
      nameLine.append(name, ext)
      nameRow.append(el('span', 'rn-label', t('名前')), nameLine)
      const formatRow = el('div', 'rn-field')
      formatRow.append(el('span', 'rn-label', t('形式')), formats)
      strength.append(el('span', 'rn-label', t('圧縮の強さ')), levels)
      const names = el('label', 'rn-check')
      names.append(encryptNames, el('span', '', t('ファイル名も暗号化する（パスワードなしでは中身の名前も見えない）')))
      const pair = el('div', 'rn-inline')
      pair.append(pw1.root, pw2.root)
      lock.append(pair, showPasswordToggle([pw1.input, pw2.input]), names)
      c.append(nameRow, formatRow, strength, lock, hint, note)
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('圧縮'), value: 'ok', primary: true }
    ],
    isDisabled: (v) => v === 'ok' && !!problem(),
    initialFocus: () => {
      setTimeout(() => {
        okBtn = name.closest('.dialog')?.querySelector<HTMLButtonElement>('.btn.primary') ?? null
        refresh()
        name.focus()
        name.select()
      }, 0)
      return name
    }
  })
  if (r !== 'ok' || problem()) return null
  const choice: PackChoice = {
    format,
    level,
    name: name.value.trim(),
    password: format === '7z' && pw1.input.value ? pw1.input.value : undefined,
    encryptNames: encryptNames.checked
  }
  remember(choice)
  return choice
}

/**
 * やり直す (Ctrl+Y, 操作の履歴) of a 7z made with a password: the password is kept nowhere, so it is asked again —
 * twice, as when it was made. Null when cancelled.
 */
export async function askNewPassword(name: string): Promise<string | null> {
  const pw1 = passwordField(t('パスワード'))
  const pw2 = passwordField(t('パスワード（確認）'))
  const hint = el('div', 'dialog-hint')
  hint.hidden = true
  const bad = (): boolean => !pw1.input.value || pw1.input.value !== pw2.input.value
  const r = await modal({
    title: t('パスワードの入力'),
    body: (c) => {
      c.append(el('p', 'dialog-text', t('「{name}」をパスワード付きで作り直します。パスワードは保存していないため、もう一度入力してください。', { name })))
      const pair = el('div', 'rn-inline')
      pair.append(pw1.root, pw2.root)
      c.append(pair, showPasswordToggle([pw1.input, pw2.input]), hint)
      // as when it was made: the first box asks for the second, then the two are compared (an empty second box left OK
      // dimmed with nothing to say why: R5)
      for (const i of [pw1.input, pw2.input])
        i.addEventListener('input', () => {
          const why = !pw1.input.value
            ? ''
            : !pw2.input.value
              ? t('確認のため、もう一度入力してください')
              : pw1.input.value !== pw2.input.value
                ? t('パスワードが一致しません')
                : ''
          hint.hidden = !why
          hint.textContent = why
        })
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('OK'), value: 'ok', primary: true }
    ],
    isDisabled: (v) => v === 'ok' && bad(),
    beforeClose: () => !bad(),
    initialFocus: () => pw1.input
  })
  return r === 'ok' && !bad() ? pw1.input.value : null
}
