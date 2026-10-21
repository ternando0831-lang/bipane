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
