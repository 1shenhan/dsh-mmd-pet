#!/usr/bin/env node
/**
 * pmx-edit correctness test.
 *
 *   node tools/test-pmx-edit.mjs [--root <dir>]
 *
 * Checks that edit operations keep the model writable and that references are
 * repaired, and that add → delete returns the file to its original bytes (a
 * precise way to prove the edit touched nothing else).
 */
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPmx, writePmx, ensureIndexSizes, validateModel, MORPH_TYPE } from '../pmx/pmx-core.js'
import {
  addMorph, deleteMorph, moveMorph, addMorphElement, removeMorphElement,
  updateRigidBody, updateMaterial, morphTypeName,
} from '../pmx/pmx-edit.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const ROOT = path.resolve(arg('root', path.join(REPO, '..', 'mmd-pet', 'models')))

async function findPmx(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await findPmx(full))
    else if (entry.name.toLowerCase().endsWith('.pmx')) out.push(full)
  }
  return out
}

function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false
  return true
}

let failures = 0
function check(label, ok, detail) {
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : ' — ' + detail}`)
  if (!ok) failures += 1
}

const files = await findPmx(ROOT)
if (!files.length) {
  console.error(`没有找到 .pmx：${ROOT}`)
  process.exit(1)
}

for (const file of files) {
  const bytes = new Uint8Array(await readFile(file))
  const original = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const model = readPmx(original)
  const originalMorphs = model.morphs.length
  console.log(`\n${path.relative(ROOT, file)}  (${model.stats.vertexCount} 顶点, ${originalMorphs} morph)`)

  check('无改动写回 = 原始字节', sameBytes(new Uint8Array(writePmx(model)), bytes))

  // ---- add → delete restores the exact file ------------------------------
  if (model.metadata.morphIndexSize > 1 || originalMorphs < 120) {
    const { index } = addMorph(model, { name: '测试表情', type: MORPH_TYPE.VERTEX, panel: 3 })
    addMorphElement(model, index, { index: 0, position: [0.1, -0.2, 0.3] })
    const added = writePmx(model)
    const reparsed = readPmx(added)
    check('新增顶点 morph 后计数 +1', reparsed.morphs.length === originalMorphs + 1)
    check('新增 morph 的名字和元素保真', reparsed.morphs[index].name === '测试表情'
      && reparsed.morphs[index].type === MORPH_TYPE.VERTEX
      && Math.abs(reparsed.morphs[index].elements[0].position[1] + 0.2) < 1e-6)
    check('新增后结构合法', validateModel(reparsed).length === 0, validateModel(reparsed).join('; '))

    const removed = deleteMorph(model, index)
    const restored = writePmx(model)
    check('删除后回到原始字节', sameBytes(new Uint8Array(restored), bytes),
      `被删：${removed.name}；多出的 morph 数 ${model.morphs.length - originalMorphs}`)
    check('删除后结构合法', validateModel(model).length === 0)
  } else {
    console.log('· 跳过添加测试（morph 索引宽度 1 且已有 120+ morph，添加会触发索引升级）')
  }

  // ---- reference repair when deleting a morph that groups point at --------
  const groupMorph = model.morphs.findIndex(m => m.type === MORPH_TYPE.GROUP && m.elements.length > 0)
  if (groupMorph >= 0) {
    const target = model.morphs[groupMorph].elements[0].index
    if (target >= 0 && target < model.morphs.length) {
      const probe = readPmx(original)
      const expected = probe.morphs
        .filter(m => m.type === MORPH_TYPE.GROUP || m.type === MORPH_TYPE.FLIP)
        .map(m => m.elements
          .map(element => element.index)
          .filter(index => index !== target)
          .map(index => (index > target ? index - 1 : index)))
      const removed = deleteMorph(probe, target)
      const actual = probe.morphs
        .filter(m => m.type === MORPH_TYPE.GROUP || m.type === MORPH_TYPE.FLIP)
        .map(m => m.elements.map(element => element.index))
      const referencesOk = JSON.stringify(expected) === JSON.stringify(actual)
        && actual.every(list => list.every(index => index >= 0 && index < probe.morphs.length))
      check('删除被组引用的 morph 后组引用整体前移且无越界', referencesOk,
        `组 ${groupMorph} 引用 ${target}，清理 ${removed.fixedGroups} 处、帧 ${removed.fixedFrames} 处`)
    }
  }

  // ---- moveMorph keeps references coherent --------------------------------
  if (model.morphs.length > 2) {
    const probe = readPmx(original)
    const before = probe.morphs.map(m => m.name)
    const picked = probe.morphs.findIndex(m => m.type === MORPH_TYPE.GROUP)
    if (picked > 0) {
      moveMorph(probe, picked, 1)
      const after = probe.morphs.map(m => m.name)
      check('moveMorph 只是换位置', before[picked] === after[picked + 1] && before.length === after.length)
      check('moveMorph 后结构合法', validateModel(probe).length === 0)
    }
  }

  // ---- rigid body edit ----------------------------------------------------
  if (model.rigidBodies.length) {
    const probe = readPmx(original)
    const body = probe.rigidBodies[0]
    const mass = body.weight
    updateRigidBody(probe, 0, { weight: mass + 0.25, groupIndex: 3 })
    const reparsed = readPmx(writePmx(probe))
    check('刚体质量写回', Math.abs(reparsed.rigidBodies[0].weight - (mass + 0.25)) < 1e-6)
    check('刚体分组写回', reparsed.rigidBodies[0].groupIndex === 3)
    check('刚体编辑后结构合法', validateModel(reparsed).length === 0)
    let othersSame = true
    for (let i = 1; i < Math.min(probe.rigidBodies.length, model.rigidBodies.length); i += 1) {
      if (JSON.stringify(probe.rigidBodies[i]) !== JSON.stringify(model.rigidBodies[i])) othersSame = false
    }
    check('其余刚体没有被波及', othersSame)
  }

  // ---- material edit ------------------------------------------------------
  if (model.materials.length) {
    const probe = readPmx(original)
    updateMaterial(probe, 0, { opacity: 0.5, shininess: 12 })
    const reparsed = readPmx(writePmx(probe))
    check('材质透明度写回', Math.abs(reparsed.materials[0].diffuse[3] - 0.5) < 1e-6)
    check('材质编辑后结构合法', validateModel(reparsed).length === 0)
  }

  // ---- index-width upgrade across the 1-byte morph limit ------------------
  if (model.metadata.morphIndexSize === 1 && originalMorphs <= 127) {
    const probe = readPmx(original)
    const need = 129 - probe.morphs.length
    for (let i = 0; i < need; i += 1) addMorph(probe, { name: `扩容${i}`, type: MORPH_TYPE.VERTEX })
    const upgrades = ensureIndexSizes(probe)
    const bytes2 = writePmx(probe)
    const reparsed = readPmx(bytes2)
    check('morph 索引 1→2 自动升级后可读', reparsed.morphs.length === 129 && upgrades.length === 1,
      upgrades.join(','))
    check('升级后结构合法', validateModel(reparsed).length === 0)
    console.log(`  升级记录：${upgrades.join(', ') || '无'}`)
  }
}

console.log(`\n${failures ? `✗ ${failures} 项失败` : '✓ 全部通过'}`)
process.exit(failures ? 1 : 0)
