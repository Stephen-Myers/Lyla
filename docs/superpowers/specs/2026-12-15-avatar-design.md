# Phase 6: LYLA as a 3D character

Written 2026-12-15. Builds Phase 6 of `docs/COMPANION_PLAN.md` (Part 3, "Avatar"; Part 5, roadmap row 6). Settles decision 3: a VRM 3D character.

## Intent

She should feel like someone sitting on the second monitor, not a status light. The user is making an original LYLA in VRoid Studio. This phase builds everything around that model so it drops in when it's ready: loading it, framing it, keeping it alive when idle, moving the mouth with her voice, changing her face, and staying cheap to leave on all day.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **VRM 3D** (`three` + `@pixiv/three-vrm`) | Open format, VRoid Studio is free, lip sync and expressions are built into the format. Adds three.js (a few hundred KB, loaded only when used). | **Picked by the user.** |
| Live2D 2D | Looks great, but needs drawn layered art rigged in Cubism Editor, and the Cubism SDK has its own licence. | Most work on the user's side. |
| Livelier orb | Mouth and eyes on the CSS orb follow voice and tags. No art needed. | Too small for a companion; the orb stays as the fallback. |

## Goals

- **Choosing the model.** Settings → Companion gets **Avatar: Orb / 3D character** and **Choose .vrm file…**. The file is copied to `%APPDATA%/lyla/avatar/avatar.vrm`, so moving or deleting the original doesn't break her. Picking a file switches the setting to 3D character. With no file, she is the orb, and Settings says no model is chosen. A refused file gets its reason in Settings. A model that passes the check but fails to draw falls back to the orb, and hovering over the orb shows why.
- **Where she shows.** Head and shoulders, in the overlay and in the main window's Presence panel, wherever the orb is now. Drag and click on the overlay work as they do on the orb. In 3D mode the overlay grows from 340×260 to 360×480. Resizing keeps the bottom-right corner where it was, because the overlay's content is anchored there.
- **Idle life.** Random blinks every 2–6 s, a slow breathing motion in the chest and spine, a slight head sway, and arms lowered out of the T-pose VRoid models load in.
- **Lip sync.** Her mouth (the VRM `aa` expression) follows how loud her voice is, smoothed, and only while her state is `speaking`.
- **Expressions.**
  - From her state: listening looks attentive (head tilted slightly); thinking glances aside.
  - From ElevenLabs v4 audio tags in the sentence being spoken, held for that sentence and eased out after it:

    | Tags | VRM expression |
    |---|---|
    | laughs, laughing, giggles, chuckles, excited, happy, cheerful, playful | `happy` |
    | sighs, sad, crying, sorrowful | `sad` |
    | angry, annoyed, frustrated | `angry` |
    | gasps, surprised, shocked, amazed | `surprised` |
    | whispers, calm, gentle, softly | `relaxed` |

    Any other tag leaves her face as it is.
- **Low power.** 30 fps while she is speaking, listening or thinking, 10 fps when idle, and nothing while the window is hidden or minimized. The orb is the zero-cost option.

## How it works

- **Lip-sync data crosses windows.** Her voice plays only in the main window (`useVoicePlayback`), which is often minimized when the overlay is in use, and a hidden window gets no animation frames. So the main window does not measure loudness live. When a clip arrives, it decodes it (`decodeAudioData`, which works while hidden) into a list of loudness levels, one per 33 ms. When the clip starts playing, it sends `{ levels, frameMs, mood }` once: to its own avatar directly, and through the main process to the overlay. Each avatar plays the levels against its own clock. A clip is one sentence, so drift is negligible. Barge-in needs nothing extra, because the mouth only moves while the state is `speaking`.
- **Loading the file.** The main process validates the file on pick: it must start with the binary glTF magic (`glTF`) and be under 200 MB. Then it copies the file and tells both windows the avatar changed. The renderer asks for the bytes over IPC and parses them with `GLTFLoader` and `VRMLoaderPlugin`. There is no file URL and no custom protocol. VRM 0.x models are turned to face the camera with `VRMUtils.rotateVRM0`.
- **Framing.** The camera is placed from the model's head bone, so any height of model fits without per-model numbers.
- **Code splitting.** The 3D avatar component is loaded with a dynamic `import()`, so someone on the orb never loads three.js.
- **CSP.** `GLTFLoader` reads embedded textures through `blob:` URLs, so `img-src` and `connect-src` in `index.html` gain `blob:`.
- **Config.** `companion.avatar: 'orb' | 'vrm'`, default `'orb'`.
- **Tests.** The pure rules get unit tests: tag → mood, samples → loudness levels, level at a time, frame interval by state and visibility, the glTF check, and overlay size and anchoring. Rendering is checked by hand in the app with a real model.

## Non-goals

- Walking around the desktop, full-body framing, or gesture animations (`.vrma` clips).
- Eyes that follow the cursor.
- Visemes (mouth shapes per sound); loudness only.
- Expressions for voices other than ElevenLabs v4, which don't write tags. Those voices get state-based faces only.
- Shipping a model with LYLA.
- Per-pixel hit testing: the whole character rectangle catches the mouse. `shortcut: rectangle hit area, test the canvas alpha if clicks on empty corners bother anyone`.

## Anti-goals

- She must never block the app: a broken or huge model falls back to the orb and logs why, instead of crashing or freezing the window.
- No extra cost while idle beyond 10 fps. Nothing at all while hidden.

## Left to the builder

- Exact breathing and sway amplitudes, blink timing, smoothing constants, and camera offsets: tune by eye with the real model.
- The arm-lowering angle: start at about 70°, then tune.
- How the main window's Presence panel fits the canvas (about 180×240).
