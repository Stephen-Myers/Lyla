# LYLA → Desktop Companion: Audit and Plan

Written 2026-12-07 from a full read of the code at commit `0e97608`. All 133 tests pass today.

The goal: LYLA lives on the second monitor as a companion (think Hakko AI, Desktop Companion, Kindroid). She sees what you're doing, talks about it or about random things, remembers you over weeks and months, and stays cheap and quiet enough to leave running all day.

LYLA is **already a desktop app** (Electron + React). What's missing is the *companion shell*: an overlay window, a tray icon, auto-start, voice input, and a reason to speak up on her own. That's Part 3. First, what's in the code now.

---

## Part 1: Findings

### 1A. Bugs to fix first

| # | Problem | Where | Why it matters |
|---|---------|-------|----------------|
| 1 | **The Anthropic provider drops tool results.** It keeps only `user`/`assistant` messages and drops `content` blocks, so Claude never sees what a tool returned. It also sends an empty assistant turn where the tool call was. *Verified* with a script: the request after a tool call contains only `[user, assistant ""]`. | `ai/llm/provider.ts:210-212` | Every tool turn on Claude (time, screen capture, memory recall) is broken or made up. Tests only cover OpenAI and mock. |
| 2 | **`open_application` can inject shell commands.** It runs `cmd /c start "" <text from the model>`. `cmd` reads `&` and `\|`, so an app name like `notepad & del ...` runs a second command. `computer_control` is auto-allowed. Screen vision puts on-screen text into the model's context, so a webpage could steer this. | `tools/builtin.ts:83-85` | A security hole, and a companion that watches your screen all day makes it worse. Fix: use `shell.openExternal` for URLs. For apps, resolve the name against an allowlist or the Start Menu, then use `shell.openPath` or `execFile` with no `cmd`. |
| 3 | **`memory_forget` matches substrings.** "Forget a" removes every memory that contains the letter "a". The confirm prompt shows the query, not which memories match or how many. | `core/memory.ts:89-101` | One misheard command can wipe most of memory. |
| 4 | **Visual context never expires.** After one screen look, every later prompt in the session includes "Latest visual context (what you last saw)", hours later too. The system prompt also says "When a visual context is present, you have looked at the screen." | `vision/ScreenManager.ts:283`, `core/assistant.ts:485-490` | She answers questions about your screen from a stale capture. Add a TTL (about 2 min) and a timestamp ("seen 40 min ago"). |
| 5 | **Two copies can run at once.** There's no `app.requestSingleInstanceLock()`, so two processes can write the same memory JSON and overwrite each other. | `electron/main/index.ts` | Gets likely once auto-start exists. |
| 6 | Confirm prompts are never cancelled. The 60 s timeout timer isn't cleared, and Stop doesn't resolve or clear pending confirms, so the banner stays up after Stop. | `core/assistant.ts:693-707`, `288-307` | Small, but you'll notice it. |
| 7 | The default Claude model is `claude-sonnet-4-20250514`, which Anthropic retired on 2026-06-15. | `config/llmDefaults.ts:6`, `ai/llm/provider.ts:230`, `vision/understand/anthropic.ts:12` | Default to `claude-opus-5-5`, replace stored retired IDs, and stop sending `temperature` (current models reject it). |
| 8 | **Memory and logs go to the wrong folder.** `core/memory.ts` and `core/logging.ts` call `require('electron')`, which fails silently in the ES-module build, so both fell back to `<working folder>/data/` instead of `%APPDATA%/lyla`. In a packaged install that folder may not be writable. *Found while fixing #3.* | `core/memory.ts:23-32`, `core/logging.ts:33-53` | Main passes the user-data folder explicitly. On first run, memories found at the old location are copied over. |

**Status:** items 1–8 were fixed in Phase 0 on 2026-12-07, with tests in `tests/phase0.test.ts`.

### 1B. Performance

