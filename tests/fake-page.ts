// A small fake page for the tests that drive the journal end to end (undo.ts with ops.ts, dialog.ts, journal.ts,
// history-panel.ts): enough of the DOM for their dialogs and toasts, a localStorage (with a quota a test can set), and
// `window.explore` as a stub whose parts each test fills in (fakeApi); `emitProgress` plays the main process's
// fs:progress. setup-dom.ts stays the smaller stand-in for the pure modules. (First written for the R4 review.)
/* eslint-disable @typescript-eslint/no-explicit-any */
type Listener = (e: any) => void

export class FakeEl {
  tagName: string
  children: FakeEl[] = []
  parent: FakeEl | null = null
  className = ''
  id = ''
  title = ''
  hidden = false
  disabled = false
  type = ''
  value = ''
  checked = false
  placeholder = ''
  spellcheck = true
  tabIndex = 0
  dataset: Record<string, string> = {}
  style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = { setProperty: () => undefined } as any
  attrs: Record<string, string> = {}
  listeners: Record<string, Listener[]> = {}
  private _text = ''
  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  get textContent(): string {
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this._text = v ?? ''
    this.children = []
  }
  get classList(): any {
    const self = this
    const list = (): string[] => self.className.split(/\s+/).filter(Boolean)
    return {
      add: (...c: string[]) => (self.className = [...new Set([...list(), ...c])].join(' ')),
      remove: (...c: string[]) => (self.className = list().filter((x) => !c.includes(x)).join(' ')),
      toggle: (c: string, on?: boolean) => {
        const has = list().includes(c)
        const want = on === undefined ? !has : on
        if (want && !has) self.className = [...list(), c].join(' ')
        if (!want && has) self.className = list().filter((x) => x !== c).join(' ')
        return want
      },
      contains: (c: string) => list().includes(c)
    }
  }
  get isConnected(): boolean {
    let p: FakeEl | null = this
    while (p) {
      if (p === (globalThis as any).document.body) return true
      p = p.parent
    }
    return false
  }
  get firstElementChild(): FakeEl | null {
    return this.children[0] ?? null
  }
  get lastElementChild(): FakeEl | null {
    return this.children[this.children.length - 1] ?? null
  }
  get offsetParent(): FakeEl | null {
    return this.parent
  }
  private adopt(xs: any[]): FakeEl[] {
    const out: FakeEl[] = []
    for (const x of xs) {
      if (x instanceof FakeEl) {
        x.parent?.children.splice(x.parent.children.indexOf(x), 1)
        x.parent = this
        out.push(x)
      } else if (typeof x === 'string') {
        const t = new FakeEl('#text')
        t.textContent = x
        t.parent = this
        out.push(t)
      }
    }
    return out
  }
  append(...xs: any[]): void {
    this.children.push(...this.adopt(xs))
  }
  appendChild(x: any): any {
    this.append(x)
    return x
  }
  prepend(...xs: any[]): void {
    this.children.unshift(...this.adopt(xs))
  }
  after(...xs: any[]): void {
    this.parent?.append(...xs)
  }
  replaceChildren(...xs: any[]): void {
    for (const c of this.children) c.parent = null
    this.children = []
    this._text = ''
    this.append(...xs)
  }
  remove(): void {
    if (this.parent) {
      this.parent.children.splice(this.parent.children.indexOf(this), 1)
      this.parent = null
    }
  }
  setAttribute(k: string, v: string): void {
    this.attrs[k] = String(v)
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null
  }
  removeAttribute(k: string): void {
    delete this.attrs[k]
  }
  addEventListener(type: string, fn: Listener): void {
    ;(this.listeners[type] ??= []).push(fn)
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn)
  }
  dispatch(type: string, e: any = {}): void {
    for (const f of [...(this.listeners[type] ?? [])]) f({ target: this, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...e })
  }
  click(): void {
    this.dispatch('click')
  }
  focus(): void {
    ;(globalThis as any).document.activeElement = this
  }
  blur(): void {}
  select(): void {}
  setSelectionRange(): void {}
  scrollIntoView(): void {}
  contains(x: any): boolean {
    let p: FakeEl | null = x
    while (p) {
      if (p === this) return true
      p = p.parent
    }
    return false
  }
  closest(sel: string): FakeEl | null {
    let p: FakeEl | null = this
    while (p) {
      if (matches(p, sel)) return p
      p = p.parent
    }
    return null
  }
  private all(): FakeEl[] {
    const out: FakeEl[] = []
    const walk = (e: FakeEl): void => {
      for (const c of e.children) {
        out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }
  querySelectorAll(sel: string): FakeEl[] {
    const parts = sel.split(',').map((s) => s.trim())
    return this.all().filter((e) => parts.some((p) => matches(e, p)))
  }
  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null
  }
  getBoundingClientRect(): any {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }
  animate(): any {
    return { finished: Promise.resolve(), cancel() {} }
  }
}

