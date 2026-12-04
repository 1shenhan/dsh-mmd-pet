/**
 * dsh-mmd-pet stage.
 *
 * Renders one PMX model inside the sidebar tab and drives it procedurally:
 *   - idle: breathing, pointer-follow, spring-bone hair/skirt, blinking
 *   - expressions: recipes resolved against the model's own morph list
 *   - actions: short scripted timelines; ♫ motions play a real .vmd clip
 *   - physics: spring bones for idle, ammo.js + MMDAnimationHelper for .vmd
 *
 * Everything is optional-guarded: a missing rig part or asset degrades to a
 * simpler behaviour instead of breaking the page.
 */
import * as THREE from 'three'
import { MMDLoader } from './lib/loaders/MMDLoader.js'
import { MMDAnimationHelper } from './lib/animation/MMDAnimationHelper.js'
import { resolveEmotions } from './mmlib/emotion.js'
import { resolveRoles } from './mmlib/humanoid.js'
import { buildSpringRig, createSpringSolver } from './mmlib/spring.js'
import { buildMeshColliders } from './mmlib/mesh-colliders.js'

const params = new URLSearchParams(location.search)
const modelId = params.get('model') || ''
const DEBUG = params.get('debug') === '1'

const canvas = document.getElementById('c')
const hud = document.getElementById('hud')
const sayEl = document.getElementById('say')
const statusEl = document.getElementById('status')
const statusText = document.getElementById('statusText')
const statusDetail = document.getElementById('statusDetail')

function progress(text, detail) {
  if (!statusEl) return
  statusEl.classList.remove('done', 'error')
  if (statusText) statusText.textContent = text
  if (statusDetail) statusDetail.textContent = detail || ''
}

const CONFIG_HINT = '把 models.json 放进插件配置的 root 目录（默认 $DSH_HOME/storages/mmd-pet-models 或 ~/mmd-models），或在 cordis.patch.yml 里把 root 指到模型目录。'

function fail(message, detail) {
  if (typeof window.__mmdFail === 'function') return window.__mmdFail(message, detail)
  progress(message, detail)
  if (statusEl) statusEl.classList.add('error')
}

/** Failure that is worth pointing at the model folder configuration. */
function failWithHint(message, detail) {
  fail(message, (detail || '') + (detail ? '\n\n' : '') + CONFIG_HINT)
}

function ready() {
  if (statusEl) statusEl.classList.add('done')
}

function boot() {
  return new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
}

let renderer
try {
  renderer = boot()
} catch (error) {
  fail('这个页面拿不到 WebGL', String(error && error.message ? error.message : error))
  throw error
}
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
renderer.setClearColor(0x000000, 0)

window.addEventListener('error', event => {
  fail('脚本出错', String(event.message || event.error || ''))
})

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 2000)

scene.add(new THREE.HemisphereLight(0xffffff, 0x5a5f78, 1.15))
const key = new THREE.DirectionalLight(0xffffff, 1.35)
key.position.set(4, 9, 7)
scene.add(key)
const rim = new THREE.DirectionalLight(0xbfd4ff, 0.55)
rim.position.set(-6, 4, -6)
scene.add(rim)
scene.add(new THREE.AmbientLight(0xffffff, 0.35))

const pivot = new THREE.Group()
scene.add(pivot)

const state = {
  ready: false,
  mesh: null,
  bones: new Map(),
  rest: new Map(),
  morphs: new Map(),
  influences: null,
  height: 1,
  center: new THREE.Vector3(),
  yaw: 0,
  yawTarget: 0,
  roll: 0,
  rollTarget: 0,
  pitch: 0,
  pitchTarget: 0,
  panX: 0,
  panY: 0,
  offsetZ: 0,
  zoom: 1,
  lookX: 0,
  pointer: { x: 0, y: 0 },
  pointerRaw: { x: 0, y: 0 },
  reaction: 0,
  reactionKind: 0,
  blink: 0,
  nextBlink: 2.5,
  mood: 'idle',
  shake: 0,
  action: null,
  motionActive: false,
  motionBaked: false,
  idlePhysics: false,
  physicsIdle: false,
  usingHelper: false,
  extraYaw: 0,
  extraY: 0,
  faceYaw: 0,
  expression: 'neutral',
  expressionIndexes: new Map(),
  expressionBlink: 'auto',
  emotions: [],
  physicsMode: 'spring',
  spring: null,
  springStats: null,
  springHold: false,
  pose: {
    // 大字型：手臂斜向下张开约 40°，两腿略微分开，形成“大”字
    drop: 0.86,
    swing: 0.3,
    arm: { x: 0.72, y: -0.72, z: 0.04 },
    fore: { x: 0.70, y: -0.71, z: 0.05 },
    // 单侧覆盖：默认是「侧身、左肘撑在底边、手托脸」的姿势
    armL: { x: -0.20, y: -0.50, z: 0.05 },
    foreL: { x: -0.20, y: 0.60, z: 0.70 },
    armR: { x: -0.25, y: -0.95, z: 0.05 },
    foreR: { x: -0.20, y: -0.97, z: 0.05 },
    upper: { x: 0.04, y: 0.02, z: 0.10 },
    neck: { x: 0.02, y: -0.03, z: 0.12 },
    head: { x: 0.02, y: -0.12, z: 0.25 },
    wristL: { x: 0.3, y: -1.1, z: -0.5 },
    wristR: { x: 0, y: 0, z: 0 },
    faceYaw: 0,
    ikLeft: true,
    lookY: 0.95,
    lookX: 0,
    zoom: 1.90,
    expression: 'smile',
    // 0 = 腿不动。给大数值时大腿会外张，但不少 PMX 的腿部是 IK/变形骨驱动，
    // 直接转角会把膝盖附近的蒙皮撕开，所以默认关闭。
    spread: 0,
  },
  t0: performance.now(),
  paused: false,
  pauseTimer: 0,
}

const numParam = (key, fallback) => {
  const value = Number.parseFloat(params.get(key))
  return Number.isFinite(value) ? value : fallback
}
state.pose.drop = numParam('drop', state.pose.drop)
state.pose.swing = numParam('swing', state.pose.swing)
state.pose.spread = numParam('spread', state.pose.spread)
state.pose.arm.x = numParam('armx', state.pose.arm.x)
state.pose.arm.y = numParam('army', state.pose.arm.y)
state.pose.arm.z = numParam('armz', state.pose.arm.z)
state.pose.fore.x = numParam('forex', state.pose.fore.x)
state.pose.fore.y = numParam('forey', state.pose.fore.y)
state.pose.fore.z = numParam('forez', state.pose.fore.z)
state.faceYaw = numParam('faceyaw', state.pose.faceYaw)
state.lookY = numParam('looky', state.pose.lookY)
state.lookX = numParam('lookx', state.pose.lookX)
state.zoom = Math.max(0.2, numParam('zoom', state.pose.zoom))
state.defaultExpression = state.pose.expression || 'smile'

window.__mmd = state

const SAYS = [
  '嗯？叫我吗？',
  '我一直在这里呀。',
  '今天也要加油哦。',
  '写代码累了就看看我吧。',
  '这个 bug…我也看不懂。',
  '要不要先喝口水？',
]

// Expression recipes live in mmlib/emotion.js; state.emotions is filled per model.

const ACTIONS = [
  { id: 'wave', icon: '👋', label: '招手', duration: 2400, say: '嗨～' },
  { id: 'nod', icon: '🙂', label: '点头', duration: 1200 },
  { id: 'shake', icon: '🙅', label: '摇头', duration: 1200 },
  { id: 'bow', icon: '🙇', label: '鞠躬', duration: 1700 },
  { id: 'spin', icon: '🌀', label: '转圈', duration: 1600 },
  { id: 'jump', icon: '⤴', label: '跳一下', duration: 900 },
  { id: 'stretch', icon: '🙆', label: '伸懒腰', duration: 2200 },
]

function resetPhysics() {
  state.physAcc = 0
  if (state.spring) {
    try {
      state.mesh.updateMatrixWorld(true)
      state.spring.reset()
    } catch (error) {
      void error
    }
  }
  if (!helper) return
  try {
    if (state.restBones) {
      for (const item of state.restBones) {
        item.bone.position.copy(item.position)
        item.bone.quaternion.copy(item.quaternion)
      }
      state.mesh.updateMatrixWorld(true)
    }
    for (const item of helper.objects || []) {
      if (item && item.physics) item.physics.reset()
    }
  } catch (error) {
    void error
  }
}

function transformsMoving() {
  return Math.abs(state.yawTarget - state.yaw) > 0.004
    || Math.abs(state.rollTarget - state.roll) > 0.004
    || Math.abs(state.pitchTarget - state.pitch) > 0.004
}

function stepPhysics(dt) {
  if (!helper) return
  // Moving the whole model teleports every kinematic body; stepping while it moves
  // pumps energy into the simulated hair, so the simulation pauses until it settles.
  if (state.drag || transformsMoving()) {
    state.physAcc = 0
    return
  }
  state.physAcc = Math.min((state.physAcc || 0) + dt, 0.12)
  const step = 1 / 65
  let steps = 0
  while (state.physAcc >= step && steps < 2) {
    helper.update(step)
    state.physAcc -= step
    steps += 1
  }
}

