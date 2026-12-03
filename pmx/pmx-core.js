/**
 * pmx-core — lossless PMX (Polygon Model eXtended) 2.0 / 2.1 reader and writer.
 *
 * Design goals, in order:
 *
 *   1. Lossless.  readPmx() → writePmx() must reproduce the input file byte for
 *      byte.  Every field of the format is kept, including the ones three.js
 *      drops (SDEF, QDEF, UV/extra-UV morphs, flip/impulse morphs, bone layers,
 *      the raw bytes of the PMX 2.1 soft-body section, unknown trailing data).
 *      A model that is loaded and saved without edits therefore cannot be
 *      damaged by this package.
 *
 *   2. Native coordinates.  The model is kept in MMD's left-handed space, i.e.
 *      exactly as the file stores it.  Rendering converts on the fly (see
 *      pmx-scene.js); saving never has to convert anything back.
 *
 *   3. Compact.  Vertices live in typed arrays (one Float32Array for the whole
 *      model, not one array per vertex), so a 75 MB PMX with 700k vertices
 *      costs ~120 MB instead of ~1.8 GB and parses in about a second.
 *
 * Binary layout follows the format documentation published with the format
 * (PMX 2.0 / 2.1 specification, felixjones gist pmx21.md) plus what MMD's
 * own files do.  No code from other PMX implementations was copied.
 *
 * The module is dependency-free and runs in Node (tools/tests) and in the
 * browser (studio) alike.
 */

export const PMX_MAGIC = 'PMX '

export const TEXT_UTF16 = 0
export const TEXT_UTF8 = 1

/** Vertex skinning kinds, as stored in the file. */
export const DEFORM = Object.freeze({
  BDEF1: 0,
  BDEF2: 1,
  BDEF4: 2,
  SDEF: 3,
  QDEF: 4,
})

export const DEFORM_NAMES = ['BDEF1', 'BDEF2', 'BDEF4', 'SDEF', 'QDEF']

/** Morph kinds.  0..8 exist since PMX 2.0, 9/10 arrive with 2.1. */
export const MORPH_TYPE = Object.freeze({
  GROUP: 0,
  VERTEX: 1,
  BONE: 2,
  UV: 3,
  UV1: 4,
  UV2: 5,
  UV3: 6,
  UV4: 7,
  MATERIAL: 8,
  FLIP: 9,
  IMPULSE: 10,
})

export const MORPH_TYPE_NAMES = [
  'group', 'vertex', 'bone', 'uv', 'uv1', 'uv2', 'uv3', 'uv4', 'material', 'flip', 'impulse',
]

export const MORPH_PANEL_NAMES = [
  '系统', '眉', '目', '口', 'その他',
]

export const RIGID_SHAPE_NAMES = ['球', '盒', '胶囊']
export const RIGID_MODE_NAMES = ['跟随骨骼', '物理', '物理+位置对齐']
export const FACING_NAMES = ['无', '-X', '+X', '-Y', '+Y', '-Z', '+Z']

/** Bone flag bits (PMX 2.0, two bytes). */
export const BONE_FLAG = Object.freeze({
  TAIL_IS_BONE: 0x0001,
  ROTATABLE: 0x0002,
  MOVABLE: 0x0004,
  VISIBLE: 0x0008,
  ENABLED: 0x0010,
  IK: 0x0020,
  LOCAL_AXIS: 0x0080,
  INHERIT_ROTATION: 0x0100,
  INHERIT_TRANSLATION: 0x0200,
  FIXED_AXIS: 0x0400,
  LOCAL_COORDINATE: 0x0800,
  PHYSICS_AFTER: 0x1000,
  EXTERNAL_PARENT: 0x2000,
})

const FOUR_KINDS = new Set([DEFORM.BDEF4, DEFORM.QDEF])

class ByteReader {
  constructor(buffer) {
    if (!(buffer instanceof ArrayBuffer)) {
      throw new TypeError('readPmx expects an ArrayBuffer')
    }
    this.buffer = buffer
    this.bytes = new Uint8Array(buffer)
    this.view = new DataView(buffer)
    this.offset = 0
    this.length = buffer.byteLength
  }

  get remaining() {
    return this.length - this.offset
  }

  need(count, what) {
    if (this.offset + count > this.length) {
      throw new Error(
        `PMX 在 ${this.offset} 处意外结束（需要 ${count} 字节读 ${what || '数据'}，只剩 ${this.remaining}）`,
      )
    }
  }

  u8(what) {
    this.need(1, what)
    return this.bytes[this.offset++]
  }

  i8(what) {
    this.need(1, what)
    const value = this.view.getInt8(this.offset)
    this.offset += 1
    return value
  }

  u16(what) {
    this.need(2, what)
    const value = this.view.getUint16(this.offset, true)
    this.offset += 2
    return value
  }

  i16(what) {
    this.need(2, what)
    const value = this.view.getInt16(this.offset, true)
    this.offset += 2
    return value
  }

  u32(what) {
    this.need(4, what)
    const value = this.view.getUint32(this.offset, true)
    this.offset += 4
    return value
  }

  i32(what) {
    this.need(4, what)
    const value = this.view.getInt32(this.offset, true)
    this.offset += 4
    return value
  }

  f32(what) {
    this.need(4, what)
    const value = this.view.getFloat32(this.offset, true)
    this.offset += 4
    return value
  }

  f32v(count, what) {
    const array = new Float32Array(count)
    for (let i = 0; i < count; i += 1) array[i] = this.f32(what)
    return array
  }

