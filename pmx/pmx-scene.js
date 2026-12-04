/**
 * pmx-scene — turn a pmx-core model into a three.js SkinnedMesh.
 *
 * This is the part three.js normally does inside MMDLoader.GeometryBuilder, but
 * driven from the compact typed arrays of pmx-core instead of one object per
 * vertex.  That keeps a 700k-vertex model at a few hundred MB instead of the
 * ~1.8 GB the object model costs, and lets the studio re-use the exact same
 * material builder (MMDToonMaterial, toon ramp, sphere map, alpha detection)
 * so the preview looks like the MMD 伙伴 stage.
 *
 * Coordinate conversion (MMD is left-handed, three.js is right-handed) happens
 * here and only here:
 *   positions / normals / bone positions / morph offsets / rigid bodies: z → -z
 *   faces: triangle winding reversed
 *   rigid body / joint Euler angles: x, y negated
 *   joint limits: ranges swapped like Euler angles
 * The model itself is never converted, so saving it back is trivially lossless.
 */
import * as THREE from 'three'
import { MMDLoader } from '../stage/lib/loaders/MMDLoader.js'
import { buildSpringRig, createSpringSolver } from '../stage/mmlib/spring.js'
import { buildMeshColliders } from '../stage/mmlib/mesh-colliders.js'
import { MORPH_TYPE } from './pmx-core.js'

/** Above this much memory for morph target arrays the studio switches to the
 *  "lite" mode: no morph attributes, one morph previewed at a time by editing
 *  the position attribute instead.  A 700k-vertex model with 150 vertex morphs
 *  would otherwise need ~1.2 GB of Float32Array. */
export const MORPH_BYTE_BUDGET = 360 * 1024 * 1024

export function normalizeTexturePath(texture) {
  return String(texture || '').replace(/\\/g, '/')
}

/**
 * @param {object} options
 * @param {object} options.model            model from pmx-core.readPmx()
 * @param {string} options.baseUrl          URL prefix for textures, with trailing slash
 * @param {number} [options.morphByteBudget]
 * @returns {object} scene kit
 */
export function buildSceneKit({ model, baseUrl, morphByteBudget = MORPH_BYTE_BUDGET }) {
  const geometry = buildGeometry(model, morphByteBudget)
  const morphMode = geometry.userData.MMD.morphMode

  const data = {
    metadata: {
      ...model.metadata,
      format: 'pmx',
      materialCount: model.materials.length,
      vertexCount: model.vertices.count,
    },
    materials: model.materials,
    textures: model.textures.map(normalizeTexturePath),
    morphs: model.morphs,
  }

  const loader = new MMDLoader()
  const materialBuilder = loader.meshBuilder.materialBuilder
  materialBuilder
    .setCrossOrigin('anonymous')
    .setResourcePath(ensureSlash(baseUrl))

  const materials = materialBuilder.build(data, geometry)
  const mesh = new THREE.SkinnedMesh(geometry, materials)
  mesh.name = model.metadata.modelName || 'MMD'
  mesh.frustumCulled = false
  if (!mesh.morphTargetInfluences) mesh.morphTargetInfluences = []
  if (!mesh.morphTargetDictionary) mesh.morphTargetDictionary = {}

  const bones = initBones(mesh, geometry.bones)
  const skeleton = new THREE.Skeleton(bones)
  mesh.bind(skeleton)

  const bounds = new THREE.Box3().setFromBufferAttribute(geometry.attributes.position)
  const size = new THREE.Vector3()
  bounds.getSize(size)
  const height = size.y || 20
  const springRig = buildSpringRig({
    bones: geometry.userData.MMD.springBones,
    rigidBodies: geometry.userData.MMD.rigidBodies,
    constraints: geometry.userData.MMD.constraints,
  }, { height })
  const springSolver = createSpringSolver(THREE, springRig, bones)

  const kit = new SceneKit({
    model,
    geometry,
    materials,
    mesh,
    skeleton,
    bones,
    bounds,
    height,
    springRig,
    springSolver,
    morphMode,
  })
  return kit
}