function playAction(id) {
  const found = ACTIONS.find(item => item.id === id)
  if (!found) return
  if (state.motionActive) stopMotion()
  state.action = { id: found.id, start: performance.now(), duration: found.duration }
  if (found.say) say(found.say, 1800)
}

let motionMixer = null
let motionAction = null
let helper = null
let ammoLoading = null
let ammoReady = false

function loadAmmo() {
  if (ammoReady) return Promise.resolve()
  if (ammoLoading) return ammoLoading
  ammoLoading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = './lib/ammo.wasm.js'
    script.onload = () => {
      try {
        Ammo().then(lib => {
          window.Ammo = lib
          ammoReady = true
          resolve()
        }).catch(reject)
      } catch (error) {
        reject(error)
      }
    }
    script.onerror = () => reject(new Error('ammo.js 加载失败'))
    document.head.append(script)
  })
  return ammoLoading
}

function stopMotion() {
  state.motionActive = false
  state.motionStarted = 0
  state.motionBaked = false
  if (helper && state.usingHelper) {
    try {
      helper.remove(state.mesh)
    } catch (error) {
      void error
    }
  }
  state.usingHelper = false
  if (motionAction) {
    motionAction.stop()
    motionAction = null
  }
  // A finished clip leaves the rig on its last frame; put it back on the rest pose
  // so the procedural idle takes over cleanly.
  resetPhysics()
  enableIdlePhysics()
}

function setIdleBodyFilter(hairOnly) {
  if (!state.mesh || !state.mesh.geometry.userData.MMD) return
  const MMD = state.mesh.geometry.userData.MMD
  if (!state.physicsBackup) {
    state.physicsBackup = { bodies: MMD.rigidBodies, constraints: MMD.constraints }
  }
  const backup = state.physicsBackup
  if (!hairOnly) {
    MMD.rigidBodies = backup.bodies
    MMD.constraints = backup.constraints
    return
  }
  const bones = state.mesh.skeleton.bones
  const keep = []
  const remap = new Map()
  backup.bodies.forEach((rb, index) => {
    const bone = bones[rb.boneIndex]
    const name = bone ? bone.name : ''
    if (/Dress|Skirt|Cloth|スカート|裙/i.test(name)) return
    remap.set(index, keep.length)
    keep.push(rb)
  })
  const constraints = []
  for (const constraint of backup.constraints) {
    const a = remap.get(constraint.rigidBodyIndex1)
    const b = remap.get(constraint.rigidBodyIndex2)
    if (a === undefined || b === undefined) continue
    constraints.push({ ...constraint, rigidBodyIndex1: a, rigidBodyIndex2: b })
  }
  MMD.rigidBodies = keep
  MMD.constraints = constraints
}

function enableIdlePhysics() {
  if (!state.physicsIdle) return
  if (!ammoReady || !helper || !state.mesh || state.motionActive) return
  try {
    setIdleBodyFilter(true)
    helper.add(state.mesh, { physics: true })
    state.idlePhysics = true
  } catch (error) {
    state.idlePhysics = false
  }
}

function playMotion(input) {
  const item = typeof input === 'string' ? { url: input } : (input || {})
  const url = item.url
  if (!state.mesh || !url) return
  if (state.action) state.action = null
  if (!motionMixer) motionMixer = new THREE.AnimationMixer(state.mesh)
  progress('加载动作…', url)
  loader.loadAnimation(url, state.mesh, clip => {
    ready()
    // MMD clips address bones as ".bones[NAME]", which no scene node answers.
    for (const track of clip.tracks) {
      const match = /^\.bones\[(.+)\]\.(.+)$/.exec(track.name)
      if (match) track.name = match[1] + '.' + match[2]
    }
    stopMotion()
    state.motionBaked = item.baked === true
    state.motionDuration = clip.duration
    state.motionStarted = performance.now()
    state.motionActive = true
    state.usingHelper = false
    // 舞蹈里的头发/裙摆默认交给弹簧骨：PMX 自带的刚体链在这个模型上被 ammo
    // 一碰就炸（实测 3~4 秒翻转 3 rad），头发会像被吹散一样乱飘。
    // 只有用户在 ⚙ 里显式选了 ammo 才走真刚体。
    const useAmmo = state.physicsMode === 'ammo' && !state.motionBaked
    state.usingAmmoMotion = useAmmo

    const prepare = useAmmo ? loadAmmo() : Promise.resolve()
    prepare.then(() => {
      if (!helper) helper = new MMDAnimationHelper({ afterglow: 2.0, sync: false })
      if (state.idlePhysics) {
        helper.remove(state.mesh)
        state.idlePhysics = false
      }
      setIdleBodyFilter(false)
      helper.add(state.mesh, { animation: clip, physics: useAmmo })
      state.usingHelper = true
    }).catch(error => {
      void error
      if (!motionMixer) motionMixer = new THREE.AnimationMixer(state.mesh)
      motionAction = motionMixer.clipAction(clip)
      motionAction.reset()
      motionAction.setLoop(THREE.LoopOnce, 1)
      motionAction.clampWhenFinished = true
      motionAction.play()
    })
  }, undefined, error => {
    fail('动作加载失败', String(error && error.message ? error.message : error) + '\n' + url)
  })
}

function buildMotionBar(motions) {
  const bar = document.getElementById('motions')
  if (!bar) return
  bar.innerHTML = ''
  const list = (motions || []).filter(motion => !motion.model || motion.model === modelId)
  if (!list.length) return
  for (const motion of list) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = '♫'
    button.title = motion.title || motion.id
    button.addEventListener('click', () => playMotion(motion))
    bar.append(button)
  }
}

/** Debug/QA: jump the current VMD to a time (seconds) without restarting it. */
function seekMotion(seconds) {
  if (!state.motionActive || !state.usingHelper || !helper) return false
  const objects = helper.objects && helper.objects.get(state.mesh)
  const mixer = objects && objects.mixer
  if (!mixer) return false
  const time = Math.max(0, Math.min((state.motionDuration || 0) - 1e-3, Number(seconds) || 0))
  mixer.setTime(time)
  state.motionStarted = performance.now() - time * 1000
  return true
}

function log(text) {
  if (!DEBUG) return
  hud.style.display = 'block'
  hud.textContent = text
}

function say(text, ms = 2600) {
  sayEl.textContent = text
  sayEl.classList.add('on')
  clearTimeout(say._t)
  say._t = setTimeout(() => sayEl.classList.remove('on'), ms)
}

function boneNameMap(mesh) {
  const map = new Map()
  const bones = mesh.skeleton && mesh.skeleton.bones ? mesh.skeleton.bones : []
  for (const bone of bones) {
    if (!map.has(bone.name)) map.set(bone.name, bone)
  }
  return map
}

const BONE_ALIASES = {
  head: ['頭', '头', 'head'],
  neck: ['首', 'neck'],
  upper: ['上半身2', '上半身', 'upper'],
  spine: ['上半身', '上半身1', 'spine'],
  center: ['センター', 'center'],
  armL: ['左腕', 'arm_L'],
  armR: ['右腕', 'arm_R'],
  elbowL: ['左ひじ', '左肘'],
  elbowR: ['右ひじ', '右肘'],
  wristL: ['左手首'],
  wristR: ['右手首'],
}

function pick(map, key) {
  for (const name of BONE_ALIASES[key] || []) {
    const bone = map.get(name)
    if (bone) return bone
  }
  return null
}

const _v1 = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _target = new THREE.Vector3()
const _q1 = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _q3 = new THREE.Quaternion()

function restAim(bone, child) {
  if (!bone || !child) return null
  bone.updateWorldMatrix(true, false)
  child.updateWorldMatrix(true, false)
  const quat = new THREE.Quaternion()
  bone.getWorldQuaternion(quat)
  bone.getWorldPosition(_v1)
  child.getWorldPosition(_v2)
  const dir = _v2.clone().sub(_v1)
  if (dir.lengthSq() < 1e-8) return null
  return { quat, dir: dir.normalize() }
}

function aim(bone, rest, target) {
  if (!bone || !rest) return
  const parent = bone.parent
  if (!parent) return
  parent.getWorldQuaternion(_q1)
  // Work in the model's own frame (after yaw and roll) so the pose follows every tilt.
  if (state.mesh) state.mesh.getWorldQuaternion(_q3)
  else _q3.copy(pivot.quaternion)
  _q1.premultiply(_q3.invert())
  const delta = new THREE.Quaternion().setFromUnitVectors(rest.dir, _v2.copy(target).normalize())
  _q2.copy(rest.quat)
  delta.multiply(_q2)
  bone.quaternion.copy(_q1.invert().multiply(delta))
}

function setExpression(id) {
  const list = state.emotions || []
  const found = list.find(item => item.id === id) || list[0]
  if (!found) return
  state.expression = found.id
  state.expressionIndexes = found.weights
  state.expressionBlink = found.blink || 'auto'
  const bar = document.getElementById('faces')
  if (bar) {
    for (const button of bar.querySelectorAll('button')) {
      button.classList.toggle('active', button.dataset.expression === found.id)
    }
  }
}

