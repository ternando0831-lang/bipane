import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DirSizeProgress, DupeProgress, ExploreApi, OpProgress, OpRequest, SearchBatch, SearchDone, SearchRequest, UpdateState } from '@shared/types'

/**
 * ipcRenderer.invoke with Electron's "Error invoking remote method 'fs:trash': Error: " taken off a rejection, so the
 * dialogs show what the main process said and nothing else.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function invoke(channel: string, ...args: unknown[]): Promise<any> {
  return ipcRenderer.invoke(channel, ...args).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(msg.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, ''))
  })
}

function on<T>(channel: string): (cb: (v: T) => void) => () => void {
  return (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, v: T): void => cb(v)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }
}

const api: ExploreApi = {
  fs: {
    list: (p) => invoke('fs:list', p),
    peek: (p, max, showHidden) => invoke('fs:peek', p, max, showHidden),
    drives: () => invoke('fs:drives'),
    places: () => invoke('fs:places'),
    recentFiles: (n) => invoke('fs:recentFiles', n),
    exists: (p) => invoke('fs:exists', p),
    stat: (p) => invoke('fs:stat', p),
    listNames: (d) => invoke('fs:listNames', d),
    subdirs: (d, h) => invoke('fs:subdirs', d, h),
    resolve: (i, b, literal) => invoke('fs:resolve', i, b, !!literal),
    readHead: (p, n) => invoke('fs:readHead', p, n),
    mkdir: (p) => invoke('fs:mkdir', p),
    createFile: (p) => invoke('fs:createFile', p),
    rename: (a, b) => invoke('fs:rename', a, b),
    trash: (ps) => invoke('fs:trash', ps),
    hasRecycleBin: (p) => invoke('fs:hasRecycleBin', p),
    restoreTrash: (items) => invoke('fs:restoreTrash', items),
    trashList: (folder, max) => invoke('fs:trashList', folder, max),
    typeNames: (keys) => invoke('fs:typeNames', keys),
    purgeTrash: (items) => invoke('fs:purgeTrash', items),
    emptyTrash: () => invoke('fs:emptyTrash'),
    remove: (ps) => invoke('fs:remove', ps),
    checkConflicts: (s, d) => invoke('fs:checkConflicts', s, d),
    cloud: (ps) => invoke('fs:cloud', ps),
    hash: (req) => invoke('fs:hash', req),
    newFileTypes: () => invoke('fs:newFileTypes'),
    createFromTemplate: (ext, p) => invoke('fs:createFromTemplate', ext, p),
    photoDates: (ps, key) => invoke('fs:photoDates', ps, key),
    photoDatesCancel: (keys) => invoke('fs:photoDatesCancel', keys),
    unblock: (ps) => invoke('fs:unblock', ps),
    findDuplicates: (req) => invoke('fs:findDuplicates', req),
    onDupesProgress: on<DupeProgress>('dupes:progress'),
    run: (req: OpRequest) => invoke('fs:run', req),
    cancel: (id) => invoke('fs:cancel', id),
    busy: (id, on) => ipcRenderer.send('fs:busy', id, on),
    watch: (p) => invoke('fs:watch', p),
    unwatch: (p) => invoke('fs:unwatch', p),
    onProgress: on<OpProgress>('fs:progress'),
    onChanged: on<string>('fs:changed'),
    onDrivesChanged: on<void>('fs:drivesChanged'),
    dirSize: (req) => invoke('fs:dirSize', req),
    onDirSize: on<DirSizeProgress>('fs:dirSize')
  },
  search: {
    start: (req: SearchRequest) => invoke('search:start', req),
    cancel: (id) => invoke('search:cancel', id),
    onBatch: on<SearchBatch>('search:batch'),
    onDone: on<SearchDone>('search:done'),
    everything: () => invoke('search:everything')
  },
  icon: {
    get: (req) => invoke('icon:get', req)
  },
  thumb: {
    get: (req) => invoke('thumb:get', req),
    cancel: (keys) => invoke('thumb:cancel', keys)
  },
  inspect: {
    details: (req) => invoke('inspect:details', req),
    image: (req) => invoke('inspect:image', req),
    imageExts: () => invoke('inspect:imageExts'),
    exe: (req) => invoke('inspect:exe', req),
    certs: (req) => invoke('inspect:certs', req),
    shortcut: (p) => invoke('inspect:shortcut', p),
    bytes: (p, n) => invoke('inspect:bytes', p, n)
  },
  shell: {
    open: (p) => invoke('shell:open', p),
    openInExplorer: (p) => invoke('shell:openInExplorer', p),
    share: (ps) => invoke('shell:share', ps),
    codeEditor: () => invoke('shell:codeEditor'),
    openInCode: (p) => invoke('shell:openInCode', p),
    openWith: (p) => invoke('shell:openWith', p),
    showInExplorer: (p) => invoke('shell:showInExplorer', p),
    properties: (ps) => invoke('shell:properties', ps),
    openTerminal: (d) => invoke('shell:openTerminal', d),
    copyFiles: (ps, cut) => invoke('shell:copyFiles', ps, cut),
    readFiles: () => invoke('shell:readFiles'),
    clearClipboard: () => invoke('shell:clearClipboard'),
    clipKind: () => invoke('shell:clipKind'),
    clipToFile: (p, kind) => invoke('shell:clipToFile', p, kind),
    copyText: (t) => invoke('shell:copyText', t),
    readShortcut: (p) => invoke('shell:readShortcut', p),
    startDrag: (ps) => ipcRenderer.send('shell:startDrag', ps),
    nativeMenu: (req) => invoke('shell:nativeMenu', req),
    canEject: (root) => invoke('shell:canEject', root),
    eject: (root) => invoke('shell:eject', root),
    networkDrive: (req) => invoke('shell:networkDrive', req),
    rotateImage: (p, cw) => invoke('shell:rotateImage', p, cw),
    convertImage: (req) => invoke('shell:convertImage', req)
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggleMaximize'),
    close: () => {
      window.dispatchEvent(new Event('exploreme:before-close'))
      ipcRenderer.send('win:close')
    },
    setTheme: (mode) => ipcRenderer.send('win:setTheme', mode),
    systemDark: () => invoke('win:systemDark'),
    onSystemTheme: on<boolean>('win:systemTheme'),
    hasMica: () => invoke('win:hasMica'),
    hideExtensions: () => invoke('win:hideExtensions'),
    compColor: () => invoke('win:compColor'),
    confirmRecycle: () => invoke('win:confirmRecycle'),
    onMica: on<boolean>('win:mica'),
    accent: () => invoke('win:accent'),
    onAccent: on<string>('win:accent'),
    onHiding: on<void>('win:hiding')
  },
  archive: {
    create: (req) => invoke('archive:create', req),
    list: (z) => invoke('archive:list', z),
    unzip: (req) => invoke('archive:unzip', req),
    lift: (folder) => invoke('archive:lift', folder),
    unlock: (file, password) => invoke('archive:unlock', file, password),
    passwordNeeded: (paths) => invoke('archive:passwordNeeded', paths),
    setOptions: (opts) => ipcRenderer.send('archive:setOptions', opts),
    entries: (req) => invoke('archive:entries', req),
    readParts: (p, names, n) => invoke('archive:readParts', p, names, n),
    openItem: (p) => invoke('archive:openItem', p),
    clipFolder: () => invoke('archive:clipFolder')
  },
  qa: {
    list: () => invoke('qa:list'),
    pin: (p) => invoke('qa:pin', p),
    unpin: (p) => invoke('qa:unpin', p),
    watch: (on) => ipcRenderer.send('qa:watch', on),
    onChanged: on<void>('qa:changed')
  },
  app: {
    launchPaths: () => invoke('app:launchPaths'),
    onOpenPath: on<string>('app:openPath'),
    helperDown: () => invoke('app:helperDown'),
    onHelperDown: on<void>('app:helperDown'),
    setLang: (lang) => ipcRenderer.send('app:setLang', lang),
    version: () => invoke('app:version'),
    isDefaultFileManager: () => invoke('app:isDefaultFileManager'),
    setDefaultFileManager: (on) => invoke('app:setDefaultFileManager', on),
    isWinE: () => invoke('app:isWinE'),
    setWinE: (on) => invoke('app:setWinE', on),
    setResident: (on) => ipcRenderer.send('app:setResident', on),
    loginItem: () => invoke('app:loginItem'),
    setLoginItem: (on) => invoke('app:setLoginItem', on),
    updateState: () => invoke('app:updateState'),
    checkForUpdates: () => invoke('app:checkForUpdates'),
    onUpdateState: on<UpdateState>('app:updateState'),
    installUpdate: () => ipcRenderer.send('app:installUpdate'),
    composeFeedback: (req) => invoke('app:composeFeedback', req),
    setTuning: (t) => ipcRenderer.send('app:setTuning', t),
    setJumpList: (places) => ipcRenderer.send('app:setJumpList', places)
  },
  prefs: {
    publish: (p) => ipcRenderer.send('prefs:publish', p),
    onApply: on<unknown>('prefs:apply'),
    get: () => invoke('prefs:get'),
    onState: on<unknown>('prefs:state'),
    set: (patch) => ipcRenderer.send('prefs:set', patch),
    openWindow: (section) => ipcRenderer.send('prefs:openWindow', section ?? ''),
    onSection: on<string>('prefs:section'),
    pickFolder: () => invoke('prefs:pickFolder'),
    pickBackground: () => invoke('prefs:pickBackground'),
    exportFile: (json) => invoke('prefs:exportFile', json),
    importFile: () => invoke('prefs:importFile')
  },
  pathsFromFiles: (files) => {
    const out: string[] = []
    for (const f of Array.isArray(files) ? files : []) {
      try {
        const p = webUtils.getPathForFile(f)
        if (p) out.push(p)
      } catch {
        /* not a real File (e.g. a virtual item from another app) */
      }
    }
    return out
  }
}

contextBridge.exposeInMainWorld('explore', api)
