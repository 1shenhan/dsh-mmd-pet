/**
 * dsh-mmd-pet — host half.
 *
 * Registers one prefix route that serves
 *   /mmd-pet/stage/**   the viewer shell (this package's stage folder)
 *   /mmd-pet/studio/**  the PMX editor page (this package's studio folder)
 *   /mmd-pet/pmx/**     the lossless PMX modules the editor uses
 *   /mmd-pet/models/**  PMX models and textures from config.root
 *   /mmd-pet/motions/** VMD motion files from config.root
 *   /mmd-pet/api/*      manifest, file scan, save (atomic + .bak), models.json
 *                       registration, plus a diagnostic ping
 * The client tab is only an <iframe> pointing at that shell.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installMode } from './mode.js'
import { readBody, registerModel, savePmxFile, scanPmxFiles } from './pmx/pmx-server.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STAGE_DIR = path.join(HERE, 'stage')
const STUDIO_DIR = path.join(HERE, 'studio')
const PMX_DIR = path.join(HERE, 'pmx')
const TWO_D_DIR = path.join(HERE, '2d')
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
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webp': 'image/webp',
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
  return normalizeList(declared, 'motion-', motion => ({
    baked: motion.baked === true,
    model: motion.model ? String(motion.model) : '',
  }))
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
  const avatarsDir = config.avatars ? path.resolve(String(config.avatars)) : path.join(root, 'avatars')
  // 2D companion is experimental and off unless the profile opts in.
  const twoD = config.twoD === true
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

  /** RuiC-2D character packages: <avatarsDir>/<id>/{rig.json,built/}. */
  async function listAvatars() {
    const entries = await readdir(avatarsDir, { withFileTypes: true }).catch(() => [])
    const list = []
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const dir = path.join(avatarsDir, entry.name)
      const rig = await stat(path.join(dir, 'rig.json')).catch(() => null)
      if (!rig || !rig.isFile()) continue
      let title = entry.name
      try {
        const workspace = JSON.parse(await readFile(path.join(dir, 'workspace.json'), 'utf8'))
        if (workspace && typeof workspace.name === 'string' && workspace.name.trim()) {
          title = workspace.name.trim()
        }
      } catch {
        // workspace.json is optional; the folder name is a fine fallback
      }
      const base = `${ROUTE}/avatars/${encodeURIComponent(entry.name)}/`
      list.push({ id: entry.name, title, base, rig: base + 'rig.json' })
    }
    list.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
    return list
  }

  async function send(res, status, headers, body) {
    res.writeHead(status, headers)
    res.end(body)
  }

  function sendJson(res, status, value) {
    return send(res, status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    }, JSON.stringify(value))
  }

  async function serveFile(res, base, relative, cache) {
    const file = inside(base, relative)
    if (!file) return send(res, 403, {}, 'forbidden')
    const info = await stat(file).catch(() => null)
    if (!info || !info.isFile()) return send(res, 404, {}, 'not found')
    const body = await readFile(file)
    // A model edited in the studio must show up in the stage on the next load,
    // so PMX/VMD are always revalidated; textures stay cheap to cache.
    const isModel = /\.(pmx|pmd|vmd)$/i.test(file)
    res.writeHead(200, {
      'content-type': mimeOf(file),
      'content-length': String(body.length),
      'cache-control': cache ? (isModel ? 'no-cache' : 'public, max-age=300') : 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(body)
  }

  async function handler(req, res) {
    let pathname
    try {
      pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname)
    } catch {
      return send(res, 400, {}, 'bad request')
    }

    try {
      if (pathname === ROUTE + '/api/pmx/save') {
        if (req.method !== 'POST') return send(res, 405, { allow: 'POST' }, 'method not allowed')
        const relative = new URL(req.url || '/', 'http://localhost').searchParams.get('path') || ''
        const body = await readBody(req)
        const result = await savePmxFile(root, relative, body)
        ctx.logger?.info?.(`[mmd-pet] saved ${result.path} (${result.size} bytes)${result.backup ? `, backup ${result.backup}` : ''}`)
        return sendJson(res, 200, { ok: true, ...result })
      }

      if (pathname === ROUTE + '/api/pmx/register') {
        if (req.method !== 'POST') return send(res, 405, { allow: 'POST' }, 'method not allowed')
        if (declared && declared.length) {
          return sendJson(res, 409, {
            ok: false,
            error: '这个插件实例的模型是通过 cordis.patch.yml 的 config.models 声明的，改 models.json 不生效。',
          })
        }
        const payload = JSON.parse((await readBody(req, 1 << 20)).toString('utf8') || '{}')
        const result = await registerModel(root, payload)
        ctx.logger?.info?.(`[mmd-pet] registered model ${result.id} → ${result.path}`)
        return sendJson(res, 200, {
          ok: true,
          model: { id: result.id, title: result.title, path: result.path },
          models: result.models,
        })
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, { allow: 'GET, HEAD' }, 'method not allowed')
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
      }, JSON.stringify({ models, motions, features: { twoD } }))
      }

      if (pathname === ROUTE + '/api/pmx/files') {
        return sendJson(res, 200, { files: await scanPmxFiles(root) })
      }

      if (pathname === ROUTE + '/api/avatars') {
        return sendJson(res, 200, { avatars: await listAvatars() })
      }

      if (pathname.startsWith(ROUTE + '/stage/')) {
        if (debug) ctx.logger?.info?.(`[mmd-pet] stage ${pathname}`)
        else if (!loggedStage) {
          loggedStage = true
          ctx.logger?.info?.('[mmd-pet] stage serving started (set config.debug to log each file)')
        }
        return serveFile(res, STAGE_DIR, pathname.slice((ROUTE + '/stage').length), false)
      }

      // The studio page and the modules it imports (pmx/) are part of this
      // package; models/textures/motions stay under the configured root.
      if (pathname.startsWith(ROUTE + '/studio/')) {
        return serveFile(res, STUDIO_DIR, pathname.slice((ROUTE + '/studio').length), false)
      }
      if (pathname.startsWith(ROUTE + '/pmx/')) {
        return serveFile(res, PMX_DIR, pathname.slice((ROUTE + '/pmx').length), false)
      }

      // 2D companion page (our driver + the vendored MeshAvatar runtime) and the
      // character packages the user exports from RuiC-2D.
      if (pathname.startsWith(ROUTE + '/2d/')) {
        return serveFile(res, TWO_D_DIR, pathname.slice((ROUTE + '/2d').length), false)
      }
      if (pathname.startsWith(ROUTE + '/avatars/')) {
        return serveFile(res, avatarsDir, pathname.slice((ROUTE + '/avatars').length), false)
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
    } catch (error) {
      const message = error && error.message ? error.message : String(error)
      ctx.logger?.warn?.(`[mmd-pet] request failed: ${message}`)
      return sendJson(res, 500, { ok: false, error: message })
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler,
  }), 'mmd-pet: static routes')

  const source = declared && declared.length ? 'configured models' : 'models.json'
  ctx.logger?.info?.(`[mmd-pet] root ${root} (${source})`)
  ctx.logger?.info?.(`[mmd-pet] avatars ${avatarsDir}`)
  ctx.logger?.info?.('[mmd-pet] studio at /mmd-pet/studio/index.html')
}
