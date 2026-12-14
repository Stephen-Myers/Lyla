# Phase 5: LYLA speaks up on her own

Written 2026-12-13. Builds Phase 5 of `docs/COMPANION_PLAN.md` (Part 4, "Proactive engine").

## Intent

LYLA is a companion on the second monitor. Today she speaks only when spoken to. This phase lets her speak up on her own: a remark about what you're doing ("that build error again?"), a welcome back, or a random thought from memory ("how's the Japanese course going?").

She has to stay cheap and quiet enough to leave running all day. A companion who nags, interrupts, or costs money every minute gets turned off.

## Goals

- She notices moments worth a remark: switching to an app, a long stretch in one app, coming back after being away, the first time at the PC in the morning or evening, an error in a window title, and now and then a random thought.
- She can glance at the screen to see what's going on, using a **local** vision model. Screenshots never leave the PC.
- Most moments end with her staying quiet. Speaking is the exception.
- When she does speak, the remark sounds like her normal chat replies.
- She learns which kinds of remarks you engage with and which you brush off.
- The Proactivity slider controls how often she speaks up. At 0 she never does.

## Non-goals (this phase)

- The $/day cost meter (next, separately).
- Quiet hours. Do Not Disturb covers this for now.
- Glancing on a timer, or watching continuously.
- Cloud vision for glances.
- A status display for whether the local model is reachable. If it isn't, she stays quiet and logs why.
- Changes to on-demand vision ("look at my screen"), which keeps using the configured vision provider.

## Anti-goals (failure even if it technically works)

- She talks during a reply, a call, a fullscreen game, or Do Not Disturb.
- A screenshot, or the model's raw reading of one, goes to the cloud when she stays quiet.
- She repeats herself, or talks so often you mute her.
- Glances cause noticeable stutter, or keep 9 GB of graphics memory held all day.
- She glances at, or comments on, an app on the vision exclusion list.

## What exists today (what this builds on)

- **`announce()`** (`core/assistant.ts`) posts a message to chat and the overlay bubble. It speaks only when she is idle, and holds the message if a reply is in progress. It does **not** save the message to the conversation (`persist()`), so plugin notices are not remembered.
- **Quiet mode** (`electron/main/companion.ts`) polls the foreground window every 3 s (`inspector.getForegroundWindow()`, which gives title, process name and bounds). It turns quiet for Do Not Disturb, a busy mic, or a fullscreen app that isn't on the allow list. It also pauses vision on lock and sleep (`powerMonitor`). Mute is separate: it silences speech only.
- **Screen capture** (`vision/ScreenManager.ts`): `captureActiveWindow()` checks privacy (vision enabled, not paused, display and app exclusions) and captures. It then always runs `interpret()` with the configured vision provider, which for this user is the cloud (OpenAI). That provider also sets the chat's "latest visual context". `CaptureResult.hash` is a sha256 of a 64-px thumbnail, so it only matches when the screens are pixel-identical. `preprocessWithElectron` prepares an image for a model.
- **Local models:** Ollama runs at `config.memory.ollamaUrl` (default `http://127.0.0.1:11434`). On this PC it has `gemma4:12b`, which reads images.
  - Measured on a 1600×900 test screenshot: about 3 s warm, and about 45 s from a cold load.
  - The model holds about 9 GB of a 16 GB RTX 4080 SUPER while loaded. Ollama unloads it after 5 idle minutes by default (`keep_alive`).
