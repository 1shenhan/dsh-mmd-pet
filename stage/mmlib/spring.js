/**
 * Spring-bone secondary motion for PMX models — the stable replacement for
 * ammo.js rigid bodies when the character is just standing there.
 *
 * The PMX rigid bodies a model ships with describe exactly which bones are
 * supposed to swing and which shapes must not be hit. We read that as a set of
 * chains (hair, skirt, ribbons, sleeves) plus a set of colliders (head, chest,
 * hips, limbs), then simulate every chain with a Verlet spring: no contact
 * solver, no energy feedback, so a chain can overshoot but can never explode.
 *
 * Chain extraction, thinning (MMD chains are cut very fine), stiffness bands and
 * the "shrink the collider so the resting skirt is not pushed out on frame one"
 * pass follow VRMify's PMX→SpringBone converter (GPL-3.0). See
 * docs/VRMIFY-NOTES.md; the implementation here is our own.
 */

import { resolveRoles } from './humanoid.js'

const TORSO = new Set(['hips', 'spine', 'upper'])
const ARM_PARTS = /Shoulder|UpperArm|LowerArm|Hand/
const LEG_PARTS = /UpperLeg|LowerLeg|Foot|Toes/

const DEFAULTS = {
  // gravity is in model units/s^2 with a 1.6 m tall model ≈ 20 units, so these
  // are small on purpose: hair should mostly hold its shape, a skirt should fall
  // limit is the VRM-style cone half-angle (radians) around the rest direction.
  hair: { stiffness: 10, drag: 0.62, gravity: 2, limit: 1.25 },
  skirt: { stiffness: 38, drag: 0.62, gravity: 7, limit: 1.05 },
  sleeve: { stiffness: 17, drag: 0.5, gravity: 2, limit: 1.25 },
  other: { stiffness: 12, drag: 0.5, gravity: 2, limit: 1.2 },
}

function length3(v) {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
}
function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function unit3(v) {
  const n = length3(v) || 1
  return [v[0] / n, v[1] / n, v[2] / n]
}
function rotateByEuler(v, euler) {
  const [x, y, z] = euler
  const cx = Math.cos(x), sx = Math.sin(x)
  const cy = Math.cos(y), sy = Math.sin(y)
  const cz = Math.cos(z), sz = Math.sin(z)
  // Ry * Rx * Rz, the order MMD / MMDPhysics uses for rigid bodies.
  let [a, b, c] = [v[0], v[1] * cx - v[2] * sx, v[1] * sx + v[2] * cx]
  ;[a, b, c] = [a * cy + c * sy, b, -a * sy + c * cy]
  ;[a, b] = [a * cz - b * sz, a * sz + b * cz]
  return [a, b, c]
}

/** Bone → (side, 'arm'|'leg') for the collider rules. */
function limbOf(role) {
  if (!role) return null
  const side = role.startsWith('left') ? 'left' : role.startsWith('right') ? 'right' : null
  if (!side) return null
  if (ARM_PARTS.test(role)) return { side, kind: 'arm' }
  if (LEG_PARTS.test(role)) return { side, kind: 'leg' }
  return null
}

/**
 * @param {object} mmd  geometry.userData.MMD  { bones, rigidBodies, constraints }
 * @param {{height:number}} opts  model height in world units
 */
