import { t } from '@shared/i18n'
import { infoToast } from './dialog'

// 書庫をフォルダーのように: the archives whose insides have been listed, so that a path can be told to be inside one
// without asking (the read-only guards; a move out of one is made a copy — the archive keeps its items).

const roots = new Set<string>()

export function noteArchive(file: string): void {
  roots.add(file.toLowerCase())
}

/** `p` is an item inside an archive listed before (not the archive file itself). */
export function inArchive(p: string): boolean {
  const q = p.toLowerCase()
  for (const r of roots) if (q.startsWith(r + '\\')) return true
  return false
}

/** `p` is an archive shown as a folder, or a folder inside one: nothing can go in there. */
export function readOnlyPlace(p: string): boolean {
  return roots.has(p.toLowerCase()) || inArchive(p)
}

/** Said when something would write inside an archive (a key, a drop). */
export function readOnlyNotice(): void {
  // (the way out that works with one pane too: 反対側へコピー, named alone, answered 「2 画面のときに使えます」 there)
  infoToast(t('書庫の中は読み取り専用です。取り出すには右クリックの「書庫と同じフォルダーに取り出す」かコピー（Ctrl+C）を使ってください'), 3500)
}
