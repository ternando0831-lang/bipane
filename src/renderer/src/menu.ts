import { tune } from './tune'
import { leave } from './motion'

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
  /** a menu of its own beside this item (Windows' cascading 「表示 ›」): opens on hover, → , Enter or a click */
  submenu?: MenuItem[] | (() => MenuItem[])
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

export interface MenuOptions {
  /** called once when the menu goes, however it went (an item, Esc, a click outside, another window) */
  onClose?: () => void
}

/** the open menus: the one opened first, then each submenu opened from the one before it */
const stack: HTMLElement[] = []
/** who had the keyboard when the menu opened: it gets it back if the menu left it on <body> (a click on an item,
 *  Esc after a › of the breadcrumbs — ↑↓ Enter Delete then did nothing in the list until a click) */
let restoreTo: HTMLElement | null = null
let closed: (() => void) | null = null
/** a submenu about to open or close as the pointer moves (Windows waits a moment: a pointer crossing the items on its
 *  way to an open submenu must not swap it) */
let hoverTimer = 0
const SUBMENU_DELAY = 300

export function closeMenu(): void {
  if (!stack.length) return
  clearTimeout(hoverTimer)
  for (const m of stack.splice(0)) leave(m)
  document.removeEventListener('mousedown', onDocDown, true)
  document.removeEventListener('keydown', onDocKey, true)
  window.removeEventListener('blur', closeMenu)
  const back = restoreTo
  restoreTo = null
  focusing = false
  // (the menu had the keyboard and is gone: its element may still be the active one until the page catches up)
  const a = document.activeElement
  if (back?.isConnected && (!a || a === document.body || !a.isConnected)) back.focus({ preventScroll: true })
  const cb = closed
  closed = null
  cb?.()
}

export function isMenuOpen(): boolean {
  return stack.length > 0
}

/** The menus take the keyboard's focus — not from a text box, whose blur ends its editing — and say which item is lit
 *  (aria-activedescendant): a screen reader read nothing, the focus staying on the list behind the menu (R5). The keys
 *  are the document's either way (onDocKey). */
let focusing = false
let itemSeq = 0
function said(m: HTMLElement): void {
  const on = m.querySelector<HTMLElement>('.menu-item.hover, .menu-iconbtn.hover, .menu-swatch.hover')
  if (on) {
    on.id ||= `menu-item-${++itemSeq}`
    m.setAttribute('aria-activedescendant', on.id)
  } else m.removeAttribute('aria-activedescendant')
  if (focusing && m.isConnected && document.activeElement !== m) m.focus({ preventScroll: true })
}
const isTextField = (e: Element | null): boolean => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || (e instanceof HTMLElement && e.isContentEditable)

function onDocDown(ev: MouseEvent): void {
  if (stack.length && !stack.some((m) => m.contains(ev.target as Node))) closeMenu()
}

/** letters typed into an open menu (jump to the item that starts with them), and when the last one came */
let typed = ''
let typedAt = 0

/** the items of `m` the keyboard can land on */
const itemsOf = (m: HTMLElement): HTMLElement[] =>
  Array.from(m.querySelectorAll<HTMLElement>('.menu-item:not(.disabled), .menu-iconbtn:not(:disabled), .menu-swatch'))