export function buildSpringRig(mmd, opts = {}) {
  const bones = (mmd && mmd.bones) || []
  const rbs = (mmd && mmd.rigidBodies) || []
  const n = bones.length
  const empty = { chains: [], colliders: [], stats: { chains: 0, joints: 0, colliders: 0, skipped: 0 } }
  if (!n || !rbs.length) return empty

  const height = opts.height || 20
  const limits = opts.limits || mmd.limits || {}
  const perMeter = height / 1.6
  const segMin = 0.12 * perMeter
  const segMinLower = 0.05 * perMeter
  const minChain = 0.05 * perMeter
  const minLimbChain = 0.12 * perMeter

  const names = bones.map(b => b.name)
  const { roleOf, indexOf } = resolveRoles(names)
  const pos = bones.map(b => [b.position[0], b.position[1], b.position[2]])
  const parent = bones.map(b => (b.parentIndex === undefined ? -1 : b.parentIndex))

  const children = new Array(n)
  for (let i = 0; i < n; i++) children[i] = []
  for (let i = 0; i < n; i++) {
    const p = parent[i]
    if (p >= 0 && p < n) children[p].push(i)
  }

  // Deterministic bodies that a non-body bone owns are the ones that swing.
  const dyn = new Map()
  for (let ri = 0; ri < rbs.length; ri++) {
    const rb = rbs[ri]
    const b = rb.boneIndex
    if ((rb.type === 1 || rb.type === 2) && b >= 0 && b < n && !roleOf.has(b) && !dyn.has(b)) dyn.set(b, ri)
  }
  if (!dyn.size) return empty

  const hipsY = indexOf.hips !== undefined ? pos[indexOf.hips][1] : null

  const depthMemo = new Map()
  const dynDepth = b => {
    if (!depthMemo.has(b)) {
      let best = 0
      for (const c of children[b]) if (dyn.has(c)) best = Math.max(best, dynDepth(c))
      depthMemo.set(b, 1 + best)
    }
    return depthMemo.get(b)
  }

  const anchorOf = b => {
    let p = parent[b]
    let guard = 0
    while (p >= 0 && guard++ < 256) {
      const role = roleOf.get(p)
      if (role) return role
      p = parent[p]
    }
    return null
  }

  // ---- chains
  const used = new Set()
  const queue = []
  for (const b of dyn.keys()) if (!dyn.has(parent[b])) queue.push(b)
  const chains = []
  let skipped = 0

  while (queue.length) {
    const root = queue.shift()
    if (used.has(root)) continue
    const chain = [root]
    used.add(root)
    let cur = root
    for (;;) {
      const kids = children[cur].filter(c => dyn.has(c) && !used.has(c))
      if (!kids.length) break
      kids.sort((a, b) => dynDepth(b) - dynDepth(a))
      for (const extra of kids.slice(1)) queue.push(extra)
      cur = kids[0]
      chain.push(cur)
      used.add(cur)
    }

    const anchor = anchorOf(root)
    const limb = limbOf(anchor)
    let lower = anchor === 'hips'
    if (!lower && anchor && TORSO.has(anchor) && hipsY !== null) {
      const lowest = Math.min(...chain.map(b => pos[b][1]))
      if (lowest < hipsY) lower = true
    }

    // tail of the chain: the first non-dynamic child, else the bone's tail,
    // else half the parent distance (MMD bones are often tip-less).
    const last = chain[chain.length - 1]
    let tailPos = null
    for (const c of children[last]) {
      if (dyn.has(c) || roleOf.has(c)) continue
      tailPos = pos[c]
      break
    }
    if (!tailPos) {
      const t = bones[last].tailPosition
      if (t && length3(t) > 0) tailPos = [pos[last][0] + t[0], pos[last][1] + t[1], pos[last][2] + t[2]]
    }
    if (!tailPos) {
      const p = parent[last]
      const d = p >= 0 ? sub3(pos[last], pos[p]) : [0, -1, 0]
      tailPos = [pos[last][0] + d[0] * 0.5, pos[last][1] + d[1] * 0.5, pos[last][2] + d[2] * 0.5]
    }

    const totalLength = length3(sub3(pos[last], tailPos))
      + chain.slice(1).reduce((sum, b, i) => sum + length3(sub3(pos[b], pos[chain[i]])), 0)
    const minLen = limb ? minLimbChain : minChain
    if (totalLength < minLen) {
      skipped++
      continue
    }

    // MMD cuts chains very fine (a 28-joint skirt panel). Keep a joint only every
    // segMin units; the bones in between just ride along with their parent.
    const smin = lower ? segMinLower : segMin
    const kept = [chain[0]]
    for (const b of chain.slice(1)) {
      if (length3(sub3(pos[b], pos[kept[kept.length - 1]])) >= smin) kept.push(b)
    }
    if (kept.length > 1 && length3(sub3(pos[kept[kept.length - 1]], tailPos)) < smin * 0.5) kept.pop()

    const kind = lower ? 'skirt' : limb && limb.kind === 'arm' ? 'sleeve' : 'hair'
    const tuning = DEFAULTS[kind] || DEFAULTS.other
    const override = limits[kind] && Number(limits[kind].limit)
    const limit = Number.isFinite(override) ? override : tuning.limit
    const points = kept.map(b => pos[b]).concat([tailPos])

    const joints = kept.map((b, i) => {
      const dir = sub3(points[i + 1], points[i])
      const len = length3(dir) || 0.01
      return {
        bone: b,
        head: points[i],
        length: len,
        axis: unit3(dir),
        stiffness: tuning.stiffness,
        drag: tuning.drag,
        gravity: tuning.gravity,
        limit,
        // A small skin margin keeps strands/skirt panels from grazing the
        // collider surface when the body moves between frames.
        hitRadius: Math.max(0.02, Math.min(0.05 * perMeter, len * 0.35)) + 0.006 * perMeter,
        colliders: [],
      }
    })

    chains.push({
      name: names[root] || ('spring' + chains.length),
      lower,
      limb,
      anchor,
      joints,
      group: rbs[dyn.get(root)] ? rbs[dyn.get(root)].groupIndex : 0,
      mask: rbs[dyn.get(root)] ? rbs[dyn.get(root)].groupTarget : 0xffff,
    })
  }

  // ---- colliders (the bodies that follow a bone)
  const colliders = []
  for (const rb of rbs) {
    if (rb.type !== 0) continue
    const b = rb.boneIndex
    if (!(b >= 0 && b < n)) continue
    const offset = [rb.position[0], rb.position[1], rb.position[2]]
    let radius = rb.width || 0
    let half = 0
    let axis = [0, 1, 0]
    if (rb.shapeType === 2) {
      radius = rb.width
      half = (rb.height || 0) / 2
      axis = rotateByEuler([0, 1, 0], rb.rotation || [0, 0, 0])
    } else if (rb.shapeType === 1) {
      const ext = [rb.width, rb.height, rb.depth]
      const k = ext.indexOf(Math.max(...ext))
      const others = ext.filter((_, i) => i !== k)
      radius = (others[0] + others[1]) / 2
      half = Math.max(0, ext[k] - radius) / 2
      axis = rotateByEuler([[1, 0, 0], [0, 1, 0], [0, 0, 1]][k], rb.rotation || [0, 0, 0])
    }
    if (!(radius > 0)) continue
    colliders.push({
      bone: b,
      local: offset,
      // where the shape sits in model space with every bone at its bind pose
      center: [pos[b][0] + offset[0], pos[b][1] + offset[1], pos[b][2] + offset[2]],
      axis: unit3(axis),
      radius,
      half: Math.max(0, half),
      group: rb.groupIndex || 0,
      mask: rb.groupTarget === undefined ? 0xffff : rb.groupTarget,
      role: roleOf.get(b) || '',
    })
  }

  // Body capsules fitted from the real skinned mesh (see mesh-colliders.js).
  // They fill the gaps between hand-placed PMX colliders so skirts/hair stop
  // at the actual thigh/waist surface instead of passing through it.
  for (const mc of (opts.meshColliders || mmd.meshColliders) || []) {
    if (!mc || !(mc.radius > 0) || !(mc.half > 0)) continue
    const b = mc.bone
    if (!(b >= 0 && b < n)) continue
    colliders.push({
      bone: b,
      local: mc.local,
      center: mc.center,
      axis: mc.axis || [0, 1, 0],
      radius: mc.radius,
      half: mc.half,
      group: mc.group === undefined ? 0 : mc.group,
      mask: mc.mask === undefined ? 0xffff : mc.mask,
      role: 'mesh',
    })
  }

  // Optional plane colliders (VRM-style): the spring point is kept on the
  // positive side of the plane by radius + hitRadius. Planes are useful for
  // flat backstops (table/floor/large cloth panels) where a capsule is a poor fit.
  for (const pc of (opts.planeColliders || mmd.planeColliders) || []) {
    if (!pc || !(pc.radius >= 0)) continue
    const b = pc.bone
    if (!(b >= 0 && b < n)) continue
    colliders.push({
      bone: b,
      local: pc.local || [0, 0, 0],
      center: pc.center || pos[b],
      normal: unit3(pc.normal || [0, 1, 0]),
      axis: [0, 1, 0],
      radius: pc.radius || 0,
      half: 0,
      group: pc.group === undefined ? 0 : pc.group,
      mask: pc.mask === undefined ? 0xffff : pc.mask,
      role: 'plane',
      plane: true,
    })
  }

  // Most PMX files only put colliders on the torso/legs, so a skirt panel can
  // pass straight through a hand in long motions that are not pre-baked. Add a
  // synthetic kinematic sphere at each hand unless one already exists.
  for (const name of ['左手首', '右手首']) {
    const b = bones.findIndex(bone => bone && bone.name === name)
    if (b < 0) continue
    const radius = 0.028 * height
    const existing = colliders.filter(col => col.bone === b)
    if (existing.length) {
      // Some models ship a tiny wrist collider (r≈0.13) that a skirt panel
      // ignores; grow it to a hand-sized sphere instead of adding a second.
      for (const col of existing) col.radius = Math.max(col.radius, radius)
      continue
    }
    colliders.push({
      bone: b,
      local: [0, 0, 0],
      center: [pos[b][0], pos[b][1], pos[b][2]],
      axis: [0, 1, 0],
      radius,
      half: 0,
      group: 0,
      mask: 0xffff,
      role: 'hand',
    })
  }

  // ---- attach colliders to chains, and keep the resting pose collision-free
  for (const chain of chains) {
    const allowed = []
    for (let ci = 0; ci < colliders.length; ci++) {
      const col = colliders[ci]
      if (!((chain.mask >> col.group) & 1)) continue
      if (!((col.mask >> chain.group) & 1)) continue
      const other = limbOf(col.role)
      if (chain.limb && other && other.side === chain.limb.side && other.kind === chain.limb.kind) continue
      if (chain.anchor === 'head' && other && other.kind === 'arm') continue
      allowed.push(ci)
    }

    // Drop a collider that a joint already sits inside at rest: colliding with it
    // would push the chain out on the very first frame (the "skirt flies open"
    // failure), so that chain simply ignores this shape.
    const kept = allowed.filter(ci => chain.joints.every(joint => restClearance(joint.head, colliders[ci]) > 0))
    if (!kept.length) continue
    for (const joint of chain.joints) {
      let tightest = joint.hitRadius
      for (const ci of kept) tightest = Math.min(tightest, restClearance(joint.head, colliders[ci]) * 0.85)
      joint.hitRadius = Math.max(0.002, tightest)
      joint.colliders = kept
    }
  }

  const joints = chains.reduce((sum, c) => sum + c.joints.length, 0)
  return {
    chains,
    colliders,
    stats: { chains: chains.length, joints, colliders: colliders.length, skipped },
  }
}

