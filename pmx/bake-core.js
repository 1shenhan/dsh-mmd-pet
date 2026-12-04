/**
 * Physics-bake data format (`mmd-pet-bake` v1).
 *
 * A bake stores only the local quaternion of every spring-driven bone, one
 * frame per 1/fps second, quantized to int16. Positions are not stored: the
 * spring solver only writes `bone.quaternion` — the rest pose keeps positions.
 *
 * The format is intentionally JSON+base64 so the studio can write it with the
 * existing file API and the stage can decode it with no extra dependency.
 */
export const BAKE_FORMAT = 'mmd-pet-bake'
export const BAKE_VERSION = 1

const SCALE = 32767
const CHUNK = 0x8000

export function encodeBake({
  model,
  motion,
  fps = 30,
  duration,
  frameCount,
  bones,
  quaternions,
}) {
  if (!(quaternions instanceof Float32Array)) {
    throw new TypeError('encodeBake: quaternions must be a Float32Array')
  }
  if (!Array.isArray(bones) || !bones.length) {
    throw new Error('encodeBake: bones must be a non-empty array')
  }
  const expected = frameCount * bones.length * 4
  if (quaternions.length !== expected) {
    throw new Error(`encodeBake: expected ${expected} floats, got ${quaternions.length}`)
  }
  const quantized = new Int16Array(expected)
  for (let i = 0; i < expected; i += 1) {
    const value = Number.isFinite(quaternions[i]) ? quaternions[i] : 0
    quantized[i] = Math.max(-SCALE, Math.min(SCALE, Math.round(value * SCALE)))
  }
  return {
    format: BAKE_FORMAT,
    version: BAKE_VERSION,
    model: String(model || ''),
    motion: String(motion || ''),
    fps: Number(fps) || 30,
    duration: Number(duration) || 0,
    frameCount,
    bones: bones.map(name => String(name)),
    data: bytesToBase64(new Uint8Array(quantized.buffer, quantized.byteOffset, quantized.byteLength)),
  }
}

export function decodeBake(raw) {
  if (!raw || raw.format !== BAKE_FORMAT) {
    throw new Error('decodeBake: not a mmd-pet-bake file')
  }
  if (raw.version !== BAKE_VERSION) {
    throw new Error(`decodeBake: unsupported version ${raw.version}`)
  }
  const bones = Array.isArray(raw.bones) ? raw.bones.map(String) : []
  if (!bones.length || !Number.isInteger(raw.frameCount) || raw.frameCount < 1) {
    throw new Error('decodeBake: bad bones/frameCount')
  }
  const bytes = base64ToBytes(String(raw.data || ''))
  if (bytes.byteLength % 8 !== 0) {
    throw new Error('decodeBake: payload is not int16 quaternions')
  }
  const quantized = new Int16Array(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength / 2,
  )
  const expected = raw.frameCount * bones.length * 4
  if (quantized.length !== expected) {
    throw new Error(`decodeBake: expected ${expected} values, got ${quantized.length}`)
  }
  const quaternions = new Float32Array(quantized.length)
  for (let i = 0; i < quantized.length; i += 1) quaternions[i] = quantized[i] / SCALE
  return {
    model: String(raw.model || ''),
    motion: String(raw.motion || ''),
    fps: Number(raw.fps) || 30,
    duration: Number(raw.duration) || 0,
    frameCount: raw.frameCount,
    bones,
    quaternions,
  }
}

/** Frame index and interpolation factor for a playback time (seconds). */
export function frameAt(bake, time) {
  const exact = Math.max(0, Math.min(bake.frameCount - 1, (Number(time) || 0) * bake.fps))
  const frame = Math.floor(exact)
  return {
    frame,
    next: Math.min(bake.frameCount - 1, frame + 1),
    alpha: exact - frame,
  }
}

/** Read one bone's local quaternion at an integer frame into `out` (length 4). */
export function readQuaternion(bake, frame, boneIndex, out) {
  const target = out || new Float32Array(4)
  const base = (frame * bake.bones.length + boneIndex) * 4
  target[0] = bake.quaternions[base]
  target[1] = bake.quaternions[base + 1]
  target[2] = bake.quaternions[base + 2]
  target[3] = bake.quaternions[base + 3]
  return target
}

export function boneIndex(bake, name) {
  return bake.bones.indexOf(String(name))
}

/** Rough byte size of a bake for planning output (not including JSON overhead). */
export function bakeBytes(bones, frameCount) {
  return bones * frameCount * 4 * 2
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

function base64ToBytes(text) {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(text, 'base64'))
  }
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}