| Problem | Where | Cost | Fix |
|---------|-------|------|-----|
| **A full snapshot goes over IPC for every streamed token.** `emitSnapshot()` copies all messages, activities, telemetry, and vision state, and Electron serializes all of it for each token. `setState('speaking')` also fires an IPC event per token. | `core/assistant.ts:509, 516` | Total work is O(history × tokens). A 500-token reply in a 200-message chat means 500 full-history serializations. In the renderer, each one re-renders the whole `App`, and `ChatPanel` rebuilds a join of every message (`ChatPanel.tsx:21-24`). | Tokens already go out on the `STREAM` channel, so apply them there. Throttle snapshots to about 10/s. Split the snapshot into slices (messages, telemetry, vision, activities) and send only the slice that changed. Emit `state` only when it changes. Wrap the panels in `React.memo`. |
| **Every telemetry tick re-sends the whole conversation.** The 5 s telemetry timer emits a full snapshot, and it keeps running while the window is minimized. | `core/assistant.ts:222-224, 729-736` | The whole UI re-renders every 5 s, all day. | Send telemetry on its own small channel, and pause it when the window is hidden. |
| **Every active-window check starts `powershell.exe` and compiles C#** (`Add-Type`). One screen capture does this twice (`ScreenManager.ts:148`, then `capture/electron.ts:115`). Visual-context mode runs it every 10 s. | `vision/window/windows.ts:53` | Roughly 0.3–1 s of CPU per call, with a visible spike. Too heavy for a companion that keeps an eye on the screen. | Call `user32` through FFI (`koffi`, a few µs per call), use the `get-windows` package, or keep one PowerShell process running and send it requests. |
| **The capture pipeline round-trips through disk.** It encodes a full-resolution PNG, writes it, reads it back, decodes, resizes, and encodes JPEG. | `vision/capture/electron.ts:231-235`, `vision/preprocess/electron.ts:10` | Each look writes several MB on a 4K screen and runs two extra codec passes. | Resize the `NativeImage` in memory and encode JPEG/WebP once. Save to disk only in debug mode. |
| **Capturing one screen grabs all of them.** `grabDisplayImage` asks for every screen at full size, then picks one. | `vision/capture/electron.ts:200-216` | With two monitors, half the capture work is thrown away. | Request only the needed `display_id`, or capture all screens once and reuse the result for "look at both". |
| **Looking at the screen takes two model calls.** A vision model writes a JSON description, then the chat model answers from that text. | `ScreenManager.interpret` | Twice the latency and cost, and the chat model never sees the pixels. | When the chat model accepts images (Claude, GPT-4o class), put the image in the chat turn and make one call. Keep two calls for local text-only models. |
| **Speech starts only after the whole reply is done,** and the full MP3 crosses IPC as base64. The avatar goes back to idle when the audio is *handed off*, not when playback ends. | `core/assistant.ts:412-438`, `useVoicePlayback.ts:28-31` | Seconds of silence before she speaks, and the avatar's mouth is out of sync. | Send TTS a sentence at a time (ElevenLabs streaming/WebSocket), send `Uint8Array` instead of base64, and have the renderer report `playback-start`/`playback-end`. |
| **No prompt caching.** The system prompt is rebuilt on every loop step, with memories and visual context in the middle. | `core/assistant.ts:473-493` | You pay full input price every step, for every proactive check. | Put the stable parts (persona, rules, tools) first with `cache_control`. Put changing parts (memories, screen, time) last or in the newest user turn. |
| **Each memory write rewrites the whole file,** synchronously, pretty-printed, and non-atomically. | `core/memory.ts:62-69` | Blocks the main thread, and a crash mid-write corrupts memory. | Moving to SQLite (Part 2) fixes this. As a stopgap: write to a temp file, then rename. |
| Idle rendering cost: `backdrop-filter` blur and an always-on `pulse-ring` animation | `styles.css:82, 169, 216` | Small, but it runs 24/7 on a second monitor. | Pause animations when the window is hidden or idle. Drop blur in overlay mode. Profile in DevTools before and after. |
| Tool schemas are converted from Zod again on every loop step | `tools/types.ts:61-71` | Small | Cache them; invalidate when a plugin registers or unregisters. |