/** Distance from a point to a collider surface in model space (negative = inside). */
function restClearance(point, collider) {
  const c = collider.center
  let q = c
  if (collider.half > 0) {
    const a = collider.axis
    const d = (point[0] - c[0]) * a[0] + (point[1] - c[1]) * a[1] + (point[2] - c[2]) * a[2]
    const t = Math.max(-collider.half, Math.min(collider.half, d))
    q = [c[0] + a[0] * t, c[1] + a[1] * t, c[2] + a[2] * t]
  }
  const dx = point[0] - q[0]
  const dy = point[1] - q[1]
  const dz = point[2] - q[2]
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - collider.radius
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

/**
 * Verlet springs over the rig built above.
 *
 * Each joint keeps its own tail in world space. Every frame the tail is carried
 * by the bone's rotation, pushed by gravity, pulled back toward the rest
 * direction *of the parent* (never of the joint itself: reading back its own
 * sprung rotation makes the chain drift apart within seconds), then pushed out
 * of the colliders. The bone is finally rotated so it points at the tail.
 *
 * @param {object} THREE the three.js namespace of the page
 * @param {object} rig   result of buildSpringRig
 * @param {Array}  bones skeleton bones, indexed like the bones given to buildSpringRig
 */
export function createSpringSolver(THREE, rig, bones) {
  const { Vector3, Quaternion } = THREE

  const head = new Vector3()
  const qWorld = new Quaternion()
  const qDelta = new Quaternion()
  const qParent = new Quaternion()
  const qInv = new Quaternion()
  const swing = new Quaternion()
  const v = new Vector3()
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  const restDir = new Vector3()
  const toDir = new Vector3()

  const joints = []
  rig.chains.forEach((chain, chainIndex) => {
    chain.phase = chainIndex * 0.73
    for (const def of chain.joints) {
      joints.push({
        def,
        chain,
        bone: bones[def.bone],
        length: def.length,
        axis: new Vector3(def.axis[0], def.axis[1], def.axis[2]),
        current: new Vector3(),
        previous: new Vector3(),
        prevHead: new Vector3(),
        prevQuat: new Quaternion(),
        restLocal: bones[def.bone] ? bones[def.bone].quaternion.clone() : new Quaternion(),
      })
    }
  })

  const colliders = rig.colliders.map(col => ({
    ...col,
    worldCenter: new Vector3(),
    worldAxis: new Vector3(0, 1, 0),
    worldNormal: new Vector3(0, 1, 0),
  }))

  const solver = {
    rig,
    joints,
    colliders,
    stats: rig.stats,
    moving: false,
    debug: [],
    /** Optional idle breeze (model units/s^2). Off by default: a constant force on
     *  every joint makes long hair wander, which reads as "the hair is floating". */
    wind: 0,
    clock: 0,

    reset() {
      for (const j of joints) {
        const bone = j.bone
        if (!bone) continue
        // put the bone back first: reset() is called after a teleport, and a
        // stale spring pose would otherwise stay baked into the mesh
        bone.quaternion.copy(j.restLocal)
        bone.updateWorldMatrix(true, false)
        head.setFromMatrixPosition(bone.matrixWorld)
        qParent.identity()
        if (bone.parent) bone.parent.getWorldQuaternion(qParent)
        j.current.copy(j.axis).applyQuaternion(qParent).multiplyScalar(j.length).add(head)
        j.previous.copy(j.current)
        j.prevHead.copy(head)
        j.prevQuat.copy(qParent).multiply(bone.quaternion)
      }
      for (const col of colliders) this._place(col)
      this.moving = false
    },

    _place(col) {
      const bone = bones[col.bone]
      if (!bone) return
      bone.updateWorldMatrix(true, false)
      const m = bone.matrixWorld
      col.worldCenter.set(col.local[0], col.local[1], col.local[2]).applyMatrix4(m)
      col.worldAxis.set(col.axis[0], col.axis[1], col.axis[2]).transformDirection(m).normalize()
      if (col.plane) {
        col.worldNormal.set(col.normal[0], col.normal[1], col.normal[2]).transformDirection(m).normalize()
      }
    },

    update(dt) {
      const total = Math.min(Math.max(dt, 0), 1 / 30)
      if (total <= 0) return
      // Two substeps at 30 Hz: collision push-out and the leash cap are applied
      // twice per output frame, which stops fast skirt/hair motion from
      // tunnelling through a collider between frames.
      const steps = total > 1 / 45 ? 2 : 1
      for (let i = 0; i < steps; i += 1) this._step(total / steps)
    },

    _step(step) {
      this.clock += step
      this.debug.length = 0
      for (const col of colliders) this._place(col)

      let moved = 0
      for (const j of joints) {
        const bone = j.bone
        if (!bone) continue
        bone.updateWorldMatrix(true, false)
        head.setFromMatrixPosition(bone.matrixWorld)
        qWorld.setFromRotationMatrix(bone.matrixWorld)
        qParent.identity()
        if (bone.parent) bone.parent.getWorldQuaternion(qParent)

        // 1. carry the tail with the bone's own rotation and translation
        qInv.copy(j.prevQuat).invert()
        qDelta.copy(qWorld).multiply(qInv)
        v.copy(j.current).sub(j.prevHead).applyQuaternion(qDelta)
        j.current.copy(head).add(v)

        // 2. Verlet: keep (1 - drag) of the last movement, add gravity. The
        // velocity is capped so one bad frame cannot ring forever.
        a.copy(j.current).sub(j.previous).multiplyScalar(1 - j.def.drag)
        const speed = a.length()
        const maxSpeed = j.length * 0.6
        if (speed > maxSpeed) a.multiplyScalar(maxSpeed / speed)
        b.copy(j.current).add(a)
        b.y -= j.def.gravity * step * step
        if (this.wind && !j.chain.lower) {
          // one phase per CHAIN, not per joint: joints pushed in different
          // directions make a chain snake, which looks like the hair is alive
          // in the wrong way
          const w = this.wind * step * step
          b.x += Math.sin(this.clock * 0.9 + j.chain.phase) * w
          b.z += Math.cos(this.clock * 0.63 + j.chain.phase * 1.3) * w * 0.7
        }

        // 3. spring toward the rest direction of the PARENT frame.
        // Progressive: soft near the rest pose, much harder the further the joint
        // has wandered, so idle motion stays subtle and nothing ever flies out.
        restDir.copy(j.axis).applyQuaternion(qParent)
        v.copy(b).sub(head).normalize()
        const angle = Math.acos(Math.min(1, Math.max(-1, v.dot(restDir))))
        const stiff = j.def.stiffness * (1 + 6 * Math.min(1, angle / 1.2))
        c.copy(restDir).multiplyScalar(j.length).add(head)
        b.lerp(c, 1 - Math.exp(-stiff * step))

        // 4. push out of the colliders
        for (const ci of j.def.colliders) {
          const col = colliders[ci]
          if (col.plane) {
            c.copy(b).sub(col.worldCenter)
            const distance = c.dot(col.worldNormal) - (col.radius + j.def.hitRadius)
            if (distance < 0) b.addScaledVector(col.worldNormal, -distance)
            continue
          }
          c.copy(b).sub(col.worldCenter)
          if (col.half > 0) {
            const t = Math.max(-col.half, Math.min(col.half, c.dot(col.worldAxis)))
            c.copy(b).sub(col.worldCenter).addScaledVector(col.worldAxis, -t)
          }
          const dist = c.length()
          const need = col.radius + j.def.hitRadius
          if (dist > 1e-6 && dist < need) b.addScaledVector(c.divideScalar(dist), need - dist)
        }

        // 4b. VRM-style cone limit around the rest direction: collision and
        // spring force may swing a joint far past its natural cone, which is
        // where skirts/hair tunnel into the body. Clamp the direction instead of
        // relying on stiffness alone.
        if (j.def.limit > 0 && j.def.limit < Math.PI) {
          toDir.copy(b).sub(head)
          const lengthToB = toDir.length()
          if (lengthToB > 1e-6) {
            toDir.divideScalar(lengthToB)
            const cosine = Math.min(1, Math.max(-1, toDir.dot(restDir)))
            const angleFromRest = Math.acos(cosine)
            if (angleFromRest > j.def.limit) {
              if (angleFromRest > Math.PI - 1e-3) {
                v.set(0, 1, 0).cross(restDir)
                if (v.lengthSq() < 1e-6) v.set(1, 0, 0).cross(restDir)
              } else {
                v.copy(toDir).cross(restDir)
              }
              v.normalize()
              toDir.applyAxisAngle(v, angleFromRest - j.def.limit)
              b.copy(head).addScaledVector(toDir, lengthToB)
            }
          }
        }

        // 5. keep the joint on its leash: at most ~2 segments from the head, and
        // at most most-of-a-segment of travel per step, so constraints can never
        // pump energy back into the spring
        c.copy(b).sub(head)
        const dist = c.length()
        const limit = j.length * 2.2
        if (this.debug.length < 6 && dist > j.length * 1.4) {
          this.debug.push({ bone: bone.name, dist, len: j.length, head: head.toArray(), cur: j.current.toArray(), b: b.toArray() })
        }
        if (!(dist > 1e-5)) {
          b.copy(j.current)
        } else if (dist > limit || !Number.isFinite(dist)) {
          b.copy(head).add(c.setLength(limit))
        }
        c.copy(b).sub(j.current)
        const travel = c.length()
        const maxTravel = j.length * 0.8
        if (travel > maxTravel) b.copy(j.current).add(c.multiplyScalar(maxTravel / travel))

        // 6. point the bone at the new tail, expressed in the parent's frame
        qInv.copy(qParent).invert()
        toDir.copy(b).sub(head).applyQuaternion(qInv).normalize()
        if (!Number.isFinite(toDir.x) || toDir.lengthSq() < 1e-8) {
          j.previous.copy(j.current)
          continue
        }
        swing.setFromUnitVectors(j.axis, toDir)
        bone.quaternion.copy(swing)
        bone.updateWorldMatrix(false, false)

        moved += b.distanceTo(j.current)
        j.previous.copy(j.current)
        j.current.copy(b)
        j.prevHead.copy(head)
        j.prevQuat.copy(qParent).multiply(swing)
      }
      this.moving = moved > 1e-4
    },

    /** Largest deviation from the rest direction, in radians — for QA. */
    maxDeviation() {
      let worst = 0
      for (const j of joints) {
        if (!j.bone) continue
        qParent.identity()
        if (j.bone.parent) j.bone.parent.getWorldQuaternion(qParent)
        const rest = j.axis.clone().applyQuaternion(qParent).normalize()
        const dir = j.current.clone().sub(j.prevHead).normalize()
        const dot = Math.min(1, Math.max(-1, dir.dot(rest)))
        worst = Math.max(worst, Math.acos(dot))
      }
      return worst
    },
  }

  solver.reset()
  return solver
}