function buildExpressionBar() {
  const bar = document.getElementById('faces')
  if (!bar) return
  bar.innerHTML = ''
  const list = state.emotions || []
  if (!list.length) return
  for (const item of list) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = item.icon
    button.title = item.used && item.used.length ? item.label + '（' + item.used.join(' + ') + '）' : item.label
    button.dataset.expression = item.id
    button.addEventListener('click', () => setExpression(item.id))
    bar.append(button)
  }
  document.getElementById('facesWrap')?.classList.add('on')
  setExpression(state.defaultExpression || 'smile')
}

/**
 * The expression bar at the bottom can be resized by dragging its grip
 * (double-click resets). The size is per browser, not per model.
 */
function wireFacesResize() {
  const wrap = document.getElementById('facesWrap')
  const grip = document.getElementById('facesGrip')
  if (!wrap || !grip) return
  const KEY = 'mmd-pet.faceSize'
  const DEFAULT = 28
  const MIN = 24
  const MAX = 64
  const clampSize = value => Math.min(MAX, Math.max(MIN, value))
  const saved = Number(localStorage.getItem(KEY))
  let size = Number.isFinite(saved) && saved >= MIN && saved <= MAX ? saved : DEFAULT
  const apply = value => {
    size = clampSize(value)
    wrap.style.setProperty('--face-size', size + 'px')
  }
  apply(size)
  let drag = null
  grip.addEventListener('pointerdown', event => {
    event.preventDefault()
    drag = { y: event.clientY, size }
    try { grip.setPointerCapture?.(event.pointerId) } catch { /* synthetic pointers */ }
  })
  grip.addEventListener('pointermove', event => {
    if (!drag) return
    apply(drag.size + (drag.y - event.clientY))
  })
  const end = () => {
    if (!drag) return
    drag = null
    localStorage.setItem(KEY, String(Math.round(size)))
  }
  grip.addEventListener('pointerup', end)
  grip.addEventListener('pointercancel', end)
  grip.addEventListener('dblclick', () => {
    apply(DEFAULT)
    localStorage.setItem(KEY, String(DEFAULT))
  })
}

function morphIndex(names) {
  for (const name of names) {
    const i = state.morphs.get(name)
    if (i !== undefined) return i
  }
  return -1
}

/**
 * How far one morph moves the mesh. MMDLoader builds a target for every morph in
 * the file, including bone / material / UV morphs that draw nothing; driving
 * those would silently do nothing (and would keep an emotion button alive that
 * has no effect). The full scan is fine because we only do it for the handful of
 * morphs the recipes actually picked.
 */
function morphAmplitude(mesh, index) {
  const geo = mesh.geometry
  const base = geo.attributes.position.array
  const attr = geo.morphAttributes.position && geo.morphAttributes.position[index]
  const arr = attr && attr.array
  if (!arr) return 0
  let max = 0
  for (let k = 0; k < base.length; k += 1) {
    const d = Math.abs(arr[k] - base[k])
    if (d > max) max = d
  }
  return max
}

/** Sparse per-vertex deltas for one morph, used to detect double-applied faces. */
function morphDeltaSampler(mesh) {
  const geo = mesh.geometry
  const base = geo.attributes.position.array
  const attrs = geo.morphAttributes.position || []
  const verts = base.length / 3
  const stride = Math.max(1, Math.floor(verts / 900))
  return index => {
    const out = new Map()
    const arr = attrs[index] && attrs[index].array
    if (!arr) return out
    for (let v = 0; v < verts; v += stride) {
      const k = v * 3
      const dx = arr[k] - base[k]
      const dy = arr[k + 1] - base[k + 1]
      const dz = arr[k + 2] - base[k + 2]
      if (dx || dy || dz) out.set(v, [dx, dy, dz])
    }
    return out
  }
}

const loader = new MMDLoader()
let modelUrl = ''

async function resolveModel() {
  progress('读取模型清单…')
  const res = await fetch('/mmd-pet/api/manifest', { cache: 'no-store' })
  if (!res.ok) throw new Error('清单请求失败 HTTP ' + res.status)
  const data = await res.json()
  const list = data.models || []
  if (!list.length) throw new Error('models.json 里没有模型')
  state.motions = data.motions || []
  buildMotionBar(state.motions)
  buildPicker(list)
  const item = list.find(m => m.id === modelId) || list[0]
  return item
}

function buildPicker(list) {
  if (list.length < 2) return
  const bar = document.createElement('div')
  bar.style.cssText = 'position:fixed;left:8px;top:8px;z-index:5;font:12px ui-sans-serif,system-ui,"Microsoft YaHei",sans-serif;'
  const select = document.createElement('select')
  select.style.cssText = 'padding:2px 6px;border-radius:6px;border:1px solid rgba(127,127,127,.35);background:rgba(255,255,255,.8);color:#222;font:inherit;cursor:pointer;'
  for (const model of list) {
    const option = document.createElement('option')
    option.value = model.id
    option.textContent = model.title || model.id
    if (model.id === modelId) option.selected = true
    select.append(option)
  }
  select.addEventListener('change', () => {
    const next = new URL(location.href)
    next.searchParams.set('model', select.value)
    location.replace(next.toString())
  })
  bar.append(select)
  document.body.append(bar)
}

function fit(mesh) {
  mesh.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(mesh)
  const size = new THREE.Vector3()
  box.getSize(size)
  state.height = Math.max(size.y, 0.001)
  state.width = Math.max(size.x, 0.001)
  state.center.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2)

  pivot.position.set(-state.center.x, -state.center.y, -state.center.z)
  state.radius = Math.max(size.x, size.y) * 0.5

  const dist = computeBaseDistance()
  camera.position.set(0, state.height * 0.58, dist)
  camera.lookAt(state.lookX || 0, state.height * (state.lookY || 0.56), 0)
  state.baseDist = dist
}

/**
 * Distance that fits both the height and the width into the viewport. The old
 * height-only formula clipped the model in the narrow sidebar tab.
 */
function computeBaseDistance() {
  const fov = THREE.MathUtils.degToRad(camera.fov)
  const tan = Math.tan(fov / 2)
  const aspect = Math.max(camera.aspect || 1, 0.2)
  const vertical = (state.height * 0.5) / tan
  const horizontal = (state.width || state.height) * 0.5 / (tan * aspect)
  return Math.max(vertical, horizontal) * 1.12
}

