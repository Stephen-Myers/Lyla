# Watch Stage 3: Talking Through the PC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. New here? Read `watch/HANDOVER.md` first.

**Goal:** Tap Lyla on the watch, speak, and desktop Lyla answers aloud through the watch, in the same conversation, over an encrypted link set up once by USB.

**Architecture:** The PC listens for one paired watch on an encrypted connection. The watch records a whole question, sends it, and plays the reply as it arrives. On the PC a small session object joins the connection to the existing assistant, which only learns that a turn came from the watch. On the watch, plain C++ decides what happens in a turn and hides the PC behind a `Brain` interface, so stage 5 can add a second one.

**Tech Stack:** Electron 35 `node:tls`, zod, Vitest, Windows PowerShell for USB (as `vision/window/windows.ts` does); Arduino C++17, ESP32 package 3.3.11 with its own `WiFi`, `NetworkClientSecure`, `ESPmDNS` and `Preferences` libraries, LVGL 9.3.0. Nothing new to download.

**Spec:** `docs/superpowers/specs/2026-12-27-lyla-watch-design.md`

## Decisions to confirm with the user before Task 1

All are recommendations, not things the user has agreed to. Ask once, in plain words.

1. **The pairing secret does the certificate's job.** The spec says to send a pairing secret and a certificate fingerprint. Here a random 32-byte secret, sent over USB, both encrypts the link and proves each side to the other (TLS 1.2 with a pre-shared key). Without it nothing connects, so a certificate adds nothing, and Node cannot make one without a new package. Tested on 2026-12-28 inside this project's Electron: the right key connects, a wrong key is refused. The watch's library contains the same cipher; Task 1 proves the two together.
2. **The question is sent after you stop talking,** not while you talk. Simpler, and it leaves the choice of brain to one moment. Task 8 measures the delay.
3. **Volume and mute** live in a small panel you open by swiping down. Stage 4's Settings app can take them over.

## Global Constraints

- Work in the Lyla repository on branch `watch-stage-3`. Do not push or merge without the user's yes.
- No new downloads or npm packages. If one turns out to be needed, stop and ask.
- Never put Wi-Fi names or passwords, the pairing secret, API keys, a `.vrm`, an image pack or a picture of a model in git, logs, test output, a program's command line or a reply over USB.
- The user types their own Wi-Fi password and API keys. Never ask for them in chat, never type them.
- Recording ends after 0.8 s of silence, on a second tap, or at 60 s. No always-on microphone.
- The PC is used if it answers within 1.5 s of Wi-Fi being ready. A request is never sent twice.
- The link is off until the user turns it on, accepts only the paired watch, and only from private network addresses.
- Sound both ways: 16 kHz, 16-bit, mono, little-endian.
- Muting the PC, Do Not Disturb and fullscreen games do not silence the watch. The watch has its own volume and mute.
- Permissions are unchanged. A confirmation raised in a watch turn shows on both; the first answer counts.
- Wi-Fi is off while the watch sleeps. Alarms never depend on Wi-Fi or the PC.
- Files under `watch/lyla_watch/src/core/` include no Arduino, LVGL or ESP headers.
- Stages 1 and 2 keep working: 15 s screen timeout, sleep, alarms, about 15 pictures a second, serial commands.
- Never burn eFuses or turn on flash encryption.
- Every hardware step is done on the real watch. If it can't be run, report it as not verified.

## Review Focus

1. Wi-Fi disappears without a goodbye (router off, walked away) before, during or after sending: the watch notices within 5 s, says she lost contact if the PC had the request, and never resends; the PC finishes the work and does not stay "speaking". (Tasks 3, 4, 6)
2. A reply much longer than the watch's sound buffer, or a slow network: no words lost, no memory exhausted; a gap is a pause, not a stop. (Tasks 4, 5)
3. The user taps again while the question is being sent, thought about or answered, or an alarm rings then: the newest action wins and nothing from the old turn is heard or shown. (Tasks 3, 6)
4. Someone else on the network connects, sends rubbish, huge frames, or opens connections and says nothing: refused, with bounded memory, and Lyla and the paired watch carry on. (Tasks 2, 4)
5. Replies contain characters the watch's font lacks (curly quotes, dashes, emoji), and confirmations are too long for the screen: readable text, and never a Confirm button under a message that isn't fully shown. (Tasks 2, 7)

