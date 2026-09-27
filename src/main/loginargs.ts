/**
 * サインイン時に起動: the arguments Windows runs the exe with at sign-in (resident.ts). Given as they are: Electron
 * quotes each one that needs it when it writes the Run entry (measured 2026-09-27 — quoted here as well, they came out
 * doubled: `"\"C:\dev\Explore-me\""`). Pure, for the unit tests.
 */
export function loginArgs(o: { packaged: boolean; appPath: string; profile: string | null }): string[] {
  const args: string[] = []
  // a development run: electron.exe + the app folder
  if (!o.packaged) args.push(o.appPath)
  // a copy started with a profile of its own (a test instance) starts that profile at sign-in too
  if (o.profile) args.push(`--user-data-dir=${o.profile}`)
  args.push('--background')
  return args
}