**Status (Phase 1, 2026-12-07):** done: snapshot throttling (at most one per 80 ms, history capped at 300 messages in RAM), state events only on change, a separate telemetry channel paused while the window is hidden or minimized, `React.memo` panels, one long-running PowerShell helper for the active window (about 5 ms per lookup after the first, down from about 250 ms), in-memory captures (PNG files only with "Save screenshots to disk"), prompt caching for Anthropic (stable system block marked, per-turn memories and screen after it, automatic caching of the conversation), cached tool schemas, atomic memory saves, and paused or reduced animations. Tests are in `tests/performance.test.ts`.
Not done: **one-call vision** is deferred, because OpenAI tool results cannot carry images, so it needs the capture tool to hand the picture back as a user turn; it fits better with Phase 5's ambient vision. **Capturing one screen** is not possible with Electron's `desktopCapturer`, which always renders every screen; a native capture library would be needed. **Speech streaming** belongs to Phase 4.

### 1C. Data that builds up and is never cleaned up

You asked about garbage. Right now **nothing is ever cleaned up automatically**:

| What | Where | How it grows | Cleanup today |
|------|-------|--------------|---------------|
| Screen captures | `%APPDATA%/lyla/vision-captures/*.png` | One full-resolution PNG per look, several MB each on 4K | **None** |
| Log files | `%APPDATA%/lyla/logs/lyla-YYYY-MM-DD.log` | The date is fixed at startup, so an app left running for a week writes one ever-growing file | Manual "clear logs" only |
| Corrupt-config backups | `lyla-config.json.corrupt-*.bak` | One per repair | **None** |
| Chat history in RAM | `LylaAssistant.messages` | Unbounded, and every snapshot copies it | **None** until restart |
| Memory entries | `memory/lyla-memory.json` | No expiry and no dedupe (say "remember I like coffee" twice and you get two entries). The `short`/`session`/`task` kinds are defined but never used. | **None** |
| Last capture | `ScreenManager.lastCapture` | One entry, held forever | Never released |

**Fix: one `Janitor` service.** It runs at startup, every few hours, and when the PC is idle:
- Captures: don't save by default. In debug mode keep the newest 50, or 24 h.
- Logs: rotate when the date changes or the file passes 10 MB, and keep 14 days.
- `.bak` files: keep the newest 3.
- Chat history in RAM: cap it. Older turns live in the database (Part 2).
- Memory: consolidation and decay (Part 2).
- Add a **Settings → Storage** page that shows how much space each category uses and has a Clear button for each.

**Status:** the `Janitor` (`core/janitor.ts`) and Settings → Storage shipped in Phase 1. It runs at startup, every 6 hours, and after Settings are saved. Captures, logs, and `.bak` files follow the rules above; memory is measured but only changes through "forget" until Part 2.

---

## Part 2: Memory

### How it works today

- **One JSON file** of entries (`core/memory.ts`). The only write path is the `memory_remember` tool, which asks you to confirm first, and every entry is saved as `kind: 'long', importance: 70`.
- **Retrieval is substring scoring.** Your whole last message is split on spaces, and each word that appears in an entry adds a point. Words like "I", "a", "the", and "what" match almost everything, so the top 6 are mostly noise. Those 6 go into the system prompt.
- **Conversations are not saved.** Restart LYLA and she forgets everything except what you explicitly told her to remember.
- **The context window counts messages, not tokens** (`slice(-24)`), and tool results count toward the 24. A few screen looks (each one a big JSON description) push the actual conversation out within minutes.

So today she has a *notepad*, not memory. A companion needs her to remember what you talked about last Tuesday without being told to.

### Reference: how Kindroid does it

Kindroid splits memory into **persistent** memory (backstory plus "key memories", always in the prompt, sharing a token budget with recent chat) and **retrievable** memory (journal entries recalled by keyphrase, at most 3 per message, capped around 500). A brain icon shows which memories it's using right now. Hakko AI advertises memory that carries across sessions and games. Both match the layered design below.

### Proposed design: five layers

