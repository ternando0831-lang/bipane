// What a copy / move could not do, for the report at its end: the request that sends the failed items again, and the
// list as text. Pure (no page, no api): tested on its own.
import type { OpFailure, OpRequest } from '@shared/types'

/**
 * The request that sends the failed items again, each to where it was going; null when none can be (a folder into
 * itself fails the same way every time). Each goes into what the first try made of it — a folder it had created, the
 * name it had chosen to keep both — so it replaces or merges there instead of getting a "(2)" beside its own half;
 * 新しい方だけ上書き stays that. A move's folders that a retry empties go too (`pruneEmpty`), as the move would have
 * left them.
 */
export function retryRequest(prev: OpRequest, failed: OpFailure[], id: string): OpRequest | null {
  const list = failed.filter((f) => f.retry && !!f.src && !!f.dest)
  if (!list.length) return null
  const tops = prev.kind === 'move' ? [...new Set(list.map((f) => f.top).filter((x): x is string => !!x))] : []
  // 項目ごとに選ぶ: each failed item by the answer of the operation's item it is (or is inside)
  const own = (f: OpFailure): OpRequest['policy'] => {
    const top = (f.top ?? f.src).toLowerCase()
    const i = prev.sources.findIndex((s) => s.toLowerCase() === top)
    return (i >= 0 ? prev.policies?.[i] : undefined) ?? prev.policy
  }
  return {
    id,
    kind: prev.kind,
    sources: list.map((f) => f.src),
    targets: list.map((f) => f.dest),
    destDir: '',
    policy: prev.policy === 'newer' ? 'newer' : 'overwrite',
    ...(prev.policies ? { policies: list.map((f) => (own(f) === 'newer' ? 'newer' : 'overwrite')) } : {}),
    ...(prev.binReplaced ? { binReplaced: true } : {}),
    ...(prev.verify ? { verify: true } : {}),
    ...(tops.length ? { pruneEmpty: tops } : {})
  }
}

/** Where an item is under the operation's folder ("photos\2024\a.jpg"); the whole path when it is elsewhere. */
export function shownPath(p: string, base: string | null): string {
  if (!base) return p
  const b = base.endsWith('\\') ? base : base + '\\'
  return p.length > b.length && p.toLowerCase().startsWith(b.toLowerCase()) ? p.slice(b.length) : p
}

/** The failures and notes as text for the clipboard: one line each, with the whole paths. */
export function failureText(failed: OpFailure[], notes: string[]): string {
  return [...failed.map((f) => `${f.src} → ${f.dest}: ${f.reason}`), ...notes].join('\r\n')
}
