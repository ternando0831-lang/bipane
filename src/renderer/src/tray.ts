import { t } from '@shared/i18n'
import { api } from './api'
import { baseName, hasDragPaths, parentOf, readDragPaths, stubEntry } from './format'
import { iconEl } from './icons'
import { infoToast, undoToast } from './dialog'
import { showMenu } from './menu'
import { onOpCompleted } from './ops'
import { keyLabel } from './keys'
import { inTray, setTray, settings, trayAdd, trayRemove } from './state'
import { keepFocus } from './sidebar'

export interface TrayHost {
  /** move / copy these into the active pane's folder */
  transfer(kind: 'copy' | 'move', paths: string[]): Promise<void> | void
  /** show the item where it lives (navigate the active pane, put the cursor on it) */
  reveal(path: string): void
  /** the parked list changed: persist */
  changed(): void
}

function el(cls: string, text?: string): HTMLDivElement {
  const e = document.createElement('div')
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * 仮置き: a parking lot for files gathered from several folders, dropped into one destination in a single
 * move / copy. Lives in the sidebar; survives restarts; items that vanished are shown dimmed.
 */
export class TrayPanel {
  readonly root = el('tray')
  private head = el('side-head tray-head')
  private count = document.createElement('span')
  private list = el('side-group tray-list')
  /** what the tray's own 移動 is moving right now (lower-cased): only those leave the tray when they have moved */
  private moving = new Set<string>()
  private missing = new Set<string>()
  private isDir = new Map<string, boolean>()

  constructor(private host: TrayHost) {
    this.head.append(t('仮置き') + ' ', this.count)
    const actions = el('tray-actions')
    const mk = (label: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = document.createElement('button')
      b.className = 'tray-btn'
      b.tabIndex = -1
      b.textContent = label
      b.title = title
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', fn)
      return b
    }
    actions.append(
      mk(t('移動'), t('アクティブなペインのフォルダーへ移動'), () => this.transfer('move')),
      mk(t('コピー'), t('アクティブなペインのフォルダーへコピー'), () => this.transfer('copy')),
      mk(t('クリア'), t('すべて外す'), () => this.clear())
    )
    this.root.append(this.head, actions, this.list)
    // (walked with the rest of the navigation pane's rows: sidebar.ts)
    this.list.setAttribute('role', 'tree')
    this.list.setAttribute('aria-label', t('仮置き'))
    // files dropped onto the section are parked
    for (const zone of [this.head, this.list]) {
      zone.addEventListener('dragover', (e) => {
        if (!hasDragPaths(e.dataTransfer)) return
        e.preventDefault()
        e.dataTransfer!.dropEffect = 'link'
        this.root.classList.add('drop-target')
      })
      zone.addEventListener('dragleave', (e) => {
        if (!zone.contains(e.relatedTarget as Node)) this.root.classList.remove('drop-target')
      })
      zone.addEventListener('drop', (e) => {
        e.preventDefault()
        this.root.classList.remove('drop-target')
        const paths = readDragPaths(e.dataTransfer, api.pathsFromFiles)
        if (paths.length) this.add(paths)
      })
    }
    // the tray's own 移動 takes what it moved out of the tray; items moved any other way (a drag, a paste) stay parked
    // and follow to where they went (main.ts followMoves)
    onOpCompleted((r) => {
      if (r.kind !== 'move' || !r.progress.results) return
      const moved = r.progress.results.filter((x) => !x.skipped && this.moving.has(x.src.toLowerCase())).map((x) => x.src)
      if (moved.some((p) => inTray(p))) this.remove(moved)
    })
    api.fs.onChanged((dir) => {
      if (settings.tray.some((p) => (parentOf(p) ?? '').toLowerCase() === dir.toLowerCase())) void this.validate()
    })
    void this.validate()
  }

  /** 移動 / コピー: everything parked into the active pane's folder (the buttons, and the command palette). What the move
   *  took along leaves the tray (see onOpCompleted above). */
  transfer(kind: 'move' | 'copy'): void {
    const paths = this.validPaths()
    if (!paths.length) {
      if (settings.tray.length) infoToast(t('仮置き中の項目が見つかりませんでした'), 3500)
      return
    }
    if (kind === 'copy') return void this.host.transfer('copy', paths)
    for (const p of paths) this.moving.add(p.toLowerCase())
    void Promise.resolve(this.host.transfer('move', paths)).finally(() => {
      for (const p of paths) this.moving.delete(p.toLowerCase())
    })
  }

  private moveOne(p: string): void {
    this.moving.add(p.toLowerCase())
    void Promise.resolve(this.host.transfer('move', [p])).finally(() => this.moving.delete(p.toLowerCase()))
  }

  /** Returns how many were newly added. */
  add(paths: string[]): number {
    const n = trayAdd(paths)
    if (n) {
      this.host.changed()
      void this.validate()
    }
    return n
  }
  remove(paths: string[]): void {
    trayRemove(paths)
    this.host.changed()
    this.render()
  }
  clear(): void {
    const was = settings.tray.slice()
    if (!was.length) return
    setTray([])
    this.host.changed()
    this.render()
    // (up to 200 gathered items went with one click, no question and no way back: R4)
    undoToast(t('仮置きを空にしました（{n} 件）', { n: was.length }), () => {
      setTray(was)
      this.host.changed()
      this.render()
      void this.validate()
    })
  }
  /** Ctrl+S: park the selection, or take it out when everything is already parked. */
  /** Park them, or take them out when all are parked already. `n`: how many went in; `had`: those that were in
   *  before (lower-cased) — the rest that did not go in found the tray full. */
  toggle(paths: string[]): { kind: 'added'; n: number; had: Set<string> } | { kind: 'removed' | 'none' } {
    if (!paths.length) return { kind: 'none' }
    if (paths.every((p) => inTray(p))) {
      this.remove(paths)
      return { kind: 'removed' }
    }
    const had = new Set(paths.filter((p) => inTray(p)).map((p) => p.toLowerCase()))
    return { kind: 'added', n: this.add(paths), had }
  }
  validPaths(): string[] {
    return settings.tray.filter((p) => !this.missing.has(p.toLowerCase()))
  }

  /** Re-check that every parked path still exists, then redraw. */
  async validate(): Promise<void> {
    const paths = [...settings.tray]
    const stats = await Promise.all(paths.map((p) => api.fs.stat(p).catch(() => null)))
    this.missing = new Set(paths.filter((_, i) => !stats[i]).map((p) => p.toLowerCase()))
    paths.forEach((p, i) => {
      if (stats[i]) this.isDir.set(p.toLowerCase(), stats[i]!.isDir)
    })
    this.render()
  }

  render(): void {
    keepFocus(this.root, () => this.build())
  }
  private build(): void {
    const items = settings.tray
    this.count.textContent = `(${items.length})`
    this.root.classList.toggle('empty', items.length === 0)
    this.list.replaceChildren()
    if (!items.length) {
      // (the key as the user has it: 設定 → ショートカット can move it, or take it off)
      const key = keyLabel('tray', 'Ctrl+S')
      this.list.append(el('side-hint', key ? t('{key} で選択中の項目をここに', { key }) : t('項目をここにドロップして仮置き')))
      return
    }
    for (const p of items) {
      const missing = this.missing.has(p.toLowerCase())
      const isDir = this.isDir.get(p.toLowerCase()) ?? false
      const row = el('side-item tray-item' + (missing ? ' missing' : ''))
      row.title = p
      row.dataset['path'] = p
      row.tabIndex = -1
      row.setAttribute('role', 'treeitem')
      row.append(iconEl(stubEntry(p, isDir)))
      const text = el('side-text')
      // the folder is written right-to-left so a long one keeps its end (the "…" goes in front); the marks keep the
      // path itself left-to-right — without them "D:\" came out as "\:D" and "\\nas\share" as "\nas\share\\"
      text.append(el('side-label', baseName(p)), el('side-sub', '\u200e' + (parentOf(p) ?? '') + '\u200e'))
      row.append(text)
      const x = document.createElement('button')
      x.className = 'tray-x'
      x.tabIndex = -1
      x.title = t('仮置きから外す')
      x.setAttribute('aria-label', t('仮置きから外す'))
      x.textContent = '×'
      x.addEventListener('click', (e) => {
        e.stopPropagation()
        this.remove([p])
      })
      row.append(x)
      row.draggable = !missing
      row.addEventListener('dragstart', (e) => {
        e.preventDefault()
        api.shell.startDrag(this.validPaths()) // the whole tray travels together
      })
      row.addEventListener('click', () => !missing && this.host.reveal(p))
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        showMenu(e.clientX, e.clientY, [
          { label: t('場所を開く'), disabled: missing, action: () => this.host.reveal(p) },
          { separator: true },
          // (it leaves the tray once moved, as the moves of all of them do: it stayed, under a path it was no longer at)
          { label: t('この項目だけ移動'), disabled: missing, action: () => this.moveOne(p) },
          { label: t('この項目だけコピー'), disabled: missing, action: () => this.host.transfer('copy', [p]) },
          { separator: true },
          { label: t('仮置きから外す'), action: () => this.remove([p]) }
        ])
      })
      this.list.append(row)
    }
  }
}