  /** PMX "index": unsigned for vertex references, signed everywhere else. */
  index(size, signed, what) {
    if (size === 1) return signed ? this.i8(what) : this.u8(what)
    if (size === 2) return signed ? this.i16(what) : this.u16(what)
    if (size === 4) return signed ? this.i32(what) : this.u32(what)
    throw new Error(`PMX 索引宽度不合法：${size}（${what || ''}）`)
  }

  text(decoder, what) {
    const byteLength = this.i32(what + ' 长度')
    if (byteLength < 0) throw new Error(`PMX 文本长度为负（${what}）`)
    this.need(byteLength, what)
    const raw = this.bytes.subarray(this.offset, this.offset + byteLength)
    this.offset += byteLength
    return decoder.decode(raw)
  }

  rawTail() {
    const tail = this.bytes.slice(this.offset)
    this.offset = this.length
    return tail
  }
}

class ByteWriter {
  constructor(capacity = 1 << 20) {
    this.buffer = new ArrayBuffer(Math.max(1024, capacity))
    this.bytes = new Uint8Array(this.buffer)
    this.view = new DataView(this.buffer)
    this.offset = 0
  }

  grow(need) {
    if (this.offset + need <= this.buffer.byteLength) return
    let capacity = this.buffer.byteLength
    while (capacity < this.offset + need) capacity = Math.ceil(capacity * 1.5) + 4096
    const buffer = new ArrayBuffer(capacity)
    new Uint8Array(buffer).set(this.bytes.subarray(0, this.offset))
    this.buffer = buffer
    this.bytes = new Uint8Array(buffer)
    this.view = new DataView(buffer)
  }

  u8(value) {
    this.grow(1)
    this.view.setUint8(this.offset, value & 0xff)
    this.offset += 1
  }

  i8(value) {
    this.grow(1)
    this.view.setInt8(this.offset, value)
    this.offset += 1
  }

  u16(value) {
    this.grow(2)
    this.view.setUint16(this.offset, value & 0xffff, true)
    this.offset += 2
  }

  i16(value) {
    this.grow(2)
    this.view.setInt16(this.offset, value, true)
    this.offset += 2
  }

  u32(value) {
    this.grow(4)
    this.view.setUint32(this.offset, value >>> 0, true)
    this.offset += 4
  }

  i32(value) {
    this.grow(4)
    this.view.setInt32(this.offset, value | 0, true)
    this.offset += 4
  }

  f32(value) {
    this.grow(4)
    this.view.setFloat32(this.offset, value, true)
    this.offset += 4
  }

  f32v(array, start = 0, count = array.length - start) {
    this.grow(count * 4)
    for (let i = 0; i < count; i += 1) {
      this.view.setFloat32(this.offset, array[start + i], true)
      this.offset += 4
    }
  }

  index(size, value, signed) {
    if (size === 1) return signed ? this.i8(value) : this.u8(value)
    if (size === 2) return signed ? this.i16(value) : this.u16(value)
    if (size === 4) return signed ? this.i32(value) : this.u32(value)
    throw new Error(`PMX 索引宽度不合法：${size}`)
  }

  text(value, encoding) {
    const bytes = encodeText(String(value == null ? '' : value), encoding)
    this.i32(bytes.byteLength)
    this.grow(bytes.byteLength)
    this.bytes.set(bytes, this.offset)
    this.offset += bytes.byteLength
  }

  finish() {
    return this.buffer.slice(0, this.offset)
  }
}

export function encodeText(value, encoding) {
  if (encoding === TEXT_UTF8) return new TextEncoder().encode(value)
  const out = new Uint8Array(value.length * 2)
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    out[i * 2] = code & 0xff
    out[i * 2 + 1] = code >> 8
  }
  return out
}

function decodeText(encoding) {
  return new TextDecoder(encoding === TEXT_UTF8 ? 'utf-8' : 'utf-16le')
}

/**
 * Read a PMX file.
 *
 * @param {ArrayBuffer} buffer
 * @returns {object} model
 */
export function readPmx(buffer) {
  const reader = new ByteReader(buffer)
  const started = now()

  const magic = String.fromCharCode(reader.u8(), reader.u8(), reader.u8(), reader.u8())
  if (magic !== PMX_MAGIC) {
    throw new Error(`不是 PMX 文件（开头是 “${magic}”，应为 “PMX ”）`)
  }

  const version = Math.round(reader.f32() * 100) / 100
  if (version !== 2 && version !== 2.1) {
    throw new Error(`不支持的 PMX 版本 ${version}（只支持 2.0 / 2.1）`)
  }

  const globalsCount = reader.u8()
  const globals = new Uint8Array(globalsCount)
  for (let i = 0; i < globalsCount; i += 1) globals[i] = reader.u8()

  const metadata = {
    format: 'pmx',
    version,
    globalsCount,
    globals,
    encoding: globals[0],
    additionalUvNum: globals[1],
    vertexIndexSize: globals[2],
    textureIndexSize: globals[3],
    materialIndexSize: globals[4],
    boneIndexSize: globals[5],
    morphIndexSize: globals[6],
    rigidBodyIndexSize: globals[7],
  }
  for (const key of ['vertexIndexSize', 'textureIndexSize', 'materialIndexSize', 'boneIndexSize', 'morphIndexSize', 'rigidBodyIndexSize']) {
    const size = metadata[key]
    if (size !== 1 && size !== 2 && size !== 4) {
      throw new Error(`PMX 头部 ${key}=${size} 不合法（只能是 1/2/4）`)
    }
  }

  const decoder = decodeText(metadata.encoding)
  metadata.modelName = reader.text(decoder, '模型名')
  metadata.englishModelName = reader.text(decoder, '英文模型名')
  metadata.comment = reader.text(decoder, '注释')
  metadata.englishComment = reader.text(decoder, '英文注释')

  const vertices = readVertices(reader, metadata)
  const faces = readFaces(reader, metadata)
  const textures = readTexts(reader, decoder, metadata, 'textureCount', '贴图路径')
  const materials = readMaterials(reader, metadata, decoder)
  const bones = readBones(reader, metadata, decoder)
  const morphs = readMorphs(reader, metadata, decoder)
  const frames = readFrames(reader, metadata, decoder)
  const rigidBodies = readRigidBodies(reader, metadata, decoder)
  const constraints = readConstraints(reader, metadata, decoder)

  let softBodyRaw = null
  let trailing = null
  if (version >= 2.1 && reader.remaining >= 4) {
    const softStart = reader.offset
    const softCount = reader.u32('柔体数量')
    if (softCount > 0) {
      // The soft-body section is PMX 2.1 only and rare in MMD content; it is
      // kept verbatim so an unrelated edit can never corrupt it.
      reader.offset = softStart
      softBodyRaw = reader.rawTail()
    }
  }
  if (reader.remaining > 0 && softBodyRaw === null) {
    trailing = reader.rawTail()
  }

  const model = {
    metadata,
    vertices,
    faces,
    textures,
    materials,
    bones,
    morphs,
    frames,
    rigidBodies,
    constraints,
    softBodyRaw,
    trailing,
    stats: {
      byteLength: buffer.byteLength,
      readMs: round(now() - started),
      vertexCount: vertices.count,
      faceCount: faces.count / 3,
      materialCount: materials.length,
      textureCount: textures.length,
      boneCount: bones.length,
      morphCount: morphs.length,
      frameCount: frames.length,
      rigidBodyCount: rigidBodies.length,
      constraintCount: constraints.length,
    },
  }
  return model
}