function ensureSlash(url) {
  const value = String(url || '')
  return value.endsWith('/') ? value : value + '/'
}

/* ------------------------------------------------------------------------- *
 * Geometry
 * ------------------------------------------------------------------------- */

function buildGeometry(model, morphByteBudget) {
  const vertices = model.vertices
  const count = vertices.count
  const positions = new Float32Array(count * 3)
  const normals = new Float32Array(count * 3)
  const uvs = new Float32Array(count * 2)

  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = vertices.position[i * 3]
    positions[i * 3 + 1] = vertices.position[i * 3 + 1]
    positions[i * 3 + 2] = -vertices.position[i * 3 + 2]
    normals[i * 3] = vertices.normal[i * 3]
    normals[i * 3 + 1] = vertices.normal[i * 3 + 1]
    normals[i * 3 + 2] = -vertices.normal[i * 3 + 2]
    uvs[i * 2] = vertices.uv[i * 2]
    uvs[i * 2 + 1] = vertices.uv[i * 2 + 1]
  }

  const skinIndices = new Uint16Array(count * 4)
  const skinWeights = new Float32Array(count * 4)
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < 4; k += 1) {
      const index = vertices.skinIndices[i * 4 + k]
      skinIndices[i * 4 + k] = index < 0 ? 0 : index
      skinWeights[i * 4 + k] = vertices.skinWeights[i * 4 + k]
    }
  }

  const faceCount = model.faces.count
  const indices = new Uint32Array(faceCount)
  for (let i = 0; i < faceCount; i += 3) {
    indices[i] = model.faces.index[i + 2]
    indices[i + 1] = model.faces.index[i + 1]
    indices[i + 2] = model.faces.index[i]
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4))
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeights, 4))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))

  let offset = 0
  for (let materialIndex = 0; materialIndex < model.materials.length; materialIndex += 1) {
    const material = model.materials[materialIndex]
    geometry.addGroup(offset, Math.round(material.faceCount * 3), materialIndex)
    offset += Math.round(material.faceCount * 3)
  }

  const bonesData = buildBonesData(model)
  // spring.js speaks in mesh-local absolute positions (it reads `position` and
  // `parentIndex`), while geometry.bones uses three.js' relative `pos`/`parent`.
  const springBones = model.bones.map((bone, index) => ({
    name: bone.name,
    parentIndex: bone.parentIndex,
    position: converted(bone.position),
    index,
  }))
  const iks = buildIks(model, bonesData)
  const grants = buildGrants(model, bonesData)
  const rigidBodies = buildRigidBodies(model)
  const constraints = buildConstraints(model, rigidBodies, bonesData)
  geometry.bones = bonesData

  const estimate = model.morphs.length * count * 3 * 4
  const morphMode = estimate <= morphByteBudget ? 'eager' : 'lite'
  if (morphMode === 'eager') {
    geometry.morphAttributes.position = buildMorphTargets(model, count)
    geometry.morphTargetsRelative = true
  }

  geometry.userData.MMD = {
    bones: bonesData,
    iks,
    grants,
    rigidBodies,
    constraints,
    format: 'pmx',
    morphMode,
    springBones,
  }

  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

function buildBonesData(model) {
  const list = model.bones.map((bone, index) => {
    const position = converted(bone.position)
    let parent = bone.parentIndex
    const pos = parent >= 0 && model.bones[parent] ? [
      position[0] - converted(model.bones[parent].position)[0],
      position[1] - converted(model.bones[parent].position)[1],
      position[2] - converted(model.bones[parent].position)[2],
    ] : position
    const rigidBodyType = boneRigidTypes(model).get(index)
    return {
      index,
      transformationClass: bone.layer,
      parent,
      name: bone.name,
      pos,
      rotq: [0, 0, 0, 1],
      scl: [1, 1, 1],
      rigidBodyType: rigidBodyType === undefined ? -1 : rigidBodyType,
    }
  })
  return list
}

