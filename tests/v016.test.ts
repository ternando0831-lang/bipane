import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { TrashItem } from '@shared/types'
import { setLang, t } from '@shared/i18n'
import { isRecycleBinName, mergeTrash, TRASH_PATH, trashTotals } from '@shared/trash'
import { baseName, breadcrumbs, isHomePath, isPagePath, isTrashPath, parentOf, pathMapper } from '../src/renderer/src/format'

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
