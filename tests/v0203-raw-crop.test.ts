import './setup-dom'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

test('WicImage crop threshold: 12% accepts 4:3->3:2 (11.1%) and rejects 16:9->3:2 (18.5%)', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'native/exploreme-shell/WicImage.cs'), 'utf8')
  assert.match(src, /const double CropableShapeDelta = 0\.12;/)
  assert.match(src, /diff > shape \* CropableShapeDelta/)
  const delta = (ratio: number, shape: number): number => Math.abs(ratio - shape) / shape
  assert.ok(delta(4 / 3, 3 / 2) <= 0.12)   // GR III DNG thumb 160x120 -> 3:2 frame is cropped
  assert.ok(delta(16 / 9, 3 / 2) > 0.12)  // wide previews still fall back to full develop
})