function boneRigidTypes(model) {
  const table = new Map()
  for (const body of model.rigidBodies) {
    if (body.boneIndex < 0) continue
    const value = Math.max(body.type, table.get(body.boneIndex) ?? body.type)
    table.set(body.boneIndex, value)
  }
  return table
}

function buildIks(model, bonesData) {
  const iks = []
  for (let i = 0; i < model.bones.length; i += 1) {
    const source = model.bones[i]
    if (!source.ik) continue
    const param = {
      target: i,
      effector: source.ik.effector,
      iteration: source.ik.iteration,
      maxAngle: source.ik.maxAngle,
      links: [],
    }
    for (const link of source.ik.links) {
      const entry = { index: link.index, enabled: true }
      if (link.angleLimitation === 1) {
        const low = link.lowerLimitationAngle
        const high = link.upperLimitationAngle
        entry.rotationMin = new THREE.Vector3(-high[0], -high[1], low[2])
        entry.rotationMax = new THREE.Vector3(-low[0], -low[1], high[2])
      }
      param.links.push(entry)
    }
    iks.push(param)
    bonesData[i].ik = param
  }
  return iks
}

function buildGrants(model, bonesData) {
  const entries = new Map()
  for (let i = 0; i < model.bones.length; i += 1) {
    const bone = model.bones[i]
    if (!bone.grant) continue
    entries.set(i, {
      param: {
        index: i,
        parentIndex: bone.grant.parentIndex,
        ratio: bone.grant.ratio,
        isLocal: bone.grant.isLocal,
        affectRotation: bone.grant.affectRotation,
        affectPosition: bone.grant.affectPosition,
        transformationClass: bone.layer,
      },
      parent: null,
      children: [],
      visited: false,
    })
  }
  const root = { parent: null, children: [], param: null, visited: false }
  for (const entry of entries.values()) {
    const parent = entries.get(entry.param.parentIndex) || root
    entry.parent = parent
    parent.children.push(entry)
  }
  const grants = []
  const place = entry => {
    if (entry.param) {
      grants.push(entry.param)
      bonesData[entry.param.index].grant = entry.param
    }
    entry.visited = true
    for (const child of entry.children) {
      if (!child.visited) place(child)
    }
  }
  place(root)
  return grants
}

function buildRigidBodies(model) {
  const list = []
  for (let i = 0; i < model.rigidBodies.length; i += 1) {
    const body = model.rigidBodies[i]
    const bone = body.boneIndex >= 0 ? model.bones[body.boneIndex] : null
    const base = bone ? bone.position : [0, 0, 0]
    list.push({
      ...body,
      position: [
        body.position[0] - base[0],
        body.position[1] - base[1],
        -(body.position[2] - base[2]),
      ],
      rotation: [-body.rotation[0], -body.rotation[1], body.rotation[2]],
    })
  }
  return list
}

function buildConstraints(model, rigidBodies, bonesData) {
  const list = []
  for (const joint of model.constraints) {
    list.push({
      ...joint,
      position: [joint.position[0], joint.position[1], -joint.position[2]],
      rotation: [-joint.rotation[0], -joint.rotation[1], joint.rotation[2]],
      translationLimitation1: [joint.translationLimitation1[0], joint.translationLimitation1[1], -joint.translationLimitation2[2]],
      translationLimitation2: [joint.translationLimitation2[0], joint.translationLimitation2[1], -joint.translationLimitation1[2]],
      rotationLimitation1: [-joint.rotationLimitation2[0], -joint.rotationLimitation2[1], joint.rotationLimitation1[2]],
      rotationLimitation2: [-joint.rotationLimitation1[0], -joint.rotationLimitation1[1], joint.rotationLimitation2[2]],
    })
  }
  // Same "child body is kinematic" correction three.js applies: when a body
  // follows a dynamic body's bone, the joint should treat it as kinematic.
  for (const joint of list) {
    const a = rigidBodies[joint.rigidBodyIndex1]
    const b = rigidBodies[joint.rigidBodyIndex2]
    if (!a || !b) continue
    if (a.type !== 0 && b.type === 2 && a.boneIndex >= 0 && b.boneIndex >= 0) {
      if (bonesData[b.boneIndex] && bonesData[b.boneIndex].parent === a.boneIndex) b.type = 1
    }
  }
  return list
}