function readVertices(reader, metadata) {
  const count = reader.u32('顶点数')
  if (count > 64 * 1024 * 1024) throw new Error(`顶点数 ${count} 明显不对，文件可能损坏`)

  const position = new Float32Array(count * 3)
  const normal = new Float32Array(count * 3)
  const uv = new Float32Array(count * 2)
  const additionalUvNum = metadata.additionalUvNum
  const additionalUv = additionalUvNum > 0 ? new Float32Array(count * 4 * additionalUvNum) : null
  const deformTypes = new Uint8Array(count)
  const skinIndices = new Int32Array(count * 4)
  const skinWeights = new Float32Array(count * 4)
  const edgeRatio = new Float32Array(count)

  let sdef = null
  const boneIndexSize = metadata.boneIndexSize
  const vertexIndexSize = metadata.vertexIndexSize

  for (let i = 0; i < count; i += 1) {
    position[i * 3] = reader.f32('顶点位置')
    position[i * 3 + 1] = reader.f32('顶点位置')
    position[i * 3 + 2] = reader.f32('顶点位置')
    normal[i * 3] = reader.f32('法线')
    normal[i * 3 + 1] = reader.f32('法线')
    normal[i * 3 + 2] = reader.f32('法线')
    uv[i * 2] = reader.f32('UV')
    uv[i * 2 + 1] = reader.f32('UV')

    if (additionalUvNum > 0) {
      const base = i * 4 * additionalUvNum
      for (let k = 0; k < additionalUvNum * 4; k += 1) {
        additionalUv[base + k] = reader.f32('附加 UV')
      }
    }

    const type = reader.u8('顶点权重类型')
    if (type > DEFORM.QDEF) {
      throw new Error(`第 ${i} 个顶点的权重类型 ${type} 不受支持（0..4）`)
    }
    deformTypes[i] = type

    const base = i * 4
    if (type === DEFORM.BDEF1) {
      skinIndices[base] = reader.index(boneIndexSize, true, '骨骼索引')
      skinWeights[base] = 1
    } else if (type === DEFORM.BDEF2 || type === DEFORM.SDEF) {
      skinIndices[base] = reader.index(boneIndexSize, true, '骨骼索引')
      skinIndices[base + 1] = reader.index(boneIndexSize, true, '骨骼索引')
      const weight = reader.f32('权重')
      skinWeights[base] = weight
      skinWeights[base + 1] = 1 - weight
      if (type === DEFORM.SDEF) {
        if (!sdef) {
          sdef = {
            c: new Float32Array(count * 3),
            r0: new Float32Array(count * 3),
            r1: new Float32Array(count * 3),
          }
        }
        sdef.c[i * 3] = reader.f32('SDEF C')
        sdef.c[i * 3 + 1] = reader.f32('SDEF C')
        sdef.c[i * 3 + 2] = reader.f32('SDEF C')
        sdef.r0[i * 3] = reader.f32('SDEF R0')
        sdef.r0[i * 3 + 1] = reader.f32('SDEF R0')
        sdef.r0[i * 3 + 2] = reader.f32('SDEF R0')
        sdef.r1[i * 3] = reader.f32('SDEF R1')
        sdef.r1[i * 3 + 1] = reader.f32('SDEF R1')
        sdef.r1[i * 3 + 2] = reader.f32('SDEF R1')
      }
    } else if (FOUR_KINDS.has(type)) {
      for (let k = 0; k < 4; k += 1) skinIndices[base + k] = reader.index(boneIndexSize, true, '骨骼索引')
      for (let k = 0; k < 4; k += 1) skinWeights[base + k] = reader.f32('权重')
    }

    edgeRatio[i] = reader.f32('边缘缩放')
  }

  return {
    count,
    position,
    normal,
    uv,
    additionalUv,
    additionalUvNum,
    deformTypes,
    skinIndices,
    skinWeights,
    sdef,
    edgeRatio,
    vertexIndexSize,
  }
}

