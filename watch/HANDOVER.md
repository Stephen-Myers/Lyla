# Handover: Lyla on the watch

Written 2026-12-28 on the laptop and updated 2026-12-29 after building stage 3 there, for a new Claude session on the user's PC. That session has none of the earlier conversation, so everything it needs is here or linked from here. Update or delete this file once it is out of date.

## Start here

1. Read this file, the [design](../docs/superpowers/specs/2026-12-27-lyla-watch-design.md) (approved), and the [stage 3 plan](../docs/superpowers/plans/2026-12-28-watch-stage-3-talking-through-the-pc.md).
2. Set up the PC (below) and check that everything passes **before** changing anything.
3. Put her real model on the watch. It has only had a stand-in so far.
4. Set the watch up again from Lyla's Settings → Watch on this PC. It knows one PC at a time, and until then it still looks for the laptop.
5. Go through whatever is still unticked under "Stage 3 checks" in [README.md](README.md).
6. Then write the full plan for stage 4 from its outline.

## Where things stand

| Stage | State |
|---|---|
| 1. Screen, touch, sound, clock, battery, sleep | Done, tested on the watch, merged to `main` |
| 2. Her head | Done, tested on the watch with a stand-in model, merged to `main` |
| 12-hour time on the watch | Done, on the watch, easy to read |
| 3. Talking through the PC | Done, merged to `main` on the laptop on 2026-12-29. Built from [its plan](../docs/superpowers/plans/2026-12-28-watch-stage-3-talking-through-the-pc.md), whose three decisions the user approved. Tested by the user with the real Lyla on the laptop; only an unbroken hour asleep was skipped |
| 4. Apps | [Outline](../docs/superpowers/plans/2026-12-28-watch-stage-4-apps-outline.md) |
| 5. Away mode | [Outline](../docs/superpowers/plans/2026-12-28-watch-stage-5-away-mode-outline.md) |

At the last full check: 559 desktop tests and 17 watch test programs passed, types were clean, the program used 27 % of its space, and she ran at 12 to 13 pictures a second while talking.

## Setting up the PC

