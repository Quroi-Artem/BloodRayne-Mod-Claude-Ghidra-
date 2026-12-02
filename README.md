# BloodRayne Terminal Cut — Remaster Kit

An engine-side graphics and animation upgrade for **BloodRayne: Terminal Cut** (Steam/GOG, 2020), plus the
toolkit used to rebuild the game's textures, models, levels and lighting. Everything runs inside the original
Infernal engine — no ReShade, no engine swap.

> This repository contains **code and documentation only**. No game files, textures or models are included
> (they are copyrighted). You need your own copy of the game; the tools rebuild everything from it.

## What it does

**`enhance.asi` — in-engine plugin** (Direct3D 9 hooks + patches of `rayne1.exe`):

| Feature | Notes | Hotkey / setting |
|---|---|---|
| 120 fps gameplay, 60 fps cutscenes | engine frame limiter patched | `[timing]` |
| Ambient occlusion | from the depth buffer (INTZ), before the HUD | **F11**, `[ao]` |
| HDR look | bloom, highlight roll-off, filmic contrast | **F10**, `[hdr]` |
| Blood rage vision | red world, heartbeat vignette (rebuilt from the old ReShade effect) | `[hdr] bloodRage` |
| Camera motion blur | subtle, depth-reprojected, keeps Rayne sharp | **F8**, `[motionblur]` |
| Anti-aliasing (FXAA) | before the HUD, text stays sharp | **F4**, `[aa]` |
| Soft character shadows | PCF edges + strength (engine draws them at ~10%), stable light choice (no flicker) | `[world] shadowStrength`, `[lights] stableChoice` |
| Prop reflections | gloss/Fresnel-weighted night-sky environment on bump-mapped props | `[world] reflections` |
| Rippled water reflections, 2048 reflection texture | | `[world] water`, `[enhance] waterScale` |
| Soft fog / light-shaft sheets | fade where they meet geometry and near the camera | `[world] softFog` |
| Wind on plants, micro relief on world surfaces | | `[world] wind`, `detail` |
| Rayne's face | blinking, eye glances, blood-rage expression, breathing (BR2 model port) | `[face]` |
| Smooth animation transitions | inertialization of pose jumps, all characters | **F6**, `[animation]` |
| Enemy life | breathing + idle head movement for humanoid enemies | `[enemies]` |
| Nearest dynamic lights | when more than the engine's 10 lights are visible | `[lights] nearest` |
| Texture memory | managed textures stored DXT5 in memory (the game is 32-bit) | `[memory] compressTextures` |
| Diagnostics | **F5** snapshots (each effect off + shadow map), **F7** draw log, **F9** plugin shaders off | — |

All settings live in `plugins\enhance.ini`, created with defaults on first run; every feature can be switched off.

**Toolkit (Node.js, no dependencies):** POD archive read/write, TEX/BFM/SKB/SMB/BST format readers/writers,
texture rebuild and packing (`build.js`), lightmap ray-traced AO + bounce (`lm_bake.js`), character AO bake
(`ao_bake.js`), world bump/gloss generation (`world_normals.js`, `world_gloss.js`), lamp/fire lighting in missions
(`world_lights.js`), BloodRayne 2 → 1 Rayne model port (`br2_to_br1.js`), colour grading (`rayne_grade.js`), glTF
bridge for Blender (`gltf.js`), prop/level smoothing and more. Format notes are at the top of each script.

## Requirements

- BloodRayne: Terminal Cut (Steam or GOG)
- An ASI loader, e.g. [Ultimate ASI Loader](https://github.com/ThirteenAG/Ultimate-ASI-Loader) as `dinput8.dll`
  in the game folder (the game imports `DINPUT8.dll`)
- To build: Visual Studio 2022 (Build Tools are enough) with the C++ x86 tools, Windows 10/11 SDK (`fxc.exe`)
- For the toolkit: Node.js 18+

Set `BR_GAME` if the game is not in the default Steam folder:
`set BR_GAME=D:\Games\BloodRayne Terminal Cut`

## Build and install the plugin

```bat
enhance\build.bat                      :: -> enhance\enhance.asi  (MinHook is bundled in deps\minhook)
enhance\shaders\build_shaders.bat      :: -> enhance\shaders\*.cso (edit the fxc path at the top if your SDK differs)
```
Copy into the game folder:
```
<game>\plugins\enhance.asi
<game>\plugins\shaders\*.cso
```
Start the game; `plugins\enhance.log` shows what was installed. `freecam\` builds a free-camera plugin the same way.

## Texture / model pipeline (optional)

1. Extract: `node brtool.js dumptex <game>\PCART.POD work\orig` and `... PCART2.POD work\orig2`
2. Put improved PNGs in `work\hd\ART\` with the same names (any power-of-two size up to 2048, same aspect ratio).
3. Build + install: `node build.js --truecolor --fullmips --world-max 1024 --bump-max 512 --gloss-max 512`
   → `REMASTER*.POD` in the game folder, registered in `PCPOD.INI` (stock backup `PCPOD.INI.orig`).
   The size caps matter: the engine keeps every texture of a level in RAM and the game is a 32-bit program.
4. Extra files (models, levels, missions) go in `work\pod_extra\...` and are packed by the same command;
   `--reuse-tex` repacks without re-converting textures.

## Engine notes (rayne1.exe, Terminal Cut 2.0.1.0)

| What | Where |
|---|---|
| Frame limiter (picks 60 / 30) | `0x4713E6` (16 bytes) |
| Per-character update (lip sync etc.) | `0x430820`; skeleton instance = character + `0x348`, pose `[inst+0x70]` (10 floats/bone: quat wxyz, scale, translation), bone count `[inst+0x1CC]`, mark-all-changed `0x527B30(inst,-1)`, set bone `0x5284C0` |
| Dynamic lights | `addLight 0x51A050`, 10 slots × `0x2E0` at `0x1F63520`, count `0x1F634FC`; per-character light list `0x516A40` → 16-byte entries at `0x1F62300` (score at +4), count `0x1F634F8` |
| "Dynamic shadows" option | `gameRenderShadows`, int at `0x1F634EC` |
| Character shadow maps | 256×256 render textures; silhouette drawn at ~26/255 and projected (vs `807C8B5E`/`1905C67A`, ps `DCF4E36B`) |
| Texture loading | `STextureEntry::loadOptimized` ~`0x5569F0` keeps the raw texture in RAM; upload via `[0x1FB5164]` = `0x403400` (CopyRects) |
| Release assert | `0x401060` / `0x401080` (int3 if a released D3D object still has references) |

## Credits

- [MinHook](https://github.com/TsudaKageyu/minhook) by Tsuda Kageyu — BSD 2-Clause, bundled in `deps/minhook`
- BloodRayne © its respective owners. This is an unofficial fan project, not affiliated with the rights holders.