## Measured in Task 1, 2026-12-29

The user approved the three decisions. This laptop stands in for the PC. All on the real watch, at a signal of about -72:

| Thing | Result |
|---|---|
| Cipher used | `ECDHE-PSK-AES128-CBC-SHA` |
| Joining Wi-Fi | 1.8 s, or about 4.5 s with a scan first, so never scan |
| Finding the PC by `<computer name>.local` | 0.27 s |
| Connecting, with encryption | about 0.5 s |
| Speed | 190 to 290 KB/s up, 250 to 340 down |
| Lowest free internal memory | 54 KB |
| Pictures a second | 14.7 connected and idle, 13.5 while a voice arrives |

What Task 6 must do because of it:

- **Give the encryption PSRAM.** Its two 16 KB blocks don't fit in internal memory. Before the first connection, call `mbedtls_platform_set_calloc_free` with an allocator that puts blocks of 1 KB and more in PSRAM.
- **`connect()` succeeding means nothing.** With a pre-shared key this library only opens the socket; the handshake happens in the first write. Count as connected only after `welcome`.
- **Keep network names exactly as they are.** The user's own ends in a space. No trimming anywhere, and Settings (Task 8) offers the network the PC is on now, filled in exactly.
- A dropped first try (reason 202 or 1) is normal here; the second succeeded by itself.

## How the two talk

One TLS 1.2 connection, watch to PC, port 47820, ciphers `ECDHE-PSK-AES128-CBC-SHA:ECDHE-PSK-CHACHA20-POLY1305`.

**Frame:** length of what follows (4 bytes, little-endian), kind (1 byte), body. Kind 1 is one flat JSON object in UTF-8, at most 2048 bytes. Kind 2 is sound, 2 to 4096 bytes, always an even number. Anything else closes the connection. JSON values are only strings, whole numbers, true and false: the watch's reader stays small.

`turn` is a number the watch raises by one for each question. Both sides ignore messages about any other turn.

| From | Message | Meaning |
|---|---|---|
| watch | `hello {version:1}` | First message, or the PC closes after 3 s |
| watch | `ask {turn, samples, voice}` | A question follows as sound frames totalling `samples` (8000 to 960000). `voice:false` when the watch is muted |
| watch | `listen {}` | You are talking to the watch: she stops, and the PC's own microphone is ignored until the question arrives or `stop` |
| watch | `stop {}` | Stop whatever she is doing |
| watch | `answer {id, accepted}` | Reply to a confirmation |
| watch | `played {turn, samples}` | Sound played so far in this turn: every 500 ms while playing, and at the end |
| watch | `ping {}` | Every 2 s |
| PC | `welcome {version:1, missing}` | `missing` is `""`, `"stt"`, `"voice"` or `"stt,voice"` |
| PC | `accepted {turn}` | The whole question arrived; sent before anything is done with it |
| PC | `state {turn, state}` | `thinking`, `working` or `speaking` |
| PC | `say {turn, text, mood, samples}` | One sentence, then its sound as frames. `samples` 0 means text only. `text` is at most 300 characters; a longer sentence comes as several, each with its share of the sound |
| PC | `confirm {id, message, whole}` | `whole:false` when the message was cut at 300 characters |
| PC | `closed {id}` | That confirmation is over |
| PC | `note {turn, text}` | Something went wrong, in words for the user |
| PC | `done {turn}` | The turn is finished. Any sound left over is from a reply that was cut off: stop it |
| PC | `pong {}` | Answer to `ping` |

The PC keeps at most 160000 samples (10 s) sent but not reported `played`; the watch's buffer holds 192000 (12 s). Either side closes a connection that has been silent for 5 s.

## Files