function start(item) {
  modelUrl = item.url
  if (item.pose && typeof item.pose === 'object') {
    for (const key of ['drop', 'swing', 'spread']) {
      const value = Number(item.pose[key])
      if (Number.isFinite(value)) state.pose[key] = value
    }
    for (const key of ['arm', 'fore']) {
      const dir = item.pose[key]
      if (dir && typeof dir === 'object') Object.assign(state.pose[key], dir)
    }
    for (const key of ['armL', 'foreL', 'armR', 'foreR', 'upper', 'neck', 'head', 'wristL', 'wristR']) {
      const value = item.pose[key]
      if (value && typeof value === 'object') state.pose[key] = { ...(state.pose[key] || {}), ...value }
    }
    if (item.pose.armL || item.pose.foreL || item.pose.arm || item.pose.fore) {
      state.pose.ikLeft = false
    }
    if (typeof item.pose.ikLeft === 'boolean') state.pose.ikLeft = item.pose.ikLeft
    for (const key of ['faceYaw', 'lookX', 'lookY', 'zoom']) {
      const value = Number(item.pose[key])
      if (Number.isFinite(value)) state[key] = value
    }
    if (typeof item.pose.expression === 'string') {
      state.defaultExpression = item.pose.expression
      state.expression = item.pose.expression
    }
  }
  progress('加载 ' + (item.title || item.id) + '…', item.url)
  loader.load(
    modelUrl,
    mesh => {
      state.mesh = mesh
      state.bones = boneNameMap(mesh)
      // Skeleton semantics for any rig: MMD names, Mixamo/VRoid/Unity names and
      // the usual Chinese spelling all resolve to the same roles.
      const skeletonBones = mesh.skeleton && mesh.skeleton.bones ? mesh.skeleton.bones : []
      const roleIndex = resolveRoles(skeletonBones.map(bone => bone.name)).indexOf
      const byRole = role => (roleIndex[role] === undefined ? null : skeletonBones[roleIndex[role]])
      state.centerBase = (pick(state.bones, 'center') || { position: { y: 0 } }).position.y
      for (const [name, bone] of state.bones) {
        const rest = bone.quaternion.clone()
        state.rest.set(bone, rest)
        bone.userData.restQuat = rest
      }
      state.refs = {
        upper: byRole('upper') || pick(state.bones, 'upper'),
        neck: byRole('neck') || pick(state.bones, 'neck'),
        head: byRole('head') || pick(state.bones, 'head'),
        center: pick(state.bones, 'center'),
        armL: byRole('leftUpperArm') || pick(state.bones, 'armL'),
        armR: byRole('rightUpperArm') || pick(state.bones, 'armR'),
        elbowL: byRole('leftLowerArm') || pick(state.bones, 'elbowL'),
        elbowR: byRole('rightLowerArm') || pick(state.bones, 'elbowR'),
      }
      const targets = mesh.geometry.morphTargets || []
      targets.forEach((m, i) => {
        if (m && m.name) state.morphs.set(m.name, i)
      })
      state.influences = mesh.morphTargetInfluences || null

      // Expressions are resolved against the morphs this model really has, so a
      // different PMX keeps its button set and each emotion lands on the whole
      // face (brow + eyes + mouth) instead of a single panel.
      const sampler = morphDeltaSampler(mesh)
      const resolved = resolveEmotions(
        targets.map((m, i) => ({ name: m && m.name ? m.name : 'morph' + i, index: i })),
        sampler,
      )
      const ampCache = new Map()
      const ampsOf = index => {
        if (!ampCache.has(index)) ampCache.set(index, morphAmplitude(mesh, index))
        return ampCache.get(index)
      }
      const nameOf = new Map()
      targets.forEach((m, i) => { if (m && m.name) nameOf.set(i, m.name) })
      state.emotions = resolved.entries
        .map(entry => {
          for (const index of [...entry.weights.keys()]) {
            if (ampsOf(index) <= 1e-5) entry.weights.delete(index)
          }
          entry.used = [...entry.weights.keys()].map(index => nameOf.get(index)).filter(Boolean)
          return entry
        })
        .filter(entry => entry.weights.size || !entry.used.length)
      state.blinkIdx = morphIndex(['まばたき', 'blink', '瞬き'])
      state.surpriseIdx = morphIndex(['びっくり'])
      state.smileIdx = morphIndex(['にこり', '笑い', '笑い目'])

      mesh.rotation.y = state.faceYaw
      pivot.add(mesh)
      fit(mesh)

      const tilt = new THREE.Group()
      tilt.position.y = state.height * 0.5
      pivot.add(tilt)
      tilt.add(mesh)
      mesh.position.y = -state.height * 0.5
      state.tilt = tilt
      state.restBones = [...state.bones.values()].map(bone => ({
        bone,
        position: bone.position.clone(),
        quaternion: bone.quaternion.clone(),
      }))
      state.restByBone = new Map(state.restBones.map(item => [item.bone, item]))
      state.swayBones = state.restBones
        .filter(item => /Hair|Tail|Skirt|Dress|スカート|髪/i.test(item.bone.name))
        .slice(0, 90)
      mesh.updateMatrixWorld(true)
      state.headBoundary = buildHeadBoundary(mesh, state.refs.head, state.height)

      // Spring-bone secondary motion: chains and colliders are read out of the
      // PMX rigid bodies, so hair and skirt swing without ammo.js and can never
      // self-destruct the way the rigid-body simulation did.
      const mmd = mesh.geometry.userData && mesh.geometry.userData.MMD
      if (mmd && mmd.rigidBodies && mmd.rigidBodies.length) {
        try {
          const skeleton = mesh.skeleton.bones
          const order = new Map()
          skeleton.forEach((bone, i) => order.set(bone, i))
          const world = new THREE.Vector3()
          mesh.updateMatrixWorld(true)
          const boneList = skeleton.map(bone => {
            bone.getWorldPosition(world)
            // mesh-local, not world: the spring rig must not bake in wherever the
            // pivot happened to be pointing at load time
            mesh.worldToLocal(world)
            return {
              name: bone.name,
              parentIndex: order.has(bone.parent) ? order.get(bone.parent) : -1,
              position: [world.x, world.y, world.z],
            }
          })
          const meshColliders = buildMeshColliders(mesh, state.height)
          const rig = buildSpringRig({
            bones: boneList,
            rigidBodies: mmd.rigidBodies,
            meshColliders,
          }, { height: state.height })
          if (rig.chains.length) {
            state.spring = createSpringSolver(THREE, rig, skeleton)
            state.springStats = rig.stats
          }
        } catch (error) {
          log('spring: ' + (error && error.message ? error.message : String(error)))
        }
      }

      const armL = byRole('leftUpperArm') || pick(state.bones, 'armL')
      const armR = byRole('rightUpperArm') || pick(state.bones, 'armR')
      const elbowBoneL = byRole('leftLowerArm') || pick(state.bones, 'elbowL')
      const elbowBoneR = byRole('rightLowerArm') || pick(state.bones, 'elbowR')
      const wristL = byRole('leftHand') || pick(state.bones, 'wristL')
      const wristR = byRole('rightHand') || pick(state.bones, 'wristR')
    state.armBones = { L: armL, R: armR, FL: elbowBoneL, FR: elbowBoneR }
    state.handBones = { L: wristL, R: wristR }
    mesh.updateMatrixWorld(true)
    const armA = new THREE.Vector3()
    const armB = new THREE.Vector3()
    const armC = new THREE.Vector3()
    state.armLengths = {
      upper: armL && elbowBoneL ? armL.getWorldPosition(armA).distanceTo(elbowBoneL.getWorldPosition(armB)) : 0,
      fore: elbowBoneL && wristL ? elbowBoneL.getWorldPosition(armB).distanceTo(wristL.getWorldPosition(armC)) : 0,
    }
      state.armRest = {
        L: restAim(armL, elbowBoneL),
        R: restAim(armR, elbowBoneR),
        FL: restAim(elbowBoneL, wristL),
        FR: restAim(elbowBoneR, wristR),
      }
      if (!state.armRest.L || !state.armRest.R) state.armBones = null

      // Legs: a small outward splay completes the 大字 shape. Aiming the thigh at
      // its knee keeps this bone-name agnostic (the role table found them).
      const thighL = byRole('leftUpperLeg')
      const thighR = byRole('rightUpperLeg')
      const kneeL = byRole('leftLowerLeg')
      const kneeR = byRole('rightLowerLeg')
      state.legBones = { L: thighL, R: thighR }
      state.legRest = { L: restAim(thighL, kneeL), R: restAim(thighR, kneeR) }
      if (!state.legRest.L || !state.legRest.R) state.legBones = null
      state.ready = true
      ready()
      buildExpressionBar()
      log([
        'model: ' + (item.title || item.id),
        'bones: ' + state.bones.size,
        'morphs: ' + state.morphs.size + ' / influences ' + (state.influences ? state.influences.length : 0),
        'height: ' + state.height.toFixed(2),
        'blink: ' + (state.blinkIdx >= 0 ? 'yes' : 'no'),
        'emotions: ' + (state.emotions ? state.emotions.length : 0) + ' / 9',
        'spring: ' + (state.springStats
          ? state.springStats.chains + ' chains, ' + state.springStats.joints + ' joints, ' + state.springStats.colliders + ' colliders'
          : 'none'),
      ].join('\n'))
      parent.postMessage({ type: 'mmd-pet:ready', id: item.id }, '*')
      say('你好，我是' + (item.title || '千咲') + '。', 3000)
    },
    xhr => {
      if (xhr.total) progress('加载 ' + Math.round(xhr.loaded / xhr.total * 100) + '%', item.url)
    },
    err => {
      const message = err && err.message ? err.message : String(err)
      log('load error: ' + message)
      failWithHint('模型加载失败', message + '\n' + item.url)
      parent.postMessage({ type: 'mmd-pet:error', message }, '*')
    },
  )
}

const tmpQ = new THREE.Quaternion()
const tmpE = new THREE.Euler()
const ikShoulder = new THREE.Vector3()
const ikTarget = new THREE.Vector3()
const ikHead = new THREE.Vector3()
const ikElbow = new THREE.Vector3()
const ikDir1 = new THREE.Vector3()
const ikDir2 = new THREE.Vector3()
const ikPole = new THREE.Vector3()
const ikAxis = new THREE.Vector3()
const ikPerp = new THREE.Vector3()

function rotateBone(bone, x, y, z) {
  if (!bone) return
  const rest = bone.userData.restQuat
  if (!rest) return
  tmpE.set(x, y, z)
  tmpQ.setFromEuler(tmpE)
  bone.quaternion.copy(rest).multiply(tmpQ)
}

/**
 * Analytical two-bone IK for the resting left arm.  A fixed direction pair
 * cannot put the wrist near the chin while keeping the elbow outside the
 * torso on every PMX skeleton, so solve the elbow position and aim both bones
 * at it.  The pole vector points out and forward, which keeps the forearm in
 * front of the chest instead of through it.
 */
function applyLeftArmIK() {
  if (state.motionActive || !state.pose.ikLeft) return
  const upper = state.armBones && state.armBones.L
  const fore = state.armBones && state.armBones.FL
  const hand = state.handBones && state.handBones.L
  const head = state.refs && state.refs.head
  const mesh = state.mesh
  if (!upper || !fore || !hand || !head || !mesh || !state.armLengths) return
  const rest = state.armRest
  if (!rest || !rest.L || !rest.FL) return

  mesh.worldToLocal(upper.getWorldPosition(ikShoulder))
  mesh.worldToLocal(head.getWorldPosition(ikHead))
  ikTarget.copy(ikHead).add(new THREE.Vector3(2.0, -1.7, 1.8))
  ikPole.copy(ikShoulder).add(new THREE.Vector3(2.0, 0.0, 6.0))

  const l1 = state.armLengths.upper
  const l2 = state.armLengths.fore
  // Point the elbow out/forward/down instead of trying to solve both bones
  // analytically: the MMD arm chain contains twist bones between the upper arm
  // and elbow, so a textbook two-bone solution does not land reliably. A fixed
  // forward elbow keeps the forearm in front of the chest.
  ikDir1.set(1.0, -0.4, 2.0).normalize()
  ikElbow.copy(ikShoulder).addScaledVector(ikDir1, l1)
  ikTarget.copy(ikHead).add(new THREE.Vector3(2.0, -1.7, 1.8))
  ikDir2.copy(ikTarget).sub(ikElbow)
  aim(upper, rest.L, ikDir1)
  aim(fore, rest.FL, ikDir2)
}

