/**
 * PMX 制作台 — a browser workspace for .pmx files, served by the dsh-mmd-pet
 * plugin host at /mmd-pet/studio/.
 *
 * What it does, in the same terms as Blender's own PMX support (mmd_tools):
 *   - import & preview: mesh, skeleton, materials, morphs, IK, physics data
 *     (the rendering path and materials are the ones the MMD 伙伴 stage uses,
 *     so the preview matches what users see in the sidebar)
 *   - expressions: edit morph definitions, weights, add/delete morphs
 *   - physics: inspect and edit rigid bodies / joints, preview spring chains
 *   - VMD: load a motion, play/seek it on the model
 *   - save: write the model back to .pmx (lossless unless something was edited)
 *   - hand-off: register the saved file so the sidebar stage can open it
 */
import * as THREE from 'three'
import {
  readPmx, writePmx, ensureIndexSizes, validateModel,
  MORPH_TYPE, MORPH_TYPE_NAMES, MORPH_PANEL_NAMES, RIGID_SHAPE_NAMES, RIGID_MODE_NAMES, BONE_FLAG,
} from '../pmx/pmx-core.js'
import {
  addMorph, deleteMorph, updateMorph, addMorphElement, updateMorphElement,
  removeMorphElement, moveMorph, morphTypeName, updateRigidBody, updateConstraint,
} from '../pmx/pmx-edit.js'
import { buildSceneKit } from '../pmx/pmx-scene.js'
import { isPmd, readPmd } from '../pmx/pmd-core.js'
import { MMDLoader } from '../stage/lib/loaders/MMDLoader.js'
import { MMDAnimationHelper } from '../stage/lib/animation/MMDAnimationHelper.js'
import { CCDIKSolver } from '../stage/lib/animation/CCDIKSolver.js'
import { Parser as MMDParser } from '../stage/lib/libs/mmdparser.module.js'
import { morphLabel, hasMorphLabel } from './morph-names.js'

const $ = selector => document.querySelector(selector)
const $$ = selector => Array.from(document.querySelectorAll(selector))
const API = '/mmd-pet/api'

const dom = {
  canvas: $('#c'),
  title: $('#modelTitle'),
  version: $('#version'),
  loading: $('#loading'),
  loadingText: $('#loadingText'),
  badges: { mode: $('#modeBadge'), spring: $('#springBadge') },
  modelList: $('#modelList'),
  fileList: $('#fileList'),
  stats: $('#statsBox'),
  morphList: $('#morphList'),
  morphDetail: $('#morphDetail'),
  morphSearch: $('#morphSearch'),
  morphPanelFilter: $('#morphPanelFilter'),
  rigidList: $('#rigidList'),
  rigidDetail: $('#rigidDetail'),
  jointList: $('#jointList'),
  jointDetail: $('#jointDetail'),
  springStats: $('#springStats'),
  springChains: $('#springChains'),
  motionSelect: $('#motionSelect'),
  vmdName: $('#vmdName'),
  vmdTime: $('#vmdTime'),
  vmdSeek: $('#vmdSeek'),
  play: $('#btnPlay'),
  stop: $('#btnStop'),
  speed: $('#speedSelect'),
  loop: $('#loopCheck'),
  info: $('#infoBox'),
  treeList: $('#treeList'),
  treeDetail: $('#treeDetail'),
  treeSearch: $('#treeSearch'),
  treeSeg: $('#treeSeg'),
  bonesButton: $('#btnBones'),
  wireButton: $('#btnWire'),
  statusPath: $('#statusPath'),
  statusMeta: $('#statusMeta'),
  statusDirty: $('#statusDirty'),
  save: $('#btnSave'),
  saveAs: $('#btnSaveAs'),
  stage: $('#btnStage'),
  drop: $('#dropOverlay'),
  toast: $('#toast'),
  fileInput: $('#fileInput'),
  vmdInput: $('#vmdInput'),
  vpdInput: $('#vpdInput'),
  modelsButton: $('#btnModels'),
  leftPanel: $('#left'),
  viewport: $('#viewport'),
}

const params = new URLSearchParams(location.search)
/** Embedded in the sidebar tab (not the full-page editor). */
const EMBED = params.get('embed') === '1'

function notifyParent(type, payload = {}) {
  if (!EMBED || window.parent === window) return
  try {
    window.parent.postMessage({ type, ...payload }, '*')
  } catch (error) {
    void error
  }
}

const state = {
  manifest: { models: [], motions: [] },
  files: [],
  model: null,
  kit: null,
  path: null,
  modelId: null,
  baseUrl: '',
  title: '',
  local: false,
  readOnly: false,
  dirty: false,
  selectedMorph: -1,
  selectedRigid: 0,
  selectedJoint: 0,
  springEnabled: true,
  vmd: null,
  treeSeg: 'bone',
  treeSearch: '',
  treeBone: 0,
  treeMaterial: 0,
  busy: false,
  morphFilter: '',
  morphPanel: '',
}

/* ------------------------------------------------------------------------- *
 * Small UI helpers
 * ------------------------------------------------------------------------- */

let toastTimer = 0
function toast(message, error = false) {
  dom.toast.textContent = message
  dom.toast.classList.toggle('error', Boolean(error))
  dom.toast.classList.add('on')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => dom.toast.classList.remove('on'), error ? 5200 : 2600)
}

function setBusy(text) {
  if (!text) {
    dom.loading.hidden = true
    return
  }
  dom.loadingText.textContent = text
  dom.loading.hidden = false
}

function bytes(value) {
  if (!Number.isFinite(value)) return '—'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function fixed(value, digits = 3) {
  const number = Number(value)
  return Number.isFinite(number) ? number.toFixed(digits) : '—'
}

function escapeHtml(text) {
  return String(text == null ? '' : text).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]))
}

function modal({ title, fields, okText = '确定', cancelText = '取消' }) {
  return new Promise(resolve => {
    const wrap = document.createElement('div')
    wrap.className = 'modal-wrap'
    wrap.innerHTML = `<div class="modal">
      <h3>${escapeHtml(title)}</h3>
      <div class="modal-fields"></div>
      <div class="modal-actions">
        <button type="button" data-act="cancel">${escapeHtml(cancelText)}</button>
        <button type="button" class="primary" data-act="ok">${escapeHtml(okText)}</button>
      </div>
    </div>`
    const fieldBox = wrap.querySelector('.modal-fields')
    const inputs = new Map()
    for (const field of fields) {
      const row = document.createElement('label')
      row.className = 'modal-field'
      const span = document.createElement('span')
      span.textContent = field.label
      row.append(span)
      let input
      if (field.options) {
        input = document.createElement('select')
        for (const option of field.options) {
          const el = document.createElement('option')
          el.value = String(option.value)
          el.textContent = option.label
          if (String(option.value) === String(field.value)) el.selected = true
          input.append(el)
        }
      } else {
        input = document.createElement('input')
        input.type = field.type || 'text'
        input.value = field.value == null ? '' : String(field.value)
        if (field.placeholder) input.placeholder = field.placeholder
      }
      inputs.set(field.key, input)
      row.append(input)
      fieldBox.append(row)
    }
    const close = result => {
      wrap.remove()
      resolve(result)
    }
    wrap.addEventListener('click', event => {
      if (event.target === wrap) close(null)
      const act = event.target.closest('[data-act]')?.dataset.act
      if (!act) return
      if (act === 'cancel') close(null)
      if (act === 'ok') {
        const values = {}
        for (const [key, input] of inputs) values[key] = input.value
        close(values)
      }
    })
    wrap.addEventListener('keydown', event => {
      if (event.key === 'Escape') close(null)
      if (event.key === 'Enter' && event.target.tagName !== 'TEXTAREA') {
        const values = {}
        for (const [key, input] of inputs) values[key] = input.value
        close(values)
      }
    })
    document.body.append(wrap)
    const first = wrap.querySelector('input, select')
    first?.focus()
  })
}

/* ------------------------------------------------------------------------- *
 * three.js setup
 * ------------------------------------------------------------------------- */