function onDocKey(ev: KeyboardEvent): void {
  const m = stack[stack.length - 1]
  if (!m) return
  const items = itemsOf(m)
  const idx = items.findIndex((i) => i.classList.contains('hover'))
  // the highlighted item is kept in view: a menu taller than the window scrolls, and ↓ went on out of sight
  const highlight = (next: number): void => {
    items.forEach((i, n) => i.classList.toggle('hover', n === next))
    items[next]?.scrollIntoView({ block: 'nearest' })
    said(m)
  }
  const sub = idx >= 0 ? (items[idx] as HTMLElement & { openSub?: (byKey?: boolean) => void }).openSub : undefined
  if (ev.key === 'Escape' || (ev.key === 'ArrowLeft' && stack.length > 1)) {
    // a submenu closes back to the item it came from; the first menu closes altogether (← there moves on, below)
    if (stack.length > 1) closeLevel(stack.length - 1)
    else closeMenu()
  } else if (ev.key === 'ArrowRight' && sub) {
    sub(true)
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
    if (sub) sub(true)
    else items[idx]?.click()
  } else if (!['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key)) {
    // like Windows' own menus, an open menu holds the keyboard: Delete must not delete the selection behind it, and
    // Ctrl+K must not open the palette underneath a menu that still takes the arrows and Enter
    ev.preventDefault()
  } else return
  ev.preventDefault()
  // the menu owns this key: dialogs / help listening on the same node must not see it
  ev.stopImmediatePropagation()
}

/** Close the submenus from `level` on (the menu at level - 1 stays, with the item they came from highlighted). */
function closeLevel(level: number): void {
  clearTimeout(hoverTimer)
  for (const m of stack.splice(level)) m.remove()
  const parent = stack[stack.length - 1]
  const openItem = parent?.querySelector('.menu-item.sub-open')
  if (openItem) {
    openItem.classList.remove('sub-open')
    openItem.setAttribute('aria-expanded', 'false')
  }
  typed = ''
  if (parent) said(parent)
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
const CHEVRON = 'M6 4l4 4-4 4'

/**
 * Windows 11 style flyout menu at (x, y). `iconRow` puts the most common commands as icon buttons on top.
 * Items get a 16px icon column (their icon, or a check mark). A `submenu` item opens a menu of its own beside it.
 */
export function showMenu(x: number, y: number, items: MenuItem[], iconRow?: MenuIconButton[], opts: MenuOptions = {}): void {
  // (whoever had the keyboard before a menu that replaces this one keeps the right to get it back)
  const had = restoreTo ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null)
  closeMenu()
  restoreTo = had
  closed = opts.onClose ?? null
  const m = build(items, iconRow, 0)
  document.body.append(m)
  place(m, x, y)
  focusing = !isTextField(had)
  said(m)
  // a menu that scrolls opens at its checked item (the folder you are in, in a › list of hundreds)
  const checked = m.querySelector<HTMLElement>('.menu-item[aria-checked="true"]')
  if (checked && m.scrollHeight > m.clientHeight) m.scrollTop = checked.offsetTop - (m.clientHeight - checked.offsetHeight) / 2
  typed = ''
  stack.push(m)
  setTimeout(() => {
    if (!stack.includes(m)) return
    document.addEventListener('mousedown', onDocDown, true)
    document.addEventListener('keydown', onDocKey, true)
    window.addEventListener('blur', closeMenu)
  }, 0)
}

/** Put a menu at (x, y), opening upward / leftward when there is no room, like a native menu. */
function place(m: HTMLElement, x: number, y: number, leftEdge?: number): void {
  const r = m.getBoundingClientRect()
  // (a submenu with no room on the right opens on the left of its parent, as Windows' do)
  const px = x + r.width > window.innerWidth - 8 ? Math.max(4, leftEdge !== undefined ? leftEdge - r.width : x - r.width) : x
  const py = y + r.height > window.innerHeight - 8 ? Math.max(4, Math.min(y - r.height, window.innerHeight - r.height - 8)) : y
  m.style.left = px + 'px'
  m.style.top = py + 'px'
}

function build(items: MenuItem[], iconRow: MenuIconButton[] | undefined, level: number): HTMLElement {
  const m = document.createElement('div')
  m.className = 'menu flyout' + (level ? ' submenu' : '')
  m.setAttribute('role', 'menu')
  m.tabIndex = -1
  // a press on the menu keeps the keyboard where it was (an item is a <div>: Chromium moved the focus to <body>)
  m.addEventListener('mousedown', (e) => e.preventDefault())
  // the pointer reaching a submenu keeps it: a switch pending from crossing the parent's items is off
  m.addEventListener('mouseenter', () => {
    if (level) clearTimeout(hoverTimer)
  })
  const lit = (el: HTMLElement): void => {
    m.querySelectorAll('.hover').forEach((e) => e.classList.remove('hover'))
    el.classList.add('hover')
    said(m)
  }
  /** the pointer on an item of this menu: after a moment, the deeper menus go and this item's own opens (back on the
   *  item whose submenu is open: it stays) */
  const hovered = (row?: HTMLElement, open?: () => void): void => {
    clearTimeout(hoverTimer)
    if (stack.length - 1 === level && !open) return
    if (row?.classList.contains('sub-open') && stack[level + 1]) return
    hoverTimer = window.setTimeout(() => {
      if (stack.length > level + 1) closeLevel(level + 1)
      open?.()
    }, SUBMENU_DELAY)
  }
  if (iconRow?.length) {
    const row = document.createElement('div')
    row.className = 'menu-iconrow'
    for (const b of iconRow) {
      const btn = document.createElement('button')
      btn.className = 'menu-iconbtn'
      btn.setAttribute('role', 'menuitem')
      btn.title = b.title
      btn.setAttribute('aria-label', b.title)
      btn.disabled = !!b.disabled
      btn.append(svgIcon(b.icon))
      btn.addEventListener('click', () => {
        closeMenu()
        b.action()
      })
      btn.addEventListener('mouseenter', () => {
        lit(btn)
        hovered(btn)
      })
      row.append(btn)
    }
    m.append(row)
  }
  const hasIcons = items.some((it) => it.icon || it.img || it.checked !== undefined)
  for (const it of items) {
    if (it.separator) {
      const sep = Object.assign(document.createElement('div'), { className: 'menu-sep' })
      sep.setAttribute('role', 'separator')
      m.append(sep)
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
        b.setAttribute('role', 'menuitemcheckbox')
        b.setAttribute('aria-checked', String(!!s.on))
        b.title = s.title
        b.setAttribute('aria-label', s.title)
        b.style.setProperty('--sw', s.color)
        b.addEventListener('click', () => {
          closeMenu()
          s.action()
        })
        b.addEventListener('mouseenter', () => {
          lit(b)
          hovered(b)
        })
        row.append(b)
      }
      m.append(row)
      continue
    }
    const row = document.createElement('div') as HTMLDivElement & { openSub?: (byKey?: boolean) => void }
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
    if (it.submenu) {
      row.setAttribute('aria-haspopup', 'menu')
      row.setAttribute('aria-expanded', 'false')
      const s = document.createElement('span')
      s.className = 'menu-chevron'
      s.append(svgIcon(CHEVRON, 12))
      row.append(s)
    } else if (it.shortcut) {
      const s = document.createElement('span')
      s.className = 'menu-shortcut'
      s.textContent = it.shortcut
      row.append(s)
    }
    if (!it.disabled) {
      if (it.submenu) {
        const sub = it.submenu
        row.openSub = (byKey = false): void => {
          clearTimeout(hoverTimer)
          const open = stack[level + 1] && row.classList.contains('sub-open')
          if (!open) {
            if (stack.length > level + 1) closeLevel(level + 1)
            lit(row)
            row.classList.add('sub-open')
            row.setAttribute('aria-expanded', 'true')
            const child = build(typeof sub === 'function' ? sub() : sub, undefined, level + 1)
            document.body.append(child)
            const r = row.getBoundingClientRect()
            const pr = m.getBoundingClientRect()
            place(child, pr.right - 4, r.top - 5, pr.left + 4)
            stack.push(child)
            typed = ''
          }
          // (opened by a key: its first item is lit, as in Windows' menus; by the pointer: nothing yet)
          const subMenu = stack[level + 1]
          const first = subMenu ? itemsOf(subMenu)[0] : undefined
          if (byKey && first && !subMenu.querySelector('.hover')) first.classList.add('hover')
          if (byKey && subMenu) said(subMenu)
        }
        row.addEventListener('click', () => row.openSub?.())
        row.addEventListener('mouseenter', () => {
          lit(row)
          hovered(row, () => row.openSub?.())
        })
      } else {
        row.addEventListener('click', () => {
          closeMenu()
          it.action?.()
        })
        row.addEventListener('mouseenter', () => {
          lit(row)
          hovered(row)
        })
      }
    } else row.addEventListener('mouseenter', () => hovered(row))
    m.append(row)
  }
  return m
}
