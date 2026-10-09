// A small DevTools-protocol client for the benchmark: evaluate in the page, press keys (trusted events), type text,
// click an element. Node 22+ (global WebSocket and fetch).

/** Wait until the app's page (URL containing `urlPart`) is served on `port`, then connect to it. */
export async function connect(port, urlPart = 'index.html', timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs
  let page = null
  while (!page) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      page = pages.find((p) => p.type === 'page' && p.url.includes(urlPart)) ?? null
    } catch {
      /* not listening yet */
    }
    if (!page) {
      if (Date.now() > until) throw new Error(`no page "${urlPart}" on port ${port}`)
      await sleep(100)
    }
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  const waiting = new Map()
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg)
      waiting.delete(msg.id)
    }
  })
  // the page went (the app closed): what waits for an answer gets an error now — it waited for ever, and a script
  // awaiting it ended with Node's "unsettled top-level await" (exit code 13)
  ws.addEventListener('close', () => {
    for (const done of waiting.values()) done({ error: { message: 'the page closed' } })
    waiting.clear()
  })
  const send = (method, params = {}) => {
    if (ws.readyState !== WebSocket.OPEN) return Promise.resolve({ error: { message: 'the page closed' } })
    const id = ++seq
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve) => waiting.set(id, resolve))
  }
  /** The value of `expr` (awaited when it is a promise); throws what the page threw. */
  const evaluate = async (expr) => {
    const msg = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true })
    if (msg.error) throw new Error('page: ' + msg.error.message)
    if (msg.result?.exceptionDetails) throw new Error('page: ' + JSON.stringify(msg.result.exceptionDetails).slice(0, 800))
    return msg.result?.result?.value
  }
  return {
    send,
    evaluate,
    key: (combo) => press(send, combo),
    type: (text) => send('Input.insertText', { text }),
    async click(selector, index = 0) {
      const at = await evaluate(
        `(() => { const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 12) } })()`
      )
      if (!at) throw new Error('nothing to click: ' + selector)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 })
    },
    close: () => ws.close()
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const KEYS = {
  Enter: [13, 'Enter'],
  Escape: [27, 'Escape'],
  Tab: [9, 'Tab'],
  Delete: [46, 'Delete'],
  Backspace: [8, 'Backspace'],
  ArrowDown: [40, 'ArrowDown'],
  ArrowUp: [38, 'ArrowUp'],
  ArrowLeft: [37, 'ArrowLeft'],
  ArrowRight: [39, 'ArrowRight'],
  Home: [36, 'Home'],
  End: [35, 'End'],
  PageDown: [34, 'PageDown'],
  PageUp: [33, 'PageUp'],
  F2: [113, 'F2'],
  F5: [116, 'F5'],
  F6: [117, 'F6']
}

/** "Ctrl+L", "Enter", "Ctrl+Shift+F" … as keyDown + keyUp with the right code and modifiers. */
async function press(send, combo) {
  const parts = combo.split('+')
  const key = parts.pop()
  const mods = (parts.includes('Alt') ? 1 : 0) | (parts.includes('Ctrl') ? 2 : 0) | (parts.includes('Shift') ? 8 : 0)
  let vk, code, name, text
  if (KEYS[key]) {
    ;[vk, code] = KEYS[key]
    name = key
    text = key === 'Enter' ? '\r' : undefined
  } else if (key.length === 1) {
    const up = key.toUpperCase()
    vk = up.charCodeAt(0)
    code = /[A-Z]/.test(up) ? 'Key' + up : /\d/.test(up) ? 'Digit' + up : ''
    name = mods & 8 ? up : key.toLowerCase()
    text = mods & 3 ? undefined : name
  } else throw new Error('unknown key: ' + key)
  const base = { modifiers: mods, windowsVirtualKeyCode: vk, code, key: name }
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}
