# Lyla on the watch

The program for the Waveshare ESP32-S3-Touch-AMOLED-2.06. The design is in
[docs/superpowers/specs/2026-12-27-lyla-watch-design.md](../docs/superpowers/specs/2026-12-27-lyla-watch-design.md).
Picking the work up on another PC? Start with [HANDOVER.md](HANDOVER.md).

You need the Arduino IDE installed. The watch is built with its own copy of the **esp32** package,
version **3.3.11**, in `watch/.arduino`, so updating packages in the IDE doesn't affect it.

| Command | What it does |
|---|---|
| `npm run watch:setup` | Fetches Waveshare's libraries and the ESP32 package (several GB on disk, once) |
| `npm run watch:build` | Builds the program |
| `npm run watch:flash -- --port COM3` | Builds it and puts it on the watch |
| `npm run watch:flash -- --port COM3 --no-build` | Puts the last build on the watch |
| `npm run watch:head -- --model <file.vrm> --port COM3` | Draws her from a VRM model and copies the pictures to the watch |
| `npm run watch:test` | Runs the logic tests on the PC (fetches the Zig compiler the first time; needs `uv`) |

The first build takes about ten minutes, because it compiles the graphics library. Later ones take
about a minute, but five or six whenever a source file was added, because the tool then starts over. If the watch gets no COM port, try
another USB cable, then hold BOOT while turning it on.

## What it does now (stage 3)

- Shows Lyla's head and shoulders behind the time, date and battery. She sways, breathes and blinks.
- She looks happy for 2 s after the screen comes back on.
- She looks sad while she says what went wrong, and when the PC stays away for 6 s with the screen on.
  Without her pictures, or if they are damaged, a blue orb takes her place.
- Tap her and talk. She tilts her head to listen, stops by herself 0.8 s after you do, and asks Lyla on
  your PC. The answer plays on the watch, with the words below her. Tap while she talks to ask something else.
- When Lyla wants a yes or no, the watch asks too. Answer in either place.
- Swipe down for her volume, for switching her voice off (she then writes), and for the connection in words.
- `PC` beside the battery means connected, `OFF` means not. Wi-Fi is on only while the screen is.
  After waking it goes straight back to the last router with the last address, which takes about a second; if that
  fails it searches and asks again.
- Until it is set up, it plays back what you say instead.
- The screen turns off after 15 s. The power button or an alarm wakes it. On battery, the chip
  sleeps too, and plugging in USB also wakes it within about 3 s.
- On USB power the chip stays awake, so the serial connection keeps working.

## Setting it up

Plug the watch into the PC and open Lyla's Settings → Watch. Enter the Wi-Fi password and press **Set up**.
The watch gets the time, the Wi-Fi and a new secret that only it and this PC know. It keeps no other keys.

- It needs a 2.4 GHz Wi-Fi, the same network as the PC.
- If Windows asks about the firewall, allow private networks only. The Wi-Fi must be set to Private in Windows.
- Setting up another watch, or this one again, replaces the secret. One watch at a time.
- **Forget watch** cuts it off. With the watch plugged in, that also clears its Wi-Fi password. Someone who
  finds a lost watch could read that password from it, so forget it on the PC and change the Wi-Fi password.

## Her pictures

The watch can't draw a 3D model itself, so the PC draws every picture beforehand. `watch:head` takes
about half a minute, plus two and a half to copy them. The program and the pictures are separate:
installing one leaves the other alone.

```powershell
npm run watch:head -- --model "$env:APPDATA\lyla\avatar\avatar.vrm" --port COM3
```

That is the model the desktop app uses. Without `--port` it only draws; look at
`watch/.build/head-preview.png` first if you like. `--zoom 120` brings her closer, `--up 5` moves her
up 5 cm. The model needs working `blink` and `aa` expressions; if a mood is missing or empty, she looks
neutral for that one. A model that asks for anything outside its own file is refused.

## Talking to it over USB

```powershell
./watch/tools/serial.ps1 -Port COM3 -Send "status" -WaitFor "^(ok|err)"
```

