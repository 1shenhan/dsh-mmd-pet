/**
 * pmx-edit — the editing operations the studio exposes.
 *
 * Every function mutates the model in place and returns a short description of
 * what changed.  The model is the one produced by pmx-core.readPmx(); nothing
 * here touches the file system or three.js, so the operations are unit-testable
 * in Node (tools/test-pmx-edit.mjs).
 *
 * Editing rules that matter for output validity:
 *   - Deleting a morph has to delete every reference to it (group morphs and
 *     display frames) and shift the higher indices down by one.
 *   - Adding a morph can cross the index-width limit of the file (1 byte holds
 *     127 positive indices); pmx-core.ensureIndexSizes() fixes that on save.
 *   - Physics edits are plain number replacements; the caller validates ranges.
 */

import { MORPH_TYPE, MORPH_TYPE_NAMES, MORPH_PANEL_NAMES } from './pmx-core.js'

export function morphTypeName(type) {
  return MORPH_TYPE_NAMES[type] || `type-${type}`
}

export function morphPanelName(panel) {
  return MORPH_PANEL_NAMES[panel] || `panel-${panel}`
}

export function renameModel(model, name, englishName) {
  if (typeof name === 'string' && name.trim()) model.metadata.modelName = name.trim()
  if (typeof englishName === 'string' && englishName.trim()) model.metadata.englishModelName = englishName.trim()
  return '模型名已更新'
}

/**
 * Append a morph.  Elements may be supplied at creation or added later.
 *
 * @returns {{ index: number, morph: object }}
 */
export function addMorph(model, options = {}) {
  const type = clampInt(options.type, 0, 10, MORPH_TYPE.VERTEX)
  const panel = clampInt(options.panel, 0, 4, 4)
  const morph = {
    name: options.name ? String(options.name) : `新表情${model.morphs.length + 1}`,
    englishName: options.englishName ? String(options.englishName) : '',
    panel,
    type,
    elements: [],
  }
  model.morphs.push(morph)
  return { index: model.morphs.length - 1, morph }
}

/**
 * Delete a morph and repair everything that points at morph indices.
 */
export function deleteMorph(model, index) {
  if (!Number.isInteger(index) || index < 0 || index >= model.morphs.length) {
    throw new Error(`删除 Morph：索引 ${index} 越界`)
  }
  const [removed] = model.morphs.splice(index, 1)

  let fixedGroups = 0
  for (const morph of model.morphs) {
    if (morph.type !== MORPH_TYPE.GROUP && morph.type !== MORPH_TYPE.FLIP) continue
    const before = morph.elements.length
    morph.elements = morph.elements.filter(element => element.index !== index)
    for (const element of morph.elements) {
      if (element.index > index) element.index -= 1
    }
    fixedGroups += before - morph.elements.length
  }

  let fixedFrames = 0
  for (const frame of model.frames) {
    const before = frame.elements.length
    frame.elements = frame.elements.filter(element => !(element.target === 1 && element.index === index))
    for (const element of frame.elements) {
      if (element.target === 1 && element.index > index) element.index -= 1
    }
    fixedFrames += before - frame.elements.length
  }

  return {
    name: removed.name,
    fixedGroups,
    fixedFrames,
  }
}

export function updateMorph(model, index, patch = {}) {
  const morph = getMorph(model, index)
  if (typeof patch.name === 'string' && patch.name.trim()) morph.name = patch.name.trim()
  if (typeof patch.englishName === 'string') morph.englishName = patch.englishName.trim()
  if (patch.panel !== undefined) morph.panel = clampInt(patch.panel, 0, 4, morph.panel)
  return morph
}

/** Move a morph up or down the list (keeps references consistent). */
export function moveMorph(model, index, delta) {
  const target = index + delta
  if (target < 0 || target >= model.morphs.length) return false
  const [morph] = model.morphs.splice(index, 1)
  model.morphs.splice(target, 0, morph)
  const remap = value => {
    if (value === index) return target
    if (delta > 0 && value > index && value <= target) return value - 1
    if (delta < 0 && value >= target && value < index) return value + 1
    return value
  }
  for (const item of model.morphs) {
    if (item.type !== MORPH_TYPE.GROUP && item.type !== MORPH_TYPE.FLIP) continue
    for (const element of item.elements) element.index = remap(element.index)
  }
  for (const frame of model.frames) {
    for (const element of frame.elements) {
      if (element.target === 1) element.index = remap(element.index)
    }
  }
  return true
}