const renderer = new THREE.WebGLRenderer({ canvas: dom.canvas, antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
renderer.setClearColor(0x0d0f14, 1)

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 5000)

const hemi = new THREE.HemisphereLight(0xffffff, 0x5a5f78, 1.15)
scene.add(hemi)
const keyLight = new THREE.DirectionalLight(0xffffff, 1.35)
keyLight.position.set(4, 9, 7)
scene.add(keyLight)
const rimLight = new THREE.DirectionalLight(0xbfd4ff, 0.55)
rimLight.position.set(-6, 4, -6)
scene.add(rimLight)
scene.add(new THREE.AmbientLight(0xffffff, 0.35))

const pivot = new THREE.Group()
scene.add(pivot)

const grid = new THREE.GridHelper(60, 60, 0x2b3446, 0x1a2029)
grid.material.transparent = true
grid.material.opacity = 0.55
scene.add(grid)

let skeletonHelper = null
let poseIkSolver = null
let wireframe = false
const orbit = {
  target: new THREE.Vector3(0, 10, 0),
  radius: 40,
  theta: 0,
  phi: Math.PI / 2 - 0.12,
}

function applyOrbit() {
  const sinPhi = Math.sin(orbit.phi)
  camera.position.set(
    orbit.target.x + orbit.radius * sinPhi * Math.sin(orbit.theta),
    orbit.target.y + orbit.radius * Math.cos(orbit.phi),
    orbit.target.z + orbit.radius * sinPhi * Math.cos(orbit.theta),
  )
  camera.lookAt(orbit.target)
}

function fitCamera(bounds) {
  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  bounds.getSize(size)
  bounds.getCenter(center)
  orbit.target.set(center.x, center.y, center.z)
  // Fit both axes: the sidebar tab is narrow and tall, the full-page window is
  // wide; a radius based on height alone crops the model's feet in the tab.
  const fov = THREE.MathUtils.degToRad(camera.fov)
  const aspect = Math.max(camera.aspect || 1, 0.2)
  const fitHeight = (size.y / 2) / Math.tan(fov / 2)
  const fitWidth = (size.x / 2) / (Math.tan(fov / 2) * aspect)
  orbit.radius = Math.max(fitHeight, fitWidth, 0.5) * 1.18 + 0.5
  orbit.theta = 0
  orbit.phi = Math.PI / 2 - 0.08
  applyOrbit()
}

function resize() {
  const width = dom.canvas.clientWidth || 1
  const height = dom.canvas.clientHeight || 1
  if (dom.canvas.width !== width * renderer.getPixelRatio() || dom.canvas.height !== height * renderer.getPixelRatio()) {
    renderer.setSize(width, height, false)
  }
  camera.aspect = width / height
  camera.updateProjectionMatrix()
}

/**
 * Narrow layout: the bottom panel (tabs + detail) can be resized by dragging
 * the grip above it; the size is stored as a fraction of the main area so it
 * survives window resizes. Double-click resets to the default 47%.
 */
function wirePanelResize() {
  const right = $('#right')
  const grip = $('#panelGrip')
  if (!right || !grip) return
  const KEY = 'mmd-pet.studioPanel'
  const DEFAULT = 0.47
  const MIN = 140
  let ratio = DEFAULT
  try {
    const saved = Number(localStorage.getItem(KEY))
    if (Number.isFinite(saved) && saved >= 0.15 && saved <= 0.85) ratio = saved
  } catch { /* private mode */ }
  const narrow = () => window.matchMedia('(max-width: 900px)').matches
  const total = () => (right.parentElement ? right.parentElement.clientHeight : window.innerHeight) || 1
  const clamp = value => Math.max(MIN, Math.min(total() - 120, value))
  const apply = () => {
    if (!narrow()) {
      right.style.height = ''
      right.style.flex = ''
      return
    }
    const height = clamp(Math.round(total() * ratio))
    right.style.height = height + 'px'
    right.style.flex = '0 0 ' + height + 'px'
  }
  apply()
  window.addEventListener('resize', apply)
  let drag = null
  grip.addEventListener('pointerdown', event => {
    if (!narrow()) return
    event.preventDefault()
    drag = { y: event.clientY, height: right.offsetHeight }
    try { grip.setPointerCapture?.(event.pointerId) } catch { /* synthetic pointers */ }
  })
  grip.addEventListener('pointermove', event => {
    if (!drag) return
    const height = clamp(drag.height + (drag.y - event.clientY))
    right.style.height = height + 'px'
    right.style.flex = '0 0 ' + height + 'px'
  })
  const end = () => {
    if (!drag) return
    drag = null
    ratio = right.offsetHeight / total()
    try { localStorage.setItem(KEY, String(ratio)) } catch { /* private mode */ }
  }
  grip.addEventListener('pointerup', end)
  grip.addEventListener('pointercancel', end)
  grip.addEventListener('dblclick', () => {
    ratio = DEFAULT
    apply()
    try { localStorage.setItem(KEY, String(DEFAULT)) } catch { /* private mode */ }
  })
}

/* ------------------------------------------------------------------------- *
 * viewport interaction
 * ------------------------------------------------------------------------- */

let drag = null
dom.canvas.addEventListener('contextmenu', event => event.preventDefault())
dom.canvas.addEventListener('pointerdown', event => {
  dom.canvas.setPointerCapture(event.pointerId)
  drag = {
    mode: event.button === 2 || event.button === 1 ? 'pan' : 'rotate',
    x: event.clientX,
    y: event.clientY,
  }
})
dom.canvas.addEventListener('pointermove', event => {
  if (!drag) return
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  drag.x = event.clientX
  drag.y = event.clientY
  if (drag.mode === 'rotate') {
    orbit.theta -= dx * 0.006
    orbit.phi = Math.min(Math.PI - 0.12, Math.max(0.12, orbit.phi - dy * 0.006))
  } else {
    const scale = orbit.radius * 0.0016
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0)
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1)
    orbit.target.addScaledVector(right, -dx * scale)
    orbit.target.addScaledVector(up, dy * scale)
  }
  applyOrbit()
})
dom.canvas.addEventListener('pointerup', event => {
  drag = null
  dom.canvas.releasePointerCapture?.(event.pointerId)
})
dom.canvas.addEventListener('wheel', event => {
  event.preventDefault()
  orbit.radius = Math.min(4000, Math.max(0.5, orbit.radius * Math.exp(event.deltaY * 0.0012)))
  applyOrbit()
}, { passive: false })
dom.canvas.addEventListener('dblclick', () => {
  if (state.kit) fitCamera(state.kit.bounds)
})

/* ------------------------------------------------------------------------- *
 * render loop
 * ------------------------------------------------------------------------- */

let lastFrame = performance.now()
let frameCount = 0
function frame() {
  const now = performance.now()
  const dt = Math.min((now - lastFrame) / 1000, 0.06)
  lastFrame = now
  frameCount += 1
  if (window.__studio) window.__studio.frames = frameCount
  resize()
  if (state.vmd && state.vmd.playing) stepVmd(dt)
  if (state.kit) state.kit.update(dt)
  renderer.render(scene, camera)
  requestAnimationFrame(frame)
}

/* ------------------------------------------------------------------------- *
 * data loading
 * ------------------------------------------------------------------------- */

