# 物理烘焙（准备稿）

> 2026-12-04 晚正式开始。目标：把 VMD 播放时的弹簧骨物理**预计算**成关键帧，
> 舞台播放时不再跑物理解算，避免穿模、挤压抖动和不同机器上的差异。

## 1. 范围（v1）

- 只烘焙**弹簧骨**（`kit.springRig.chains[].joints[].bone` 指向的骨骼）。
  - 千咲/莉莉这类模型约 250–300 根（莉莉 289 根，69 条链）。
  - 身体、手臂、腿仍由 VMD 驱动；表情、相机不烘。
- 烘焙结果只在**同一个模型 + 同一个 VMD** 下复用；文件名带模型 id。
- 播放时：VMD 混音器照常更新身体 → 再覆写烘焙过的次级骨骼（头发/裙摆/袖口/尾巴）。
  不再调用 `springSolver.update()`。
- 没有烘焙文件时保持现状（弹簧骨实时算）。

## 2. 为什么是 JSON 而不是 VMD

- VMD 的骨骼名是 Shift-JIS；浏览器只有 `TextDecoder('shift-jis')`，没有对应的
  `TextEncoder`。写 VMD 需要额外一张 Unicode→Shift-JIS 编码表。
- 我们只需要**旋转**：`spring.js` 的求解器只改 `bone.quaternion`，局部位置不变。
- JSON + Int16 量化体积可控，浏览器/Node 解码都快；以后要做 VMD 导出再加编码器。

## 3. 数据格式（`mmd-pet-bake` v1）

```json
{
  "format": "mmd-pet-bake",
  "version": 1,
  "model": "lily",
  "motion": "motions/pretty-girl-tda.vmd",
  "fps": 30,
  "duration": 18.833,
  "frameCount": 566,
  "bones": ["スカート_0_0", "スカート_2_0", "…"],
  "data": "base64(Int16Array, frames × bones × 4)"
}
```

- 每帧每骨 4 个 int16：`q = int16 / 32767`，顺序 `(x, y, z, w)`，局部四元数。
- 所有帧按 `frame * bones * 4 + bone * 4 + component` 连续存放。
- 模型/动作不匹配时（id、duration 对不上）直接忽略烘焙。

存储命名：`<vmd 路径>.bake.<modelId>.json`，例如
`motions/bakes/pretty-girl-tda.vmd.bake.lily.json`。

## 4. 烘焙管线（制作台）

1. 模型已打开、VMD 已载入且 `state.vmd` 存在。
2. `kit.setSpringEnabled(true)`；`kit.resetPose()` + `kit.resetSpring()`。
3. 取 `helper.objects.get(mesh).mixer`，`setTime(0)`；固定 30fps，逐帧：
   - `helper.update(1/30)`
   - `kit.mesh.updateMatrixWorld(true)`
   - `kit.springSolver.update(1/30)`（等价于 `kit.update`）
   - 对每根弹簧骨读 `bone.quaternion` 写入 Float32Array
4. 结束后 `stopVmd(true)` 恢复显示，序列化并 POST 保存。
5. 烘焙期间显示进度（每 10 帧让出一次主线程）。

注意：`helper.update()` 的 afterglow/mixer 行为要按固定步长推进；先用 2 秒短片验证
「烘焙播放」与「实时弹簧」的姿态误差，再开放长动作。

## 5. 保存接口

- 新增 `POST /mmd-pet/api/bake/save?path=<relative>`：body 为 JSON 文本，限制在
  `<root>/motions/**` 下，原子写（临时文件 + rename）。
- 制作台「VMD」页新增「烘焙物理」按钮；成功后 toast 显示路径与大小。

## 6. 舞台播放

- `motions.json` 的条目可以加 `"bake": { "<modelId>": "<path>" }`，或舞台按命名约定探测。
- 载入 VMD 后 fetch 烘焙文件；校验 `model`、`duration`、`frameCount`。
- 播放循环：
  - `helper.update(dt)` / mixer 更新身体；
  - 计算当前时间对应的帧 `i = time * fps`，在 `i` 与 `i+1` 之间对每根骨做 slerp；
  - 写入骨骼后 `mesh.updateMatrixWorld(true)`；
  - **不调用** `springSolver.update`。
- seek/loop 时直接用时间索引，不依赖物理状态，所以任意跳转都稳定。
- 失败/缺失时回退弹簧骨。

## 7. 体积与耗时（莉莉 289 骨，30fps）

- 20 秒：600 帧 × 289 × 4 × 2B ≈ 1.39 MB；base64 ≈ 1.85 MB。
- 解码 ≈ 几 MB/s，可忽略；烘焙 600 帧预计数秒。
- 只烘旋转、不烘位置，也不含表情/相机，体积可控。

## 8. 风险 / 待验证

1. `MMDAnimationHelper` 在固定 dt 下是否完全确定（afterglow、mixer 时间）。
2. 起始几帧弹簧尚未稳定；烘焙从第 0 帧开始，可能需要 0.3s 预滚（pre-roll）。
3. 模型/动作文件更新后烘焙过期：用 duration + 文件大小/mtime 校验。
4. 只烘次级骨，身体仍由 VMD 驱动；两者必须严格同一 clip。
5. 大模型（lite morph 模式）骨骼数不变，不影响烘焙。

## 9. 今晚实施顺序

1. `pmx/bake-core.js`：编码/解码/采样 + Node 测试（已备好）。
2. 制作台烘焙按钮 + 保存接口。
3. 舞台读取/覆盖 + 回退。
4. 用「漂亮女孩（TDA）」18.8s 做验收：开/关烘焙对比穿模与耗时。