```
┌──────────────────────────────────────────────────────────────┐
│ 1. CORE (always in prompt, ~1–2k tokens, user-editable)       │
│    who you are · LYLA's backstory · relationship · current    │
│    goals. LYLA proposes edits; you approve.                   │
├──────────────────────────────────────────────────────────────┤
│ 2. WORKING (the context window, token-budgeted)               │
│    last N turns verbatim + a rolling summary of earlier       │
│    today. Tool results collapse to one line after use.        │
├──────────────────────────────────────────────────────────────┤
│ 3. EPISODIC (every conversation, saved)                       │
│    raw messages → session "episodes": date, summary, topics,  │
│    mood, open threads ("going to try the Japanese course").   │
├──────────────────────────────────────────────────────────────┤
│ 4. SEMANTIC (facts)                                           │
│    atomic facts pulled from episodes: "sister is named Ana",  │
│    "prefers dark roast". Each has confidence, importance,     │
│    source episode, last recalled, recall count.               │
├──────────────────────────────────────────────────────────────┤
│ 5. OBSERVATIONS (ambient, short-lived)                        │
│    "Blender, 2h", "VS Code: build failed". Rolled into        │
│    episodes; the raw entries are dropped after ~48h.          │
└──────────────────────────────────────────────────────────────┘
```

**Storage: SQLite** (`better-sqlite3`) in `userData`, in WAL mode. Tables: `messages`, `episodes`, `facts`, `observations`, `core_memory`, `forgotten` (tombstones). **FTS5** handles keyword search and **`sqlite-vec`** handles vectors. Writes are atomic and fast, and everything lives in one file you can back up. On first run, migrate the existing JSON into `facts`.

**Embeddings: local by default**, so memories never leave the machine. Options: `nomic-embed-text` through Ollama, or a small model in a worker thread via transformers.js. Cloud embeddings can be an option.

**Writing memories.** After each session, and when you go idle, a *cheap* model does three things:
1. Summarizes the session into an episode.
2. Pulls out candidate facts.
3. Compares each candidate with similar existing facts and picks **ADD / UPDATE / MERGE / NOOP**, so "likes coffee" doesn't get stored five times. When a new fact contradicts an old one, the new one wins and the old one is marked superseded. It isn't deleted, so you keep the history.

A setting controls how much freedom she gets: *auto-save everything*, or *auto-save ordinary facts but ask about sensitive ones* (health, relationships, money, anything learned from the screen), or *always ask*. Explicit "remember X" still saves immediately.

**Reading memories (retrieval)**
- Build the query from the last few turns, not just the raw last message.
- Score = semantic similarity + BM25 keyword match + recency decay + importance. Then apply MMR so results aren't near-duplicates, and fill a **token budget** instead of a fixed count.
- Add a **brain panel** in the UI, like Kindroid's, showing which memories were used this turn, each with an ✕ to forget it.

**Status (Phase 2, 2026-12-07):** built, with some changes to the design above.
- **Storage:** Node's built-in `node:sqlite`, not `better-sqlite3` or `sqlite-vec`, so there is no native module to rebuild for Electron. Full-text search uses FTS5. Vectors are stored in the database and compared in JavaScript, which is fast enough for a few thousand facts. The file is `memory/lyla.db`. The old JSON file is imported once and kept as `.migrated.bak`.
- **Built:**
  - Core notes, editable in the Brain panel.
  - Saved conversations. A session ends after 30 quiet minutes, and restarting within a session brings the conversation back.
  - A token budget for the context window (6,000 tokens), a running summary of older messages, and shortened old tool results.
  - Episodes with summary, topics, mood and open threads.
  - Fact extraction with ADD/UPDATE/MERGE/NOOP decisions to avoid duplicates, plus the save-policy setting (default: ask about sensitive facts) and a review queue.
  - Hybrid recall: meaning, keywords, recency and strength, with near-duplicates skipped and a token budget.
  - The Brain panel with in use, review, core, all facts and conversations.
  - Decay into an archive, a cap of 5,000 active facts, tombstones, and scrubbing forgotten words from saved messages.
  - Export and erase.
