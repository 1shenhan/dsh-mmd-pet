/**
 * Add two kinematic sphere colliders at the hands of a PMX model.
 *
 * Baking with hand colliders stops dynamic skirt/hair bodies from passing
 * through the hands (most PMX bodies only carry body/leg colliders). The copy
 * is only used by VMDPhysicsBake; the stage keeps rendering the original.
 *
 * Usage: node tools/add-hand-colliders.mjs <in.pmx> <out.pmx> [radius]
 */
import fs from 'node:fs'
import { readPmx, writePmx } from '../pmx/pmx-core.js'

const [inPath, outPath, radiusArg] = process.argv.slice(2)
if (!inPath || !outPath) {
  console.error('usage: node tools/add-hand-colliders.mjs <in.pmx> <out.pmx> [radius]')
  process.exit(1)
}
const radius = Number(radiusArg) > 0 ? Number(radiusArg) : 0.55

const source = fs.readFileSync(inPath)
const buffer = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
const model = readPmx(buffer)
const boneIndex = name => model.bones.findIndex(bone => bone.name === name)

let added = 0
for (const [name, side] of [['左手首', 'L'], ['右手首', 'R']]) {
  const index = boneIndex(name)
  if (index < 0) {
    console.warn(`skip ${name}: bone not found`)
    continue
  }
  const bone = model.bones[index]
  model.rigidBodies.push({
    name: `hand_collider_${side}`,
    englishName: `hand_collider_${side}`,
    boneIndex: index,
    groupIndex: 0,
    groupTarget: 0xffff,
    shapeType: 0, // sphere
    width: radius,
    height: radius,
    depth: radius,
    position: [bone.position[0], bone.position[1], bone.position[2]],
    rotation: [0, 0, 0],
    weight: 1,
    positionDamping: 0.5,
    rotationDamping: 0.5,
    restitution: 0,
    friction: 0,
    type: 0, // follow bone (kinematic collider)
  })
  added += 1
}

model.metadata.rigidBodyCount = model.rigidBodies.length
const output = writePmx(model)
fs.writeFileSync(outPath, Buffer.from(output))
console.log(`added ${added} hand colliders (r=${radius}); bodies=${model.rigidBodies.length} -> ${outPath}`)