async function fetchJson(url) {
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`)
  return response.json()
}

async function loadManifest() {
  try {
    state.manifest = await fetchJson(`${API}/manifest`)
  } catch (error) {
    toast(`读取模型清单失败：${error.message}`, true)
    state.manifest = { models: [], motions: [] }
  }
  renderModelList()
  renderMotionSelect()
}

async function loadFiles() {
  try {
    const data = await fetchJson(`${API}/pmx/files`)
    state.files = Array.isArray(data.files) ? data.files : []
  } catch {
    state.files = []
  }
  renderFileList()
}

function encodePath(relative) {
  return String(relative).split('/').filter(Boolean).map(segment => encodeURIComponent(segment)).join('/')
}

function pathToUrl(relative) {
  return `/mmd-pet/${encodePath(relative)}`
}

function basename(relative) {
  return String(relative).split('/').filter(Boolean).pop() || relative
}

function dirname(relative) {
  const parts = String(relative).split('/').filter(Boolean)
  parts.pop()
  return parts.join('/')
}

function renderModelList() {
  dom.modelList.innerHTML = ''
  if (!state.manifest.models.length) {
    dom.modelList.innerHTML = '<li class="dim">models.json 里还没有模型</li>'
    return
  }
  for (const model of state.manifest.models) {
    const item = document.createElement('li')
    item.innerHTML = `<span class="name" title="${escapeHtml(model.title)}">${escapeHtml(model.title)}</span>`
    item.addEventListener('click', () => {
      const relative = decodeURIComponent(String(model.url).replace(/^\/mmd-pet\//, ''))
      openFromUrl(model.url, relative, model.title, model.id)
    })
    dom.modelList.append(item)
  }
}

function renderFileList() {
  dom.fileList.innerHTML = ''
  const current = state.path
  const shown = state.files.filter(file => file.path !== current).slice(0, 200)
  if (!shown.length) {
    dom.fileList.innerHTML = '<li class="dim">root 目录里没有其它 .pmx / .pmd</li>'
    return
  }
  for (const file of shown) {
    const item = document.createElement('li')
    item.title = file.path
    item.innerHTML = `<span class="name">${escapeHtml(file.name)}</span><span class="dim">${bytes(file.size)}</span>`
    item.addEventListener('click', () => openFromUrl(pathToUrl(file.path), file.path, file.name, null))
    dom.fileList.append(item)
  }
}

/* ------------------------------------------------------------------------- *
 * opening a model
 * ------------------------------------------------------------------------- */

async function openFromUrl(url, relative, title, modelId) {
  setBusy('读取模型…')
  try {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const buffer = await response.arrayBuffer()
    await loadModel(buffer, {
      relative,
      title,
      modelId,
      baseUrl: url.slice(0, url.lastIndexOf('/') + 1),
      local: false,
    })
  } catch (error) {
    setBusy(null)
    toast(`打开模型失败：${error.message}`, true)
    console.error(error)
  }
}

async function loadLocalFile(file) {
  if (!/\.(pmx|pmd)$/i.test(file.name)) {
    toast('请选择 .pmx 或 .pmd 文件', true)
    return
  }
  setBusy(`读取 ${file.name}…`)
  try {
    const buffer = await file.arrayBuffer()
    await loadModel(buffer, {
      relative: null,
      title: file.name,
      modelId: null,
      baseUrl: '',
      local: true,
    })
  } catch (error) {
    setBusy(null)
    toast(`打开模型失败：${error.message}`, true)
    console.error(error)
  }
}

async function loadModel(arrayBuffer, options) {
  state.busy = true
  const format = isPmd(arrayBuffer) ? 'pmd' : 'pmx'
  setBusy(format === 'pmd' ? '解析 PMD（只读）…' : '解析 PMX…')
  await new Promise(resolve => setTimeout(resolve, 20))
  let model
  try {
    model = format === 'pmd' ? readPmd(arrayBuffer) : readPmx(arrayBuffer)
  } catch (error) {
    state.busy = false
    setBusy(null)
    toast(`${format === 'pmd' ? 'PMD' : 'PMX'} 解析失败：${error.message}`, true)
    throw error
  }

  setBusy('构建场景…')
  await new Promise(resolve => setTimeout(resolve, 20))
  let kit
  try {
    kit = buildSceneKit({ model, baseUrl: options.baseUrl || '' })
  } catch (error) {
    state.busy = false
    setBusy(null)
    toast(`场景构建失败：${error && error.message ? error.message : error}`, true)
    throw error
  }
  // Only after the new kit exists is it safe to drop the old one; a failed
  // build must leave the current model on screen.
  stopVmd(false)
  if (state.kit) {
    pivot.remove(state.kit.mesh)
    state.kit.dispose()
    state.kit = null
  }
  pivot.add(kit.mesh)

  state.model = model
  state.kit = kit
  captureRestPose(kit)
  state.path = options.relative || null
  state.modelId = options.modelId || null
  state.baseUrl = options.baseUrl || ''
  state.title = options.title || model.metadata.modelName || '未命名'
  state.local = Boolean(options.local)
  state.readOnly = model.metadata.format === 'pmd'
  state.dirty = false
  state.selectedMorph = -1
  state.selectedRigid = 0
  state.selectedJoint = 0
  state.treeBone = 0
  state.treeMaterial = 0
  dom.leftPanel.classList.remove('open')
  if (skeletonHelper) {
    scene.remove(skeletonHelper)
    skeletonHelper = null
  }
  wireframe = false
  dom.bonesButton.classList.remove('on')
  dom.wireButton.classList.remove('on')
  dom.title.textContent = state.title
  dom.title.classList.add('loaded')
  fitCamera(kit.bounds)
  renderAll()
  setBusy(null)
  state.busy = false
  notifyParent('mmd-pet:model', { id: state.modelId || '' })
  toast(`已打开：${state.title}（${bytes(model.stats.byteLength)}，${model.stats.vertexCount.toLocaleString()} 顶点）`)
  console.log('[studio] model loaded', model.stats)
}

/* ------------------------------------------------------------------------- *
 * VPD poses (static, applied to the current model)
 * ------------------------------------------------------------------------- */

function captureRestPose(kit) {
  const bones = kit.mesh.skeleton.bones
  for (const bone of bones) {
    bone.userData.restPosition = bone.position.clone()
    bone.userData.restQuaternion = bone.quaternion.clone()
  }
  const iks = kit.geometry.userData.MMD && kit.geometry.userData.MMD.iks
  poseIkSolver = iks && iks.length ? new CCDIKSolver(kit.mesh, iks) : null
}

/**
 * Apply a VPD pose to the current model: reset every bone to its rest pose,
 * then set the bones the file names (translation is an offset from rest).
 * IK bones are solved once with the same CCDIKSolver the VMD helper uses.
 */
function applyVpdText(text, name = 'VPD') {
  if (!state.kit || !state.model) return false
  let data
  try {
    data = new MMDParser().parseVpd(text, true)
  } catch (error) {
    toast(`VPD 解析失败：${error.message}`, true)
    return false
  }
  if (state.vmd) stopVmd(false)
  const bones = state.kit.mesh.skeleton.bones
  for (const bone of bones) {
    if (bone.userData.restPosition) bone.position.copy(bone.userData.restPosition)
    if (bone.userData.restQuaternion) bone.quaternion.copy(bone.userData.restQuaternion)
    else bone.quaternion.identity()
  }
  const byName = new Map(bones.map(bone => [bone.name, bone]))
  let applied = 0
  let missing = 0
  for (const pose of data.bones || []) {
    const bone = byName.get(pose.name)
    if (!bone || !bone.userData.restPosition) {
      missing += 1
      continue
    }
    const translation = pose.translation || [0, 0, 0]
    bone.position.set(
      bone.userData.restPosition.x + translation[0],
      bone.userData.restPosition.y + translation[1],
      bone.userData.restPosition.z + translation[2],
    )
    const quaternion = pose.quaternion || [0, 0, 0, 1]
    bone.quaternion.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3])
    applied += 1
  }
  state.kit.mesh.updateMatrixWorld(true)
  poseIkSolver?.update()
  state.kit.mesh.updateMatrixWorld(true)
  const suffix = missing ? ` · 模型没有 ${missing} 根` : ''
  toast(`已应用姿势：${name}（${applied} 根骨骼${suffix}）`)
  return true
}

async function loadVpdFile(file) {
  if (!/\.vpd$/i.test(file.name)) {
    toast('请选择 .vpd 文件', true)
    return
  }
  setBusy('应用 VPD 姿势…')
  try {
    const buffer = await file.arrayBuffer()
    // MMD VPDs are normally Shift-JIS; fall back to UTF-8 when it decodes badly.
    let text = new TextDecoder('shift-jis').decode(buffer)
    if (text.includes('\uFFFD')) text = new TextDecoder('utf-8').decode(buffer)
    applyVpdText(text, file.name)
  } catch (error) {
    toast(`读取 VPD 失败：${error.message}`, true)
  } finally {
    setBusy(null)
  }
}

/* ------------------------------------------------------------------------- *
 * whole-UI refresh
 * ------------------------------------------------------------------------- */

function renderAll() {
  renderStats()
  renderBadges()
  renderMorphList()
  renderMorphDetail()
  renderRigidList()
  renderRigidDetail()
  renderJointList()
  renderJointDetail()
  renderSpring()
  renderTree()
  renderInfo()
  updateStatus()
  updateButtons()
}

function updateButtons() {
  const has = Boolean(state.model)
  dom.save.disabled = !has || state.local || state.readOnly
  dom.saveAs.disabled = !has || state.readOnly
  dom.stage.disabled = !has || !state.path || state.readOnly
  dom.play.disabled = !state.vmd
  dom.stop.disabled = !state.vmd
}

function updateStatus() {
  if (!state.model) {
    dom.statusPath.textContent = '未打开文件'
    dom.statusMeta.textContent = ''
    dom.statusDirty.hidden = true
    return
  }
  dom.statusPath.textContent = state.readOnly
    ? `${state.title}（PMD 只读，不能保存）`
    : state.local ? `${state.title}（本地文件，贴图不解析，保存需另存为）` : (state.path || state.title)
  const stats = state.model.stats
  dom.statusMeta.textContent = `${stats.vertexCount.toLocaleString()} 顶点 · ${stats.faceCount.toLocaleString()} 面 · ${stats.materialCount} 材质 · ${stats.boneCount} 骨骼 · ${stats.morphCount} 表情 · ${stats.rigidBodyCount} 刚体 · ${stats.constraintCount} 关节`
  dom.statusDirty.hidden = !state.dirty
}

function setDirty(value) {
  state.dirty = Boolean(value)
  dom.statusDirty.hidden = !state.dirty
}

function renderBadges() {
  if (!state.kit) {
    dom.badges.mode.textContent = ''
    dom.badges.spring.textContent = ''
    return
  }
  dom.badges.mode.textContent = state.kit.morphMode === 'eager' ? '表情实时混合' : '大模型·单表情预览'
  dom.badges.spring.textContent = state.springEnabled ? '弹簧骨摆动 开' : '弹簧骨摆动 关'
  dom.badges.spring.classList.toggle('on', state.springEnabled)
}

function renderStats() {
  if (!state.model) {
    dom.stats.innerHTML = '<div class="dim">打开一个模型后这里显示统计。</div>'
    return
  }
  const stats = state.model.stats
  const meta = state.model.metadata
  const rows = [
    ['模型名', escapeHtml(meta.modelName || '—')],
    ['英文名', escapeHtml(meta.englishModelName || '—')],
    ['版本', `${meta.format === 'pmd' ? 'PMD' : 'PMX'} ${meta.version}`],
    ['大小', bytes(stats.byteLength)],
    ['顶点', stats.vertexCount.toLocaleString()],
    ['面', stats.faceCount.toLocaleString()],
    ['材质', stats.materialCount],
    ['贴图', stats.textureCount],
    ['骨骼', stats.boneCount],
    ['表情', stats.morphCount],
    ['刚体', stats.rigidBodyCount],
    ['关节', stats.constraintCount],
    ['索引', meta.format === 'pmd' ? '—' : `v${meta.vertexIndexSize} t${meta.textureIndexSize} m${meta.materialIndexSize} b${meta.boneIndexSize} mo${meta.morphIndexSize} r${meta.rigidBodyIndexSize}`],
  ]
  dom.stats.innerHTML = rows.map(([key, value]) => `<span class="k">${key}</span><span><b>${value}</b></span>`).join('')
  dom.stats.innerHTML += `<div class="full dim">${escapeHtml(state.path || state.title)}</div>`
}

/* ------------------------------------------------------------------------- *
 * morph panel
 * ------------------------------------------------------------------------- */

function visibleMorphs() {
  if (!state.model) return []
  const keyword = state.morphFilter.trim().toLowerCase()
  const panel = state.morphPanel === '' ? null : Number(state.morphPanel)
  return state.model.morphs
    .map((morph, index) => ({ morph, index }))
    .filter(({ morph }) => {
      if (panel !== null && morph.panel !== panel) return false
      if (!keyword) return true
      return morph.name.toLowerCase().includes(keyword)
        || morph.englishName.toLowerCase().includes(keyword)
        || morphLabel(morph.name).toLowerCase().includes(keyword)
    })
}

function renderMorphList() {
  dom.morphList.innerHTML = ''
  if (!state.model) {
    dom.morphList.innerHTML = '<li class="dim">未打开模型</li>'
    return
  }
  const items = visibleMorphs()
  if (!items.length) {
    dom.morphList.innerHTML = '<li class="dim">没有匹配的表情</li>'
    return
  }
  for (const { morph, index } of items) {
    const row = document.createElement('li')
    row.className = 'morph-row' + (index === state.selectedMorph ? ' active' : '')
    row.dataset.index = String(index)
    const weight = state.kit ? state.kit.getMorphWeight(index) : 0
    row.innerHTML = `
      <div class="top">
        <span class="name" title="${escapeHtml(morph.name)}">${escapeHtml(morphLabel(morph.name))}${hasMorphLabel(morph.name) ? `<span class="dim"> ${escapeHtml(morph.name)}</span>` : ''}</span>
        <span class="tag">${escapeHtml(shortType(morph.type))}</span>
      </div>
      <span class="val">${Math.round(weight * 100)}</span>
      <input type="range" min="0" max="100" value="${Math.round(weight * 100)}" aria-label="${escapeHtml(morph.name)} 权重">
    `
    row.querySelector('.name').addEventListener('click', () => {
      state.selectedMorph = index
      renderMorphList()
      renderMorphDetail()
    })
    row.querySelector('input').addEventListener('input', event => {
      const value = Number(event.target.value) / 100
      state.kit?.setMorph(index, value)
      row.querySelector('.val').textContent = String(Math.round(value * 100))
    })
    dom.morphList.append(row)
  }
}

function shortType(type) {
  return ({
    [MORPH_TYPE.GROUP]: '组',
    [MORPH_TYPE.VERTEX]: '顶点',
    [MORPH_TYPE.BONE]: '骨骼',
    [MORPH_TYPE.UV]: 'UV',
    [MORPH_TYPE.UV1]: 'UV+1',
    [MORPH_TYPE.UV2]: 'UV+2',
    [MORPH_TYPE.UV3]: 'UV+3',
    [MORPH_TYPE.UV4]: 'UV+4',
    [MORPH_TYPE.MATERIAL]: '材质',
    [MORPH_TYPE.FLIP]: '翻转',
    [MORPH_TYPE.IMPULSE]: '冲量',
  })[type] || `#${type}`
}

function morphElementFields(type) {
  if (type === MORPH_TYPE.GROUP || type === MORPH_TYPE.FLIP) {
    return [{ key: 'index', label: 'Morph', kind: 'morph' }, { key: 'ratio', label: '权重', size: 1 }]
  }
  if (type === MORPH_TYPE.VERTEX) {
    return [{ key: 'index', label: '顶点', size: 1 }, { key: 'position', label: '位移', size: 3 }]
  }
  if (type === MORPH_TYPE.BONE) {
    return [
      { key: 'index', label: '骨骼', kind: 'bone' },
      { key: 'position', label: '位移', size: 3 },
      { key: 'rotation', label: '旋转', size: 4 },
    ]
  }
  if (type === MORPH_TYPE.UV || (type >= MORPH_TYPE.UV1 && type <= MORPH_TYPE.UV4)) {
    return [{ key: 'index', label: '顶点', size: 1 }, { key: 'uv', label: 'UV', size: 4 }]
  }
  if (type === MORPH_TYPE.MATERIAL) {
    return [
      { key: 'index', label: '材质', kind: 'material' },
      { key: 'type', label: '模式', options: [{ value: 0, label: '乘算' }, { value: 1, label: '加算' }] },
      { key: 'diffuse', label: '颜色', size: 4 },
      { key: 'shininess', label: '光泽', size: 1 },
    ]
  }
  return [{ key: 'index', label: '刚体', size: 1 }, { key: 'speed', label: '速度', size: 3 }]
}

function elementValue(element, key) {
  const value = element[key]
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return Array.from(value)
  return value
}

