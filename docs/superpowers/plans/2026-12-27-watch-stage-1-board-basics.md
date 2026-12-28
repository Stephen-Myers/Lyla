# Watch Stage 1: Board Basics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The watch starts into a Lyla home screen with a placeholder orb, the time, date and battery; you can tap the orb, speak, and hear your words played back; the screen and chip sleep and wake.

**Architecture:** One Arduino sketch in the Lyla repository. Decisions (time text, sleep rules, button handling, audio maths, serial commands) are plain C++ with no Arduino headers, tested on the PC. Thin board files wrap Waveshare's drivers, and are checked on the real watch over a serial command line.

**Tech Stack:** Arduino C++17, ESP32 package 3.3.11, LVGL 9.3.0, Waveshare's bundled libraries, Node scripts, Zig as the PC C++ compiler (this PC has none).

**Spec:** `docs/superpowers/specs/2026-12-27-lyla-watch-design.md`

## Global Constraints

- Work in `C:/Users/tacos/Projects/Lyla` on branch `watch-stage-1`. All paths below are relative to it. Do not push.
- ESP32 package exactly 3.3.11. Installing it replaces 4.0.0 in the Arduino IDE.
- Waveshare files come only from commit `b69801e9f059a4ee1a7b7871e56bd6b99ebfe4fe` (Apache-2.0; keep file headers).
- Board: `esp32:esp32:esp32s3` with `FlashSize=32M,PSRAM=opi,PartitionScheme=custom,CDCOnBoot=cdc,USBMode=hwcdc`.
- Screen 410 x 502. Audio 16 kHz, 16-bit, stereo frames on the wire, mono in memory.
- Screen turns off after 15 s. Only the power button wakes it.
- No Wi-Fi, no secrets, and no always-on microphone in this stage.
- Never burn eFuses or enable flash encryption.
- Do not change battery charging beyond Waveshare's own value, `setChargeTargetVoltage(3)`.
- Files under `watch/lyla_watch/src/core/` must not include Arduino, LVGL or ESP headers.
- Every hardware step is done on the real watch. If it can't be run, report it as not verified.