| File | Responsibility |
|---|---|
| `shared/watchLink.ts` | Messages, limits, frame reader and writer |
| `electron/main/watch/pairing.ts` | The secret: made, kept encrypted with Electron's `safeStorage`, forgotten |
| `electron/main/watch/server.ts` | The TLS listener: who may connect, and when to hang up |
| `electron/main/watch/session.ts` | One connected watch: joins messages to the assistant |
| `electron/main/watch/usb.ts` | Finds the watch on USB and sends it setup lines |
| `electron/main/watch/index.ts` | Starts and stops the above; the page's requests |
| `src/ui/components/WatchSection.tsx` | Settings → Watch |
| `watch/lyla_watch/src/core/link_message.{h,cpp}` | Frames and flat JSON on the watch |
| `watch/lyla_watch/src/core/speech_end.{h,cpp}` | When you have stopped talking |
| `watch/lyla_watch/src/core/sound_ring.{h,cpp}` | Holds her voice between the link and the speaker |
| `watch/lyla_watch/src/core/turn.{h,cpp}`, `brain.h` | What happens in a turn; the interface to a brain |
| `watch/lyla_watch/src/core/screen_text.{h,cpp}` | Text the font can show |
| `watch/lyla_watch/src/board/settings_store.{h,cpp}` | Wi-Fi, pairing, volume and mute, in `Preferences` |
| `watch/lyla_watch/src/board/pc_link.{h,cpp}` | Wi-Fi and the connection, in a task of its own; the PC `Brain` |
| `watch/lyla_watch/src/ui/{confirm_view,quick_panel}.{h,cpp}` | Confirmation; volume and mute |

---

### Task 1: Prove the link on the real watch (throwaway)

**Files:** Only under `watch/.build/link/` (git-ignored). Keep the numbers, not the code.

- [ ] **Step 1: PC side.** An Electron script (Electron's TLS differs from plain Node's) listening on 47820 with a made-up test key, which echoes what it gets.
- [ ] **Step 2: Watch side.** The current program plus a task that joins Wi-Fi and connects with `NetworkClientSecure::setPreSharedKey(identity, keyInHex)`. The user enters the Wi-Fi name and password themselves, through a PowerShell prompt that sends them over USB without showing or saving them.
- [ ] **Step 3: Measure** with her head moving: `ok link connect=<ms> up=<KB/s> down=<KB/s> heap=<free internal bytes> lowest=<bytes> fps=<n>`.
  Expected: connects; at least 64 KB/s both ways (sound needs 32); at least 40 KB of internal memory left at the lowest; at least 13 pictures a second.
- [ ] **Step 4: Check** a wrong key is refused, that switching Wi-Fi off gets sleep working as before, and that the watch finds the PC by `<computer name>.local` when its address is unknown.
- [ ] **Step 5: Decide.** If the cipher fails, try `PSK-AES128-CBC-SHA`; it has no forward secrecy, so tell the user before using it. If memory is short, move other buffers to PSRAM before shrinking anything. If neither helps, stop and show the user the numbers.

---

### Task 2: The messages, on both sides

**Files:** Create `shared/watchLink.ts`, `tests/watchLink.test.ts`, `watch/lyla_watch/src/core/{link_message,screen_text}.{h,cpp}`, `watch/tests/{link_message,screen_text}_test.cpp`, `watch/tests/fixtures/link.txt`

**Interfaces, TypeScript:**
```ts
export const LINK_PORT = 47820, LINK_VERSION = 1, MAX_JSON = 2048, MAX_SOUND = 4096;
export type FromWatch = /* union of the watch rows above, keyed by `type` */;
export type ToWatch = /* union of the PC rows above, keyed by `type` */;
export type Frame = { message: FromWatch } | { sound: Uint8Array };
export function encodeMessage(message: ToWatch): Uint8Array;
export function encodeSound(pcm: Uint8Array): Uint8Array[];      // split at MAX_SOUND
export class FrameReader { push(bytes: Uint8Array): Frame[] }    // throws LinkError on anything invalid
export function splitText(text: string, max: number): string[];  // at spaces, never inside a character
```
**Interfaces, C++:**
```cpp
struct LinkFrame { uint8_t kind; const uint8_t* body; size_t size; };
class LinkReader { public: bool feed(uint8_t byte); bool broken() const; LinkFrame frame() const; };  // feed: true when a frame is complete
class FlatJson { public: bool parse(const char* text, size_t size); std::string text(const char* key) const; long number(const char* key, long missing) const; bool flag(const char* key) const; };
class JsonLine { public: JsonLine& add(const char* key, const std::string& value); JsonLine& add(const char* key, long value); JsonLine& add(const char* key, bool value); std::string done() const; };
std::string screenText(const std::string& utf8);
```

