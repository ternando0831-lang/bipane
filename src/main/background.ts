// 背景の画像 (設定 → 一覧の見た目): the picture the user picks is copied into the profile and used from there — it stays
// when the original is moved or deleted, and a picture on a server or in OneDrive is not read again at every start.
// One at a time: the copies made before go when another is picked or the setting is cleared.
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { t } from '@shared/i18n'

/** what the page can draw (Chromium's own decoders) */
export const BACKGROUND_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']
const MAX_BYTES = 64 * 1024 * 1024

const folder = (): string => path.join(app.getPath('userData'), 'background')

/** Copy `src` in; where the copy is. Throws (with a reason to show) for a file that is not a picture this page draws,
 *  too big, or unreadable. */
export async function adoptBackground(src: string): Promise<string> {
  const ext = path.extname(src).slice(1).toLowerCase()
  if (!BACKGROUND_EXTS.includes(ext)) throw new Error(t('この形式の画像は使えません（JPEG・PNG・WebP・GIF・BMP・AVIF）'))
  const st = await fs.stat(src)
  if (!st.isFile()) throw new Error(t('ファイルを選んでください'))
  if (st.size > MAX_BYTES) throw new Error(t('画像が大きすぎます（64 MB まで）'))
  const data = await fs.readFile(src)
  // named by its content: the same picture picked again is the same file
  const dest = path.join(folder(), `${createHash('sha256').update(data).digest('hex').slice(0, 20)}.${ext}`)
  await fs.mkdir(folder(), { recursive: true })
  await fs.writeFile(dest, data)
  await pruneBackgrounds(dest)
  return dest
}

/** The copies other than `keep` go (another picked, or none). Only that folder is touched. */
export async function pruneBackgrounds(keep: string | null): Promise<void> {
  let names: string[]
  try {
    names = await fs.readdir(folder())
  } catch {
    return
  }
  const kept = keep ? path.resolve(keep).toLowerCase() : null
  for (const n of names) {
    const p = path.join(folder(), n)
    if (path.resolve(p).toLowerCase() === kept) continue
    await fs.rm(p, { force: true }).catch(() => undefined)
  }
}