function readFaces(reader, metadata) {
  const count = reader.u32('面索引数量')
  if (count % 3 !== 0) throw new Error(`面索引数量 ${count} 不是 3 的倍数`)
  const index = new Uint32Array(count)
  const size = metadata.vertexIndexSize
  for (let i = 0; i < count; i += 1) index[i] = reader.index(size, false, '面索引')
  return { count, index, vertexIndexSize: size }
}

function readTexts(reader, decoder, metadata, countKey, what) {
  const count = reader.u32(what + '数量')
  metadata[countKey] = count
  const list = new Array(count)
  for (let i = 0; i < count; i += 1) list[i] = reader.text(decoder, what)
  return list
}

function readMaterials(reader, metadata, decoder) {
  const count = reader.u32('材质数量')
  metadata.materialCount = count
  const list = new Array(count)
  for (let i = 0; i < count; i += 1) {
    const material = {
      name: reader.text(decoder, '材质名'),
      englishName: reader.text(decoder, '英文材质名'),
      diffuse: reader.f32v(4, '漫反射'),
      specular: reader.f32v(3, '高光'),
      shininess: reader.f32('光泽度'),
      ambient: reader.f32v(3, '环境色'),
      flag: reader.u8('材质标志'),
      edgeColor: reader.f32v(4, '边缘颜色'),
      edgeSize: reader.f32('边缘大小'),
      textureIndex: reader.index(metadata.textureIndexSize, true, '贴图索引'),
      envTextureIndex: reader.index(metadata.textureIndexSize, true, '环境贴图索引'),
      envFlag: reader.u8('环境混合模式'),
      toonFlag: reader.u8('Toon 类型'),
      toonIndex: null,
      memo: '',
      faceCount: 0,
    }
    if (material.toonFlag === 0) {
      material.toonIndex = reader.index(metadata.textureIndexSize, true, 'Toon 贴图索引')
    } else if (material.toonFlag === 1) {
      material.toonIndex = reader.i8('Toon 内置索引')
    } else {
      throw new Error(`第 ${i} 个材质的 Toon 类型 ${material.toonFlag} 不合法`)
    }
    material.memo = reader.text(decoder, '材质备注')
    material.faceCount = reader.u32('材质面数') / 3
    if (!Number.isInteger(material.faceCount)) {
      throw new Error(`第 ${i} 个材质的面数不是 3 的倍数`)
    }
    list[i] = material
  }
  return list
}

function readBones(reader, metadata, decoder) {
  const count = reader.u32('骨骼数量')
  metadata.boneCount = count
  const size = metadata.boneIndexSize
  const list = new Array(count)
  for (let i = 0; i < count; i += 1) {
    const bone = {
      name: reader.text(decoder, '骨骼名'),
      englishName: reader.text(decoder, '英文骨骼名'),
      position: reader.f32v(3, '骨骼位置'),
      parentIndex: reader.index(size, true, '父骨骼'),
      layer: reader.i32('变形阶层'),
      flag: reader.u16('骨骼标志'),
      tailIsBone: false,
      connectIndex: -1,
      offsetPosition: null,
      grant: null,
      fixedAxis: null,
      localXVector: null,
      localZVector: null,
      externalParentIndex: -1,
      ik: null,
    }

    const flag = bone.flag
    if (flag & BONE_FLAG.TAIL_IS_BONE) {
      bone.tailIsBone = true
      bone.connectIndex = reader.index(size, true, '尾巴骨骼')
    } else {
      bone.offsetPosition = reader.f32v(3, '尾巴偏移')
    }

    if (flag & (BONE_FLAG.INHERIT_ROTATION | BONE_FLAG.INHERIT_TRANSLATION)) {
      bone.grant = {
        parentIndex: reader.index(size, true, '继承父骨骼'),
        ratio: reader.f32('继承比率'),
        isLocal: (flag & BONE_FLAG.LOCAL_AXIS) !== 0,
        affectRotation: (flag & BONE_FLAG.INHERIT_ROTATION) !== 0,
        affectPosition: (flag & BONE_FLAG.INHERIT_TRANSLATION) !== 0,
      }
    }

    if (flag & BONE_FLAG.FIXED_AXIS) {
      bone.fixedAxis = reader.f32v(3, '固定轴')
    }

    if (flag & BONE_FLAG.LOCAL_COORDINATE) {
      bone.localXVector = reader.f32v(3, 'X 轴')
      bone.localZVector = reader.f32v(3, 'Z 轴')
    }

    if (flag & BONE_FLAG.EXTERNAL_PARENT) {
      bone.externalParentIndex = reader.index(size, true, '外部父骨骼')
    }

    if (flag & BONE_FLAG.IK) {
      const ik = {
        effector: reader.index(size, true, 'IK 目标'),
        iteration: reader.u32('IK 迭代次数'),
        maxAngle: reader.f32('IK 角度限制'),
        links: [],
      }
      const linkCount = reader.u32('IK 链数量')
      for (let j = 0; j < linkCount; j += 1) {
        const link = {
          index: reader.index(size, true, 'IK 链骨骼'),
          angleLimitation: reader.u8('IK 角度限制开关'),
          lowerLimitationAngle: null,
          upperLimitationAngle: null,
        }
        if (link.angleLimitation === 1) {
          link.lowerLimitationAngle = reader.f32v(3, 'IK 下限')
          link.upperLimitationAngle = reader.f32v(3, 'IK 上限')
        }
        ik.links.push(link)
      }
      bone.ik = ik
    }

    list[i] = bone
  }
  return list
}