/** `tag`, `.cls`, `tag.cls`, `#id` and the attribute forms dialog.ts uses (everything else: no match) */
function matches(e: FakeEl, sel: string): boolean {
  const s = sel.split(' ').pop()!.replace(/:not\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '')
  if (!s) return false
  if (s.startsWith('#')) return e.id === s.slice(1)
  const [tag, ...classes] = s.split('.')
  if (tag && e.tagName !== tag.toUpperCase()) return false
  const have = e.className.split(/\s+/)
  return classes.every((c) => have.includes(c))
}

const docListeners: Record<string, Listener[]> = {}
const body = new FakeEl('body')
const toasts = new FakeEl('div')
toasts.id = 'toasts'
body.append(toasts)
const documentElement = new FakeEl('html')
;(globalThis as any).document = {
  body,
  documentElement,
  activeElement: body,
  createElement: (tag: string) => new FakeEl(tag),
  createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  createTextNode: (s: string) => {
    const t = new FakeEl('#text')
    t.textContent = s
    return t
  },
  getElementById: (id: string) => (id === 'toasts' ? toasts : body.querySelector('#' + id)),
  querySelector: (sel: string) => body.querySelector(sel),
  querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  addEventListener: (type: string, fn: Listener) => void (docListeners[type] ??= []).push(fn),
  removeEventListener: (type: string, fn: Listener) => void (docListeners[type] = (docListeners[type] ?? []).filter((f) => f !== fn))
}
;(globalThis as any).HTMLElement = FakeEl
;(globalThis as any).HTMLButtonElement = class extends FakeEl {}
;(globalThis as any).HTMLTextAreaElement = class extends FakeEl {}
;(globalThis as any).HTMLInputElement = class extends FakeEl {}
;(globalThis as any).CSS = { escape: (s: string) => s }

/** The keydown listeners the dialogs put on the document (capture), for a test to press a key. */
export function pressKey(key: string, more: Record<string, unknown> = {}): void {
  for (const f of [...(docListeners['keydown'] ?? [])])
    f({ key, target: (globalThis as any).document.activeElement, isComposing: false, keyCode: 0, preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {}, ...more })
}

/** The dialogs open now (their titles), bottom first. */
export function openDialogs(): string[] {
  return body.querySelectorAll('.dialog').map((d) => d.querySelector('.dialog-title')?.textContent ?? '')
}
/** Click the button `value` of the topmost dialog. */
export function clickDialog(value: string): boolean {
  const ds = body.querySelectorAll('.dialog')
  const top = ds[ds.length - 1]
  const b = top?.querySelectorAll('button').find((x) => x.dataset['value'] === value)
  if (!b) return false
  b.click()
  return true
}

// ---- storage ----
export const storage = new Map<string, string>()
export let quota = Infinity
export function setQuota(n: number): void {
  quota = n
}
const used = (except: string): number => [...storage].reduce((n, [k, v]) => n + (k === except ? 0 : k.length + v.length), 0)
;(globalThis as any).localStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (used(k) + k.length + String(v).length > quota) throw new Error('QuotaExceededError')
    storage.set(k, String(v))
  },
  removeItem: (k: string) => void storage.delete(k)
}
;(globalThis as any).sessionStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

// ---- the preload's api: a recursive stub whose functions each test may replace ----
export const fakeApi: any = {
  fs: {},
  shell: { copyText: async () => undefined },
  archive: {},
  app: {},
  qa: {},
  win: {},
  prefs: {}
}
const progressCbs: Array<(p: any) => void> = []
fakeApi.fs.onProgress = (cb: (p: any) => void) => void progressCbs.push(cb)
fakeApi.fs.onChanged = () => undefined
fakeApi.fs.onDirSize = () => undefined
fakeApi.fs.cancel = async () => undefined
fakeApi.fs.busy = () => undefined
/** what the main process would send on fs:progress */
export function emitProgress(p: any): void {
  for (const cb of progressCbs) cb(p)
}
;(globalThis as any).window = {
  explore: fakeApi,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  setTimeout: (f: () => void, ms?: number) => setTimeout(f, ms),
  clearTimeout: (h: any) => clearTimeout(h)
}
// (no animations here — the elements have no animate(): the page says so, as Windows' 「アニメーション効果」 off does)
;(globalThis as any).matchMedia = (q: string) => ({ matches: q.includes('prefers-reduced-motion'), addEventListener() {} })
;(globalThis as any).requestAnimationFrame = (f: () => void) => setTimeout(f, 0)

/** let pending promise callbacks run */
export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))
