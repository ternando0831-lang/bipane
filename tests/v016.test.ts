import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Entry, TrashItem } from '@shared/types'
import { setLang, t } from '@shared/i18n'
import { isRecycleBinName, mergeTrash, TRASH_PATH, trashTotals } from '@shared/trash'
import { entriesOf, extsOf, type Row } from '@shared/rows'
import { iconFor } from '../src/renderer/src/icons'
import { baseName, breadcrumbs, isHomePath, isPagePath, isTrashPath, parentOf, pathMapper, rememberTypeNames, sortEntries, typeLabel } from '../src/renderer/src/format'

const item = (path: string, deleted: number, size = 10): TrashItem => ({ path, deleted, size, isDir: false })

// ---- the recycle bin by Windows' names for it (another app's `Bipane.exe shell:RecycleBinFolder`, the address bar) ----
test('the recycle bin is known by its shell name and its CLSID, case and quotes aside', () => {
  for (const s of [
    'shell:RecycleBinFolder',
    'SHELL:recyclebinfolder',
    '"shell:RecycleBinFolder"',
    'shell:RecycleBinFolder\\',
    'shell:::{645FF040-5081-101B-9F08-00AA002F954E}',
    '::{645ff040-5081-101b-9f08-00aa002f954e}',
    '  shell:RecycleBinFolder  '
  ])
    assert.ok(isRecycleBinName(s), s)
  // not a folder of that name, nor another shell folder
  for (const s of ['C:\\shell:RecycleBinFolder', 'shell:Downloads', 'RecycleBinFolder', '$Recycle.Bin', 'C:\\$Recycle.Bin', 'trash:', ''])
    assert.ok(!isRecycleBinName(s), s)
})

test('its shown name counts only where it is typed (the address bar), as Explorer takes it there', () => {
  assert.ok(!isRecycleBinName('ごみ箱'))
  assert.ok(isRecycleBinName('ごみ箱', true))
  assert.ok(isRecycleBinName('Recycle Bin', true))
  assert.ok(isRecycleBinName('recycle bin\\', true))
  assert.ok(!isRecycleBinName('ごみ箱2', true))
})

// ---- every drive's bin in one list ----
test('the drives’ bins make one list: newest first, an item once', () => {
  const c = [item('C:\\a.txt', 3000), item('C:\\b.txt', 1000)]
  const d = [item('D:\\c.txt', 2000), item('C:\\a.txt', 3000)] // (a drive asked twice gives the same record again)
  const all = mergeTrash([c, d])
  assert.deepEqual(
    all.map((x) => x.path),
    ['C:\\a.txt', 'D:\\c.txt', 'C:\\b.txt']
  )
  // the same path deleted twice is two items (each its own record)
  assert.equal(mergeTrash([[item('C:\\a.txt', 1), item('C:\\a.txt', 2)]]).length, 2)
  assert.deepEqual(mergeTrash([]), [])
})

test('the totals count the items and add up their sizes', () => {
  assert.deepEqual(trashTotals([item('C:\\a', 1, 100), item('C:\\b', 2, 23), item('C:\\c', 3, -1)]), { count: 3, size: 123 })
  assert.deepEqual(trashTotals([]), { count: 0, size: 0 })
})

// ---- the page's path: a page of the app's own, like the home page ----
test('trash: is a page, not a folder: its name, one crumb, no parent', () => {
  setLang('ja')
  assert.equal(TRASH_PATH, 'trash:')
  assert.ok(isTrashPath(TRASH_PATH) && isPagePath(TRASH_PATH) && !isHomePath(TRASH_PATH))
  assert.ok(isPagePath('home:') && !isPagePath('C:\\trash:') && !isPagePath('C:\\'))
  assert.equal(baseName(TRASH_PATH), 'ごみ箱')
  assert.deepEqual(breadcrumbs(TRASH_PATH), [{ label: 'ごみ箱', path: TRASH_PATH }])
  assert.equal(parentOf(TRASH_PATH), null)
  // a rename or a move elsewhere never touches it (pinned and recent paths follow those)
  assert.equal(pathMapper([{ from: 'C:\\', to: 'D:\\' }])(TRASH_PATH), TRASH_PATH)
  setLang('en')
  assert.equal(baseName(TRASH_PATH), t('ごみ箱'))
  assert.equal(baseName(TRASH_PATH), 'Recycle Bin')
  setLang('ja')
})