- [ ] **Step 1: Write `link.txt`:** one line per example, `<name> <frame in hex>`, covering every message and a 4-byte sound frame. Both test programs read it, so the two sides cannot drift apart.
- [ ] **Step 2: Write the failing TypeScript tests:** every watch line decodes to the expected object; encoding every PC message gives its line exactly; a frame arriving one byte at a time decodes once; two frames in one piece decode as two. Each of these throws: length 0; kind 3; JSON of 2049 bytes (from the length alone, before the body arrives); sound of 4098 bytes or an odd size; an extra key; a missing key; `turn` of -1, 1.5 or `"1"`; `samples` of 7999 or 960001.
- [ ] **Step 3: Write the failing C++ tests:** the PC lines decode to the same values; the same bad frames set `broken()`; `FlatJson` handles `\"`, `\\`, `\n`, `\u00e9` and surrogate pairs, and refuses nesting, arrays, cut-off text and repeated keys; `screenText("“Hi” — it’s 20° 😀…")` is `"\"Hi\" - it's 20° ..."`, with no double spaces.
- [ ] **Step 4: Run both.** `npx vitest run tests/watchLink.test.ts` and `npm run watch:test`. Expected: FAIL, nothing defined.
- [ ] **Step 5: Implement.** zod `.strict()` objects in a discriminated union on the PC.
- [ ] **Step 6: Run both again.** Expected: PASS. Commit: `Watch: the messages it exchanges with the PC`.

---

### Task 3: The assistant knows a turn came from the watch

**Files:** Modify `core/assistant.ts`, `ai/speech/stt.ts`, `ai/speech/providers.ts`, `shared/types.ts`, `electron/main/index.ts`; test `tests/watchTurn.test.ts`

**Interfaces, produced:**
```ts
export type TurnFrom = 'pc' | 'watch';                                   // shared/types.ts
// SpeakPayload gains `to: TurnFrom`; mimeType is 'audio/pcm;rate=16000' for the watch
VoiceSynthesizeRequest.format?: 'mp3' | 'pcm16k'                         // default 'mp3'
export function pcmToWav(pcm: Uint8Array, rate: number): Uint8Array;     // ai/speech/stt.ts
hearFromWatch(pcm: Uint8Array, options: { voice: boolean }): Promise<void>
playbackIdle(from: TurnFrom = 'pc'): void
watchGone(): void
watchMissing(): '' | 'stt' | 'voice' | 'stt,voice'
// new events
watchNote: (text: string) => void
watchDone: () => void
```

**Behaviour:**
- `chat`, `handleSlashOrMessage` and `hear` take a `from`, default `'pc'`, kept as the current turn's route. Any new turn sets it; when a watch turn is over it goes back to `'pc'`, so her own remarks and announcements never go to the watch.
- In a watch turn, `canSpeak()` ignores `silenced`, and `setSilenced(true)` does not stop her voice.
- In a watch turn that can't use a voice (none set up, voice off, `voice:false`, or speech failed), each sentence is still emitted as `speak` with empty `base64`.
- `notice()` in a watch turn also emits `watchNote`. `watchDone` fires once per watch turn, when nothing is being written, made or played, also after an error.
- `watchListening(on)` stops her, and hands-free clips from the PC are dropped until the question has been answered: otherwise the PC would answer what you say to the watch, and what she says there.
- `watchGone()` drops the voice but lets the turn finish, silently.
- `resolveConfirm` now emits `confirmClosed`, so the other screen closes its question.
- `transcribe` names the file by its type (`speech.wav` for `audio/wav`). It always says `speech.webm` today, and OpenAI goes by the name.
- PCM is requested with `?output_format=pcm_16000`, `Accept: audio/pcm`.
- `wireAssistant` sends `speak` to the window only when `to === 'pc'`.

