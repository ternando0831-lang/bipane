// The app was called "Explore Me" until 0.11.0, and Electron keeps its profile at %APPDATA%\<app name>. A copy that
// updated from then would start with an empty one (settings, tabs, the activity history, the window position — all
// of localStorage). So it keeps using the old folder: nothing is copied or moved, and the single-instance lock (keyed
// by this folder) is the same as the old version's. Imported first in index.ts: everything after may read userData.
// The old name is package.json's `legacyProductName` (a test build sets its own with -c.extraMetadata).
import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** The app's name before the rename (also the old exe's name: resident.ts repairs the sign-in entry with it). */
export function legacyName(): string | null {
  try {
    const meta = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as { legacyProductName?: unknown }
    return typeof meta.legacyProductName === 'string' && meta.legacyProductName ? meta.legacyProductName : null
  } catch {
    return null
  }
}

/** A profile that has been used: Chromium creates the folder itself at start-up, so an empty one says nothing. */
const used = (dir: string): boolean => existsSync(path.join(dir, 'Local Storage'))

// --user-data-dir (a test instance, a portable setup) names its own profile
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const name = legacyName()
  const current = app.getPath('userData')
  const legacy = name ? path.join(app.getPath('appData'), name) : null
  if (legacy && path.resolve(legacy) !== path.resolve(current) && !used(current) && used(legacy)) {
    app.setPath('userData', legacy)
    console.log('[userdata] using the profile from before the rename:', legacy)
  }
}
