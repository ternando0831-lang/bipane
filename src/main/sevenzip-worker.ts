// Runs 7-Zip (7z-wasm: 7-Zip 24.09 compiled to WebAssembly) on a thread of its own: its commands are synchronous
// and a big archive would freeze the main process. One worker per job; the archive's folder and the destination are
// mounted through NODEFS, so 7-Zip reads and writes the real files (Unicode names included).
//
// This is the Linux build of 7-Zip: it does not clean names up for Windows, and "\" is an ordinary character to it.
// So the file system it writes through guards the destination itself (guardNodefs): every name is made one Windows
// can hold (safeName — no "\" or ":" left to escape with), links are never created, and a real path outside the
// mounted folder is refused. The name-based exclusion list the main process sends is on top of that, not instead.
//
// Making a 7z (op `add`): each item the user picked is mounted under the name it gets at the top of the archive
// (/i/<k>/<name>, a file or a folder), and those mounts are read-only; links and junctions inside them are not shown to
// 7-Zip at all (a junction loop would never end, and one pointing elsewhere would pull in what was not picked).
//
// The RAR decoder inside comes from unRAR. The unRAR source code may not be used to develop a RAR (WinRAR)
// compatible archiver; this app only extracts (and makes 7z).
import { parentPort, workerData } from 'node:worker_threads'
import { lstatSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { diskName, safeName } from '@shared/archives'
import { probeItem, type ProbeItem } from './probe'

interface Job {
  moduleDir: string
  op: 'list' | 'extract' | 'test' | 'add'
  /** list / extract / test: the archive */
  archive: string
  dest?: string
  overwrite?: boolean
  /** exact archive paths to leave out (links, encrypted items) */
  exclude?: string[]
  /** extract / test: only these archive paths (as the listing printed them). 7-Zip takes them as wildcards: a name with
   *  * or ? may bring others along — the caller picks what it asked for out of what arrived */
  include?: string[]
  /** test: the archive's listing, to try the password on one item of it picked here (probe.ts) — instead of `include` */
  probe?: ProbeItem[]
  /** list: keep the full lines of the first this many items only, and count the rest (an ISO's install.wim or a big
   *  source tarball holds a million items: every line of them would go to the main process to be parsed there) */
  maxItems?: number
  /** list: stop immediately with `overflow: true` once item count exceeds `maxItems` instead of scanning the rest */
  abortOnOverflow?: boolean
  /** the archive's password (what the user is shown of 7-Zip's lines is masked in sevenzip.ts: hidePassword) */
  password?: string
  /** extract: names put together as they go on the disk (a Mac's decomposed names, 設定 → Mac の付属ファイルを除く) */
  nfc?: boolean
  /** add: the items, each with the name it gets at the top of the archive */
  inputs?: Array<{ real: string; top: string }>
  /** add: where the archive is written (a folder of its own) and its name there */
  outDir?: string
  outName?: string
  /** add: -mx level (1 fast, 5 normal, 9 best) */
  level?: number
  /** add, with a password: the names are encrypted too (-mhe) */
  encryptNames?: boolean
  /** Int32Array over it: [0] = 1 once cancelled */
  cancel: SharedArrayBuffer
}

interface FSStream {
  fd: number
  path?: string
  flags: number
  node?: FSNode
}
interface FSNode {
  name: string
  mode: number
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
    open: (...args: unknown[]) => FSStream
    write: (...args: unknown[]) => number
    read: (...args: unknown[]) => number
    getPath(node: FSNode): string
    streams: (FSStream | null)[]
    ErrnoError: new (errno: number) => Error
  }
  NODEFS: { realPath(node: FSNode): string; node_ops: NodeOps; stream_ops: NodeOps }
  callMain(args: string[]): number
}
type Factory = (opts: Record<string, unknown>) => Promise<SevenZip>

class Cancelled extends Error {}
class Overflow extends Error {}

// emscripten's errno numbers
const EPERM = 63
const EACCES = 2

const job = workerData as Job
const flag = new Int32Array(job.cancel)
const cancelled = (): boolean => Atomics.load(flag, 0) === 1

