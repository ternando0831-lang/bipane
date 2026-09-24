import { t } from '@shared/i18n'
import { api } from './api'
import { baseName, parentOf, stubEntry } from './format'
import { iconEl } from './icons'
import { showMenu } from './menu'
import { onOpCompleted } from './ops'
import { inTray, settings, trayAdd, trayRemove } from './state'

export interface TrayHost {
  /** move / copy these into the active pane's folder */
  transfer(kind: 'copy' | 'move', paths: string[]): void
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
  private missing = new Set<string>()
  private isDir = new Map<string, boolean>()

  constructor(private host: TrayHost) {
    this.head.append(t('仮置き') + ' ', this.count)
    const actions = el('tray-actions')
    const mk = (label: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = document.createElement('button')
      b.className = 'tray-btn'
      b.textContent = label
      b.title = title
      b.addEventListener('click', fn)
      return b
    }
    actions.append(
      mk(t('移動'), t('アクティブなペインのフォルダーへ移動'), () => this.host.transfer('move', this.validPaths())),
      mk(t('コピー'), t('アクティブなペインのフォルダーへコピー'), () => this.host.transfer('copy', this.validPaths())),
      mk(t('クリア'), t('すべて外す'), () => this.clear())
    )
    this.root.append(this.head, actions, this.list)
    // files dropped onto the section are parked
    for (const zone of [this.head, this.list]) {
      zone.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'link'
        this.root.classList.add('drop-target')
      })
      zone.addEventListener('dragleave', (e) => {
        if (!zone.contains(e.relatedTarget as Node)) this.root.classList.remove('drop-target')
      })
      zone.addEventListener('drop', (e) => {
        e.preventDefault()
        this.root.classList.remove('drop-target')
        const paths = api.pathsFromFiles(Array.from(e.dataTransfer?.files ?? []))
        if (paths.length) this.add(paths)
      })
    }
    // a successful move takes the moved items out of the tray automatically
    onOpCompleted((r) => {
      if (r.kind !== 'move' || !r.progress.results) return
      const moved = r.progress.results.filter((x) => !x.skipped).map((x) => x.src)
      if (moved.some((p) => inTray(p))) this.remove(moved)
    })
    api.fs.onChanged((dir) => {
      if (settings.tray.some((p) => (parentOf(p) ?? '').toLowerCase() === dir.toLowerCase())) void this.validate()
    })
    void this.validate()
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
    settings.tray = []
    this.host.changed()
    this.render()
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
    const items = settings.tray
    this.count.textContent = `(${items.length})`
    this.root.classList.toggle('empty', items.length === 0)
    this.list.replaceChildren()
    if (!items.length) {
      this.list.append(el('side-hint', t('Ctrl+S で選択中の項目をここに')))
      return
    }
    for (const p of items) {
      const missing = this.missing.has(p.toLowerCase())
      const isDir = this.isDir.get(p.toLowerCase()) ?? false
      const row = el('side-item tray-item' + (missing ? ' missing' : ''))
      row.title = p
      row.dataset['path'] = p
      row.append(iconEl(stubEntry(p, isDir)))
      const text = el('side-text')
      text.append(el('side-label', baseName(p)), el('side-sub', parentOf(p) ?? ''))
      row.append(text)
      const x = document.createElement('button')
      x.className = 'tray-x'
      x.title = t('仮置きから外す')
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
          { label: t('この項目だけ移動'), disabled: missing, action: () => this.host.transfer('move', [p]) },
          { label: t('この項目だけコピー'), disabled: missing, action: () => this.host.transfer('copy', [p]) },
          { separator: true },
          { label: t('仮置きから外す'), action: () => this.remove([p]) }
        ])
      })
      this.list.append(row)
    }
  }
}