function renderMorphDetail() {
  if (!state.model) {
    dom.morphDetail.innerHTML = '<div class="dim">未打开模型。</div>'
    return
  }
  const index = state.selectedMorph
  const morph = state.model.morphs[index]
  if (!morph) {
    dom.morphDetail.innerHTML = '<div class="hint">在左边点一个表情名，这里能改它的名字、面板和元素。</div>'
    return
  }
  const fields = morphElementFields(morph.type)
  const rows = morph.elements.slice(0, 400).map((element, elementIndex) => `
    <div class="elem-row" data-elem="${elementIndex}">
      <span class="idx" title="元素 ${elementIndex}">#${elementIndex}</span>
      <div class="vals">${fields.map(field => renderElementInput(field, element)).join('')}</div>
      <button class="del" type="button" data-del="${elementIndex}" title="删除元素">×</button>
    </div>
  `).join('')

  dom.morphDetail.innerHTML = `
    <h4>${escapeHtml(morphLabel(morph.name))}${hasMorphLabel(morph.name) ? ` <span class="dim">${escapeHtml(morph.name)}</span>` : ''} <span class="dim">· ${morphTypeName(morph.type)}</span></h4>
    <div class="field-row"><span>名称</span><input type="text" id="morphName" value="${escapeHtml(morph.name)}"></div>
    <div class="field-row"><span>英文名</span><input type="text" id="morphEnglish" value="${escapeHtml(morph.englishName || '')}"></div>
    <div class="field-row"><span>面板</span>
      <select id="morphPanel">${MORPH_PANEL_NAMES.map((name, panel) => `<option value="${panel}" ${panel === morph.panel ? 'selected' : ''}>${name}</option>`).join('')}</select>
    </div>
    <div class="field-row"><span>元素数</span><span class="mono">${morph.elements.length}${morph.elements.length > 400 ? '（只显示前 400 个）' : ''}</span></div>
    <div class="hint">${morphHint(morph)}</div>
    <div class="section-title">元素</div>
    ${rows || '<div class="hint">这个表情还没有元素。</div>'}
    <details class="elem"><summary>＋ 添加元素</summary><div class="inner" id="elemAddBox"></div></details>
    <div class="row" style="margin-top:10px">
      <button type="button" class="danger" id="btnDeleteMorph">删除这个表情</button>
      <button type="button" id="btnMorphUp">上移</button>
      <button type="button" id="btnMorphDown">下移</button>
    </div>
  `

  $('#morphName', dom.morphDetail).addEventListener('change', event => {
    updateMorph(state.model, index, { name: event.target.value })
    syncMorphNames()
    renderMorphList()
    setDirty(true)
    toast('名字已改（保存后写入 .pmx）')
  })
  $('#morphEnglish', dom.morphDetail).addEventListener('change', event => {
    updateMorph(state.model, index, { englishName: event.target.value })
    setDirty(true)
  })
  $('#morphPanel', dom.morphDetail).addEventListener('change', event => {
    updateMorph(state.model, index, { panel: Number(event.target.value) })
    renderMorphList()
    setDirty(true)
  })
  dom.morphDetail.querySelectorAll('[data-del]').forEach(button => {
    button.addEventListener('click', () => {
      removeMorphElement(state.model, index, Number(button.dataset.del))
      afterMorphElementChange(index)
    })
  })
  dom.morphDetail.querySelectorAll('.elem-row input, .elem-row select').forEach(input => {
    input.addEventListener('change', () => {
      const row = input.closest('.elem-row')
      const elementIndex = Number(row.dataset.elem)
      const patch = readElementForm(row, fields)
      updateMorphElement(state.model, index, elementIndex, patch)
      afterMorphElementChange(index)
    })
  })
  $('#btnDeleteMorph', dom.morphDetail).addEventListener('click', async () => {
    const confirmed = await modal({
      title: `删除表情「${morph.name}」？`,
      fields: [],
      okText: '删除',
    })
    if (!confirmed) return
    const result = deleteMorph(state.model, index)
    if (state.kit) state.kit.rebuildMorphTargets()
    state.selectedMorph = -1
    setDirty(true)
    renderMorphList()
    renderMorphDetail()
    toast(`已删除「${result.name}」（清理组引用 ${result.fixedGroups} 处、展示枠 ${result.fixedFrames} 处）`)
  })
  $('#btnMorphUp', dom.morphDetail).addEventListener('click', () => moveSelectedMorph(-1))
  $('#btnMorphDown', dom.morphDetail).addEventListener('click', () => moveSelectedMorph(1))

  buildElementAddForm(index, morph, fields)
}

function morphHint(morph) {
  if (morph.type === MORPH_TYPE.VERTEX) return '顶点位移表情：改的是「形状键」本身。滑杆只是预览，不写进 .pmx。'
  if (morph.type === MORPH_TYPE.GROUP) return '组表情：按权重引用其它表情，MMD 里用它把多个小表情合成一个。'
  if (morph.type === MORPH_TYPE.BONE) return '骨骼表情：位移/旋转骨骼，常见于视线、呼吸。'
  if (morph.type === MORPH_TYPE.MATERIAL) return '材质表情：改材质颜色/透明度/光泽。'
  if (morph.type === MORPH_TYPE.UV) return 'UV 表情：移动 UV，眼睛高光之类。预览未实现，保存有效。'
  return ''
}

