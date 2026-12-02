// Cross-shell wrapper for electron-builder so npm scripts on Windows (cmd.exe / PowerShell) can set
// BIPANE_ALLOW_INSPECT=1 without POSIX-only `VAR=1 cmd` syntax.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const env = { ...process.env }
if (args[0] === '--allow-inspect') {
  env.BIPANE_ALLOW_INSPECT = '1'
  args.shift()
}
const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js')
const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, env, stdio: 'inherit' })
process.exit(r.status ?? 1)