You need: Git, **Node 24**, the **Arduino IDE** (only for the `arduino-cli` inside it), [`uv`](https://docs.astral.sh/uv/) for the watch's tests, and several GB of disk. Ask the user before installing any that are missing. If `arduino-cli` is somewhere else, set `ARDUINO_CLI` to its full path.

From the repository folder:

```powershell
git fetch origin
```
```powershell
git switch main
```
```powershell
git pull
```
```powershell
npm ci
```
```powershell
npm test
```
```powershell
npm run watch:setup
```
```powershell
npm run watch:test
```
```powershell
npm run watch:build
```

- Look at `git status` first: the PC may hold work of its own. Never throw any away.
- If Lyla is running from this folder, close her before `npm ci`.
- `watch:setup` downloads a few GB, once. The first build takes about ten minutes.
- With an older Node, about 67 tests fail because its SQLite lacks a search feature. That is not a fault in the code. Electron's own Node works too, in Git Bash:
  `ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe node_modules/vitest/vitest.mjs run --pool=forks`

**Find the watch.** It was COM3 on the laptop and will probably differ here. Plug it in with the screen on, then:

```powershell
Get-CimInstance Win32_PnPEntity | Where-Object DeviceID -like '*VID_303A*' | Select-Object Name, DeviceID
```

Use that port in place of COM3 from here on. It already runs the stage 3 program. Check with:

```powershell
./watch/tools/serial.ps1 -Port COM3 -Send "status" -WaitFor "^(ok|err)"
```

**Her real model.** It should be on this PC, where the desktop app keeps it:

```powershell
npm run watch:head -- --model "$env:APPDATA\lyla\avatar\avatar.vrm"
```

Look at `watch/.build/head-preview.png` with the user, adjust with `--zoom` and `--up`, then run it again with `--port COM3` to copy it (about three minutes). It needs working `blink` and `aa` expressions, and says so if they are missing. The three stage 2 checks about how she looks are worth repeating with it.

**Keys.** The user's API keys are in Lyla on this PC. The watch needs speech-to-text and ElevenLabs set up there; Settings → Watch says what is missing. Never print them.

## How the user likes to work

- Plain, short language. Say what they will see and do, not how the code works. Use they/them.
- They choose from a few clear options, with a recommendation first.
- For stages 1 and 2 they picked: one session does all the tasks, then one independent review at the end. Assume the same for stage 3 but confirm it.
- They do the checks that need hands, eyes or ears on the watch. Give them a short list, and never tick a box they haven't confirmed.
- Merging and uploading each need their yes, every time. So does any download, new package, plugin or skill.
- Their own rules for plugins and skills: scan with SkillSpector before installing anything from others; review scripts, hooks, permissions and MCP servers separately; report vulnerabilities, risk scores and what the scan covered; don't run untrusted code while inspecting; get their approval before installing.

## Lines not to cross

- Never burn the chip's eFuses or turn on flash encryption: both are permanent.
- Don't change battery charging beyond Waveshare's own setting, `setChargeTargetVoltage(3)`.
- No always-on microphone.
- API keys and Wi-Fi passwords are typed by the user only: never in chat, never by Claude, never in git, logs or a command line.
- Never commit a `.vrm`, an image pack or a picture of a model. `tests/`, commit messages and documents count too.
- Never claim a hardware check passed without having run it.

## Things that cost time to learn

- **RTS resets the chip** into its installer mode. Open the port with DTR on and RTS off, as `tools/serial.ps1` does. To restart the watch cleanly, use esptool with `--after hard-reset chip-id`.
- On battery the watch sleeps and its port disappears. Wake it with the button first. On USB it stays awake.
- Drawing speed came from: `-O2` for the whole build (set through `compiler.optimization_flags`; `extra_flags` is overridden), the C library's memory copy in LVGL, letting LVGL swap the colour bytes, redrawing only changed strips, and no black background under her. Undoing any of these drops her below 15 pictures a second.
- Core 0 runs sound (priority 5), the button (4) and her head (2). Core 1 runs the main loop and drawing. Anything slow in the main loop shows as a stutter.
- `watch:setup` changes Waveshare's `lv_conf.h` and deletes unused library files on purpose. The changes are in `tools/setup.mjs`.
- Searching inside `watch/.arduino` or the libraries is very slow. Search one folder at a time.
- The battery percentage jumps between USB and battery. Go by the voltage.
- Lyla keeps the time zone she started with. After changing it in Windows, restart her before setting up the watch, or the watch gets the old one.
- `link` shows why the watch can't join the Wi-Fi. 210 means the password was left empty.
- An ESP32-S3 only uses 2.4 GHz Wi-Fi.
- A Wi-Fi name can end in a space, and this one does. Never trim it.
- The encryption needs its big blocks in PSRAM, or connecting fails for lack of memory. With a pre-shared key, `connect()` succeeding proves nothing; only `welcome` does.
- Adding a source file makes the next build start over (five to six minutes). Changing one takes about a minute.
- Only a `ping` gets an answer, so the watch must send them however busy it is, or a long answer ends in "lost contact".
- Nothing may write on the screen before `homeBegin()`: the watch then hangs at start-up without a word.
- A sound stopped halfway in a test may just be someone touching the watch. `status` counts touches and presses.
- `DriveBus`, one of Waveshare's libraries, is GPL-3.0. This matters if the watch program is ever given to others; tell the user before publishing a build.

- Staying connected while asleep needs automatic light sleep, which Arduino's ready-made libraries are built without (`CONFIG_PM_ENABLE`). Without it the chip draws about 40 mA all the time. The user wants it if it ever gets cheap; until then the watch reconnects in about a second.
- Adding a header also makes the next build start over (ten minutes).

## Small faults already known

- The watch gets the time only when it is set up, so it misses daylight saving and time zone changes.
- She takes about 8 seconds to start a two-sentence answer. Where the time goes has not been measured.
- Battery: about 1 % a minute while talking and 6 % in 32 minutes asleep, by the gauge. What draws power asleep has not been looked into.
- After setup takes longer than 30 seconds, Settings keeps saying the watch hasn't connected, even once it has. "Look again" doesn't clear it; closing and opening Settings does.
- After speech-to-text is set up, the swipe-down panel says "can't hear yet" until the watch next reconnects.
- If the connection drops just as the last piece of a question goes out, the watch may say it couldn't reach the PC although the PC has the question.
- Her hair is still settling in the first pictures drawn.
- The check on picture layers compares them with the whole screen rather than with the body they belong to.
- Once, `head` reported an open mouth while nothing was playing. Ten more tries didn't show it; the likely cause is someone tapping her.

## Left behind on the laptop

Nothing that is needed: the stand-in model (pixiv's public `VRM1_Constraint_Twist_Sample`), test scripts in `watch/.build/`, and Claude's notes, whose content is in this file. The laptop's copy of the repository will fall behind once work continues here. Update it with `git pull` before using it again.
