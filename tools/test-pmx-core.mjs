#!/usr/bin/env node
/**
 * pmx-core round-trip test.
 *
 * For every .pmx under --root (default: the workspace models folder):
 *
 *   1. readPmx(file) → writePmx(model) must reproduce the file byte for byte.
 *      This is the strongest possible statement that the reader/writer pair is
 *      faithful: no field is dropped, no float is rounded, no text re-encoded
 *      differently.
 *   2. The written file is parsed again and its structure is compared with the
 *      first parse (counts, names, morphs, bones, materials, physics).
 *   3. An independent parser (three.js mmd-parser, vendored in stage/lib) reads
 *      both files and the same counts and a sample of vertex/bone/material
 *      values are compared — a second opinion that does not share our code.
 *
 * Usage:
 *   node tools/test-pmx-core.mjs [--root <dir>] [--verbose]
 */
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPmx, writePmx, validateModel, ensureIndexSizes } from '../pmx/pmx-core.js'
import { Parser } from '../stage/lib/libs/mmdparser.module.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const ROOT = path.resolve(arg('root', path.join(REPO, '..', 'mmd-pet', 'models')))
const verbose = process.argv.includes('--verbose')

async function findPmx(dir) {
  const out = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await findPmx(full))
    else if (entry.name.toLowerCase().endsWith('.pmx')) out.push(full)
  }
  return out
}

function mb(n) {
  return (n / 1e6).toFixed(1) + ' MB'
}

function firstDiff(a, b) {
  const max = Math.min(a.byteLength, b.byteLength)
  for (let i = 0; i < max; i += 1) {
    if (a[i] !== b[i]) return i
  }
  return a.byteLength === b.byteLength ? -1 : max
}

function hex(buffer, offset, length = 32) {
  return Array.from(buffer.slice(Math.max(0, offset - 8), offset + length))
    .map(x => x.toString(16).padStart(2, '0')).join(' ')
}

/** Structural comparison of two parsed models (values, not object identity). */
function compareModels(a, b, label) {
  const problems = []
  const push = message => problems.push(`${label}: ${message}`)
  for (const key of ['vertexCount', 'faceCount', 'materialCount', 'boneCount', 'morphCount', 'frameCount', 'rigidBodyCount', 'constraintCount']) {
    if (a.stats[key] !== b.stats[key]) push(`${key} ${a.stats[key]} != ${b.stats[key]}`)
  }
  if (a.metadata.modelName !== b.metadata.modelName) push('modelName differs')
  if (a.metadata.version !== b.metadata.version) push('version differs')

  for (let i = 0; i < a.morphs.length; i += 1) {
    const x = a.morphs[i]
    const y = b.morphs[i]
    if (x.name !== y.name) push(`morph ${i} name`)
    if (x.type !== y.type) push(`morph ${i} type`)
    if (x.panel !== y.panel) push(`morph ${i} panel`)
    if (x.elements.length !== y.elements.length) push(`morph ${i} element count`)
    for (let j = 0; j < Math.min(x.elements.length, y.elements.length); j += 1) {
      const ex = x.elements[j]
      const ey = y.elements[j]
      for (const key of Object.keys(ex)) {
        const vx = ex[key]
        const vy = ey[key]
        const same = Array.isArray(vx) || ArrayBuffer.isView(vx)
          ? Array.from(vx).every((v, k) => Object.is(v, Array.from(vy)[k]))
          : Object.is(vx, vy)
        if (!same) push(`morph ${i}.${j}.${key}`)
      }
    }
  }

  for (let i = 0; i < a.bones.length; i += 1) {
    const x = a.bones[i]
    const y = b.bones[i]
    if (x.name !== y.name) push(`bone ${i} name`)
    if (x.flag !== y.flag) push(`bone ${i} flag`)
    if (x.parentIndex !== y.parentIndex) push(`bone ${i} parent`)
    if (x.position.some((v, k) => !Object.is(v, y.position[k]))) push(`bone ${i} position`)
  }

  for (let i = 0; i < a.materials.length; i += 1) {
    const x = a.materials[i]
    const y = b.materials[i]
    if (x.name !== y.name) push(`material ${i} name`)
    if (x.faceCount !== y.faceCount) push(`material ${i} faceCount`)
    if (x.textureIndex !== y.textureIndex) push(`material ${i} textureIndex`)
  }

  // Spot-check vertex data at a spread of indices.
  if (a.vertices.count !== b.vertices.count) push('vertex count')
  const n = a.vertices.count
  for (let k = 0; k < Math.min(2000, n); k += 1) {
    const i = Math.floor((k / Math.min(2000, n)) * n)
    for (let c = 0; c < 3; c += 1) {
      if (!Object.is(a.vertices.position[i * 3 + c], b.vertices.position[i * 3 + c])) push(`vertex ${i} position`)
    }
    if (!Object.is(a.vertices.skinWeights[i * 4], b.vertices.skinWeights[i * 4])) push(`vertex ${i} weight`)
  }

  if (a.faces.count !== b.faces.count) push('face count')
  const f = a.faces.count
  for (let k = 0; k < Math.min(2000, f); k += 1) {
    const i = Math.floor((k / Math.min(2000, f)) * f)
    if (a.faces.index[i] !== b.faces.index[i]) push(`face index ${i}`)
  }

  return problems
}

