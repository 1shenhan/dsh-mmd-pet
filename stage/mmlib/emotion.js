/**
 * Expressions for any PMX model, not just the one we tuned by hand.
 *
 * MMD splits a face into panels (brow / eye / mouth) and every author names the
 * parts a little differently. A single morph therefore reads as "only the eyes
 * move" or "only the mouth moves". These recipes combine one morph per panel so
 * an emotion lands on the whole face, and they degrade gracefully: whatever a
 * model is missing is simply left out.
 *
 * The layering idea (one candidate per panel, weights, coverage de-duplication)
 * comes from VRMify's PMX→VRM expression conversion (GPL-3.0); the recipes and
 * tuning here are our own. See docs/VRMIFY-NOTES.md.
 */

import { createLookup } from './names.js'

/**
 * layers: in order, the first candidate a model owns is used.
 *   part   brow | eye | mouth | extra — documentation only
 *   cands  [name, weight] pairs, first match wins
 * requires: at least one of these must exist or the emotion is hidden
 * blink:    'skip' hides the idle blink while this emotion is on
 */
export const EMOTIONS = [
  { id: 'neutral', icon: '😐', label: '平静', layers: [] },
  {
    id: 'smile', icon: '🙂', label: '微笑',
    layers: [
      { part: 'eye', cands: [['にこり', 0.78], ['にこり2', 0.6], ['なごみ', 0.6], ['笑い目', 0.62], ['にこり左', 0.78]] },
      { part: 'mouth', cands: [['口角上げ', 0.5], ['にやり', 0.45], ['にやり2', 0.45]] },
      { part: 'brow', cands: [['上', 0.18]] },
    ],
  },
  {
    id: 'laugh', icon: '😄', label: '开心',
    layers: [
      { part: 'eye', cands: [['笑い', 0.85], ['笑い目', 0.8], ['にこり', 0.72]] },
      { part: 'mouth', cands: [['にやり', 0.66], ['口角上げ', 0.62], ['口横広げ', 0.35]] },
      { part: 'mouth2', cands: [['あ', 0.22]] },
      { part: 'brow', cands: [['上', 0.14]] },
    ],
    blink: 'skip',
  },
  {
    id: 'surprise', icon: '😮', label: '惊讶',
    layers: [
      { part: 'eye', cands: [['びっくり', 0.95], ['見開く', 0.95]] },
      { part: 'brow', cands: [['上', 0.55]] },
      { part: 'mouth', cands: [['あ', 0.18]] },
    ],
  },
  {
    id: 'angry', icon: '😠', label: '生气',
    layers: [
      { part: 'brow', cands: [['怒り', 0.56], ['真面目', 0.3]] },
      { part: 'eye', cands: [['キリッ', 0.32], ['ジト目', 0.24], ['じと目', 0.24], ['怒り目', 0.4]] },
      { part: 'mouth', cands: [['口角下げ', 0.42], ['∧', 0.3], ['ムッ', 0.4]] },
    ],
  },
  {
    id: 'sad', icon: '😢', label: '难过',
    layers: [
      { part: 'brow', cands: [['困る', 0.85], ['悲しむ', 0.8]] },
      { part: 'eye', cands: [['悲しい目', 0.72], ['垂れ目', 0.55], ['たれ目', 0.55]] },
      { part: 'mouth', cands: [['口角下げ', 0.36], ['心配する', 0.5]] },
      { part: 'extra', cands: [['涙', 0.32]] },
    ],
  },
  {
    id: 'shy', icon: '😳', label: '害羞',
    layers: [
      { part: 'extra', cands: [['照れ', 0.46], ['照れ2', 0.3]] },
      { part: 'eye', cands: [['にこり', 0.3]] },
      { part: 'mouth', cands: [['口角上げ', 0.22]] },
    ],
    requires: ['照れ', '照れ2', 'FaceRed'],
  },
  {
    id: 'wink', icon: '😉', label: '眨眼',
    layers: [
      { part: 'eye', cands: [['ウィンク', 0.95], ['ウィンク2', 0.95], ['ウィンク右', 0.95]] },
    ],
    requires: ['ウィンク', 'ウィンク2', 'ウィンク右', 'blinkleft', 'blinkright'],
    blink: 'skip',
  },
  {
    id: 'star', icon: '🤩', label: '星星眼',
    layers: [
      { part: 'eye', cands: [['星目', 0.9], ['星目2', 0.65]] },
      { part: 'eye2', cands: [['にこり', 0.25]] },
    ],
    requires: ['星目', '星目2'],
  },
]

