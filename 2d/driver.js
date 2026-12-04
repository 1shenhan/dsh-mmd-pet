/**
 * dsh-mmd-pet · 2D companion driver.
 *
 * Renders a RuiC-2D character package (rig.json + built/) with the vendored
 * MeshAvatar runtime (MIT, © Yuki Shindo), and replaces RuiC-2D's own player
 * loop with a small driver so the character can react to DSH:
 *
 *   - breathing, blinking, sway, gaze that follows the pointer
 *   - click reaction (tilt + surprised mouth + a line)
 *   - mood from the sidebar: idle / thinking / done / error / waiting
 *   - postMessage mmd-pet:say → a speech bubble
 *
 * The sidebar posts {type:'mmd-pet:mood'|'mmd-pet:pause'|'mmd-pet:say'}; this
 * page also exposes window.__mmd2d for tests.
 */
const params = new URLSearchParams(location.search)
const EMBED = params.get('embed') === '1'

const canvas = document.getElementById('avatar')
const picker = document.getElementById('picker')
const select = document.getElementById('avatarSelect')
const bubble = document.getElementById('bubble')
const hint = document.getElementById('hint')

const MOODS = {
  idle: {},
  thinking: { angleX: -6, angleY: 7, angleZ: 3, gazeX: -0.35, gazeY: 0.45, browY: 0.15 },
  done: { eyeSmile: 0.85, mouthForm: 0.65, angleY: -3, blush: 0.2 },
  error: { eyeLOpen: 0.72, eyeROpen: 0.72, browAngle: -0.6, browY: -0.2, mouthForm: -0.7 },
  waiting: { angleX: 4, angleY: 0, gazeY: 0.1, browY: 0.1 },
}

const SAYS = ['嗯？', '怎么啦', '我一直在这里呀', '要不要休息一下', '在忙什么呢']