export function addMorphElement(model, morphIndex, input = {}) {
  const morph = getMorph(model, morphIndex)
  const element = makeElement(model, morph, input)
  morph.elements.push(element)
  return element
}

export function updateMorphElement(model, morphIndex, elementIndex, input = {}) {
  const morph = getMorph(model, morphIndex)
  const old = morph.elements[elementIndex]
  if (!old) throw new Error(`Morph #${morphIndex} 没有第 ${elementIndex} 个元素`)
  const element = makeElement(model, morph, { ...old, ...input })
  morph.elements[elementIndex] = element
  return element
}

export function removeMorphElement(model, morphIndex, elementIndex) {
  const morph = getMorph(model, morphIndex)
  if (elementIndex < 0 || elementIndex >= morph.elements.length) {
    throw new Error(`Morph #${morphIndex} 没有第 ${elementIndex} 个元素`)
  }
  return morph.elements.splice(elementIndex, 1)[0]
}

function getMorph(model, index) {
  const morph = model.morphs[index]
  if (!morph) throw new Error(`Morph #${index} 不存在`)
  return morph
}

function makeElement(model, morph, input) {
  const type = morph.type
  if (type === MORPH_TYPE.GROUP || type === MORPH_TYPE.FLIP) {
    const index = clampInt(input.index, 0, model.morphs.length - 1, 0)
    if (index === model.morphs.indexOf(morph)) throw new Error('组 Morph 不能引用自己')
    return { index, ratio: finite(input.ratio, 1) }
  }
  if (type === MORPH_TYPE.VERTEX) {
    return {
      index: clampInt(input.index, 0, model.vertices.count - 1, 0),
      position: vec(input.position, 3),
    }
  }
  if (type === MORPH_TYPE.BONE) {
    const boneIndex = clampInt(input.index, 0, model.bones.length - 1, 0)
    return {
      index: boneIndex,
      position: vec(input.position, 3),
      rotation: quat(input.rotation),
    }
  }
  if (type === MORPH_TYPE.UV || (type >= MORPH_TYPE.UV1 && type <= MORPH_TYPE.UV4)) {
    return {
      index: clampInt(input.index, 0, model.vertices.count - 1, 0),
      uv: vec(input.uv, 4),
    }
  }
  if (type === MORPH_TYPE.MATERIAL) {
    return {
      index: clampInt(input.index, -1, model.materials.length - 1, -1),
      type: clampInt(input.type, 0, 2, 0),
      diffuse: vec(input.diffuse, 4),
      specular: vec(input.specular, 3),
      shininess: finite(input.shininess, 0),
      ambient: vec(input.ambient, 3),
      edgeColor: vec(input.edgeColor, 4),
      edgeSize: finite(input.edgeSize, 0),
      textureTint: vec(input.textureTint, 4),
      sphereTint: vec(input.sphereTint, 4),
      toonTint: vec(input.toonTint, 4),
    }
  }
  if (type === MORPH_TYPE.IMPULSE) {
    return {
      index: clampInt(input.index, 0, model.rigidBodies.length - 1, 0),
      localFlag: clampInt(input.localFlag, 0, 1, 0),
      speed: vec(input.speed, 3),
      torque: vec(input.torque, 3),
    }
  }
  throw new Error(`不支持的 Morph 类型 ${type}`)
}

/* ------------------------------------------------------------------------- *
 * Physics
 * ------------------------------------------------------------------------- */

const RIGID_NUMBER_KEYS = [
  'weight', 'positionDamping', 'rotationDamping', 'restitution', 'friction',
  'width', 'height', 'depth',
]