/**
 * Fit an ellipsoid to the vertices that belong to the head bone. This is a real
 * mesh boundary (not a hand-tuned box), used to push the hands out of the face
 * when the model is turned to profile.
 */
function buildHeadBoundary(mesh, headBone, height) {
  if (!mesh || !headBone || !mesh.skeleton) return null
  const geometry = mesh.geometry
  const position = geometry.attributes.position
  const skinIndex = geometry.attributes.skinIndex
  const skinWeight = geometry.attributes.skinWeight
  if (!position || !skinIndex || !skinWeight) return null
  const bones = mesh.skeleton.bones
  const headIndex = bones.indexOf(headBone)
  if (headIndex < 0) return null
  mesh.updateMatrixWorld(true)
  const inverseHead = new THREE.Matrix4().copy(headBone.matrixWorld).invert()
  const vertex = new THREE.Vector3()
  const min = new THREE.Vector3(Infinity, Infinity, Infinity)
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity)
  let count = 0
  for (let i = 0; i < position.count; i += 1) {
    let weight = 0
    for (let k = 0; k < 4; k += 1) {
      if (skinIndex.getComponent(i, k) === headIndex) weight += skinWeight.getComponent(i, k)
    }
    if (weight < 0.5) continue
    vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverseHead)
    min.min(vertex)
    max.max(vertex)
    count += 1
  }
  if (count < 50) return null
  const center = min.clone().add(max).multiplyScalar(0.5)
  const radii = max.clone().sub(min).multiplyScalar(0.5)
  const margin = Math.max(0.04, (height || 20) * 0.004)
  radii.x = Math.max(radii.x, margin)
  radii.y = Math.max(radii.y, margin)
  radii.z = Math.max(radii.z, margin)
  return { bone: headBone, center, radii, vertices: count }
}

const repulseWorld = new THREE.Vector3()
const repulseLocal = new THREE.Vector3()
const repulseTarget = new THREE.Vector3()
const repulseDelta = new THREE.Vector3()

/**
 * Push each hand bone to the outside of the head ellipsoid when it is inside.
 * Only runs in the procedural idle pose; VMD/baked clips own their bone data.
 */
function applyHeadRepulsion() {
  if (state.motionActive || !state.headBoundary || !state.handBones) return
  const boundary = state.headBoundary
  const head = boundary.bone
  const center = boundary.center
  const radii = boundary.radii
  for (const key of ['L', 'R']) {
    const hand = state.handBones[key]
    if (!hand) continue
    const rest = state.restByBone && state.restByBone.get(hand)
    if (!rest) continue
    hand.position.copy(rest.position)
    hand.updateWorldMatrix(true, false)
    hand.getWorldPosition(repulseWorld)
    repulseLocal.copy(repulseWorld)
    head.worldToLocal(repulseLocal)
    const nx = (repulseLocal.x - center.x) / radii.x
    const ny = (repulseLocal.y - center.y) / radii.y
    const nz = (repulseLocal.z - center.z) / radii.z
    const distance = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (distance >= 1) continue
    const scale = 1.18 / Math.max(distance, 1e-4)
    repulseLocal.sub(center).multiplyScalar(scale).add(center)
    repulseTarget.copy(repulseLocal)
    head.localToWorld(repulseTarget)
    hand.parent.worldToLocal(repulseTarget)
    repulseDelta.copy(repulseTarget).sub(rest.position)
    const limit = (state.height || 20) * 0.15
    if (repulseDelta.length() > limit) repulseDelta.setLength(limit)
    hand.position.copy(rest.position).add(repulseDelta)
    hand.updateWorldMatrix(false, true)
  }
}

