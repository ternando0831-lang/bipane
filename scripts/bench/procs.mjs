// Processes for the benchmark: memory of a process tree, stopping one by id.
import { execFileSync } from 'node:child_process'

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

export function kill(pid) {
  try {
    execFileSync('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    /* already gone */
  }
}

/** Every process (with when it started: `Born`, FILETIME) and the performance counters' memory per process id. */
function snapshot() {
  const script =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n='Born';e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress; " +
    "'@@'; Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Select-Object IDProcess,WorkingSetPrivate,PrivateBytes | ConvertTo-Json -Compress"
  const out = execFileSync(POWERSHELL, ['-NoProfile', '-Command', script], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const [a, b] = out.split('@@')
  return { procs: JSON.parse(a), perf: new Map(JSON.parse(b).map((p) => [p.IDProcess, p])) }
}

function sum(ids, perf) {
  let ws = 0
  let priv = 0
  let n = 0
  for (const pid of ids) {
    const p = perf.get(pid)
    if (!p) continue
    ws += Number(p.WorkingSetPrivate)
    priv += Number(p.PrivateBytes)
    n++
  }
  return { workingSetPrivateMB: +(ws / 1048576).toFixed(1), privateBytesMB: +(priv / 1048576).toFixed(1), processes: n }
}

/**
 * `start` and every process under it. A child is one started after its parent: Windows hands a finished process's id to
 * the next one, so a process whose parent died long ago can name an id that is ours now. What that leaves out is said in
 * `stale`. (2026-10-13: one run counted 21 processes and 555 MB for 0.16.1 against 0.16.0's 6 and 153; the next run, with
 * this check, counted 6 and 154 and left nothing out — the cause of the one count is not known.)
 */
function tree(procs, start) {
  const born = new Map(procs.map((p) => [p.ProcessId, Number(p.Born) || 0]))
  const inTree = new Set(start)
  const stale = new Set()
  for (let grew = true; grew; ) {
    grew = false
    for (const p of procs) {
      if (inTree.has(p.ProcessId) || !inTree.has(p.ParentProcessId)) continue
      if ((born.get(p.ProcessId) ?? 0) < (born.get(p.ParentProcessId) ?? 0)) {
        stale.add(`${p.Name}#${p.ProcessId}`)
        continue
      }
      inTree.add(p.ProcessId)
      grew = true
    }
  }
  return { inTree, stale: [...stale] }
}
function withStale(r, stale) {
  return stale.length ? { ...r, stale } : r
}

/** Private working set (what Task Manager shows) and private bytes of `root` and every process under it, in MB. */
export function treeMemory(root) {
  const { procs, perf } = snapshot()
  const { inTree, stale } = tree(procs, [root])
  return withStale(sum(inTree, perf), stale)
}

/** The same for every process of these image names (e.g. Files.exe), with their children. */
export function namedMemory(...names) {
  const { procs, perf } = snapshot()
  const want = new Set(names.map((n) => n.toLowerCase()))
  const { inTree, stale } = tree(procs, procs.filter((p) => want.has(String(p.Name).toLowerCase())).map((p) => p.ProcessId))
  return withStale(sum(inTree, perf), stale)
}

/** Ids of the running processes with this image name. */
export function pidsOf(name) {
  const { procs } = snapshot()
  return procs.filter((p) => String(p.Name).toLowerCase() === name.toLowerCase()).map((p) => p.ProcessId)
}

/** Ids of the processes named one of `names` whose command line holds `text` (a test copy started with a profile of its
 *  own), without their children. The names matter: the shell that started the benchmark has the profile in its own
 *  command line too (an environment variable), and stopping it stopped the benchmark. */
export function pidsWithArg(text, names = ['Bipane.exe', 'Explore Me.exe', 'electron.exe']) {
  const out = execFileSync(
    POWERSHELL,
    ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'],
    { encoding: 'utf8', maxBuffer: 64 << 20 }
  )
  const procs = JSON.parse(out)
  const want = new Set(names.map((n) => n.toLowerCase()))
  const hits = new Set(procs.filter((p) => want.has(String(p.Name).toLowerCase()) && String(p.CommandLine ?? '').includes(text)).map((p) => p.ProcessId))
  // the top of each tree only: Electron passes the profile on to its own children too
  return procs.filter((p) => hits.has(p.ProcessId) && !hits.has(p.ParentProcessId)).map((p) => p.ProcessId)
}