export function updateRigidBody(model, index, patch = {}) {
  const body = model.rigidBodies[index]
  if (!body) throw new Error(`刚体 #${index} 不存在`)
  for (const key of RIGID_NUMBER_KEYS) {
    if (patch[key] !== undefined) body[key] = finite(patch[key], body[key])
  }
  if (patch.groupIndex !== undefined) body.groupIndex = clampInt(patch.groupIndex, 0, 15, body.groupIndex)
  if (patch.groupTarget !== undefined) body.groupTarget = clampInt(patch.groupTarget, 0, 0xffff, body.groupTarget)
  if (patch.shapeType !== undefined) body.shapeType = clampInt(patch.shapeType, 0, 2, body.shapeType)
  if (patch.type !== undefined) body.type = clampInt(patch.type, 0, 2, body.type)
  if (patch.boneIndex !== undefined) body.boneIndex = clampInt(patch.boneIndex, -1, model.bones.length - 1, body.boneIndex)
  if (patch.position) body.position = vec(patch.position, 3, body.position)
  if (patch.rotation) body.rotation = vec(patch.rotation, 3, body.rotation)
  if (typeof patch.name === 'string' && patch.name.trim()) body.name = patch.name.trim()
  return body
}

export function updateConstraint(model, index, patch = {}) {
  const joint = model.constraints[index]
  if (!joint) throw new Error(`关节 #${index} 不存在`)
  for (const key of ['position', 'rotation', 'translationLimitation1', 'translationLimitation2', 'rotationLimitation1', 'rotationLimitation2', 'springPosition', 'springRotation']) {
    if (patch[key]) joint[key] = vec(patch[key], 3, joint[key])
  }
  if (patch.type !== undefined) joint.type = clampInt(patch.type, 0, 6, joint.type)
  if (patch.rigidBodyIndex1 !== undefined) joint.rigidBodyIndex1 = clampInt(patch.rigidBodyIndex1, 0, model.rigidBodies.length - 1, joint.rigidBodyIndex1)
  if (patch.rigidBodyIndex2 !== undefined) joint.rigidBodyIndex2 = clampInt(patch.rigidBodyIndex2, 0, model.rigidBodies.length - 1, joint.rigidBodyIndex2)
  if (typeof patch.name === 'string' && patch.name.trim()) joint.name = patch.name.trim()
  return joint
}

/* ------------------------------------------------------------------------- *
 * Materials / textures
 * ------------------------------------------------------------------------- */

export function updateMaterial(model, index, patch = {}) {
  const material = model.materials[index]
  if (!material) throw new Error(`材质 #${index} 不存在`)
  if (patch.diffuse) material.diffuse = vec(patch.diffuse, 4, material.diffuse)
  if (patch.specular) material.specular = vec(patch.specular, 3, material.specular)
  if (patch.ambient) material.ambient = vec(patch.ambient, 3, material.ambient)
  if (patch.edgeColor) material.edgeColor = vec(patch.edgeColor, 4, material.edgeColor)
  if (patch.shininess !== undefined) material.shininess = finite(patch.shininess, material.shininess)
  if (patch.edgeSize !== undefined) material.edgeSize = finite(patch.edgeSize, material.edgeSize)
  if (patch.textureIndex !== undefined) material.textureIndex = clampInt(patch.textureIndex, -1, model.textures.length - 1, material.textureIndex)
  if (patch.envTextureIndex !== undefined) material.envTextureIndex = clampInt(patch.envTextureIndex, -1, model.textures.length - 1, material.envTextureIndex)
  if (patch.opacity !== undefined) {
    material.diffuse = material.diffuse.slice()
    material.diffuse[3] = Math.min(1, Math.max(0, finite(patch.opacity, material.diffuse[3])))
  }
  if (typeof patch.name === 'string' && patch.name.trim()) material.name = patch.name.trim()
  return material
}

export function renameTexture(model, index, path) {
  if (!model.textures[index] && model.textures[index] !== '') throw new Error(`贴图 #${index} 不存在`)
  model.textures[index] = String(path)
  return model.textures[index]
}

/* ------------------------------------------------------------------------- *
 * Helpers
 * ------------------------------------------------------------------------- */

export function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function finite(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function vec(value, length, fallback) {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    out[i] = Number(value && value[i])
    if (!Number.isFinite(out[i])) out[i] = fallback ? fallback[i] : 0
  }
  return out
}

function quat(value) {
  const out = new Float32Array(4)
  for (let i = 0; i < 4; i += 1) {
    out[i] = Number(value && value[i])
    if (!Number.isFinite(out[i])) out[i] = 0
  }
  if (out[3] === 0) out[3] = 1
  return out
}
