// Folders for the benchmark, made once under %TEMP%\explore-me-bench: 10,000 and 100,000 empty files (every tenth
// name Japanese, so the sort and the type names see both). Made again only when a folder does not hold the count.
import { mkdir, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export const BENCH_ROOT = join(tmpdir(), 'explore-me-bench')

export const FIXTURES = [
  { name: 'files-10k', count: 10_000 },
  { name: 'files-100k', count: 100_000 }
]

function fileName(i) {
  const n = String(i).padStart(6, '0')
  return i % 10 === 0 ? `書類 ${n}.txt` : `file ${n}.txt`
}

async function fill(dir, count) {
  await mkdir(dir, { recursive: true })
  const have = new Set(await readdir(dir))
  if (have.size === count) return false
  const todo = []
  for (let i = 1; i <= count; i++) if (!have.has(fileName(i))) todo.push(fileName(i))
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const f = await open(join(dir, todo[next++]), 'w')
      await f.close()
    }
  }
  await Promise.all(Array.from({ length: 32 }, worker))
  return true
}

/** Make whatever is missing; returns { name: path }. */
export async function ensureFixtures(log = console.log) {
  const out = {}
  for (const f of FIXTURES) {
    const dir = join(BENCH_ROOT, f.name)
    const t = Date.now()
    if (await fill(dir, f.count)) log(`made ${f.name} (${f.count} files) in ${((Date.now() - t) / 1000).toFixed(1)} s`)
    out[f.name] = dir
  }
  return out
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  console.log(await ensureFixtures())
}
