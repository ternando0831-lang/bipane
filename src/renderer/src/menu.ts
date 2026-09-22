export interface MenuItem {
  label?: string
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  separator?: boolean
  action?: () => void
}

let current: HTMLElement | null = null

export function closeMenu(): void {
  current?.remove()
  current = null
  document.removeEventListener('mousedown', onDocDown, true)
  document.removeEventListener('keydown', onDocKey, true)
  window.removeEventListener('blur', closeMenu)
}

function onDocDown(ev: MouseEvent): void {
  if (current && !current.contains(ev.target as Node)) closeMenu()
}

function onDocKey(ev: KeyboardEvent): void {
  if (!current) return
  const items = Array.from(current.querySelectorAll<HTMLElement>('.menu-item:not(.disabled)'))
  const idx = items.findIndex((i) => i.classList.contains('hover'))
  if (ev.key === 'Escape') {
    closeMenu()
  } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault()
    // nothing highlighted yet: ↓ starts at the first item, ↑ at the last
    const next =
      ev.key === 'ArrowDown' ? (idx + 1) % items.length : idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length
    items.forEach((i, n) => i.classList.toggle('hover', n === next))
  } else if (ev.key === 'Enter') {
    ev.preventDefault()
    items[idx]?.click()
  } else {
    return
  }
  // the menu owns this key: dialogs / help listening on the same node must not see it
  ev.stopImmediatePropagation()
}

export function showMenu(x: number, y: number, items: MenuItem[]): void {
  closeMenu()
  const m = document.createElement('div')
  m.className = 'menu acrylic'
  for (const it of items) {
    if (it.separator) {
      m.append(Object.assign(document.createElement('div'), { className: 'menu-sep' }))
      continue
    }
    const row = document.createElement('div')
    row.className = 'menu-item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '')
    const l = document.createElement('span')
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
  const px = Math.min(x, window.innerWidth - r.width - 8)
  const py = Math.min(y, window.innerHeight - r.height - 8)
  m.style.left = Math.max(4, px) + 'px'
  m.style.top = Math.max(4, py) + 'px'
  current = m
  setTimeout(() => {
    document.addEventListener('mousedown', onDocDown, true)
    document.addEventListener('keydown', onDocKey, true)
    window.addEventListener('blur', closeMenu)
  }, 0)
}
