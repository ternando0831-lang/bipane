import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

test('helper requests HighQoS power throttling at startup, with env escape hatch and try/catch', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'native/exploreme-shell/Program.cs'), 'utf8')
  assert.match(src, /SetProcessInformation\(GetCurrentProcess\(\), 4/)
  assert.match(src, /EXPLOREME_NO_HIGHQOS/)
  assert.match(src, /StateMask = 0/)
  assert.match(src, /RequestHighQos\(\);/)
  assert.ok(src.indexOf('RequestHighQos();') > src.indexOf('static int Main()'))
  assert.ok(src.indexOf('RequestHighQos();') < src.indexOf('Win.SetErrorMode'))
})
