// The 7-Zip worker itself (7z-wasm on a thread): bundled here as electron-vite bundles it, and run on a real archive
// in a temporary folder. Slower than the rest (the WebAssembly module loads for each run): a few seconds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'

const root = process.cwd()
const work = mkdtempSync(path.join(os.tmpdir(), 'bipane-7z-test-'))
const workerFile = path.join(work, 'worker.cjs')

async function bundle(): Promise<void> {
  await build({
    entryPoints: [path.join(root, 'src', 'main', 'sevenzip-worker.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: workerFile,
    alias: { '@shared': path.join(root, 'src', 'shared') },
    logLevel: 'warning'
  })
}

interface Done {
  type: 'done'
  rc?: number
  out: string[]
  err: string[]
  cancelled?: boolean
  overflow?: boolean
  summary?: { count: number; size: number; tops: string[] }
}

function run(data: Record<string, unknown>): Promise<Done> {
  return new Promise((resolve, reject) => {
    const w = new Worker(workerFile, { workerData: { moduleDir: path.join(root, 'node_modules', '7z-wasm'), cancel: new SharedArrayBuffer(4), ...data } })
    w.on('message', (m: { type: string }) => {
      if (m.type !== 'done') return
      resolve(m as Done)
      void w.terminate()
    })
    w.on('error', reject)
  })
}

test('7-Zip worker: a listing with a password keeps names, dates and sizes that contain it (R5)', async () => {
  try {
    await bundle()
    const input = path.join(work, 'in', 'photos 2026')
    mkdirSync(input, { recursive: true })
    writeFileSync(path.join(input, '2026-report.txt'), 'x'.repeat(2026))
    const outDir = path.join(work, 'out')
    mkdirSync(outDir)
    const made = await run({ op: 'add', archive: '', inputs: [{ real: input, top: 'photos 2026' }], outDir, outName: 't.7z', level: 1, password: '2026' })
    assert.equal(made.rc, 0)
    const r = await run({ op: 'list', archive: path.join(outDir, 't.7z'), password: '2026' })
    assert.equal(r.rc, 0)
    const items = r.out.slice(r.out.indexOf('----------'))
    assert.ok(items.includes('Path = photos 2026'), JSON.stringify(items))
    assert.ok(items.includes('Path = photos 2026/2026-report.txt'), JSON.stringify(items))
    assert.ok(items.includes('Size = 2026'), JSON.stringify(items))
    assert.ok(items.some((l) => /^Modified = \d{4}-\d\d-\d\d /.test(l)), JSON.stringify(items))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('7-Zip worker: extracting an NFD-named archive with nfc=true opens the input archive and normalizes only extracted output', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bipane-7z-nfd-'))
  const wFile = path.join(dir, 'worker.cjs')
  try {
    await build({
      entryPoints: [path.join(root, 'src', 'main', 'sevenzip-worker.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: wFile,
      alias: { '@shared': path.join(root, 'src', 'shared') },
      logLevel: 'warning'
    })
    const runHere = (data: Record<string, unknown>): Promise<Done> =>
      new Promise((resolve, reject) => {
        const w = new Worker(wFile, { workerData: { moduleDir: path.join(root, 'node_modules', '7z-wasm'), cancel: new SharedArrayBuffer(4), ...data } })
        w.on('message', (m: { type: string }) => {
          if (m.type !== 'done') return
          resolve(m as Done)
          void w.terminate()
        })
        w.on('error', reject)
      })
    const nfd = 'か\u3099'
    const nfc = 'が'
    const inDir = path.join(dir, 'in')
    mkdirSync(inDir)
    writeFileSync(path.join(inDir, `${nfd}.txt`), 'hello-nfd')

    const arcDir = path.join(dir, 'arc')
    mkdirSync(arcDir)
    const arcName = `${nfd}.7z`
    const made = await runHere({
      op: 'add',
      archive: '',
      inputs: [{ real: path.join(inDir, `${nfd}.txt`), top: `${nfd}.txt` }],
      outDir: arcDir,
      outName: arcName,
      level: 1
    })
    assert.equal(made.rc, 0, JSON.stringify(made.err))

    // 1) Extract into a separate destination folder with nfc=true
    const dest1 = path.join(dir, 'dest1')
    mkdirSync(dest1)
    const ext1 = await runHere({ op: 'extract', archive: path.join(arcDir, arcName), dest: dest1, overwrite: true, nfc: true })
    assert.equal(ext1.rc, 0, JSON.stringify(ext1.err))

    // 2) Extract into the SAME folder as the NFD archive itself (exercises /a... vs /d mountpoint separation)
    const ext2 = await runHere({ op: 'extract', archive: path.join(arcDir, arcName), dest: arcDir, overwrite: true, nfc: true })
    assert.equal(ext2.rc, 0, JSON.stringify(ext2.err))

    const { readdirSync } = await import('node:fs')
    assert.ok(readdirSync(dest1).includes(`${nfc}.txt`), `expected NFC output in dest1, got ${JSON.stringify(readdirSync(dest1))}`)
    assert.ok(readdirSync(arcDir).includes(`${nfc}.txt`), `expected NFC output in arcDir, got ${JSON.stringify(readdirSync(arcDir))}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('7-Zip worker: list honors SharedArrayBuffer cancel and abortOnOverflow separately', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bipane-7z-limits-'))
  const wFile = path.join(dir, 'worker.cjs')
  try {
    await build({
      entryPoints: [path.join(root, 'src', 'main', 'sevenzip-worker.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: wFile,
      alias: { '@shared': path.join(root, 'src', 'shared') },
      logLevel: 'warning'
    })
    const runHere = (data: Record<string, unknown>, sab = new SharedArrayBuffer(4)): Promise<Done> =>
      new Promise((resolve, reject) => {
        const w = new Worker(wFile, { workerData: { moduleDir: path.join(root, 'node_modules', '7z-wasm'), cancel: sab, ...data } })
        w.on('message', (m: { type: string }) => {
          if (m.type !== 'done') return
          resolve(m as Done)
          void w.terminate()
        })
        w.on('error', reject)
      })
    // Build a real 7z archive with 60 files (produces >700 lines of `7z l -slt`, well past the 256-line check stride)
    const inDir = path.join(dir, 'in')
    mkdirSync(inDir)
    for (let i = 0; i < 60; i++) writeFileSync(path.join(inDir, `f-${String(i).padStart(3, '0')}.txt`), `item-${i}`)
    const arcDir = path.join(dir, 'arc')
    mkdirSync(arcDir)
    const made = await runHere({
      op: 'add',
      archive: '',
      inputs: [{ real: inDir, top: 'many' }],
      outDir: arcDir,
      outName: 'many.7z',
      level: 1
    })
    assert.equal(made.rc, 0, JSON.stringify(made.err))
    const arcPath = path.join(arcDir, 'many.7z')

    // 1) abortOnOverflow: stops early with overflow=true, rc=0, and cancelled falsy
    const over = await runHere({ op: 'list', archive: arcPath, maxItems: 5, abortOnOverflow: true })
    assert.equal(over.rc, 0)
    assert.equal(over.overflow, true)
    assert.ok(!over.cancelled, 'overflow must not be reported as cancelled')
    assert.ok((over.summary?.count ?? 0) > 5 && (over.summary?.count ?? 0) < 60, `expected early abort, got count=${over.summary?.count}`)

    // 2) SharedArrayBuffer cancellation during list: returns cancelled=true and overflow falsy
    const sab = new SharedArrayBuffer(4)
    Atomics.store(new Int32Array(sab), 0, 1)
    const cancelled = await runHere({ op: 'list', archive: arcPath, maxItems: 1000, abortOnOverflow: true }, sab)
    assert.equal(cancelled.cancelled, true)
    assert.ok(!cancelled.overflow, 'cancelled list must not be reported as overflow')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
