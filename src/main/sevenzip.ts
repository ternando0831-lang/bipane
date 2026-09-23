// Archives other than zip (7z, rar, tar and its compressed forms, cab, iso, lzh…) through 7-Zip compiled to
// WebAssembly (7z-wasm, LGPL + unRAR restriction). zip stays on yauzl (archive.ts): its code-page guessing for names
// written by Japanese Windows is ours. 7zz.umd.js / 7zz.wasm ship as separate files in resources\7z (the LGPL lets
// the user replace them), and run in a worker per job (sevenzip-worker.ts).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { app, WebContents } from 'electron'
import type { OpProgress } from '@shared/types'
import { t } from '@shared/i18n'
import { describeError } from './listing'
import { registerJob } from './fsops'
import workerPath from './sevenzip-worker?modulePath'

function moduleDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, '7z') : path.join(app.getAppPath(), 'node_modules', '7z-wasm')
}

interface Result {
  rc?: number
  cancelled?: boolean
  out: string[]
  err: string[]
  done?: number
  /** files it was still writing when it stopped (incomplete) */
  partial?: string[]
}

interface Run {
  result: Promise<Result>
  cancel(): void
}

function run(job: Record<string, unknown>, onProgress?: (done: number, current: string) => void): Run {
  const cancelBuf = new SharedArrayBuffer(4)
  const flag = new Int32Array(cancelBuf)
  const w = new Worker(workerPath, { workerData: { ...job, moduleDir: moduleDir(), cancel: cancelBuf } })
  let killTimer: ReturnType<typeof setTimeout> | null = null
  const result = new Promise<Result>((resolve) => {
    let settled = false
    const settle = (r: Result): void => {
      if (settled) return
      settled = true
      if (killTimer) clearTimeout(killTimer)
      resolve(r)
    }
    w.on('message', (m: { type: string; done?: number; current?: string } & Result) => {
      if (m.type === 'progress') onProgress?.(m.done ?? 0, m.current ?? '')
      else if (m.type === 'done') settle(m)
    })
    w.on('error', (err) => settle({ rc: 2, out: [], err: [describeError(err)] }))
    w.on('exit', (code) => settle(Atomics.load(flag, 0) ? { cancelled: true, out: [], err: [] } : { rc: 2, out: [], err: [`7-Zip exited (${code})`] }))
  })
  return {
    result,
    cancel: () => {
      Atomics.store(flag, 0, 1)
      // it stops at its next read / write; one stuck elsewhere is ended outright
      killTimer ??= setTimeout(() => void w.terminate(), 5000)
    }
  }
}

interface Item {
  path: string
  isDir: boolean
  size: number
  encrypted: boolean
  link: boolean
}

/** `7z l -slt`: one "Key = value" block per item after the "----------" line. */
function parseList(out: string[]): Item[] {
  const items: Item[] = []
  const start = out.indexOf('----------')
  if (start < 0) return items
  let cur: Record<string, string> = {}
  const flush = (): void => {
    if (cur['Path'] === undefined) return
    const attr = cur['Attributes'] ?? ''
    // the POSIX mode after the Windows letters: "D drwxr-xr-x", "A -rw-r--r--", "lrwxrwxrwx" for a link
    const mode = /(?:^|\s)([-dlcbps][-rwxsStT]{9})/.exec(attr)?.[1] ?? ''
    items.push({
      path: cur['Path'],
      isDir: cur['Folder'] === '+' || /^D/.test(attr) || mode.startsWith('d'),
      size: Number(cur['Size']) || 0,
      encrypted: cur['Encrypted'] === '+',
      link: mode.startsWith('l') || !!cur['Symbolic Link'] || !!cur['Link'] || !!cur['Hard Link']
    })
    cur = {}
  }
  for (const line of out.slice(start + 1)) {
    if (!line.trim()) {
      flush()
      continue
    }
    const i = line.indexOf(' = ')
    if (i > 0) cur[line.slice(0, i)] = line.slice(i + 3)
  }
  flush()
  return items
}