/**
 * Vertex morph targets as relative offsets (three.js morphTargetsRelative).
 * Group morphs are baked here because three.js has no cross-morph references.
 */
export function buildMorphTargets(model, vertexCount) {
  const count = model.morphs.length
  const targets = new Array(count)
  for (let i = 0; i < count; i += 1) targets[i] = new Float32Array(vertexCount * 3)

  for (let i = 0; i < count; i += 1) {
    accumulateMorph(model, i, targets[i], 1, 0, new Set())
  }

  const attributes = []
  for (let i = 0; i < count; i += 1) {
    const attribute = new THREE.BufferAttribute(targets[i], 3)
    attribute.name = model.morphs[i].name
    attributes.push(attribute)
  }
  return attributes
}

/** Add one morph's converted vertex deltas (and its group children) to `out`. */
function accumulateMorph(model, index, out, scale, depth, visiting) {
  if (depth > 4 || visiting.has(index)) return
  const morph = model.morphs[index]
  if (!morph) return
  if (morph.type === MORPH_TYPE.VERTEX) {
    for (const element of morph.elements) {
      const base = element.index * 3
      if (base + 2 >= out.length) continue
      out[base] += element.position[0] * scale
      out[base + 1] += element.position[1] * scale
      out[base + 2] -= element.position[2] * scale
    }
    return
  }
  if (morph.type !== MORPH_TYPE.GROUP) return
  visiting.add(index)
  for (const element of morph.elements) {
    accumulateMorph(model, element.index, out, scale * element.ratio, depth + 1, visiting)
  }
  visiting.delete(index)
}

/** Absolute converted position from a PMX vec3 (left space). */
function converted(position) {
  return [position[0], position[1], -position[2]]
}

function initBones(mesh, boneData) {
  const bones = []
  for (let i = 0; i < boneData.length; i += 1) {
    const data = boneData[i]
    const bone = new THREE.Bone()
    bone.name = data.name
    bone.position.fromArray(data.pos)
    bone.quaternion.fromArray(data.rotq)
    bone.scale.fromArray(data.scl)
    bones.push(bone)
  }
  for (let i = 0; i < boneData.length; i += 1) {
    const parent = boneData[i].parent
    if (parent >= 0 && bones[parent]) bones[parent].add(bones[i])
    else mesh.add(bones[i])
  }
  mesh.updateMatrixWorld(true)
  return bones
}

/* ------------------------------------------------------------------------- *
 * SceneKit — morph control + spring simulation
 * ------------------------------------------------------------------------- */

class SceneKit {
  constructor(options) {
    Object.assign(this, options)
    this.morphMode = options.morphMode
    this.morphWeights = new Float32Array(this.model.morphs.length)
    this.materialMorphWeights = new Map()
    this.boneMorphWeights = new Map()
    this.springEnabled = true
    this.springStats = this.springRig.stats
    this._materialBase = this.materials.map(material => ({
      diffuse: material.diffuse ? material.diffuse.clone() : null,
      specular: material.specular ? material.specular.clone() : null,
      opacity: material.opacity,
      shininess: material.shininess,
      emissive: material.emissive ? material.emissive.clone() : null,
      transparent: material.transparent,
      depthWrite: material.depthWrite,
    }))
    this._liteBase = null
    this._liteDeltas = new Map()
    this._liteWeights = new Map()
    this._boneTouch = []
    this._restPose = this.bones.map(bone => ({
      position: bone.position.clone(),
      quaternion: bone.quaternion.clone(),
    }))
    if (this.morphMode === 'lite') {
      this._liteBase = this.geometry.attributes.position.array.slice()
    }
  }

  get morphCount() {
    return this.model.morphs.length
  }