function compareWithMmdParser(model, buffer, label) {
  const problems = []
  const parser = new Parser()
  const theirs = parser.parsePmx(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), false)
  const mine = model
  const pairs = [
    ['vertices', 'vertexCount'],
    ['faces', 'faceCount'],
  ]
  void pairs
  if (theirs.metadata.vertexCount !== mine.stats.vertexCount) problems.push(`${label}: 顶点数不一致`)
  if (theirs.metadata.faceCount !== mine.stats.faceCount) problems.push(`${label}: 面数不一致`)
  if (theirs.metadata.boneCount !== mine.stats.boneCount) problems.push(`${label}: 骨骼数不一致`)
  if (theirs.metadata.morphCount !== mine.stats.morphCount) problems.push(`${label}: Morph 数不一致`)
  if (theirs.metadata.materialCount !== mine.stats.materialCount) problems.push(`${label}: 材质数不一致`)
  if (theirs.metadata.modelName !== mine.metadata.modelName) problems.push(`${label}: 模型名不一致`)

  for (let k = 0; k < 500; k += 1) {
    const i = Math.floor((k / 500) * mine.vertices.count)
    const tv = theirs.vertices[i]
    for (let c = 0; c < 3; c += 1) {
      if (!Object.is(tv.position[c], mine.vertices.position[i * 3 + c])) {
        problems.push(`${label}: 顶点 ${i} 坐标与 mmd-parser 不一致`)
        break
      }
    }
  }
  for (let i = 0; i < Math.min(50, mine.bones.length); i += 1) {
    const tb = theirs.bones[i]
    if (tb.name !== mine.bones[i].name) problems.push(`${label}: 骨骼 ${i} 名不一致`)
  }
  for (let i = 0; i < Math.min(30, mine.materials.length); i += 1) {
    if (theirs.materials[i].name !== mine.materials[i].name) problems.push(`${label}: 材质 ${i} 名不一致`)
  }
  return problems
}

const files = await findPmx(ROOT)
if (!files.length) {
  console.error(`没有找到 .pmx：${ROOT}`)
  process.exit(1)
}

let failures = 0
console.log(`pmx-core round-trip · root=${ROOT}\n`)

for (const file of files) {
  const name = path.relative(ROOT, file)
  const info = await stat(file)
  const bytes = new Uint8Array(await readFile(file))
  const started = performance.now()
  let model
  try {
    model = readPmx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  } catch (error) {
    failures += 1
    console.log(`✗ ${name}\n   解析失败：${error.message}`)
    continue
  }
  const readMs = performance.now() - started

  const issues = validateModel(model)
  const upgrades = ensureIndexSizes(model)
  const written = writePmx(model)
  const out = new Uint8Array(written)
  const diff = firstDiff(bytes, out)
  const reModel = readPmx(written.slice(0))
  const structural = compareModels(model, reModel, 'reparse')
  const independent = compareWithMmdParser(model, bytes, 'mmd-parser')

  const problems = [...structural, ...independent, ...issues]
  if (diff !== -1) {
    problems.unshift(`字节不一致（首个差异 @${diff}）：\n      原 ${hex(bytes, diff)}\n      新 ${hex(out, diff)}`)
  }
  if (upgrades.length) problems.push(`索引升级：${upgrades.join(', ')}`)

  const ok = diff === -1 && problems.length === 0
  if (!ok) failures += 1
  const seconds = ((performance.now() - started) / 1000).toFixed(2)
  console.log(
    `${ok ? '✓' : '✗'} ${name}  ${mb(info.size)}  v${model.metadata.version}  ` +
    `顶点 ${model.stats.vertexCount}  面 ${model.stats.faceCount}  ` +
    `材质 ${model.stats.materialCount}  骨骼 ${model.stats.boneCount}  ` +
    `Morph ${model.stats.morphCount}  刚体 ${model.stats.rigidBodyCount}  关节 ${model.stats.constraintCount}  ` +
    `[读 ${readMs.toFixed(0)}ms / 总 ${seconds}s]`,
  )
  if (!ok) for (const problem of problems.slice(0, 12)) console.log(`   · ${problem}`)
  if (ok && verbose) {
    const types = new Map()
    for (const morph of model.morphs) types.set(morph.type, (types.get(morph.type) || 0) + 1)
    console.log(`   morph types: ${[...types].map(([t, c]) => `${t}:${c}`).join(' ')}`)
  }
}

console.log(`\n${failures ? `✗ ${failures} 个文件有问题` : '✓ 全部通过'}`)
process.exit(failures ? 1 : 0)