// ---- 種類: a file without an extension by Windows' own name (0.13 showed the folders' 「ファイル フォルダー」) ----
test('種類: a file without an extension is asked of Windows apart from the folders, and shown by that name', () => {
  // the app in English on a Japanese Windows: the column is in Windows' language throughout, as Explorer's is
  setLang('en')
  const rows: Row[] = [
    ['sub', 0x10, 0, 1, 1, 0],
    ['x', 0x20, 5, 1, 1, 0],
    ['x.', 0x20, 5, 1, 1, 0],
    ['a.TXT', 0x20, 1, 1, 1, 0]
  ]
  // what the helper answers (Listing.TypeNames): a key that is an extension ('' = none) names a file "x" + it, the
  // other key the folders (measured with SHGetFileInfo: "x" and "x." are both 「ファイル」)
  const windows: Record<string, string> = { x: 'ファイル', 'x.': 'ファイル', 'x.txt': 'テキスト ドキュメント' }
  const keys = [...extsOf(rows)]
  assert.equal(keys.length, 4) // the folder and the file without an extension are two questions, not one
  const types: Record<string, string> = {}
  for (const k of keys) types[k] = k === '' || k.startsWith('.') ? windows['x' + k] : 'ファイル フォルダー'
  rememberTypeNames(types)
  const [sub, x, xDot, txt] = entriesOf('C:\\t\\', rows)
  assert.equal(typeLabel(sub), 'ファイル フォルダー')
  assert.equal(typeLabel(x), 'ファイル') // Windows' name, not the app's own "File"
  assert.equal(typeLabel(xDot), 'ファイル')
  assert.equal(typeLabel(txt), 'テキスト ドキュメント')
  setLang('ja')
})

// ---- 種類: the extension as Windows takes it (a name that starts with a dot is an extension to Explorer) ----
test('種類: a leading dot starts an extension (.env is 「ENV ファイル」), a space after the dot ends it (a.b c)', () => {
  setLang('ja')
  const rows: Row[] = [
    ['.env', 0x20, 1, 1, 1, 0],
    ['.gitignore', 0x20, 1, 1, 1, 0],
    ['x', 0x20, 1, 1, 1, 0],
    ['a.b c', 0x20, 1, 1, 1, 0],
    ['x.ZZQQ', 0x20, 1, 1, 1, 0],
    ['.a.b', 0x20, 1, 1, 1, 0],
    ['a.txt', 0x20, 1, 1, 1, 0]
  ]
  // Windows' answers for "x" + the key (SHGetFileInfo, measured 2026-10-18; this PC registers .gitignore with a bare
  // ProgID, and Explorer's own column says "txtfile" too)
  const windows: Record<string, string> = {
    x: 'ファイル',
    'x.env': 'ENV ファイル',
    'x.gitignore': 'txtfile',
    'x.zzqq': 'ZZQQ ファイル',
    'x.b': 'B ファイル',
    'x.txt': 'テキスト ドキュメント'
  }
  const keys = [...extsOf(rows)].sort()
  assert.deepEqual(keys, ['', '.b', '.env', '.gitignore', '.txt', '.zzqq'])
  const types: Record<string, string> = {}
  for (const k of keys) types[k] = windows['x' + k]
  rememberTypeNames(types)
  const [env, git, x, abc, zz, ab, txt] = entriesOf('C:\\t\\', rows)
  assert.deepEqual([env, git, x, abc, zz, ab, txt].map(typeLabel), ['ENV ファイル', 'txtfile', 'ファイル', 'ファイル', 'ZZQQ ファイル', 'B ファイル', 'テキスト ドキュメント'])
  // the entries' own extension stays path.extname's (icons, the filter's ext:, the previews go by it)
  assert.deepEqual([env.ext, abc.ext], ['', '.b c'])
  // sorted by 種類 by those names: .env and x are two types, not one (in an order the names alone would not give)
  assert.deepEqual(sortEntries([x, txt, env], 'ext', true).map((e) => e.name), ['.env', 'a.txt', 'x'])
  // Windows not asked (no helper): Explorer's way of saying an unknown one
  assert.equal(typeLabel(entriesOf('C:\\t\\', [['.qqzz', 0x20, 1, 1, 1, 0]])[0]), 'QQZZ ファイル')
})