  /** True when a morph can be shown in the viewport at all. */
  canPreview(morphIndex) {
    const morph = this.model.morphs[morphIndex]
    if (!morph) return false
    if (morph.type === MORPH_TYPE.VERTEX || morph.type === MORPH_TYPE.GROUP) return true
    if (morph.type === MORPH_TYPE.MATERIAL) return true
    if (morph.type === MORPH_TYPE.BONE) return true
    return false
  }

  /**
   * Set one morph's weight (0..1).  Material and bone morphs are applied here;
   * vertex morphs go through the influences array (eager) or a position rebuild
   * (lite).
   */
  setMorph(index, weight) {
    const morph = this.model.morphs[index]
    if (!morph) return
    const value = Math.max(0, Math.min(1, Number(weight) || 0))
    this.morphWeights[index] = value

    if (morph.type === MORPH_TYPE.MATERIAL) {
      this._applyMaterialMorph(index, value)
      return
    }
    if (morph.type === MORPH_TYPE.BONE) {
      this._applyBoneMorph(index, value)
      return
    }
    if (morph.type !== MORPH_TYPE.VERTEX && morph.type !== MORPH_TYPE.GROUP) return

    if (this.morphMode === 'eager') {
      if (this.mesh.morphTargetInfluences && this.mesh.morphTargetInfluences.length > index) {
        this.mesh.morphTargetInfluences[index] = value
      }
    } else {
      this._liteWeights.set(index, value)
      this._rebuildLitePositions()
    }
  }

  getMorphWeight(index) {
    return this.morphWeights[index] || 0
  }

  resetMorphs() {
    for (let i = 0; i < this.morphWeights.length; i += 1) {
      if (this.morphWeights[i]) this.setMorph(i, 0)
    }
    if (this.morphMode === 'lite') {
      this._liteWeights.clear()
      this._rebuildLitePositions()
    }
    this._restoreMaterialMorphs()
    this._restoreBoneMorphs()
  }

  /**
   * Rebuild every morph target after the morph list itself changed (add/delete/
   * move).  Only meaningful in eager mode; lite mode renders deltas on demand.
   */
  rebuildMorphTargets() {
    if (this.morphMode !== 'eager') {
      this._liteDeltas.clear()
      this._liteWeights.clear()
      return
    }
    const count = this.geometry.attributes.position.count
    this.geometry.morphAttributes.position = buildMorphTargets(this.model, count)
    this.geometry.morphTargetsRelative = true
    this.mesh.updateMorphTargets()
    this.morphWeights = new Float32Array(this.model.morphs.length)
  }

  /** Recompute one morph target after its elements were edited. */
  refreshMorphTarget(index) {
    if (this.morphMode !== 'eager') {
      this._liteDeltas.clear()
      return
    }
    const targets = this.geometry.morphAttributes.position
    if (!targets || !targets[index]) return
    const array = targets[index].array
    array.fill(0)
    accumulateMorph(this.model, index, array, 1, 0, new Set())
    targets[index].needsUpdate = true
    // Group morphs that reference this one have to be recomputed too.
    for (let i = 0; i < this.model.morphs.length; i += 1) {
      if (i === index) continue
      const morph = this.model.morphs[i]
      if (morph.type !== MORPH_TYPE.GROUP) continue
      if (!morph.elements.some(element => element.index === index)) continue
      if (!targets[i]) continue
      targets[i].array.fill(0)
      accumulateMorph(this.model, i, targets[i].array, 1, 0, new Set())
      targets[i].needsUpdate = true
    }
  }

  /** Internal: apply every active material morph on top of the base values. */
  _applyMaterialMorph(morphIndex, weight) {
    this.materialMorphWeights.set(morphIndex, weight)
    this._refreshMaterials()
  }