function readMorphs(reader, metadata, decoder) {
  const count = reader.u32('Morph 数量')
  metadata.morphCount = count
  const morphSize = metadata.morphIndexSize
  const boneSize = metadata.boneIndexSize
  const vertexSize = metadata.vertexIndexSize
  const materialSize = metadata.materialIndexSize
  const rigidSize = metadata.rigidBodyIndexSize
  const list = new Array(count)

  for (let i = 0; i < count; i += 1) {
    const morph = {
      name: reader.text(decoder, 'Morph 名'),
      englishName: reader.text(decoder, '英文 Morph 名'),
      panel: reader.u8('Morph 面板'),
      type: reader.u8('Morph 类型'),
      elements: [],
    }
    const elementCount = reader.u32('Morph 元素数量')
    const type = morph.type
    for (let j = 0; j < elementCount; j += 1) {
      if (type === MORPH_TYPE.GROUP || type === MORPH_TYPE.FLIP) {
        morph.elements.push({
          index: reader.index(morphSize, true, '组 Morph 索引'),
          ratio: reader.f32('权重'),
        })
      } else if (type === MORPH_TYPE.VERTEX) {
        morph.elements.push({
          index: reader.index(vertexSize, false, '顶点索引'),
          position: reader.f32v(3, '位移'),
        })
      } else if (type === MORPH_TYPE.BONE) {
        morph.elements.push({
          index: reader.index(boneSize, true, '骨骼索引'),
          position: reader.f32v(3, '位移'),
          rotation: reader.f32v(4, '旋转'),
        })
      } else if (type === MORPH_TYPE.UV || (type >= MORPH_TYPE.UV1 && type <= MORPH_TYPE.UV4)) {
        morph.elements.push({
          index: reader.index(vertexSize, false, '顶点索引'),
          uv: reader.f32v(4, 'UV 位移'),
        })
      } else if (type === MORPH_TYPE.MATERIAL) {
        morph.elements.push({
          index: reader.index(materialSize, true, '材质索引'),
          type: reader.u8('材质 Morph 类型'),
          diffuse: reader.f32v(4, '漫反射'),
          specular: reader.f32v(3, '高光'),
          shininess: reader.f32('光泽度'),
          ambient: reader.f32v(3, '环境色'),
          edgeColor: reader.f32v(4, '边缘颜色'),
          edgeSize: reader.f32('边缘大小'),
          textureTint: reader.f32v(4, '贴图颜色'),
          sphereTint: reader.f32v(4, '环境贴图颜色'),
          toonTint: reader.f32v(4, 'Toon 颜色'),
        })
      } else if (type === MORPH_TYPE.IMPULSE) {
        morph.elements.push({
          index: reader.index(rigidSize, true, '刚体索引'),
          localFlag: reader.u8('局部标志'),
          speed: reader.f32v(3, '速度'),
          torque: reader.f32v(3, '扭矩'),
        })
      } else {
        throw new Error(`第 ${i} 个 Morph 的类型 ${type} 不受支持`)
      }
    }
    list[i] = morph
  }
  return list
}

function readFrames(reader, metadata, decoder) {
  const count = reader.u32('展示枠数量')
  metadata.frameCount = count
  const list = new Array(count)
  for (let i = 0; i < count; i += 1) {
    const frame = {
      name: reader.text(decoder, '展示枠名'),
      englishName: reader.text(decoder, '英文展示枠名'),
      type: reader.u8('展示枠类型'),
      elements: [],
    }
    const elementCount = reader.u32('展示枠元素数量')
    for (let j = 0; j < elementCount; j += 1) {
      const target = reader.u8('展示枠元素类型')
      const index = target === 0
        ? reader.index(metadata.boneIndexSize, true, '展示枠骨骼')
        : reader.index(metadata.morphIndexSize, true, '展示枠 Morph')
      frame.elements.push({ target, index })
    }
    list[i] = frame
  }
  return list
}

function readRigidBodies(reader, metadata, decoder) {
  const count = reader.u32('刚体数量')
  metadata.rigidBodyCount = count
  const list = new Array(count)
  const size = metadata.boneIndexSize
  for (let i = 0; i < count; i += 1) {
    list[i] = {
      name: reader.text(decoder, '刚体名'),
      englishName: reader.text(decoder, '英文刚体名'),
      boneIndex: reader.index(size, true, '刚体骨骼'),
      groupIndex: reader.u8('刚体组'),
      groupTarget: reader.u16('刚体碰撞遮罩'),
      shapeType: reader.u8('形状'),
      width: reader.f32('宽'),
      height: reader.f32('高'),
      depth: reader.f32('深'),
      position: reader.f32v(3, '位置'),
      rotation: reader.f32v(3, '旋转'),
      weight: reader.f32('质量'),
      positionDamping: reader.f32('移动衰减'),
      rotationDamping: reader.f32('旋转衰减'),
      restitution: reader.f32('反弹力'),
      friction: reader.f32('摩擦力'),
      type: reader.u8('物理模式'),
    }
  }
  return list
}

function readConstraints(reader, metadata, decoder) {
  const count = reader.u32('关节数量')
  const list = new Array(count)
  const size = metadata.rigidBodyIndexSize
  for (let i = 0; i < count; i += 1) {
    list[i] = {
      name: reader.text(decoder, '关节名'),
      englishName: reader.text(decoder, '英文关节名'),
      type: reader.u8('关节类型'),
      rigidBodyIndex1: reader.index(size, true, '刚体 1'),
      rigidBodyIndex2: reader.index(size, true, '刚体 2'),
      position: reader.f32v(3, '位置'),
      rotation: reader.f32v(3, '旋转'),
      translationLimitation1: reader.f32v(3, '移动下限'),
      translationLimitation2: reader.f32v(3, '移动上限'),
      rotationLimitation1: reader.f32v(3, '旋转下限'),
      rotationLimitation2: reader.f32v(3, '旋转上限'),
      springPosition: reader.f32v(3, '弹簧移动'),
      springRotation: reader.f32v(3, '弹簧旋转'),
    }
  }
  return list
}