test('種類: within one type name the sort goes by the extension Windows sees, then the name (the xreview of 2026-10-18)', () => {
  setLang('ja')
  rememberTypeNames({ '': 'ファイル', '.txt': 'テキスト ドキュメント', '.log': 'テキスト ドキュメント' })
  const files = (...names: string[]): Entry[] => entriesOf('C:\\t\\', names.map((n): Row => [n, 0x20, 1, 1, 1, 0]))
  const sorted = (es: Entry[]): string[] => sortEntries(es, 'ext', true).map((e) => e.name)
  // all three are 「ファイル」 with no extension for Windows: by name ("a.b c" went last, by its path.extname ".b c")
  assert.deepEqual(sorted(files('z', 'a.b c', 'm')), ['a.b c', 'm', 'z'])
  // the file named ".txt" is with a.txt (it went before b.log, by its path.extname '')
  assert.deepEqual(sorted(files('a.txt', '.txt', 'b.log')), ['b.log', '.txt', 'a.txt'])
})

// ---- the icon of a type: remembered by the extension Windows sees, as the helper asks for it ----
test('icons: a file named ".txt" has a text file\'s icon, and "x" keeps its own (they shared one key)', async () => {
  // the helper asks Windows by the file's own name (Thumbs.cs IconJson: SHGetFileInfo of the name), so ".txt" is a
  // text file's icon there and "x" the plain one (measured 2026-10-18: .txt = a.txt's, .bat = a.bat's, x = .env's)
  const asked: string[] = []
  const w = (globalThis as unknown as { window: { explore: Record<string, unknown> } }).window
  w.explore.icon = {
    get: async ({ path }: { path: string }) => {
      const name = path.slice(path.lastIndexOf('\\') + 1)
      asked.push(name)
      return name.endsWith('.txt') ? 'text' : name.endsWith('.bat') ? 'bat' : 'plain'
    }
  }
  const iconOf = (e: Entry): Promise<string> =>
    new Promise((done) => {
      const hit = iconFor(e, 16, done)
      if (hit !== null) done(hit)
    })
  const [dotTxt, x, dotBat, aTxt, abc] = entriesOf('C:\\t\\', [
    ['.txt', 0x20, 1, 1, 1, 0],
    ['x', 0x20, 1, 1, 1, 0],
    ['.bat', 0x20, 1, 1, 1, 0],
    ['a.txt', 0x20, 1, 1, 1, 0],
    ['a.b c', 0x20, 1, 1, 1, 0]
  ])
  assert.equal(await iconOf(dotTxt), 'text')
  assert.equal(await iconOf(x), 'plain') // (it was given .txt's icon: both were remembered under '')
  assert.equal(await iconOf(dotBat), 'bat')
  // one type, one question: a.txt is .txt's type, "a.b c" has no extension for Windows (x's)
  assert.equal(await iconOf(aTxt), 'text')
  assert.equal(await iconOf(abc), 'plain')
  assert.deepEqual(asked, ['.txt', 'x', '.bat'])
})