**Pins** (Waveshare's pin table and `pin_config.h`):

| Use | GPIO |
|---|---|
| Display data 0-3, clock, select, reset | 4, 5, 6, 7, 11, 12, 8 |
| I2C data, clock | 15, 14 |
| Touch interrupt, reset | 38, 9 |
| Audio MCLK, BCLK, LRCK, out, in | 16, 41, 45, 40, 42 |
| Speaker amplifier on (high) | 46 |
| Power button (high = pressed) | 10 |
| Clock chip interrupt (low = active) | 39 |

## Review Focus

1. The clock chip has lost power, so its time is meaningless: show `--:--`, never a wrong time. (Task 2)
2. No battery is attached: show `USB`, not `-1%` or `0%`. (Task 2)
3. The screen timeout arrives while recording or playing: stay on until finished. (Task 3)
4. The power-button press that wakes the watch is also seen as a normal press: it must not turn the screen straight off again. (Task 3)
5. The millisecond counter wraps after 49 days: the timeout still works. (Task 3)

## Files

| File | Responsibility |
|---|---|
| `watch/tools/setup.mjs` | Fetch pinned Waveshare libraries, set `lv_conf.h` options |
| `watch/tools/test.mjs` | Compile and run each `watch/tests/*.cpp` in parallel |
| `watch/tools/build.mjs` | Compile, and flash with `--port` |
| `watch/tools/serial.ps1` | Send one command to the watch and wait for a reply |
| `watch/lyla_watch/lyla_watch.ino` | Start-up and main loop |
| `watch/lyla_watch/partitions.csv` | Flash layout |
| `watch/lyla_watch/src/core/` | `clock_text`, `power_state`, `button`, `audio_math`, `command` |
| `watch/lyla_watch/src/board/` | `pins.h`, `display`, `touch`, `rtc`, `battery`, `audio`, `sleep`, `flash_check` |
| `watch/lyla_watch/src/vendor/es8311/` | Waveshare's three audio-chip driver files, unmodified |
| `watch/lyla_watch/src/ui/home_screen` | The home screen |
| `watch/README.md` | Setup, build, flash, checklist |

---

### Task 1: Toolchain, and a sketch that answers over USB

**Files:**
- Create: `watch/tools/{setup,build}.mjs`, `watch/tools/serial.ps1`, `watch/lyla_watch/lyla_watch.ino`, `watch/lyla_watch/partitions.csv`, `watch/lyla_watch/src/board/{pins.h,flash_check.h,flash_check.cpp}`, `watch/README.md`
- Modify: `package.json` (scripts), `.gitignore`
- Copy in: the spec and this plan, to the same paths under `docs/superpowers/`

**Interfaces:**
- Produces: `npm run watch:setup`, `npm run watch:build`, `npm run watch:flash -- --port COMx`
- Produces: `serial.ps1 -Port COMx -Send "<line>" -WaitFor "<regex>" -TimeoutSec <n>`; prints received lines, exits 0 on a match and 1 on timeout
- Produces: `bool flashHighCheck()`; every watch reply line starts `ok ` or `err `

- [ ] **Step 1: Create branch `watch-stage-1` and copy in the spec and plan**

- [ ] **Step 2: Get the user's go-ahead for the downloads, then install the core**

ESP32 package 3.3.11 (46 MB plus its compilers) from Espressif; Waveshare's `examples/arduino/libraries` (92 MB) from GitHub; `ziglang` 0.17.1 (102 MB) from PyPI, used in Task 2.

```powershell
& "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe" --config-file "$env:USERPROFILE\.arduinoIDE\arduino-cli.yaml" core install esp32:esp32@3.3.11
```

Expected: `core list` shows `esp32:esp32 3.3.11`. Run in the background.

- [ ] **Step 3: Write `setup.mjs`**

Blobless sparse clone of the Waveshare repository at the pinned commit into `watch/.waveshare/`, checking out only `examples/arduino/libraries` and `examples/arduino/examples/08_ES8311`. Re-running is a no-op when the commit matches. In the fetched `lv_conf.h`, set `LV_BUILD_EXAMPLES` and every `LV_USE_DEMO_*` to 0; fail if `LV_BUILD_EXAMPLES` is not found. Add `watch/.waveshare/` and `watch/.build/` to `.gitignore`.

- [ ] **Step 4: Write `partitions.csv`**

```csv
# Name,   Type, SubType, Offset,   Size
nvs,      data, nvs,     0x9000,   0x7000
app,      app,  factory, 0x10000,  0x600000
userdata, data, spiffs,  0x610000, 0x400000
head,     data, 0x40,    0xA10000, 0x15F0000
```

`userdata` will hold her apps' data and `head` her images. They are reserved now so later updates never move saved data.

- [ ] **Step 5: Write `build.mjs`**

Runs `arduino-cli compile` with the board options above, `--libraries watch/.waveshare/examples/arduino/libraries`, `--build-path watch/.build` and `--warnings default`. With `--port`, also uploads. Pass arguments as an array (the paths contain spaces). Exit code follows arduino-cli.

- [ ] **Step 6: Write the sketch, `serial.ps1` and `flash_check`**

Serial at 115200. Commands, one per line: `ping` → `ok pong`; `info` → `ok info psram=<bytes> flash=<bytes>`; `flashcheck` → `ok flashcheck` or `err flashcheck`. `flashHighCheck()` erases the **last** 4 KB of `head`, writes a 256-byte pattern, reads it back, and erases it again. That address is above 16 MB, which some flash setups can't reach.

- [ ] **Step 7: Build**

Run: `npm run watch:build`. Expected: exit 0.

- [ ] **Step 8: Flash and check on the watch**

Ask the user to connect it. If no COM port appears, have them try another cable, then hold BOOT while powering on.

| Send | Expected |
|---|---|
| `ping` | `ok pong` |
| `info` | flash `33554432`, psram above `8000000` |
| `flashcheck` | `ok flashcheck` |

If `flashcheck` fails, stop and tell the user: the head images must fit below 16 MB, which changes the layout.

- [ ] **Step 9: Commit** — `Watch: toolchain and first sketch`

---

### Task 2: Time and battery text

**Files:**
- Create: `watch/tools/test.mjs`, `watch/tests/check.h`, `watch/tests/clock_text_test.cpp`, `watch/lyla_watch/src/core/clock_text.{h,cpp}`
- Modify: `package.json` (`watch:test`)

**Interfaces:**
- Produces:

```cpp
struct WallTime { int year, month, day, hour, minute, second; };
std::string timeText(const WallTime&, bool valid);   // 24-hour
std::string dateText(const WallTime&, bool valid);
std::string batteryText(bool present, int percent, bool charging);
bool parseWallTime(const std::string&, WallTime& out); // YYYY-MM-DDTHH:MM:SS
WallTime addSeconds(const WallTime&, int seconds);     // 0 to 86400
```

- `check.h`: `CHECK(cond)` prints file and line and makes the program exit 1.

- [ ] **Step 1: Write `test.mjs`**

For each `watch/tests/*_test.cpp`, in parallel (at most 4 at once), compile it with all of `src/core/*.cpp` and run it. Compiler: `uv run --no-project --with ziglang==0.17.1 python -m ziglang c++ -std=c++17 -Wall -Wextra -Werror`. Print one PASS or FAIL line per file; exit 1 on any failure.

- [ ] **Step 2: Write the failing tests**

```cpp
WallTime t{2026, 12, 27, 9, 5, 0};
CHECK(timeText(t, true) == "09:05");
CHECK(timeText(t, false) == "--:--");
CHECK(dateText(t, true) == "Sun 27 Dec");
CHECK(dateText(t, false) == "");
CHECK(batteryText(true, 84, false) == "84%");
CHECK(batteryText(true, 84, true) == "84%+");
CHECK(batteryText(true, 101, false) == "100%");
CHECK(batteryText(true, -1, false) == "--%");
CHECK(batteryText(false, -1, false) == "USB");
WallTime p{};
CHECK(parseWallTime("2028-02-29T23:59:58", p) && p.day == 29 && p.second == 58);
for (auto bad : {"", "2026-12-27", "2026-02-29T10:00:00", "2026-13-01T00:00:00",
                 "2026-12-27T24:00:00", "2026-12-27T10:00:00x", "1999-01-01T00:00:00"})
  CHECK(!parseWallTime(bad, p));
WallTime n = addSeconds({2026, 12, 31, 23, 59, 30}, 60);
CHECK(n.year == 2027 && n.month == 1 && n.day == 1 && n.hour == 0 && n.minute == 0 && n.second == 30);
```

Years accepted: 2025 to 2099.

- [ ] **Step 3: Run `npm run watch:test`.** Expected: FAIL, `clock_text.h` not found.
- [ ] **Step 4: Implement `clock_text`.** The weekday is calculated from the date.
- [ ] **Step 5: Run `npm run watch:test`.** Expected: PASS.
- [ ] **Step 6: Commit** — `Watch: time and battery text`

---

### Task 3: Sleep rules, button, and commands

**Files:**
- Create: `watch/lyla_watch/src/core/{power_state,button,command}.{h,cpp}`, `watch/tests/{power_state,button,command}_test.cpp`

**Interfaces:**
- Produces:

```cpp
struct PowerInput { uint32_t nowMs; bool touched, buttonReleased, busy, usbPower; };
struct PowerDecision { bool screenOn, sleepNow; };
class PowerState {
 public:
  explicit PowerState(uint32_t nowMs, uint32_t timeoutMs = 15000);
  PowerDecision update(const PowerInput&);
  void wokeUp(uint32_t nowMs, bool byButton); // after the chip slept
};
class Button { public: bool update(bool pressed, uint32_t nowMs); }; // true once, on release
struct Command { std::string name, arg; };
class CommandReader { public: bool feed(char c, Command& out); };    // true on a complete line
```

- [ ] **Step 1: Write the failing `PowerState` tests**

| Test | Assertion |
|---|---|
| `turns_off_after_15s` | On at 14999 ms idle, off at 15000 |
| `touch_restarts_timeout` | Touch at 10000: on at 24999, off at 25000 |
| `busy_keeps_screen_on` | Busy from 0 to 60000: on throughout, off 15000 ms after it ends |
| `button_toggles` | Release while on turns off; release while off turns on |
| `button_wins_over_busy` | Release while busy turns the screen off, but `sleepNow` stays false until not busy |
| `touch_does_not_wake` | Off, touched: stays off |
| `sleeps_only_on_battery` | Off and `usbPower`: `sleepNow` false. Off on battery: true |
| `wake_press_is_not_a_second_press` | `wokeUp(t, true)`, then a release at t+100: still on. The next release turns off |
| `alarm_wake_keeps_first_press` | `wokeUp(t, false)`, then a release: turns off |
| `survives_counter_wrap` | Start at `0xFFFFF000`: on 14999 ms later, off at 15000 ms |

- [ ] **Step 2: Write the failing `Button` and `Command` tests**

Button: a 100 ms press gives true once, on release; bounces under 30 ms give nothing; a press of 1500 ms or longer gives nothing, because the user is holding to power off.

Command: `"time 2026-12-27T10:00:00\r\n"` gives name `time` with that argument; `"ping\n"` gives an empty argument; blank lines give nothing; a line over 128 characters is dropped whole and the next line still works.

- [ ] **Step 3: Run `npm run watch:test`.** Expected: the three new files FAIL.
- [ ] **Step 4: Implement all three.** Compare times by unsigned subtraction.
- [ ] **Step 5: Run `npm run watch:test`.** Expected: all PASS.
- [ ] **Step 6: Commit** — `Watch: sleep rules, button and commands`

---

### Task 4: Screen, touch, clock and battery on the watch

**Files:**
- Create: `watch/lyla_watch/src/board/{display,touch,rtc,battery}.{h,cpp}`, `watch/lyla_watch/src/ui/home_screen.{h,cpp}`
- Modify: `watch/lyla_watch/lyla_watch.ino`

**Interfaces:**
- Consumes: Tasks 2 and 3
- Produces:

```cpp
bool displayBegin();  void displaySetOn(bool on);
bool touchBegin();    bool touchRead(int& x, int& y);        // false = no finger
bool rtcBegin();      bool rtcRead(WallTime& out);           // false = time not valid
bool rtcSet(const WallTime&);
bool rtcWakeAt(const WallTime&);  void rtcClearWake();
struct BatteryInfo { bool present, charging, usbPower; int percent; };
bool batteryBegin();  BatteryInfo batteryRead();
enum class OrbMood { Idle, Listening, Speaking };
void homeBegin(void (*onOrbTap)());
void homeUpdate(const std::string& time, const std::string& date, const std::string& battery);
void homeSetOrb(OrbMood, const char* caption);
```

- [ ] **Step 1: Implement the board files**

Follow Waveshare example 06 for the display and touch, 03 for the clock and 05 for power. Fixed choices:

- `Arduino_CO5300` with column offset 22; keep the even/odd area rounding, which this panel needs.
- LVGL partial rendering with two 410 x 50 buffers in internal memory.
- A finger counts as down while the touch chip reports at least one finger, not only when its interrupt fires.
- One `Wire.begin(15, 14)` in the sketch, before any I2C device.
- `rtcRead` returns false when `isClockIntegrityGuaranteed()` is false.
- If a chip fails to start, print `err <part>` and carry on without it. Never loop forever, as Waveshare's examples do.

- [ ] **Step 2: Implement the home screen**

Black background. Time and date top left, battery top right. A cyan orb, 220 px, centred: slow pulse when idle, brighter when listening, faster when speaking. Caption below it. Refresh the text once a second and only when it changed.

- [ ] **Step 3: Connect the loop**

Read the button and touch, feed `PowerState`, and turn the screen on or off. Ignore `sleepNow` for now. Add commands: `time <value>` → `ok time` or `err time`; `status` → `ok status time=<..> battery=<..> usb=<0|1> parts=<working parts>`; `touch` → `ok touch <x> <y>` for the next tap within 10 s.

- [ ] **Step 4: Run `npm run watch:test` and `npm run watch:build` together.** Expected: both exit 0.

- [ ] **Step 5: Flash and check on the watch**

| Check | Expected |
|---|---|
| Before setting the time, if the clock has lost power | `--:--` |
| `time` with the PC's current local time | `ok time`; screen shows it within 1 s |
| Restart the watch over USB, `status` | Time still right, within 2 s |
| `touch`, tapping each corner | Coordinates within 40 px of that corner |
| Text and orb | Sharp, right way up, no coloured edge or shifted column |
| Leave it alone | Screen off after 15 s; tapping doesn't wake it; the power button does |
| `status` | All parts listed; battery matches what is attached |

- [ ] **Step 6: Commit** — `Watch: home screen, touch, clock and battery`

---

### Task 5: Speaker and microphone

**Files:**
- Create: `watch/lyla_watch/src/core/audio_math.{h,cpp}`, `watch/tests/audio_math_test.cpp`, `watch/lyla_watch/src/board/audio.{h,cpp}`, `watch/lyla_watch/src/vendor/es8311/*`
- Modify: `watch/lyla_watch/lyla_watch.ino`

**Interfaces:**
- Produces:

```cpp
void stereoToMono(const int16_t* in, size_t frames, int16_t* out); // average of both
void monoToStereo(const int16_t* in, size_t frames, int16_t* out);
float loudness(const int16_t* samples, size_t count);              // RMS, 0..1
void sine(int16_t* out, size_t count, int hz, float level, int sampleRate);

bool audioBegin();
bool recordStart(size_t maxSamples);   // mono buffer in PSRAM
void recordStop();
bool playStart(const int16_t* mono, size_t count);
void audioStop();
enum class AudioState { Idle, Recording, Playing };
AudioState audioState();
const int16_t* recorded(size_t& count);
```

- [ ] **Step 1: Write the failing tests**

```cpp
int16_t st[] = {100, 300, -32768, -32768, 32767, 32767}, mono[3];
stereoToMono(st, 3, mono);
CHECK(mono[0] == 200 && mono[1] == -32768 && mono[2] == 32767);
int16_t back[6]; monoToStereo(mono, 3, back);
CHECK(back[0] == 200 && back[1] == 200 && back[5] == 32767);
CHECK(loudness(nullptr, 0) == 0.0f);
int16_t loud[] = {-32768, -32768};
CHECK(loudness(loud, 2) <= 1.0f && loudness(loud, 2) > 0.99f);
std::vector<int16_t> s(16000); sine(s.data(), s.size(), 440, 0.5f, 16000);
CHECK(std::abs(loudness(s.data(), s.size()) - 0.3535f) < 0.01f);
```

- [ ] **Step 2: Run `npm run watch:test`.** Expected: FAIL. Implement `audio_math`, run again: PASS.

- [ ] **Step 3: Implement `audio`**

Set up I2S and the ES8311 as in Waveshare example 08: 16 kHz, MCLK 256 times that, volume 85, microphone gain setting 3. Move audio in a FreeRTOS task on core 0, in 20 ms blocks, so drawing never causes gaps. The amplifier (GPIO 46) is on only while playing. A recording stops by itself when its buffer is full.

- [ ] **Step 4: Make the orb an echo test**

Tap: record, up to 5 s, caption "Listening". Tap again or time out: play it back, caption "Speaking". Tap during playback: stop. Starting, or playing with nothing recorded, must not hang. `PowerState.busy` is true whenever `audioState()` isn't `Idle`. Commands: `tone` plays 440 Hz for 1 s → `ok tone`; `record` records 3 s → `ok record samples=<n> loudness=<x>`.

- [ ] **Step 5: Run `npm run watch:test` and `npm run watch:build` together, then flash and check**

| Check | Expected |
|---|---|
| `tone` | Clear, steady note; no crackle while the orb animates |
| `record` in silence, then while talking | `samples=48000`; talking at least 5 times louder |
| Tap, talk, tap | Your voice comes back clearly at normal speed |
| Tap while it plays | Stops at once |
| 14 s after your last touch, send `record` | Screen stays on during the recording and turns off 15 s after it ends |

If recordings are silent, Waveshare's example isn't starting the separate microphone chip (ES7210) on this unit. Confirm by flashing their example 08 unchanged. If that is silent too, stop and add an ES7210 driver as its own task.

- [ ] **Step 6: Commit** — `Watch: speaker, microphone and echo test`

---

### Task 6: Sleep, and waking by button or clock

**Files:**
- Create: `watch/lyla_watch/src/board/sleep.{h,cpp}`
- Modify: `watch/lyla_watch/lyla_watch.ino`, `watch/README.md`

**Interfaces:**
- Consumes: `PowerState`, `rtcWakeAt`, `displaySetOn`, `audioState`
- Produces: `enum class WakeCause { Button, Clock, Other }; WakeCause sleepNow();`

- [ ] **Step 1: Implement `sleepNow()`**

Use **light sleep**, not deep sleep: the clock chip's interrupt is on GPIO 39, and this chip's deep sleep can only be woken by GPIO 0 to 21. Turn off the screen, amplifier and I2S, wake on GPIO 10 high or GPIO 39 low, and restore everything afterwards. If either pin is already active, return at once with that cause instead of sleeping.

- [ ] **Step 2: Connect it**

When `sleepNow` is true, call it, then `PowerState.wokeUp(now, cause == Button)`. A clock wake turns the screen on, plays the tone and clears the clock's alarm. Command `wake-in <10-3600>` sets the clock alarm that many seconds ahead (`addSeconds`), and fails if the clock isn't set → `ok wake-in` or `err wake-in`.

- [ ] **Step 3: Run `npm run watch:test` and `npm run watch:build` together.** Expected: both exit 0.

- [ ] **Step 4: Check on the watch, running on a battery**

USB power keeps the chip awake on purpose, so this needs a battery. If the user has none, mark these rows not verified.

| Check | Expected |
|---|---|
| Send `wake-in 60`, unplug, leave it | Screen off after 15 s; at 60 s it lights and sounds, within 2 s |
| Sleep, then one press of the power button | Wakes and stays on |
| Echo test after waking | Works as before |
| Sleep and wake 10 times | No freeze; time stays right |
| Battery percentage before and after 1 hour asleep | Record both numbers in the README |

- [ ] **Step 5: Finish `watch/README.md`**

Setup, build and flash commands, the serial commands, the stage 1 checklist with its results, and the measured battery use.

- [ ] **Step 6: Run everything once more:** `npm run watch:test`, `npm run watch:build` and `npm test`. Expected: all pass, with no change in the desktop test count.

- [ ] **Step 7: Commit** — `Watch: sleep and wake`
