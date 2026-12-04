/**
 * Mesh-fitted body colliders for the spring solver.
 *
 * PMX files usually carry a handful of hand-placed colliders; gaps let skirts
 * and hair pass through the actual body. This module derives capsules from the
 * real skinned mesh: for each body bone, take the vertices it dominates at the
 * bind pose, transform them into that bone's local space (via the skeleton's
 * boneInverses) and fit a capsule along the bone's +Y axis.
 */
import * as THREE from 'three'

const BODY = /上半身|下半身|胸|肩|腕|ひじ|足|ひざ|首/
const SKIP = /髪|スカート|スカート|袖|裾|マント|ケープ|Hair|Skirt|Sleeve|Cape|Ribbon|Tail/i

export function buildMeshColliders(mesh, height) {
  if (!mesh || !mesh.skeleton || !mesh.geometry) return []
  const geometry = mesh.geometry
  const position = geometry.attributes.position
  const skinIndex = geometry.attributes.skinIndex
  const skinWeight = geometry.attributes.skinWeight
  if (!position || !skinIndex || !skinWeight) return []
  const skeleton = mesh.skeleton
  const bones = skeleton.bones
  if (!bones || !skeleton.boneInverses) return []

  const candidates = new Set()
  const names = new Map()
  bones.forEach((bone, index) => {
    const name = bone && bone.name ? bone.name : ''
    names.set(index, name)
    if (!name || SKIP.test(name)) return
    if (!BODY.test(name)) return
    candidates.add(index)
  })
  if (!candidates.size) return []

  // Dominant-bone buckets in bone-local coordinates. boneInverses[i] maps a
  // mesh-space bind-pose vertex directly into bone i's local space.
  const buckets = new Map()
  const vertex = new THREE.Vector3()
  for (let i = 0; i < position.count; i += 1) {
    let best = -1
    let bestWeight = 0
    for (let k = 0; k < 4; k += 1) {
      const weight = skinWeight.getComponent(i, k)
      if (weight > bestWeight) {
        bestWeight = weight
        best = skinIndex.getComponent(i, k)
      }
    }
    if (best < 0 || !candidates.has(best) || bestWeight < 0.5) continue
    if (!buckets.has(best)) buckets.set(best, [])
    vertex.fromBufferAttribute(position, i).applyMatrix4(skeleton.boneInverses[best])
    buckets.get(best).push(vertex.x, vertex.y, vertex.z)
  }

  const colliders = []
  const bindWorld = new THREE.Matrix4()
  const center = new THREE.Vector3()
  for (const [boneIndex, data] of buckets) {
    const count = data.length / 3
    if (count < 80) continue
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    for (let i = 0; i < data.length; i += 3) {
      minX = Math.min(minX, data[i]); maxX = Math.max(maxX, data[i])
      minY = Math.min(minY, data[i + 1]); maxY = Math.max(maxY, data[i + 1])
      minZ = Math.min(minZ, data[i + 2]); maxZ = Math.max(maxZ, data[i + 2])
    }
    const cx = (minX + maxX) / 2
    const cz = (minZ + maxZ) / 2
    const half = Math.max(0, (maxY - minY) / 2)
    // 90th percentile radius avoids one stretched accessory vertex inflating
    // the capsule into a balloon.
    const distances = []
    for (let i = 0; i < data.length; i += 3) {
      const dx = data[i] - cx
      const dz = data[i + 2] - cz
      distances.push(Math.sqrt(dx * dx + dz * dz))
    }
    distances.sort((a, b) => a - b)
    const radius = distances[Math.min(distances.length - 1, Math.floor(distances.length * 0.9))]
    const minRadius = (height || 20) * 0.012
    const maxRadius = (height || 20) * 0.16
    if (!(radius >= minRadius && radius <= maxRadius) || !(half > 0)) continue

    // Reconstruct the capsule centre in model space at the bind pose.
    bindWorld.copy(skeleton.boneInverses[boneIndex]).invert()
    center.set(cx, (minY + maxY) / 2, cz).applyMatrix4(bindWorld)
    colliders.push({
      bone: boneIndex,
      boneName: names.get(boneIndex),
      local: [cx, (minY + maxY) / 2, cz],
      center: [center.x, center.y, center.z],
      axis: [0, 1, 0],
      radius,
      half,
      group: 0,
      mask: 0xffff,
      role: 'mesh',
      vertices: count,
    })
  }
  return colliders
}
