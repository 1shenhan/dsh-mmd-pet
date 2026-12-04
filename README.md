# dsh-mmd-pet

> **0.2.0 · 2D 角色模式（实验性，默认关闭）**
>
> 3D MMD 与制作台仍是主线。2D 是实验性副模式：把 [RuiC-2D](https://github.com/HRuiCcc/RuiC-2D)
> 导出的角色包放进 `<root>/avatars/<id>/`，并在 patch 里设 `twoD: true`，
> 侧栏模式栏才会出现「2D」——会呼吸、眨眼、看鼠标、点一下有反应、跟会话状态换表情。
> 默认不显示，避免为它增加加载和切换成本。
>
> **0.1.1 · 更改了图标分离问题**
>
> 侧栏左下角原来分离出的「千咲 / 制作台」两个按钮，合并成一个 **Pet** 按钮；
> 制作台改从页签顶部的「伙伴 / 制作台」切换，输入框旁的 dock 药丸也统一叫 Pet。
>
> **0.1.0 · PMX 制作台**
>
> 0.0.2 起表情、物理、骨骼做成通用的；0.0.5 把 VMD 舞蹈的头发/裙摆也交给弹簧骨。
> **0.1.0 加了 PMX 制作台**：在浏览器里直接打开 `.pmx`，看骨骼/材质/表情树，
> 调表情滑杆、新建/删除表情、改刚体与关节、播放 VMD，保存时**没改过的字段按原
> 字节写回**（7 个真实模型实测：打开→保存与原文件逐字节一致）。侧栏「千咲」
> 页签顶部可在「伙伴 / 制作台」之间切换。
>
> 安装：`dsh plugin --profile desktop add dsh-mmd-pet`（装完需重启 DSH）。
>
> 仓库：<https://github.com/1shenhan/dsh-mmd-pet>

Dock an **MMD (`.pmx`) character** in the DeepSeek Harness **right sidebar** as a small companion: she breathes, follows your pointer, reacts when clicked, answers your session state, and can dance to real `.vmd` motions. The same tab now also holds a PMX editor.

> Built for [DeepSeek Harness](https://github.com/anywhere-labs/deepseek-harness-desktop) Desktop 0.2.2+ — a Web client plugin plus a tiny host half that serves local model files.



## What it does

- **Right-sidebar tab** — one tab type (`mmd-pet`) registered on the shipped right Sidebar; a single **Pet** footer button and a composer-dock pill open it, and it may open once automatically per browser session.
- **Two faces by default, 2D optional (0.2.0)** — the mode bar switches between **伙伴** (the 3D stage) and **制作台** (the PMX editor); an experimental third face, **2D** (a RuiC-2D character), appears only when the profile opts in with `twoD: true`. The editor also opens as a full page for a big window.
- **Real MMD rendering** — three.js `MMDLoader` reads `.pmx` directly: textures, toon materials and outlines all come from the model itself. No format conversion.
- **Alive while idle** — breathing, weight shift, pointer-following head/neck/torso, random blinking, and **spring-bone hair and skirt** that swing when she moves.
- **Leaning default pose (0.2.0)** — on load she faces the viewer, rests a hand under her cheek with the elbow cropped by the bottom of the panel, and smiles. Every part is tunable per model in `models.json`: `pose.armL/foreL/armR/foreR`, `pose.wristL/wristR`, `pose.head/neck/upper`, `pose.faceYaw/lookX/lookY/zoom`, `pose.expression`.
- **Reactions** — click her for a random reaction plus a line; the host page can also make her talk.
- **Session awareness** — reads the current session's UI status: thinking / waiting / finished / failed each get their own pose and speech bubble.
- **Expressions that fit any model** — the 9 buttons (calm, smile, laugh, surprised, angry, sad, shy, wink, star eyes) are *resolved* against the morphs the loaded PMX actually has: brow + eyes + mouth are combined per emotion, left/right morph pairs are handled, and an emotion with no matching morph is hidden instead of doing nothing.
- **Actions & motions** — 7 built-in scripted actions (wave, nod, shake, bow, spin, jump, stretch) plus real `.vmd` playback for full dances.
- **Physics** — a built-in spring-bone solver turns the PMX rigid bodies into hair / skirt / sleeve chains with colliders: stable at idle, no ammo.js needed. ammo.js + `MMDAnimationHelper` still drive the rigid bodies while a `.vmd` motion plays.
- **Transform gizmo** — a settings panel can show RGB axes at the model's visual centre: drag the centre to move her, drag the X/Y arrows to roll, drag the Z ring to pitch.
- **Model switching** — when more than one model is configured a picker appears in the corner.
- **Custom background (0.2.0)** — upload an image from the ⚙ panel; it is cover-cropped to the panel (aspect ratio and original resolution kept, no recompression), stored in the browser via IndexedDB, and can be cleared again. Sliders add blur (0–24px), opacity (20–100%) and brightness (30–120%), also saved in the browser.
- **PMX studio (0.1.0, PMD/VPD 0.2.0)** — open `.pmx` from the configured root or from disk, preview mesh/skeleton/materials/morphs, edit morph definitions and weights, add/delete morphs, inspect and edit rigid bodies & joints, play `.vmd`, **apply `.vpd` poses**, and save back — losslessly for untouched data. `.pmd` opens **read-only** (view, structure, morph weights, VMD; no save). See below.
- **2D companion (0.2.0, experimental)** — a single-image rigged character exported from RuiC-2D: breathing, blinking, gaze that follows the pointer, click reactions and session-mood expressions. Off by default (`twoD: true`). See below.

## PMX 制作台 (studio)

![PMX studio](docs/preview-studio.png)

Open it from the mode bar at the top of the 千咲 tab (**🛠 制作台**), or at
`/mmd-pet/studio/index.html`. In the sidebar it switches to a narrow layout
(model list becomes a drawer, viewport on top, the five panels below); the full-page
version is nicer when you want room. `?embed=1` forces the narrow layout.

What it can do — the basics Blender + mmd_tools gives you for a `.pmx`, minus the modelling:

| Area | What works |
|---|---|
| Open / preview | every `.pmx` and `.pmd` under `root` (the picker comes from the same scan as the stage), drag-and-drop a local file, `?model=<id>` / `?path=<relative>` deep links. Mesh, materials, skeleton, IK and grants are rendered with the same three.js path and MMD toon materials as the stage, so the preview matches the sidebar. **PMD is view-only**: structure, morph weights and VMD work; save/save-as are disabled. A **结构** tab lists every bone (indented by hierarchy, with flags and IK data) and every material (texture, colour, edge); the viewport can overlay the skeleton and switch to wireframe. |
| Expressions | weight sliders for every morph (brow/eye/mouth panels are filters), live preview of vertex / group / bone / material morphs, rename, move, add and delete morphs, edit the individual elements (vertex index + offset, bone + rotation, material colours…). Deleting a morph repairs group morphs and display frames that referenced it. |
| Physics | list and edit rigid bodies (shape, size, mass, damping, restitution, friction, group/mask, mode) and joints (limits, springs). Spring-bone chains are re-derived after each edit, and the viewport can show the swing live. |
| VMD / VPD | play any motion from `motions.json` or a local `.vmd` on the current model, with pause / stop / seek / speed / loop. IK and inherited bone transforms are solved by `MMDAnimationHelper`; morph tracks play on models that use full morph targets. **VPD** applies a static pose from disk (Shift-JIS or UTF-8): bones reset to rest, translated/rotated from the file, and IK is solved once with `CCDIKSolver`. |
| Save | writes back to `root` (atomic temp+rename, keeps one `.pmx.bak`), or **Save As** to a new path and registers it in `models.json` so the sidebar picker can use it immediately. |

Why the save is safe: `pmx/pmx-core.js` reads **every** field of PMX 2.0/2.1
(SDEF/QDEF weights, UV and extra-UV morphs, flip/impulse morphs, display frames, bone
layers, unknown header globals, PMX 2.1 soft-body bytes, trailing data) into typed
arrays, and writes them back in the same order. The test
`node tools/test-pmx-core.mjs` parses and re-writes all seven real models in the
workspace and requires **byte-identical** output, then cross-checks the result with the
independent three.js `mmd-parser`.

Large models: a 700k-vertex model with 150 vertex morphs would need >1 GB of morph-target
arrays, so the studio picks a *lite* mode for those (badge: 大模型·单表情预览): one morph
is previewed at a time by rebuilding positions, VMD still animates bones, and saving is
unaffected. Everything is still editable.

Keyboard: `Ctrl+S` save, `Esc` stops playback. Mouse: left-drag orbit, right-drag pan,
wheel zoom, double-click refit.

## 2D companion (0.2.0)

The mode bar has an experimental third face: **🧸 2D** (opt-in: set `twoD: true` in the
patch row). It plays a character package exported by
[RuiC-2D](https://github.com/HRuiCcc/RuiC-2D) — a single-image 2D avatar editor (MIT).
Put the package under `<root>/avatars/<id>/`:

```
<root>/avatars/<id>/
  rig.json        # binding (required)
  built/          # cut-out layer PNGs (required)
  workspace.json  # optional (parts / display name)
```

Unzip RuiC-2D's `.yxavatar` export and copy `rig.json`, `workspace.json` and `built/` from
its root; our page does not need RuiC-2D's own `player/` folder. Multiple characters get a
picker; `?avatar=<id>` selects one, `?fit=cover` fills the panel, `?padSide=-0.15` tunes the
zoom (the narrow sidebar defaults to `-0.16`).

What the driver (`2d/driver.js`, our code) does: breathing, random blinking, pointer gaze,
click → tilt + surprised mouth + a random line, and DSH session moods
(`thinking / done / error / waiting`) mapped to face parameters. The sidebar posts
`mmd-pet:mood`, `mmd-pet:say` and `mmd-pet:pause`; `window.__mmd2d` exposes the same for
debugging.

No Python/Node runtime is needed for playback: only `2d/vendor/mesh-avatar.js`
(MIT, © Yuki Shindo, vendored from RuiC-2D) and the character's PNG/JSON. **No character
assets are bundled** — RuiC-2D's sample character is author-reserved and the LivLiv library
is non-commercial/attribution-only; use your own art. See [docs/2D-MODE.md](docs/2D-MODE.md).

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
      "pose": {
        "faceYaw": 0, "lookX": 0, "lookY": 0.95, "zoom": 1.9,
        "expression": "smile",
        "armL": { "x": -0.2, "y": -0.5, "z": 0.05 },
        "foreL": { "x": -0.2, "y": 0.6, "z": 0.7 },
        "wristL": { "x": 0.3, "y": -1.1, "z": -0.5 }
      }
    }
  ]
}
```

- `path` is relative to `root`; keep the model's own folder layout (PMX stores texture paths relative to the `.pmx`).
- `pose` is optional and overrides the defaults per model. Direction keys are `{x,y,z}` in model space; the arm ones can be symmetric (`arm` / `fore`) or per side (`armL` / `foreL` / `armR` / `foreR`, which win). `wristL` / `wristR` rotate the hand bones so the palm fits the face instead of clipping into it. `head` / `neck` / `upper` add `{x,y,z}` rotations, `faceYaw` turns the whole model, `lookX` / `lookY` / `zoom` set the default framing, and `expression` picks the initial face (`smile` by default). Older keys (`drop`, `swing`, `spread`) still work.

The default left-arm resting pose is solved with a fixed forward elbow direction
(`pose.ikLeft: true`), so the forearm stays in front of the chest on different
PMX skeletons. Providing `armL` / `foreL` (or `arm` / `fore`) for a model turns
that off automatically; set `pose.ikLeft: false` to use the raw directions.

`motions.json` — optional `.vmd` dances:

```json
{
  "motions": [
    { "id": "wavefile", "title": "WAVEFILE", "path": "motions/wavefile_v2.vmd" }
  ]
}
```

- `baked: true` marks a motion whose physics was baked offline into the VMD (see
  [docs/PHYSICS-BAKE.md](docs/PHYSICS-BAKE.md)); the stage then skips the spring solver and
  real-time physics for that clip. Bakes are per model: add `"model": "<id>"` and the ♫ list only
  shows it on that model.

Or set `config.models` directly in the patch if you prefer keeping everything in one place.

`avatars/` — optional 2D characters for the **2D** mode: `<root>/avatars/<id>/` with
`rig.json` + `built/` (see [docs/2D-MODE.md](docs/2D-MODE.md)). Point `config.avatars` at
another folder if you keep them elsewhere.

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

Settings (⚙, top right): show axes / idle physics (spring bones · ammo · off) / reset / physics reset / upload or clear the background image / action buttons / motion buttons.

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

The stage answers with `{type:'mmd-pet:ready', id}` or `{type:'mmd-pet:error', message}`; the tab body listens and shows the message instead of leaving a blank frame. The tab body also sends `{type:'mmd-pet:pause', value:boolean}` — while the tab is hidden the stage stops its render loop instead of burning GPU behind the panel. In 0.1.0 the tab body and the embedded studio also exchange `{type:'mmd-pet:model', id}` and `{type:'mmd-pet:mode', value:'stage'|'studio'}` so switching modes keeps the same model.

Inside the stage everything is also reachable through `window.__mmd`; inside the studio, `window.__studio` (`state`, `save()`, `setMorph()`, `setView()`, `tick(dt)`).
The **2D** mode listens to the same `mmd-pet:mood` / `mmd-pet:say` / `mmd-pet:pause`
messages; `window.__mmd2d` exposes `setMood`, `say`, `react`, `boot(id)` and `state`.

### Studio routes (0.1.0)

The host half also serves:

| Route | Purpose |
|---|---|
| `GET /mmd-pet/studio/` | the editor page (`studio/index.html`, `studio.js`, `studio.css`) |
| `GET /mmd-pet/pmx/` | the lossless PMX modules the page and the tests share (`pmx-core.js`, `pmx-edit.js`, `pmx-scene.js`, `pmx-server.js`) |
| `GET /mmd-pet/api/pmx/files` | every `.pmx` under `root` (bounded scan, newest first) |
| `POST /mmd-pet/api/pmx/save?path=<relative>` | body = raw PMX bytes; atomic write + `.pmx.bak`; refused outside `root` |
| `POST /mmd-pet/api/pmx/register` | `{id,title,path}` → adds/updates `models.json` |
| `GET /mmd-pet/2d/` | the 2D driver page + vendored MeshAvatar runtime |
| `GET /mmd-pet/avatars/` | RuiC-2D character packages under `<root>/avatars/` |
| `GET /mmd-pet/api/avatars` | available 2D characters (`id`, `title`, `base`, `rig`) |

`GET /mmd-pet/api/manifest` now also returns `features: { twoD: boolean }`; the sidebar
shows the 2D mode only when the host reports it (profile `twoD: true`).

`tools/preview.mjs` implements the same routes so the studio can be developed and
tested without restarting DSH:

```sh
node tools/preview.mjs --root "/path/to/your/models-root" --port 7799
# http://127.0.0.1:7799/mmd-pet/studio/index.html
```

## Notes and limitations

- **No models are bundled.** PMX models are somebody's artwork; most MMD readmes forbid redistribution. Put your own in `root`.
- **Physics.** Idle uses a built-in spring-bone solver (PMX rigid bodies → hair / skirt / sleeve chains with colliders); it cannot run away the way a rigid-body simulation does. ammo.js + `MMDAnimationHelper` still drive the real rigid bodies while a `.vmd` motion plays, and the panel can switch idle physics to ammo if you want to see it (it is marked as unstable).
- MMD camera tracks inside `.vmd` files are ignored.
- No shadow/lightmap rendering, no IK re-solve for arbitrary poses.
- The tab renders in an `<iframe>`; keyboard input only reaches the stage after you click the canvas.
- **Studio scope.** Mesh/vertex editing, bone editing and texture editing are not in this version. Material morph preview covers colour/opacity/shininess (texture tints are saved but not previewed); UV morphs are saved but not previewed; bone morphs preview unless a VMD is playing. PMX 2.1 soft bodies are preserved verbatim and not editable. On very large models (lite mode) VMD morph tracks are skipped; bones still animate.
- **PMD is read-only.** `.pmd` has no writer here; the studio renders it, lists its structure and lets you drag morph weights, but save and save-as stay disabled. Physics is counted (rigid bodies/joints) but not simulated for PMD, matching Vormio's MMD viewer.
- **VPD poses are model-specific.** A pose only moves the bones whose names exist in the current model (Japanese MMD names, no aliasing yet); the toast reports how many bones were applied and how many the model lacks.
- **2D scope.** Playback only needs the vendored MeshAvatar runtime and the character's own PNG/JSON — no Python/Node. The driver does idle/blink/gaze/click/session moods; camera tracking (MediaPipe) and lip-sync are not wired in yet (the runtime has `setSpeaking`/`setVoiceLevel` for later). A single-image rig cannot invent occluded areas.

## Credits

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Short version: three.js (MIT), ammo.js (zlib), the MeshAvatar runtime (MIT, © Yuki Shindo), and the sample `wavefile_v2.vmd` by hino (redistribution allowed, commercial use requires contact).

## 中文速览

把 MMD（`.pmx`）人物停靠进 DSH 右侧栏当陪伴角色：待机呼吸、跟随鼠标、点击互动、按会话状态做反应、9 种表情、7 个内置动作、真实 `.vmd` 舞蹈、可选刚体物理，还有一套红绿蓝坐标轴用来摆位置和角度。

0.1.0 起「千咲」页签顶部多了「伙伴 / 制作台」切换：制作台能直接打开 `.pmx`，看模型/骨骼/材质/表情树，改表情名字和元素、新建删除表情、改刚体与关节参数、播放 VMD，保存回 `.pmx`。**没改过的地方按原字节写回**——7 个真实模型实测「打开→保存」与原文件逐字节一致；改过的只有你动过的那几个字段。保存会留一份 `.pmx.bak`，另存为会自动登记到 `models.json`，侧栏立刻能选到。侧栏窄，模型库会自动收成抽屉；想要大窗口就点「整页 ↗」。

0.2.0 加了一个**实验性**的「2D」：把 [RuiC-2D](https://github.com/HRuiCcc/RuiC-2D) 导出的角色包解压到 `<root>/avatars/<id>/`（`rig.json` + `built/`），并在插件配置里写 `twoD: true`，模式栏才会出现「2D」——会呼吸、眨眼、看鼠标、点一下有反应、跟着会话状态换表情。默认关闭，主线仍是 3D 和制作台；插件不附带角色素材，播放也不需要 Python。

安装后用 `models.json` 指到你的模型目录（插件不附带任何模型），重启 DSH 生效。参数和常见问题见上面的英文部分，或 `docs/DETAIL.md`、`docs/PMX-STUDIO.md`。

## License

MIT for this plugin's own code. Bundled third-party assets keep their own licenses.