  /**
   * Recompute every material from its base values plus the active material
   * morphs.  MMD material morphs are additive (type 1) or multiplicative
   * (type 0); a single morph can target one material or all of them (index -1).
   */
  _refreshMaterials() {
    for (let i = 0; i < this.materials.length; i += 1) {
      const material = this.materials[i]
      const base = this._materialBase[i]
      if (!material || !base) continue
      if (base.diffuse) material.diffuse.copy(base.diffuse)
      if (base.specular) material.specular.copy(base.specular)
      if (base.emissive) material.emissive.copy(base.emissive)
      material.opacity = base.opacity
      material.shininess = base.shininess
      material.transparent = base.transparent
      material.depthWrite = base.depthWrite
    }

    for (const [morphIndex, weight] of this.materialMorphWeights) {
      if (!weight) continue
      const morph = this.model.morphs[morphIndex]
      if (!morph || morph.type !== MORPH_TYPE.MATERIAL) continue
      for (const element of morph.elements) {
        const targets = element.index === -1
          ? this.materials.map((_, index) => index)
          : [element.index]
        for (const index of targets) this._applyMaterialElement(index, element, weight)
      }
    }
    for (const material of this.materials) material.needsUpdate = true
  }

  _applyMaterialElement(index, element, weight) {
    const material = this.materials[index]
    if (!material) return
    const additive = element.type === 1
    const mix = (target, source, channels = 3) => {
      if (!target || !source) return
      const value = (k, current) => (additive
        ? current + source[k] * weight
        : current * (1 + (source[k] - 1) * weight))
      target.r = value(0, target.r)
      target.g = value(1, target.g)
      target.b = value(2, target.b)
      void channels
    }
    mix(material.diffuse, element.diffuse)
    mix(material.specular, element.specular)
    mix(material.emissive, element.ambient)
    const alpha = additive
      ? material.opacity + element.diffuse[3] * weight
      : material.opacity * (1 + (element.diffuse[3] - 1) * weight)
    const shine = additive
      ? material.shininess + element.shininess * weight
      : material.shininess * (1 + (element.shininess - 1) * weight)
    material.opacity = Math.max(0, Math.min(1, alpha))
    material.shininess = Math.max(0, shine)
    material.transparent = this._materialBase[index].transparent || material.opacity < 0.999
    material.depthWrite = this._materialBase[index].depthWrite && material.opacity >= 0.999
  }

  _restoreMaterialMorphs() {
    this.materialMorphWeights.clear()
    for (let i = 0; i < this.materials.length; i += 1) {
      const material = this.materials[i]
      const base = this._materialBase[i]
      if (base.diffuse) material.diffuse.copy(base.diffuse)
      if (base.specular) material.specular.copy(base.specular)
      if (base.emissive) material.emissive.copy(base.emissive)
      material.opacity = base.opacity
      material.shininess = base.shininess
      material.transparent = base.transparent
      material.depthWrite = base.depthWrite
      material.needsUpdate = true
    }
  }

  _applyBoneMorph(morphIndex, weight) {
    if (weight) this.boneMorphWeights.set(morphIndex, weight)
    else this.boneMorphWeights.delete(morphIndex)
    this._restoreBoneMorphs()
    this._applyBoneMorphsNow()
  }

  _restoreBoneMorphs() {
    for (const item of this._boneTouch) {
      item.bone.position.copy(item.position)
      item.bone.quaternion.copy(item.quaternion)
    }
    this._boneTouch.length = 0
  }

  _applyBoneMorphsNow() {
    for (const [morphIndex, weight] of this.boneMorphWeights) {
      if (!weight) continue
      const morph = this.model.morphs[morphIndex]
      if (!morph || morph.type !== MORPH_TYPE.BONE) continue
      for (const element of morph.elements) {
        const bone = this.bones[element.index]
        if (!bone) continue
        this._boneTouch.push({ bone, position: bone.position.clone(), quaternion: bone.quaternion.clone() })
        bone.position.x += element.position[0] * weight
        bone.position.y += element.position[1] * weight
        bone.position.z -= element.position[2] * weight
        const delta = new THREE.Quaternion(-element.rotation[0], -element.rotation[1], element.rotation[2], element.rotation[3])
        bone.quaternion.multiply(delta)
      }
    }
    if (this._boneTouch.length) {
      this.mesh.updateMatrixWorld(true)
    }
  }

