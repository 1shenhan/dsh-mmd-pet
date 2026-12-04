#!/usr/bin/env node
/**
 * Host-half smoke test without DSH.
 *
 * Loads index.js with a fake Cordis context, captures the route the host half
 * registers, then drives that handler over real HTTP:
 *
 *   GET  /mmd-pet/studio/index.html     the studio page is served
 *   GET  /mmd-pet/pmx/pmx-core.js       the PMX modules are served
 *   GET  /mmd-pet/api/manifest          models.json is read from root
 *   GET  /mmd-pet/api/pmx/files         the scan lists .pmx under models/
 *   POST /mmd-pet/api/pmx/save          bytes land in root, .bak is kept
 *   POST /mmd-pet/api/pmx/register      models.json gains the entry
 *   POST a path outside root            refused
 *
 * Run: node tools/test-host.mjs
 */
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { apply } from '../index.js'
import { readPmx, writePmx } from '../pmx/pmx-core.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORK = path.join(REPO, '.tmp-host-test')
const MODEL_SRC = path.resolve(REPO, '..', 'mmd-pet', 'models', 'chisa-swim', '千咲_泳装', '千咲.pmx')

let failures = 0
function check(label, ok, detail) {
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : ' — ' + detail}`)
  if (!ok) failures += 1
}

async function request(server, method, url, body) {
  const address = server.address()
  const options = {
    host: '127.0.0.1',
    port: address.port,
    method,
    path: url,
    headers: body ? { 'content-type': 'application/octet-stream', 'content-length': body.length } : {},
  }
  return new Promise((resolve, reject) => {
    const req = http.request(options, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

await rm(WORK, { recursive: true, force: true })
await mkdir(path.join(WORK, 'models'), { recursive: true })
const modelFile = path.join(WORK, 'models', 'test.pmx')
const source = await readFile(MODEL_SRC)
await writeFile(modelFile, source)
await writeFile(path.join(WORK, 'models.json'), JSON.stringify({
  models: [{ id: 'test', title: '测试模型', path: 'models/test.pmx' }],
}, null, 2))
await mkdir(path.join(WORK, 'avatars', 'test-avatar'), { recursive: true })
await writeFile(path.join(WORK, 'avatars', 'test-avatar', 'rig.json'), '{"version":1}')
await writeFile(path.join(WORK, 'avatars', 'test-avatar', 'workspace.json'), JSON.stringify({ name: '测试2D角色' }))

const routes = []
const fakeCtx = {
  logger: { info: () => {}, warn: () => {} },
  effect: (callback) => { callback(); return () => {} },
  inject: (services, callback) => { callback(fakeCtx) },
  webServer: { register: (route) => { routes.push(route); return () => {} } },
}

apply(fakeCtx, { root: WORK })
const route = routes[0]
check('宿主半注册了 /mmd-pet 前缀路由', Boolean(route) && route.kind === 'prefix' && route.path === '/mmd-pet')

const server = http.createServer(route.handler)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = server.address().port

const studio = await request(server, 'GET', '/mmd-pet/studio/index.html')
check('studio/index.html 可访问', studio.status === 200 && studio.body.toString().includes('PMX 制作台'))

const core = await request(server, 'GET', '/mmd-pet/pmx/pmx-core.js')
check('pmx-core.js 可访问', core.status === 200 && core.body.toString().includes('export function readPmx'))

const scene = await request(server, 'GET', '/mmd-pet/pmx/pmx-scene.js')
check('pmx-scene.js 可访问', scene.status === 200 && scene.body.toString().includes('buildSceneKit'))

const twoD = await request(server, 'GET', '/mmd-pet/2d/index.html')
check('2D 驱动页可访问', twoD.status === 200 && twoD.body.toString().includes('MMD 伙伴 · 2D'))

const runtime = await request(server, 'GET', '/mmd-pet/2d/vendor/mesh-avatar.js')
check('MeshAvatar 运行时可访问', runtime.status === 200 && runtime.body.toString().includes('createMeshAvatar'))

const avatars = await request(server, 'GET', '/mmd-pet/api/avatars')
const avatarsJson = JSON.parse(avatars.body.toString())
check('avatars API 列出角色', avatarsJson.avatars.some(item => item.id === 'test-avatar' && item.title === '测试2D角色'), JSON.stringify(avatarsJson))

const rigFile = await request(server, 'GET', '/mmd-pet/avatars/test-avatar/rig.json')
check('角色 rig.json 可访问', rigFile.status === 200)

const manifest = await request(server, 'GET', '/mmd-pet/api/manifest')
const manifestJson = JSON.parse(manifest.body.toString())
check('manifest 读到 models.json', manifestJson.models.length === 1 && manifestJson.models[0].title === '测试模型')
check('默认关闭 2D（features.twoD=false）', manifestJson.features && manifestJson.features.twoD === false)

const files = await request(server, 'GET', '/mmd-pet/api/pmx/files')
const filesJson = JSON.parse(files.body.toString())
check('文件扫描列出 models/test.pmx', filesJson.files.some(file => file.path === 'models/test.pmx'))

const modelBytes = await request(server, 'GET', '/mmd-pet/models/test.pmx')
check('模型文件可访问', modelBytes.status === 200 && modelBytes.body.length === source.length)

// Save over the existing model: the content must be re-readable and a .bak kept.
const model = readPmx(modelBytes.body.buffer.slice(modelBytes.body.byteOffset, modelBytes.body.byteOffset + modelBytes.body.byteLength))
model.metadata.modelName = '宿主保存测试'
const edited = Buffer.from(writePmx(model))
const saved = await request(server, 'POST', '/mmd-pet/api/pmx/save?path=' + encodeURIComponent('models/test.pmx'), edited)
check('POST save 成功', saved.status === 200 && JSON.parse(saved.body.toString()).ok === true, saved.body.toString().slice(0, 120))
const savedBytes = await readFile(modelFile)
check('保存内容落盘且可再读', savedBytes.length === edited.length
  && readPmx(savedBytes.buffer.slice(savedBytes.byteOffset, savedBytes.byteOffset + savedBytes.byteLength)).metadata.modelName === '宿主保存测试')
const backup = await readFile(modelFile + '.bak').catch(() => null)
check('保存前版本留了 .bak', Boolean(backup) && backup.length === source.length)

const registered = await request(server, 'POST', '/mmd-pet/api/pmx/register',
  Buffer.from(JSON.stringify({ id: 'saved-copy', title: '保存副本', path: 'models/test.pmx' })))
check('POST register 成功', registered.status === 200 && JSON.parse(registered.body.toString()).ok === true)
const modelsJson = JSON.parse(await readFile(path.join(WORK, 'models.json'), 'utf8'))
check('models.json 更新了标题', modelsJson.models.some(item => item.path === 'models/test.pmx' && item.title === '保存副本'))

const escape = await request(server, 'POST', '/mmd-pet/api/pmx/save?path=' + encodeURIComponent('../outside.pmx'), edited)
check('root 之外的路径被拒绝', escape.status === 500 || escape.status === 403)

// The profile can opt into 2D with `twoD: true`.
const routes2 = []
const ctx2 = { ...fakeCtx, webServer: { register: route2 => { routes2.push(route2); return () => {} } } }
ctx2.inject = (names, callback) => callback(ctx2)
apply(ctx2, { root: WORK, twoD: true })
const server2 = http.createServer(routes2[0].handler)
await new Promise(resolve => server2.listen(0, '127.0.0.1', resolve))
const manifest2 = await request(server2, 'GET', '/mmd-pet/api/manifest')
check('twoD: true 时 manifest 打开 2D', JSON.parse(manifest2.body.toString()).features.twoD === true)
await new Promise(resolve => server2.close(resolve))

await new Promise(resolve => server.close(resolve))
await rm(WORK, { recursive: true, force: true })

console.log(`\n${failures ? `✗ ${failures} 项失败` : '✓ 全部通过'}`)
process.exit(failures ? 1 : 0)
