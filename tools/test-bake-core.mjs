/**
 * Unit tests for pmx/bake-core.js. Run: node tools/test-bake-core.mjs
 */
import assert from 'node:assert/strict'
import {
  BAKE_FORMAT, BAKE_VERSION, bakeBytes, boneIndex, decodeBake, encodeBake, frameAt, readQuaternion,
} from '../pmx/bake-core.js'

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`✓ ${name}`)
  } catch (error) {
    console.error(`✗ ${name}`)
    throw error
  }
}

const bones = ['スカート_0_0', '髪_0_1']
const frameCount = 3
const source = new Float32Array(frameCount * bones.length * 4)
for (let frame = 0; frame < frameCount; frame += 1) {
  for (let bone = 0; bone < bones.length; bone += 1) {
    const base = (frame * bones.length + bone) * 4
    source[base] = frame * 0.1 + bone * 0.01
    source[base + 1] = -frame * 0.05
    source[base + 2] = 0.25
    source[base + 3] = 1 - frame * 0.02
  }
}

const encoded = encodeBake({
  model: 'lily',
  motion: 'motions/test.vmd',
  fps: 30,
  duration: 0.1,
  frameCount,
  bones,
  quaternions: source,
})

check('格式头/版本', () => {
  assert.equal(encoded.format, BAKE_FORMAT)
  assert.equal(encoded.version, BAKE_VERSION)
})

const decoded = decodeBake(encoded)
check('解码后骨骼/帧数一致', () => {
  assert.deepEqual(decoded.bones, bones)
  assert.equal(decoded.frameCount, frameCount)
  assert.equal(decoded.model, 'lily')
})

check('int16 量化误差 < 1/32767', () => {
  for (let i = 0; i < source.length; i += 1) {
    assert.ok(Math.abs(decoded.quaternions[i] - source[i]) <= 1 / 32767 + 1e-9)
  }
})

check('frameAt 帧与插值', () => {
  const one = frameAt(decoded, 1 / 30 + 0.005)
  assert.equal(one.frame, 1)
  assert.equal(one.next, 2)
  assert.ok(one.alpha > 0 && one.alpha < 1)
  const last = frameAt(decoded, 999)
  assert.equal(last.frame, frameCount - 1)
})

check('readQuaternion / boneIndex', () => {
  const out = new Float32Array(4)
  readQuaternion(decoded, 2, boneIndex(decoded, '髪_0_1'), out)
  const base = (2 * bones.length + 1) * 4
  assert.ok(Math.abs(out[0] - source[base]) <= 1 / 32767 + 1e-9)
  assert.ok(Math.abs(out[3] - source[base + 3]) <= 1 / 32767 + 1e-9)
})

check('损坏输入会被拒绝', () => {
  assert.throws(() => decodeBake({ format: 'nope' }))
  assert.throws(() => decodeBake({ ...encoded, frameCount: 4 }))
})

const bytes = bakeBytes(289, 600)
console.log(`  · 289 骨 × 600 帧 = ${(bytes / 1024 / 1024).toFixed(2)} MiB 原始，base64 约 ${(bytes * 4 / 3 / 1024 / 1024).toFixed(2)} MiB`)
console.log(`\n✓ 全部通过（${passed} 项）`)
