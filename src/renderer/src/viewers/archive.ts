import type { ArchiveEntry } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from '../api'
import { formatSize, stubEntry, uid } from '../format'
import { iconEl } from '../icons'
import { el, type ViewCtx } from './ctx'

const SHOW = 500

interface Node {
  name: string
  isDir: boolean
  size: number
  encrypted: boolean
  kids: Map<string, Node>
}

/**
 * An archive's items as a tree (zip, 7z, rar, tar…, and what is a zip inside: jar, apk, nupkg…). Only the listing is
 * read — nothing is extracted. Zips often leave their folders out: the tree makes them up from the paths.
 */
export async function archive(ctx: ViewCtx): Promise<void> {
  const id = uid()
  ctx.onLeave(() => void api.fs.cancel(id))
  const box = el('div', 'pv-doc pv-archive')
  const wait = el('div', 'pv-empty', t('読み込み中…'))
  box.append(wait)
  ctx.stage.append(box)
  let r
  try {
    r = await api.archive.entries({ id, path: ctx.e.path, max: SHOW })
  } catch (err) {
    if (ctx.alive()) wait.textContent = err instanceof Error ? err.message : String(err)
    return
  }
  if (!r || !ctx.alive()) return
  if (r.locked) {
    // (the preview asks for nothing: opening the archive does)
    ctx.row(t('パスワード'), t('パスワード付き（名前も暗号化されています）'))
    wait.textContent = t('名前も暗号化されているため、パスワードなしでは中身の一覧を表示できません')
    return
  }
  ctx.row(t('項目'), t('{n} 個の項目', { n: r.count.toLocaleString() }))
  ctx.row(t('展開後のサイズ'), formatSize(r.totalSize))
  if (r.entries.some((x) => x.encrypted)) ctx.row(t('パスワード'), t('パスワード付きの項目があります'))
  box.replaceChildren()
  if (!r.entries.length) return void box.append(el('div', 'pv-empty', t('空の書庫です')))
  const root = tree(r.entries)
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const walk = (n: Node, depth: number, dir: string): void => {
    const kids = [...n.kids.values()].sort((a, b) => Number(b.isDir) - Number(a.isDir) || collator.compare(a.name, b.name))
    for (const k of kids) {
      const row = el('div', 'pv-arc-row')
      row.style.paddingLeft = `${8 + depth * 16}px`
      // (virt: by its type — a name in the archive must not choose which real file of this PC Windows reads an icon from)
      const icon = iconEl({ ...stubEntry(dir + '\\' + k.name, k.isDir), virt: true })
      const name = el('span', 'pv-arc-name', k.name)
      row.append(icon, name)
      if (k.encrypted) row.append(el('span', 'pv-arc-lock', t('パスワード付き')))
      if (!k.isDir) row.append(el('span', 'pv-arc-size', formatSize(k.size)))
      box.append(row)
      if (k.isDir) walk(k, depth + 1, dir + '\\' + k.name)
    }
  }
  walk(root, 0, 'C:') // a made-up place: the icons go by type, never by a real file
  if (r.truncated) box.append(el('div', 'pv-more', t('…他 {n} 件', { n: (r.count - r.entries.length).toLocaleString() })))
}

function tree(entries: ArchiveEntry[]): Node {
  const root: Node = { name: '', isDir: true, size: 0, encrypted: false, kids: new Map() }
  for (const e of entries) {
    const parts = e.path.split('/').filter((p) => p && p !== '.')
    let cur = root
    parts.forEach((p, i) => {
      const last = i === parts.length - 1
      let n = cur.kids.get(p)
      if (!n) {
        n = { name: p, isDir: !last || e.isDir, size: 0, encrypted: false, kids: new Map() }
        cur.kids.set(p, n)
      }
      if (last) {
        n.isDir = n.isDir || e.isDir
        n.size = e.size
        n.encrypted = !!e.encrypted
      } else n.isDir = true
      cur = n
    })
  }
  return root
}
