// The address bar's shell: names (shell:startup, shell:downloads…), as Explorer's address bar takes them: the folders on
// the disk they stand for. Pure: index.ts gives Windows' environment and Electron's known folders, the tests their own.
// Virtual folders (shell:RecycleBinFolder, shell:::{GUID}) are not folders on the disk: they stay unknown here.

/** Electron's own known folders (they follow a redirection to OneDrive, as Windows' do) */
export type KnownFolder = 'home' | 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos'

const WIN = 'Microsoft\\Windows'

/** shell: name (lower case, spaces as written by Windows) → where it is, from the environment or a known folder */
const NAMES: Record<string, (env: (k: string) => string, known: (k: KnownFolder) => string) => string> = {
  desktop: (_e, k) => k('desktop'),
  downloads: (_e, k) => k('downloads'),
  personal: (_e, k) => k('documents'),
  documents: (_e, k) => k('documents'),
  'my pictures': (_e, k) => k('pictures'),
  'my music': (_e, k) => k('music'),
  'my video': (_e, k) => k('videos'),
  'camera roll': (_e, k) => join(k('pictures'), 'Camera Roll'),
  screenshots: (_e, k) => join(k('pictures'), 'Screenshots'),
  profile: (_e, k) => k('home'),
  appdata: (e) => e('APPDATA'),
  'local appdata': (e) => e('LOCALAPPDATA'),
  localappdata: (e) => e('LOCALAPPDATA'),
  localappdatalow: (_e, k) => join(k('home'), 'AppData\\LocalLow'),
  startup: (e) => join(e('APPDATA'), WIN + '\\Start Menu\\Programs\\Startup'),
  programs: (e) => join(e('APPDATA'), WIN + '\\Start Menu\\Programs'),
  'start menu': (e) => join(e('APPDATA'), WIN + '\\Start Menu'),
  sendto: (e) => join(e('APPDATA'), WIN + '\\SendTo'),
  recent: (e) => join(e('APPDATA'), WIN + '\\Recent'),
  templates: (e) => join(e('APPDATA'), WIN + '\\Templates'),
  'quick launch': (e) => join(e('APPDATA'), 'Microsoft\\Internet Explorer\\Quick Launch'),
  'user pinned': (e) => join(e('APPDATA'), 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned'),
  cache: (e) => join(e('LOCALAPPDATA'), WIN + '\\INetCache'),
  history: (e) => join(e('LOCALAPPDATA'), WIN + '\\History'),
  cookies: (e) => join(e('LOCALAPPDATA'), WIN + '\\INetCookies'),
  'common startup': (e) => join(e('ProgramData'), WIN + '\\Start Menu\\Programs\\StartUp'),
  'common programs': (e) => join(e('ProgramData'), WIN + '\\Start Menu\\Programs'),
  'common start menu': (e) => join(e('ProgramData'), WIN + '\\Start Menu'),
  'common appdata': (e) => e('ProgramData'),
  public: (e) => e('PUBLIC'),
  windows: (e) => e('SystemRoot'),
  system: (e) => join(e('SystemRoot'), 'System32'),
  fonts: (e) => join(e('SystemRoot'), 'Fonts'),
  programfiles: (e) => e('ProgramFiles'),
  programfilesx86: (e) => e('ProgramFiles(x86)'),
  onedrive: (e) => e('OneDrive')
}

function join(a: string, b: string): string {
  return a ? a.replace(/\\+$/, '') + '\\' + b : ''
}

/**
 * `shell:name` (and `shell:name\below`) as a path on the disk; null when it is not one this knows, or what it stands for
 * is not set on this PC (no OneDrive). The case of the name does not matter, as in Explorer.
 */
export function shellFolder(text: string, env: (k: string) => string, known: (k: KnownFolder) => string): string | null {
  const m = /^shell:([^\\/:]+)(?:[\\/](.*))?$/i.exec(text.trim())
  if (!m) return null
  // (its own names only: "shell:constructor" found Object, and "shell:__proto__" its prototype — the address bar showed
  // "s.match is not a function": R5)
  const key = m[1].trim().toLowerCase()
  const make = Object.hasOwn(NAMES, key) ? NAMES[key] : undefined
  if (!make) return null
  const root = make(env, known)
  if (!root) return null
  const below = (m[2] ?? '').replace(/\//g, '\\').replace(/^\\+|\\+$/g, '')
  return below ? join(root, below) : root
}