function round(value) {
  return Math.round(value * 100) / 100
}

function now() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
}

/* ------------------------------------------------------------------------- *
 * Writer
 * ------------------------------------------------------------------------- */

/**
 * Serialize a model back to PMX bytes.
 *
 * The writer follows the exact field order of the specification, so a model
 * that was read and not modified produces the original bytes again.  Unparsed
 * sections (PMX 2.1 soft bodies, unknown trailing data) are written verbatim.
 *
 * @param {object} model
 * @returns {ArrayBuffer}
 */
export function writePmx(model) {
  const meta = model.metadata
  const encoding = meta.encoding
  const writer = new ByteWriter(Math.max(1 << 16, (model.stats && model.stats.byteLength) || 1 << 20))

  writer.bytes.set(encodeText(PMX_MAGIC, TEXT_UTF8), 0)
  writer.offset = 4
  writer.f32(meta.version)

  // Globals: header byte order is fixed by the format, but a file may carry
  // more globals than PMX 2.0's eight; keep the raw array and patch the ones we
  // understand in case an index width was upgraded during editing.
  const globals = new Uint8Array(meta.globalsCount)
  if (meta.globals) globals.set(meta.globals.subarray(0, Math.min(meta.globalsCount, meta.globals.length)))
  globals[0] = meta.encoding
  globals[1] = meta.additionalUvNum
  globals[2] = meta.vertexIndexSize
  globals[3] = meta.textureIndexSize
  globals[4] = meta.materialIndexSize
  globals[5] = meta.boneIndexSize
  globals[6] = meta.morphIndexSize
  globals[7] = meta.rigidBodyIndexSize
  writer.u8(meta.globalsCount)
  for (let i = 0; i < meta.globalsCount; i += 1) writer.u8(globals[i])

  writer.text(meta.modelName, encoding)
  writer.text(meta.englishModelName, encoding)
  writer.text(meta.comment, encoding)
  writer.text(meta.englishComment, encoding)

  writeVertices(writer, model.vertices, meta)
  writeFaces(writer, model.faces, meta)
  writeTexts(writer, model.textures, encoding)
  writeMaterials(writer, model.materials, meta, encoding)
  writeBones(writer, model.bones, meta, encoding)
  writeMorphs(writer, model.morphs, meta, encoding)
  writeFrames(writer, model.frames, meta, encoding)
  writeRigidBodies(writer, model.rigidBodies, meta, encoding)
  writeConstraints(writer, model.constraints, meta, encoding)

  if (model.softBodyRaw && model.softBodyRaw.byteLength) {
    writer.grow(model.softBodyRaw.byteLength)
    writer.bytes.set(model.softBodyRaw, writer.offset)
    writer.offset += model.softBodyRaw.byteLength
  } else if (meta.version >= 2.1) {
    writer.u32(0)
  }

  if (model.trailing && model.trailing.byteLength) {
    writer.grow(model.trailing.byteLength)
    writer.bytes.set(model.trailing, writer.offset)
    writer.offset += model.trailing.byteLength
  }

  return writer.finish()
}

function writeVertices(writer, vertices, meta) {
  const count = vertices.count
  writer.u32(count)
  const boneSize = meta.boneIndexSize
  for (let i = 0; i < count; i += 1) {
    writer.grow(60 + vertices.additionalUvNum * 16 + boneSize * 2)
    writer.f32(vertices.position[i * 3])
    writer.f32(vertices.position[i * 3 + 1])
    writer.f32(vertices.position[i * 3 + 2])
    writer.f32(vertices.normal[i * 3])
    writer.f32(vertices.normal[i * 3 + 1])
    writer.f32(vertices.normal[i * 3 + 2])
    writer.f32(vertices.uv[i * 2])
    writer.f32(vertices.uv[i * 2 + 1])
    if (vertices.additionalUvNum > 0 && vertices.additionalUv) {
      const base = i * 4 * vertices.additionalUvNum
      writer.f32v(vertices.additionalUv, base, 4 * vertices.additionalUvNum)
    }
    const type = vertices.deformTypes[i]
    writer.u8(type)
    const base = i * 4
    if (type === DEFORM.BDEF1) {
      writer.index(boneSize, vertices.skinIndices[base], true)
    } else if (type === DEFORM.BDEF2 || type === DEFORM.SDEF) {
      writer.index(boneSize, vertices.skinIndices[base], true)
      writer.index(boneSize, vertices.skinIndices[base + 1], true)
      writer.f32(vertices.skinWeights[base])
      if (type === DEFORM.SDEF) {
        const sdef = vertices.sdef
        writer.f32v(sdef.c, i * 3, 3)
        writer.f32v(sdef.r0, i * 3, 3)
        writer.f32v(sdef.r1, i * 3, 3)
      }
    } else {
      for (let k = 0; k < 4; k += 1) writer.index(boneSize, vertices.skinIndices[base + k], true)
      for (let k = 0; k < 4; k += 1) writer.f32(vertices.skinWeights[base + k])
    }
    writer.f32(vertices.edgeRatio[i])
  }
}

function writeFaces(writer, faces, meta) {
  writer.u32(faces.count)
  const size = meta.vertexIndexSize
  for (let i = 0; i < faces.count; i += 1) writer.index(size, faces.index[i], false)
}

function writeTexts(writer, texts, encoding) {
  writer.u32(texts.length)
  for (const text of texts) writer.text(text, encoding)
}

