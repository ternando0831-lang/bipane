// "Is that folder still there?" for the pins, the home page's cards and the like — asked every time they are drawn,
// which is every time a folder is opened. A pinned share whose server is off takes ~20 s to answer, and each unanswered
// question holds one of the main process's four file threads: a few folder changes in a row filled them all and
// everything else (the address bar, text previews) waited. So: one question per path at a time, and the answer kept
// for a while (longer for network paths).
import { api } from './api'

const LOCAL_MS = 30_000
const NETWORK_MS = 120_000
const known = new Map<string, { ok: boolean; at: number }>()
const asking = new Map<string, Promise<boolean>>()

const isNetwork = (p: string): boolean => p.startsWith('\\\\')

/** Whether `path` exists, from the recent answer when there is one. */
export function existsCached(path: string): Promise<boolean> {
  const key = path.toLowerCase()
  const hit = known.get(key)
  if (hit && Date.now() - hit.at < (isNetwork(path) ? NETWORK_MS : LOCAL_MS)) return Promise.resolve(hit.ok)
  const out = asking.get(key)
  if (out) return out
  const p = api.fs
    .exists(path)
    .catch(() => false)
    .then((ok) => {
      known.set(key, { ok, at: Date.now() })
      if (known.size > 2000) known.delete(known.keys().next().value!)
      return ok
    })
    .finally(() => asking.delete(key))
  asking.set(key, p)
  return p
}

/** Forget what is known (the window came back to the front: folders may have come back, or gone). */
export function forgetExists(): void {
  known.clear()
}
