// Pre-dist guard: the packages that ship in app.asar must have no production vulnerabilities.
// npm audit exits non-zero when it finds one, but still prints the JSON report on stdout; stdout is parsed either way.
// If npm cannot run the audit at all (offline / registry down) we warn and allow the build (set AUDIT_SKIP=1 to skip on purpose).
import { execFileSync } from 'node:child_process'

if (process.env.AUDIT_SKIP === '1') {
  console.log('[audit-prod] skipped (AUDIT_SKIP=1)')
  process.exit(0)
}

let out = ''
try {
  out = execFileSync(process.execPath, [process.env.npm_execpath, 'audit', '--omit=dev', '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024
  })
} catch (err) {
  out = typeof err.stdout === 'string' ? err.stdout : String(err.stdout ?? '')
}
let report
try {
  report = JSON.parse(out)
} catch {
  console.warn('[audit-prod] npm audit could not be run (offline?) — continuing without the production audit')
  process.exit(0)
}
const v = report.metadata?.vulnerabilities ?? {}
const total = Number(v.total ?? 0)
if (total > 0) {
  console.error(`[audit-prod] production vulnerabilities found: total ${total} ` +
    `(critical ${v.critical ?? 0}, high ${v.high ?? 0}, moderate ${v.moderate ?? 0}, low ${v.low ?? 0})`)
  process.exit(1)
}
console.log('[audit-prod] production audit clean (0 vulnerabilities)')
