#!/usr/bin/env node
/**
 * Standalone preview server for the stage + studio, without DSH.
 *
 *   node tools/preview.mjs --root "/path/to/your/models-root" --port 7799
 *
 * Serves the same routes the host plugin serves:
 *   /mmd-pet/stage/index.html?model=<id>
 *   /mmd-pet/studio/index.html?model=<id>
 *   /mmd-pet/pmx/*            the PMX modules both pages import
 *   /mmd-pet/models/**, /mmd-pet/motions/**
 *   /mmd-pet/api/manifest, /mmd-pet/api/pmx/files, /mmd-pet/api/pmx/save, .../register
 *
 * `--root` must contain models.json / motions.json (see examples/).
 */
import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBody, registerModel, savePmxFile, scanPmxFiles } from '../pmx/pmx-server.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const ROOT = path.resolve(arg('root', process.env.MMD_ROOT || process.cwd()))
const PORT = Number(arg('port', 7799))
const AVATARS = path.join(ROOT, 'avatars')
const TWO_D = process.argv.includes('--twoD')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tga': 'image/x-tga',
  '.svg': 'image/svg+xml',
  '.pmx': 'application/octet-stream',
  '.pmd': 'application/octet-stream',
  '.vmd': 'application/octet-stream',
}

const mimeOf = file => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
const encodePath = rel => rel.split('/').filter(Boolean).map(segment => encodeURIComponent(segment)).join('/')

function inside(base, relative) {
  const full = path.resolve(base, '.' + relative)
  const norm = path.resolve(base)
  return full === norm || full.startsWith(norm + path.sep) ? full : null
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

const toEntry = (list, prefix) => (Array.isArray(list) ? list : [])
  .filter(item => item && item.path)
  .map((item, index) => ({
    id: String(item.id || prefix + index),
    title: String(item.title || item.id || 'MMD'),
    url: '/mmd-pet/' + encodePath(String(item.path).replace(/\\/g, '/')),
    pose: item.pose,
    baked: item.baked === true,
    model: item.model ? String(item.model) : '',
  }))

async function manifest() {
  const models = await readJson(path.join(ROOT, 'models.json'), { models: [] })
  const motions = await readJson(path.join(ROOT, 'motions.json'), { motions: [] })
  return {
    models: toEntry(models.models, 'model-'),
    motions: toEntry(motions.motions, 'motion-'),
    features: { twoD: TWO_D },
  }
}

async function avatarList() {
  const { readdir } = await import('node:fs/promises')
  const entries = await readdir(AVATARS, { withFileTypes: true }).catch(() => [])
  const list = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = path.join(AVATARS, entry.name)
    const rig = await stat(path.join(dir, 'rig.json')).catch(() => null)
    if (!rig || !rig.isFile()) continue
    let title = entry.name
    try {
      const workspace = JSON.parse(await readFile(path.join(dir, 'workspace.json'), 'utf8'))
      if (workspace && typeof workspace.name === 'string' && workspace.name.trim()) title = workspace.name.trim()
    } catch {
      // optional
    }
    const base = '/mmd-pet/avatars/' + encodePath(entry.name) + '/'
    list.push({ id: entry.name, title, base, rig: base + 'rig.json' })
  }
  return list.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    const pathname = decodeURIComponent(url.pathname)

    if (pathname === '/mmd-pet/api/manifest') return sendJson(res, 200, await manifest())
    if (pathname === '/mmd-pet/api/avatars') return sendJson(res, 200, { avatars: await avatarList() })
    if (pathname === '/mmd-pet/api/pmx/files') return sendJson(res, 200, { files: await scanPmxFiles(ROOT) })

    if (pathname === '/mmd-pet/api/pmx/save') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' })
      const body = await readBody(req)
      const result = await savePmxFile(ROOT, url.searchParams.get('path') || '', body)
      return sendJson(res, 200, { ok: true, ...result })
    }
    if (pathname === '/mmd-pet/api/pmx/register') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' })
      const payload = JSON.parse((await readBody(req, 1 << 20)).toString('utf8') || '{}')
      const result = await registerModel(ROOT, payload)
      return sendJson(res, 200, { ok: true, model: { id: result.id, title: result.title, path: result.path }, models: result.models })
    }

    let file = null
    if (pathname.startsWith('/mmd-pet/stage/')) file = inside(path.join(REPO, 'stage'), pathname.slice('/mmd-pet/stage'.length))
    else if (pathname.startsWith('/mmd-pet/studio/')) file = inside(path.join(REPO, 'studio'), pathname.slice('/mmd-pet/studio'.length))
    else if (pathname.startsWith('/mmd-pet/pmx/')) file = inside(path.join(REPO, 'pmx'), pathname.slice('/mmd-pet/pmx'.length))
    else if (pathname.startsWith('/mmd-pet/2d/')) file = inside(path.join(REPO, '2d'), pathname.slice('/mmd-pet/2d'.length))
    else if (pathname.startsWith('/mmd-pet/avatars/')) file = inside(AVATARS, pathname.slice('/mmd-pet/avatars'.length))
    else if (pathname.startsWith('/mmd-pet/models/')) file = inside(ROOT, pathname.slice('/mmd-pet'.length))
    else if (pathname.startsWith('/mmd-pet/motions/')) file = inside(ROOT, pathname.slice('/mmd-pet'.length))

    const info = file ? await stat(file).catch(() => null) : null
    if (!file || !info || !info.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }

    const body = await readFile(file)
    res.writeHead(200, {
      'content-type': mimeOf(file),
      'content-length': String(body.length),
      'cache-control': 'no-store',
    })
    res.end(body)
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error && error.message ? error.message : String(error) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`dsh-mmd-pet preview: http://127.0.0.1:${PORT}/mmd-pet/stage/index.html`)
  console.log(`  studio: http://127.0.0.1:${PORT}/mmd-pet/studio/index.html`)
  console.log(`  root  : ${ROOT}`)
})