- **Memory:**
  - Episodes have `openThreads` (things the user said they'd come back to).
  - `memory.recall(query)` returns relevant facts, and `core_memory` holds the user's core notes.
  - A `meta` key/value table exists, with get and set helpers around `core/memory.ts:922`.
- **Personality:** `personality.proactivity` (0–100, default 50) exists in config but only changes her personality description. **It isn't in the Settings UI.** Humor, sarcasm and verbosity are, as sliders in the Personality section.
- **Main model:** this user runs OpenAI (Responses API). `backgroundLlm()` gives the cheaper background model when one is set.

## Approaches considered

| | Who looks | Who decides to speak | Who writes the remark | Trade-off |
|---|---|---|---|---|
| **A (chosen)** | gemma4 (local) | gemma4 (local) | main chat model | Screenshots stay local. The many "stay quiet" decisions cost nothing. The cloud sees one short line only when she speaks, and the remark sounds like her. |
| B | gemma4 | gemma4 | gemma4 | Costs nothing and nothing leaves the PC, but her spontaneous remarks come from a weaker model and may not sound like her. |
| C | gemma4 | cloud model | cloud model | Sharper judgment, but every glance's description goes to the cloud and costs money, including the many times she stays quiet. |

The user picked **A**.

## How it behaves

The pipeline is: **trigger → gate → (glance) → decide → write → deliver → learn**.

### Triggers (no model call)

Each trigger has a kind (used for learning) and a topic key (used for cooldowns).

| Kind | Fires when | Topic key | Glances? |
|---|---|---|---|
| `app_switch` | A different app is in front and stays in front for 2 min | the app's process name | yes |
| `long_stretch` | The same app has been in front for 45 min. Fires once per stretch; switching away and back starts a new stretch. | process name | yes |
| `error_title` | The foreground title matches `error`, `failed`, `exception`, `crash`/`crashed` or `not responding` (whole words, any case) | process name + title | yes |
| `back` | Keyboard and mouse were idle for 10+ min (`powerMonitor.getSystemIdleTime()`), or the PC was locked or asleep for 10+ min, and now there's input again | `back` | no |
| `time_of_day` | The first input of the day in the morning (05:00–11:00) or evening (17:00–22:00), local time. Once per window per day. | `morning` / `evening` | no |
| `musing` | A timer every 20–60 min (random each time) | the memory item chosen (see below) | no |

For `error_title`, the same title never fires twice in a session.

For **musings**, she picks a topic from memory: an open thread from a recent episode, or a fact that isn't marked sensitive. She prefers items she hasn't raised before, and that choice is the topic key.

### Gate (no model call): drop the trigger unless all of these hold

- Proactivity is above 0.
- Not in quiet mode (Do Not Disturb, mic in use, fullscreen not on the allow list). Mute doesn't block remarks; it only keeps them silent.
- She is idle: no reply in progress, not listening, not speaking, no confirm pending.
- You haven't sent her a message in the last 5 min. While you're actively chatting, she doesn't change the subject.
- No keyboard or mouse input for the last 3 s, so she doesn't pop up mid-keystroke.
- The **budget** allows it:
  - At least 10 min since her last remark.
  - No more than N remarks in the last 60 min. N is a straight line through 1/hour at proactivity 1, 2 at 50, and 6 at 100.
  - The topic key wasn't used in the last 3 hours.
- The **learned weight** for the trigger kind passes a dice roll (see Learn). A weight of 1 always passes.

Triggers are never queued. If the gate says no, that moment is gone.

### Glance (only for screen triggers, and only if allowed)

- She captures the active window, using the same privacy checks as `captureActiveWindow()`: vision enabled, not paused, display and app exclusions. If capture isn't allowed, or `companion.localModel` is empty, the trigger goes ahead **without** an image, using the app name and title.
- **She doesn't use the cloud vision provider** and doesn't touch the chat's "latest visual context". This needs a new capture path in `ScreenManager` that skips `interpret()`. While she glances, the vision indicator shows LOOKING, as it does for on-demand looks.
- **Change check:** keep a small grayscale thumbnail of the last glance per app. If the new one is nearly the same (a tolerant pixel compare, not the exact `hash`), drop the trigger.
- The image is downscaled before it goes to gemma, using the existing prepared-image step (1600 px longest edge, JPEG).

### Decide (local, gemma4)

One call to Ollama `POST /api/chat` on `companion.localModel`, with:
- `format`: a JSON schema
- `keep_alive: "1m"`, so the 9 GB frees soon after
- a 120 s timeout, which covers a cold load

The input is:
- the trigger (kind, app, title, how long in the app, or how long away)
- the image, when there is one
- the local time
- up to 5 relevant memory facts, plus the user's name and preferred name
- her last 3 remarks with their times, so she doesn't repeat herself

The output is `{ "speak": boolean, "about": string }`. `about` is one plain line on what's worth saying and why: what she saw, or what thread she wants to raise. The prompt tells it that staying quiet is the normal answer.

If Ollama is unreachable, the model is missing, the call times out, or the reply isn't valid JSON, she stays quiet. Log a warning, at most once every 10 minutes.

For screen triggers, after the decision she re-checks that the same app is still in front. If it isn't, she drops the remark, because the moment passed.

### Write (main model)

Only when `speak` is true. One call to the main chat model (`this.llm`, the same one that writes her replies) with:
- her normal persona and core-memory system prompt
- a user-turn instruction: "You noticed: {about}. Say it to the user in one or two short sentences, in your own voice, unprompted. Don't mention screenshots, models, or that you decided to speak."

The only thing about the screen that reaches the cloud is `about`, one line. No tools and no streaming. If this call fails, drop the remark and log it.

### Deliver

- The remark is posted like `announce()`, in chat and the overlay bubble, and spoken only if voice is on, she's idle and not muted or quiet. It is also **saved to the conversation** (`persist()`), so she remembers it, the episode learner sees it, and it survives a restart.
- She re-checks the gate's quiet and idle conditions right before posting. If you started talking in the meantime, it's dropped.
- The message records its trigger kind and topic, so replies can be credited to it.

### Learn

- Each trigger kind has a weight, default 1.0, clamped to the range 0.2–1.0. Weights are stored in the memory `meta` table under one key (for example `proactive_weights`, as JSON).
- **You reply within 3 min:** +0.1.
- **No reply within 3 min:** −0.05.
- **A reply that brushes her off within 3 min** ("not now", "later", "stop", "shh", "be quiet", "not interested"; a simple phrase match, and only for replies of 6 words or fewer, so "I'll fix it later" in a longer reply doesn't count): −0.3, and that topic key gets a 24 h cooldown.
- The weight is the chance the gate lets that kind through. A kind she keeps getting brushed off on fades to about 1 in 5, and comes back as you engage again.
- "Topics already raised" (for musings) are stored in `meta` too.

## Settings

- **Personality:** add a **Proactivity** slider next to Humor, Sarcasm and Verbosity, with help text: "How often she speaks up on her own. 0 = never."
- **Companion:** add a **Local model for glances** text field (`companion.localModel`, default `gemma4:12b`). It uses the existing Ollama address (`memory.ollamaUrl`). If it's empty, she never glances or decides, so she doesn't speak up on her own. The help text says so.
- The tray's **Pause vision** pauses glances (via the privacy check). **Do Not Disturb** stops remarks entirely. **Mute** keeps remarks silent.

## Constraints

- Everything new that can be pure is pure and unit-tested with an injected clock: trigger detection, gate, budget, weights, topic choice and change check. The house pattern is `electron/main/companionRules.ts` with `tests/companion.test.ts`.
- No new dependencies. Ollama is reached with `fetch`, as in `core/embeddings.ts`.
- On the mock provider (`llm.provider === 'mock'`), the engine is off.
- Config changes go through `mergeConfig` with defaults, as other sections do.
- Each glance logs one `info` line with the trigger, whether she spoke, and timings. It never logs the image or `about`, unless debug logging is on.

## Calls made while writing this (not discussed; correct if wrong)

- **One trigger at a time.** While one is being looked at, decided or written, new triggers are dropped, not queued.
- **`back` and `time_of_day` at the same moment** count as one trigger, `time_of_day`, which already implies a return.
- **LYLA's own windows** (main window, overlay) never count as an app switch or a stretch, and never reset one.
- **A musing with nothing in memory to raise** is skipped.
- **"Ignored" counts only if you were at the PC.** The −0.05 applies only if there was keyboard or mouse input during the 3 min after the remark. A remark made just before you walked away doesn't count against her.
- **With the overlay turned off,** remarks still go to the chat and are spoken.
- **Existing installs** keep proactivity at its stored value (50 here), so she starts speaking up about twice an hour after the update.
- **`keep_alive` of 1 minute** frees graphics memory soon after a glance. The cost is a reload, roughly 10–45 s, on most glances, which is acceptable for unprompted remarks.

## Left to the builder

- Where the engine lives. A likely shape: a pure `core/proactiveRules.ts`, plus an engine class owned by `LylaAssistant`. `companion.ts` feeds it each poll: foreground window, idle seconds, quiet state, and lock/unlock events. Any shape that keeps the rules testable is fine.
- The exact decide and write prompts, the JSON schema, and the change-check tolerance.
- How the delivered message carries its trigger kind and topic (a field on `ChatMessage`, or a map kept by the engine).
- Whether the gemma call goes through the Ollama native API or `/v1/chat/completions`. The native one supports `keep_alive` and schema `format` directly.

## Changes after review (2026-12-13)

- **Waiting for a lull.** A trigger whose only blocker is the 3 s typing lull waits up to 60 s for one, instead of being dropped. "Back" and "time of day" fire on the first input, so without this they could never get through. The weight roll happens once per trigger, not on every sample while it waits.
- **5 minutes between local decisions.** Each decision may reload the 9 GB model, so triggers within 5 minutes of the last one are dropped.
- **Declined musings.** A musing topic counts as raised once gemma has considered it, spoken or not.
- **Excluded apps.**
  - Glance triggers for an app on the exclusion list are dropped.
  - Other triggers go ahead without the app name or title.
  - Glances also respect excluded displays.
- **Busy.** Only listening, thinking, speaking or working count. An error state no longer silences her.
- **Typed "stop"** after a remark counts as a reply, so as a brush-off.
- **Learning.** A remark that opens a new conversation starts learning from the one that ended, as a typed message does.
