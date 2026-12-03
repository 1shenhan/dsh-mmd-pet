# Third-party notices

This package vendors a few third-party runtime files so the viewer works offline.
They keep their original licenses; the MIT license in `LICENSE` covers only the
plugin code written for this project.

## three.js — `stage/lib/three.module.js`, `stage/lib/loaders/*`, `stage/lib/shaders/*`, `stage/lib/animation/*`, `stage/lib/libs/*`

- Version: r170 (`three@0.170.0`)
- License: MIT — <https://github.com/mrdoob/three.js/blob/dev/LICENSE>
- Files taken from `examples/jsm/`: `MMDLoader`, `TGALoader`, `MMDToonShader`,
  `mmdparser.module.js`, `MMDAnimationHelper`, `MMDPhysics`, `CCDIKSolver`.

## ammo.js — `stage/lib/ammo.wasm.js`, `stage/lib/ammo.wasm.wasm`

- Bullet physics compiled to WebAssembly (Emscripten build)
- License: zlib — <https://github.com/kripken/ammo.js/blob/main/LICENSE.txt>
- Loaded lazily, only when a motion with physics is played.

## WAVEFILE — `examples/motions/wavefile_v2.vmd`

- Dance motion data for MikuMikuDance, by **hino**
- Original distribution video: <https://www.nicovideo.jp/watch/sm13147122>
  (motion distribution video: `sm13147122`); trace source: かんな＠むーみん
  (`sm12016176`); original song: ラマーズP (`sm11938255`)
- Terms (from the author's readme): modification and redistribution are free;
  commercial use requires contacting the author. The original readme is kept
  next to the file as `wavefile_license.txt`.
- It is included as a **sample motion only**. Remove it if you do not need it.

## Models

No models or textures are included. MMD models are the work of their authors and
are usually distributed under terms that forbid redistribution — download or
build your own and point `models.json` at them.

## Studio (0.1.0) — `pmx/`, `studio/`

- Original MIT code written for this package: the lossless PMX reader/writer,
  the edit layer, the scene builder and the studio page.
- At runtime the studio uses the **vendored** three.js `MMDLoader`'s material
  builder to get identical MMD toon materials; no three.js source was copied
  into `pmx/`.
- `tools/test-pmx-core.mjs` uses the vendored three.js `mmd-parser` as an
  independent parser when cross-checking written files.

## Design reference (no code taken)

- **[VRMify](https://github.com/JiGuang283/VRMify)** by JiGuang283 — GPL-3.0.
  A pure-Python PMX/MMD → VRM converter. Reading it shaped three parts of this
  plugin: morph / bone name normalisation, per-panel expression recipes, and the
  PMX-rigid-body → spring-chain conversion (chain extraction, thinning,
  colliders, resting-clearance handling). Our JavaScript implementation shares
  the ideas, not the source: the GPL-3.0 code was not copied or translated, so
  this package stays MIT. See `docs/VRMIFY-NOTES.md` for what was learned and
  what was deliberately left out.

- **dsh-mmd-mode** (community DSH preset, no license file) — the idea of pairing
  a Blender/MMD workflow prompt with a per-call approval gate in this harness.
  The prompt text and the gate in `mode.js` were written for this package; no
  source, prompt text or asset from that project is included.
