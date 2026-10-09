import { tune } from './tune'

export interface MenuItem {
  label?: string
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  separator?: boolean
  /** a check mark in the icon column (toggles, the current view / sort) */
  checked?: boolean
  /** 16px line icon (SVG path in a 16×16 box) in the icon column */
  icon?: string
  /** a ready element for the icon column instead (a folder's own Windows icon); a check mark still wins */
  img?: Element
  action?: () => void
  /** a row of color dots instead of a command (カラーラベル); `on` marks the current one */
  swatches?: Array<{ color: string; title: string; on?: boolean; action: () => void }>
}

/** A row of icon-only commands across the top of the menu (Windows 11: 切り取り / コピー / 名前の変更 / 削除). */
export interface MenuIconButton {
  icon: string
  title: string
  disabled?: boolean
  action: () => void
}

let current: HTMLElement | null = null

export function closeMenu(): void {
  current?.remove()
  current = null
  document.removeEventListener('mousedown', onDocDown, true)
  document.removeEventListener('keydown', onDocKey, true)
  window.removeEventListener('blur', closeMenu)
}

export function isMenuOpen(): boolean {
  return !!current
}

function onDocDown(ev: MouseEvent): void {
  if (current && !current.contains(ev.target as Node)) closeMenu()
}

/** letters typed into an open menu (jump to the item that starts with them), and when the last one came */
let typed = ''
let typedAt = 0

function onDocKey(ev: KeyboardEvent): void {
  if (!current) return
  const items = Array.from(current.querySelectorAll<HTMLElement>('.menu-item:not(.disabled), .menu-iconbtn:not(:disabled), .menu-swatch'))
  const idx = items.findIndex((i) => i.classList.contains('hover'))
  // the highlighted item is kept in view: a menu taller than the window scrolls, and ↓ went on out of sight
  const highlight = (next: number): void => {
    items.forEach((i, n) => i.classList.toggle('hover', n === next))
    items[next]?.scrollIntoView({ block: 'nearest' })
  }
  if (ev.key === 'Escape') {
    closeMenu()
  } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    ev.preventDefault()
    const fwd = ev.key === 'ArrowDown' || ev.key === 'ArrowRight'
    // nothing highlighted yet: ↓ starts at the first item, ↑ at the last
    highlight(fwd ? (idx + 1) % items.length : idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length)
  } else if (ev.key === 'Home' || ev.key === 'End' || ev.key === 'PageDown' || ev.key === 'PageUp') {
    ev.preventDefault()
    const last = items.length - 1
    const at = Math.max(0, idx)
    highlight(ev.key === 'Home' ? 0 : ev.key === 'End' ? last : ev.key === 'PageDown' ? Math.min(last, at + 10) : Math.max(0, at - 10))
  } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.key !== ' ') {
    // typing a name's first letters goes to it, as in Windows' menus (a folder's › list holds hundreds)
    ev.preventDefault()
    const now = performance.now()
    typed = now - typedAt < tune.typeAheadMs ? typed + ev.key.toLowerCase() : ev.key.toLowerCase()
    typedAt = now
    const label = (el: HTMLElement): string => (el.querySelector('.menu-label')?.textContent ?? '').toLowerCase()
    // a new first letter looks from the item after the highlighted one (pressing it again walks through them)
    const from = typed.length === 1 ? idx + 1 : Math.max(0, idx)
    for (let k = 0; k < items.length; k++) {
      const n = (from + k) % items.length
      if (label(items[n]).startsWith(typed)) {
        highlight(n)
        break
      }
    }
  } else if (ev.key === 'Enter') {
    ev.preventDefault()
    items[idx]?.click()
  } else if (!['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key)) {
    // like Windows' own menus, an open menu holds the keyboard: Delete must not delete the selection behind it, and
    // Ctrl+K must not open the palette underneath a menu that still takes the arrows and Enter
    ev.preventDefault()
  } else return
  // the menu owns this key: dialogs / help listening on the same node must not see it
  ev.stopImmediatePropagation()
}

export function svgIcon(d: string, size = 16): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 16 16')
  s.setAttribute('width', String(size))
  s.setAttribute('height', String(size))
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  s.append(p)
  return s
}

const CHECK = 'M3.5 8.5 6.5 11.5 12.5 4.5'

/**
 * Windows 11 style flyout menu at (x, y). `iconRow` puts the most common commands as icon buttons on top.
 * Items get a 16px icon column (their icon, or a check mark).
 */