function writeMaterials(writer, materials, meta, encoding) {
  writer.u32(materials.length)
  for (const material of materials) {
    writer.text(material.name, encoding)
    writer.text(material.englishName, encoding)
    writer.f32v(material.diffuse)
    writer.f32v(material.specular)
    writer.f32(material.shininess)
    writer.f32v(material.ambient)
    writer.u8(material.flag)
    writer.f32v(material.edgeColor)
    writer.f32(material.edgeSize)
    writer.index(meta.textureIndexSize, material.textureIndex, true)
    writer.index(meta.textureIndexSize, material.envTextureIndex, true)
    writer.u8(material.envFlag)
    writer.u8(material.toonFlag)
    if (material.toonFlag === 0) {
      writer.index(meta.textureIndexSize, material.toonIndex, true)
    } else {
      writer.i8(material.toonIndex)
    }
    writer.text(material.memo, encoding)
    writer.u32(Math.round(material.faceCount * 3))
  }
}

function writeBones(writer, bones, meta, encoding) {
  writer.u32(bones.length)
  const size = meta.boneIndexSize
  for (const bone of bones) {
    writer.text(bone.name, encoding)
    writer.text(bone.englishName, encoding)
    writer.f32v(bone.position)
    writer.index(size, bone.parentIndex, true)
    writer.i32(bone.layer)
    writer.u16(bone.flag)
    if (bone.flag & BONE_FLAG.TAIL_IS_BONE) {
      writer.index(size, bone.connectIndex, true)
    } else {
      writer.f32v(bone.offsetPosition || [0, 0, 0])
    }
    if (bone.flag & (BONE_FLAG.INHERIT_ROTATION | BONE_FLAG.INHERIT_TRANSLATION)) {
      const grant = bone.grant || { parentIndex: -1, ratio: 1 }
      writer.index(size, grant.parentIndex, true)
      writer.f32(grant.ratio)
    }
    if (bone.flag & BONE_FLAG.FIXED_AXIS) {
      writer.f32v(bone.fixedAxis || [0, 0, 0])
    }
    if (bone.flag & BONE_FLAG.LOCAL_COORDINATE) {
      writer.f32v(bone.localXVector || [1, 0, 0])
      writer.f32v(bone.localZVector || [0, 0, 1])
    }
    if (bone.flag & BONE_FLAG.EXTERNAL_PARENT) {
      writer.index(size, bone.externalParentIndex, true)
    }
    if (bone.flag & BONE_FLAG.IK) {
      const ik = bone.ik
      writer.index(size, ik.effector, true)
      writer.u32(ik.iteration)
      writer.f32(ik.maxAngle)
      writer.u32(ik.links.length)
      for (const link of ik.links) {
        writer.index(size, link.index, true)
        writer.u8(link.angleLimitation)
        if (link.angleLimitation === 1) {
          writer.f32v(link.lowerLimitationAngle)
          writer.f32v(link.upperLimitationAngle)
        }
      }
    }
  }
}

function writeMorphs(writer, morphs, meta, encoding) {
  writer.u32(morphs.length)
  const morphSize = meta.morphIndexSize
  const boneSize = meta.boneIndexSize
  const vertexSize = meta.vertexIndexSize
  const materialSize = meta.materialIndexSize
  const rigidSize = meta.rigidBodyIndexSize
  for (const morph of morphs) {
    writer.text(morph.name, encoding)
    writer.text(morph.englishName, encoding)
    writer.u8(morph.panel)
    writer.u8(morph.type)
    writer.u32(morph.elements.length)
    const type = morph.type
    for (const element of morph.elements) {
      if (type === MORPH_TYPE.GROUP || type === MORPH_TYPE.FLIP) {
        writer.index(morphSize, element.index, true)
        writer.f32(element.ratio)
      } else if (type === MORPH_TYPE.VERTEX) {
        writer.index(vertexSize, element.index, false)
        writer.f32v(element.position)
      } else if (type === MORPH_TYPE.BONE) {
        writer.index(boneSize, element.index, true)
        writer.f32v(element.position)
        writer.f32v(element.rotation)
      } else if (type === MORPH_TYPE.UV || (type >= MORPH_TYPE.UV1 && type <= MORPH_TYPE.UV4)) {
        writer.index(vertexSize, element.index, false)
        writer.f32v(element.uv)
      } else if (type === MORPH_TYPE.MATERIAL) {
        writer.index(materialSize, element.index, true)
        writer.u8(element.type)
        writer.f32v(element.diffuse)
        writer.f32v(element.specular)
        writer.f32(element.shininess)
        writer.f32v(element.ambient)
        writer.f32v(element.edgeColor)
        writer.f32(element.edgeSize)
        writer.f32v(element.textureTint)
        writer.f32v(element.sphereTint)
        writer.f32v(element.toonTint)
      } else if (type === MORPH_TYPE.IMPULSE) {
        writer.index(rigidSize, element.index, true)
        writer.u8(element.localFlag)
        writer.f32v(element.speed)
        writer.f32v(element.torque)
      } else {
        throw new Error(`写 Morph 时遇到未知类型 ${type}`)
      }
    }
  }
}

function writeFrames(writer, frames, meta, encoding) {
  writer.u32(frames.length)
  for (const frame of frames) {
    writer.text(frame.name, encoding)
    writer.text(frame.englishName, encoding)
    writer.u8(frame.type)
    writer.u32(frame.elements.length)
    for (const element of frame.elements) {
      writer.u8(element.target)
      if (element.target === 0) {
        writer.index(meta.boneIndexSize, element.index, true)
      } else {
        writer.index(meta.morphIndexSize, element.index, true)
      }
    }
  }
}

