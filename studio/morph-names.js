/**
 * Chinese display names for MMD morphs.
 *
 * The file's own morph names are Japanese (PMX/PMD) or English (VRM-ish); the
 * studio shows a Chinese label when one is known and keeps the original name as
 * the tooltip / edit value. This is display-only: it never rewrites the model.
 */
const ZH = new Map(Object.entries({
  // eyes
  'まばたき': '眨眼',
  'ウィンク': '单眼眨眼',
  'ウィンク２': '单眼眨眼 2',
  'ウィンク右': '右眼眨眼',
  'ウィンク左': '左眼眨眼',
  'ｳｨﾝｸ２右': '右眼眨眼 2',
  '笑い': '笑',
  'にこり': '微笑',
  'にこり２': '微笑 2',
  'にっこり': '微笑',
  '笑顔': '笑脸',
  '真面目': '认真',
  '困る': '困扰',
  '困った': '为难',
  '怒り': '生气',
  '怒った': '生气',
  '悲しい': '悲伤',
  '泣き': '哭泣',
  '涙目': '泪眼',
  '涙': '眼泪',
  '照れ': '害羞',
  '照れた': '害羞',
  'はぅ': '害羞',
  '赤面': '脸红',
  'びっくり': '惊讶',
  '驚き': '惊讶',
  'じと目': '忧郁眼',
  'ジト目': '死鱼眼',
  'なごみ': '安详',
  'うるうる': '泪汪汪',
  '白目': '翻白眼',
  'ハイライト': '眼睛高光',
  '瞳小': '瞳孔缩小',
  '瞳大': '瞳孔放大',
  '瞳': '瞳孔',
  '星目': '星星眼',
  'ハート': '心形眼',
  '猫目': '猫眼',
  '八重歯': '虎牙',
  '舌': '舌头',
  '舌出し': '吐舌',
  'べー': '吐舌',
  '上': '上看',
  '下': '下看',
  '左': '左看',
  '右': '右看',
  '上目': '上目线',
  '横目': '侧目',
  'まっすぐ': '直视',
  '平行': '平视',
  '入': '眼神聚拢',
  'キリッ': '锐利眼神',
  'たれ目': '下垂眼',
  '笑い目': '笑眼',
  '悲しい目': '悲伤眼',
  '恐ろしい子！': '可怕的孩子',
  'カメラ目': '看镜头',
  'ハイライト消し': '关闭眼睛高光',
  '怪訝': '疑惑',
  '中': '居中',
  'はちゅ目': '哈欠眼',
  '垂れ目': '下垂眼',
  '目上': '眼睛向上',
  '目下': '眼睛向下',
  '目内': '眼睛向内',
  '目外': '眼睛向外',
  // mouth
  'あ': '张嘴（あ）',
  'い': '张嘴（い）',
  'う': '张嘴（う）',
  'え': '张嘴（え）',
  'お': '张嘴（お）',
  '▲': '张嘴（▲）',
  '∧': '张嘴（∧）',
  'ω': '张嘴（ω）',
  'ω□': '张嘴（ω□）',
  'はんっ！': '哼（张嘴）',
  'えー': '诶',
  'にやり': '坏笑',
  'ぺろっ': '吐舌',
  'あ２': '张嘴（あ）2',
  'ああ': '张嘴（あ～）',
  'い２': '张嘴（い）2',
  'う２': '张嘴（う）2',
  'お２': '张嘴（お）2',
  'ワ': '张嘴（ワ）',
  'ん': '闭口（ん）',
  'ん２': '闭口（ん）2',
  '□': '张嘴（□）',
  'なんで': '为什么',
  '？': '问号嘴',
  '！': '感叹嘴',
  'ZZZ': '睡觉',
  '汗': '汗',
  'はちゅ': '哈欠',
  '惊': '惊',
  '……': '无语',
  'д': '张嘴（д）',
  'X_X': '晕',
  'M': '张嘴（M）',
  'もぐもぐ': '咀嚼',
  '口角上げ': '嘴角上扬',
  '口角下げ': '嘴角下拉',
  '口': '嘴',
  '口横広げ': '嘴角拉宽',
  '口横縮小': '嘴角收窄',
  '口横狭め': '嘴角收窄',
  '口close': '闭嘴',
  'lip thick': '厚唇',
  '齶': '上颚',
  '鼻上': '鼻子上',
  '鼻下': '鼻子下',
  '口上': '嘴上',
  '口下': '嘴下',
  '口右': '嘴向右',
  '口左': '嘴向左',
  '唇中': '唇中',
  '口角前': '嘴角前',
  'あはっ': '啊哈',
  'うふふ': '呵呵',
  'んー': '嗯—',
  // brows / face
  '眉': '眉毛',
  '頬': '脸颊',
  '青ざめ': '脸色发青',
  // hair / body (PMD panels)
  '前髪': '前发',
  '横髪': '侧发',
  '髪': '头发',
  'アホ毛': '呆毛',
  'はぁと': '心形眼',
  'FaceRed': '脸红',
  'Up': '上看',
  'Down': '下看',
  'Left': '左看',
  'Right': '右看',
  'up': '上看',
  'down': '下看',
  'left': '左看',
  'right': '右看',
  // VRM / English names seen in face motions
  'blink': '眨眼',
  'wink': '单眼眨眼',
  'smile': '微笑',
  'laugh': '笑',
  'happy': '开心',
  'sad': '难过',
  'angry': '生气',
  'surprised': '惊讶',
  'relaxed': '放松',
  'joy': '开心',
  'fun': '笑',
  'sorrow': '悲伤',
  'neutral': '平静',
  'eyeBlink': '眨眼',
  'eyeBlinkLeft': '左眼眨眼',
  'eyeBlinkRight': '右眼眨眼',
  'eyeLookDownLeft': '左眼向下',
  'eyeLookDownRight': '右眼向下',
  'eyeLookUpLeft': '左眼向上',
  'eyeLookUpRight': '右眼向上',
  'eyeLookInLeft': '左眼向内',
  'eyeLookInRight': '右眼向内',
  'eyeLookOutLeft': '左眼向外',
  'eyeLookOutRight': '右眼向外',
  'eyeSquintLeft': '左眼眯起',
  'eyeSquintRight': '右眼眯起',
  'eyeWideLeft': '左眼睁大',
  'eyeWideRight': '右眼睁大',
  'mouthSmile': '微笑',
  'mouthOpen': '张嘴',
  'mouthFrown': '皱眉',
  'mouthPucker': '嘟嘴',
  'browDown': '皱眉',
  'browUp': '扬眉',
  'like': '喜欢',
  'ashamed': '羞愧',
  'lost for word': '无语',
  'panicked': '慌张',
  'annoyed': '烦躁',
  'ideal': '理想',
  'flustered': '慌张',
  'eye off': '闭眼',
  'lip thin': '薄唇',
  'teeth up': '露出上齿',
  '見開く': '睁大眼',
  '寄り目': '对眼',
  '黒化': '黑化',
  '白化': '白化',
  '透過': '透明',
  '轮廓线OFF': '关闭轮廓线',
  'spa off': '关闭高光',
  'spa明': '高光增强',
  'toon明': 'Toon 变亮',
  'toon深': 'Toon 变深',
  'いい': '咧嘴',
}))