function renderElementInput(field, element) {
  const value = elementValue(element, field.key)
  if (field.options) {
    return `<select data-key="${field.key}">${field.options.map(option => `<option value="${option.value}" ${Number(value) === Number(option.value) ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`
  }
  if (field.kind === 'morph') {
    return `<input type="number" data-key="${field.key}" value="${Number(value) || 0}" min="0" step="1">`
  }
  if (field.kind === 'bone' || field.kind === 'material') {
    return `<input type="number" data-key="${field.key}" value="${Number(value) || 0}" step="1">`
  }
  if (field.size === 1) {
    return `<input type="number" data-key="${field.key}" value="${Number(value)}" step="0.001">`
  }
  return Array.from({ length: field.size }, (_, i) => `
    <input type="number" data-key="${field.key}" data-i="${i}" value="${fixed(value[i] || 0, 4)}" step="0.001">
  `).join('')
}

function readElementForm(row, fields) {
  const patch = {}
  for (const field of fields) {
    if (field.options || field.size === 1) {
      const input = row.querySelector(`[data-key="${field.key}"][data-i], select[data-key="${field.key}"], input[data-key="${field.key}"]`)
      patch[field.key] = Number(input?.value)
    } else {
      const values = Array.from(row.querySelectorAll(`[data-key="${field.key}"][data-i]`)).map(input => Number(input.value))
      patch[field.key] = values
    }
  }
  return patch
}

function buildElementAddForm(morphIndex, morph, fields) {
  const box = $('#elemAddBox', dom.morphDetail)
  if (!box) return
  const inputs = fields.map(field => {
    if (field.options) {
      return `<span class="add-field">${field.label}<select data-key="${field.key}">${field.options.map(option => `<option value="${option.value}">${option.label}</option>`).join('')}</select></span>`
    }
    if (field.size === 1) {
      return `<span class="add-field">${field.label}<input type="number" data-key="${field.key}" value="0" step="0.001"></span>`
    }
    return `<span class="add-field">${field.label}${Array.from({ length: field.size }, (_, i) => `<input type="number" data-key="${field.key}" data-i="${i}" value="0" step="0.001" style="width:58px">`).join('')}</span>`
  }).join('')
  box.innerHTML = `<div class="row wrap">${inputs}<button type="button" id="btnAddElement">添加</button></div>`
  $('#btnAddElement', box).addEventListener('click', () => {
    const patch = {}
    for (const field of fields) {
      if (field.options || field.size === 1) {
        const input = box.querySelector(`select[data-key="${field.key}"], input[data-key="${field.key}"]`)
        patch[field.key] = input ? Number(input.value) : 0
      } else {
        patch[field.key] = Array.from(box.querySelectorAll(`input[data-key="${field.key}"][data-i]`)).map(input => Number(input.value))
      }
    }
    if (morph.type === MORPH_TYPE.VERTEX) patch.index = Math.max(0, Math.min(state.model.vertices.count - 1, Number(patch.index) || 0))
    addMorphElement(state.model, morphIndex, patch)
    afterMorphElementChange(morphIndex)
    toast('已添加元素')
  })
}

function afterMorphElementChange(index) {
  setDirty(true)
  if (state.kit) state.kit.refreshMorphTarget(index)
  const weight = state.kit ? state.kit.getMorphWeight(index) : 0
  if (state.kit && weight) state.kit.setMorph(index, weight)
  renderMorphDetail()
}

function moveSelectedMorph(delta) {
  const index = state.selectedMorph
  if (!state.model || index < 0) return
  if (!moveMorph(state.model, index, delta)) return
  if (state.kit) state.kit.rebuildMorphTargets()
  state.selectedMorph = index + delta
  setDirty(true)
  renderMorphList()
  renderMorphDetail()
}

function syncMorphNames() {
  if (!state.model || !state.kit) return
  const kit = state.kit
  if (kit.morphMode !== 'eager') return
  const attributes = kit.geometry.morphAttributes.position || []
  state.model.morphs.forEach((morph, index) => {
    if (attributes[index]) attributes[index].name = morph.name
  })
  kit.mesh.updateMorphTargets()
}

async function newMorph() {
  if (!state.model) return
  const values = await modal({
    title: '新建表情',
    fields: [
      { key: 'name', label: '名称', value: `新表情${state.model.morphs.length + 1}` },
      {
        key: 'type',
        label: '类型',
        options: [
          { value: MORPH_TYPE.VERTEX, label: '顶点（形状键）' },
          { value: MORPH_TYPE.GROUP, label: '组（引用其它表情）' },
          { value: MORPH_TYPE.MATERIAL, label: '材质' },
          { value: MORPH_TYPE.BONE, label: '骨骼' },
          { value: MORPH_TYPE.UV, label: 'UV' },
        ],
      },
      {
        key: 'panel',
        label: '面板',
        options: MORPH_PANEL_NAMES.map((name, panel) => ({ value: panel, label: name })),
      },
    ],
    okText: '创建',
  })
  if (!values) return
  const { index } = addMorph(state.model, {
    name: values.name,
    type: Number(values.type),
    panel: Number(values.panel),
  })
  if (state.kit) state.kit.rebuildMorphTargets()
  state.selectedMorph = index
  setDirty(true)
  renderMorphList()
  renderMorphDetail()
  toast('已新建表情，添加元素后保存')
}

/* ------------------------------------------------------------------------- *
 * physics panel
 * ------------------------------------------------------------------------- */

function renderRigidList() {
  dom.rigidList.innerHTML = ''
  if (!state.model) {
    dom.rigidList.innerHTML = '<li class="dim">未打开模型</li>'
    return
  }
  state.model.rigidBodies.forEach((body, index) => {
    const item = document.createElement('li')
    item.className = index === state.selectedRigid ? 'active' : ''
    const bone = state.model.bones[body.boneIndex]
    item.innerHTML = `<span class="name" title="${escapeHtml(body.name)}">${escapeHtml(body.name || `刚体 ${index}`)}</span><span class="tag">${RIGID_SHAPE_NAMES[body.shapeType] || body.shapeType}</span>`
    item.title = `${body.name} · 骨骼 ${bone ? bone.name : body.boneIndex} · 组 ${body.groupIndex}`
    item.addEventListener('click', () => {
      state.selectedRigid = index
      renderRigidList()
      renderRigidDetail()
    })
    dom.rigidList.append(item)
  })
}

function numberRow(label, value, onChange, { step = 0.01, min, max } = {}) {
  return `<div class="field-row"><span>${escapeHtml(label)}</span><input type="number" value="${Number.isFinite(value) ? value : 0}" step="${step}"${min !== undefined ? ` min="${min}"` : ''}${max !== undefined ? ` max="${max}"` : ''} data-key="${escapeHtml(label)}"></div>`
}

function vecRow(label, values, onChange, size = 3, step = 0.01) {
  return `<div class="field-row"><span>${escapeHtml(label)}</span><div class="vec ${size === 4 ? 'four' : size === 2 ? 'two' : ''}">${Array.from({ length: size }, (_, i) => `<input type="number" value="${fixed(values[i] || 0, 4)}" step="${step}" data-vec="${escapeHtml(label)}" data-i="${i}">`).join('')}</div></div>`
}

function renderRigidDetail() {
  if (!state.model) {
    dom.rigidDetail.innerHTML = '<div class="dim">未打开模型</div>'
    return
  }
  const index = state.selectedRigid
  const body = state.model.rigidBodies[index]
  if (!body) {
    dom.rigidDetail.innerHTML = '<div class="hint">选一个刚体编辑。</div>'
    return
  }
  const boneOptions = state.model.bones.map((bone, boneIndex) => `<option value="${boneIndex}" ${boneIndex === body.boneIndex ? 'selected' : ''}>${boneIndex}: ${escapeHtml(bone.name)}</option>`).join('')
  dom.rigidDetail.innerHTML = `
    <h4>${escapeHtml(body.name || `刚体 ${index}`)} <span class="dim">· #${index}</span></h4>
    <div class="field-row"><span>名称</span><input type="text" value="${escapeHtml(body.name)}" data-key="name"></div>
    <div class="field-row"><span>绑定骨骼</span><select data-key="boneIndex"><option value="-1" ${body.boneIndex === -1 ? 'selected' : ''}>无</option>${boneOptions}</select></div>
    <div class="field-row"><span>物理模式</span><select data-key="type">${RIGID_MODE_NAMES.map((name, mode) => `<option value="${mode}" ${mode === body.type ? 'selected' : ''}>${name}</option>`).join('')}</select></div>
    <div class="field-row"><span>形状</span><select data-key="shapeType">${RIGID_SHAPE_NAMES.map((name, shape) => `<option value="${shape}" ${shape === body.shapeType ? 'selected' : ''}>${name}</option>`).join('')}</select></div>
    ${numberRow('组 0-15', body.groupIndex, null, { step: 1, min: 0, max: 15 })}
    ${numberRow('碰撞遮罩', body.groupTarget, null, { step: 1, min: 0, max: 65535 })}
    <div class="section-title">尺寸</div>
    ${numberRow('宽 width', body.width)}
    ${numberRow('高 height', body.height)}
    ${numberRow('深 depth', body.depth)}
    <div class="section-title">换算</div>
    ${numberRow('质量 weight', body.weight)}
    ${numberRow('移动衰减', body.positionDamping)}
    ${numberRow('旋转衰减', body.rotationDamping)}
    ${numberRow('反弹力', body.restitution)}
    ${numberRow('摩擦力', body.friction)}
    ${vecRow('位置 偏移', body.position)}
    ${vecRow('旋转 弧度', body.rotation)}
    <div class="hint">位置是相对绑定骨骼的偏移（PMX 原始坐标，Z 轴与 MMD 一致）。改完会立即写入内存模型，保存时落盘。</div>
  `
  bindNumberInputs(dom.rigidDetail, (key, value, i) => {
    if (i === undefined) {
      updateRigidBody(state.model, index, { [mapRigidKey(key)]: value })
    } else {
      const current = state.model.rigidBodies[index][mapRigidKey(key)].slice()
      current[i] = value
      updateRigidBody(state.model, index, { [mapRigidKey(key)]: current })
    }
    afterPhysicsEdit()
  }, { name: 'name', boneIndex: 'boneIndex', type: 'type', shapeType: 'shapeType', 'groupIndex': 'groupIndex', 'groupTarget': 'groupTarget' })
  bindSelectInputs(dom.rigidDetail, (key, value) => {
    updateRigidBody(state.model, index, {
      [mapRigidKey(key)]: key === 'name' ? value : Number(value),
    })
    afterPhysicsEdit()
  })
}

const RIGID_LABELS = {
  '组 0-15': 'groupIndex',
  '碰撞遮罩': 'groupTarget',
  '宽 width': 'width',
  '高 height': 'height',
  '深 depth': 'depth',
  '质量 weight': 'weight',
  '移动衰减': 'positionDamping',
  '旋转衰减': 'rotationDamping',
  '反弹力': 'restitution',
  '摩擦力': 'friction',
  '位置 偏移': 'position',
  '旋转 弧度': 'rotation',
  name: 'name',
  boneIndex: 'boneIndex',
  type: 'type',
  shapeType: 'shapeType',
}

function mapRigidKey(label) {
  return RIGID_LABELS[label] || label
}

function bindNumberInputs(root, handler, typeMap = {}) {
  root.querySelectorAll('input[type=number]').forEach(input => {
    input.addEventListener('change', () => {
      const vecKey = input.dataset.vec
      if (vecKey) handler(vecKey, Number(input.value), Number(input.dataset.i))
      else handler(input.dataset.key, Number(input.value))
    })
  })
  root.querySelectorAll('input[type=text]').forEach(input => {
    input.addEventListener('change', () => handler(input.dataset.key, input.value))
  })
  void typeMap
}

function bindSelectInputs(root, handler) {
  root.querySelectorAll('select[data-key]').forEach(select => {
    select.addEventListener('change', () => handler(select.dataset.key, select.value))
  })
}

function afterPhysicsEdit() {
  setDirty(true)
  if (state.kit) {
    state.kit.syncPhysicsFromModel()
    renderSpring()
  }
}

function renderJointList() {
  dom.jointList.innerHTML = ''
  if (!state.model) {
    dom.jointList.innerHTML = '<li class="dim">未打开模型</li>'
    return
  }
  state.model.constraints.forEach((joint, index) => {
    const item = document.createElement('li')
    item.className = index === state.selectedJoint ? 'active' : ''
    item.innerHTML = `<span class="name" title="${escapeHtml(joint.name)}">${escapeHtml(joint.name || `关节 ${index}`)}</span><span class="tag">${joint.rigidBodyIndex1}→${joint.rigidBodyIndex2}</span>`
    item.addEventListener('click', () => {
      state.selectedJoint = index
      renderJointList()
      renderJointDetail()
    })
    dom.jointList.append(item)
  })
}

function renderJointDetail() {
  if (!state.model) {
    dom.jointDetail.innerHTML = '<div class="dim">未打开模型</div>'
    return
  }
  const index = state.selectedJoint
  const joint = state.model.constraints[index]
  if (!joint) {
    dom.jointDetail.innerHTML = '<div class="hint">选一个关节编辑。</div>'
    return
  }
  dom.jointDetail.innerHTML = `
    <h4>${escapeHtml(joint.name || `关节 ${index}`)} <span class="dim">· #${index}</span></h4>
    <div class="field-row"><span>名称</span><input type="text" value="${escapeHtml(joint.name)}" data-key="name"></div>
    ${numberRow('刚体 1', joint.rigidBodyIndex1, null, { step: 1, min: 0 })}
    ${numberRow('刚体 2', joint.rigidBodyIndex2, null, { step: 1, min: 0 })}
    ${vecRow('位置', joint.position)}
    ${vecRow('旋转 弧度', joint.rotation)}
    <div class="section-title">移动范围</div>
    ${vecRow('移动下限', joint.translationLimitation1)}
    ${vecRow('移动上限', joint.translationLimitation2)}
    <div class="section-title">旋转范围（弧度）</div>
    ${vecRow('旋转下限', joint.rotationLimitation1)}
    ${vecRow('旋转上限', joint.rotationLimitation2)}
    <div class="section-title">弹簧</div>
    ${vecRow('移动弹簧', joint.springPosition)}
    ${vecRow('旋转弹簧', joint.springRotation)}
  `
  bindNumberInputs(dom.jointDetail, (key, value, i) => {
    const mapped = JOINT_LABELS[key] || key
    if (i === undefined) {
      updateConstraint(state.model, index, { [mapped]: key === 'name' ? value : value })
    } else {
      const current = Array.from(state.model.constraints[index][mapped])
      current[i] = value
      updateConstraint(state.model, index, { [mapped]: current })
    }
    afterPhysicsEdit()
  })
  bindSelectInputs(dom.jointDetail, () => {})
}

const JOINT_LABELS = {
  '刚体 1': 'rigidBodyIndex1',
  '刚体 2': 'rigidBodyIndex2',
  '位置': 'position',
  '旋转 弧度': 'rotation',
  '移动下限': 'translationLimitation1',
  '移动上限': 'translationLimitation2',
  '旋转下限': 'rotationLimitation1',
  '旋转上限': 'rotationLimitation2',
  '移动弹簧': 'springPosition',
  '旋转弹簧': 'springRotation',
  name: 'name',
}

function renderSpring() {
  if (!state.kit) {
    dom.springStats.textContent = '打开模型后显示。'
    dom.springChains.innerHTML = ''
    return
  }
  const rig = state.kit.springRig
  const stats = rig.stats || { chains: 0, joints: 0, colliders: 0 }
  dom.springStats.innerHTML = `识别到 <b>${stats.chains}</b> 条链 · <b>${stats.joints}</b> 个关节 · <b>${stats.colliders}</b> 个碰撞体。弹簧骨只借用 PMX 的刚体链关系，不跑 Bullet，不会炸。`
  dom.springChains.innerHTML = rig.chains.slice(0, 120).map((chain, index) => {
    const names = chain.joints.map(joint => state.model.bones[joint.bone]?.name || `#${joint.bone}`)
    return `<li title="${escapeHtml(names.join(' → '))}"><span class="name">${escapeHtml(chain.name || `链 ${index}`)} · ${names.length} 节</span><span class="dim">${escapeHtml(names[0] || '')}</span></li>`
  }).join('') || '<li class="dim">没有识别到弹簧链</li>'
}

/* ------------------------------------------------------------------------- *
 * VMD
 * ------------------------------------------------------------------------- */

function renderMotionSelect() {
  const select = dom.motionSelect
  const current = select.value
  select.innerHTML = '<option value="">选择动作…</option>'
  for (const motion of state.manifest.motions) {
    const option = document.createElement('option')
    option.value = motion.url
    option.textContent = motion.title
    select.append(option)
  }
  if (current) select.value = current
}

function stopVmd(resetPose = true) {
  if (state.vmd) {
    try {
      state.vmd.helper?.remove(state.kit?.mesh)
    } catch {
      // the helper throws when the mesh was not added; nothing to clean up
    }
    state.vmd = null
  }
  if (resetPose && state.kit) {
    state.kit.resetPose()
    state.kit.resetSpring()
  }
  dom.vmdSeek.value = '0'
  dom.vmdSeek.disabled = true
  dom.vmdTime.textContent = '0.00s'
  dom.vmdName.textContent = ''
  dom.play.textContent = '▶ 播放'
  updateButtons()
}