- [ ] **Step 1: Write the failing tests** (reuse the fake ElevenLabs and stub servers in `tests/voice.test.ts`):
  - a watch question reaches transcription as a WAV named `speech.wav` whose samples equal the input
  - its sentences are emitted with `to: 'watch'`, in order, from a request ending `output_format=pcm_16000`
  - it speaks while silenced; a PC turn while silenced still does not
  - without ElevenLabs, or with `voice: false`: the same sentences with empty `base64`, and no ElevenLabs request
  - transcription off: one `watchNote` naming Settings → Speech to text, then `watchDone`
  - nothing heard, a model error, and a normal reply: each gives exactly one `watchDone`, after `playbackIdle('watch')` where there was sound
  - `playbackIdle('pc')` does not end a watch turn
  - a PC message during a watch reply stops it, and the new reply goes to the PC; the reverse too
  - `watchGone()` mid-reply: no more `speak`, the reply is still completed and saved, state returns to idle
  - `resolveConfirm` emits `confirmClosed` once; a second answer changes nothing
  - an announcement after a watch turn has `to: 'pc'`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement. Step 4: Run the whole suite.** Expected: PASS, with `tests/voice.test.ts` unchanged except for the added `to`. **Step 5: Commit:** `Watch: a turn knows whether it came from the watch`.

---

### Task 4: The PC side of the link

**Files:** Create `electron/main/watch/{pairing,server,session}.ts`, `tests/watchServer.test.ts`; modify `shared/types.ts`, `config/defaults.ts`, `electron/main/index.ts` (`applyConfig` needs a `watch` line, as the other groups have)

**Interfaces:**
```ts
export interface WatchConfig { enabled: boolean }            // LylaConfig.watch, default false
export interface Pairing { id: string; key: Buffer }         // id 'lyla-watch-' + 8 characters, key 32 bytes
export class PairingStore { constructor(file: string, box: { encrypt(s: string): Buffer; decrypt(b: Buffer): string }); load(): Pairing | null; create(): Pairing; forget(): void }
export function isPrivateAddress(address: string): boolean;
export function startWatchServer(options: { port: number; pairing: () => Pairing | null; onWatch: (link: WatchConnection) => void }): Promise<{ port: number; dropWatch(): void; close(): Promise<void> }>
export interface WatchConnection { send(message: ToWatch): void; sound(pcm: Uint8Array): void; onFrame: (frame: Frame) => void; onClose: () => void; close(): void }
export class WatchSession { constructor(link: WatchConnection, assistant: WatchAssistant); close(): void }  // WatchAssistant: the parts of LylaAssistant it uses
```

**Rules the tests pin:**
- Private means 10/8, 172.16/12, 192.168/16, 169.254/16, 127/8, `fe80::/10`, `fc00::/7`, `::1`, and IPv4 written as `::ffff:a.b.c.d`. Others are closed before the handshake.
- At most 4 connections that have not finished the handshake; 5 s to finish it. One watch at a time: a new `hello` replaces the old connection, because after a drop the PC may not have noticed yet.
- The key never reaches the window, the config file or the log. An unreadable pairing file counts as not paired.
- `accepted` goes out before `hearFromWatch` is called. A question cut off halfway is dropped and never transcribed.
- A second `ask`, or `stop`, calls `abortActive`; sentences left over from an old turn are not sent.
- When all sound sent has been `played` and no more is waiting, call `playbackIdle('watch')`. On close, call `watchGone()`.
- `mood` comes from `moodFromText`, `''` when none; `[tags]` are stripped from `text`.
- Confirmations go to the watch only in a watch turn, and always to the window as today.

