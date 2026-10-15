// Starts an installer the way electron-updater does when its installDirectory is set (NsisUpdater.doInstall,
// BaseUpdater.spawnLog): ["--updated", "/S", "/D=<dir>"], spawn(cmd, args, { stdio: 'ignore', env: undefined,
// detached: true }), and waits for it. installers.ps1's T6.
import { spawn } from 'node:child_process'

const [installer, dir] = process.argv.slice(2)
const p = spawn(installer, ['--updated', '/S', `/D=${dir}`], { stdio: 'ignore', env: undefined, detached: true })
p.on('exit', (code) => console.log('  installer exit', code))
