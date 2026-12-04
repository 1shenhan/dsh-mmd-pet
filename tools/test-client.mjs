#!/usr/bin/env node
/**
 * Client-half smoke test without DSH and without a browser.
 *
 * Executes client.js with a tiny fake React (stateful hooks + element tree), a
 * fake Cordis context that records slot/tab registrations, then drives the
 * sidebar tab component:
 *
 *   - default render points the iframe at /mmd-pet/stage/index.html
 *   - the mode bar has 伙伴 / 制作台 buttons
 *   - clicking 制作台 re-renders with /mmd-pet/studio/index.html?embed=1&model=…
 *   - the "整页 ↗" link points at /mmd-pet/studio/index.html
 *   - clicking 伙伴 switches back to the stage
 *
 * Run: node tools/test-client.mjs
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLIENT = path.join(HERE, '..', 'client.js')

let failures = 0
function check(label, ok, detail) {
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : ' — ' + detail}`)
  if (!ok) failures += 1
}

/* ---------- a miniature React with hooks that survives re-renders ---------- */

function createReact(runtime) {
  const createElement = (type, props, ...children) => ({
    type,
    props: { ...(props || {}), children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false) },
  })
  const hook = factory => {
    const index = runtime.cursor
    runtime.cursor += 1
    if (!(index in runtime.hooks)) runtime.hooks[index] = factory()
    return runtime.hooks[index]
  }
  return {
    createElement,
    Fragment: 'fragment',
    useState(initial) {
      const slot = hook(() => ({ value: typeof initial === 'function' ? initial() : initial }))
      const set = value => {
        runtime.setVersion(runtime.version + 1)
        runtime.pending.push(slot)
        slot.value = typeof value === 'function' ? value(slot.value) : value
      }
      return [slot.value, set]
    },
    useRef(initial) {
      return hook(() => ({ current: initial }))
    },
    useCallback(fn) {
      hook(() => fn)
      return fn
    },
    useEffect() {
      hook(() => null)
    },
  }
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.props) return textOf(node.props.children)
  return ''
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (node.type && predicate(node)) out.push(node)
  if (node.props) findAll(node.props.children, predicate, out)
  return out
}

const source = await readFile(CLIENT, 'utf8')
const runtime = { hooks: [], cursor: 0, version: 0, pending: [], trees: [] }
let Stage = null
const react = createReact(runtime)

const sandbox = {
  console,
  window: {
    __ModuleLoader__: {
      load: ({ factory }) => { moduleFactory = factory },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    open: () => null,
    sessionStorage: { getItem: () => null, setItem: () => {} },
    location: { origin: 'http://localhost', href: 'http://localhost/' },
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
  },
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
  setTimeout: () => 0,
  clearTimeout: () => {},
  sessionStorage: { getItem: () => null, setItem: () => {} },
  URL,
  Promise,
  Object,
  Array,
  String,
  Number,
  JSON,
  Math,
}
sandbox.window.window = sandbox.window
sandbox.globalThis = sandbox

let moduleFactory = null
vm.runInNewContext(source, sandbox, { filename: 'client.js' })
check('client.js 用 __ModuleLoader__ 注册', typeof moduleFactory === 'function')
const moduleExports = moduleFactory(key => {
  if (key === 'react') return react
  throw new Error(`unexpected require(${key})`)
})

const captured = { tabs: [], slots: [] }
const LOCALE = {
  'sidebar.title': '千咲',
  'sidebar.guide': 'MMD 伙伴',
  'footer.label': 'Pet',
  'dock.label': 'Pet',
  'pet.open': '打开 MMD 伙伴',
  'mode.pet': '伙伴',
  'studio.label': '制作台',
  'studio.open': '打开 PMX 制作台',
  'stage.error': '模型没加载出来',
  'stage.timeout': '面板没有响应',
}
const fakeCtx = {
  locale: { bind: () => key => LOCALE[key] || key },
  effect: callback => { callback(); return () => {} },
  slots: {
    inject: (name, callback) => callback(),
    register: (slot, component) => {
      captured.slots.push({ slot, component })
      return () => {}
    },
  },
  sidebarRightTabs: {
    register: definition => {
      captured.tabs.push(definition)
      return () => {}
    },
  },
  sidebarRight: { openTab: () => {} },
  layout: { openRightbar: () => {} },
}

moduleExports.apply(fakeCtx)
check('注册了页签类型', captured.tabs.length === 1 && captured.tabs[0].id === 'dsh-mmd-pet')
const tabSlot = captured.slots.find(item => item.slot.name === 'sidebar.right.pane.tab')
check('注册了页签主体', Boolean(tabSlot) && typeof tabSlot.component === 'function')
const footerSlots = captured.slots.filter(item => item.slot.name === 'sidebar.footer.action')
const footerIds = footerSlots.map(item => item.slot.id)
check('侧栏 footer 只留一个入口', footerIds.length === 1 && footerIds[0] === 'mmd-pet', footerIds.join(','))
const footerTree = footerSlots[0].component({})
const footerButton = typeof footerTree.type === 'function' ? footerTree.type(footerTree.props) : footerTree
check('footer 按钮文案是 Pet', textOf(footerButton).includes('Pet'), textOf(footerButton))

Stage = tabSlot.component
runtime.render = () => {
  runtime.cursor = 0
  runtime.picked = Stage({ sessionId: 'test-session' })
  runtime.pending.length = 0
}
runtime.setVersion = () => {}
runtime.render()

const findFrame = tree => findAll(tree, node => node.type === 'iframe')[0]
const frameSrc = tree => findFrame(tree)?.props?.src || ''

check('默认渲染舞台', frameSrc(runtime.picked).includes('/mmd-pet/stage/index.html?model=chisa-swim'), frameSrc(runtime.picked))
const modeButtons = findAll(runtime.picked, node => node.type === 'button')
const studioButton = modeButtons.find(node => textOf(node).includes('制作台'))
const petButton = modeButtons.find(node => textOf(node).includes('伙伴'))
const twoDButton = modeButtons.find(node => textOf(node).includes('2D'))
check('模式栏有 伙伴 / 制作台 / 2D 按钮', Boolean(studioButton) && Boolean(petButton) && Boolean(twoDButton), modeButtons.map(textOf).join(' | '))

const fullLink = findAll(runtime.picked, node => node.type === 'a' && node.props.href === '/mmd-pet/studio/index.html')[0]
check('模式栏有「整页 ↗」链接', Boolean(fullLink))

studioButton.props.onClick()
runtime.render()
check('切到制作台后 iframe 指向 studio（embed=1）',
  frameSrc(runtime.picked).includes('/mmd-pet/studio/index.html?embed=1&model=chisa-swim'),
  frameSrc(runtime.picked))

twoDButton.props.onClick()
runtime.render()
check('切到 2D 后 iframe 指向 2d 驱动页',
  frameSrc(runtime.picked).includes('/mmd-pet/2d/index.html?embed=1'),
  frameSrc(runtime.picked))

petButton.props.onClick()
runtime.render()
check('切回伙伴后 iframe 回到舞台', frameSrc(runtime.picked).includes('/mmd-pet/stage/index.html?model=chisa-swim'), frameSrc(runtime.picked))

console.log(`\n${failures ? `✗ ${failures} 项失败` : '✓ 全部通过'}`)
process.exit(failures ? 1 : 0)