function tick() {
  // A hidden tab keeps its iframe mounted, so the host asks us to stop drawing.
  // Poll slowly instead of an idle 60 Hz render loop.
  if (state.paused) {
    if (!state.pauseTimer) {
      state.pauseTimer = setTimeout(() => {
        state.pauseTimer = 0
        requestAnimationFrame(tick)
      }, 300)
    }
    return
  }
  const now = performance.now()
  const t = (now - state.t0) / 1000
  const dt = Math.min(0.1, (now - (state.last || now)) / 1000)
  state.last = now

  if (state.ready && state.motionActive) {
    if (state.usingHelper && helper) {
      stepPhysics(dt)
      if (performance.now() - state.motionStarted > (state.motionDuration || 0) * 1000 + 150) stopMotion()
    } else if (motionMixer && motionAction) {
      motionMixer.update(dt)
      const clip = motionAction.getClip()
      if (motionAction.time >= clip.duration - 1e-3 || !motionAction.isRunning()) stopMotion()
    }
    // 没有 ammo 的舞蹈：头发和裙摆继续由弹簧骨驱动，跟着动作甩但不炸。
    if (state.spring && !(state.usingHelper && state.usingAmmoMotion) && !state.motionBaked) {
      state.mesh.updateMatrixWorld(true)
      state.spring.update(dt)
    }
  }

  if (state.ready && !state.motionActive) {
    const p = state.pointer
    p.x += (state.pointerRaw.x - p.x) * 0.18
    p.y += (state.pointerRaw.y - p.y) * 0.18
    const breath = Math.sin(t * 1.6) * 0.02
    const sway = Math.sin(t * 0.6) * 0.042
    const bob = Math.sin(t * 1.6) * 0.006

    const { upper, neck, head, center, armL, armR, elbowL, elbowR } = state.refs || {}

    let reactX = 0, reactY = 0, reactZ = 0, jump = 0
    let actUpperX = 0, actHeadX = 0, actHeadY = 0, armOverride = null
    state.extraYaw = 0
    state.extraY = 0

    if (state.action) {
      const elapsed = now - state.action.start
      const k = elapsed / state.action.duration
      if (k >= 1) {
        state.action = null
      } else {
        const ease = Math.sin(Math.PI * Math.min(1, k))
        const id = state.action.id
        if (id === 'wave') {
          armOverride = {
            R: {
              arm: [-0.9, 0.12, 0.1],
              fore: [-0.1 + Math.sin(elapsed / 85) * 0.26, 0.62, 0.35],
            },
          }
          actHeadY = -0.2 * ease
          actHeadX = -0.06 * ease
        } else if (id === 'stretch') {
          armOverride = {
            L: { arm: [0.5, 1, 0.15], fore: [0.25, 1, 0.1] },
            R: { arm: [-0.5, 1, 0.15], fore: [-0.25, 1, 0.1] },
          }
          actUpperX = -0.18 * ease
          actHeadX = -0.25 * ease
        } else if (id === 'nod') {
          actHeadX = Math.sin(k * Math.PI * 4) * 0.24 * (1 - k * 0.3)
        } else if (id === 'shake') {
          actHeadY = Math.sin(k * Math.PI * 4) * 0.32 * (1 - k * 0.3)
        } else if (id === 'bow') {
          actUpperX = 0.6 * ease
          actHeadX = 0.32 * ease
        } else if (id === 'spin') {
          state.extraYaw = k * Math.PI * 2
        } else if (id === 'jump') {
          state.extraY = Math.sin(k * Math.PI) * 1.5
        }
        if (id === 'jump' || id === 'bow' || id === 'nod') {
          // keep the base pose, movement comes from the offsets above
        }
      }
    }

    if (state.reaction > 0) {
      const k = state.reaction
      const ease = Math.sin((1 - k) * Math.PI)
      reactX = -0.10 * ease
      reactZ = 0.16 * ease * (state.reactionKind % 2 ? 1 : -1)
      reactY = 0.18 * ease * (state.reactionKind % 3 - 1)
      jump = 0.9 * Math.max(0, Math.sin((1 - k) * Math.PI))
      state.reaction = Math.max(0, state.reaction - 0.02)
    }

    const thinking = state.mood === 'thinking'
    if (thinking) {
      reactX += Math.sin(t * 1.7) * 0.03
      reactZ += Math.sin(t * 0.9) * 0.02
    }
    if (state.shake > 0) state.shake = Math.max(0, state.shake - dt * 1.4)

    const followY = p.x * 0.55
    const followX = p.y * 0.28

    const poseUpper = state.pose.upper || { x: 0, y: 0, z: 0 }
    const poseNeck = state.pose.neck || { x: 0, y: 0, z: 0 }
    const poseHead = state.pose.head || { x: 0, y: 0, z: 0 }
    rotateBone(upper, breath + sway * 0.5 + reactX * 0.3 + actUpperX + poseUpper.x, followY * 0.12 + poseUpper.y, sway * 0.6 + poseUpper.z)
    rotateBone(neck, followX * 0.25 + reactX * 0.2 + poseNeck.x, followY * 0.18 + poseNeck.y, reactZ * 0.3 + poseNeck.z)
    rotateBone(head, followX * 0.75 + reactX * 0.8 + actHeadX + poseHead.x + Math.sin(t * 0.9) * 0.012, followY * 0.8 + reactY + actHeadY + poseHead.y, reactZ + poseHead.z)
    const dirA = state.pose.arm
    const dirF = state.pose.fore
    const swayArm = Math.sin(t * 1.2) * 0.012
    if (state.armBones) {
      const poseArmL = state.pose.armL
      const poseForeL = state.pose.foreL
      const poseArmR = state.pose.armR
      const poseForeR = state.pose.foreR
      const leftArm = (armOverride && armOverride.L && armOverride.L.arm)
        || (poseArmL ? [poseArmL.x, poseArmL.y, poseArmL.z] : [dirA.x + swayArm, dirA.y, dirA.z])
      const leftFore = (armOverride && armOverride.L && armOverride.L.fore)
        || (poseForeL ? [poseForeL.x, poseForeL.y, poseForeL.z] : [dirF.x, dirF.y, dirF.z])
      const rightArm = (armOverride && armOverride.R && armOverride.R.arm)
        || (poseArmR ? [poseArmR.x, poseArmR.y, poseArmR.z] : [-dirA.x - swayArm, dirA.y, dirA.z])
      const rightFore = (armOverride && armOverride.R && armOverride.R.fore)
        || (poseForeR ? [poseForeR.x, poseForeR.y, poseForeR.z] : [-dirF.x, dirF.y, dirF.z])
      aim(state.armBones.L, state.armRest.L, _target.set(leftArm[0], leftArm[1], leftArm[2]))
      aim(state.armBones.R, state.armRest.R, _target.set(rightArm[0], rightArm[1], rightArm[2]))
      aim(state.armBones.FL, state.armRest.FL, _target.set(leftFore[0], leftFore[1], leftFore[2]))
      aim(state.armBones.FR, state.armRest.FR, _target.set(rightFore[0], rightFore[1], rightFore[2]))
    } else {
      const armDrop = state.pose.drop
      const armSwing = state.pose.swing
      rotateBone(armL, Math.sin(t * 1.3) * 0.02, -armSwing, -armDrop + Math.sin(t * 1.1) * 0.015)
      rotateBone(armR, Math.sin(t * 1.3 + 1) * 0.02, armSwing, armDrop - Math.sin(t * 1.1) * 0.015)
    }
    applyLeftArmIK()
    if (state.handBones) {
      const wristL = state.pose.wristL || { x: 0, y: 0, z: 0 }
      const wristR = state.pose.wristR || { x: 0, y: 0, z: 0 }
      rotateBone(state.handBones.L, wristL.x, wristL.y, wristL.z)
      rotateBone(state.handBones.R, wristR.x, wristR.y, wristR.z)
    }
    applyHeadRepulsion()
    if (state.legBones && state.pose.spread) {
      const spread = state.pose.spread + Math.sin(t * 0.6) * 0.006
      aim(state.legBones.L, state.legRest.L, _target.set(spread, -1, 0))
      aim(state.legBones.R, state.legRest.R, _target.set(-spread, -1, 0))
    }
    if (center) {
      center.position.y = (state.centerBase || 0) + bob + jump * 0.02
    }

    if (state.reaction > 0.55) {
      const idx = state.reactionKind % 2 ? state.smileIdx : state.surpriseIdx
      if (idx >= 0 && state.influences) state.influences[idx] = Math.max(state.influences[idx], 0.75)
    }

    // Secondary motion. Spring bones when the PMX carries physics data; the old
    // procedural sway otherwise, so a bare model still looks alive.
    if (state.spring && state.physicsMode === 'spring') {
      if (state.drag) {
        state.springHold = true
      } else {
        if (state.springHold) {
          state.spring.reset()
          state.springHold = false
        }
        state.mesh.updateMatrixWorld(true)
        state.spring.update(dt)
      }
    } else if (state.swayBones) {
      for (let i = 0; i < state.swayBones.length; i++) {
        const item = state.swayBones[i]
        const phase = i * 0.37
        tmpE.set(
          Math.sin(t * 1.15 + phase) * 0.03,
          0,
          Math.sin(t * 0.85 + phase * 1.3) * 0.024,
        )
        tmpQ.setFromEuler(tmpE)
        item.bone.quaternion.copy(item.quaternion).multiply(tmpQ)
      }
    }

    if (state.influences) {
      const blinkIdx = state.blinkIdx
      const skipBlink = state.expressionBlink === 'skip'
      if (blinkIdx >= 0 && skipBlink) {
        state.influences[blinkIdx] = 0
      } else if (blinkIdx >= 0) {
        state.nextBlink -= dt
        if (state.nextBlink <= 0) {
          state.blinkStart = t
          state.nextBlink = 2.2 + Math.random() * 3.8
        }
        const e = t - (state.blinkStart === undefined ? -10 : state.blinkStart)
        let v = 0
        if (e >= 0 && e < 0.17) v = e < 0.07 ? e / 0.07 : 1 - (e - 0.07) / 0.10
        state.influences[blinkIdx] = Math.max(0, Math.min(1, v))
      }
      const expr = state.expressionIndexes
      for (const [index, weight] of expr) {
        if (index !== blinkIdx && state.influences[index] !== undefined) state.influences[index] = weight
      }
      for (let i = 0; i < state.influences.length; i++) {
        if (i === blinkIdx || expr.has(i)) continue
        if (state.influences[i] > 0) state.influences[i] = Math.max(0, state.influences[i] - dt * 1.6)
      }
    }
  }

  if (state.ready && state.idlePhysics && helper && !state.motionActive) {
    stepPhysics(dt)
    state.physCheck = (state.physCheck || 0) + 1
    if (state.physCheck % 30 === 0) {
      let flipped = 0
      for (const bone of state.bones.values()) {
        const q = bone.quaternion
        if (!Number.isFinite(q.x + q.y + q.z + q.w)) { flipped += 3; break }
        if (2 * Math.acos(Math.min(1, Math.abs(q.w))) > 2.9) flipped += 1
      }
      if (flipped > 3) {
        const nowMs = performance.now()
        if (!state.lastResetAt || nowMs - state.lastResetAt > 800) {
          state.lastResetAt = nowMs
          resetPhysics()
        }
      }
    }
  }

  if (state.ready) {
    state.yaw += (state.yawTarget - state.yaw) * 0.15
    state.roll += (state.rollTarget - state.roll) * 0.15
    pivot.rotation.y = state.yaw + (state.extraYaw || 0) + Math.sin(t * 0.55) * 0.08
    const shakeX = state.shake > 0 ? Math.sin(t * 40) * 0.06 * state.shake : 0
    pivot.position.x = -state.center.x + state.panX + shakeX
    pivot.position.y = -state.center.y + state.panY + (state.extraY || 0)
    pivot.position.z = -state.center.z + state.offsetZ
    if (state.tilt) { state.tilt.rotation.z = state.roll; state.tilt.rotation.x = state.pitch }

    // A sudden jump of the whole model would fling the simulated hair: reset instead.
    if (state.lastPivot && !state.drag) {
      const dx = pivot.position.x - state.lastPivot.x
      const dy = pivot.position.y - state.lastPivot.y
      const dz = pivot.position.z - state.lastPivot.z
      const dyaw = Math.abs(state.yaw - state.lastPivot.yaw)
      const droll = Math.abs(state.roll - state.lastPivot.roll)
      const nowMs = performance.now()
      if (dx * dx + dy * dy + dz * dz > 1.0 || dyaw > 0.4 || droll > 0.4) {
        if (!state.lastResetAt || nowMs - state.lastResetAt > 600) {
          state.lastResetAt = nowMs
          resetPhysics()
        }
      }
    }
    state.lastPivot = { x: pivot.position.x, y: pivot.position.y, z: pivot.position.z, yaw: state.yaw, roll: state.roll }
    if (gizmo.visible && state.tilt) {
      state.tilt.getWorldPosition(gizmo.position)
      state.tilt.getWorldQuaternion(gizmo.quaternion)
    }
    const dist = (state.baseDist || 30) / state.zoom
    camera.position.z = dist
    camera.lookAt(state.lookX || 0, state.height * (state.lookY || 0.5), 0)
  }

  renderer.render(scene, camera)
  requestAnimationFrame(tick)
}

function resize() {
  const w = canvas.clientWidth || 1
  const h = canvas.clientHeight || 1
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  if (state.height) state.baseDist = computeBaseDistance()
}

new ResizeObserver(resize).observe(canvas)
resize()

window.addEventListener('pointermove', e => {
  const r = canvas.getBoundingClientRect()
  state.pointerRaw.x = ((e.clientX - r.left) / r.width) * 2 - 1
  state.pointerRaw.y = ((e.clientY - r.top) / r.height) * 2 - 1
})

canvas.addEventListener('pointerleave', () => {
  state.pointerRaw.x = 0
  state.pointerRaw.y = 0
})