- **Not built yet:**
  - The observations layer, which belongs to Phase 5.
  - Weekly and monthly rollups of old episodes.
  - A setting to drop raw messages after they are rolled up (they are kept).
  - Importing an export file.
- **Embeddings:** these use `nomic-embed-text` through Ollama when it is available. Without it, recall uses keywords only, and the Brain panel says so.

### Garbage collection for memory

| Mechanism | What it does |
|-----------|--------------|
| **Decay** | `strength = importance × e^(−age/τ)`, and each recall boosts it, like spaced repetition. Below a threshold, a fact is **archived**, not deleted. Archived facts drop out of automatic retrieval but still come up if you ask "do you remember…". Pinned and core facts never decay. |
| **TTL per layer** | Observations: 48 h. The working summary lasts one session. Episodes are kept but compacted (next row). |
| **Rollups** | Daily episodes roll into a weekly summary after 30 days, and weekly into monthly after 6 months. Raw messages older than N days can be dropped once rolled up (a setting; default: keep). |
| **Consolidation ("sleep")** | When idle or overnight: summarize unprocessed sessions, extract facts, merge near-duplicates (cosine similarity > ~0.9, confirmed by the small model), resolve contradictions, prune orphan vectors, `VACUUM`. |
| **Hard caps** | For example 5,000 active facts. Past the cap, the weakest are archived first. |
| **Tombstones** | Forgetting a fact stores a fingerprint, so re-processing old episodes doesn't learn it again. "Forget X" should also scrub the matching raw messages, not just the fact. |
| **User controls** | Forget by ID from the brain panel. "Forget everything about X" **lists the matches and the count** before you confirm. Export, import, and wipe. |

---

## Part 3: Companion shell

**Stay on Electron.** Tauri would cut memory use, but the main process depends on Node and Electron throughout (`desktopCapturer`, `systeminformation`, the plugin host, Emulator AI). It would be a rewrite for little user-visible gain.

| Piece | Details |
|-------|---------|
| **Two windows** | **Overlay:** frameless, transparent, always on top, `skipTaskbar`, pinned to the display you pick (saved by display ID, and it follows display changes). Click-through everywhere except the avatar and speech bubble (`setIgnoreMouseEvents(true, { forward: true })` plus hit-testing). The avatar can be dragged. **Console:** today's full UI, opened from the tray or by clicking the avatar. |
| **Tray** | Show/hide, mute, pause vision, Do Not Disturb, quit. Closing a window hides it to the tray instead of quitting (today `window-all-closed` quits, `main/index.ts:339-343`). |
| **Lifecycle** | Single-instance lock. Start at login (`app.setLoginItemSettings`). `powerMonitor`: pause sampling on lock, sleep, and battery saver. |
| **Getting out of the way** | Detect a fullscreen app or an active meeting (Zoom or Teams with the mic on) and go quiet or hide. Make it configurable per app, since with Emulator AI you *want* her watching the game. |
| **Packaging** | electron-builder NSIS is already set up. Add an icon, `electron-updater` with GitHub Releases, and code signing (otherwise SmartScreen warns on install). Run `npm run electron:build` end to end; it isn't exercised today. |
| **Hardening** | `sandbox: true` for the renderer (`main/index.ts:94` currently disables it) and a strict CSP. |

**Status (Phase 3, 2026-12-11):** built to `docs/superpowers/specs/2026-12-11-companion-shell-design.md`, which changes the table above in three ways: LYLA never starts at login, closing the main window quits it (no hide-to-tray), and the overlay works on any monitor instead of a chosen one. Releases are unsigned. Quiet mode reads the microphone from Windows' privacy record and treats a foreground window that exactly covers a display as fullscreen; apps on the Settings allow list are exempt. Logic is in `electron/main/companionRules.ts` with tests in `tests/companion.test.ts`.

