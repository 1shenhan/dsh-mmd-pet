# 2D 角色模式（0.2.0）

**实验性、默认关闭。** 在插件配置里加 `twoD: true`，侧栏模式栏才会出现
**伙伴 / 制作台 / 2D** 里的「2D」。2D 角色来自
[RuiC-2D](https://github.com/HRuiCcc/RuiC-2D) 导出的角色包，插件只提供播放器和
驱动层，**不附带任何角色素材**。

## 放角色

把 RuiC-2D 导出的角色包解压到 `<root>/avatars/<id>/`，目录里要有：

```
<root>/avatars/<id>/
  rig.json          # 绑定（必需）
  built/            # 切好的图层 PNG（必需）
  workspace.json    # 可选，自定义可动部位/名称
```

- 用 RuiC-2D 的「导出 → .yxavatar」解压后，角色数据就在包的根目录；只把
  `rig.json`、`workspace.json`、`built/` 拷进 `<id>/` 即可（播放器目录 `player/`
  不需要，我们用自己的驱动页）。
- 也可以直接拷 RuiC-2D 的工程目录（`projects/<name>/` 里的这两样 + built）。
- 多个角色会在页面左上角出现选择器；也可以用 `?avatar=<id>` 指定。
- 角色目录名就是 id；`workspace.json` 里的 `name` 会作为显示名。

## 它能做什么

- 待机：呼吸、轻微摆动、随机眨眼；指针在面板里移动时视线跟随。
- 点击：歪头 + 张嘴 + 随机一句气泡。
- 会话状态联动：侧栏把 `mmd-pet:mood` 发进来，`thinking / done / error / waiting`
  各有对应表情；`mmd-pet:pause` 在页签隐藏时停掉渲染；`mmd-pet:say` 显示气泡。
- 无 Python / Node 运行时依赖：播放只用 `2d/vendor/mesh-avatar.js` + 角色包里的
  PNG/JSON，全本地。

## 调试

页面暴露 `window.__mmd2d`：

```js
__mmd2d.setMood('thinking')
__mmd2d.say('测试')
__mmd2d.react()
__mmd2d.boot('<另一个角色id>')
__mmd2d.state      // 当前参数、眨眼、反应状态
```

URL 参数：`?avatar=<id>` 指定角色；`?fit=cover` 改成铺满裁切；`?padSide=-0.1` 微调缩放
（窄侧栏默认 `-0.16`，宽窗口用角色包自带的 `rig.view.padSide`）。

## 许可

- `2d/vendor/mesh-avatar.js`：MIT，© 2026 Yuki Shindo（Mesh Avatar Studio），
  从 RuiC-2D vendored，许可证文本在 `2d/vendor/LICENSE-mesh-avatar.txt`。
- 我们的驱动页 `2d/` 是本项目 MIT 代码。
- **角色素材不进包**：RuiC-2D 的示例角色「大肥鱼1号」素材作者保留；LivLiv 角色库
  非商用 + 须署名 + 禁止单独分发。用你自己的画，或取得作者授权。