- [ ] **Step 1: Write the failing tests.** The server tests use real `node:tls` clients on 127.0.0.1 with port 0: right key accepted; wrong key, unknown id, no pairing and no cipher in common refused; no `hello` closed at 3 s; silence closed at 5 s; a fifth unfinished connection closed; the paired watch still connects while four others sit silent; a second watch connection closes the first. Session tests use a fake link and assistant: the full happy exchange in order; pacing (a 30 s sentence sends 160000 samples, then as many as each `played` frees); a `played` larger than what was sent closes the link; an `answer` for an unknown id is ignored; a 301-character confirmation has `whole:false`.
- [ ] **Step 2: Run.** Expected: FAIL. If a TLS test passes on Electron's Node but not on the machine's own Node 24, set the cipher list as above on both ends before suspecting the code.
- [ ] **Step 3: Implement. Step 4: Run the whole suite and `npm run typecheck`.** Expected: PASS. **Step 5: Commit:** `Watch: the PC listens for its paired watch`.

---

### Task 5: Sound as it arrives, and knowing when you have finished

**Files:** Create `watch/lyla_watch/src/core/{speech_end,sound_ring}.{h,cpp}` and their tests; modify `src/board/audio.{h,cpp}`, `lyla_watch.ino`

**Interfaces:**
```cpp
class SpeechEnd { public: enum class Heard { Waiting, Speaking, Finished, Nothing }; Heard update(float loudness, uint32_t now); };
class SoundRing { public: SoundRing(int16_t* storage, size_t capacity); size_t write(const int16_t*, size_t); size_t read(int16_t*, size_t); size_t held() const; void clear(); };
float recordLevel();                                      // loudness of the newest 20 ms block
bool streamStart();                                       // false if busy or not working
size_t streamWrite(const int16_t* mono, size_t count);    // from the link's task; returns how much fitted
void streamEnd();                                         // no more is coming: play what is left, then Idle
uint32_t streamPlayed();                                  // samples heard since streamStart, not counting gaps or what is still in the speaker's queue
void audioVolume(int percent);                            // 0 to 100
```

- Playing starts at 300 ms of sound or at `streamEnd()`. When the buffer runs dry before the end, play silence and wait: the state stays `Playing`.
- `SpeechEnd` needs 150 ms of sound clearly above the room's noise to count as speaking, then `Finished` after 800 ms below it. `Nothing` after 6 s without speech **(my call)**. Learn the noise level the way `Mouth` does: steady noise is not speech.

- [ ] **Step 1: Write the failing tests.** Speech then quiet finishes at 800 ms, plus or minus 40; a 600 ms pause between words does not finish; steady fan noise with speech over it finishes; fan noise alone gives `Nothing` at 6 s; a 60 ms click is not speech; quiet speech at the level measured in stage 1 (0.0067 against 0.0005) counts. Ring: wraps correctly, refuses what does not fit, reads short when nearly empty.
- [ ] **Step 2: Run, implement, run.** `npm run watch:test`. Expected: FAIL, then PASS.
- [ ] **Step 3: On the watch,** add serial commands `volume <0-100>` and `stream-test` (a tone written in 100 ms pieces with one 400 ms gap). Expected: heard with one gap, no clicks, `played` equal to what was written; tapping still echoes, now also ending by itself after 0.8 s.
- [ ] **Step 4: Commit:** `Watch: play sound as it arrives, and stop recording after silence`.

---

### Task 6: The watch's side of the link, and turns

**Files:** Create `src/core/{turn.h,turn.cpp,brain.h}`, `src/board/{settings_store,pc_link}.{h,cpp}`, `watch/tests/turn_test.cpp`; modify `src/core/command.cpp` (longest line 256), `src/board/sleep.cpp`, `lyla_watch.ino`

**Interfaces:**
```cpp
enum class BrainState { Off, Connecting, Ready };
class Brain { public: virtual BrainState state() const = 0; virtual void ask(uint32_t turn, const int16_t*, size_t, bool voice) = 0; virtual void stop() = 0; virtual void answer(const std::string& id, bool accepted) = 0; };
struct BrainEvent { enum Kind { Accepted, Working, Say, SoundEnded, Confirm, ConfirmClosed, Note, Done, Lost } kind; uint32_t turn; std::string text, id; int mood; bool whole; };
class Turn { public: TurnActions update(const TurnInput& in); TurnView view() const; };  // decides; touches no hardware
```
`Turn` owns the number and these phases: Idle, Recording, Choosing, Sending, Waiting, Replying, Asking (a confirmation).

