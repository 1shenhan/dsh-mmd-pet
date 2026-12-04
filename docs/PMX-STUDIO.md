# PMX 制作台 — 实现说明

> 目标：把 Blender + mmd_tools 里「打开 `.pmx`、看模型、调表情、看物理、放 VMD、存回」
> 这套基础操作，做成 DSH 里能直接用的网页制作台——不装 Blender，不转换格式，不改坏模型。

## 1. 目录

```
pmx/
  pmx-core.js     PMX 2.0/2.1 无损读写（Node + 浏览器通用，无依赖）
  pmd-core.js     PMD 1.0 只读解析（mmd-parser 适配到统一的模型结构）
  pmx-edit.js     编辑操作：morph 增删改、刚体/关节、材质、引用清理
  pmx-scene.js    pmx-core 模型 → three.js SkinnedMesh（材质复用 MMDLoader 的 builder）
  pmx-server.js   宿主侧文件 API：扫描 / 原子保存 + .bak / models.json 登记
studio/
  index.html      编辑器页面骨架（importmap 把 three 指到 stage/lib）
  studio.css      深色紧凑样式 + 窄屏（embed）布局
  studio.js       视口、面板（表情/物理/VMD/结构/信息）、保存逻辑
tools/
  preview.mjs             不重启 DSH 的本地预览服务器（stage + studio + API）
  test-pmx-core.mjs       字节级 round-trip + 独立解析器交叉校验
  test-pmx-edit.mjs       编辑操作与引用修复
  test-host.mjs           宿主路由/保存/备份/登记/越权的真实 HTTP 冒烟
  test-client.mjs         假 React 驱动客户端组件，验证页签与模式切换
```

宿主半（`index.js`）新增 `/mmd-pet/studio/`、`/mmd-pet/pmx/` 与
`/mmd-pet/api/pmx/{files,save,register}` 四组路由；侧栏底部只留一个「Pet」入口
（打开页签），制作台在页签顶部的模式栏里切换。

制作台同时被嵌进「千咲」页签：页签顶部一条模式栏切换「伙伴 / 制作台」，切换时
重建 iframe（舞台是 WebGL 页，两个都活着会双倍吃显存/模型内存）。嵌入时 URL 带
`?embed=1`，页面走窄屏布局：模型库变成抽屉（模型按钮）、视口在上、五个面板在下；
制作台向父窗口发 `{type:'mmd-pet:model', id}` 告诉页签当前模型，页签切回舞台时带上
同一个 id。整页版 `/mmd-pet/studio/index.html` 继续保留。

## PMD（只读）

`.pmd` 走 `pmd-core.js`：用 vendored three.js `mmd-parser` 以左手系解析，映射成
`readPmx` 同样的模型结构（顶点/面/材质/骨骼/IK/表情/显示帧/贴图），因此渲染、结构页、
信息页和表情权重都能复用。PMD 没有无损写回实现：`save`/`saveAs` 禁用，不能登记到
`models.json` 给舞台用；物理只统计刚体/关节，不演算。PMD 的 morph 类型 1–4 是顶点
形变按面板（眉/目/口/その他）分组，5–7 是骨骼/UV/材质形变。

## VPD（静态姿势）

VMD 页的「本地 .vpd」读取 MMD 姿势文件（Shift-JIS 为主，坏字符时回退 UTF-8）。套用时：
先把所有骨骼复位到加载时的 rest（位置+旋转），再按文件逐骨设置 `position = rest + 位移`、
`quaternion = 文件四元数`，最后用与 VMD 相同的 `CCDIKSolver` 解一次足部 IK。VPD 里的骨骼名
在当前模型不存在时跳过，toast 会报告应用了几根、缺了几根。VMD 正在播放时会先停止，避免
两边抢骨骼。

## 2. 为什么自己写解析器

three.js 自带的 `mmd-parser` 是给渲染用的：它把 SDEF 改成 BDEF2、丢掉 UV/附加 UV
morph、不支持 flip/impulse morph、没有写回器，而且每个顶点一个对象——75MB 的
「千咲·焦糖」实测解析后 RSS 1.8GB。

`pmx-core` 的设计：

| 目标 | 做法 |
|---|---|
| 无损 | 保留格式的每一个字段：SDEF 的 C/R0/R1、QDEF、UV 与附加 UV morph、flip/impulse morph、展示枠、骨骼变形阶层、未知 header globals、PMX 2.1 soft body 原始字节、尾部未知数据 |
| 省内存 | 顶点数据存进整块 typed array（位置/法线/UV/附加UV/skinIndex/skinWeight/edgeRatio/SDEF 各一条），75MB 模型约 120MB |
| 快 | 75MB / 70 万顶点读 91ms（Node），写回 1.4s 含独立解析器交叉校验 |
| 不转换坐标 | 模型按 PMX 原始左手系保存；只在渲染时转（见 §4），保存不需要任何反向转换 |

读/写严格按规范字段顺序，因此「读进来不改再写出去」应当字节一致。`tools/test-pmx-core.mjs`
对 workspace 里 7 个真实模型（9.7MB–74.8MB，PMX 2.0，UTF-16LE，3 组附加 UV，
BDEF1/2/4 混合，116–256 morph，371–782 刚体）逐一验证：

```
✓ 全部通过（字节一致 + mmd-parser 交叉校验 + 结构一致 + validateModel 无问题）
```

这是「保存不会弄坏模型」最硬的证据：没改过的字节一个都没动，改过的只是编辑函数
指向的那几个字段。

## 3. PMX 2.1 与少见数据

