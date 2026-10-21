// 画像を変換 (F4, 0.14): the format, the size and (JPEG) the quality of the copies to make. The choice is remembered for
// the next time (this page's own storage key, as the archive dialog's).
import { t } from '@shared/i18n'
import { modal } from './dialog'
import { setPressed } from './aria'

export interface ConvertChoice {
  format: 'jpeg' | 'png'
  /** the long side at most, px; 0: as it is */
  max: number
  quality: number
}

const KEY = 'explore-me:imageconvert'
const SIZES = [0, 3840, 2560, 1920, 1280, 640]
const QUALITIES: Array<[number, () => string]> = [
  [95, () => t('高画質')],
  [85, () => t('標準')],
  [70, () => t('小さめ')]
]

function remembered(): ConvertChoice {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<ConvertChoice> | null
    return {
      format: v?.format === 'png' ? 'png' : 'jpeg',
      max: SIZES.includes(v?.max as number) ? (v!.max as number) : 1920,
      quality: QUALITIES.some(([q]) => q === v?.quality) ? (v!.quality as number) : 85
    }
  } catch {
    return { format: 'jpeg', max: 1920, quality: 85 }
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** Choices made, or null (cancelled) */
export async function convertDialog(count: number): Promise<ConvertChoice | null> {
  const c = remembered()
  const modes = <T>(options: Array<[T, string]>, get: () => T, set: (v: T) => void): { root: HTMLElement; sync: () => void } => {
    const root = el('div', 'rn-modes')
    const btns: Array<[T, HTMLButtonElement]> = []
    for (const [v, label] of options) {
      const b = el('button', 'rn-mode', label)
      b.type = 'button'
      b.addEventListener('click', () => {
        set(v)
        sync()
      })
      btns.push([v, b])
      root.append(b)
    }
    const sync = (): void => {
      for (const [v, b] of btns) setPressed(b, v === get())
      quality.hidden = c.format !== 'jpeg'
      note.textContent =
        c.format === 'jpeg'
          ? t('JPEG は写真に向いた形式です。透明な部分は白になります。')
          : t('PNG は劣化しない形式です。写真では JPEG よりかなり大きくなります。')
    }
    return { root, sync }
  }
  const note = el('p', 'dialog-note')
  const quality = el('div', 'rn-field')
  const fmt = modes<'jpeg' | 'png'>([['jpeg', 'JPEG'], ['png', 'PNG']], () => c.format, (v) => (c.format = v))
  const size = modes<number>(
    SIZES.map((s) => [s, s ? t('長い辺 {px} px', { px: s }) : t('元の大きさ')]),
    () => c.max,
    (v) => (c.max = v)
  )
  const q = modes<number>(QUALITIES.map(([v, l]) => [v, l()]), () => c.quality, (v) => (c.quality = v))
  const r = await modal({
    title: count === 1 ? t('画像を変換') : t('画像を変換（{n} 個）', { n: count }),
    body: (box) => {
      const f = el('div', 'rn-field')
      f.append(el('span', 'rn-label', t('形式')), fmt.root)
      const s = el('div', 'rn-field')
      s.append(el('span', 'rn-label', t('大きさ')), size.root)
      quality.append(el('span', 'rn-label', t('画質')), q.root)
      box.append(f, s, quality, note, el('p', 'dialog-note', t('元の画像はそのまま残し、同じフォルダーに新しいファイルを作ります。')))
      fmt.sync()
      size.sync()
      q.sync()
    },
    buttons: [
      { label: t('キャンセル'), value: 'cancel' },
      { label: t('変換'), value: 'ok', primary: true }
    ]
  })
  if (r !== 'ok') return null
  try {
    localStorage.setItem(KEY, JSON.stringify(c))
  } catch {
    /* not kept: fine */
  }
  return c
}
