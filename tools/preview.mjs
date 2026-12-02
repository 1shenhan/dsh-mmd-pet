#!/usr/bin/env node
/**
 * Standalone preview server for the stage, without DSH.
 *
 *   node tools/preview.mjs --root "D:/mmd-models" --port 7799
 *
 * Serves the same routes the host plugin serves, so the stage can be opened at
 * http://127.0.0.1:7799/mmd-pet/stage/index.html?model=<id>
 *
 * `--root` must contain models.json / motions.json (see examples/).
 */
import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const ROOT = path.resolve(arg('root', process.env.MMD_ROOT || '.'))
const PORT = Number(arg('port', 7799))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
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

const models = await readJson(path.join(ROOT, 'models.json'), { models: [] })
const motions = await readJson(path.join(ROOT, 'motions.json'), { motions: [] })

const toEntry = (list, prefix) => (Array.isArray(list) ? list : [])
  .filter(item => item && item.path)
  .map((item, index) => ({
    id: String(item.id || prefix + index),
    title: String(item.title || item.id || 'MMD'),
    url: '/mmd-pet/' + encodePath(String(item.path).replace(/\\/g, '/')),
    pose: item.pose,
  }))

const manifest = {
  models: toEntry(models.models, 'model-'),
  motions: toEntry(motions.motions, 'motion-'),
}

const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)

    if (pathname === '/mmd-pet/api/manifest') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(manifest))
      return
    }

    let file = null
    if (pathname.startsWith('/mmd-pet/stage/')) file = inside(path.join(REPO, 'stage'), pathname.slice('/mmd-pet/stage'.length))
    else if (pathname.startsWith('/mmd-pet/models/')) file = inside(path.join(ROOT, 'models'), pathname.slice('/mmd-pet/models'.length))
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
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(String(error))
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`dsh-mmd-pet preview: http://127.0.0.1:${PORT}/mmd-pet/stage/index.html`)
  console.log(`  root  : ${ROOT}`)
  console.log(`  models: ${manifest.models.length}   motions: ${manifest.motions.length}`)
})
