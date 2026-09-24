import { t } from '@shared/i18n'
import { uid } from './format'

/**
 * ワークスペース: the whole window's tab set under a name — both panes' tabs, which one is current, the split and
 * one / two panes — to come back to a task later ("仕事" with the project folders left and the share right, "写真整理"
 * with the camera card and the archive). Opening one replaces the current tabs.
 */
export interface Workspace {
  id: string
  name: string
  panes: Array<{ tabs: string[]; active: number }>
  activePane: 0 | 1
  single: boolean
  splitRatio: number
  /** when it was saved / last opened (ms), for the order in the lists */
  at: number
}

export const WORKSPACES_MAX = 50
const list: Workspace[] = []
const listeners = new Set<() => void>()

export function onWorkspacesChanged(cb: () => void): void {
  listeners.add(cb)
}
function changed(): void {
  for (const cb of listeners) cb()
}

/** most recently used first */
export function workspaces(): Workspace[] {
  return [...list].sort((a, b) => b.at - a.at)
}
export function findWorkspace(id: string): Workspace | undefined {
  return list.find((w) => w.id === id)
}

/** Save under `name`: the workspace `id` (「今のタブで上書き」), else one of that name, is overwritten (same id);
 *  otherwise a new one is added. */
export function saveWorkspace(name: string, snap: Omit<Workspace, 'id' | 'name' | 'at'>, id?: string): Workspace {
  const same = id ? findWorkspace(id) : list.find((w) => w.name.toLowerCase() === name.toLowerCase())
  const w: Workspace = { ...snap, id: same?.id ?? uid(), name, at: Date.now() }
  if (same) list.splice(list.indexOf(same), 1, w)
  else list.push(w)
  while (list.length > WORKSPACES_MAX) list.splice(list.indexOf(workspaces()[list.length - 1]), 1)
  changed()
  return w
}
export function touchWorkspace(id: string): void {
  const w = findWorkspace(id)
  if (!w) return
  w.at = Date.now()
  changed()
}
/** Names are unique (saving by name finds one): a name another workspace has is refused (false). */
export function renameWorkspace(id: string, name: string): boolean {
  const w = findWorkspace(id)
  if (!w || workspaceNameTaken(name, id)) return false
  w.name = name
  changed()
  return true
}
/** Another workspace (not `except`) already has this name. */
export function workspaceNameTaken(name: string, except?: string): boolean {
  const n = name.trim().toLowerCase()
  return list.some((w) => w.id !== except && w.name.toLowerCase() === n)
}
export function deleteWorkspace(id: string): void {
  const i = list.findIndex((w) => w.id === id)
  if (i < 0) return
  list.splice(i, 1)
  changed()
}
/** Folders inside a workspace follow renames / moves (format.ts `pathMapper`), like pinned folders do. */
export function remapWorkspaces(map: (p: string) => string): void {
  let any = false
  for (const w of list)
    for (const p of w.panes) {
      p.tabs = p.tabs.map((x) => {
        const y = map(x)
        if (y !== x) any = true
        return y
      })
    }
  if (any) changed()
}

/** A short description for lists: "3 + 2 タブ" */
export function workspaceSummary(w: Workspace): string {
  const counts = w.panes.map((p) => p.tabs.length)
  return w.single ? t('{n} タブ', { n: counts[0] ?? 0 }) : t('{a} + {b} タブ', { a: counts[0] ?? 0, b: counts[1] ?? 0 })
}

export function exportWorkspaces(): Workspace[] {
  return list.map((w) => ({ ...w, panes: w.panes.map((p) => ({ ...p, tabs: [...p.tabs] })) }))
}
export function importWorkspaces(v: unknown): void {
  list.length = 0
  if (!Array.isArray(v)) return
  for (const x of v.slice(0, WORKSPACES_MAX)) {
    if (!x || typeof x !== 'object') continue
    const w = x as Partial<Workspace>
    if (typeof w.name !== 'string' || !w.name || !Array.isArray(w.panes)) continue
    const panes = w.panes.slice(0, 2).map((p) => ({
      tabs: Array.isArray(p?.tabs) ? p.tabs.filter((s): s is string => typeof s === 'string' && !!s) : [],
      active: Number.isInteger(p?.active) ? (p.active as number) : 0
    }))
    while (panes.length < 2) panes.push({ tabs: [], active: 0 })
    if (!panes[0].tabs.length && !panes[1].tabs.length) continue
    list.push({
      id: typeof w.id === 'string' && w.id ? w.id : uid(),
      name: w.name,
      panes,
      activePane: w.activePane === 1 ? 1 : 0,
      single: !!w.single,
      splitRatio: typeof w.splitRatio === 'number' && Number.isFinite(w.splitRatio) ? Math.min(0.8, Math.max(0.2, w.splitRatio)) : 0.5,
      at: typeof w.at === 'number' ? w.at : 0
    })
  }
}
