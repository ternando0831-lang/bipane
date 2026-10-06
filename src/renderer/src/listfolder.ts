import type { DirListing } from '@shared/types'
import { entriesOf } from '@shared/rows'
import { api } from './api'

/**
 * A folder's listing with its entries. The main process sends the helper's rows as they are and they become entries
 * here: copying 100,000 entry objects to the page took 0.15 s, the rows a fifth of that, and making them a few ms
 * (2026-10-07). A listing without rows (inside an archive, without the helper) comes with its entries.
 */
export async function listFolder(path: string): Promise<DirListing> {
  const r = await api.fs.list(path)
  if (r.rows) {
    r.entries = entriesOf(r.prefix ?? '', r.rows)
    r.rows = undefined
  }
  return r
}