**Avatar.** Make it an original character (no existing IP). Recommendation: **VRM through `three.js` + `@pixiv/three-vrm`**. It's an open format, and VRoid Studio can produce an original LYLA model. Lip sync can come from audio amplitude (a WebAudio `AnalyserNode`), with visemes later. Expressions come from assistant state plus sentiment tags the model emits ("[smile]", stripped before TTS). Render at about 30 fps when active, about 10 fps when idle, and 0 when hidden. Keep the CSS holo as the low-power fallback. Live2D also works, but the Cubism SDK has licensing terms to check.

**Status (Phase 6, 2026-12-15):** the VRM character is built to `docs/superpowers/specs/2026-12-15-avatar-design.md`. Settings → Companion picks Orb or 3D character and copies a chosen `.vrm` to `avatar/avatar.vrm`. She shows head and shoulders in the overlay (which grows to 360×480) and the main window. She blinks, breathes and sways, her mouth follows her voice's loudness, and her face follows her state and ElevenLabs v4 tags. She draws at 30 fps when active, 10 fps idle, and not at all when hidden. three.js loads only in 3D mode. Lip-sync levels are decoded in the main window and relayed to the overlay, because the main window is often minimized. Rules are in `shared/avatar.ts`, with tests in `tests/avatar.test.ts`. Not built: walking around the desktop, cursor-following eyes, visemes, gestures, and expressions for voices without tags. Checked with the real model on 2026-12-15; Settings has a slider for her height in the frame.

---

## Part 4: Talking to you (voice + proactivity)

### Voice
1. **Push-to-talk** on the existing `Alt+Space` hotkey. Speech-to-text from local Whisper (a `whisper.cpp` or `faster-whisper` sidecar) or a cloud service.
2. **Text-to-speech a sentence at a time**, plus **barge-in**: when you start talking, her audio stops and the reply aborts.
3. Hands-free comes later: voice activity detection (Silero VAD), then a wake word (openWakeWord).
4. Optional local TTS (Piper, Kokoro) for privacy and $0 per word.

