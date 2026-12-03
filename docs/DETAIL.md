# MMD 伙伴

## 做什么

在 DSH 右侧栏里开一个常驻页签，用 three.js 的 `MMDLoader` 直接渲染一个 MMD（`.pmx`）人物。

## 怎么用

1. 装好后，左侧栏底部多一个「千咲」按钮；右侧栏的引导页（加号菜单）里也有一条同名入口。
2. 点按钮：右侧栏展开，页签加载模型。首次加载按模型大小要几秒。
3. 交互：
   - 鼠标在页签里移动 → 头、颈、上半身跟着看过去；
   - 拖拽 → 水平转视角；滚轮 → 缩放；
   - 点一下 → 随机反应（点头/歪头/小跳）+ 一句台词；
   - 空闲时自动呼吸、重心微摆、随机眨眼。

4. 表情控制：画面底部一排表情按钮（平静 / 微笑 / 开心 / 惊讶 / 生气 / 难过 / 害羞 / 眨眼 / 星星眼），只显示模型真实带有的表情。点一下切换，选中项高亮；眨眼动画照常自动播放。

5. 视角与位置：左键**水平**拖动 → 左右转身；左键**上下**拖动 → **Z 轴翻转**（左右倾倒）；**右键**拖动 → 上下左右平移模型；**Shift + 拖动** → 沿 Z 轴前后移动；**方向键** → 以更细的步长上下左右移动模型（按住 Shift 步长更大）；滚轮缩放；**双击画面全部复位**；鼠标离开画面或窗口失焦时自动转回正脸。

6. 设置（右上角 ⚙）：可以打开「显示坐标轴」，会在模型视觉中心显示红 X / 绿 Y / 蓝 Z 三根轴。拖白色中心点移动模型，拖红轴或绿轴绕 Z 轴旋转，拖蓝轴绕 X 轴旋转；面板里另有复位按钮。

7. 动作：⚙ 面板下方的动作按钮——**♫ 播真实 MMD 舞蹈（VMD）**，以及招手 👋（举手挥动 +「嗨～」）、点头、摇头、鞠躬、转圈、跳一下、伸懒腰（程序化小动作）。也能用 `postMessage({type:'mmd-pet:action', value:'wave'})` 或 `window.__mmd.playAction('wave')` 触发。

   VMD 动作放在 `<root>/motions/`，在 `<root>/motions.json` 里登记（`id` / `title` / `path`），面板里就会出现对应的 ♫ 按钮；播放结束自动回到待机姿势。

   **物理**：待机默认用**弹簧骨**（`stage/mmlib/spring.js`：把 PMX 刚体读成头发/裙摆/袖子的链，加碰撞体，用 Verlet 求解），稳定且能甩得起来，不需要 wasm。播放 VMD 时改由 ammo.js（Bullet）+ three 的 `MMDAnimationHelper` 驱动真刚体（最接近 MMD 原味）。⚙ 面板「待机物理」三选一：弹簧骨（推荐）/ ammo（易炸）/ 关，另配「物理重置」。

8. 会话状态联动（插件自动读取当前会话的 UI 状态）：
   - 模型正在跑 → 歪头思考 + 「在想什么呢…」；
   - 等你回话 → 「在等你回话哦。」；
   - 跑完 → 小跳庆祝 +「做完啦！」；
   - 出错 → 左右抖一下 +「出错了…要不要看看？」。

## MMD 制作模式（agent preset）

装包时会同时注册一个 Agent 预设「MMD 制作」（模式菜单里选）。它的两半都在 `mode.js`：

- **提示段**：`local:mmd-production`，讲制作纪律（先问清参数、一条命令一个阶段、保护 .blend、先短段后全片、交付三行）。
- **审批门**：挂在 `tools/pre-execute` 的 waterfall 上。只读工具（`read` / `read_image` / `glob` / `grep` / `list_*` / `job_*` / `todo_write` / `ask_user_question` / `present` / `working_directory`）直接 `next()`；写与执行（`write` / `edit` / `pwsh` / `bash` / `web_*` / office / browser …）返回 `{kind:'ask'}`，由框架弹一次批准；委派与自动化（`subagent*` / `workflow` / `team_task_*` / `schedule_*` / `plugin_manager`）直接 `deny`。

门只负责"请求批准"，真正裁决在会话的审批策略里：**工作区写入**下逐次弹卡；**完全访问**（审批关闭）下框架 fail closed，模式退化成只读。所以用这个模式务必切到工作区写入。

同一个包的两种角色由 `config.role` 区分：bundle patch 里挂的是宿主半（`role` 缺省），预设里挂的是 `role: mode`。

## 外部控制
宿主页面向 iframe 发消息：

```js
iframe.contentWindow.postMessage({ type: 'mmd-pet:say', text: '写完了吗？' }, '*')
iframe.contentWindow.postMessage({ type: 'mmd-pet:mood', value: 'thinking' }, '*')
iframe.contentWindow.postMessage({ type: 'mmd-pet:expression', value: 'smile' }, '*')
```

`mood` 取值 `thinking` / `done` / `error` / `waiting`；`expression` 取值 `neutral` / `smile` / `laugh` / `surprise` / `angry` / `sad` / `shy` / `wink` / `star`。

舞台内部也可以直接调用：`window.__mmd.setExpression('smile')`。

## 模型与贴图

插件只提供渲染，不打包模型。`config.root` 指向本地模型根目录（不写就是 `$DSH_HOME/storages/mmd-pet-models`，没有 `DSH_HOME` 则是 `~/mmd-models`），插件的静态路由把 `/mmd-pet/models/` 映射过去；`config.models` 每一条给出 `id`、`title` 和相对 `root` 的 `.pmx` 路径。

PMX 内部记录的是相对 PMX 文件的贴图路径（常见 `textures\xxx.png`、`spa\toon_*.png`），所以解压模型时目录结构必须原样保留。

模型列表里没有 `chisa-swim` 时会自动回落到第一条（第一条就是默认模型）；舞台也可以直接用 `?model=<id>` 指定。

### 待机姿态参数

`models.json` 每条可以带 `pose`，覆盖默认的交叠站姿；也可用同名 URL 参数临时试：

| 键 | 含义 | URL 参数 |
|---|---|---|
| `drop` | 手臂下垂量（0–1） | `drop` |
| `swing` | 手臂前后摆幅 | `swing` |
| `arm` | 上臂朝向 `{x,y,z}` | `armx` / `army` / `armz` |
| `fore` | 前臂朝向 `{x,y,z}` | `forex` / `forey` / `forez` |
| `spread` | 大腿外张量（0 = 腿不动，默认 0） | `spread` |

`models.json` 里的 `pose` 会覆盖 URL 参数。相机另有两个调试参数：`zoom`（缩放）和 `looky`（视线高度比例，0–1）。

## 已知限制

- 只做静态姿态 + 程序化动作 + VMD 动作：刚体物理已经接入（头发/裙摆会甩），但**没有实时光照/阴影**，也没有 MMD 的相机动作（.vmd 里的相机轨道不使用）。
- 一个页签对应一个模型。
- 模型版权归作者，按作者 readme 的利用规约使用。