async function loadVmd(url, name) {
  if (!state.kit) {
    toast('先打开一个模型', true)
    return
  }
  stopVmd(true)
  const loader = new MMDLoader()
  dom.vmdName.textContent = name
  dom.play.disabled = true
  const clip = await new Promise((resolve, reject) => {
    loader.loadAnimation(url, state.kit.mesh, resolve, undefined, reject)
  }).catch(error => {
    toast(`动作加载失败：${error && error.message ? error.message : error}`, true)
    return null
  })
  if (!clip) {
    dom.play.disabled = false
    return
  }
  const helper = new MMDAnimationHelper({ afterglow: 2.0, sync: false })
  helper.add(state.kit.mesh, { animation: clip, physics: false })
  state.vmd = {
    helper,
    clip,
    url,
    name,
    duration: clip.duration || 0,
    time: 0,
    playing: false,
    speed: Number(dom.speed.value) || 1,
    loop: dom.loop.checked,
  }
  dom.vmdSeek.disabled = false
  dom.vmdSeek.value = '0'
  dom.play.disabled = false
  dom.play.textContent = '▶ 播放'
  updateButtons()
  toast(`动作就绪：${name} · ${(clip.duration || 0).toFixed(1)}s · ${clip.tracks.length} 条轨道`)
}

function stepVmd(dt) {
  const vmd = state.vmd
  if (!vmd) return
  const delta = dt * vmd.speed
  vmd.time += delta
  if (vmd.time >= vmd.duration) {
    if (vmd.loop) {
      vmd.time = 0
      const objects = vmd.helper.objects.get(state.kit.mesh)
      objects?.mixer?.setTime(0)
    } else {
      vmd.time = vmd.duration
      togglePlay(false)
    }
  }
  vmd.helper.update(delta)
  if (vmd.loop && vmd.time === 0) {
    // after wrapping, put the mixer back at the start as well
    const objects = vmd.helper.objects.get(state.kit.mesh)
    objects?.mixer?.setTime(0)
  }
  dom.vmdSeek.value = String(Math.round((vmd.time / Math.max(vmd.duration, 0.001)) * 1000))
  dom.vmdTime.textContent = `${vmd.time.toFixed(2)}s / ${vmd.duration.toFixed(2)}s`
}

function togglePlay(force) {
  if (!state.vmd) return
  const vmd = state.vmd
  vmd.playing = force === undefined ? !vmd.playing : Boolean(force)
  dom.play.textContent = vmd.playing ? '⏸ 暂停' : '▶ 播放'
  if (vmd.playing) {
    state.kit?.setSpringEnabled(false)
    dom.badges.spring.textContent = 'VMD 播放中'
  } else {
    state.kit?.setSpringEnabled(state.springEnabled)
    renderBadges()
  }
}

/* ------------------------------------------------------------------------- *
 * info & save
 * ------------------------------------------------------------------------- */

function modelBounds(model) {
  const position = model.vertices.position
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < position.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = position[i + axis]
      if (value < min[axis]) min[axis] = value
      if (value > max[axis]) max[axis] = value
    }
  }
  return {
    min,
    max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  }
}

/** Vormio-style "顶点数 = 不同位置有几个": duplicate positions collapse. */
function uniquePositionCount(model) {
  const count = model.vertices.count
  if (count > 400000) return null
  const position = model.vertices.position
  const seen = new Set()
  for (let i = 0; i < position.length; i += 3) {
    seen.add(`${position[i]},${position[i + 1]},${position[i + 2]}`)
  }
  return seen.size
}

function textureUsage(model, index) {
  const uses = []
  for (const material of model.materials) {
    const name = material.name || '材质'
    if (material.textureIndex === index) uses.push(`${name} · 贴图`)
    if (material.sphereIndex === index && material.sphereMode !== 0) uses.push(`${name} · 球面`)
    if (material.toonFlag === 0 && material.toonIndex === index) uses.push(`${name} · Toon`)
  }
  return uses
}

function fmtVec(vector) {
  return vector.map(value => (Math.abs(value) < 0.0005 ? 0 : value).toFixed(3)).join(', ')
}

function renderInfo() {
  if (!state.model) {
    dom.info.innerHTML = '<div class="hint">未打开模型。</div>'
    return
  }
  const meta = state.model.metadata
  const stats = state.model.stats
  const morphTypes = new Map()
  for (const morph of state.model.morphs) morphTypes.set(morph.type, (morphTypes.get(morph.type) || 0) + 1)
  const typeLines = [...morphTypes].map(([type, count]) => `${shortType(type)} ${count}`).join(' · ')
  const groups = new Map()
  for (const body of state.model.rigidBodies) groups.set(body.groupIndex, (groups.get(body.groupIndex) || 0) + 1)
  const groupLines = [...groups].sort((a, b) => a[0] - b[0]).map(([group, count]) => `组${group}: ${count}`).join(' · ')

  const bounds = modelBounds(state.model)
  const unique = uniquePositionCount(state.model)
  const shown = new Set()
  for (const frame of state.model.frames) {
    for (const element of frame.elements) if (element.target === 0) shown.add(element.index)
  }
  const hiddenBones = state.model.bones.length - shown.size
  const ikBones = state.model.bones.filter(bone => (bone.flag & BONE_FLAG.IK) !== 0).length
  const morphPanels = state.model.frames
    .filter(frame => frame.elements.some(element => element.target === 1))
    .map(frame => frame.name)
    .filter(Boolean)
  const builtinToon = state.model.materials.filter(material => material.toonFlag !== 0).length

  const comment = String(meta.comment || '').trim()
  const englishComment = String(meta.englishComment || '').trim()
  const textureRows = state.model.textures.map((texture, index) => {
    const uses = textureUsage(state.model, index)
    const useLine = uses.length
      ? `${uses.slice(0, 4).join(' · ')}${uses.length > 4 ? ` 等 ${uses.length} 处` : ''}`
      : '未被材质引用'
    return `<div class="tex-row">
      <span class="mono" title="${escapeHtml(String(texture))}">${escapeHtml(String(texture) || '（空路径）')}</span>
      <span class="tex-status" data-tex-status="${index}">检查中…</span>
      <span class="tex-uses">${escapeHtml(useLine)}</span>
    </div>`
  }).join('')

  dom.info.innerHTML = `
    <h4>${escapeHtml(meta.modelName || '未命名')}</h4>
    <div class="hint">${escapeHtml(meta.englishModelName || '')}</div>
    <div class="section-title">文件</div>
    <div class="field-row"><span>路径</span><span class="mono">${escapeHtml(state.path || '（本地文件，未在 root 下）')}</span></div>
    <div class="field-row"><span>格式</span><span>${meta.format === 'pmd' ? `PMD ${meta.version} · 只读` : `PMX ${meta.version}`}</span></div>
    <div class="field-row"><span>大小</span><span>${bytes(stats.byteLength)}</span></div>
    <div class="field-row"><span>编码</span><span>${meta.encoding === 'shift-jis' ? 'Shift-JIS（PMD）' : meta.encoding === 0 ? 'UTF-16LE' : 'UTF-8'}${meta.format === 'pmd' ? '' : ` · 附加UV ${meta.additionalUvNum}`}</span></div>
    <div class="field-row"><span>坐标</span><span>${meta.format === 'pmd' ? 'MMD 原始（左手系），渲染时转换' : 'PMX 原始（左手系），渲染时转换'}</span></div>
    <div class="section-title">几何</div>
    <div class="field-row"><span>顶点</span><span>${stats.vertexCount.toLocaleString()}${unique === null ? '（大模型，未去重统计）' : ` · 不同位置 ${unique.toLocaleString()}`}</span></div>
    <div class="field-row"><span>面</span><span>${stats.faceCount.toLocaleString()} 三角面</span></div>
    <div class="field-row"><span>材质/贴图</span><span>${stats.materialCount} / ${stats.textureCount}${builtinToon ? ` · ${builtinToon} 个内置 Toon` : ''}</span></div>
    <div class="field-row"><span>骨骼</span><span>${stats.boneCount}${ikBones ? ` · IK ${ikBones}` : ''}${hiddenBones > 0 ? ` · 未显示 ${hiddenBones}` : ''}</span></div>
    <div class="field-row"><span>包围盒</span><span class="mono">${fmtVec(bounds.size)}（文件单位）</span></div>
    <div class="hint mono">min ${escapeHtml(fmtVec(bounds.min))} · max ${escapeHtml(fmtVec(bounds.max))}</div>
    ${comment || englishComment ? `
      <div class="section-title">模型说明 / 使用条款</div>
      <details class="comment"><summary>展开文件里写的内容</summary>
        ${comment ? `<pre>${escapeHtml(comment)}</pre>` : ''}
        ${englishComment ? `<pre class="dim">${escapeHtml(englishComment)}</pre>` : ''}
      </details>` : ''}
    <div class="section-title">贴图引用</div>
    <div class="tex-table">${textureRows || '<div class="hint">没有贴图。</div>'}</div>
    ${builtinToon ? `<div class="hint">${builtinToon} 个材质使用 MMD 内置共享 Toon（toon01–10），没有对应文件，标记为未检查。</div>` : ''}
    <div class="section-title">材质</div>
    <details class="comment"><summary>${stats.materialCount} 个材质</summary>
      ${state.model.materials.map(material => {
        const flags = materialFlagNames(material.flag)
        const toon = material.toonFlag === 0
          ? (modelTexturePath(state.model, material.toonIndex) || '无')
          : `内置 toon${String(material.toonIndex + 1).padStart(2, '0')}`
        return `<div class="tex-row">
          <span class="mono" title="${escapeHtml(material.englishName || '')}">${escapeHtml(material.name || '材质')}</span>
          <span class="dim">${material.faceCount.toLocaleString()} 面</span>
          <span class="tex-uses">贴图 ${escapeHtml(modelTexturePath(state.model, material.textureIndex) || '无')} · Toon ${escapeHtml(toon)}${flags.length ? ` · ${escapeHtml(flags.join('/'))}` : ''}</span>
        </div>`
      }).join('')}
    </details>
    <div class="section-title">表情</div>
    <div class="field-row"><span>总数</span><span>${stats.morphCount}</span></div>
    <div class="hint">${typeLines}</div>
    ${morphPanels.length ? `<div class="hint">面板：${escapeHtml(morphPanels.slice(0, 6).join(' · '))}${morphPanels.length > 6 ? ` 等 ${morphPanels.length} 个` : ''}</div>` : ''}
    <div class="section-title">物理</div>
    <div class="field-row"><span>刚体/关节</span><span>${stats.rigidBodyCount} / ${stats.constraintCount}</span></div>
    <div class="hint">${groupLines}</div>
    <div class="section-title">预览</div>
    <div class="field-row"><span>表情模式</span><span>${state.kit ? (state.kit.morphMode === 'eager' ? '全部实时混合' : '单表情按需（大模型内存保护）') : '—'}</span></div>
    <div class="field-row"><span>弹簧链</span><span>${state.kit ? `${state.kit.springRig.stats.chains} 条` : '—'}</span></div>
    <div class="hint">${state.readOnly
      ? 'PMD 只读：不能在制作台保存；需要编辑请先用 MMD / PMXEditor 转成 PMX。'
      : '保存 = 把当前内存里的模型写回 .pmx；没改过的字段按原字节写回，改过的只有你动的那部分。'}</div>
  `
  void checkTextureRefs()
}