export function showMenu(x: number, y: number, items: MenuItem[], iconRow?: MenuIconButton[]): void {
  closeMenu()
  const m = document.createElement('div')
  m.className = 'menu flyout'
  m.setAttribute('role', 'menu')
  if (iconRow?.length) {
    const row = document.createElement('div')
    row.className = 'menu-iconrow'
    for (const b of iconRow) {
      const btn = document.createElement('button')
      btn.className = 'menu-iconbtn'
      btn.title = b.title
      btn.disabled = !!b.disabled
      btn.append(svgIcon(b.icon))
      btn.addEventListener('click', () => {
        closeMenu()
        b.action()
      })
      btn.addEventListener('mouseenter', () => {
        m.querySelectorAll('.hover').forEach((e) => e.classList.remove('hover'))
        btn.classList.add('hover')
      })
      row.append(btn)
    }
    m.append(row)
  }
  const hasIcons = items.some((it) => it.icon || it.img || it.checked !== undefined)
  for (const it of items) {
    if (it.separator) {
      m.append(Object.assign(document.createElement('div'), { className: 'menu-sep' }))
      continue
    }
    if (it.swatches) {
      // a row of color dots (カラーラベル): the label on the left, one round button per color
      const row = document.createElement('div')
      row.className = 'menu-swatches'
      if (hasIcons) row.append(Object.assign(document.createElement('span'), { className: 'menu-icon' }))
      row.append(Object.assign(document.createElement('span'), { className: 'menu-label', textContent: it.label ?? '' }))
      for (const s of it.swatches) {
        const b = document.createElement('button')
        b.className = 'menu-swatch' + (s.on ? ' on' : '')
        b.title = s.title
        b.style.setProperty('--sw', s.color)
        b.addEventListener('click', () => {
          closeMenu()
          s.action()
        })
        b.addEventListener('mouseenter', () => {
          m.querySelectorAll('.hover').forEach((e) => e.classList.remove('hover'))
          b.classList.add('hover')
        })
        row.append(b)
      }
      m.append(row)
      continue
    }
    const row = document.createElement('div')
    row.className = 'menu-item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '')
    // for screen readers: a menu item, a checked one as such, a disabled one as such
    row.setAttribute('role', it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem')
    if (it.checked !== undefined) row.setAttribute('aria-checked', String(!!it.checked))
    if (it.disabled) row.setAttribute('aria-disabled', 'true')
    if (hasIcons) {
      const ic = document.createElement('span')
      ic.className = 'menu-icon'
      if (it.checked) ic.append(svgIcon(CHECK))
      else if (it.img) ic.append(it.img)
      else if (it.icon) ic.append(svgIcon(it.icon))
      row.append(ic)
    }
    const l = document.createElement('span')
    l.className = 'menu-label'
    l.textContent = it.label ?? ''
    row.append(l)
    if (it.shortcut) {
      const s = document.createElement('span')
      s.className = 'menu-shortcut'
      s.textContent = it.shortcut
      row.append(s)
    }
    if (!it.disabled) {
      row.addEventListener('click', () => {
        closeMenu()
        it.action?.()
      })
      row.addEventListener('mouseenter', () => {
        m.querySelectorAll('.hover').forEach((e) => e.classList.remove('hover'))
        row.classList.add('hover')
      })
    }
    m.append(row)
  }
  document.body.append(m)
  const r = m.getBoundingClientRect()
  // open upward / leftward when there is no room, like a native menu
  const px = x + r.width > window.innerWidth - 8 ? Math.max(4, x - r.width) : x
  const py = y + r.height > window.innerHeight - 8 ? Math.max(4, Math.min(y - r.height, window.innerHeight - r.height - 8)) : y
  m.style.left = px + 'px'
  m.style.top = py + 'px'
  // a menu that scrolls opens at its checked item (the folder you are in, in a › list of hundreds)
  const checked = m.querySelector<HTMLElement>('.menu-item[aria-checked="true"]')
  if (checked && m.scrollHeight > m.clientHeight) m.scrollTop = checked.offsetTop - (m.clientHeight - checked.offsetHeight) / 2
  typed = ''
  current = m
  setTimeout(() => {
    document.addEventListener('mousedown', onDocDown, true)
    document.addEventListener('keydown', onDocKey, true)
    window.addEventListener('blur', closeMenu)
  }, 0)
}
