// electron-builder afterPack hook: hardens Electron Fuses on packaged Windows binaries.
// Release builds (`npm run dist`) disable CLI inspect arguments; unpacked E2E/bench builds (`dist:dir` or
// `BIPANE_ALLOW_INSPECT=1`) keep `EnableNodeCliInspectArguments` enabled so CDP/remote debugging continues to work.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses'
import { resolveAllowInspect } from './fuse-policy.mjs'

export { resolveAllowInspect }

export async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
  const asar = path.join(context.appOutDir, 'resources', 'app.asar')
  // Skip non-Electron stand-in packs (e.g. scripts/e2e/update/build.mjs dummy.cs prepackaged exe)
  if (!existsSync(exe) || !existsSync(asar)) return

  const allowInspect = resolveAllowInspect(context.targets, process.env)

  await flipFuses(exe, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: allowInspect,
    [FuseV1Options.OnlyLoadAppFromAsar]: true
  })
  console.log(`[after-pack] flipped Electron fuses on ${path.basename(exe)} (inspect=${allowInspect})`)
}

export default afterPack
