# dsh-mmd-pet

> **0.0.4 · MMD 制作模式**
>
> 0.0.2 把表情、物理、骨骼做成通用的；0.0.3 修安装与使用上的硬伤；0.0.4 把
> 「先确认、再执行、逐次审批」的 MMD 制作预设并进这个包——装一次，既有侧栏角色，
> 又能在模式菜单里选「MMD 制作」（写入与命令逐次审批，禁止委派绕过）。
>
> 0.0.3 fixed install/use papercuts (prerelease engines, cross-platform root,
> packaged examples/notices, locale strings, paused render loop behind a hidden
> tab, visible errors). 0.0.4 adds the approval-gated MMD production preset.
>
> 安装：`dsh plugin --profile desktop add dsh-mmd-pet`（装完需重启 DSH）。

Dock an **MMD (`.pmx`) character** in the DeepSeek Harness **right sidebar** as a small companion: she breathes, follows your pointer, reacts when clicked, answers your session state, and can dance to real `.vmd` motions.

> Built for [DeepSeek Harness](https://github.com/anywhere-labs/deepseek-harness-desktop) Desktop 0.2.2+ — a Web client plugin plus a tiny host half that serves local model files.

![preview](docs/preview.png)

## What it does

- **Right-sidebar tab** — one tab type (`mmd-pet`) registered on the shipped right Sidebar; a footer button and a composer-dock pill open it, and it may open once automatically per browser session.
- **Real MMD rendering** — three.js `MMDLoader` reads `.pmx` directly: textures, toon materials and outlines all come from the model itself. No format conversion.
- **Alive while idle** — breathing, weight shift, pointer-following head/neck/torso, random blinking, and **spring-bone hair and skirt** that swing when she moves.
- **Reactions** — click her for a random reaction plus a line; the host page can also make her talk.
- **Session awareness** — reads the current session's UI status: thinking / waiting / finished / failed each get their own pose and speech bubble.
- **Expressions that fit any model** — the 9 buttons (calm, smile, laugh, surprised, angry, sad, shy, wink, star eyes) are *resolved* against the morphs the loaded PMX actually has: brow + eyes + mouth are combined per emotion, left/right morph pairs are handled, and an emotion with no matching morph is hidden instead of doing nothing.
- **Actions & motions** — 7 built-in scripted actions (wave, nod, shake, bow, spin, jump, stretch) plus real `.vmd` playback for full dances.
- **Physics** — a built-in spring-bone solver turns the PMX rigid bodies into hair / skirt / sleeve chains with colliders: stable at idle, no ammo.js needed. ammo.js + `MMDAnimationHelper` still drive the rigid bodies while a `.vmd` motion plays.
- **Transform gizmo** — a settings panel can show RGB axes at the model's visual centre: drag the centre to move her, drag the X/Y arrows to roll, drag the Z ring to pitch.
- **Model switching** — when more than one model is configured a picker appears in the corner.

## MMD 制作模式 (agent preset)

Installing this package also registers an agent preset called **MMD 制作**. Selecting it for a session adds two things:

- **A working discipline** (one system-prompt section): settle camera/composition, frame size, fps, frame range, sampling, codec and output names before touching anything; one confirmed stage per command; confirm a recoverable copy before a `.blend`; representative frames and a 10-second clip before the full render; the delivery states what was unconfirmed, what changed, and which parts are placeholders.
- **An approval gate** on `tools/pre-execute`: read-only tools (`read`, `read_image`, `glob`, `grep`, `list_*`, `job_*`, `todo_write`, `ask_user_question`, `present`, `working_directory`) run directly; anything that writes or executes (`write`, `edit`, `pwsh`, `bash`, `web_*`, office/browser tools…) asks for one approval per call; delegation and automation (`subagent`, `workflow`, `team_task_*`, `schedule_*`, `plugin_manager`) are denied outright, so the mode cannot route around its own gate.

The gate only *requests* approval — the session's approval policy still decides. Use the mode with **workspace-write** permissions; under full access (approvals off) the framework fails closed and the mode becomes read-only on purpose. Skip the preset if you don't want it: it does not affect the sidebar character.

## Requirements

| | |
|---|---|
| DSH | Desktop `0.2.2` or newer — release **and** pre-release (`engines.dsh: ">=0.2.2-0"`) |
| Browser runtime | WebGL 2 (three.js r170) |
| Physics | WebAssembly (optional — disabled automatically if unavailable) |
| Disk | your own `.pmx` models + textures, a few hundred MB at most |

## Install

The plugin is a normal DSH bundle: a package whose `package.json` declares `dsh.bundle.patch` and `dsh.client`.

```sh
# from npm, into the profile you actually run
dsh plugin --profile desktop add dsh-mmd-pet

# or straight from a checkout
git clone <your-fork-url> dsh-mmd-pet
dsh plugin --profile desktop add ./dsh-mmd-pet
```

You can also use **Plugins → Add plugin → Install a third-party plugin** in the app and point it at the folder.

Restart DSH once after installing (host modules are not hot-reloaded).

## Configure

Two small files live in **`root`** (see `cordis.patch.yml`). Samples are in [`examples/`](examples).

`models.json` — what to show:

```json
{
  "models": [
    {
      "id": "chisa-swim",
      "title": "千咲·泳装",
      "path": "models/chisa-swim/千咲.pmx",
      "pose": { "arm": { "x": 0.72, "y": -0.72, "z": 0.04 }, "fore": { "x": 0.70, "y": -0.71, "z": 0.05 } }
    }
  ]
}
```

- `path` is relative to `root`; keep the model's own folder layout (PMX stores texture paths relative to the `.pmx`).
- `pose` is optional and overrides the URL parameters below. It accepts the same keys the stage reads: `drop` (arm lowered, 0–1), `swing` (arm swing, radians) and `arm` / `fore` — each a direction `{x,y,z}` for the upper arm and the forearm. The defaults are the 大字型 idle pose (arms ~45° down and out, legs at the model stance); lower `drop`, or change `arm`/`fore`/`spread` (leg splay in radians, 0 = off) if a model clips.

`motions.json` — optional `.vmd` dances:

```json
{
  "motions": [
    { "id": "wavefile", "title": "WAVEFILE", "path": "motions/wavefile_v2.vmd" }
  ]
}
```

Or set `config.models` directly in the patch if you prefer keeping everything in one place.

## Controls

| Input | Effect |
|---|---|
| Left drag, horizontal | turn (yaw) |
| Left drag, vertical | roll (tilt sideways) |
| Right drag | move the model (x/y) |
| Shift + drag | move along z |
| Arrow keys | fine move (Shift = larger steps) |
| Wheel | zoom |
| Double click | reset everything |
| Click | random reaction + line |

Settings (⚙, top right): show axes / idle physics (spring bones · ammo · off) / reset / physics reset / action buttons / motion buttons.

## Host API

The stage listens on `postMessage`:

```js
const frame = document.querySelector('iframe[title="千咲"]')
frame.contentWindow.postMessage({ type: 'mmd-pet:say', text: '写完了吗？' }, '*')
frame.contentWindow.postMessage({ type: 'mmd-pet:mood', value: 'thinking' }, '*')
frame.contentWindow.postMessage({ type: 'mmd-pet:expression', value: 'smile' }, '*')
frame.contentWindow.postMessage({ type: 'mmd-pet:action', value: 'wave' }, '*')
```

`mood`: `thinking` / `done` / `error` / `waiting`.
`expression`: `neutral` / `smile` / `laugh` / `surprise` / `angry` / `sad` / `shy` / `wink` / `star`.
`action`: `wave` / `nod` / `shake` / `bow` / `spin` / `jump` / `stretch`.

The stage answers with `{type:'mmd-pet:ready'}` or `{type:'mmd-pet:error', message}`; the tab body listens and shows the message instead of leaving a blank frame. The tab body also sends `{type:'mmd-pet:pause', value:boolean}` — while the tab is hidden the stage stops its render loop instead of burning GPU behind the panel.

Inside the stage everything is also reachable through `window.__mmd` (useful for automation and debugging).

## Notes and limitations

- **No models are bundled.** PMX models are somebody's artwork; most MMD readmes forbid redistribution. Put your own in `root`.
- **Physics.** Idle uses a built-in spring-bone solver (PMX rigid bodies → hair / skirt / sleeve chains with colliders); it cannot run away the way a rigid-body simulation does. ammo.js + `MMDAnimationHelper` still drive the real rigid bodies while a `.vmd` motion plays, and the panel can switch idle physics to ammo if you want to see it (it is marked as unstable).
- MMD camera tracks inside `.vmd` files are ignored.
- No shadow/lightmap rendering, no IK re-solve for arbitrary poses.
- The tab renders in an `<iframe>`; keyboard input only reaches the stage after you click the canvas.

## Credits

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Short version: three.js (MIT), ammo.js (zlib), and the sample `wavefile_v2.vmd` by hino (redistribution allowed, commercial use requires contact).

## 中文速览

把 MMD（`.pmx`）人物停靠进 DSH 右侧栏当陪伴角色：待机呼吸、跟随鼠标、点击互动、按会话状态做反应、9 种表情、7 个内置动作、真实 `.vmd` 舞蹈、可选刚体物理，还有一套红绿蓝坐标轴用来摆位置和角度。

安装后用 `models.json` 指到你的模型目录（插件不附带任何模型），重启 DSH 生效。参数和常见问题见上面的英文部分，或 `docs/DETAIL.md`。

## License

MIT for this plugin's own code. Bundled third-party assets keep their own licenses.
