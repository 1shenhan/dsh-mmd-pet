/**
 * Name normalisation shared by the morph (expression) and bone (skeleton) resolvers.
 *
 * MMD models come from many authors, so the same feature is spelled in several ways:
 *
 *   panel-split morphs   にこり / にこり左 / にこり右        (suffix)
 *                        にこり / 左にこり / 右にこり      (prefix)
 *                        なごみ / なごみL / なごみR         (latin suffix)
 *   half-width katakana  ｷﾘｯ  = キリッ                     (NFKC)
 *   full-width digits    にこり２ = にこり2                 (NFKC)
 *   BlendShape prefixes  blendShape.1.happy / vrc.v_aa      (VRoid / VRChat exports)
 *
 * Everything below turns a raw name into { key, base, side } so the rest of the
 * code only ever compares normalised bases.
 */

const SIDE_LEFT = new Set(['左', 'l', 'left'])
const SIDE_RIGHT = new Set(['右', 'r', 'right'])
const SEP = /[_.\-·・\s]+/

/** NFKC + lower case + no separators, so ｷﾘｯ === キリッ and にこり２ === にこり2. */
export function fold(raw) {
  let s = String(raw == null ? '' : raw)
  if (typeof s.normalize === 'function') s = s.normalize('NFKC')
  return s.trim().toLowerCase().replace(SEP, '')
}

/**
 * Split a raw name into its normalised base plus a side marker.
 * Side markers are consumed from the head (左怒り), the tail (にこり左) or the tail
 * after a separator (なごみL, eyeBlink_L). Symbols such as ∧ or ω are left alone.
 */
export function parseName(raw) {
  let s = String(raw == null ? '' : raw)
  if (typeof s.normalize === 'function') s = s.normalize('NFKC')
  s = s.replace(/^(?:blendshape\d*|vrc)\s*[._]?/i, '').trim()

  let side = ''
  const head = s.slice(0, 1)
  if (SIDE_LEFT.has(head)) {
    side = 'left'
    s = s.slice(1)
  } else if (SIDE_RIGHT.has(head)) {
    side = 'right'
    s = s.slice(1)
  } else {
    const latin = /(?:^|[_.\-·・\s])(l|r)$/i.exec(s)
    const char = s.slice(-1)
    if (char === '左') {
      side = 'left'
      s = s.slice(0, -1)
    } else if (char === '右') {
      side = 'right'
      s = s.slice(0, -1)
    } else if (latin) {
      side = latin[1].toLowerCase() === 'l' ? 'left' : 'right'
      s = s.slice(0, latin.index)
    }
  }
  return { base: fold(s), side }
}

const VARIANT_SUFFIXES = ['a', 'b', 'c', '1', '2', '3', '4']

/**
 * Index of the names a model actually has.
 *
 * `find(candidate)` answers "what should I drive to get this feature?":
 *   - the symmetric morph itself (にこり)
 *   - otherwise both side morphs (にこり左 + にこり右)
 *   - otherwise the numbered variant (にこり2 when only にこり2 and にこり2左/R exist)
 */
export function createLookup(names) {
  const list = []
  const byBase = new Map()

  for (const raw of names) {
    const { base, side } = parseName(raw)
    if (!base) continue
    let entry = byBase.get(base)
    if (!entry) {
      entry = { base, any: null, left: null, right: null }
      byBase.set(base, entry)
      list.push(entry)
    }
    if (side === 'left') entry.left = entry.left || raw
    else if (side === 'right') entry.right = entry.right || raw
    else entry.any = entry.any || raw
  }

  function findExact(base) {
    const entry = byBase.get(base)
    if (!entry) return null
    if (entry.any) return { kind: 'single', names: [entry.any] }
    if (entry.left && entry.right) return { kind: 'pair', names: [entry.left, entry.right] }
    return null
  }

  return {
    names,
    bases: list,
    /** What to drive for this feature, or null when the model has nothing like it. */
    find(candidate) {
      const { base } = parseName(candidate)
      if (!base) return null
      const exact = findExact(base)
      if (exact) return exact
      for (const suffix of VARIANT_SUFFIXES) {
        const variant = findExact(base + suffix)
        if (variant) return variant
      }
      return null
    },
    has(candidate) {
      return Boolean(this.find(candidate))
    },
  }
}