  _rebuildLitePositions() {
    const attribute = this.geometry.attributes.position
    const array = attribute.array
    array.set(this._liteBase)
    for (const [morphIndex, weight] of this._liteWeights) {
      if (!weight) continue
      const delta = this._liteDelta(morphIndex)
      if (!delta) continue
      for (let k = 0; k < array.length; k += 1) array[k] += delta[k] * weight
    }
    attribute.needsUpdate = true
    this.geometry.computeBoundingSphere()
  }

  /** Delta for one morph in lite mode, cached (few entries kept). */
  _liteDelta(morphIndex) {
    if (this._liteDeltas.has(morphIndex)) return this._liteDeltas.get(morphIndex)
    const morph = this.model.morphs[morphIndex]
    if (!morph) return null
    const count = this.geometry.attributes.position.count * 3
    const delta = new Float32Array(count)
    if (morph.type === MORPH_TYPE.VERTEX) {
      for (const element of morph.elements) {
        const base = element.index * 3
        if (base + 2 >= count) continue
        delta[base] += element.position[0]
        delta[base + 1] += element.position[1]
        delta[base + 2] -= element.position[2]
      }
    } else if (morph.type === MORPH_TYPE.GROUP) {
      for (const element of morph.elements) {
        const child = this._liteDelta(element.index)
        if (!child) continue
        const ratio = element.ratio
        for (let k = 0; k < count; k += 1) delta[k] += child[k] * ratio
      }
    }
    if (this._liteDeltas.size >= 3) {
      const first = this._liteDeltas.keys().next().value
      this._liteDeltas.delete(first)
    }
    this._liteDeltas.set(morphIndex, delta)
    return delta
  }

  setSpringEnabled(enabled) {
    this.springEnabled = Boolean(enabled)
    if (this.springEnabled) this.springSolver.reset()
  }

  resetSpring() {
    this.springSolver.reset()
  }

  /** Put every bone back to the rest pose (after a VMD clip, before a reload). */
  resetPose() {
    for (let i = 0; i < this.bones.length; i += 1) {
      const rest = this._restPose[i]
      if (!rest) continue
      this.bones[i].position.copy(rest.position)
      this.bones[i].quaternion.copy(rest.quaternion)
    }
    this._restoreBoneMorphs()
    this.mesh.updateMatrixWorld(true)
  }

  /** Re-read rigid bodies / joints after an edit in the studio physics panel. */
  syncPhysicsFromModel() {
    const rigidBodies = buildRigidBodies(this.model)
    const constraints = buildConstraints(this.model, rigidBodies, this.geometry.bones)
    this.geometry.userData.MMD.rigidBodies = rigidBodies
    this.geometry.userData.MMD.constraints = constraints
    this.rebuildSpring()
  }

  rebuildSpring() {
    const meshColliders = buildMeshColliders(this.mesh, this.height)
    this.springRig = buildSpringRig({
      bones: this.geometry.userData.MMD.springBones,
      rigidBodies: this.geometry.userData.MMD.rigidBodies,
      constraints: this.geometry.userData.MMD.constraints,
      meshColliders,
    }, { height: this.height })
    this.springSolver = createSpringSolver(THREE, this.springRig, this.bones)
    this.springStats = this.springRig.stats
  }

  /**
   * Advance the spring simulation.  Call after the bone pose for this frame is
   * final (after an animation mixer / IK step), before rendering.
   */
  update(dt) {
    if (!this.springEnabled) return
    this.mesh.updateMatrixWorld(true)
    this.springSolver.update(Math.min(dt, 0.05))
  }

  dispose() {
    this.geometry.dispose()
    for (const material of this.materials) {
      for (const key of ['map', 'matcap', 'gradientMap', 'alphaMap']) {
        if (material[key]) material[key].dispose?.()
      }
      material.dispose()
    }
    this.springSolver = null
  }
}
