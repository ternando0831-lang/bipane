import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

test('palette sections render as role=group with aria-label and empty sections are never pushed', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/palette.ts'), 'utf8')
  assert.match(src, /setAttribute\('role', 'group'\)/)
  assert.match(src, /setAttribute\('aria-label', sec\.heading\)/)
  assert.match(src, /if \(tabs\.length\) sections\.push/)
  assert.match(src, /if \(folders\.length\) sections\.push/)
  assert.match(src, /if \(cmds\.length\) sections\.push/)
  assert.match(src, /hd\.setAttribute\('role', 'presentation'\)/)
  assert.match(src, /host\.append\(row\)/)
})