/**
 * Vormio-style reference check: resolve each texture path against the model's
 * own URL and HEAD it. Only paths under the served root can be checked; local
 * files and absolute paths stay "未检查" instead of pretending to be missing.
 */
async function checkTextureRefs() {
  if (!state.model) return
  const nodes = [...dom.info.querySelectorAll('[data-tex-status]')]
  if (!nodes.length) return
  const base = state.baseUrl || ''
  const cache = new Map()
  for (const node of nodes) {
    const index = Number(node.getAttribute('data-tex-status'))
    const raw = String(state.model.textures[index] || '')
    if (!raw) {
      node.textContent = '空路径'
      continue
    }
    if (!base) {
      node.textContent = '本地文件，未检查'
      node.classList.add('dim')
      continue
    }
    const clean = raw.replace(/\\/g, '/')
    if (/^[a-z]:/i.test(clean) || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith('/')) {
      node.textContent = '绝对路径，未检查'
      node.classList.add('dim')
      continue
    }
    let url
    try {
      url = new URL(clean, location.origin + base)
    } catch {
      node.textContent = '路径无效'
      continue
    }
    if (!cache.has(url.href)) {
      cache.set(url.href, fetch(url, { method: 'HEAD' }).then(response => (
        response.ok ? '✓ 找到' : response.status === 404 ? '缺失' : `HTTP ${response.status}`
      )).catch(() => '未检查'))
    }
    const status = await cache.get(url.href)
    node.textContent = status
    if (status === '缺失') node.classList.add('missing')
  }
}

/* ------------------------------------------------------------------------- *
 * structure tree (bones / materials, read-only)
 * ------------------------------------------------------------------------- */

/** Depth of every bone in the parent chain; used for indentation only. */
function boneDepths(model) {
  const cache = new Array(model.bones.length).fill(-1)
  const visiting = new Set()
  const depth = index => {
    if (index < 0 || index >= model.bones.length) return 0
    if (cache[index] >= 0) return cache[index]
    if (visiting.has(index)) return 0
    visiting.add(index)
    const parent = model.bones[index].parentIndex
    cache[index] = parent >= 0 && parent < model.bones.length && parent !== index ? depth(parent) + 1 : 0
    visiting.delete(index)
    return cache[index]
  }
  for (let i = 0; i < model.bones.length; i += 1) depth(i)
  return cache
}

function modelTexturePath(model, index) {
  if (index < 0 || index >= model.textures.length) return ''
  return String(model.textures[index]).replace(/\\/g, '/')
}

function boneFlagNames(flag) {
  const names = []
  if (flag & BONE_FLAG.ROTATABLE) names.push('可旋转')
  if (flag & BONE_FLAG.MOVABLE) names.push('可移动')
  if (flag & BONE_FLAG.VISIBLE) names.push('显示')
  if (flag & BONE_FLAG.ENABLED) names.push('启用')
  if (flag & BONE_FLAG.IK) names.push('IK')
  if (flag & BONE_FLAG.INHERIT_ROTATION) names.push('继承旋转')
  if (flag & BONE_FLAG.INHERIT_TRANSLATION) names.push('继承平移')
  if (flag & BONE_FLAG.FIXED_AXIS) names.push('固定轴')
  if (flag & BONE_FLAG.LOCAL_COORDINATE) names.push('局部坐标')
  if (flag & BONE_FLAG.PHYSICS_AFTER) names.push('物理后变形')
  if (flag & BONE_FLAG.EXTERNAL_PARENT) names.push('外部父')
  if (flag & BONE_FLAG.TAIL_IS_BONE) names.push('尾巴用骨骼')
  return names
}

function materialFlagNames(flag) {
  const names = []
  if (flag & 0x1) names.push('双面')
  if (flag & 0x2) names.push('地面阴影')
  if (flag & 0x4) names.push('投影')
  if (flag & 0x8) names.push('受影')
  if (flag & 0x10) names.push('描边')
  if (flag & 0x20) names.push('顶点色')
  if (flag & 0x40) names.push('点绘制')
  if (flag & 0x80) names.push('线绘制')
  return names
}

function renderTree() {
  if (!state.model) {
    dom.treeList.innerHTML = '<li class="dim">未打开模型</li>'
    dom.treeDetail.innerHTML = ''
    return
  }
  const keyword = state.treeSearch.trim().toLowerCase()
  dom.treeList.innerHTML = ''
  if (state.treeSeg === 'bone') {
    const depths = boneDepths(state.model)
    state.model.bones.forEach((bone, index) => {
      const haystack = (bone.name + ' ' + (bone.englishName || '')).toLowerCase()
      if (keyword && !haystack.includes(keyword)) return
      const item = document.createElement('li')
      item.className = index === state.treeBone ? 'active' : ''
      item.innerHTML = `<span class="bone-name" style="padding-left:${Math.min(depths[index], 16) * 9}px">${escapeHtml(bone.name)}`
        + `${bone.englishName ? `<span class="en">${escapeHtml(bone.englishName)}</span>` : ''}</span>`
        + `<span class="dim">#${index}</span>`
      item.addEventListener('click', () => {
        state.treeBone = index
        renderTree()
        renderTreeDetail()
      })
      dom.treeList.append(item)
    })
    if (!dom.treeList.children.length) dom.treeList.innerHTML = '<li class="dim">没有匹配的骨骼</li>'
  } else {
    state.model.materials.forEach((material, index) => {
      const texture = modelTexturePath(state.model, material.textureIndex)
      const haystack = (material.name + ' ' + (material.englishName || '') + ' ' + texture).toLowerCase()
      if (keyword && !haystack.includes(keyword)) return
      const item = document.createElement('li')
      item.className = index === state.treeMaterial ? 'active' : ''
      item.innerHTML = `<span class="bone-name">${escapeHtml(material.name)}</span>`
        + `<span class="dim">${escapeHtml(basename(texture) || '无贴图')} · ${material.faceCount} 面</span>`
      item.addEventListener('click', () => {
        state.treeMaterial = index
        renderTree()
        renderTreeDetail()
      })
      dom.treeList.append(item)
    })
    if (!dom.treeList.children.length) dom.treeList.innerHTML = '<li class="dim">没有匹配的材质</li>'
  }
  renderTreeDetail()
}

function renderTreeDetail() {
  if (!state.model) return
  if (state.treeSeg === 'bone') {
    const index = state.treeBone
    const bone = state.model.bones[index]
    if (!bone) {
      dom.treeDetail.innerHTML = '<div class="hint">在左边选一根骨骼。</div>'
      return
    }
    const parent = bone.parentIndex >= 0 ? state.model.bones[bone.parentIndex] : null
    const ik = bone.ik
    dom.treeDetail.innerHTML = `
      <h4>${escapeHtml(bone.name)} <span class="dim">· #${index}</span></h4>
      <div class="field-row"><span>英文名</span><span>${escapeHtml(bone.englishName || '—')}</span></div>
      <div class="field-row"><span>位置</span><span class="mono">${Array.from(bone.position).map(v => v.toFixed(3)).join(', ')}</span></div>
      <div class="field-row"><span>父骨骼</span><span>${parent ? `#${bone.parentIndex} ${escapeHtml(parent.name)}` : '无（根）'}</span></div>
      <div class="field-row"><span>变形阶层</span><span>${bone.layer}</span></div>
      <div class="field-row"><span>标志</span><span>${boneFlagNames(bone.flag).join(' · ') || '—'}</span></div>
      ${ik ? `<div class="field-row"><span>IK</span><span>目标 #${ik.effector} · ${ik.iteration} 次 · ${ik.links.length} 节</span></div>` : ''}
      <div class="hint">坐标是 PMX 原始值（左手系，未转换）。这一版骨骼只读；下一版再做摆姿势与改名。</div>
    `
  } else {
    const index = state.treeMaterial
    const material = state.model.materials[index]
    if (!material) {
      dom.treeDetail.innerHTML = '<div class="hint">在左边选一个材质。</div>'
      return
    }
    const rgb = material.diffuse
    const hex = '#' + [rgb[0], rgb[1], rgb[2]].map(v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('')
    const texture = modelTexturePath(state.model, material.textureIndex)
    const toon = material.toonFlag === 0 ? modelTexturePath(state.model, material.toonIndex) : `内置 toon${material.toonIndex + 1}`
    dom.treeDetail.innerHTML = `
      <h4>${escapeHtml(material.name)} <span class="dim">· #${index}</span></h4>
      <div class="field-row"><span>英文名</span><span>${escapeHtml(material.englishName || '—')}</span></div>
      <div class="field-row"><span>面数</span><span>${material.faceCount.toLocaleString()}</span></div>
      <div class="field-row"><span>颜色</span><span><i class="swatch" style="background:${hex}"></i>${hex} · 透明度 ${material.diffuse[3].toFixed(2)}</span></div>
      <div class="field-row"><span>贴图</span><span class="mono">${escapeHtml(texture || '无')}</span></div>
      <div class="field-row"><span>Toon</span><span class="mono">${escapeHtml(toon || '无')}</span></div>
      <div class="field-row"><span>描边</span><span>${material.edgeSize.toFixed(3)} · ${(material.flag & 0x10) ? '开' : '关'}</span></div>
      <div class="field-row"><span>标志</span><span>${materialFlagNames(material.flag).join(' · ') || '—'}</span></div>
      <div class="hint">这一版材质只读；刚体/关节和表情可以改，材质编辑下一版加。</div>
    `
  }
}

/* ------------------------------------------------------------------------- *
 * viewport toggles
 * ------------------------------------------------------------------------- */

function toggleSkeleton() {
  if (!state.kit) return
  if (skeletonHelper) {
    scene.remove(skeletonHelper)
    skeletonHelper = null
  } else {
    skeletonHelper = new THREE.SkeletonHelper(state.kit.mesh)
    skeletonHelper.material.depthTest = false
    scene.add(skeletonHelper)
  }
  dom.bonesButton.classList.toggle('on', Boolean(skeletonHelper))
}

function toggleWireframe() {
  if (!state.kit) return
  wireframe = !wireframe
  for (const material of state.kit.materials) {
    material.wireframe = wireframe
    material.needsUpdate = true
  }
  dom.wireButton.classList.toggle('on', wireframe)
}

async function saveModel(targetPath, { register = false, title } = {}) {
  if (!state.model) return false
  if (state.readOnly) {
    toast('PMD 是只读格式，不能保存；需要编辑请先用 MMD/PMXEditor 转成 PMX', true)
    return false
  }
  if (!targetPath) {
    toast('本地文件需要先「另存为」到模型目录', true)
    return false
  }
  const upgrades = ensureIndexSizes(state.model)
  const issues = validateModel(state.model)
  if (issues.length) {
    toast(`保存前检查未通过：${issues[0]}`, true)
    console.error(issues)
    return false
  }
  const buffer = writePmx(state.model)
  setBusy('写入 .pmx…')
  try {
    const url = `${API}/pmx/save?path=${encodeURIComponent(targetPath)}`
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: buffer,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status} ${await response.text()}`)
    const result = await response.json()
    setBusy(null)
    state.path = targetPath
    state.local = false
    state.title = title || state.title || basename(targetPath)
    dom.title.textContent = state.title
    setDirty(false)
    let message = `已保存：${targetPath}（${bytes(result.size || buffer.byteLength)}）`
    if (result.backup) message += ` · 备份 ${result.backup}`
    if (upgrades.length) message += ` · 索引升级 ${upgrades.join(',')}`
    toast(message)
    await loadFiles()
    if (register || !state.modelId) {
      const id = deriveId(targetPath)
      const registered = await registerModel({
        id,
        title: title || state.title,
        path: targetPath,
      })
      if (registered) {
        state.modelId = registered.id
        notifyParent('mmd-pet:model', { id: state.modelId })
        toast(`已登记到 models.json：${registered.title}（侧栏可直接选）`)
      }
    }
    updateButtons()
    return true
  } catch (error) {
    setBusy(null)
    toast(`保存失败：${error.message}`, true)
    console.error(error)
    return false
  }
}

