/**
 * Read-only PMD 1.0 support.
 *
 * Vormio's MMD plugin treats PMD as view/inspect-only; so do we. This adapter
 * parses a .pmd with the vendored three.js mmd-parser (MIT) and maps the result
 * into the same model shape `pmx-core.js` produces, so the studio can render it
 * with `buildSceneKit`, list it in the structure/info panels and drag morph
 * sliders — but saving is disabled (PMD has no lossless writer here).
 *
 * Coordinate space: mmd-parser is asked for *left-handed* MMD data (the same
 * space readPmx returns); `pmx-scene.js` does the z→-z / winding conversion.
 */
import { Parser } from '../stage/lib/libs/mmdparser.module.js'
import { BONE_FLAG, MORPH_TYPE } from './pmx-core.js'

const PMD_PANEL = { 1: 1, 2: 2, 3: 3, 4: 4 }

/** True when the buffer starts with the PMD magic. */
export function isPmd(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 4) return false
  const head = new Uint8Array(buffer, 0, 4)
  return head[0] === 0x50 && head[1] === 0x6d && head[2] === 0x64 // "Pmd"
}

/**
 * @param {ArrayBuffer} buffer
 * @returns a PMX-shaped model object with metadata.format = 'pmd'.
 */
export function readPmd(buffer) {
  if (!(buffer instanceof ArrayBuffer)) throw new TypeError('readPmd expects an ArrayBuffer')
  const raw = new Parser().parsePmd(buffer, false)

  const sourceVertices = raw.vertices || []
  const vertexCount = sourceVertices.length
  const position = new Float32Array(vertexCount * 3)
  const normal = new Float32Array(vertexCount * 3)
  const uv = new Float32Array(vertexCount * 2)
  const skinIndices = new Uint16Array(vertexCount * 4)
  const skinWeights = new Float32Array(vertexCount * 4)

  for (let i = 0; i < vertexCount; i += 1) {
    const vertex = sourceVertices[i] || {}
    const p = vertex.position || [0, 0, 0]
    const n = vertex.normal || [0, 0, 0]
    const t = vertex.uv || [0, 0]
    position[i * 3] = p[0]
    position[i * 3 + 1] = p[1]
    position[i * 3 + 2] = p[2]
    normal[i * 3] = n[0]
    normal[i * 3 + 1] = n[1]
    normal[i * 3 + 2] = n[2]
    uv[i * 2] = t[0]
    uv[i * 2 + 1] = t[1]
    const indices = vertex.skinIndices || [0, 0]
    const weights = vertex.skinWeights || [1, 0]
    skinIndices[i * 4] = indices[0] ?? 0
    skinIndices[i * 4 + 1] = indices[1] ?? 0
    skinIndices[i * 4 + 2] = 0
    skinIndices[i * 4 + 3] = 0
    skinWeights[i * 4] = weights[0] ?? 1
    skinWeights[i * 4 + 1] = weights[1] ?? 0
    skinWeights[i * 4 + 2] = 0
    skinWeights[i * 4 + 3] = 0
  }

  const sourceFaces = raw.faces || []
  const triangleCount = sourceFaces.length
  const faceIndex = new Uint32Array(triangleCount * 3)
  for (let i = 0; i < triangleCount; i += 1) {
    const indices = (sourceFaces[i] && sourceFaces[i].indices) || [0, 0, 0]
    faceIndex[i * 3] = indices[0] || 0
    faceIndex[i * 3 + 1] = indices[1] || 0
    faceIndex[i * 3 + 2] = indices[2] || 0
  }

  const textures = []
  const textureByFile = new Map()
  for (const material of raw.materials || []) {
    const file = String(material.fileName || '')
    if (!file || textureByFile.has(file)) continue
    textureByFile.set(file, textures.length)
    textures.push(file)
  }

  const materials = (raw.materials || []).map((material, index) => {
    const file = String(material.fileName || '')
    return {
      name: file ? file.split(/[\\/]/).pop() : `材质${index + 1}`,
      englishName: '',
      diffuse: Array.from(material.diffuse || [1, 1, 1, 1]),
      specular: Array.from(material.specular || [0, 0, 0]),
      shininess: Number(material.shininess) || 0,
      ambient: Array.from(material.ambient || [0, 0, 0]),
      // PMD has no double-sided bit; edgeFlag maps to the MMD outline flag (0x10).
      flag: material.edgeFlag ? 0x10 : 0,
      edgeColor: [0, 0, 0, 1],
      edgeSize: 1,
      textureIndex: file ? textureByFile.get(file) : -1,
      envTextureIndex: -1,
      envFlag: 0,
      // toonIndex 0–9 selects MMD's built-in toon01–10.
      toonFlag: 1,
      toonIndex: Math.min(9, Math.max(0, Number(material.toonIndex) || 0)),
      memo: '',
      faceCount: Number(material.faceCount) || 0,
    }
  })

  const sourceBones = raw.bones || []
  const bones = sourceBones.map((bone, index) => {
    const english = raw.englishBoneNames && raw.englishBoneNames[index]
    const ik = bone.type === 2
    let flag = BONE_FLAG.ROTATABLE | BONE_FLAG.VISIBLE | BONE_FLAG.ENABLED
    if (bone.type === 1) flag |= BONE_FLAG.MOVABLE
    if (ik) flag |= BONE_FLAG.IK
    return {
      name: bone.name || `骨骼${index}`,
      englishName: (english && english.name) || '',
      position: Array.from(bone.position || [0, 0, 0]),
      parentIndex: Number.isInteger(bone.parentIndex) ? bone.parentIndex : -1,
      tailIndex: Number.isInteger(bone.tailIndex) ? bone.tailIndex : -1,
      transformOrder: Number(bone.layer) || 0,
      layer: 0,
      flag,
      ik: null,
      grant: null,
      memo: '',
    }
  })
  for (const ik of raw.iks || []) {
    const target = bones[ik.target]
    if (!target) continue
    target.ik = {
      effector: ik.effector,
      iteration: Number(ik.iteration) || 1,
      maxAngle: Number(ik.maxAngle) || 0,
      links: (ik.links || []).map(link => ({ index: link.index, angleLimitation: 0 })),
    }
  }

  // PMD morph type 1–4 are vertex morphs grouped by the MMD panel; 5–7 are
  // bone/UV/material morphs. Type 0 is the "base" position table, not a slider.
  const morphs = []
  const morphIndexMap = new Map()
  ;(raw.morphs || []).forEach((morph, index) => {
    if (morph.type === 0) return
    let type = MORPH_TYPE.VERTEX
    let panel = PMD_PANEL[morph.type] || 0
    if (morph.type === 5) { type = MORPH_TYPE.BONE; panel = 0 }
    else if (morph.type === 6) { type = MORPH_TYPE.UV; panel = 0 }
    else if (morph.type === 7) { type = MORPH_TYPE.MATERIAL; panel = 0 }
    else if (morph.type > 7) return
    morphIndexMap.set(index, morphs.length)
    const english = raw.englishMorphNames && raw.englishMorphNames[index]
    morphs.push({
      name: morph.name || `形变${index}`,
      englishName: (english && english.name) || '',
      type,
      panel,
      elements: (morph.elements || []).map(element => ({ ...element })),
    })
  })

  const frames = []
  const boneFrameGroups = new Map()
  for (const entry of raw.boneFrames || []) {
    const frameIndex = Number(entry.frameIndex)
    if (!boneFrameGroups.has(frameIndex)) boneFrameGroups.set(frameIndex, [])
    boneFrameGroups.get(frameIndex).push({ target: 0, index: entry.boneIndex })
  }
  for (const frameIndex of [...boneFrameGroups.keys()].sort((a, b) => a - b)) {
    const nameEntry = raw.boneFrameNames && raw.boneFrameNames[frameIndex - 1]
    const englishEntry = raw.englishBoneFrameNames && raw.englishBoneFrameNames[frameIndex - 1]
    frames.push({
      name: String((nameEntry && nameEntry.name) || `骨骼${frameIndex + 1}`).trim(),
      englishName: String((englishEntry && englishEntry.name) || '').trim(),
      type: 0,
      elements: boneFrameGroups.get(frameIndex),
    })
  }
  const morphFrameElements = []
  for (const entry of raw.morphFrames || []) {
    const mapped = morphIndexMap.get(entry.index)
    if (mapped !== undefined) morphFrameElements.push({ target: 1, index: mapped })
  }
  if (morphFrameElements.length) {
    frames.push({ name: '表情', englishName: '', type: 1, elements: morphFrameElements })
  }

  const metadata = {
    format: 'pmd',
    version: '1.0',
    encoding: 'shift-jis',
    additionalUvNum: 0,
    vertexIndexSize: 2,
    textureIndexSize: 0,
    materialIndexSize: 0,
    boneIndexSize: 0,
    morphIndexSize: 0,
    rigidBodyIndexSize: 0,
    modelName: raw.metadata && raw.metadata.modelName ? raw.metadata.modelName : '',
    englishModelName: raw.metadata && raw.metadata.englishModelName ? raw.metadata.englishModelName : '',
    comment: raw.metadata && raw.metadata.comment ? raw.metadata.comment : '',
    englishComment: raw.metadata && raw.metadata.englishComment ? raw.metadata.englishComment : '',
    vertexCount,
    faceCount: triangleCount,
    materialCount: materials.length,
    boneCount: bones.length,
    morphCount: morphs.length,
    frameCount: frames.length,
    textureCount: textures.length,
    // PMD's physics extension exists in the file, but the viewer does not
    // simulate it (Vormio only counts rigid bodies/joints too).
    rigidBodyCount: Number(raw.metadata && raw.metadata.rigidBodyCount) || (raw.rigidBodies ? raw.rigidBodies.length : 0),
    constraintCount: Number(raw.metadata && raw.metadata.constraintCount) || (raw.constraints ? raw.constraints.length : 0),
  }

  const stats = {
    byteLength: buffer.byteLength,
    vertexCount,
    faceCount: triangleCount,
    materialCount: materials.length,
    boneCount: bones.length,
    morphCount: morphs.length,
    rigidBodyCount: metadata.rigidBodyCount,
    constraintCount: metadata.constraintCount,
    textureCount: textures.length,
  }

  return {
    metadata,
    vertices: { count: vertexCount, position, normal, uv, skinIndices, skinWeights },
    faces: { count: triangleCount * 3, index: faceIndex, vertexIndexSize: 2 },
    materials,
    bones,
    morphs,
    frames,
    textures,
    rigidBodies: [],
    constraints: [],
    stats,
  }
}
