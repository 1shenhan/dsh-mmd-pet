# 物理烘焙（复用现成工具）

> 结论：不再自研烘焙格式，直接复用 [VMDPhysicsBake](https://github.com/yyc-git/VMDPhysicsBake)
> （MIT，纯 Node + Ammo.js/Bullet）：输入 PMX + 动作 VMD，输出**逐帧物理骨 VMD**。
> 舞台拿到 `baked: true` 的动作时跳过弹簧骨，直接播烘焙好的骨骼轨道。

## 1. 为什么用它

- 浏览器端没有可靠的一键 PMX 物理烘焙；自研格式/求解器要花大量时间调参。
- VMDPhysicsBake 已经做了：Ammo.js 完整刚体+关节模拟、非物理骨关键帧原样保留、
  morph 原样复制、确定性输出、SJIS VMD 写入、自检。
- 产物就是普通 `.vmd`，MMD/我们舞台都能直接播，不需要新播放器逻辑。

## 2. 环境与安装

- Node.js 18.19+
- 工具目录（本机）：`D:\dshmod\tools\vmd-bake`
- 安装：`npm install --omit=dev`（依赖 `three@0.159`、`ammojs-typed`、`pako`）

## 3. 烘焙

```powershell
node src/tool/bake-physics.mjs `
  --pmx  "<模型.pmx>" `
  --vmd  "<动作.vmd>" `
  --output "<输出.bake.vmd>"
```

注意：工具默认 `bake-config.json` 是 demo 配置（`useLoader: true` 会走 demo 采样）。
给普通模型用时应复制一份配置，设：

```json
{
  "useLoader": false,
  "helperDriver": false,
  "fixedFPS": 60,
  "physicsParams": { "frameRate": 30, "warmupFrames": 60, "solverIterations": 10, "skipHeadFrames": 0 }
}
```

并放到 `src/tool/` 下，用 `--config <name>.json` 运行（配置路径相对 `src/tool/`）。

`skipHeadFrames` 默认 `auto` 会把开头检测到的大摆动整段丢掉（莉莉/千咲实测丢了
前 169 帧 ≈ 5.6 秒，物理骨前段没有轨道）。给这两个模型烘焙时要显式设 `0`。

Node 里没有浏览器纹理加载：`bake-physics.mjs` 已把 `TextureLoader` / `TGALoader`
的 `load` 换成 1×1 占位（物理只需要骨骼/刚体）。如果升级工具，可能需要重新打这个补丁。

## 4. 舞台接入

`motions.json` 的条目加 `"baked": true`：

```json
{
  "id": "pretty-girl-tda-baked",
  "title": "漂亮女孩（TDA·物理烘焙）",
  "path": "motions/pretty-girl-tda.bake.vmd",
  "baked": true,
  "model": "lily"
}
```

宿主 `normalizeMotions` 会把 `baked` 透传到 `/api/manifest`；舞台点击该动作时：

- 仍然用 `MMDAnimationHelper` 播 VMD（烘焙骨在 VMD 里）
- **跳过** `springSolver.update()`（`state.motionBaked`）
- 不再走 ammo 实时物理
- 没有 `baked` 标记的动作保持原逻辑（实时弹簧）
- `model` 不匹配当前模型的烘焙动作不会出现在 ♫ 列表里（烘焙是按骨骼名做的）

预烘焙是按模型做的：同一份 VMD 在别的模型上骨骼名/比例不同，不能共用。
文件名带模型名 `<motion>.bake.<modelId>.vmd` 只是为了管理。

VMD 的骨骼名字段只有 15 字节；超过的骨头会被工具跳过（莉莉有 32 根
`Bone_Piao…` 16 字节骨没进烘焙）。这些通常是飘带/挂饰，暂时保持静止；
要完整烘焙需要先用工具自带的 `pmx-rename-bones.mjs` 缩短骨名。

## 5.1 手部碰撞体

多数 PMX 只给身体/腿放了碰撞体，裙摆会直接穿过手。烘焙前用
`node tools/add-hand-colliders.mjs <in.pmx> <out.pmx> [radius]` 生成一份副本：
在 `左手首`/`右手首` 各加一个 type 0 球形碰撞体（默认半径 0.55，千咲 0.6、莉莉 0.65）。
只用这份副本烘焙，舞台仍然渲染原模型。

实测千咲「漂亮女孩」6s 的手/裙摆：加碰撞体前裙片切过手，加后手在裙前，不再穿插。

## 5.2 超长骨名（莉莉）

用 `pmx-rename-bones.mjs` 加自定义映射把 `Bone_Piao121_L_1` 等 32 根骨改成
`P121L1` 这种短名，输出 `….renamed.pmx`，`models.json` 的 `lily` 指向这份副本；
再用 `add-hand-colliders.mjs` 生成 `….handcol.pmx` 烘焙。原模型文件未改动。

## 5. 体积/耗时（莉莉 + 漂亮女孩 TDA）

- 模型：964 骨、782 刚体、1268 关节
- 动作：18.83s（566 帧 @30fps）
- 输出：35.1MB，316,205 条骨骼关键帧；烘焙约 1 分钟
- 舞台加载约 3.3s（一次性），之后播放零物理解算

预烘焙 VMD 不适合打进 npm/GitHub；放本机 `motions/` 即可。

## 6. 后续可做

- 制作台加「调用外部烘焙」按钮（需用户本机有 Node/工具目录）
- 只烘指定骨骼子集 / 裁剪片段，减小体积
- 先把短片段做成对比验收：实时弹簧 vs 烘焙，确认穿模与挤压改善
