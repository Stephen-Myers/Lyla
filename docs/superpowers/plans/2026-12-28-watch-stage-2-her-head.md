# Watch Stage 2: Her Head Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lyla's head replaces the orb on the watch: she sways, breathes and blinks, looks different while listening, thinking and speaking, shows five moods, and moves her mouth with the sound being played.

**Architecture:** A PC command renders a `.vrm` with three-vrm inside Electron and writes one image pack. The pack goes into the watch's `head` flash area over USB. On the watch, plain C++ logic picks which pictures to show; a task on core 0 unpacks them into PSRAM; LVGL draws them with the text on top.

**Tech Stack:** Electron, three, @pixiv/three-vrm and esbuild (all already installed), Vitest, Arduino C++17, ESP32 package 3.3.11, LVGL 9.3.0, the chip's ROM inflate (`miniz.h`, `tinfl_decompress`), esptool from the ESP32 package.

**Spec:** `docs/superpowers/specs/2026-12-27-lyla-watch-design.md`

## Global Constraints

- Work in `C:/Users/tacos/Projects/Lyla` on branch `watch-stage-2`. Paths are relative to it. Do not push.
- No new downloads or npm packages. If one turns out to be needed, stop and ask.
- Never commit a `.vrm`, an image pack, or a picture of a model. Packs go to `watch/.build/`.
- Screen 410 x 502. Head and shoulders framing. Aim for 15 frames a second or better.
- Pictures are RGB565, little-endian, raw deflate.
- The pack must fit the `head` partition minus its last 4096 bytes, which `flashcheck` writes: at most 0x15EF000 bytes.
- With no valid pack, the watch shows the orb exactly as in stage 1.
- Files under `watch/lyla_watch/src/core/` must not include Arduino, LVGL or ESP headers.
- Stage 1 behaviour stays: 15 s screen timeout, sleep, alarms, tap-and-talk echo, serial commands.
- No Wi-Fi, secrets or always-on microphone. Never burn eFuses.
- Every hardware step is done on the real watch. If it can't be run, report it as not verified.

## Measured on the stand-in, 2026-12-28

| Thing | Size |
|---|---|
| Whole picture, 410 x 502 | 27.6 KB (JPEG at 85: 23 KB) |
| Area a blink changes | 152 x 63 |
| Area a mouth shape changes | 41 x 30 |
| Area a mood changes | 152 x 146 |

Not measured: how fast the watch unpacks and draws them. Task 1 does that.

## Review Focus

1. The pack is missing, half-written (cable pulled mid-copy) or from another version: show the orb, never garbage or a restart loop. (Tasks 2, 5)
2. A model without some expressions, or not a VRM at all: the PC command names what is missing and writes no pack. (Task 3)
3. The user taps while she is still moving into another pose: she goes to the newest pose without jumping. (Task 4)
4. The screen sleeps or an alarm rings mid-animation: she carries on from a sensible picture, and drawing never delays the alarm or the sound. (Tasks 4, 5)
5. Very quiet or very loud speech: the mouth still opens and closes, rather than staying shut or stuck open. (Task 6)

## Pictures in the pack

| Set | Pictures |
|---|---|
| Idle, listening and thinking loops | 60 each (4 s at 15 a second), all sharing the same sway, so picture N of one matches picture N of another |
| Moving between idle and listening, idle and thinking | from idle pictures 0, 15, 30 and 45: 5 steps each; played backwards to return |
| Eyes: open, half, closed | for every picture above; in idle, also for each mood |
| Mouth: shut, small, medium, wide | for every idle picture, for each mood |

Moods in order: neutral, happy, sad, angry, surprised, relaxed. Speaking uses the idle loop. Expected total: about 12 MB of 23 MB.

## Files

| File | Responsibility |
|---|---|
| `shared/watchHead.ts` | Picture list, poses per picture, pack writer; no DOM |
| `scripts/watch-head/render.mjs` | The `watch:head` command: bundle, start Electron, write, copy to the watch |
| `scripts/watch-head/main.cjs`, `page.ts` | Load the model, draw every picture, find the eye and mouth areas |
| `tests/watchHead.test.ts` | Tests for the above |
| `watch/lyla_watch/src/core/head_pack.{h,cpp}` | Reads and checks the pack's tables |
| `watch/lyla_watch/src/core/head_player.{h,cpp}` | Chooses pictures from time, pose, mood and mouth |
| `watch/lyla_watch/src/core/mouth.{h,cpp}` | Loudness to mouth shape |
| `watch/lyla_watch/src/board/head_store.{h,cpp}` | Reads flash, inflates into PSRAM |
| `watch/lyla_watch/src/ui/head_view.{h,cpp}` | Background task and LVGL image |