window.addEventListener('blur', () => {
  state.pointerRaw.x = 0
  state.pointerRaw.y = 0
})

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const gizmo = new THREE.Group()
gizmo.visible = false
scene.add(gizmo)
let gizmoParts = null

function buildGizmo() {
  if (gizmoParts) return
  const size = Math.max(1.8, state.height * 0.17)
  const axes = [
    { key: 'rotX', color: 0xe5484d, dir: new THREE.Vector3(1, 0, 0) },
    { key: 'rotY', color: 0x46a758, dir: new THREE.Vector3(0, 1, 0) },
  ]
  const parts = []
  for (const axis of axes) {
    const arrow = new THREE.ArrowHelper(axis.dir, new THREE.Vector3(0, 0, 0), size, axis.color, size * 0.3, size * 0.16)
    for (const child of [arrow.line, arrow.cone]) {
      if (!child) continue
      child.material.depthTest = false
      child.material.transparent = true
      child.material.opacity = 0.95
      child.renderOrder = 20
    }
    gizmo.add(arrow)

    const geometry = new THREE.CylinderGeometry(size * 0.26, size * 0.26, size * 1.2, 8)
    geometry.translate(0, size * 0.6, 0)
    const proxy = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ visible: false }))
    proxy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.dir)
    proxy.userData.part = axis.key
    gizmo.add(proxy)
    parts.push(proxy)

    const tip = new THREE.Mesh(new THREE.SphereGeometry(size * 0.32, 10, 8), new THREE.MeshBasicMaterial({ visible: false }))
    tip.position.copy(axis.dir).multiplyScalar(size * 1.15)
    tip.userData.part = axis.key
    gizmo.add(tip)
    parts.push(tip)
  }

  // Z points at the viewer in the default view: a blue ring around the centre is its handle.
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(size * 0.34, size * 0.04, 8, 44),
    new THREE.MeshBasicMaterial({ color: 0x3e63dd, depthTest: false, transparent: true, opacity: 0.95 }),
  )
  ring.renderOrder = 20
  gizmo.add(ring)
  const ringProxy = new THREE.Mesh(
    new THREE.SphereGeometry(size * 0.38, 12, 10),
    new THREE.MeshBasicMaterial({ visible: false }),
  )
  ringProxy.userData.part = 'rotZ'
  gizmo.add(ringProxy)
  parts.push(ringProxy)

  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(size * 0.14, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.98 }),
  )
  dot.renderOrder = 21
  dot.userData.part = 'move'
  gizmo.add(dot)
  parts.push(dot)

  gizmoParts = parts
  gizmo.userData.size = size
}

const raycaster = new THREE.Raycaster()
const ndc = new THREE.Vector2()
const _proj = new THREE.Vector3()

function pickGizmo(event) {
  if (!gizmo.visible || !gizmoParts) return null
  const rect = canvas.getBoundingClientRect()
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top

  // The centre dot wins inside a small screen radius, so "move" stays reachable.
  gizmo.getWorldPosition(_proj).project(camera)
  const cx = (_proj.x * 0.5 + 0.5) * rect.width
  const cy = (-_proj.y * 0.5 + 0.5) * rect.height
  const dotRadius = Math.max(9, rect.width * 0.028)
  if (Math.hypot(px - cx, py - cy) <= dotRadius) return 'move'

  ndc.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1)
  raycaster.setFromCamera(ndc, camera)
  const hits = raycaster.intersectObjects(gizmoParts, false)
  if (!hits.length) return null
  return hits[0].object.userData.part || null
}

canvas.addEventListener('pointerdown', e => {
  const part = pickGizmo(e)
  if (part) {
    state.drag = {
      x: e.clientX,
      y: e.clientY,
      panX: state.panX,
      panY: state.panY,
      roll: state.rollTarget,
      pitch: state.pitchTarget,
      mode: part === 'move' ? 'gizmo-move' : (part === 'rotZ' ? 'gizmo-rotX' : 'gizmo-rotZ'),
    }
    state.moved = false
    return
  }
  state.drag = {
    x: e.clientX,
    y: e.clientY,
    yaw: state.yawTarget,
    roll: state.rollTarget,
    panX: state.panX,
    panY: state.panY,
    z: state.offsetZ,
    mode: e.button === 2 ? 'pan' : (e.shiftKey ? 'depth' : 'view'),
  }
  state.moved = false
  if (e.button === 2) e.preventDefault()
})
canvas.addEventListener('contextmenu', e => e.preventDefault())
window.addEventListener('pointerup', e => {
  const wasDragging = state.drag
  if (wasDragging && !state.moved && state.ready) {
    state.reaction = 1
    state.reactionKind = Math.floor(Math.random() * 3)
    say(SAYS[Math.floor(Math.random() * SAYS.length)])
  }
  if (wasDragging && wasDragging.mode) {
    const moved = Math.abs(state.panX - (wasDragging.panX || 0))
      + Math.abs(state.panY - (wasDragging.panY || 0))
      + Math.abs(state.offsetZ - (wasDragging.z || 0))
    const rotated = Math.abs(state.yawTarget - (wasDragging.yaw || 0))
      + Math.abs(state.rollTarget - (wasDragging.roll || 0))
    if (moved > 0.1 || rotated > 0.03) {
      resetPhysics()
      state.lastResetAt = performance.now()
    }
  }
  state.drag = null
})
window.addEventListener('pointermove', e => {
  if (!state.drag) return
  const dx = e.clientX - state.drag.x
  const dy = e.clientY - state.drag.y
  if (Math.abs(dx) + Math.abs(dy) > 4) state.moved = true
  if (state.drag.mode === 'gizmo-move') {
    state.panX = clamp(state.drag.panX + dx * 0.02, -10, 10)
    state.panY = clamp(state.drag.panY - dy * 0.02, -10, 10)
    return
  }
  if (state.drag.mode === 'gizmo-rotZ') {
    const delta = -(dx - dy) * 0.012
    state.rollTarget = clamp(state.drag.roll + delta, -3.14, 3.14)
    return
  }
  if (state.drag.mode === 'gizmo-rotX') {
    state.pitchTarget = clamp(state.drag.pitch + dy * 0.012, -1.5, 1.5)
    return
  }
  if (state.drag.mode === 'pan') {
    state.panX = clamp(state.drag.panX + dx * 0.02, -10, 10)
    state.panY = clamp(state.drag.panY - dy * 0.02, -10, 10)
  } else if (state.drag.mode === 'depth') {
    state.offsetZ = clamp(state.drag.z - dy * 0.02, -8, 8)
  } else {
    state.yawTarget = state.drag.yaw + dx * 0.01
    state.rollTarget = clamp(state.drag.roll - dy * 0.01, -1.5, 1.5)
  }
})

window.addEventListener('keydown', e => {
  const step = e.shiftKey ? 1.2 : 0.4
  if (e.key === 'ArrowLeft') {
    state.panX = clamp(state.panX - step, -10, 10)
    e.preventDefault()
  } else if (e.key === 'ArrowRight') {
    state.panX = clamp(state.panX + step, -10, 10)
    e.preventDefault()
  } else if (e.key === 'ArrowUp') {
    state.panY = clamp(state.panY + step, -10, 10)
    e.preventDefault()
  } else if (e.key === 'ArrowDown') {
    state.panY = clamp(state.panY - step, -10, 10)
    e.preventDefault()
  }
})
canvas.addEventListener('wheel', e => {
  e.preventDefault()
  state.zoom = Math.min(3, Math.max(0.6, state.zoom * (e.deltaY > 0 ? 0.92 : 1.08)))
}, { passive: false })

function resetView() {
  state.yawTarget = 0
  state.rollTarget = 0
  state.pitchTarget = 0
  state.panX = 0
  state.panY = 0
  state.offsetZ = 0
  state.zoom = 1
}

canvas.addEventListener('dblclick', resetView)

function setGizmo(visible) {
  if (visible) buildGizmo()
  gizmo.visible = Boolean(visible) && Boolean(gizmoParts)
  const box = document.getElementById('optGizmo')
  if (box) box.checked = gizmo.visible
}

document.addEventListener('visibilitychange', () => {
  state.physAcc = 0
  state.last = 0
  if (document.visibilityState === 'visible' && helper) {
    try {
      for (const item of helper.objects || []) {
        if (item && item.physics) item.physics.reset()
      }
    } catch (error) {
      void error
    }
  }
})

const gearButton = document.getElementById('gear')
const panelEl = document.getElementById('panel')
const optGizmo = document.getElementById('optGizmo')
const resetButton = document.getElementById('btnReset')

gearButton?.addEventListener('click', () => panelEl?.classList.toggle('on'))
wireFacesResize()
optGizmo?.addEventListener('change', () => setGizmo(optGizmo.checked))
resetButton?.addEventListener('click', resetView)
document.getElementById('btnPhys')?.addEventListener('click', () => {
  resetPhysics()
  say('物理已重置', 1400)
})

/* ------------------------------------------------------------------------- *
 * user background image (cover-cropped to the panel, original file kept)
 * ------------------------------------------------------------------------- */

