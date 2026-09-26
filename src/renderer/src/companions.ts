// 写真の組 (設定 → クイックルック「RAW と JPEG を組にする」): the files a camera or a phone writes for one picture share
// a name — IMG_0001.JPG with IMG_0001.CR3, its sidecar IMG_0001.xmp (or IMG_0001.CR3.xmp), an iPhone's edits
// IMG_0001.AAE and the moving part of a Live Photo IMG_0001.MOV. クイックルック shows the picture once and deletes or
// labels them together. Pure (tests run it in Node).
import type { Entry } from '@shared/types'
import { RAW_EXTS } from '@shared/formats'

/** what a group is shown by: the picture as the camera / phone rendered it */
const PRIMARY_EXTS = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.heic', '.heif', '.hif'])
/** written next to a picture about it: Lightroom / darktable edits, an iPhone's edits */
const SIDECAR_EXTS = new Set(['.xmp', '.aae'])
/** a Live Photo's video: only next to a JPEG / HEIC (a raw file is never a Live Photo) */
const LIVE_EXT = '.mov'

type Item = Pick<Entry, 'path' | 'name' | 'isDir'>

export interface PhotoGroups<T extends Item> {
  /** lower-cased path of a companion → the picture it goes with */
  primaryOf: Map<string, T>
  /** lower-cased path of a picture → what goes with it */
  companionsOf: Map<string, T[]>
}

function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i).toLowerCase() : ''
}

/** the group an item belongs to: its folder and its name without the extension (IMG_0001.CR3.xmp: without both) */
function groupKey(e: Item): string {
  const dir = e.path.slice(0, e.path.length - e.name.length)
  let stem = e.name
  const ext = extOf(stem)
  stem = stem.slice(0, stem.length - ext.length)
  if (ext === '.xmp') {
    const inner = extOf(stem)
    if (RAW_EXTS.has(inner) || PRIMARY_EXTS.has(inner)) stem = stem.slice(0, stem.length - inner.length)
  }
  return (dir + stem).toLowerCase()
}

/**
 * The groups among `items` (any folders: a search list holds several). A group needs exactly one picture to be shown
 * by — a JPEG / HEIC, or with none of those a single raw file. Two of them (IMG_0001.JPG and IMG_0001.HEIC, or two raw
 * files) make no group: each stays on its own, so nothing is deleted that was not on show.
 */
export function photoGroups<T extends Item>(items: readonly T[]): PhotoGroups<T> {
  const byKey = new Map<string, T[]>()
  for (const e of items) {
    if (e.isDir) continue
    const ext = extOf(e.name)
    if (!PRIMARY_EXTS.has(ext) && !RAW_EXTS.has(ext) && !SIDECAR_EXTS.has(ext) && ext !== LIVE_EXT) continue
    const k = groupKey(e)
    const g = byKey.get(k)
    if (g) g.push(e)
    else byKey.set(k, [e])
  }
  const primaryOf = new Map<string, T>()
  const companionsOf = new Map<string, T[]>()
  for (const g of byKey.values()) {
    if (g.length < 2) continue
    const pictures = g.filter((e) => PRIMARY_EXTS.has(extOf(e.name)))
    const raws = g.filter((e) => RAW_EXTS.has(extOf(e.name)))
    const main = pictures.length === 1 ? pictures[0] : !pictures.length && raws.length === 1 ? raws[0] : null
    if (!main) continue
    const live = PRIMARY_EXTS.has(extOf(main.name))
    const rest = g.filter((e) => {
      if (e === main) return false
      const x = extOf(e.name)
      return RAW_EXTS.has(x) || SIDECAR_EXTS.has(x) || (live && x === LIVE_EXT)
    })
    if (!rest.length) continue
    companionsOf.set(main.path.toLowerCase(), rest)
    for (const c of rest) primaryOf.set(c.path.toLowerCase(), main)
  }
  return { primaryOf, companionsOf }
}

/** `items` without the companions: what クイックルック walks through with the groups on. */
export function withoutCompanions<T extends Item>(items: readonly T[], groups: PhotoGroups<T>): T[] {
  if (!groups.primaryOf.size) return items.slice()
  return items.filter((e) => !groups.primaryOf.has(e.path.toLowerCase()))
}

/** What goes with a picture, as its title says it: "+RAW", "+動画" (sidecars are not worth a word). */
export function companionKinds(companions: readonly Item[]): Array<'raw' | 'video'> {
  const out: Array<'raw' | 'video'> = []
  if (companions.some((c) => RAW_EXTS.has(extOf(c.name)))) out.push('raw')
  if (companions.some((c) => extOf(c.name) === LIVE_EXT)) out.push('video')
  return out
}