---

### Task 1: Speed test (throwaway)

**Files:** Create under `watch/.build/speed/` only (git-ignored). Nothing from this task is kept except its numbers.

**Interfaces:** Produces the choice of picture encoding for Task 2, recorded in the ledger.

- [ ] **Step 1: Make test data.** Six stand-in pictures, encoded three ways: RGB565 deflate; 256-colour palette deflate; RGB565 in LZ4 block format. Write them to the `head` partition with esptool at 0xA10000.
- [ ] **Step 2: Write a sketch** that, for each encoding, plays 100 pictures full-screen through LVGL with the stage 1 labels on top. Read and unpack on core 0; draw on core 1. Print `ok speed <encoding> read=<ms> unpack=<ms> draw=<ms> fps=<n>`.
- [ ] **Step 3: Run it on the watch.** Expected: at least one encoding at 15 fps or more.
- [ ] **Step 4: Choose.** Take the first of these that reaches 15: RGB565 deflate, palette deflate, LZ4. If none does, redraw only the area that changed and measure again. If still short, stop and show the user the measured choices (smaller head, or fewer pictures a second).
- [ ] **Step 5: Put the stage 1 program back** with `npm run watch:flash -- --port COM3` and check `status` answers.

If the choice isn't RGB565 deflate, record a ruling and read "deflate" below as the chosen encoding.

---

### Task 2: The pack, written on the PC and read on the watch

**Files:**
- Create: `shared/watchHead.ts`, `tests/watchHead.test.ts`, `watch/lyla_watch/src/core/head_pack.{h,cpp}`, `watch/tests/head_pack_test.cpp`, `watch/tests/fixtures/tiny.lyh`

**Interfaces:**
- Produces, TypeScript:
```ts
export interface Picture { x: number; y: number; w: number; h: number; pixels: Uint16Array }
export interface Body { base: Picture; eyes: Picture[]; mouths: Picture[] } // eyes: mood*3+lid; mouths: mood*4+shape
export function writePack(size: { w: number; h: number }, bodies: Body[]): Uint8Array;
export const MAX_PACK_BYTES = 0x15ef000;
```
- Produces, C++:
```cpp
struct PictureRef { uint32_t offset, size; uint16_t x, y, w, h; };
class HeadPack {
 public:
  // `header` is the pack's first kHeaderBytes. False if it isn't a pack this program can play.
  bool open(const uint8_t* header, size_t partitionBytes);
  uint32_t tableBytes() const;
  bool readTable(const uint8_t* table, size_t bytes);  // checks the CRC and every range
  int bodies() const;
  const PictureRef* base(int body) const;
  const PictureRef* eyes(int body, int mood, int lid) const;    // neutral if that mood isn't stored
  const PictureRef* mouth(int body, int mood, int shape) const; // nullptr if none is stored
};
```

**Layout,** all little-endian: 32-byte header: `LYH1`, u16 version = 1, u16 width, u16 height, u16 body count, u32 table bytes, u32 total bytes, u32 CRC-32 of the table, 8 zero bytes. Table: per body, u8 eye count, u8 mouth count, u16 zero, then its picture refs (base, eyes, mouths; 16 bytes each, offsets from the start of the pack). Then the pictures. The `total bytes` value repeats as the pack's last 4 bytes, so a half-written pack is recognised.