| Send | It does |
|---|---|
| `ping`, `info`, `status` | Answers with what is running; `status` also counts sleep since power-on |
| `drain` | The longest sleep since power-on, with the battery before and after it; `drain clear` starts counting afresh |
| `sleep-usb` | Acts out plugging the cable in while asleep; the PC should find the watch again within about 10 s |
| `i2c` | Lists the chips that answer on the internal bus |
| `time 2026-12-27T17:00:00` | Sets the clock |
| `touch` | Reports the next tap within 10 s |
| `tone` | Plays a one-second note |
| `record` | Records 3 s and reports how loud it was |
| `wake-in 60` | Sets the clock's alarm 60 s ahead (10 to 3600) |
| `flashcheck` | Tests storage above 16 MB, in the last 4 KB, which her pictures never use |
| `head` | Since the last time you asked: pictures a second, the longest one stayed, and how wide her mouth opened (0 to 3) |
| `link` | Whether it is set up, on Wi-Fi and connected, why the last try to join the Wi-Fi failed (`refusal`, Espressif's reason code; 210: no password given, or the wrong kind of security), how many ms after the radio went on it had joined, had an address and had the PC (`took`), and how much memory was left at the tightest moment |
| `misremember router` | Spoils what it remembers for joining quickly, for the next time the screen comes on: `router` or `address`. It should still connect, only later |
| `turn` | Where the conversation is, how much has been heard, and the words showing |
| `ask-test` | Asks with one second of whatever the microphone hears, speech or not |
| `tap`, `screen-off` | As if you had tapped her, or pressed the button |
| `say <text>`, `panel` | Shows words below her, or the swipe-down panel |
| `volume 60`, `mute 1`, `stream-test` | Sets her volume; switches her voice off (`mute 0`: on) until a restart; plays two notes with a one-second gap and counts what was heard |
| `wifi …`, `pair …`, `unpair` | What Settings → Watch sends. None is ever repeated back |
| `pose thinking` | `idle`, `listening` or `thinking` |
| `mood happy` | `neutral`, `happy`, `sad`, `angry`, `surprised` or `relaxed` |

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

## Stage 2 checks on the watch

- [x] `head` reports 220 bodies and about 15 pictures a second, also while listening, thinking and recording
- [x] An alarm rings while she moves
- [x] With her pictures cut off halfway, or erased at the start: `head` says `none`, and sound and recording work
- [x] 10 sleep and wake cycles in a row, then `head` again
- [x] She sways, blinks and tilts her head to listen, with no jumps
- [x] She looks right while thinking and in every mood (set them with `pose` and `mood`)
- [x] The time and her words are easy to read over her
- [x] Tap, talk: she tilts her head, then her mouth moves with the playback, without gaps in the sound (a
  `tone` is steady, so it counts as noise and her mouth stays shut)
- [x] She comes back after the screen was off, and after sleeping on battery

## Stage 3 checks on the watch

Done with a stand-in for Lyla on the PC (2026-12-29), over real Wi-Fi:

- [x] 32 questions in a row, all answered; the least free memory settles at 23 KB
- [x] An answer of 65 seconds plays to the end without a gap
- [x] The PC lost while recording (the question still goes through), thinking and answering; no PC at all
- [x] Asking again, the screen off, and an alarm in the middle of an answer
- [x] 8 sleep and wake cycles, connected again about 3.5 s after each

With the real Lyla (2026-12-29). Tick a line only after seeing it:

- [x] Set up from Settings → Watch, and connected
- [x] Ask something: her answer comes from the watch, not the PC
- [x] Her voice is loud enough and clear at the top volume
- [x] Ask on the watch about something said on the PC
- [x] Tap while she speaks: she stops at once
- [x] Something needing confirmation: answered once on the watch, once on the PC
- [x] Watch muted: the words appear without sound. The same with ElevenLabs off
- [x] Lyla closed: the watch says there is no connection
- [x] The words and the 12-hour time are easy to read
- [x] The time from the end of speech to her first word: about 8 seconds for a two-sentence answer
- [x] Ask on the PC about something said on the watch
- [x] Type on the PC while she speaks on the watch
- [x] PC muted, and a fullscreen game: she still speaks on the watch
- [x] A confirmation nobody answers
- [x] A confirmation too long for the screen: Confirm appears only after scrolling to the end
- [x] Speech-to-text off: she says what is missing
- [x] Wi-Fi switched off mid-reply
- [x] Wi-Fi switched off while she thinks; PC asleep
- [x] An alarm while she answers, silenced with a tap (she goes on in writing), and one while asleep on battery
- [x] 71 minutes of light use on battery: 100 % → 78 % by the gauge. The first 6 minutes, mostly talking, took 6 %.
  The watch slept 57 of the 71 minutes; its longest sleep, 32 minutes, took 6 % (4024 mV after 10 minutes, 4014 mV after 30)
- [ ] One unbroken hour asleep on battery, by voltage (skipped by choice on 2026-12-29)
- [x] Forget watch: it can no longer connect
- [x] Set up again after Forget watch, and connected
