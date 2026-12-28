# Lyla on the watch

The program for the Waveshare ESP32-S3-Touch-AMOLED-2.06. The design is in
[docs/superpowers/specs/2026-12-27-lyla-watch-design.md](../docs/superpowers/specs/2026-12-27-lyla-watch-design.md).

You need the Arduino IDE installed. The watch is built with its own copy of the **esp32** package,
version **3.3.11**, in `watch/.arduino`, so updating packages in the IDE doesn't affect it.

| Command | What it does |
|---|---|
| `npm run watch:setup` | Fetches Waveshare's libraries and the ESP32 package (several GB on disk, once) |
| `npm run watch:build` | Builds the program |
| `npm run watch:flash -- --port COM3` | Builds it and puts it on the watch |
| `npm run watch:flash -- --port COM3 --no-build` | Puts the last build on the watch |
| `npm run watch:test` | Runs the logic tests on the PC (fetches the Zig compiler the first time; needs `uv`) |

The first build takes about ten minutes, because it compiles the graphics library. Later ones take
about half a minute, or a few minutes after adding a library. If the watch gets no COM port, try
another USB cable, then hold BOOT while turning it on.

## What it does now (stage 1)

- Shows the time, date, battery, and an orb where Lyla's head will be.
- Tap the orb and talk; tap again (or wait 5 s) to hear yourself; tap to stop.
- The screen turns off after 15 s. The power button or an alarm wakes it. On battery, the chip
  sleeps too, and plugging in USB also wakes it within about 3 s.
- On USB power the chip stays awake, so the serial connection keeps working.

## Talking to it over USB

```powershell
./watch/tools/serial.ps1 -Port COM3 -Send "status" -WaitFor "^(ok|err)"
```

| Send | It does |
|---|---|
| `ping`, `info`, `status` | Answers with what is running; `status` also counts sleep since power-on |
| `drain` | The longest sleep since power-on, with the battery before and after it |
| `sleep-usb` | Acts out plugging the cable in while asleep; the PC should find the watch again within about 10 s |
| `i2c` | Lists the chips that answer on the internal bus |
| `time 2026-12-27T17:00:00` | Sets the clock |
| `touch` | Reports the next tap within 10 s |
| `tone` | Plays a one-second note |
| `record` | Records 3 s and reports how loud it was |
| `wake-in 60` | Sets the clock's alarm 60 s ahead (10 to 3600) |
| `flashcheck` | Tests storage above 16 MB, in space that is still unused |

## Layout

`src/core` is plain C++, tested on the PC. `src/board` wraps the hardware. `src/ui` draws the
screens. `src/vendor` holds Waveshare's sound-chip driver, unchanged.

## Stage 1 checks on the watch

Tick a line only after seeing it on the current firmware.

- [x] Screen: text is sharp, upright and not cut off at the edges
- [x] Touch: the `touch` command reports sensible positions in all four corners
- [x] Time survives a restart, and unplugging with the battery attached
- [x] Tap, talk, tap: the voice comes back clearly at normal speed; a tap stops playback
- [x] `record` while talking is at least 5 times louder than in silence (0.0005 quiet, 0.0067 to 0.0092 talking)
- [x] On battery the screen goes dark after 15 s; a tap doesn't wake it, the button does, and it stays on
- [x] Unplugged: an alarm wakes it, lights the screen and beeps (tried with one hour; the exact timing was only measured over USB)
- [x] An alarm during a recording stops it and beeps
- [x] The echo works after waking
- [x] Plugging in USB while asleep: the screen lights within about 3 s and the PC finds the watch
- [x] 10 sleep and wake cycles in a row (over USB with `sleep-usb`; connecting to read the result may restart the chip in between)
- [x] Battery before and after 1 hour asleep: 100 % → 89 % by the gauge, but the voltage fell only from 4046 mV (10 minutes in) to 4027 mV (the end). The gauge jumps between USB and battery, so go by the voltage
