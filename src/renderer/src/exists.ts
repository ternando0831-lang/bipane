// "Is that folder still there?" for the pins, the home page's cards and the like — asked every time they are drawn,
// which is every time a folder is opened. A pinned share whose server is off takes ~20 s to answer, and each unanswered
// question holds one of the main process's four file threads: a few folder changes in a row filled them all and
// everything else (the address bar, text previews) waited. So: one question per path at a time, and the answer kept
// for a while (longer for network paths).
import type { DriveInfo } from '@shared/types'
import { api } from './api'

const LOCAL_MS = 30_000
const NETWORK_MS = 120_000
const known = new Map<string, { ok: boolean; at: number }>()
const asking = new Map<string, Promise<boolean>>()
let existsGen = 0

/** The letters of mapped network drives ("Z:"), from the last drive list the navigation pane read (sidebar.ts). */
const networkDrives = new Set<string>()

/** A drive list came in: remember which drives are mapped network drives (GetDriveType 4). */
export function noteDrives(drives: DriveInfo[]): void {
  networkDrives.clear()
  for (const d of drives) if (d.type === 4) networkDrives.add(d.path.slice(0, 2).toUpperCase())
}

/** On another computer: a UNC path (\\?\UNC\… too), or one on a mapped network drive (Z:\… answers as slowly as
 *  \\server\… does). A long local path (\\?\C:\…) and a device (\\.\…) are this PC's (main's netguard serverOf reads
 *  them the same way). */
export function isNetworkPath(p: string): boolean {
  if (/^\\\\\?\\UNC\\/i.test(p)) return true
  const s = p.startsWith('\\\\?\\') || p.startsWith('\\\\.\\') ? p.slice(4) : p
  return s.startsWith('\\\\') || (s[1] === ':' && networkDrives.has(s.slice(0, 2).toUpperCase()))
}

const isNetwork = isNetworkPath

/** Whether `path` exists, from the recent answer when there is one. */
export function existsCached(path: string): Promise<boolean> {
  const key = path.toLowerCase()
  const hit = known.get(key)
  if (hit && Date.now() - hit.at < (isNetwork(path) ? NETWORK_MS : LOCAL_MS)) return Promise.resolve(hit.ok)
  const out = asking.get(key)
  if (out) return out
  const gen = existsGen
  const p = api.fs
    .exists(path)
    .catch(() => false)
    .then((ok) => {
      // Do not repollute `known` if forgetExists() invalidated this generation while the IPC was in flight
      if (gen === existsGen) {
        known.set(key, { ok, at: Date.now() })
        if (known.size > 2000) known.delete(known.keys().next().value!)
      }
      return ok
    })
    .finally(() => {
      if (asking.get(key) === p) asking.delete(key)
    })
  asking.set(key, p)
  return p
}

/** Forget what is known (the window came back to the front: folders may have come back, or gone). */
export function forgetExists(): void {
  existsGen++
  known.clear()
  asking.clear()
}
