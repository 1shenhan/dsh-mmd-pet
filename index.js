/**
 * dsh-mmd-pet — host half.
 *
 * Registers one prefix route that serves
 *   /mmd-pet/stage/**   the viewer shell (this package's stage folder)
 *   /mmd-pet/models/**  PMX models and textures from config.root
 *   /mmd-pet/motions/** VMD motion files from config.root
 *   /mmd-pet/api/*      manifest for the stage, plus a diagnostic ping
 * The client tab is only an <iframe> pointing at that shell.
 */
import { readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installMode } from './mode.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STAGE_DIR = path.join(HERE, 'stage')
const ROUTE = '/mmd-pet'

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

function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
}

function inside(base, relative) {
  const root = path.resolve(base)
  const full = path.resolve(root, '.' + relative)
  return full === root || full.startsWith(root + path.sep) ? full : null
}

function encodePath(relative) {
  return relative.split('/').filter(Boolean).map(segment => encodeURIComponent(segment)).join('/')
}

function normalizeList(declared, prefix, extra) {
  return (Array.isArray(declared) ? declared : [])
    .filter(item => item && item.path)
    .map((item, index) => {
      const relative = String(item.path).replace(/\\/g, '/')
      return {
        id: String(item.id || prefix + index),
        title: String(item.title || item.id || 'MMD'),
        url: ROUTE + '/' + encodePath(relative),
        ...(extra ? extra(item, index) : {}),
      }
    })
}

function normalizeMotions(declared) {
  return normalizeList(declared, 'motion-')
}

async function readMotions(root) {
  try {
    const raw = await readFile(path.join(root, 'motions.json'), 'utf8')
    return normalizeMotions(JSON.parse(raw).motions)
  } catch {
    return []
  }
}

function normalizeModels(declared) {
  return normalizeList(declared, 'model-', (model, index) => ({
    order: index,
    pose: model.pose && typeof model.pose === 'object' ? model.pose : undefined,
  }))
}

export const inject = []

function defaultRoot() {
  // DSH_HOME wins when the host sets it; otherwise a plain per-user folder, so the
  // same config works on Windows, macOS and Linux (and never turns "D:/" into a
  // relative directory called "D:" elsewhere).
  const home = process.env.DSH_HOME
  if (home) return path.join(home, 'storages', 'mmd-pet-models')
  return path.join(os.homedir(), 'mmd-models')
}

/**
 * One package, two roles:
 *   - the bundle patch mounts it as a Host plugin (no `role`) to serve the stage;
 *   - the "MMD 制作" preset mounts it inside a session with `role: 'mode'`, where
 *     it contributes the workflow prompt and the approval gate and nothing else.
 */
export function apply(ctx, config) {
  // A patch row whose `config:` block holds only comments arrives as null, and a
  // default parameter does not cover null — that used to throw here and leave the
  // stage route unregistered (blank sidebar tab).
  const options = config && typeof config === 'object' ? config : {}
  if (options.role === 'mode') {
    ctx.inject(['tools', 'systemPrompt'], scope => installMode(scope))
    return
  }
  ctx.inject(['webServer'], scope => installHost(scope, options))
}

function installHost(ctx, config = {}) {
  const root = config.root ? path.resolve(String(config.root)) : defaultRoot()
  const declared = Array.isArray(config.models) ? config.models : null
  const debug = Boolean(config.debug)
  // models.json is re-read when its mtime changes, so editing it does not need a
  // host restart.
  let cached = { at: 0, mtime: -1, models: [] }
  let loggedStage = false

  async function listModels() {
    if (declared && declared.length) return normalizeModels(declared)
    const file = path.join(root, 'models.json')
    const info = await stat(file).catch(() => null)
    const mtime = info ? info.mtimeMs : -1
    if (cached.mtime === mtime && Date.now() - cached.at < 1000) return cached.models
    let models = []
    try {
      const raw = await readFile(file, 'utf8')
      models = normalizeModels(JSON.parse(raw).models)
    } catch (error) {
      if (cached.mtime !== mtime) {
        ctx.logger?.warn?.(`[mmd-pet] models.json unavailable: ${error && error.message ? error.message : error}`)
      }
    }
    cached = { at: Date.now(), mtime, models }
    return models
  }

  async function send(res, status, headers, body) {
    res.writeHead(status, headers)
    res.end(body)
  }

  async function serveFile(res, base, relative, cache) {
    const file = inside(base, relative)
    if (!file) return send(res, 403, {}, 'forbidden')
    const info = await stat(file).catch(() => null)
    if (!info || !info.isFile()) return send(res, 404, {}, 'not found')
    const body = await readFile(file)
    res.writeHead(200, {
      'content-type': mimeOf(file),
      'content-length': String(body.length),
      'cache-control': cache ? 'public, max-age=300' : 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(body)
  }

  async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, { allow: 'GET, HEAD' }, 'method not allowed')
    }
    let pathname
    try {
      pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname)
    } catch {
      return send(res, 400, {}, 'bad request')
    }

    if (pathname === ROUTE + '/api/ping') {
      const query = new URL(req.url || '/', 'http://localhost').searchParams
      const note = ['stage', 'session', 'error'].map(key => {
        const value = query.get(key)
        return value ? `${key}=${value}` : null
      }).filter(Boolean).join(' ')
      ctx.logger?.info?.(`[mmd-pet] ping ${note || '(empty)'}`)
      return send(res, 200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      }, JSON.stringify({ ok: true }))
    }

    if (pathname === ROUTE + '/api/manifest') {
      const models = await listModels()
      const motions = await readMotions(root)
      return send(res, 200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      }, JSON.stringify({ models, motions }))
    }

    if (pathname.startsWith(ROUTE + '/stage/')) {
      if (debug) ctx.logger?.info?.(`[mmd-pet] stage ${pathname}`)
      else if (!loggedStage) {
        loggedStage = true
        ctx.logger?.info?.('[mmd-pet] stage serving started (set config.debug to log each file)')
      }
      return serveFile(res, STAGE_DIR, pathname.slice((ROUTE + '/stage').length), false)
    }

    if (pathname.startsWith(ROUTE + '/models/')) {
      return serveFile(res, root, pathname.slice(ROUTE.length), true)
    }

    // Motions live under the same root (motions.json lists them relative to it);
    // without this route every ♫ button 404s and the stage reports
    // "动作加载失败".
    if (pathname.startsWith(ROUTE + '/motions/')) {
      return serveFile(res, root, pathname.slice(ROUTE.length), true)
    }

    return send(res, 404, {}, 'not found')
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler,
  }), 'mmd-pet: static routes')

  const source = declared && declared.length ? 'configured models' : 'models.json'
  ctx.logger?.info?.(`[mmd-pet] root ${root} (${source})`)
}
