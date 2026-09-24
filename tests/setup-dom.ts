// Just enough of a page for the renderer modules the tests import: `document.createElement` for the Markdown
// renderer, and `window.explore` (the preload's API) for modules that import api.ts but are tested without it.
class StubElement {
  children: unknown[] = []
  dataset: Record<string, string> = {}
  className = ''
  textContent = ''
  constructor(readonly tag: string) {}
  append(...xs: unknown[]): void {
    this.children.push(...xs)
  }
  appendChild(x: unknown): unknown {
    this.children.push(x)
    return x
  }
  setAttribute(): void {}
  addEventListener(): void {}
  get lastElementChild(): unknown {
    return this.children[this.children.length - 1] ?? null
  }
}
const g = globalThis as unknown as { document?: unknown; window?: unknown }
g.document ??= { createElement: (tag: string) => new StubElement(tag) }
g.window ??= { explore: {} }