/** A 7-Zip message with the worker's mount points (/a/ = the archive's folder, /d/ = the destination) taken out. */
const clean = (line: string): string => line.replace(/(^|[\s'"])\/[ad]\//g, '$1').trim()

/** The message 7-Zip gave for a failure, in words the user can act on. */
function failure(r: Result): string {
  const all = [...r.err, ...r.out].join('\n')
  // no terminal to type into: a password prompt ends the run ("Enter password:", then an exception)
  if (/Enter password|Wrong password|encrypted/i.test(all)) return t('パスワード付きの書庫は展開できません')
  if (/Can ?not open (the )?file as (\[[^\]]*\] )?archive|Is not archive/i.test(all)) return t('書庫として開けませんでした（壊れているか、対応していない形式です）')
  if (/Unexpected end|Data Error|CRC Failed|Headers Error|There are data after the end/i.test(all)) return t('書庫が壊れています')
  if (/No space left|ENOSPC/i.test(all)) return t('ディスクの空き容量が足りません')
  const line = [...r.err, ...r.out.filter((l) => /ERROR/i.test(l))].map(clean).find((l) => l && !/^\d+$/.test(l))
  return line?.replace(/^ERROR:\s*/i, '') || t('7-Zip がエラーを返しました（{rc}）', { rc: r.rc ?? '?' })
}

const unsafe = (p: string): boolean => p.replace(/\\/g, '/').split('/').includes('..')
const topOf = (p: string): string => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '').split('/')[0]

async function listItems(archive: string): Promise<Item[]> {
  const r = await run({ op: 'list', archive }).result
  if (r.rc !== 0 && r.rc !== 1) throw new Error(failure(r))
  return parseList(r.out)
}

/** Names at the top of the archive and the number of items (the same answer listZip gives). */
export async function list7z(archive: string): Promise<{ names: string[]; count: number }> {
  const items = await listItems(archive)
  const top = new Set(items.map((i) => topOf(i.path)).filter(Boolean))
  return { names: [...top], count: items.length }
}

type Send = (p: Partial<OpProgress>) => void
function sender(id: string, wc: WebContents): Send {
  return (p) => {
    if (!wc.isDestroyed()) wc.send('fs:progress', { id, done: 0, total: 0, current: '', finished: false, ...p })
  }
}

/**
 * Extract `archive` into `destDir` (created). Items that would land outside it ("..") and links are left out and
 * named in the report, encrypted ones too (no password support), as for zip. `overwrite` false keeps what exists.
 */
export async function extract7z(req: { id: string; zip: string; destDir: string; overwrite: boolean }, wc: WebContents): Promise<void> {
  const send = sender(req.id, wc)
  let current: Run | null = null
  let cancelled = false
  const unregister = registerJob(req.id, () => {
    cancelled = true
    current?.cancel()
  })
  const notes: string[] = []
  let total = 0
  let tmp: string | null = null
  const steps = async (): Promise<Partial<OpProgress>> => {
    send({ current: t('書庫を読んでいます…') })
    let archive = req.zip
    let items = await listItems(archive)
    if (cancelled) return { cancelled: true }
    // a compressed tarball (.tar.gz, .tgz, .tar.xz…): 7-Zip opens one layer at a time, and the first holds only the
    // .tar. Unwrap it into a temporary folder inside the destination (same drive, no second copy elsewhere), then
    // extract the tar — its items are the ones to check
    if (items.length === 1 && !items[0].isDir && /\.tar$/i.test(items[0].path) && !unsafe(items[0].path)) {
      await fs.mkdir(req.destDir, { recursive: true })
      tmp = await fs.mkdtemp(path.join(req.destDir, '.exploreme-'))
      send({ current: items[0].path })
      current = run({ op: 'extract', archive, dest: tmp, overwrite: true })
      const r = await current.result
      if (r.cancelled || cancelled) return { cancelled: true }
      if (r.rc !== 0) return { error: failure(r) }
      archive = path.join(tmp, ...items[0].path.split('/'))
      items = await listItems(archive)
      if (cancelled) return { cancelled: true }
    }
    const exclude: string[] = []
    for (const it of items) {
      if (unsafe(it.path)) notes.push(t('{name}: 展開先の外を指しているため展開しません', { name: it.path }))
      else if (it.link) notes.push(t('{name}: シンボリック リンクは展開しません', { name: it.path }))
      else if (it.encrypted && !it.isDir) notes.push(t('{name}: パスワード付きの項目は展開できません', { name: it.path }))
      else continue
      exclude.push(it.path)
    }
    const files = items.filter((i) => !i.isDir && !exclude.includes(i.path))
    total = files.length
    if (!files.length && exclude.length) return { error: items.some((i) => i.encrypted) ? t('パスワード付きの書庫は展開できません') : undefined }
    await fs.mkdir(req.destDir, { recursive: true })
    current = run({ op: 'extract', archive, dest: req.destDir, overwrite: req.overwrite, exclude }, (done, name) =>
      send({ done, total, current: name })
    )
    const r = await current.result
    // what it was writing when it stopped is incomplete (cancelled, or failed half-way)
    for (const p of r.partial ?? []) await fs.rm(p, { force: true }).catch(() => undefined)
    const done = Math.min(r.done ?? 0, total)
    if (r.cancelled || cancelled) return { done, cancelled: true }
    // "ERROR: CRC Failed : photos/a.jpg": 7-Zip keeps the damaged file — say which ones they are
    for (const l of r.err) {
      const m = /^ERROR: (?:CRC Failed|Data Error|Unexpected end of data)[^:]* : (.+)$/.exec(l.trim())
      if (m) notes.push(t('{name}: 中身が壊れています（元の書庫が壊れている可能性があります）', { name: clean(m[1]) }))
    }
    if (r.rc !== 0 && r.rc !== 1) return { done, error: failure(r) }
    // 1: some items failed and 7-Zip carried on: name them
    if (r.rc === 1) for (const l of r.err) if (clean(l)) notes.push(clean(l))
    return { done: total }
  }
  let final: Partial<OpProgress>
  try {
    final = await steps()
  } catch (err) {
    final = { error: err instanceof Error ? err.message : describeError(err) }
  }
  // the temporary tar goes before the end is announced: the folder is re-listed then
  if (tmp) await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined)
  unregister()
  send({ total, ...final, finished: true, errors: notes.length ? notes : undefined })
}
