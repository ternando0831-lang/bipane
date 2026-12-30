import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDriveRoot } from '../src/shared/drives'

test('isDriveRoot recognizes bare drive roots with or without a separator', () => {
  const BS = String.fromCharCode(92)
  assert.equal(isDriveRoot('G:' + BS), true)
  assert.equal(isDriveRoot('g:'), true)
  assert.equal(isDriveRoot('G:/'), true)
  assert.equal(isDriveRoot('C:'), true)
  assert.equal(isDriveRoot('C:' + BS + 'dev'), false)
  assert.equal(isDriveRoot('G:' + BS + 'folder'), false)
  assert.equal(isDriveRoot(''), false)
  assert.equal(isDriveRoot('1:'), false)
})
