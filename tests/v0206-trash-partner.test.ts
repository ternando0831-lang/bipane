import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

test('TrashList pairs $R file and directory partners, skips orphan $I', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'native/exploreme-shell/TrashList.cs'), 'utf8')
  assert.ok(src.includes('present.Add(rfd.cFileName.Substring(2))'))
  assert.ok(!src.includes('FILE_ATTRIBUTE_DIRECTORY) == 0 && rfd.cFileName'))
  assert.ok(src.includes('if (!present.Contains(id)) continue;'))
})