function writeRigidBodies(writer, rigidBodies, meta, encoding) {
  writer.u32(rigidBodies.length)
  for (const body of rigidBodies) {
    writer.text(body.name, encoding)
    writer.text(body.englishName, encoding)
    writer.index(meta.boneIndexSize, body.boneIndex, true)
    writer.u8(body.groupIndex)
    writer.u16(body.groupTarget)
    writer.u8(body.shapeType)
    writer.f32(body.width)
    writer.f32(body.height)
    writer.f32(body.depth)
    writer.f32v(body.position)
    writer.f32v(body.rotation)
    writer.f32(body.weight)
    writer.f32(body.positionDamping)
    writer.f32(body.rotationDamping)
    writer.f32(body.restitution)
    writer.f32(body.friction)
    writer.u8(body.type)
  }
}

function writeConstraints(writer, constraints, meta, encoding) {
  writer.u32(constraints.length)
  for (const item of constraints) {
    writer.text(item.name, encoding)
    writer.text(item.englishName, encoding)
    writer.u8(item.type)
    writer.index(meta.rigidBodyIndexSize, item.rigidBodyIndex1, true)
    writer.index(meta.rigidBodyIndexSize, item.rigidBodyIndex2, true)
    writer.f32v(item.position)
    writer.f32v(item.rotation)
    writer.f32v(item.translationLimitation1)
    writer.f32v(item.translationLimitation2)
    writer.f32v(item.rotationLimitation1)
    writer.f32v(item.rotationLimitation2)
    writer.f32v(item.springPosition)
    writer.f32v(item.springRotation)
  }
}

/* ------------------------------------------------------------------------- *
 * Index width maintenance
 * ------------------------------------------------------------------------- */

const INDEX_LIMIT = { 1: 127, 2: 32767, 4: 2147483647 }

/**
 * Make sure every index width can still address the current counts after an
 * edit (adding morphs / bones / materials can cross the 1-byte and 2-byte
 * limits).  Returns the list of upgrades, e.g. ['morphIndexSize:1->2'].
 */
export function ensureIndexSizes(model) {
  const meta = model.metadata
  const upgrades = []
  const needs = [
    ['boneIndexSize', model.bones.length],
    ['textureIndexSize', model.textures.length],
    ['materialIndexSize', model.materials.length],
    ['morphIndexSize', model.morphs.length],
    ['rigidBodyIndexSize', model.rigidBodies.length],
  ]
  for (const [key, count] of needs) {
    let size = meta[key]
    const need = count - 1
    while (size < 4 && need > INDEX_LIMIT[size]) {
      size = size === 1 ? 2 : 4
      upgrades.push(`${key}:${meta[key]}->${size}`)
      meta[key] = size
    }
  }
  if (model.vertices.count > 65535 && meta.vertexIndexSize < 4) {
    upgrades.push(`vertexIndexSize:${meta.vertexIndexSize}->4`)
    meta.vertexIndexSize = 4
  } else if (model.vertices.count > 255 && meta.vertexIndexSize === 1) {
    upgrades.push('vertexIndexSize:1->2')
    meta.vertexIndexSize = 2
  }
  return upgrades
}

/* ------------------------------------------------------------------------- *
 * Validation — cheap structural checks used before saving
 * ------------------------------------------------------------------------- */

export function validateModel(model) {
  const issues = []
  const { metadata, vertices, faces, materials, bones, morphs, frames, rigidBodies, constraints } = model

  if (!metadata || metadata.format !== 'pmx') issues.push('metadata.format 不是 pmx')
  if (faces.count % 3 !== 0) issues.push(`面索引数量 ${faces.count} 不是 3 的倍数`)

  let materialFaces = 0
  for (const material of materials) materialFaces += material.faceCount
  if (materialFaces !== faces.count / 3) {
    issues.push(`材质面数合计 ${materialFaces} 与总面数 ${faces.count / 3} 不一致`)
  }

  const limit = INDEX_LIMIT[metadata.boneIndexSize]
  if (bones.length - 1 > limit) issues.push(`骨骼数 ${bones.length} 超过骨骼索引宽度上限 ${limit}`)

  const maxBone = bones.length - 1
  for (let i = 0; i < bones.length; i += 1) {
    const bone = bones[i]
    if (bone.parentIndex > maxBone) issues.push(`骨骼 #${i} 的父索引 ${bone.parentIndex} 越界`)
    if (bone.ik && (bone.ik.effector < -1 || bone.ik.effector > maxBone)) {
      issues.push(`骨骼 #${i} 的 IK 目标 ${bone.ik.effector} 越界`)
    }
  }

  const vertexLimit = vertices.count
  for (let i = 0; i < morphs.length; i += 1) {
    const morph = morphs[i]
    if (morph.type === MORPH_TYPE.VERTEX || morph.type === MORPH_TYPE.UV) {
      for (const element of morph.elements) {
        if (element.index >= vertexLimit) issues.push(`Morph #${i}（${morph.name}）引用顶点 ${element.index} 越界`)
      }
    }
    if (morph.type === MORPH_TYPE.GROUP) {
      for (const element of morph.elements) {
        if (element.index >= morphs.length || element.index < 0) issues.push(`Morph #${i} 组引用 ${element.index} 越界`)
      }
    }
  }

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]
    for (const element of frame.elements) {
      const max = element.target === 0 ? bones.length : morphs.length
      if (element.index >= max || element.index < -1) issues.push(`展示枠 #${i} 引用 ${element.index} 越界`)
    }
  }

  for (let i = 0; i < rigidBodies.length; i += 1) {
    if (rigidBodies[i].boneIndex > maxBone) issues.push(`刚体 #${i} 骨骼索引越界`)
  }

  for (let i = 0; i < constraints.length; i += 1) {
    const c = constraints[i]
    if (c.rigidBodyIndex1 >= rigidBodies.length || c.rigidBodyIndex2 >= rigidBodies.length) {
      issues.push(`关节 #${i} 刚体索引越界`)
    }
  }

  return issues
}