const bgLayer = document.getElementById('bgLayer')
const bgImage = document.getElementById('bgImage')
const bgInput = document.getElementById('bgInput')
const btnBg = document.getElementById('btnBg')
const btnBgClear = document.getElementById('btnBgClear')
const bgOptions = document.getElementById('bgOptions')
const bgBlur = document.getElementById('bgBlur')
const bgOpacity = document.getElementById('bgOpacity')
const bgBright = document.getElementById('bgBright')
const btnBgReset = document.getElementById('btnBgReset')
const BG_DB = 'mmd-pet-bg'
const BG_STORE = 'background'
const BG_KEY = 'stage'
const BG_FILTER_KEY = 'mmd-pet.bgFilters'
const BG_FILTER_DEFAULT = { blur: 0, opacity: 100, brightness: 100 }
let bgObjectUrl = ''
let bgFilters = { ...BG_FILTER_DEFAULT }

try {
  const saved = JSON.parse(localStorage.getItem(BG_FILTER_KEY) || '{}')
  if (Number.isFinite(saved.blur)) bgFilters.blur = Math.max(0, Math.min(24, saved.blur))
  if (Number.isFinite(saved.opacity)) bgFilters.opacity = Math.max(20, Math.min(100, saved.opacity))
  if (Number.isFinite(saved.brightness)) bgFilters.brightness = Math.max(30, Math.min(120, saved.brightness))
} catch {
  /* ignore */
}

function applyBgFilters() {
  if (!bgImage) return
  const { blur, opacity, brightness } = bgFilters
  bgImage.style.filter = 'blur(' + blur + 'px) brightness(' + brightness + '%)'
  bgImage.style.opacity = String(opacity / 100)
  // Blur samples outside the image; a slight overscan hides the transparent edge.
  bgImage.style.transform = blur > 0 ? 'scale(' + (1 + blur / 140).toFixed(3) + ')' : ''
  bgImage.style.transformOrigin = 'center'
  if (bgBlur) bgBlur.value = String(blur)
  if (bgOpacity) bgOpacity.value = String(opacity)
  if (bgBright) bgBright.value = String(brightness)
  try {
    localStorage.setItem(BG_FILTER_KEY, JSON.stringify(bgFilters))
  } catch {
    /* ignore */
  }
}

function syncBgOptions() {
  if (bgOptions) bgOptions.hidden = !(bgLayer && bgLayer.classList.contains('on'))
}

function openBgDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('indexedDB unavailable'))
      return
    }
    const request = indexedDB.open(BG_DB, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(BG_STORE)) db.createObjectStore(BG_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function readBg() {
  try {
    const db = await openBgDb()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(BG_STORE, 'readonly')
      const request = tx.objectStore(BG_STORE).get(BG_KEY)
      request.onsuccess = () => resolve(request.result || null)
      request.onerror = () => reject(request.error)
    })
  } catch {
    return null
  }
}

async function writeBg(blob) {
  try {
    const db = await openBgDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(BG_STORE, 'readwrite')
      tx.objectStore(BG_STORE).put(blob, BG_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    /* private mode — the image still shows for this session */
  }
}

async function dropBg() {
  try {
    const db = await openBgDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(BG_STORE, 'readwrite')
      tx.objectStore(BG_STORE).delete(BG_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    /* ignore */
  }
}

function applyBg(blob) {
  if (bgObjectUrl) {
    URL.revokeObjectURL(bgObjectUrl)
    bgObjectUrl = ''
  }
  if (!blob) {
    bgImage?.removeAttribute('src')
    bgLayer?.classList.remove('on')
    syncBgOptions()
    return
  }
  bgObjectUrl = URL.createObjectURL(blob)
  if (bgImage) bgImage.src = bgObjectUrl
  bgLayer?.classList.add('on')
  applyBgFilters()
  syncBgOptions()
}

btnBg?.addEventListener('click', () => bgInput?.click())
bgInput?.addEventListener('change', async () => {
  const file = bgInput.files && bgInput.files[0]
  bgInput.value = ''
  if (!file) return
  if (!/^image\//.test(file.type)) {
    say('这个文件不是图片', 1800)
    return
  }
  applyBg(file)
  await writeBg(file)
  say('背景已保存，按侧栏比例裁剪显示', 2200)
})
btnBgClear?.addEventListener('click', async () => {
  applyBg(null)
  await dropBg()
  say('背景已清除', 1600)
})

for (const [input, key, min, max] of [
  [bgBlur, 'blur', 0, 24],
  [bgOpacity, 'opacity', 20, 100],
  [bgBright, 'brightness', 30, 120],
]) {
  input?.addEventListener('input', () => {
    bgFilters[key] = Math.max(min, Math.min(max, Number(input.value) || 0))
    applyBgFilters()
  })
}
btnBgReset?.addEventListener('click', () => {
  bgFilters = { ...BG_FILTER_DEFAULT }
  applyBgFilters()
})

applyBgFilters()
syncBgOptions()
readBg().then(blob => { if (blob && blob.size) applyBg(blob) })

const optPhysics = document.getElementById('optPhysics')

function setPhysicsMode(mode) {
  const next = mode === 'off' || mode === 'ammo' ? mode : 'spring'
  state.physicsMode = next
  state.physicsIdle = next === 'ammo'
  if (next === 'ammo') {
    loadAmmo().then(() => {
      if (!helper) helper = new MMDAnimationHelper({ afterglow: 2.0, sync: false })
      enableIdlePhysics()
      resetPhysics()
    }).catch(() => {})
  } else if (helper && state.idlePhysics) {
    try {
      helper.remove(state.mesh)
    } catch (error) {
      void error
    }
    state.idlePhysics = false
  }
  if (next === 'spring' && state.spring) {
    state.mesh.updateMatrixWorld(true)
    state.spring.reset()
  }
  if (optPhysics) optPhysics.value = next
  if (next === 'spring' && !state.spring) say('这个模型没有物理刚体，改用了程序化摆动', 2200)
}

optPhysics?.addEventListener('change', () => setPhysicsMode(optPhysics.value))

const actionsEl = document.getElementById('actions')
if (actionsEl) {
  for (const action of ACTIONS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = action.icon
    button.title = action.label
    button.addEventListener('click', () => playAction(action.id))
    actionsEl.append(button)
  }
}

// Debug / automation surface: the host page and the agent use these to drive
// the stage and to assert its state without reading pixels.
Object.assign(window.__mmd, {
  playAction,
  playMotion,
  stopMotion,
  setExpression,
  setGizmo,
  setPhysicsMode,
  resetView,
  tick,
  seekMotion,
  actions: ACTIONS,
  gizmo,
  camera,
  renderer,
  scene,
  emotionReport: () => (state.emotions || []).map(e => ({
    id: e.id,
    weights: [...e.weights.entries()],
    used: e.used,
    blink: e.blink,
  })),
  springReport: () => (state.spring
    ? {
        chains: state.spring.rig.chains.length,
        joints: state.spring.joints.length,
        colliders: state.spring.colliders.length,
        kinds: state.spring.rig.chains.reduce((acc, chain) => {
          const key = chain.lower ? 'skirt' : chain.limb ? chain.limb.kind : 'hair'
          acc[key] = (acc[key] || 0) + 1
          return acc
        }, {}),
        maxDeviation: state.spring.maxDeviation(),
      }
    : null),
  motionInfo: () => ({
    active: state.motionActive,
    physics: Boolean(state.usingHelper && state.usingAmmoMotion),
    ammo: ammoReady,
    time: state.motionActive && state.motionStarted
      ? +((performance.now() - state.motionStarted) / 1000).toFixed(2)
      : null,
    duration: state.motionDuration ? +state.motionDuration.toFixed(2) : null,
    tracks: motionAction ? motionAction.getClip().tracks.length : 0,
    names: motionAction ? motionAction.getClip().tracks.slice(0, 6).map(track => track.name) : [],
  }),
})

window.addEventListener('message', e => {
  const data = e.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'mmd-pet:pause') {
    const next = Boolean(data.value)
    if (next === state.paused) return
    state.paused = next
    state.last = 0
    if (!next) {
      clearTimeout(state.pauseTimer)
      state.pauseTimer = 0
      requestAnimationFrame(tick)
    }
    return
  }
  if (data.type === 'mmd-pet:say') say(String(data.text || ''))
  if (data.type === 'mmd-pet:expression') setExpression(String(data.value || 'neutral'))
  if (data.type === 'mmd-pet:action') playAction(String(data.value || ''))
  if (data.type === 'mmd-pet:mood') {
    const next = String(data.value || 'idle')
    if (next === state.mood) return
    state.mood = next
    if (next === 'thinking') say('在想什么呢…', 1600)
    else if (next === 'done') {
      say('做完啦！', 2000)
      state.reaction = 1
      state.reactionKind = 1
    } else if (next === 'error') {
      say('出错了…要不要看看？', 2400)
      state.shake = 1
    } else if (next === 'waiting') {
      say('在等你回话哦。', 1800)
    }
  }
})

resolveModel()
  .then(start)
  .catch(err => {
    const message = err && err.message ? err.message : String(err)
    log('init error: ' + message)
    failWithHint('初始化失败', message)
  })
tick()