function deriveId(path) {
  return basename(path).replace(/\.pmx$/i, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '-').slice(0, 60) || 'model'
}

async function registerModel(entry) {
  try {
    const response = await fetch(`${API}/pmx/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(entry),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json()
    await loadManifest()
    return data.model || null
  } catch (error) {
    toast(`登记 models.json 失败：${error.message}`, true)
    return null
  }
}

async function saveAs() {
  if (!state.model) return
  if (state.readOnly) {
    toast('PMD 是只读格式，不能另存为 .pmx', true)
    return
  }
  const base = state.path || `models/${basename(state.title || 'model').replace(/\.pmx$/i, '')}.pmx`
  const suggestion = base.replace(/\.pmx$/i, '') + '_edited.pmx'
  const values = await modal({
    title: '另存为（相对模型根目录的 .pmx 路径）',
    fields: [
      { key: 'path', label: '路径', value: suggestion, placeholder: 'models/新名字.pmx' },
      { key: 'title', label: '显示名', value: basename(suggestion).replace(/\.pmx$/i, '') },
    ],
    okText: '保存',
  })
  if (!values) return
  const target = String(values.path || '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (!/\.pmx$/i.test(target)) {
    toast('路径必须以 .pmx 结尾', true)
    return
  }
  await saveModel(target, { register: true, title: values.title })
}

/* ------------------------------------------------------------------------- *
 * startup
 * ------------------------------------------------------------------------- */

function wireEvents() {
  dom.morphSearch.addEventListener('input', event => {
    state.morphFilter = event.target.value
    renderMorphList()
  })
  dom.morphPanelFilter.addEventListener('change', event => {
    state.morphPanel = event.target.value
    renderMorphList()
  })
  $('#btnNewMorph').addEventListener('click', () => newMorph())
  $('#btnResetMorphs').addEventListener('click', () => {
    if (!state.kit) return
    state.kit.resetMorphs()
    renderMorphList()
    renderMorphDetail()
    toast('表情权重已复位（这只影响预览）')
  })

  for (const button of $$('#tabs button')) {
    button.addEventListener('click', () => {
      $$('#tabs button').forEach(item => item.classList.toggle('active', item === button))
      $$('.panel').forEach(panel => panel.classList.toggle('active', panel.dataset.panel === button.dataset.tab))
    })
  }

  for (const button of $$('#physicsSeg button')) {
    button.addEventListener('click', () => {
      $$('#physicsSeg button').forEach(item => item.classList.toggle('active', item === button))
      $('#physicsRigid').hidden = button.dataset.seg !== 'rigid'
      $('#physicsJoint').hidden = button.dataset.seg !== 'joint'
      $('#physicsSpring').hidden = button.dataset.seg !== 'spring'
    })
  }

  for (const button of $$('#treeSeg button')) {
    button.addEventListener('click', () => {
      $$('#treeSeg button').forEach(item => item.classList.toggle('active', item === button))
      state.treeSeg = button.dataset.seg === 'material' ? 'material' : 'bone'
      renderTree()
    })
  }
  dom.treeSearch.addEventListener('input', event => {
    state.treeSearch = event.target.value
    renderTree()
  })
  dom.bonesButton.addEventListener('click', () => toggleSkeleton())
  dom.wireButton.addEventListener('click', () => toggleWireframe())

  dom.modelsButton?.addEventListener('click', () => {
    dom.leftPanel.classList.toggle('open')
  })
  dom.viewport?.addEventListener('click', () => {
    dom.leftPanel.classList.remove('open')
  })

  $('#btnSpringToggle').addEventListener('click', () => {
    state.springEnabled = !state.springEnabled
    state.kit?.setSpringEnabled(state.springEnabled)
    dom.badges.spring.textContent = state.springEnabled ? '弹簧骨摆动 开' : '弹簧骨摆动 关'
    dom.badges.spring.classList.toggle('on', state.springEnabled)
    $('#btnSpringToggle').classList.toggle('on', state.springEnabled)
  })
  $('#btnSpringReset').addEventListener('click', () => {
    state.kit?.resetSpring()
    toast('弹簧骨已重置')
  })
  $('#btnSpringReprobe').addEventListener('click', () => {
    state.kit?.syncPhysicsFromModel()
    renderSpring()
    toast('已按当前刚体数据重新识别弹簧链')
  })

  dom.motionSelect.addEventListener('change', event => {
    const option = event.target.selectedOptions[0]
    if (event.target.value) loadVmd(event.target.value, option?.textContent || '')
  })
  dom.fileInput.addEventListener('change', event => {
    const file = event.target.files?.[0]
    if (file) loadLocalFile(file)
    event.target.value = ''
  })
  dom.vmdInput.addEventListener('change', event => {
    const file = event.target.files?.[0]
    if (file) {
      const url = URL.createObjectURL(file)
      loadVmd(url, file.name)
    }
    event.target.value = ''
  })
  dom.vpdInput.addEventListener('change', event => {
    const file = event.target.files?.[0]
    if (file) loadVpdFile(file)
    event.target.value = ''
  })
  dom.play.addEventListener('click', () => togglePlay())
  dom.stop.addEventListener('click', () => stopVmd(true))
  dom.speed.addEventListener('change', () => {
    if (state.vmd) state.vmd.speed = Number(dom.speed.value) || 1
  })
  dom.loop.addEventListener('change', () => {
    if (state.vmd) state.vmd.loop = dom.loop.checked
  })
  dom.vmdSeek.addEventListener('input', () => {
    const vmd = state.vmd
    if (!vmd) return
    const time = (Number(dom.vmdSeek.value) / 1000) * vmd.duration
    vmd.time = time
    const objects = vmd.helper.objects.get(state.kit.mesh)
    objects?.mixer?.setTime(time)
    vmd.helper.update(0.000001)
    dom.vmdTime.textContent = `${time.toFixed(2)}s / ${vmd.duration.toFixed(2)}s`
  })

  dom.save.addEventListener('click', () => saveModel(state.path))
  dom.saveAs.addEventListener('click', () => saveAs())
  dom.stage.addEventListener('click', () => {
    if (EMBED) {
      notifyParent('mmd-pet:mode', { value: 'stage' })
      return
    }
    if (!state.modelId) return
    const url = `${location.origin}/mmd-pet/stage/index.html?model=${encodeURIComponent(state.modelId)}`
    window.open(url, '_blank', 'noopener')
  })

  window.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (state.path && !state.local) saveModel(state.path)
      else saveAs()
    }
    if (event.key === 'Escape' && state.vmd?.playing) togglePlay(false)
  })

  window.addEventListener('beforeunload', event => {
    if (!state.dirty) return
    event.preventDefault()
    event.returnValue = ''
  })

  let dragCounter = 0
  window.addEventListener('dragenter', event => {
    if (!event.dataTransfer) return
    dragCounter += 1
    if (Array.from(event.dataTransfer.types || []).includes('Files')) dom.drop.classList.add('on')
  })
  window.addEventListener('dragleave', () => {
    dragCounter = Math.max(0, dragCounter - 1)
    if (!dragCounter) dom.drop.classList.remove('on')
  })
  window.addEventListener('dragover', event => {
    if (event.dataTransfer) event.preventDefault()
  })
  window.addEventListener('drop', event => {
    event.preventDefault()
    dragCounter = 0
    dom.drop.classList.remove('on')
    const file = event.dataTransfer?.files?.[0]
    if (file) loadLocalFile(file)
  })
}

async function boot() {
  if (EMBED) document.body.classList.add('embed')
wireEvents()
wirePanelResize()
resize()
  requestAnimationFrame(frame)
  // Debug / test hook.  The studio is also driven by tools/test-studio.mjs and
  // by hand in the browser console; keeping one explicit handle beats guessing
  // module state from the DOM.
  window.__studio = {
    state,
    orbit,
    applyOrbit,
    fit: () => { if (state.kit) fitCamera(state.kit.bounds) },
    open: openFromUrl,
    save: saveModel,
    setMorph: (index, weight) => state.kit && state.kit.setMorph(index, weight),
    // Manual frame advance for tests: requestAnimationFrame is paused in a
    // background/occluded window, so automated checks drive time themselves.
    tick: (seconds = 1 / 30) => {
      if (state.vmd && state.vmd.playing) stepVmd(seconds)
      if (state.kit) state.kit.update(seconds)
      renderer.render(scene, camera)
    },
    setView: (view = {}) => {
      if (view.radius) orbit.radius = view.radius
      if (view.theta !== undefined) orbit.theta = view.theta
      if (view.phi !== undefined) orbit.phi = view.phi
      if (view.target) orbit.target.set(view.target[0], view.target[1], view.target[2])
      applyOrbit()
    },
    morphNames: () => (state.model ? state.model.morphs.map(morph => morph.name) : []),
    applyVpdText,
  }
  await loadManifest()
  await loadFiles()
  const initial = params.get('model')
  const path = params.get('path')
  if (path) {
    openFromUrl(pathToUrl(path), path, basename(path), null)
  } else if (initial) {
    const entry = state.manifest.models.find(model => model.id === initial)
    if (entry) {
      const relative = decodeURIComponent(String(entry.url).replace(/^\/mmd-pet\//, ''))
      openFromUrl(entry.url, relative, entry.title, entry.id)
    }
  }
  console.log('[studio] ready')
}

boot()
