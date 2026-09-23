import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DirSizeProgress, ExploreApi, OpProgress, OpRequest, SearchBatch, SearchDone, SearchRequest } from '@shared/types'

function on<T>(channel: string): (cb: (v: T) => void) => () => void {
  return (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, v: T): void => cb(v)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }
}

const api: ExploreApi = {
  fs: {
    list: (p) => ipcRenderer.invoke('fs:list', p),
    drives: () => ipcRenderer.invoke('fs:drives'),
    places: () => ipcRenderer.invoke('fs:places'),
    recentFiles: (n) => ipcRenderer.invoke('fs:recentFiles', n),
    exists: (p) => ipcRenderer.invoke('fs:exists', p),
    stat: (p) => ipcRenderer.invoke('fs:stat', p),
    listNames: (d) => ipcRenderer.invoke('fs:listNames', d),
    subdirs: (d) => ipcRenderer.invoke('fs:subdirs', d),
    resolve: (i, b) => ipcRenderer.invoke('fs:resolve', i, b),
    readHead: (p, n) => ipcRenderer.invoke('fs:readHead', p, n),
    mkdir: (p) => ipcRenderer.invoke('fs:mkdir', p),
    createFile: (p) => ipcRenderer.invoke('fs:createFile', p),
    rename: (a, b) => ipcRenderer.invoke('fs:rename', a, b),
    trash: (ps) => ipcRenderer.invoke('fs:trash', ps),
    remove: (ps) => ipcRenderer.invoke('fs:remove', ps),
    checkConflicts: (s, d) => ipcRenderer.invoke('fs:checkConflicts', s, d),
    run: (req: OpRequest) => ipcRenderer.invoke('fs:run', req),
    cancel: (id) => ipcRenderer.invoke('fs:cancel', id),
    watch: (p) => ipcRenderer.invoke('fs:watch', p),
    unwatch: (p) => ipcRenderer.invoke('fs:unwatch', p),
    onProgress: on<OpProgress>('fs:progress'),
    onChanged: on<string>('fs:changed'),
    dirSize: (req) => ipcRenderer.invoke('fs:dirSize', req),
    onDirSize: on<DirSizeProgress>('fs:dirSize')
  },
  search: {
    start: (req: SearchRequest) => ipcRenderer.invoke('search:start', req),
    cancel: (id) => ipcRenderer.invoke('search:cancel', id),
    onBatch: on<SearchBatch>('search:batch'),
    onDone: on<SearchDone>('search:done')
  },
  icon: {
    get: (req) => ipcRenderer.invoke('icon:get', req)
  },
  thumb: {
    get: (req) => ipcRenderer.invoke('thumb:get', req),
    cancel: (keys) => ipcRenderer.invoke('thumb:cancel', keys)
  },
  shell: {
    open: (p) => ipcRenderer.invoke('shell:open', p),
    openWith: (p) => ipcRenderer.invoke('shell:openWith', p),
    showInExplorer: (p) => ipcRenderer.invoke('shell:showInExplorer', p),
    properties: (ps) => ipcRenderer.invoke('shell:properties', ps),
    openTerminal: (d) => ipcRenderer.invoke('shell:openTerminal', d),
    copyFiles: (ps, cut) => ipcRenderer.invoke('shell:copyFiles', ps, cut),
    readFiles: () => ipcRenderer.invoke('shell:readFiles'),
    clearClipboard: () => ipcRenderer.invoke('shell:clearClipboard'),
    copyText: (t) => ipcRenderer.invoke('shell:copyText', t),
    readShortcut: (p) => ipcRenderer.invoke('shell:readShortcut', p),
    startDrag: (ps) => ipcRenderer.send('shell:startDrag', ps),
    nativeMenu: (req) => ipcRenderer.invoke('shell:nativeMenu', req)
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggleMaximize'),
    close: () => ipcRenderer.send('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
    onMaximized: on<boolean>('win:maximized'),
    setTheme: (mode) => ipcRenderer.send('win:setTheme', mode),
    systemDark: () => ipcRenderer.invoke('win:systemDark'),
    onSystemTheme: on<boolean>('win:systemTheme'),
    hasMica: () => ipcRenderer.invoke('win:hasMica'),
    hideExtensions: () => ipcRenderer.invoke('win:hideExtensions'),
    onMica: on<boolean>('win:mica'),
    accent: () => ipcRenderer.invoke('win:accent'),
    onAccent: on<string>('win:accent')
  },
  archive: {
    zip: (req) => ipcRenderer.invoke('archive:zip', req),
    list: (z) => ipcRenderer.invoke('archive:list', z),
    unzip: (req) => ipcRenderer.invoke('archive:unzip', req)
  },
  app: {
    launchPaths: () => ipcRenderer.invoke('app:launchPaths'),
    onOpenPath: on<string>('app:openPath'),
    setLang: (lang) => ipcRenderer.send('app:setLang', lang)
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
