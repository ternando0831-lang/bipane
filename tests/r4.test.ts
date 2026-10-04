import './fake-page'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emitProgress, fakeApi, pressKey, tick } from './fake-page'
import { liveEntry, onUndoPushed, onUndoStepped, pushUndo, redo, redoLabel, undo, undoLabel, undoStep, type UndoEntry } from '../src/renderer/src/undo'
import { addStep, journalRecords, setStepState } from '../src/renderer/src/journal'
import { showHistory } from '../src/renderer/src/history-panel'
import { labelOf, setLabel } from '../src/renderer/src/labels'

// as main.ts wires them: every step is kept, and what happens to it is written down
onUndoPushed((e) => addStep(e, 'S'))
const stepped: Array<[string, string]> = []
onUndoStepped((e, s) => {
  stepped.push([e.id, s])
  setStepState(e, s)
})

type Req = { id: string; kind: string; sources: string[]; targets: string[]; policy: string }
const requests: Req[] = []
/** The main process's answer to a copy / move, item by item: 'ok' it went, 'skip' its name was taken, 'fail' it could
 *  not (in use). `wait`: the answer comes only once that resolves (a long operation). */
function main(decide: (src: string) => 'ok' | 'skip' | 'fail', wait?: Promise<void>): void {
  fakeApi.fs.run = async (req: Req) => {
    requests.push(req)
    void (async () => {
      if (wait) await wait
      await tick()
      const out = req.sources.map((s, i) => ({ s, d: req.targets[i], o: decide(s) }))
      emitProgress({
        id: req.id,
        done: out.length,
        total: out.length,
        current: '',
        finished: true,
        errors: [],
        results: out.filter((x) => x.o !== 'fail').map((x) => ({ src: x.s, dest: x.d, overwrote: false, skipped: x.o === 'skip' })),
        failed: out.filter((x) => x.o === 'fail').map((x) => ({ src: x.s, dest: x.d, reason: 'in use', retry: true }))
      })
    })()
  }
}
const movedTo = (e: UndoEntry | null): string[] => (e && (e.kind === 'move' || e.kind === 'copy') ? e.items.map((i) => i.to) : [])

test('undo of a move where nothing could go back (in use): the step stays for the next Ctrl+Z, not an older one', async () => {
  fakeApi.fs.exists = async () => true
  main(() => 'fail')
  pushUndo({ kind: 'move', items: [{ from: 'C:\\w\\old.txt', to: 'D:\\box\\old.txt', overwrote: false }], label: 'older' })
  const e = pushUndo({ kind: 'move', items: [{ from: 'C:\\w\\video.mp4', to: 'D:\\box\\video.mp4', overwrote: false }], label: 'video' })
  assert.equal(await undo(), null)
  assert.equal(undoLabel(), 'video')
  assert.equal(redoLabel(), null)
  assert.ok(!stepped.some(([id]) => id === e.id), 'not written down as undone')
})

test('undo of a move where part came back: the step keeps what is still to undo, and the next Ctrl+Z asks for only that', async () => {
  fakeApi.fs.exists = async () => true
  main((s) => (s.endsWith('b.txt') ? 'fail' : 'ok'))
  const e = pushUndo({
    kind: 'move',
    items: [
      { from: 'C:\\w\\a.txt', to: 'D:\\box\\a.txt', overwrote: false },
      { from: 'C:\\w\\b.txt', to: 'D:\\box\\b.txt', overwrote: false }
    ],
    label: 'two'
  })
  assert.equal(await undo(), null)
  assert.equal(undoLabel(), 'two')
  assert.deepEqual(movedTo(liveEntry(e.id)), ['D:\\box\\b.txt'])
  main(() => 'ok')
  requests.length = 0
  assert.equal(await undo(), 'two')
  assert.deepEqual(requests[0].sources, ['D:\\box\\b.txt'])
})

test('操作の履歴: an earlier session’s move that could not go back is not marked undone', async () => {
  fakeApi.fs.exists = async () => true
  main(() => 'fail')
  const kept: UndoEntry = {
    id: 'earlier-1',
    at: Date.now() - 86_400_000,
    label: 'earlier',
    kind: 'move',
    items: [{ from: 'C:\\docs\\r.docx', to: 'E:\\bk\\r.docx', overwrote: false }]
  }
  assert.equal(await undoStep(kept.id, kept), 'cancelled')
  assert.ok(!stepped.some(([id]) => id === 'earlier-1'))
})

