// Builds what the update tests use, under %TEMP%\bipane-e2e\update: the app's stand-in (dummy.cs) and two installers of
// it, 1.0.1 and 1.0.2, made with this repository's NSIS script (build/installer.nsh). They are BipaneTest: an appId of
// their own (dev.terua.exploreme.insttest, so another registration), product name, update cache
// (bipane-insttest-updater) and start menu shortcut. The user's Bipane is not touched.
//
//   node scripts/e2e/update/build.mjs [--old <git ref>]
//
// --old also makes a 1.0.2 from that commit's installer.nsh (out-v2old), to see the checks fail without a change.
// Then installers.ps1 (the installer on its own, no window) and app.mjs (the packaged app, end to end).
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { E2E_ROOT, REPO } from '../harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.join(E2E_ROOT, 'update')
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
/** electron-builder's options that make an installer BipaneTest instead of Bipane */
export const TEST_APP = [
  '-c.appId=dev.terua.exploreme.insttest',
  '-c.productName=BipaneTest',
  '-c.extraMetadata.name=bipane-insttest',
  '-c.nsis.shortcutName=BipaneTest',
  '-c.nsis.createDesktopShortcut=false',
  '-c.nsis.artifactName=BipaneTest-Setup-${version}.${ext}'
]

/** electron-builder from this repository, with these arguments (its output goes to `log`) */
export function builder(args, log, extraEnv) {
  const out = execFileSync(process.execPath, [path.join(REPO, 'node_modules', 'electron-builder', 'cli.js'), ...args], {
    cwd: REPO,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10 * 60_000
  })
  writeFileSync(log, out)
}

function installer(version, outDir, include) {
  const pp = path.join(ROOT, `pp-${version}`)
  rmSync(pp, { recursive: true, force: true })
  mkdirSync(path.join(pp, 'resources'), { recursive: true })
  copyFileSync(path.join(ROOT, 'BipaneTest.exe'), path.join(pp, 'BipaneTest.exe'))
  writeFileSync(path.join(pp, 'marker.txt'), version)
  writeFileSync(path.join(pp, 'resources', 'placeholder.txt'), 'test')
  const args = ['--win', 'nsis', '--prepackaged', pp, '--publish', 'never', ...TEST_APP, `-c.extraMetadata.version=${version}`, `-c.directories.output=${outDir}`]
  if (include) args.push(`-c.nsis.include=${include}`)
  builder(args, path.join(ROOT, `build-${path.basename(outDir)}.log`))
  console.log(`  ${path.join(outDir, `BipaneTest-Setup-${version}.exe`)}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const old = process.argv.indexOf('--old') > 0 ? process.argv[process.argv.indexOf('--old') + 1] : null
  mkdirSync(ROOT, { recursive: true })
  execFileSync(CSC, ['/nologo', '/target:winexe', `/out:${path.join(ROOT, 'BipaneTest.exe')}`, path.join(HERE, 'dummy.cs')], { stdio: 'inherit' })
  installer('1.0.1', path.join(ROOT, 'out-v1'))
  installer('1.0.2', path.join(ROOT, 'out-v2'))
  if (old) {
    const nsh = path.join(ROOT, 'installer-old.nsh')
    writeFileSync(nsh, execFileSync('git', ['show', `${old}:build/installer.nsh`], { cwd: REPO, encoding: 'utf8' }))
    installer('1.0.2', path.join(ROOT, 'out-v2old'), nsh)
  }
}
