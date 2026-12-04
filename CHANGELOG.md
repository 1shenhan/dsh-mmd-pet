# 更新日志

## 0.2.0 — 2026-12-04

**2D 角色模式（实验性，默认关闭）**：配置 `twoD: true` 后，侧栏模式栏会从
「伙伴 / 制作台」扩展为「伙伴 / 制作台 / 2D」。2D 角色来自
[RuiC-2D](https://github.com/HRuiCcc/RuiC-2D) 导出的角色包，插件只负责播放和驱动，
不打包任何角色素材。默认不显示 2D，避免为它增加加载和切换成本；主线仍是 3D。

- 把 RuiC-2D 导出的包解压到 `<root>/avatars/<id>/`（`rig.json` + `built/`），
  侧栏点「2D」即可显示。
- 自带驱动层：呼吸、眨眼、视线跟随、点击反应（歪头 + 张嘴 + 气泡）、
  会话情绪（thinking / done / error / waiting）联动。
- 运行时 `2d/vendor/mesh-avatar.js`（MIT，© Yuki Shindo）从 RuiC-2D vendored；
  示例角色与 LivLiv 素材不在包内。
- 新增路由：`/mmd-pet/2d/`、`/mmd-pet/avatars/`、`/mmd-pet/api/avatars`。
- 制作台可打开 **PMD 1.0（只读）**：查看网格/材质/骨骼/表情、拖动表情权重、播放 VMD、
  结构分析与贴图引用检查；保存/另存为禁用。PMD 由 vendored `mmd-parser` 解析后映射到
  统一的模型结构，物理只统计不演算。

## 0.1.1 — 2026-12-04

**更改了图标分离问题**：侧栏左下角原来分离出的「千咲 / 制作台」两个按钮，合并成一个
**Pet** 按钮；制作台改从页签顶部的「伙伴 / 制作台」切换，输入框旁的 dock 药丸也统一
叫 Pet。

- 侧栏 footer 只注册一个入口，`test-client` 断言「只剩一个入口 + 文案是 Pet」。
- 其余功能与 0.1.0 相同。

## 0.1.0 — 2026-12-04

PMX 制作台：

- 无损 PMX 2.0/2.1 读写（打开→保存逐字节一致，7 个真实模型实测）。
- 表情 morph 滑杆与增删改、刚体/关节编辑、VMD 播放、结构树（骨骼/材质）、骨骼线/线框。
- 制作台嵌进「千咲」页签（伙伴/制作台切换），窄屏自适应；支持另存为并登记 `models.json`。
- 保存原子写 + `.pmx.bak`；`/mmd-pet/studio/`、`/mmd-pet/pmx/`、`/mmd-pet/api/pmx/*` 路由。