test('undo of a move whose every name is taken at the origin: gone; the journal keeps what the step was, and the panel opens', async () => {
  fakeApi.fs.exists = async () => true
  main(() => 'skip')
  const e = pushUndo({ kind: 'move', items: [{ from: 'C:\\w\\x.txt', to: 'D:\\box\\x.txt', overwrote: false }], label: 'blocked' })
  assert.equal(await undo(), null)
  const rec = journalRecords().find((r) => r.id === e.id)!
  assert.equal(rec.state, 'gone')
  assert.deepEqual(movedTo(rec.entry), ['D:\\box\\x.txt'])
  let threw: unknown = null
  try {
    await Promise.race([showHistory({ folder: () => null, reveal: () => undefined, changed: () => undefined }), tick(30)])
  } catch (err) {
    threw = err
  }
  assert.equal(threw, null)
  pressKey('Escape')
})

test('redo of a copy that replaced a file: the file its undo brought back goes to the bin again first, so the copy lands', async () => {
  const dest = 'D:\\share\\report.xlsx'
  let there = true
  const binned: string[][] = []
  fakeApi.fs.exists = async (p: string) => (p === dest ? there : true)
  fakeApi.fs.stat = async () => ({ isDir: false, size: 3, mtime: 1000 })
  fakeApi.fs.trash = async (paths: string[]) => {
    binned.push(paths)
    there = false
    return true
  }
  fakeApi.fs.restoreTrash = async (items: Array<{ path: string }>) => {
    there = true
    return { restored: items.map((i) => i.path), missing: [], blocked: [], failed: [] }
  }
  main(() => {
    if (there) return 'skip'
    there = true
    return 'ok'
  })
  const e = pushUndo({
    kind: 'copy',
    label: 'copy over',
    items: [{ from: 'C:\\new\\report.xlsx', to: dest, overwrote: true, binned: { since: 1, until: 2 }, after: { size: 3, mtime: 1000 } }]
  })
  assert.equal(await undo(), 'copy over') // the copy to the bin, the file it replaced back out
  binned.length = 0
  const t0 = Date.now()
  assert.equal(await redo(), 'copy over')
  assert.deepEqual(binned, [[dest]])
  const item = (liveEntry(e.id) as Extract<UndoEntry, { kind: 'copy' }>).items[0]
  assert.ok(item.binned && item.binned.since >= t0, 'the next undo looks for it where it went this time')
})

test('a step done while a long undo runs: the undone step does not come back among the redos', async () => {
  fakeApi.fs.exists = async () => true
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  main(() => 'ok', gate)
  pushUndo({ kind: 'move', items: [{ from: 'C:\\w\\big', to: 'D:\\box\\big', overwrote: false }], label: 'long' })
  const p = undo()
  await tick()
  pushUndo({ kind: 'create', path: 'C:\\w\\New folder', isDir: true, label: 'newer' })
  release()
  assert.equal(await p, 'long')
  assert.equal(redoLabel(), null)
  assert.equal(undoLabel(), 'newer')
})

test('redo of a delete takes along the labels the items have by then', async () => {
  const p = 'C:\\pics\\a.jpg'
  let present = false
  fakeApi.fs.exists = async (x: string) => (x === p ? present : true)
  fakeApi.fs.trash = async () => {
    present = false
    return true
  }
  fakeApi.fs.restoreTrash = async (items: Array<{ path: string }>) => {
    present = true
    return { restored: items.map((i) => i.path), missing: [], blocked: [], failed: [] }
  }
  pushUndo({ kind: 'trash', paths: [p], since: 1, until: 2, labels: [[p, 'red']], label: 'del' })
  assert.equal(await undo(), 'del')
  assert.equal(labelOf(p), 'red')
  setLabel([p], 'blue')
  assert.equal(await redo(), 'del')
  assert.equal(labelOf(p), undefined)
  assert.equal(await undo(), 'del')
  assert.equal(labelOf(p), 'blue')
})