// (7-Zip's lines go back as they are: the listing's names, dates and sizes, and the items an error names, are read
// there. The password was taken out of every line here, and an item named like it (a password "2026" and every
// "Modified = 2026-…") came out garbled. What the user is shown is masked in sevenzip.ts: hidePassword)
const post = (m: Record<string, unknown>): void => parentPort!.postMessage(m)

/** a real path inside `root` (or root itself), whatever the case */
function inside(p: string, root: string): boolean {
  const r = path.resolve(root).toLowerCase()
  const q = path.resolve(p).toLowerCase()
  return q === r || q.startsWith(r.endsWith(path.sep) ? r : r + path.sep)
}

const mountRoot = (node: FSNode): string => {
  let root = node
  while (root.parent !== root) root = root.parent
  return root.mount.opts.root
}

function guardNodefs(sz: SevenZip): void {
  const { FS, NODEFS } = sz
  const ops = NODEFS.node_ops
  const realPath = NODEFS.realPath.bind(NODEFS)
  NODEFS.realPath = (node: FSNode): string => {
    const p = realPath(node)
    if (!inside(p, mountRoot(node))) throw new FS.ErrnoError(EACCES)
    return p
  }
  // what is written: every name made one Windows can hold before it goes into the real path (joined after the
  // parent's real path as it is) — and put together (NFC) when asked. Only for the destination mount (/d): never
  // rewrite names looked up on the input archive mount (/a...), or an archive with an NFD filename fails ENOENT
  if (job.op === 'extract') {
    const isDest = (node: unknown): boolean => {
      if (!node) return false
      const p = FS.getPath(node as FSNode)
      return p === '/d' || p.startsWith('/d/')
    }
    const name = (s: string): string => safeName(diskName(s, !!job.nfc))
    const renameArg = (op: string, nodeAt: number, argAt: number): void => {
      const orig = ops[op]
      if (!orig) return
      ops[op] = (...args: unknown[]): unknown => {
        if (isDest(args[nodeAt]) && typeof args[argAt] === 'string') args[argAt] = name(args[argAt] as string)
        return orig(...args)
      }
    }
    renameArg('lookup', 0, 1) // (parent, name)
    renameArg('mknod', 0, 1) // (parent, name, mode, dev)
    renameArg('unlink', 0, 1) // (parent, name)
    renameArg('rmdir', 0, 1) // (parent, name)
    renameArg('rename', 1, 2) // (oldNode, newDir, newName)
  }
  // a link in an archive can point anywhere: never create one (the main process names them in its report)
  ops['symlink'] = (): never => {
    throw new FS.ErrnoError(EPERM)
  }
}

/**
 * op `add`: the items' mounts are read-only, and links and junctions in them are not there as far as 7-Zip can tell
 * (each one found is named in `hidden`, as its path in the archive). Only the output folder takes writes.
 */