| When | It does |
|---|---|
| Tap while Idle | Record; start connecting if needed |
| Tap while Recording, or `Finished`, or 60 s | Choosing: ready → send; otherwise wait up to 1.5 s from Wi-Fi being ready, 8 s in all |
| `Nothing` | Idle, "I didn't hear anything" |
| Not reachable in time | Idle, "I can't think right now: no connection to your PC" |
| Tap while Sending, Waiting or Replying | Stop the sound and the PC, then record the next question |
| `Lost` before the last byte of the question was sent | "I couldn't reach your PC" |
| `Lost` after that, before `Done` | "I lost contact with your PC. Check there before asking again" |
| Alarm | Rings over anything; her words still appear, her voice does not come back |
| Button | As now: stops the sound, screen off. A turn already sent carries on, on the PC |

USB commands; none ever repeats a secret back:

| Send | Reply |
|---|---|
| `wifi <name in hex> <password in hex, or ->` | `ok wifi` |
| `pair <id> <key in hex> <port> <computer name> <address,address>` | `ok pair` |
| `unpair` | `ok unpair`; forgets pairing and Wi-Fi |
| `link` | `ok link paired=1 wifi=on pc=ready address=<ip> heap=<n> lowest=<n>` |

- Connect to the address that worked last, then the others from setup, then `<computer name>.local`. Retry after 1, 2, 4 and then every 8 s.
- Wi-Fi is on while the screen is on or a turn is running, and off before sleep. `WiFi.persistent(false)`: the only copy of the password is in `settings_store`.
- The link's task runs on core 0 with priority 3: above her head (2), below sound (5). It hands events to the main loop through a queue and writes sound straight to `streamWrite`.
- Until paired, tapping echoes as in stage 1.

- [ ] **Step 1: Write the failing `Turn` tests,** one per row of the table, plus: events from an older turn change nothing; the screen counts as busy in every phase but Idle; `millis()` wrapping mid-turn; `Done` arriving before the sound has finished playing keeps Replying until it has.
- [ ] **Step 2: Run, implement, run.** Expected: FAIL, then PASS.
- [ ] **Step 3: Write `pc_link`** and build. Expected: no warnings from our files.
- [ ] **Step 4: On the watch,** against a small Electron script using `startWatchServer` and a stand-in assistant: 20 questions in a row, 10 sleep cycles, and Wi-Fi dropped at each phase (switch the hotspot or router off). Expected: every outcome as in the table; `lowest` stops falling after the first few turns.
- [ ] **Step 5: Commit:** `Watch: ask the PC and play its answer`.

---

### Task 7: What you see on the watch

**Files:** Create `src/ui/{confirm_view,quick_panel}.{h,cpp}`; modify `src/ui/home_screen.{h,cpp}`, `src/core/head_player.{h,cpp}`, `watch/tests/head_player_test.cpp`, `lyla_watch.ino`

- **Top right:** `PC` or `OFF` before the battery. **Bottom:** her words, up to 4 lines at the 24-point font, each sentence shown when its sound starts, gone 4 s after the last. Text-only replies stay 3 s plus 60 ms a character, and longer ones scroll by dragging **(my call)**.
- **Her:** thinking pose while Waiting or Working; the `say` mood while that sentence plays.
- **Confirmation:** the message with Decline and Confirm, each at least 60 px high. With `whole:false`, only Decline and "Answer this one on your PC". A tap elsewhere does nothing. It closes when answered on the PC.
- **Swipe down:** volume (five steps), mute, and the link's state in words. Saved in `settings_store`.
- **Left over from stage 2, fixed here:** a mood fades through closed eyes (change the mood during a blink) instead of dropping at once when she leaves idle; the mouth is reset when the screen turns off; remove `homeHasHead()` if still unused; a button press just before sleep no longer leaves the screen dark when an alarm wakes it.