/** Eyes that are already squinting/shut: an extra blink on top looks broken. */
const CLOSED_EYES = new Set(['笑い', '笑い目', 'にこり', 'にこり2', 'なごみ', 'ウィンク', 'ウィンク2', 'ウィンク右'])

/** True when `big` already contains most of `small`'s movement. */
function covers(big, small) {
  if (!big || !small || small.size === 0) return false
  let shared = 0
  let ampBig = 0
  let ampSmall = 0
  for (const [vid, v] of small) {
    const b = big.get(vid)
    if (!b) continue
    shared += 1
    ampSmall += Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[2])
    ampBig += Math.abs(b[0]) + Math.abs(b[1]) + Math.abs(b[2])
  }
  if (shared < small.size * 0.8) return false
  return ampSmall > 0 && ampBig >= ampSmall * 0.5
}

/**
 * Resolve every emotion against the model that is actually loaded.
 *
 * @param {Array<{name:string,index:number}>} morphs the morphs that really move
 *        vertices (material / bone morphs never show up and must not count)
 * @param {(index:number)=>Map<number,number[]>} [deltaOf]  optional sampled morph
 *        deltas, used to drop a morph whose movement is already covered by one
 *        that is applied earlier in the same emotion (怒り often contains 上).
 * @returns {{entries:Array, lookup:object}}
 */
export function resolveEmotions(morphs, deltaOf) {
  const morphNames = morphs.map(m => m.name)
  const lookup = createLookup(morphNames)
  const indexOf = new Map()
  for (const morph of morphs) if (!indexOf.has(morph.name)) indexOf.set(morph.name, morph.index)

  const entries = []
  for (const emotion of EMOTIONS) {
    if (emotion.requires && !emotion.requires.some(name => lookup.has(name))) continue

    const weights = new Map()
    const used = []
    const deltaCache = new Map()
    const delta = index => {
      if (!deltaOf) return null
      if (!deltaCache.has(index)) deltaCache.set(index, deltaOf(index))
      return deltaCache.get(index)
    }

    for (const layer of emotion.layers) {
      for (const [candidate, weight] of layer.cands) {
        const hit = lookup.find(candidate)
        if (!hit) continue
        for (const name of hit.names) {
          const index = indexOf.get(name)
          if (index === undefined) continue
          // A left/right pair: each morph moves one side of the face, so both get
          // the full weight and the result is symmetric.
          weights.set(index, Math.max(weights.get(index) || 0, weight))
          used.push(name)
        }
        break
      }
    }
    if (!weights.size && emotion.layers.length) continue

    if (deltaOf) {
      // Drop a morph that a heavier one already covers, so the face does not move twice.
      const ordered = [...weights.keys()].sort((a, b) => weights.get(b) - weights.get(a))
      for (let i = 0; i < ordered.length; i++) {
        for (let j = i + 1; j < ordered.length; j++) {
          if (weights.has(ordered[j]) && covers(delta(ordered[i]), delta(ordered[j]))) {
            weights.delete(ordered[j])
          }
        }
      }
    }

    entries.push({
      id: emotion.id,
      icon: emotion.icon,
      label: emotion.label,
      weights,
      used,
      blink: emotion.blink || 'auto',
      eyesClosed: used.some(name => CLOSED_EYES.has(name)),
    })
  }
  return { entries, lookup }
}
