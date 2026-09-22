import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { WebContents } from 'electron'
import type { OpProgress } from '@shared/types'
import { describeError } from './listing'
import { registerJob } from './fsops'

// Windows ships bsdtar (libarchive) which reads and writes zip. Git's tar comes first on PATH, so the
// System32 copy is spawned by its full path. Arguments go as an array: no shell, so names with spaces,
// quotes or Japanese are safe.
const TAR = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe')

async function countFiles(p: string): Promise<number> {
  try {
    const st = await fs.lstat(p)
    if (!st.isDirectory()) return 1
    let n = 1
    for (const k of await fs.readdir(p)) n += await countFiles(path.join(p, k))
    return n
  } catch {
    return 1
  }
}

/** Run tar, counting `-v` lines on stderr as progress. Resolves with the exit code; rejects on spawn error. */
function runTar(args: string[], onLine: (line: string) => void, register: (kill: () => void) => void): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(TAR, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let buf = ''
    let tail = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => {
      buf += d
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const l of lines) {
        if (l.trim()) {
          onLine(l)
          tail = (tail + '\n' + l).slice(-2000)
        }
      }
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ code: code ?? -1, stderr: (tail + '\n' + buf).trim() }))
    register(() => child.kill())
  })
}

/** Names in the archive (top level, unique) and the number of entries. */
export async function listZip(zip: string): Promise<{ names: string[]; count: number }> {
  const top = new Set<string>()
  let count = 0
  const r = await runTar(['-tf', zip], () => undefined, () => undefined).catch((e) => {
    throw new Error(describeError(e))
  })
  // -t prints to stdout, which we ignored above; run again capturing stdout for the names
  if (r.code !== 0) throw new Error(r.stderr || 'zip を読めません')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(TAR, ['-tf', zip], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      buf += d
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const l of lines) {
        if (!l) continue
        count++
        top.add(l.replace(/^\.?\//, '').split('/')[0])
      }
    })
    child.on('error', reject)
    child.on('exit', () => resolve())
  })
  return { names: [...top], count }
}

/** Create a zip from `sources` (any folders). Each parent folder becomes a `-C` so archive paths stay relative. */
export async function zipPaths(req: { id: string; sources: string[]; out: string }, wc: WebContents): Promise<void> {
  const send = (p: Partial<OpProgress>): void => {
    if (!wc.isDestroyed()) wc.send('fs:progress', { id: req.id, done: 0, total: 0, current: '', finished: false, ...p })
  }
  let kill: (() => void) | null = null
  let cancelled = false
  const unregister = registerJob(req.id, () => {
    cancelled = true
    kill?.()
  })
  try {
    send({ current: '項目を数えています…' })
    let total = 0
    for (const s of req.sources) total += await countFiles(s)
    // hdrcharset=UTF-8 sets the zip's UTF-8 name flag; without it bsdtar maps Japanese names to '?' (CP437)
    const args = ['-a', '-cvf', req.out, '--options', 'hdrcharset=UTF-8']
    let lastDir = ''
    for (const s of req.sources) {
      const dir = path.dirname(s)
      if (dir !== lastDir) {
        args.push('-C', dir)
        lastDir = dir
      }
      args.push(path.basename(s))
    }
    let done = 0
    const r = await runTar(
      args,
      (line) => {
        done++
        if (done % 8 === 0) send({ done, total, current: line.replace(/^a\s+/, '') })
      },
      (k) => (kill = k)
    )
    if (cancelled) {
      await fs.rm(req.out, { force: true }).catch(() => undefined)
      send({ done, total, finished: true, cancelled: true })
    } else if (r.code !== 0) {
      await fs.rm(req.out, { force: true }).catch(() => undefined)
      send({ done, total, finished: true, error: r.stderr || `tar が終了コード ${r.code} で終了しました` })
    } else {
      send({ done: total, total, finished: true })
    }
  } catch (err) {
    send({ finished: true, error: describeError(err) })
  } finally {
    unregister()
  }
}

export async function unzip(req: { id: string; zip: string; destDir: string; overwrite: boolean }, wc: WebContents): Promise<void> {
  const send = (p: Partial<OpProgress>): void => {
    if (!wc.isDestroyed()) wc.send('fs:progress', { id: req.id, done: 0, total: 0, current: '', finished: false, ...p })
  }
  let kill: (() => void) | null = null
  let cancelled = false
  const unregister = registerJob(req.id, () => {
    cancelled = true
    kill?.()
  })
  try {
    const { count } = await listZip(req.zip)
    await fs.mkdir(req.destDir, { recursive: true })
    const args = ['-xvf', req.zip, '-C', req.destDir]
    if (!req.overwrite) args.push('-k') // keep existing files
    let done = 0
    const r = await runTar(
      args,
      (line) => {
        done++
        if (done % 8 === 0) send({ done, total: count, current: line.replace(/^x\s+/, '') })
      },
      (k) => (kill = k)
    )
    if (cancelled) send({ done, total: count, finished: true, cancelled: true })
    else if (r.code !== 0) send({ done, total: count, finished: true, error: r.stderr || `tar が終了コード ${r.code} で終了しました` })
    else send({ done: count, total: count, finished: true })
  } catch (err) {
    send({ finished: true, error: describeError(err) })
  } finally {
    unregister()
  }
}