- [ ] **Step 1: Write the failing PC tests:** `writes_header_and_total_at_end`; `inflated_picture_equals_input`; `identical_pictures_are_stored_once`; `rejects_a_pack_over_the_limit` (throws `The head needs <n> MB; the watch has room for 23 MB`).
- [ ] **Step 2: Run** `npx vitest run tests/watchHead.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `writePack`,** and have a test write `tiny.lyh`: 8 x 6, two bodies, the first with 18 eyes and 24 mouths, the second with 3 eyes and no mouths.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Write the failing watch test** `head_pack_test.cpp`, reading the fixture: opens it; `base(1)` is 8 x 6; `eyes(1, 3, 2)` equals `eyes(1, 0, 2)`; `mouth(1, 0, 0)` is null; a body of 2 or -1 gives null. Each of these is refused: wrong magic, version 2, total larger than the partition, one table byte changed, a picture reaching past the total, a picture outside the width and height.
- [ ] **Step 6: Run** `npm run watch:test`. Expected: FAIL.
- [ ] **Step 7: Implement `HeadPack`.** No allocation larger than the table.
- [ ] **Step 8: Run both suites.** Expected: PASS.
- [ ] **Step 9: Commit** `Watch: image pack format`.

---

### Task 3: Rendering her on the PC

**Files:**
- Create: `scripts/watch-head/{render.mjs,main.cjs,page.ts}`
- Modify: `shared/watchHead.ts`, `tests/watchHead.test.ts`, `package.json`

**Interfaces:**
- Consumes: `writePack`, `Body`, `Picture`.
- Produces:
```ts
export type HeadClip = 'idle' | 'listening' | 'thinking';
export interface HeadPose { yaw: number; roll: number; breath: number; gazeX: number; gazeY: number }
export const LOOP = 60, STEPS = 5, ENTRIES = [0, 15, 30, 45];
export function bodyList(): { pose: HeadPose; moods: boolean }[]; // 220 entries, in pack order
```
Pack order: idle 0-59, listening 60-119, thinking 120-179, to listening 180-199, to thinking 200-219 (entry by entry, step by step).

- [ ] **Step 1: Write the failing tests:** `has_220_bodies`; `loops_close` (picture 59 to 0 moves no more than twice the largest step inside the loop); `poses_share_the_sway` (listening N minus idle N is the same for every N); `steps_start_and_end_next_to_their_loops`. Poses follow the desktop: listening adds 0.08 roll, thinking adds 0.15 yaw and looks aside, breath lasts 4 s.
- [ ] **Step 2: Run, see FAIL, implement `bodyList`, run, see PASS.**
- [ ] **Step 3: Write `page.ts`.** Load the model as `VrmAvatar.tsx` does. Head and shoulders camera, black background, light at about 60% of the desktop's, hair physics settled and then held still. Darken the top 110 and bottom 130 rows into the pictures so text stays readable. For each body, draw neutral, then each lid and mouth shape, and keep only the area that changed. Eyes and mouth are split at the row between them where the fewest pixels change.
- [ ] **Step 4: Check the layers.** On every tenth body and all moods, compare base + eyes + mouth with a direct drawing. More than 0.5% of pixels different: stop with the body and mood named.
- [ ] **Step 5: Write `render.mjs`** as `npm run watch:head -- --model <file> [--zoom 100] [--up 0] [--port COM3]`. It writes `watch/.build/head.lyh` and `head-preview.png` (idle, listening, thinking, five moods), prints size and time, and with `--port` copies the pack to 0xA10000 using the ESP32 package's esptool. Errors: `That file isn't a VRM model`; `This model has no "<name>" expression` for a missing `aa` or `blink`. A missing mood is a warning, and uses the neutral face.
- [ ] **Step 6: Run it on the stand-in** at `C:/Users/tacos/Projects/Lyla Mobile/models/stand-in.vrm`. Expected: exit 0, under 23 MB, layers check passes. Also run it on `package.json`. Expected: the first error, exit 1, no pack left behind.
- [ ] **Step 7: Show the user `head-preview.png`** and carry on; adjust light or framing if they ask.
- [ ] **Step 8: Run** `npm run typecheck` and the desktop tests. Expected: PASS. **Commit** `Watch: render her head on the PC`.

---

### Task 4: Choosing pictures

**Files:** Create `watch/lyla_watch/src/core/head_player.{h,cpp}`, `watch/tests/head_player_test.cpp`

**Interfaces:**
```cpp
enum class HeadPose { Idle, Listening, Thinking };
enum class HeadMood { Neutral, Happy, Sad, Angry, Surprised, Relaxed };
struct HeadFrame { int body, mood, lid, mouth; };
class HeadPlayer {
 public:
  explicit HeadPlayer(uint32_t seed);
  void pose(HeadPose target);
  void mood(HeadMood target);
  HeadFrame at(uint32_t now, int mouthShape);  // call as often as you like; a picture lasts 1000/15 ms
};
```

- [ ] **Step 1: Write the failing tests:**

| Test | Checks |
|---|---|
| `idle_loops` | Bodies 0 to 59, then 0; one step at a time |
| `slow_drawing_skips_not_slows` | A 300 ms gap moves on 4 or 5 pictures |
| `long_gap_resumes` | A 10-minute gap returns a valid picture at once, with no catching up |
| `pose_starts_at_an_entry` | From idle 7, asked to listen: idle to 15, five steps, listening 20 |
| `newest_pose_wins` | Asked to listen then think during the steps: returns through idle, ends in thinking, never jumps |
| `blinks` | Half, closed, half; 2 to 6 s apart; never twice the same gap in a row |
| `mood_changes_when_eyes_close` | A new mood appears on a closed-eye picture, within 0.3 s of being asked |
| `mouth_only_in_idle` | Mouth shape is 0 in listening and thinking |
| `clock_wraps` | All of the above across the 49-day wrap |