/** Chinese label if known, otherwise the original name. */
export function morphLabel(name) {
  if (!name) return ''
  const key = String(name).trim()
  return lookup(key) || key
}

/** True when `morphLabel(name)` is a translation rather than the original. */
export function hasMorphLabel(name) {
  return morphLabel(name) !== String(name || '').trim()
}

function lookup(key) {
  if (!key) return null
  if (ZH.has(key)) return ZH.get(key)
  const normalized = key.normalize('NFKC')
  if (ZH.has(normalized)) return ZH.get(normalized)
  // Paired left/right morphs: まばたき左/右 → 眨眼（左/右）
  const side = key.match(/^(.*?)(左|右)$/)
  if (side) {
    const base = lookup(side[1])
    if (base) return `${base}（${side[2]}）`
  }
  // Some rigs prefix the side: 右怒り / 左にこり
  const prefixed = key.match(/^(左|右)(.+)$/)
  if (prefixed) {
    const base = lookup(prefixed[2])
    if (base) return `${base}（${prefixed[1]}）`
  }
  // L / R suffix: なごみL / じと目R
  const lr = key.match(/^(.*?)([LR])$/)
  if (lr) {
    const base = lookup(lr[1])
    if (base) return `${base}（${lr[2] === 'L' ? '左' : '右'}）`
  }
  // Numbered variants: にこり２ / 星目2
  const numbered = key.match(/^(.*?)(２|2)$/)
  if (numbered) {
    const base = lookup(numbered[1])
    if (base) return `${base} 2`
  }
  // Decimal variants: 口角上げ2.5
  const decimal = key.match(/^(.*?)(\d+(?:\.\d+)?)$/)
  if (decimal) {
    const base = lookup(decimal[1])
    if (base) return `${base} ${decimal[2]}`
  }
  // A/B blends: にこりA / 笑いB
  const blend = key.match(/^(.*?)([AB])$/)
  if (blend) {
    const base = lookup(blend[1])
    if (base) return `${base} ${blend[2]}`
  }
  // Compound tails: はちゅ目涙 → 哈欠眼（泪）
  const tail = key.match(/^(.*?)(涙|照れ|汗)$/)
  if (tail) {
    const base = lookup(tail[1])
    const label = tail[2] === '涙' ? '泪' : tail[2] === '照れ' ? '害羞' : '汗'
    if (base) return `${base}（${label}）`
  }
  return null
}
