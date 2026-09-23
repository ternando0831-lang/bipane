// Runs 7-Zip (7z-wasm: 7-Zip 24.09 compiled to WebAssembly) on a thread of its own: its commands are synchronous
// and a big archive would freeze the main process. One worker per job; the archive's folder and the destination are
// mounted through NODEFS, so 7-Zip reads and writes the real files (Unicode names included).
//
// This is the Linux build of 7-Zip: it does not clean names up for Windows, and "\" is an ordinary character to it.
// So the file system it writes through guards the destination itself (guardNodefs): every name is made one Windows
// can hold (safeName — no "\" or ":" left to escape with), links are never created, and a real path outside the
// mounted folder is refused. The name-based exclusion list the main process sends is on top of that, not instead.
//
// The RAR decoder inside comes from unRAR. The unRAR source code may not be used to develop a RAR (WinRAR)
// compatible archiver; this app only extracts.
import { parentPort, workerData } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { safeName } from '@shared/archives'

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
interface FSNode {
  name: string
  parent: FSNode
  mount: { opts: { root: string } }
}
type NodeOps = Record<string, (...args: unknown[]) => unknown>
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
    ErrnoError: new (errno: number) => Error
  }
  NODEFS: { realPath(node: FSNode): string; node_ops: NodeOps }
  callMain(args: string[]): number
}
type Factory = (opts: Record<string, unknown>) => Promise<SevenZip>

class Cancelled extends Error {}

// emscripten's errno numbers
const EPERM = 63
const EACCES = 2

const job = workerData as Job
const flag = new Int32Array(job.cancel)
const cancelled = (): boolean => Atomics.load(flag, 0) === 1

const post = (m: Record<string, unknown>): void => parentPort!.postMessage(m)

/** a real path inside `root` (or root itself), whatever the case */
function inside(p: string, root: string): boolean {
  const r = path.resolve(root).toLowerCase()
  const q = path.resolve(p).toLowerCase()
  return q === r || q.startsWith(r.endsWith(path.sep) ? r : r + path.sep)
}

function guardNodefs(sz: SevenZip): void {
  const { FS, NODEFS } = sz
  const ops = NODEFS.node_ops
  const realPath = NODEFS.realPath.bind(NODEFS)
  NODEFS.realPath = (node: FSNode): string => {
    const p = realPath(node)
    let root = node
    while (root.parent !== root) root = root.parent
    if (!inside(p, root.mount.opts.root)) throw new FS.ErrnoError(EACCES)
    return p
  }
  // the name a node operation is handed goes into the real path as it is (joined after the parent's real path):
  // make it one Windows can hold before it gets there
  const renameArg = (op: string, at: number): void => {
    const orig = ops[op]
    if (!orig) return
    ops[op] = (...args: unknown[]): unknown => {
      if (typeof args[at] === 'string') args[at] = safeName(args[at] as string)
      return orig(...args)
    }
  }
  renameArg('lookup', 1) // (parent, name)
  renameArg('mknod', 1) // (parent, name, mode, dev)
  renameArg('unlink', 1) // (parent, name)
  renameArg('rmdir', 1) // (parent, name)
  renameArg('rename', 2) // (oldNode, newDir, newName)
  // a link in an archive can point anywhere: never create one (the main process names them in its report)
  ops['symlink'] = (): never => {
    throw new FS.ErrnoError(EPERM)
  }
}

async function main(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const factory = require(path.join(job.moduleDir, '7zz.umd.js')) as Factory
  const out: string[] = []
  const err: string[] = []
  const extracted: string[] = [] // "- name" lines: what it wrote (skipped existing items are not printed)
  let done = 0
  let lastSent = 0
  const sz = await factory({
    wasmBinary: readFileSync(path.join(job.moduleDir, '7zz.wasm')),
    // no terminal: a password prompt reads end-of-input and fails instead of waiting forever
    stdin: () => null,
    print: (s: string) => {
      if (job.op === 'extract' && s.startsWith('- ')) {
        done++
        extracted.push(s.slice(2))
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
  guardNodefs(sz)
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
      if (s.flags & 3 && s.path?.startsWith('/d/')) partial.push(path.join(job.dest!, ...s.path.slice(3).split('/').map(safeName)))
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

  // the archive's folder under a name nothing in an archive can know (it sits beside the destination's mount)
  const src = '/a' + randomBytes(8).toString('hex')
  mount(path.dirname(job.archive), src)
  const arc = src + '/' + path.basename(job.archive)
  // every file closed before the answer goes out: the caller may open the result straight away
  try {
    if (job.op === 'list') {
      const rc = sz.callMain(['l', '-slt', '-sccUTF-8', '-bsp0', arc])
      cleanup()
      post({ type: 'done', rc, out, err: err.map((l) => l.split(src + '/').join('')) })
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
    post({ type: 'done', rc, out, err: err.map((l) => l.split(src + '/').join('')), done, extracted })
  } catch (e) {
    const partial = cleanup()
    const errs = err.map((l) => l.split(src + '/').join(''))
    if (e instanceof Cancelled) post({ type: 'done', cancelled: true, out, err: errs, done, partial })
    else post({ type: 'done', rc: 2, out, err: [...errs, e instanceof Error ? e.message : String(e)], done, partial })
  }
}

main().catch((e: unknown) => post({ type: 'done', rc: 2, out: [], err: [e instanceof Error ? e.message : String(e)] }))
