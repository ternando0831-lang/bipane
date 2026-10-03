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

function snapshot() {
  const script =
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress; ' +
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

/** Private working set (what Task Manager shows) and private bytes of `root` and every process under it, in MB. */
export function treeMemory(root) {
  const { procs, perf } = snapshot()
  const inTree = new Set([root])
  for (let grew = true; grew; ) {
    grew = false
    for (const p of procs)
      if (!inTree.has(p.ProcessId) && inTree.has(p.ParentProcessId)) {
        inTree.add(p.ProcessId)
        grew = true
      }
  }
  return sum(inTree, perf)
}

/** The same for every process of these image names (e.g. Files.exe), with their children. */
export function namedMemory(...names) {
  const { procs, perf } = snapshot()
  const want = new Set(names.map((n) => n.toLowerCase()))
  const inTree = new Set(procs.filter((p) => want.has(String(p.Name).toLowerCase())).map((p) => p.ProcessId))
  for (let grew = true; grew; ) {
    grew = false
    for (const p of procs)
      if (!inTree.has(p.ProcessId) && inTree.has(p.ParentProcessId)) {
        inTree.add(p.ProcessId)
        grew = true
      }
  }
  return sum(inTree, perf)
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
