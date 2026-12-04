/**
 * pmx-server — the file side of the studio, shared by the plugin host half and
 * the standalone preview server (tools/preview.mjs).
 *
 * Everything here is rooted: a request may only touch paths below `root`, and
 * only .pmx files are written.  Saves are atomic (temp file + rename) and keep
 * one `.bak` of the previous version, because a broken PMX can cost a model.
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'

const MAX_BODY = 512 * 1024 * 1024 // 512 MB — the biggest PMX we have is ~75 MB

export function insideRoot(root, relative) {
  const base = path.resolve(root)
  // Callers pass root-relative paths ("models/x.pmx"), not URL paths
  // ("/models/x.pmx"); strip both forms so ".models/" cannot be created by
  // accident.
  const clean = String(relative).replace(/^[\\/]+/, '')
  const full = path.resolve(base, clean)
  return full === base || full.startsWith(base + path.sep) ? full : null
}

export function toPosix(value) {
  return String(value).split(path.sep).join('/')
}

/**
 * List every .pmx under root.  Bounded on purpose: this powers a picker, not an
 * index; a root with thousands of files only needs the recent ones.
 */
export async function scanPmxFiles(root, limit = 400) {
  const out = []
  // Models normally live in `<root>/models`; scanning that subtree keeps the
  // list aligned with the stage's URL layout (/mmd-pet/models/...).  Fall back
  // to the whole root for folders that put .pmx files elsewhere.
  const modelsDir = path.join(path.resolve(root), 'models')
  const modelsInfo = await stat(modelsDir).catch(() => null)
  const base = modelsInfo && modelsInfo.isDirectory() ? modelsDir : path.resolve(root)
  const walk = async (dir, depth) => {
    if (out.length >= limit || depth > 8) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= limit) return
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
    } else if (/\.(pmx|pmd)$/i.test(entry.name)) {
        const info = await stat(full).catch(() => null)
        if (!info || !info.isFile()) continue
        out.push({
          path: toPosix(path.relative(root, full)),
          name: entry.name,
          size: info.size,
          mtime: info.mtimeMs,
        })
      }
    }
  }
  await walk(base, 0)
  out.sort((a, b) => b.mtime - a.mtime)
  return out
}

/**
 * Save raw PMX bytes to `<root>/<relative>`.
 * @returns {Promise<{path: string, size: number, backup: string|null}>}
 */
export async function savePmxFile(root, relative, buffer) {
  const clean = String(relative || '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (!/\.pmx$/i.test(clean)) throw new Error('只能保存 .pmx 文件')
  const target = insideRoot(root, clean)
  if (!target) throw new Error('路径越出了模型目录')
  if (buffer.byteLength < 16 || buffer.byteLength > MAX_BODY) throw new Error('文件大小不合法')
  const magic = String.fromCharCode(buffer[0], buffer[1], buffer[2], buffer[3])
  if (magic !== 'PMX ') throw new Error('保存的内容不是 PMX 文件')

  await mkdir(path.dirname(target), { recursive: true })
  const existing = await stat(target).catch(() => null)
  let backup = null
  if (existing && existing.isFile()) {
    backup = target + '.bak'
    await copyFile(target, backup).catch(() => { backup = null })
  }

  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, buffer)
  try {
    await rename(tmp, target)
  } catch (error) {
    // Windows refuses rename-over-existing in some situations; fall back to a
    // remove + rename, which is still atomic enough for a single writer.
    if (error && (error.code === 'EEXIST' || error.code === 'EPERM')) {
      await rm(target, { force: true })
      await rename(tmp, target)
    } else {
      await rm(tmp, { force: true }).catch(() => {})
      throw error
    }
  }
  return {
    path: clean,
    size: buffer.byteLength,
    backup: backup ? path.basename(backup) : null,
  }
}

async function readModelsJson(root) {
  const file = path.join(root, 'models.json')
  try {
    const raw = await readFile(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || !Array.isArray(parsed.models)) return { models: [] }
    return parsed
  } catch {
    return { models: [] }
  }
}

/** Add or update one entry in models.json. */
export async function registerModel(root, entry) {
  const relative = String(entry.path || '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (!/\.pmx$/i.test(relative)) throw new Error('登记路径必须是 .pmx')
  const target = insideRoot(root, relative)
  if (!target) throw new Error('路径越出了模型目录')
  const info = await stat(target).catch(() => null)
  if (!info || !info.isFile()) throw new Error('文件还不存在，先保存再登记')

  const data = await readModelsJson(root)
  const title = String(entry.title || path.basename(relative).replace(/\.pmx$/i, '')).slice(0, 80)
  let id = String(entry.id || title)
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'model'
  const byPath = data.models.find(item => String(item.path).replace(/\\/g, '/') === relative)
  const byId = data.models.find(item => item.id === id)
  if (byPath) {
    byPath.title = title
    if (byPath.id) id = byPath.id
  } else {
    if (byId) {
      let counter = 2
      while (data.models.some(item => item.id === `${id}-${counter}`)) counter += 1
      id = `${id}-${counter}`
    }
    data.models.push({ id, title, path: relative })
  }
  const file = path.join(root, 'models.json')
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  await rename(tmp, file)
  return { id, title, path: relative, models: data.models }
}

/** Read a request body into a Buffer with a hard size cap. */
export function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error(`请求体超过 ${limit} 字节`))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export { MAX_BODY }