**Status (Phase 4, 2026-12-12):** push-to-talk, sentence-by-sentence speech, barge-in and playback-driven speaking state are built to `docs/superpowers/specs/2026-12-12-voice-design.md`. Alt+Space toggles recording (global shortcuts can't see a key release), Esc cancels, and recording sends on its own after 60 s. Speech-to-text goes to any OpenAI-compatible server (OpenAI by default; a local Whisper server works by changing the address). Hands-free listening is built to `docs/superpowers/specs/2026-12-12-hands-free-design.md`: a local loudness gate (headset use) opens and closes recordings, toggled in Settings or with Alt+Shift+Space. The wake word is not built yet.

### Proactive engine: "talks to me about what's on screen, or random stuff"

```
TRIGGER  →  GATE  →  LOOK  →  DECIDE  →  DELIVER  →  LEARN
(cheap)    (cheap)   (only     (small    (bubble,    (reaction
 local      local    if gate   model)    then voice)  adjusts
 events)   rules)    passes)                          weights)
```

- **Triggers** (no model call): app switch, same app for over 45 min, back from being away, morning/evening, an error dialog or "build failed" in a window title, and a random "musing" timer with jitter.
- **Gate** (no model call): Do Not Disturb rules (fullscreen, meetings, quiet hours), whether you're actively typing, and a budget from the existing **proactivity** slider (for example at most N unprompted remarks per hour, with a cooldown per topic).
- **Look**: compare a perceptual hash or a downscaled image diff with the last look, and **skip the vision model if nothing changed**. Ambient looks use a **local vision model** (Ollama: Qwen-VL, Moondream, LLaVA). Cloud vision is only for when you ask. The existing privacy exclusions apply.
- **Decide**: a small model receives the trigger, observation, relevant memories, and her last few remarks, and returns `{ speak, text, priority }`. Most of the time it returns `speak: false`, and that's intended.
- **Deliver**: a speech bubble first, then voice if Do Not Disturb is off. Reuse `announce()`'s queue so she never cuts into a reply in progress.
- **Learn**: if you reply, she counts it as engagement. If you dismiss or say "not now", that topic's weight drops. These reactions are stored as feedback facts.
- **"Random" topics** come from memory: open threads in episodes ("how's the Japanese going?"), your interests, and the date or time. **This is why memory comes before proactivity.**

**Status (Phase 5, 2026-12-13):** the proactive loop and local glances are built to `docs/superpowers/specs/2026-12-13-proactive-engine-design.md`. Triggers: app switch, long stretch, error title, back from away, morning/evening, musings from memory. The gate covers quiet mode, busy, chatting, typing, budget and topic cooldowns. A glance goes to `gemma4:12b` on Ollama, which decides whether to speak; only when it says yes does the main model write the remark from one line. Screenshots never leave the PC. Replies and brush-offs adjust a weight per trigger kind. The Proactivity slider is in Settings → Personality, and the local model in Settings → Companion. Rules are in `core/proactiveRules.ts`, with tests in `tests/proactive.test.ts`. Not built yet: quiet hours, and keeping the budget across restarts.

**Status (cost meter, 2026-12-14):** built to `docs/superpowers/specs/2026-12-14-cost-meter-design.md`. Every paid call is counted by purpose (chat, memory, remarks, plugins, vision, speech-to-text, voice) in the `usage_daily` table, from the usage the providers report. Settings → Usage shows today, the last 7 days and this month, priced with prices the user enters, and an optional daily limit that silences her unprompted remarks until midnight. Local models are not counted. Code in `core/usage.ts`, tests in `tests/usage.test.ts`.

**Cost control:** a model routing table (main model for conversation; a small model for gating, summaries, and fact extraction; local embeddings), prompt caching, and a **$/day meter** in Settings.

---

## Part 5: Roadmap

| Phase | Scope | Size | Depends on |
|-------|-------|------|------------|
| **0. Correctness and safety** ✅ | Bugs 1–8 from Part 1A, plus tests for the Anthropic tool round-trip and `open_application` input | Done 2026-12-07 | — |
| **1. Performance and janitor** ✅ | Snapshot slicing and throttling, telemetry channel, FFI window lookup, in-memory capture pipeline, one-call vision for multimodal models, the `Janitor` and Storage page, React memo, pausing CSS when idle (one-call vision and single-screen capture deferred, see 1B) | Done 2026-12-07 | 0 |
| **2. Memory v2** ✅ | SQLite with JSON migration, saved conversations, token-budgeted context with a rolling summary, episodes, fact extraction with dedupe and a review queue, hybrid retrieval, brain panel, consolidation job and decay (rollups and import deferred, see Part 2) | Done 2026-12-07 | 1 |
| **3. Companion shell** ✅ | Overlay window on any monitor, tray, quiet mode (fullscreen, mic, Do Not Disturb), power pauses, sandbox and CSP, icon, installer, auto-update. Auto-start, hide-to-tray and code signing dropped by choice (see Part 3) | Done 2026-12-11 | 0 |
| **4. Voice** | Push-to-talk STT, sentence-by-sentence TTS, barge-in, playback events driving the avatar, then VAD | Push-to-talk, sentence TTS, barge-in, playback events built 2026-12-12; VAD next | 3 |
| **5. Proactive engine** | Triggers, gate, change detection, local ambient vision, decide/deliver/learn loop, cost meter | Done: proactive loop and local glances 2026-12-13, cost meter 2026-12-14 | 2, 3 |
| **6. Avatar** ✅ | VRM character, lip sync, expressions, idle animations, low-power mode, height slider | Done 2026-12-15, checked with the real model | 3, 4 |

Phase 0 and Phase 1 are cheap and make everything after them cheaper to run. Memory comes before proactivity because she needs something to talk about. The overlay comes before the avatar because the avatar needs a place to live.

### Decisions needed from you
1. ~~**Ambient vision: local or cloud?**~~ Local: `gemma4:12b` looks and decides, the main model writes the line (2026-12-13).
2. **How freely she saves memories:** auto, auto except sensitive facts, or always ask.
3. ~~**Avatar:** VRM 3D, Live2D 2D, or keep the holographic orb.~~ VRM 3D, an original LYLA made in VRoid Studio (2026-12-15).
4. **Main chat model and provider.** This decides whether one-call vision and prompt caching apply.
