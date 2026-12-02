/**
 * Skeleton semantics: which bone of *this* model is the head, the hips, a hair
 * strand, a skirt panel…
 *
 * Ported in spirit from the PMX→VRM humanoid mapping (VRMify, GPL-3.0 — see
 * docs/VRMIFY-NOTES.md): the same handful of bones get wildly different names
 * between MMD, Mixamo, VRoid, Unity and hand-rigged models, and every feature we
 * have (head follow, arm posing, spring chains, colliders) needs to find them
 * without hard-coding one model.
 */

const SIDE = { 左: 'left', 右: 'right', l: 'left', r: 'right' }

/** Raw MMD bone names per role, best first. */
const MMD_ROLES = {
  hips: ['下半身'],
  spine: ['上半身'],
  upper: ['上半身2', '上半身1', '上半身'],
  neck: ['首'],
  head: ['頭'],
  center: ['センター', 'センター2', 'グルーブ'],
  leftShoulder: ['左肩', '左肩C'],
  rightShoulder: ['右肩', '右肩C'],
  leftUpperArm: ['左腕'],
  rightUpperArm: ['右腕'],
  leftLowerArm: ['左ひじ', '左肘'],
  rightLowerArm: ['右ひじ', '右肘'],
  leftHand: ['左手首', '左手'],
  rightHand: ['右手首', '右手'],
  leftUpperLeg: ['左足'],
  rightUpperLeg: ['右足'],
  leftLowerLeg: ['左ひざ', '左膝'],
  rightLowerLeg: ['右ひざ', '右膝'],
  leftFoot: ['左足首'],
  rightFoot: ['右足首'],
  leftToes: ['左つま先'],
  rightToes: ['右つま先'],
  leftEye: ['左目'],
  rightEye: ['右目'],
}

/** Suffixes that only mark the deform twin of a bone (右足D is still 右足). */
const ROLE_SUFFIX = /(?:(?:[Dd]|先|[Ee][Xx]))+$/
const CJK = /[\u3040-\u30ff\u4e00-\u9fff]/

const PRIMARY = new Map()
for (const [role, candidates] of Object.entries(MMD_ROLES)) PRIMARY.set(candidates[0], role)

const EN_PREFIX = /^(?:character\d*|chrbip\d*|bip0*\d|jbip|j|def|org|mch|armature|skeleton|root|rig|cc_base|valvebiped_bip01)/
const EN_WORDS = {
  hips: 'hips', hip: 'hips', pelvis: 'hips', lowerbody: 'hips',
  spine: 'spine', spine0: 'spine', spine1: 'upper', spine01: 'upper', spine2: 'upper',
  spine02: 'upper', chest: 'upper', upperchest: 'upper', upperbody: 'upper', upperbody2: 'upper',
  neck: 'neck', head: 'head',
}
const EN_LIMBS = {
  shoulder: 'Shoulder', clavicle: 'Shoulder', clav: 'Shoulder',
  upperarm: 'UpperArm', arm: 'UpperArm',
  lowerarm: 'LowerArm', forearm: 'LowerArm', elbow: 'LowerArm',
  hand: 'Hand', wrist: 'Hand',
  upperleg: 'UpperLeg', upleg: 'UpperLeg', thigh: 'UpperLeg', hip: 'UpperLeg',
  lowerleg: 'LowerLeg', leg: 'LowerLeg', calf: 'LowerLeg', shin: 'LowerLeg', knee: 'LowerLeg',
  foot: 'Foot', ankle: 'Foot',
  toes: 'Toes', toe: 'Toes', toebase: 'Toes',
  eye: 'Eye',
}

/** Bone names that must never be treated as cloth/hair even if they look like it. */
const NEVER = /mune|bust|breast|chichi|oppai|胸|pai_|twist|twst|捩|roll|(?:^|[_\s])ik|ik(?:$|_|\d)|helper|ctrl|control|adj|dummy|ダミー|offset|target|master|aim|socket|attach|weapon|gun|holster|pocket|pouch|buckle|shell|prop|point|cancel|キャンセル/i

const HAIR = /hair|kami|髪|ahoge|bang|fringe|pony|twin|braid|tail|尻尾|しっぽ|shippo|リボン|ribbon/i
const SKIRT = /skirt|スカート|suso|裾|dress|frill|フリル/i
const SLEEVE = /sode|sleeve|袖|cape|cloak|mantle|scarf|マフラー|tassel|necktie/i

function stripPrefix(name) {
  let s = String(name || '').toLowerCase().replace(/[_.\-·・\s]+/g, '')
  s = s.replace(EN_PREFIX, '')
  return s
}

function englishRole(rawName) {
  const s = stripPrefix(rawName)
  if (!s) return null
  const direct = EN_WORDS[s]
  if (direct) return direct
  // left/right may be spelled left, l or the lone letter before the part (larm, lelbow).
  let side = null
  let rest = s
  const m = /^(left|right|l|r)(.+)$/.exec(s)
  if (m && m[2]) {
    side = SIDE[m[1]]
    rest = m[2]
  } else {
    const trailing = /^(.+?)(left|right|l|r)$/.exec(s)
    if (trailing && EN_LIMBS[trailing[1]]) {
      side = SIDE[trailing[2]]
      rest = trailing[1]
    }
  }
  const part = EN_LIMBS[rest]
  if (!part) return null
  if (part === 'Eye') return side ? side + 'Eye' : null
  return side ? side + part : null
}

/**
 * Map every bone of the model to a role.
 * @param {string[]} names bone names in skeleton order
 * @returns {{roleOf: Map<number,string>, indexOf: Object<string,number>}}
 */
export function resolveRoles(names) {
  const roleOf = new Map()
  const indexOf = {}
  const byName = new Map()
  names.forEach((name, i) => {
    if (!byName.has(name)) byName.set(name, i)
  })

  // 1. exact MMD names, including the deform twins (右足D / 右足先EX).
  for (const [role, candidates] of Object.entries(MMD_ROLES)) {
    for (const candidate of candidates) {
      const i = byName.get(candidate)
      if (i !== undefined && indexOf[role] === undefined) {
        indexOf[role] = i
        roleOf.set(i, role)
      }
    }
  }
  // 1b. the deform twin (右足D, 右足先EX) stands in for the bone it deforms.
  names.forEach((name, i) => {
    if (roleOf.has(i) || !CJK.test(name)) return
    const role = PRIMARY.get(name.replace(ROLE_SUFFIX, ''))
    if (role && indexOf[role] === undefined) {
      indexOf[role] = i
      roleOf.set(i, role)
    }
  })

  // 2. English / VRoid / Mixamo fallback for whatever is still missing.
  names.forEach((name, i) => {
    if (roleOf.has(i)) return
    const role = englishRole(name)
    if (role && indexOf[role] === undefined) {
      indexOf[role] = i
      roleOf.set(i, role)
    }
  })
  return { roleOf, indexOf }
}

/**
 * What kind of secondary-motion bone is this?
 * @returns {'hair'|'skirt'|'sleeve'|'none'}
 */
export function boneKind(name) {
  const s = String(name || '')
  if (!s || NEVER.test(s)) return 'none'
  if (SKIRT.test(s)) return 'skirt'
  if (SLEEVE.test(s)) return 'sleeve'
  if (HAIR.test(s)) return 'hair'
  return 'none'
}

/** True for the body bones a spring chain must not animate. */
export function isBodyBone(role) {
  return Boolean(role)
}