function guardInputs(sz: SevenZip, outDir: string, hidden: string[]): void {
  const { FS, NODEFS } = sz
  const ops = NODEFS.node_ops
  const isInput = (node: FSNode): boolean => path.resolve(mountRoot(node)).toLowerCase() !== path.resolve(outDir).toLowerCase()
  const isLink = (real: string): boolean => {
    try {
      return lstatSync(real).isSymbolicLink() // (a junction is one to Node; a OneDrive placeholder is not)
    } catch {
      return false
    }
  }
  const inArchive = (vfs: string): string => vfs.replace(/^\/i\/\d+\//, '')
  const readdir = ops['readdir']
  ops['readdir'] = (node: unknown): unknown => {
    const names = readdir(node) as string[]
    const n = node as FSNode
    if (!isInput(n)) return names
    const dir = NODEFS.realPath(n)
    return names.filter((k) => {
      if (k === '.' || k === '..' || !isLink(path.join(dir, k))) return true
      hidden.push(inArchive(FS.getPath(n) + '/' + k))
      return false
    })
  }
  const lookup = ops['lookup']
  ops['lookup'] = (parent: unknown, name: unknown): unknown => {
    const p = parent as FSNode
    if (isInput(p) && typeof name === 'string' && isLink(path.join(NODEFS.realPath(p), name))) throw new FS.ErrnoError(44) // ENOENT
    return lookup(parent, name)
  }
  for (const op of ['mknod', 'rename', 'unlink', 'rmdir', 'setattr']) {
    const orig = ops[op]
    if (!orig) continue
    ops[op] = (...args: unknown[]): unknown => {
      if (isInput(args[0] as FSNode)) throw new FS.ErrnoError(EPERM)
      return orig(...args)
    }
  }
  const open = NODEFS.stream_ops['open']
  NODEFS.stream_ops['open'] = (stream: unknown): unknown => {
    const s = stream as FSStream
    if (s.flags & 3 && s.node && isInput(s.node)) throw new FS.ErrnoError(EACCES)
    return open(stream)
  }
}

async function main(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const factory = require(path.join(job.moduleDir, '7zz.umd.js')) as Factory
  const out: string[] = []
  const err: string[] = []
  const extracted: string[] = [] // "- name" lines: what it wrote (skipped existing items are not printed)
  const hidden: string[] = [] // add: links and junctions left out
  let done = 0
  let lastSent = 0
  // add: how far it is, in bytes read from the items (7-Zip says how many there are before it starts)
  let bytes = 0
  let totalBytes = 0
  let totalFiles = 0
  let current = ''
  let lastPost = 0
  const progress = (force = false): void => {
    const now = Date.now()
    if (!force && now - lastPost < 200) return
    lastPost = now
    post({ type: 'progress', done, current, bytes, totalBytes, totalFiles })
  }
  const max = job.op === 'list' && job.maxItems !== undefined ? job.maxItems : -1
  // `l -slt` with a limit: every item counted (and its size, and the names at the top), only the first `max` kept
  const summary = { count: 0, size: 0, tops: new Set<string>() }
  let listing = false // past the "----------" line: item blocks from here on
  let block = { path: '', dir: false, size: 0 }
  let listLines = 0
  // Emscripten's TTY.stream_ops.write catches JS exceptions thrown from `print` and turns them into FS.ErrnoError(29),
  // which `_fd_write` swallows back to C++ as EIO. Stash the abort error here and rethrow it from `FS.write` (which
  // wraps TTY.write inside `_fd_write`, where non-ErrnoError throws unwind `sz.callMain` immediately).
  let abortError: Cancelled | Overflow | null = null
  const triggerAbort = (errObj: Cancelled | Overflow): never => {
    abortError = errObj
    throw errObj
  }
  const endBlock = (): void => {
    if (!block.path) return
    summary.count++
    if (job.abortOnOverflow && max >= 0 && summary.count > max) {
      block = { path: '', dir: false, size: 0 }
      triggerAbort(new Overflow())
    }
    if (!block.dir) summary.size += block.size
    const top = block.path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '').split('/')[0]
    if (top && summary.tops.size < 2000) summary.tops.add(top)
    block = { path: '', dir: false, size: 0 }
  }
  const listLine = (s: string): void => {
    if ((++listLines & 255) === 0 && cancelled()) triggerAbort(new Cancelled())
    if (!listing) {
      out.push(s)
      if (s === '----------') listing = true
      return
    }
    if (!s.trim()) {
      const keep = summary.count < max
      endBlock()
      if (keep) out.push(s)
      return
    }
    if (summary.count < max) out.push(s)
    const i = s.indexOf(' = ')
    if (i <= 0) return
    const key = s.slice(0, i)
    const value = s.slice(i + 3)
    if (key === 'Path') block.path = value
    else if (key === 'Size') block.size = Number(value) || 0
    else if (key === 'Folder' && value === '+') block.dir = true
    else if (key === 'Attributes' && (/^D/.test(value) || /(?:^|\s)d[-rwxsStT]{9}/.test(value))) block.dir = true
  }
  const sz = await factory({
    wasmBinary: readFileSync(path.join(job.moduleDir, '7zz.wasm')),
    // no terminal: a password prompt reads end-of-input and fails instead of waiting forever
    stdin: () => null,
    print: (s: string) => {
      if (job.op === 'extract' && s.startsWith('- ')) {
        done++
        extracted.push(s.slice(2))
        if (cancelled()) triggerAbort(new Cancelled())
        if (done - lastSent >= 8) {
          lastSent = done
          post({ type: 'progress', done, current: s.slice(2) })
        }
      } else if (job.op === 'add' && s.startsWith('+ ')) {
        done++
        current = s.slice(2)
        if (cancelled()) triggerAbort(new Cancelled())
        progress()
      } else if (max >= 0) listLine(s)
      else {
        if (job.op === 'list' && (++listLines & 255) === 0 && cancelled()) triggerAbort(new Cancelled())
        out.push(s)
        // "Add new data to archive: 2 folders, 3 files, 16006 bytes (16 KiB)": what there is to do
        const m = job.op === 'add' ? /^Add new data to archive:.*?(\d+) files?, (\d+) bytes/.exec(s) : null
        if (m) {
          totalFiles = Number(m[1])
          totalBytes = Number(m[2])
          progress(true)
        }
      }
    },
    printErr: (s: string) => err.push(s),
    // 7-Zip's own exit must not end the thread (or set the process's exit code)
    quit: (_status: number, toThrow: unknown) => {
      throw toThrow
    }
  })
  const FS = sz.FS
  guardNodefs(sz)
  if (job.op === 'add') guardInputs(sz, job.outDir!, hidden)
  // cancel inside a big file too: every read and write checks the flag (and propagates aborts thrown inside `print`)
  for (const k of ['write', 'read'] as const) {
    const orig = FS[k]
    FS[k] = (...args: unknown[]): number => {
      if (abortError) throw abortError
      if (cancelled()) throw new Cancelled()
      try {
        const n = orig.apply(FS, args)
        if (abortError) throw abortError
        if (k === 'read' && job.op === 'add' && (args[0] as FSStream).path?.startsWith('/i/')) {
          bytes += n
          progress()
        }
        return n
      } catch (e) {
        if (abortError) throw abortError
        throw e
      }
    }
  }
  // every file it opens for writing under the destination, by its real path (as NODEFS resolved it — names made
  // Windows-safe, ".." already gone): the main process marks exactly these (Mark of the Web). Mapping 7-Zip's printed
  // item names back to files missed the ones whose names 7-Zip rewrote on the way ("a*/../x.exe" → "a_\x.exe")
  const written = new Set<string>()
  const open = FS.open
  FS.open = (...args: unknown[]): FSStream => {
    const s = open.apply(FS, args)
    if (s && s.flags & 3 && s.node && job.dest) {
      try {
        const real = sz.NODEFS.realPath(s.node)
        if (inside(real, job.dest)) written.add(real)
      } catch {
        /* not a NODEFS file (the exclusion list in memory) */
      }
    }
    return s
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
      // O_WRONLY / O_RDWR, under the destination — by the real path NODEFS opened, the form `written` has: put together
      // from the stream's path with "\" (written's join the file with "/"), the half-written file was counted as
      // finished, and moved on after it had been removed (R5, measured)
      if (s.flags & 3 && s.path?.startsWith('/d/')) {
        let real: string | null = null
        try {
          real = s.node ? sz.NODEFS.realPath(s.node) : null
        } catch {
          /* (refused outside the mount: the path put together below) */
        }
        partial.push(real ?? path.join(job.dest!, ...s.path.slice(3).split('/').map((x) => safeName(diskName(x, !!job.nfc)))))
      }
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
  const pw = job.password ? ['-p' + job.password] : []

  if (job.op === 'add') {
    try {
      mount(job.outDir!, '/o')
      FS.mkdir('/i')
      const list: string[] = []
      job.inputs!.forEach((it, k) => {
        FS.mkdir(`/i/${k}`)
        mount(it.real, `/i/${k}/${it.top}`)
        list.push(`/i/${k}/${it.top}`)
      })
      // a list file rather than the arguments: thousands of items would overflow the program's stack
      FS.writeFile('/list.txt', list.join('\n'))
      const args = ['a', '-t7z', `-mx=${job.level ?? 5}`, '-bb1', '-bsp0', '-sccUTF-8', '-scsUTF-8', ...pw]
      if (pw.length && job.encryptNames) args.push('-mhe=on')
      args.push('/o/' + job.outName!, '@/list.txt')
      const rc = sz.callMain(args)
      cleanup()
      progress(true)
      post({ type: 'done', rc, out, err, done, hidden })
    } catch (e) {
      cleanup()
      if (e instanceof Cancelled) post({ type: 'done', cancelled: true, out, err, done, hidden })
      else post({ type: 'done', rc: 2, out, err: [...err, e instanceof Error ? e.message : String(e)], done, hidden })
    }
    return
  }

  // the archive's folder under a name nothing in an archive can know (it sits beside the destination's mount)
  const src = '/a' + randomBytes(8).toString('hex')
  mount(path.dirname(job.archive), src)
  const arc = src + '/' + path.basename(job.archive)
  const unmounted = (l: string): string => l.split(src + '/').join('')
  // every file closed before the answer goes out: the caller may open the result straight away
  try {
    if (job.op === 'list') {
      const rc = sz.callMain(['l', '-slt', '-sccUTF-8', '-bsp0', ...pw, arc])
      if (abortError) throw abortError
      endBlock()
      cleanup()
      post({
        type: 'done',
        rc,
        out,
        err: err.map(unmounted),
        ...(max >= 0 ? { summary: { count: summary.count, size: summary.size, tops: [...summary.tops] } } : {})
      })
      return
    }
    if (job.op === 'test') {
      let include = job.include
      if (job.probe) {
        const pick = probeItem(job.probe)
        if (!pick) {
          // nothing in it needs a password
          cleanup()
          post({ type: 'done', rc: 0, out: [], err: [], untested: true })
          return
        }
        include = [pick.path]
      }
      const args = ['t', '-bsp0', '-sccUTF-8', ...pw]
      if (include?.length) {
        FS.writeFile('/include.txt', include.join('\n'))
        args.push('-scsUTF-8', '-i@/include.txt')
      }
      args.push(arc)
      const rc = sz.callMain(args)
      cleanup()
      post({ type: 'done', rc, out: out.map(unmounted), err: err.map(unmounted) })
      return
    }
    mount(job.dest!, '/d')
    const args = ['x', '-y', '-bb1', '-bsp0', '-sccUTF-8', job.overwrite ? '-aoa' : '-aos', '-o/d', ...pw]
    if (job.exclude?.length || job.include?.length) args.push('-scsUTF-8')
    if (job.exclude?.length) {
      FS.writeFile('/exclude.txt', job.exclude.join('\n'))
      args.push('-x@/exclude.txt')
    }
    if (job.include?.length) {
      FS.writeFile('/include.txt', job.include.join('\n'))
      args.push('-i@/include.txt')
    }
    args.push(arc)
    const rc = sz.callMain(args)
    cleanup()
    post({ type: 'done', rc, out, err: err.map(unmounted), done, extracted, written: [...written] })
  } catch (e) {
    const partial = cleanup()
    const errs2 = err.map(unmounted)
    // what it wrote before stopping is on the disk all the same: the caller still marks it (Mark of the Web)
    if (e instanceof Overflow) {
      post({
        type: 'done',
        rc: 0,
        out,
        err: errs2,
        overflow: true,
        ...(max >= 0 ? { summary: { count: summary.count, size: summary.size, tops: [...summary.tops] } } : {})
      })
    } else if (e instanceof Cancelled) post({ type: 'done', cancelled: true, out, err: errs2, done, partial, extracted, written: [...written] })
    else post({ type: 'done', rc: 2, out, err: [...errs2, e instanceof Error ? e.message : String(e)], done, partial, extracted, written: [...written] })
  }
}

main().catch((e: unknown) => post({ type: 'done', rc: 2, out: [], err: [e instanceof Error ? e.message : String(e)] }))