- header 的 globals 数量不写死 8；多出来的字节原样保存，只回写我们理解的 8 个。
- 顶点权重类型 0..4 全支持：BDEF1 / BDEF2 / BDEF4 / SDEF / QDEF。
- morph 类型 0..10 全支持；morph 面板 0..4。
- 材质标志、骨骼标志按位保存，不认识的位保持原值。
- PMX 2.1 soft body 段不解析，整段原样保存（编辑 morph/刚体不会影响它的引用）。

## 4. 坐标：左 → 右只在渲染层发生

MMD 是左手系，three.js 是右手系。`pmx-scene.js` 在构建几何时：

- 位置 / 法线 / 骨骼位置 / morph 顶点位移 / 刚体位置：`z → -z`
- 三角形绕序：`[a,b,c] → [c,b,a]`
- 刚体与关节的欧拉角：`x → -x, y → -y`
- 关节限制范围：按欧拉角规则交换上下限（`newMin = [-oldMax.x, -oldMax.y, oldMin.z]` 等）

`geometry.bones` 用 three.js 的相对 `pos/parent`；`geometry.userData.MMD` 里另存一份
`springBones`（mesh 局部绝对坐标 + `parentIndex`），因为 `mmlib/spring.js` 要的是后者。
骨骼继承（grant）与 IK 参数按 three.js 期望的结构生成，`MMDAnimationHelper` 可直接用。

## 5. 材质

不自写 MMD 着色：直接调用 vendored `MMDLoader` 的 `meshBuilder.materialBuilder.build()`
（MIT，r170），传入一个最小 `data`（metadata/materials/textures/morphs）+ 我们构建的
geometry。于是 toon ramp、sphere map、透明检测、描边参数都与侧栏舞台完全一致——
这解释了为什么制作台预览和侧栏「看起来是一个东西」。

## 6. 表情：两种模式

morph target 在 three.js 里必须是整块 Float32Array。700k 顶点 × 150 morph ≈ 1.2GB，
所以：

| 模式 | 触发 | 行为 |
|---|---|---|
| eager | `morphCount × vertexCount × 12B ≤ 360MB` | 全部 morph 建 morphAttributes，滑杆可叠加多个表情，VMD 表情轨可播 |
| lite | 超过阈值 | 不建 morphAttributes；选中一个表情时按需把 delta 加到 position attribute（缓存 3 个），VMD 只播骨骼 |

两种模式下「新建/删除/改名/改元素」都改内存模型，保存结果一致。删除 morph 时会：
删掉组 morph 里对它的引用、把更大索引整体减一、清理展示枠引用——
`tools/test-pmx-edit.mjs` 会断言「添加一个再删掉」能回到原始字节。

## 7. 物理面板

- 刚体：名称、绑定骨骼、物理模式、形状、宽高深、组、碰撞遮罩、质量、移动/旋转衰减、
  反弹、摩擦、相对骨骼的位置与旋转（弧度）。
- 关节：刚体 1/2、位置、旋转、移动与旋转上下限、移动与旋转弹簧。
- 改动立即写内存模型；`SceneKit.syncPhysicsFromModel()` 把 PMX 数据重新转换成
  three.js 期望的「相对骨骼偏移 + 右系欧拉角」，重建弹簧链，视口里马上能看到新的
  摆动关系。保存时落盘的是 PMX 原始坐标，不做反向转换。

## 8. 保存

1. `ensureIndexSizes()`：新增 morph 等导致索引超过 1 字节（±127）或 2 字节上限时，
   自动把对应索引宽度升到 2/4 字节，并在保存结果里报告。
2. `validateModel()`：面数合计、骨骼父索引、morph/展示枠/刚体/关节引用越界检查。
3. `writePmx()`：按格式顺序写回（未解析段原样）。
4. `POST /mmd-pet/api/pmx/save?path=...`：路径必须在 `root` 内、必须以 `.pmx` 结尾、
   必须带 `PMX ` magic；写临时文件再 rename；若目标已存在先复制一份 `.pmx.bak`。
5. 另存为后可选 `POST /mmd-pet/api/pmx/register`，把 `{id,title,path}` 写进
   `models.json`，侧栏模型选择器立刻能看到。

## 9. 窄屏（页签内）

`@media (max-width: 900px)`：顶栏压缩、模型库变抽屉（`#left.open` 覆盖层）、
main 改为纵向（视口 flex:1 + 面板 47%）、状态栏只留路径。`fitCamera()` 按宽高双轴
取半径（`max(heightFovFit, widthFovFit) * 1.18`），否则窄而高的视口会把脚裁掉。
嵌入模式还隐藏「在 MMD 伙伴中查看」，改用页签自己的模式栏切回。

## 10. 测试

```sh
# 全量 round-trip（需要模型目录；默认 ../mmd-pet/models）
node tools/test-pmx-core.mjs
node tools/test-pmx-edit.mjs
node tools/test-host.mjs      # 宿主路由 + 保存/备份/登记/越权
node tools/test-client.mjs    # 客户端页签 + 模式切换（假 React）

# 浏览器
node tools/preview.mjs --root "/path/to/models-root" --port 7799
# http://127.0.0.1:7799/mmd-pet/studio/index.html
```

浏览器里还有 `window.__studio` 调试口：`state`、`open()`、`save()`、`setMorph()`、
`setView()`、`tick(dt)`（后台窗口 rAF 会被浏览器暂停，自动化测试用它手动推帧）。

## 11. 这一版没做

- 顶点/网格编辑、骨骼编辑、贴图替换（下一版；PMX 写回器已经能承载）。
- UV morph 的预览（保存有效；three.js 标准材质不读 UV morph）。
- 材质 morph 的贴图 tint 预览（保存有效；只预览颜色/透明度/光泽）。
- PMX 2.1 soft body 的编辑（原样保存）。
- 没有 Blender 工程文件互转：制作台直接读写 `.pmx`，不经过 `.blend`。