- [ ] **Step 2: Run** `npm run watch:test`. Expected: FAIL. **Step 3: Implement. Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `Watch: choose her pictures`.

---

### Task 5: Her head on the watch

**Files:**
- Create: `src/board/head_store.{h,cpp}`, `src/ui/head_view.{h,cpp}` (under `watch/lyla_watch/`)
- Modify: `src/ui/home_screen.{h,cpp}`, `lyla_watch.ino`

**Interfaces:**
```cpp
bool headStoreBegin(HeadPack& pack);                    // false: no usable pack
bool headDraw(const PictureRef& ref, uint16_t* screen); // inflates into a 410 x 502 buffer
bool headViewBegin(lv_obj_t* parent, void (*onTap)());  // false: use the orb
void headViewSet(HeadPose pose, HeadMood mood);
void headViewMouth(int shape);
void headViewRun(bool screenOn);                        // main loop: shows the newest finished picture
```

- [ ] **Step 1: Implement `head_store`.** Read with `esp_partition_read`; inflate with the ROM's `tinfl_decompress`; refuse output that isn't exactly `w * h * 2` bytes.
- [ ] **Step 2: Implement `head_view`.** Two PSRAM buffers; the task on core 0 fills the hidden one at lower priority than sound, the main loop swaps and marks only the changed area. The task pauses while the screen is off. If a picture fails to unpack, keep the last one and report `err head` once.
- [ ] **Step 3: Join it to the home screen.** Head behind the labels; tapping her does what tapping the orb did. Recording shows listening; playing uses idle with the mouth; the orb remains when `headViewBegin` is false.
- [ ] **Step 4: Add serial commands:** `head` prints `ok head bodies=<n> fps=<n> slowest=<ms>` or `ok head none`; `pose <idle|listening|thinking>`; `mood <name>`.
- [ ] **Step 5: Build, install, copy the pack, and check on the watch:**

| Check | Expected |
|---|---|
| `head` after 10 s | 220 bodies, 15 fps or more |
| `pose` and `mood`, each value | `ok`; the user sees the right look with no jump |
| Pack area erased | `ok head none`, orb shown, echo works |
| Pack cut off halfway | The same |
| Alarm, `record`, `tone` while she moves | As in stage 1; no gaps in the sound |
| Ten `sleep-usb` cycles | She returns each time; time stays right |

- [ ] **Step 6: Run both test suites. Commit** `Watch: her head on the screen`.

---

### Task 6: Her mouth, and finishing

**Files:**
- Create: `src/core/mouth.{h,cpp}`, `watch/tests/mouth_test.cpp`
- Modify: `src/board/audio.{h,cpp}`, `lyla_watch.ino`, `watch/README.md`

**Interfaces:**
```cpp
class Mouth { public: int shape(float loudness, uint32_t now); void reset(); };  // 0 shut to 3 wide
float audioLevel();  // loudness of the 20 ms block now playing; 0 when not playing
```

- [ ] **Step 1: Write the failing tests:** `silence_is_shut`; `quiet_and_loud_speech_both_move` (the same speech pattern at 0.007 and at 0.3 uses all four shapes); `background_noise_stays_shut` (steady 0.0005); `no_flicker` (a level hovering on a boundary changes shape at most 5 times a second); `ends_shut`.
- [ ] **Step 2: Run, see FAIL, implement** (compare with a slowly falling recent peak, with a floor of 0.002), **run, see PASS.**
- [ ] **Step 3: Connect it:** `headViewMouth(mouth.shape(audioLevel(), now))` while playing; shut otherwise.
- [ ] **Step 4: Check with the user:** tap, talk, and her mouth moves with the playback and stops with it; the text is readable over her; she looks right in all moods; she returns after sleep.
- [ ] **Step 5: Repeat the one-hour sleep test** if anything here runs during sleep. Expected: a voltage drop close to stage 1's 19 mV in 50 minutes.
- [ ] **Step 6: Update `watch/README.md`:** the `watch:head` command, swapping in your own model, the new serial commands, and a stage 2 checklist with results.
- [ ] **Step 7: Run both test suites and the firmware build. Commit** `Watch: her mouth follows the sound`.