- [ ] **Step 1: Write the failing tests:** a new mood starts only on a picture whose eyes are closed, within 0.5 s, from any pose; and a `PowerState` test for the button and alarm case. **Step 2: Run, implement, run.** Expected: FAIL, then PASS.
- [ ] **Step 3: On the watch:** all four, using serial commands `say <text>` and `ask-test` to show them without a PC. Check `head` still reports at least 13 pictures a second with four lines of text up.
- [ ] **Step 4: Commit:** `Watch: her words, confirmations and volume`.

---

### Task 8: Settings → Watch, and the whole thing

**Files:** Create `electron/main/watch/{usb,index}.ts`, `src/ui/components/WatchSection.tsx`, `tests/watchUsb.test.ts`; modify `electron/main/index.ts`, `electron/preload/index.ts`, `shared/types.ts`, `src/ui/components/SettingsModal.tsx`, `watch/README.md`, `docs/ARCHITECTURE.md`, `README.md`

**Interfaces:**
```ts
export interface WatchStatus { enabled: boolean; paired: boolean; connected: boolean; usb: boolean; problem: string }
// preload: getWatch(), setWatchEnabled(on), setupWatch({ wifiName, wifiPassword }), forgetWatch(), onWatch(cb)
export function setupLines(wifi: { name: string; password: string }, pairing: Pairing, port: number, computer: string, addresses: string[]): string[]; // throws in plain words
export type UsbSend = (lines: string[]) => Promise<string[]>;
```
- The page acts at once, not on Save. "Set up" sends the clock's time, Wi-Fi and a new pairing over USB, turns the link on, then waits up to 30 s for the watch to connect and says so.
- The USB helper finds a port by USB id `303A:1001`. Lines go to PowerShell through its standard input, never its arguments, and open the port with DTR on and RTS off (RTS resets the chip). More than one watch: ask to unplug the others.
- The page says: the watch needs 2.4 GHz Wi-Fi; Windows may ask about the firewall, allow private networks only; if the watch can't connect, check that this Wi-Fi is set to Private in Windows; that anyone holding a lost watch could read its Wi-Fi password; and which of speech-to-text and ElevenLabs is missing.
- **Forget watch** asks first, drops the connection, deletes the pairing, turns the link off, and clears the watch too if it is on USB. If it isn't, say that the Wi-Fi password is still on the watch.
- The Wi-Fi password is not stored on the PC.

- [ ] **Step 1: Write the failing tests:** `setupLines` for a name with spaces and emoji, an open network, a name over 32 bytes, a password under 8 or over 63 characters; no line over 256; an `err` reply stops the rest; no secret appears in any error or log line.
- [ ] **Step 2: Run, implement, run the whole suite, typecheck, `npm run watch:test`, `npm run watch:build`.** Expected: FAIL, then all PASS.
- [ ] **Step 3: With the user, on the real watch.** Add this list to `watch/README.md` as "Stage 3 checks" and tick a line only after seeing it:
  - Set up from the page; the watch shows `PC`
  - Ask something: her answer comes from the watch, not the PC, and both sides are in the PC's chat. Note the time from the end of speech to her first word
  - Ask on the watch about something said on the PC, and the other way round
  - Tap while she speaks; type on the PC while she speaks on the watch
  - PC muted, and a fullscreen game: she still speaks on the watch
  - Something needing confirmation: answer once on the watch, once on the PC, and once by not answering
  - Watch muted, and ElevenLabs off: the words appear. Speech-to-text off: she says what is missing
  - An answer over a minute long, without gaps or missing words
  - Wi-Fi switched off mid-reply, and again while she thinks; Lyla closed; PC asleep
  - An alarm while she answers, and one while asleep
  - Screen off, sleep, wake: the time until `PC` shows again
  - One hour of normal use and one hour asleep on battery, by voltage
  - Forget watch: it can no longer connect
- [ ] **Step 4: Update the three documents. Commit:** `Watch: set it up from Settings, and the stage 3 checks`.
- [ ] **Step 5:** One independent review of the whole branch, then ask the user about merging.

## Not proven yet

- The watch and Electron connecting to each other (each was checked alone): Task 1.
- Internal memory with Wi-Fi, encryption and her head together: Task 1. This is the likeliest thing to change the plan.
- Finding the PC by name, and the battery cost of Wi-Fi: Tasks 1 and 8.
