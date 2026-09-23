// Runs 7-Zip (7z-wasm: 7-Zip 24.09 compiled to WebAssembly) on a thread of its own: its commands are synchronous
// and a big archive would freeze the main process. One worker per job; the archive's folder and the destination are
// mounted through NODEFS, so 7-Zip reads and writes the real files (Unicode names included).
//
// The RAR decoder inside comes from unRAR. The unRAR source code may not be used to develop a RAR (WinRAR)
// compatible archiver; this app only extracts.
import { parentPort, workerData } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import path from 'node:path'

interface Job {
  moduleDir: string
  op: 'list' | 'extract'
  archive: string
  dest?: string
  overwrite?: boolean
  /** exact archive paths to leave out (links, encrypted items) */
  exclude?: string[]
  /** Int32Array over it: [0] = 1 once cancelled */
  cancel: SharedArrayBuffer
}

interface FSStream {
  fd: number
  path?: string
  flags: number
}
interface SevenZip {
  FS: {
    mkdir(p: string): void
    mount(type: unknown, opts: unknown, at: string): void
    unmount(at: string): void
    chdir(p: string): void
    writeFile(p: string, data: string): void
    close(s: FSStream): void
    write: (...args: unknown[]) => number
    read: (...args: unknown[]) => number
    streams: (FSStream | null)[]
  }
  NODEFS: unknown
  callMain(args: string[]): number
}
type Factory = (opts: Record<string, unknown>) => Promise<SevenZip>

class Cancelled extends Error {}

const job = workerData as Job
const flag = new Int32Array(job.cancel)
const cancelled = (): boolean => Atomics.load(flag, 0) === 1

const post = (m: Record<string, unknown>): void => parentPort!.postMessage(m)

async function main(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const factory = require(path.join(job.moduleDir, '7zz.umd.js')) as Factory
  const out: string[] = []
  const err: string[] = []
  let done = 0
  let lastSent = 0
  const sz = await factory({
    wasmBinary: readFileSync(path.join(job.moduleDir, '7zz.wasm')),
    // no terminal: a password prompt reads end-of-input and fails instead of waiting forever
    stdin: () => null,
    print: (s: string) => {
      if (job.op === 'extract' && s.startsWith('- ')) {
        done++
        if (cancelled()) throw new Cancelled()
        if (done - lastSent >= 8) {
          lastSent = done
          post({ type: 'progress', done, current: s.slice(2) })
        }
      } else out.push(s)
    },
    printErr: (s: string) => err.push(s),
    // 7-Zip's own exit must not end the thread (or set the process's exit code)
    quit: (_status: number, toThrow: unknown) => {
      throw toThrow
    }
  })
  const FS = sz.FS
  // cancel inside a big file too: every read and write checks the flag
  for (const k of ['write', 'read'] as const) {
    const orig = FS[k]
    FS[k] = (...args: unknown[]): number => {
      if (cancelled()) throw new Cancelled()
      return orig.apply(FS, args)
    }
  }
  const mounts: string[] = []
  const mount = (root: string, at: string): void => {
    FS.mkdir(at)
    FS.mount(sz.NODEFS, { root }, at)
    mounts.push(at)
  }
  /** Close what an interrupted run left open (real handles in NODEFS, or the files stay locked). Returns the real
   *  paths of the files it was still writing: they are incomplete. */
  const cleanup = (): string[] => {
    const partial: string[] = []
    for (const s of FS.streams) {
      if (!s || s.fd <= 2) continue
      // O_WRONLY / O_RDWR, under the destination
      if (s.flags & 3 && s.path?.startsWith('/d/')) partial.push(path.join(job.dest!, ...s.path.slice(3).split('/')))
      try {
        FS.close(s)
      } catch {
        /* already gone */
      }
    }
    for (const m of mounts.reverse()) {
      try {
        FS.unmount(m)
      } catch {
        /* nothing to do */
      }
    }
    return partial
  }

  mount(path.dirname(job.archive), '/a')
  const arc = '/a/' + path.basename(job.archive)
  // every file closed before the answer goes out: the caller may open the result straight away
  try {
    if (job.op === 'list') {
      const rc = sz.callMain(['l', '-slt', '-sccUTF-8', '-bsp0', arc])
      cleanup()
      post({ type: 'done', rc, out, err })
      return
    }
    mount(job.dest!, '/d')
    const args = ['x', '-y', '-bb1', '-bsp0', '-sccUTF-8', job.overwrite ? '-aoa' : '-aos', '-o/d']
    if (job.exclude?.length) {
      FS.writeFile('/exclude.txt', job.exclude.join('\n'))
      args.push('-scsUTF-8', '-x@/exclude.txt')
    }
    args.push(arc)
    const rc = sz.callMain(args)
    cleanup()
    post({ type: 'done', rc, out, err, done })
  } catch (e) {
    const partial = cleanup()
    if (e instanceof Cancelled) post({ type: 'done', cancelled: true, out, err, done, partial })
    else post({ type: 'done', rc: 2, out, err: [...err, e instanceof Error ? e.message : String(e)], done, partial })
  }
}

main().catch((e: unknown) => post({ type: 'done', rc: 2, out: [], err: [e instanceof Error ? e.message : String(e)] }))