const state = {
  list: [],
  id: '',
  avatar: null,
  rig: null,
  t: 0,
  last: 0,
  raf: 0,
  paused: false,
  mood: 'idle',
  blinkAt: 2.6,
  blinkStart: -1,
  gaze: { x: 0, y: 0 },
  gazeTarget: { x: 0, y: 0 },
  current: {},
  reaction: null,
  speaking: 0,
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function setHint(text) {
  hint.textContent = text || ''
  hint.classList.toggle('on', Boolean(text))
}

async function loadList() {
  try {
    const response = await fetch('/mmd-pet/api/avatars', { cache: 'no-store' })
    const data = await response.json()
    state.list = Array.isArray(data.avatars) ? data.avatars : []
  } catch {
    state.list = []
  }
}

function fillPicker() {
  select.innerHTML = ''
  for (const item of state.list) {
    const option = document.createElement('option')
    option.value = item.id
    option.textContent = item.title || item.id
    if (item.id === state.id) option.selected = true
    select.append(option)
  }
  picker.hidden = state.list.length < 2
}

async function boot(id) {
  if (!window.MeshAvatar || typeof window.MeshAvatar.createMeshAvatar !== 'function') {
    setHint('2D 运行时没有加载成功（vendor/mesh-avatar.js）。')
    return
  }
  const item = state.list.find(entry => entry.id === id) || state.list[0]
  if (!item) {
    setHint('还没有 2D 角色。\n把 RuiC-2D 导出的 .yxavatar 解压到 <root>/avatars/<id>/（里面有 rig.json 和 built/），然后刷新。')
    return
  }
  setHint('')
  if (state.avatar && typeof state.avatar.destroy === 'function') {
    try { state.avatar.destroy() } catch (error) { void error }
  }
  state.avatar = null
  state.rig = null
  state.id = item.id
  fillPicker()
  try {
    const rig = await fetch(item.rig, { cache: 'no-store' }).then(response => {
      if (!response.ok) throw new Error(`rig.json HTTP ${response.status}`)
      return response.json()
    })
    state.rig = rig
    const fit = params.get('fit') === 'cover' ? 'cover' : 'contain'
    // In the narrow sidebar the source image's own margins leave the character
    // small; a slightly negative padSide zooms it to the panel width instead.
    const narrow = canvas.clientWidth > 0 && canvas.clientWidth < 520
    const padSide = params.has('padSide')
      ? Number(params.get('padSide'))
      : narrow ? -0.16 : (rig.view ? rig.view.padSide : 0)
    state.avatar = await window.MeshAvatar.createMeshAvatar(canvas, {
      rig,
      assetsBase: item.base + 'built/',
      manual: true,
      padTop: rig.view ? rig.view.padTop : 0,
      padSide,
      fit,
    })
    state.avatar.setAutoIdle?.(false)
    state.avatar.setAutoMotion?.(false)
    state.avatar.setSwayGain?.(1)
    state.t = 0
    state.blinkAt = 2.6
    state.blinkStart = -1
    state.current = {}
    startLoop()
    if (!EMBED) history.replaceState(null, '', `?avatar=${encodeURIComponent(item.id)}`)
  } catch (error) {
    setHint(`角色加载失败：${error && error.message ? error.message : error}\n检查 ${item.base}rig.json 与 built/ 是否完整。`)
  }
}

function startLoop() {
  if (state.raf) return
  state.paused = false
  state.last = performance.now()
  state.raf = requestAnimationFrame(frame)
}

function stopLoop() {
  state.paused = true
  if (state.raf) cancelAnimationFrame(state.raf)
  state.raf = 0
}

function frame(now) {
  if (state.paused || !state.avatar) return
  try {
    step(now)
  } catch (error) {
    // One bad frame must not kill the loop (that used to freeze the pet after
    // the very first render, which looks exactly like "it does not move").
    console.error('[mmd2d] frame failed', error)
  }
  state.raf = requestAnimationFrame(frame)
}

function step(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - state.last) / 1000))
  state.last = now
  state.t += dt

  const target = {
    angleX: Math.sin(state.t * 0.43) * 1.2,
    angleY: Math.sin(state.t * 0.31) * 1.5,
    angleZ: Math.sin(state.t * 0.7) * 2,
    bodyAngleZ: Math.sin(state.t * 0.55) * 1.1,
    breath: 0.32 + Math.sin(state.t * 1.6) * 0.2,
    eyeLOpen: 1,
    eyeROpen: 1,
    eyeSmile: 0,
    gazeX: 0,
    gazeY: 0,
    browY: 0,
    browAngle: 0,
    mouthOpen: 0,
    mouthForm: 0,
    blush: 0,
  }

  const mood = MOODS[state.mood] || {}
  for (const [key, value] of Object.entries(mood)) target[key] = (target[key] || 0) + value

  // Gaze follows the pointer inside the panel (smooth).
  state.gaze.x += (state.gazeTarget.x - state.gaze.x) * Math.min(1, dt * 6)
  state.gaze.y += (state.gazeTarget.y - state.gaze.y) * Math.min(1, dt * 6)
  target.gazeX = clamp(target.gazeX + state.gaze.x * 0.7, -1, 1)
  target.gazeY = clamp(target.gazeY + state.gaze.y * 0.55, -1, 1)

  // Blink state machine: a quick 0.18s close-open, every 2.4–5.4s.
  if (state.blinkStart < 0 && state.t >= state.blinkAt) {
    state.blinkStart = state.t
    state.blinkAt = state.t + 2.4 + Math.random() * 3
  }
  if (state.blinkStart >= 0) {
    const phase = (state.t - state.blinkStart) / 0.18
    if (phase >= 1) {
      state.blinkStart = -1
    } else {
      const openness = Math.abs(phase * 2 - 1)
      target.eyeLOpen = Math.min(target.eyeLOpen, openness)
      target.eyeROpen = Math.min(target.eyeROpen, openness)
    }
  }

  // Click reaction: a decaying tilt + surprised mouth.
  if (state.reaction) {
    state.reaction.age += dt
    const age = state.reaction.age
    if (age > state.reaction.duration) {
      state.reaction = null
    } else {
      const fall = Math.exp(-age * 2.4)
      target.angleZ += Math.sin(age * 16) * 7 * fall
      target.angleY += Math.sin(age * 8) * 4 * fall
      target.mouthOpen = Math.max(target.mouthOpen, 0.45 * fall)
      target.eyeSmile = Math.max(target.eyeSmile, 0.5 * fall)
      target.blush = Math.max(target.blush, 0.25 * fall)
    }
  }

  // Smooth every parameter towards its target, then send to the runtime.
  const smooth = Math.min(1, dt * 10)
  for (const [key, value] of Object.entries(target)) {
    const current = state.current[key]
    state.current[key] = current === undefined ? value : current + (value - current) * smooth
  }
  state.avatar.setParameters(state.current)
  state.avatar.advance(dt, 60)
}

function setMood(value) {
  if (value && MOODS[value]) state.mood = value
}

function say(text, ms = 2400) {
  if (!text) return
  bubble.textContent = String(text)
  bubble.classList.add('on')
  clearTimeout(say._timer)
  say._timer = setTimeout(() => bubble.classList.remove('on'), ms)
}

function react() {
  state.reaction = { age: 0, duration: 1.5 }
  if (Math.random() < 0.55) say(SAYS[Math.floor(Math.random() * SAYS.length)], 1800)
}

canvas.addEventListener('pointerdown', react)
canvas.addEventListener('pointermove', event => {
  const rect = canvas.getBoundingClientRect()
  state.gazeTarget.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1
  state.gazeTarget.y = ((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1
})
canvas.addEventListener('pointerleave', () => { state.gazeTarget.x = 0; state.gazeTarget.y = 0 })

window.addEventListener('message', event => {
  const data = event.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'mmd-pet:mood') setMood(data.value)
  else if (data.type === 'mmd-pet:pause') {
    // Intentionally ignored: the sidebar's visibility heuristics can be stale
    // right after a mode switch and used to freeze the 2D pet. A canvas page
    // costs little, and the browser already throttles rAF in hidden tabs.
  } else if (data.type === 'mmd-pet:say') say(data.text)
  else if (data.type === 'mmd-pet:avatar' && data.id) boot(String(data.id))
})

select.addEventListener('change', () => { if (select.value) boot(select.value) })

window.__mmd2d = { state, setMood, say, react, boot, get avatar() { return state.avatar } }

await loadList()
fillPicker()
await boot(params.get('avatar') || state.list[0]?.id || '')
