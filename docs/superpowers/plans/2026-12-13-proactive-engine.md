# Proactive Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** LYLA speaks up on her own. Local triggers and a gate pick the moment, gemma4 on Ollama glances at the screen and decides, the main chat model writes the line, and she learns from how you react.

**Architecture:**
- Pure rules (`core/proactiveRules.ts`) cover trigger detection, the gate and budget, weights, the brush-off test, the screen-change check and musing topics. All of them take an injected clock.
- A local-model call (`core/proactiveModel.ts`) asks Ollama whether to speak.
- `ScreenManager.glance()` captures the active window without the cloud vision provider.
- `ProactiveEngine` (`core/proactive.ts`) runs trigger → gate → glance → decide → write → deliver → learn through injected deps. `LylaAssistant` owns it, and `companion.ts` feeds it one sample on every 3 s quiet-mode poll.

**Tech Stack:** Electron 35, TypeScript, React 19, Vitest (node), `node:sqlite` memory, Ollama HTTP API via `fetch`.

**Spec:** `docs/superpowers/specs/2026-12-13-proactive-engine-design.md`

## Global Constraints

- **Timings:**
  - switch settles: **2 min**
  - long stretch: **45 min**
  - away: **10 min**
  - musing timer: random **20–60 min**
  - morning **05:00–11:00**, evening **17:00–22:00**, local time
- **Gate:**
  - proactivity > 0
  - not quiet
  - not busy
  - no user message in **5 min**
  - no input for **3 s**
  - **10 min** since her last remark
  - at most `remarksPerHour(p)` remarks in 60 min: **1 at p=1, 2 at p=50, 6 at p=100**, linear between
  - topic cooldown **3 h**, or **24 h** after a brush-off
  - learned weight vs. a random roll
- **Weights:** default **1.0**, clamped **0.2–1.0**. Replied **+0.1**, ignored **−0.05** (counts only if there was input after the remark), brushed off **−0.3**. The reply window is **3 min**.
- **Ollama:** `POST {ollamaUrl}/api/chat` with `stream: false`, `keep_alive: '1m'`, a JSON-schema `format`, and a **120 s** timeout. The model is `companion.localModel`, default `'gemma4:12b'`. An empty value turns the engine off.
- **What reaches the cloud:** only the one-line `about` string goes to the main model. Screenshots and raw readings never do.
- **Glances** never touch `lastContext`, `lastCapture`, `lastObservation` or `lastCaptureAt` on `ScreenManager`.
- **Engine off** when `llm.provider === 'mock'`.
- **No new dependencies.** Logs never contain the image or `about` unless the log level is debug.

## Review Focus

- **The user switches apps while gemma is still deciding** (a cold load takes up to 120 s): the remark is dropped and nothing is said about the old app. This is pinned in Task 4.
- **Ollama isn't running, or the model isn't pulled:** no remark, no crash, and at most one warning every 10 min. This is pinned in Task 4.
- **The PC sleeps or locks for an hour:** on return there's one `back` or `time_of_day` trigger, not a burst of stale `long_stretch` or musing triggers. This is pinned in Task 1.
- **The user sends her a message while the remark is being written:** the remark is dropped at delivery. This is pinned in Task 4.
- **A normal reply that contains "later" or "stop"** ("I'll fix it later, but yes the build broke"): it isn't a brush-off, because only short replies of 6 words or fewer count. This is pinned in Task 1.

---

### Task 1: Pure rules

**Files:**
- Create: `core/proactiveRules.ts`
- Test: `tests/proactive.test.ts`

**Interfaces:**
- Produces:
  - `type ProactiveKind = 'app_switch' | 'long_stretch' | 'error_title' | 'back' | 'time_of_day' | 'musing'`
  - `interface ProactiveTrigger { kind: ProactiveKind; topic: string; app: string | null; title: string | null; detail: string; glance: boolean }`. `glance` is true only for `app_switch`, `long_stretch` and `error_title`. `detail` is plain words, for example `"in code for 45 min"`, `"back after 25 min away"`, `"first time at the PC this morning"`.
  - `interface ActivitySample { now: number; foreground: { processName: string; title: string; processId: number | null } | null; idleMs: number; locked: boolean; ownPid: number }`
  - `class ActivityTracker { constructor(random?: () => number); observe(s: ActivitySample): ProactiveTrigger | null }`
  - `interface GateInput { now; proactivity; quiet: boolean; busy: boolean; lastUserMessageAt: number; idleMs: number; remarkTimes: number[]; topicBlockedUntil: number | undefined; weight: number; roll: number }`
  - `gateReason(i: GateInput): string | null`, where null means allowed
  - `remarksPerHour(p: number): number`
  - `type Outcome = 'replied' | 'ignored' | 'brushed_off'`
  - `adjustWeight(w: number, o: Outcome): number`
  - `isBrushOff(text: string): boolean`
  - `screensAlike(a?: Uint8Array, b?: Uint8Array): boolean`
  - `pickMusingTopic(threads: string[], facts: string[], raised: ReadonlySet<string>): { topic: string; detail: string } | null`
  - Exported constants: `SWITCH_SETTLE_MS`, `LONG_STRETCH_MS`, `AWAY_MS`, `MIN_GAP_MS`, `CHAT_HOLD_MS`, `INPUT_LULL_MS`, `TOPIC_COOLDOWN_MS`, `BRUSH_OFF_COOLDOWN_MS`, `REPLY_WINDOW_MS`

- [ ] **Step 1: Write the failing tests** in a new `tests/proactive.test.ts`, under `describe('proactive rules')`. Helper: `at(h, m = 0) = new Date(2026, 11, 13, h, m).getTime()`. Each sample is `{ now, foreground: { processName, title, processId: 50 }, idleMs: 0, locked: false, ownPid: 1 }`.

  ```ts
  it('app_switch fires once after 2 min in a new app', ...)
  // code at t0, then chrome at t0+1s:
  //   observe at +1 min → null
  //   observe at +2 min 1 s → { kind: 'app_switch', app: 'chrome', topic: 'chrome', glance: true }
  //   observe at +3 min → null
  it('the first app seen at startup is not a switch', ...)
  it('LYLA\'s own window (processId === ownPid) neither switches nor resets the stretch', ...)
  it('long_stretch fires once at 45 min in one app', ...)
  it('error_title fires for "Build failed - code" once per title; "Errors.txt" (no whole word) does not fire', ...)
  it('back fires after 10 min idle when input returns, with "back after 12 min away" in detail', ...)
  it('back fires after a lock longer than 10 min (locked samples, then an unlocked sample with idleMs 0)', ...)
  it('a sleep gap (no samples for 60 min) gives one back trigger, and no long_stretch or musing on the next samples', ...)
  it('the first input in the morning window is time_of_day, which also absorbs back', ...)
  // idle since 23:00, input at at(8) → kind 'time_of_day', topic 'morning'
  // a second input at at(9) → null
  it('musing fires between 20 and 60 min with random() = 0.5 → 40 min, only when present', ...)
  it('gateReason allows a clean case and names each blocker', ...)
  // allowed: proactivity 50, not quiet/busy, lastUserMessageAt 0, idleMs 5000,
  //          remarkTimes [], topicBlockedUntil undefined, weight 1, roll 0.99 → null
  // each of these returns a string:
  //   proactivity 0, quiet, busy, user msg 4 min ago, idleMs 1000,
  //   remark 9 min ago, 2 remarks in the last hour at p=50,
  //   topicBlockedUntil > now, weight 0.5 with roll 0.6
  it('remarksPerHour: 0→0, 1→1, 50→2, 100→6', ...)
  it('adjustWeight clamps to 0.2..1', ...)
  // (1,'replied')→1   (1,'ignored')→0.95   (0.4,'brushed_off')→0.2   (0.95,'replied')→1
  it('isBrushOff matches short brush-offs only', ...)
  // true:  'not now', 'shh', 'Later!', 'be quiet please', 'not interested'
  // false: "I'll fix it later, but yes the build broke", 'stop sign ahead of the bridge on my commute'
  it('screensAlike: mean byte diff ≤ 4 is alike; different lengths or a missing side is not', ...)
  it('pickMusingTopic prefers unraised open threads, then facts, else null', ...)
  // (['learn Japanese'], ['likes coffee'], new Set())
  //   → { topic: 'thread:learn Japanese', detail: 'open thread: learn Japanese' }
  // with 'thread:learn Japanese' raised → topic 'fact:likes coffee'
  ```

- [ ] **Step 2: Run** `npx vitest run tests/proactive.test.ts`. Expected: FAIL, because `core/proactiveRules.ts` doesn't exist.

- [ ] **Step 3: Implement `core/proactiveRules.ts`.** The rules the tests don't fully determine:
  - **Priority:** at most one trigger per `observe`, in this order: `error_title`, `time_of_day`, `back`, `app_switch`, `long_stretch`, `musing`.
  - **Present:** a sample counts as present when it isn't locked and `idleMs < 5_000`.
  - **Away start:** `now - idleMs` once `idleMs ≥ AWAY_MS`; or the first locked sample; or the previous sample's time when the gap since it is `≥ AWAY_MS`.
  - **On return (present again):** if the away time is `≥ AWAY_MS`, fire `back`, or `time_of_day` when that's due. Then restart the stretch clock and reschedule the musing timer.
  - **Musing:** fires only when present and `now ≥ nextMusingAt`, where `nextMusingAt = now + 20 min + random() * 40 min`.
  - **`app` and `topic`:** use the lowercase process name. The `error_title` topic is `app + ':' + title`.
  - **`isBrushOff`:** a reply of 6 words or fewer that matches `/\b(not now|later|stop|shh+|be quiet|not interested)\b/i`.
  - **`screensAlike`:** mean absolute byte difference `≤ 4`.

- [ ] **Step 4: Run** `npx vitest run tests/proactive.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add core/proactiveRules.ts tests/proactive.test.ts
  git commit -m "Proactive: triggers, gate, budget and learning rules"
  ```

### Task 2: Asking the local model

**Files:**
- Create: `core/proactiveModel.ts`
- Test: `tests/proactive.test.ts`, a new `describe('local decision')`

**Interfaces:**
- Consumes: `ProactiveTrigger` (Task 1); `parseJsonObject` from `core/consolidation.ts`; `linkSignals` from `vision/understand/http.ts`.
- Produces:
  - `interface DecideInput { trigger: ProactiveTrigger; image: { bytes: Uint8Array; mimeType: string } | null; localTime: string; userName: string; facts: string[]; recentRemarks: Array<{ text: string; agoMin: number }> }`
  - `interface Decision { speak: boolean; about: string }`
  - `decidePrompt(input: DecideInput): string`
  - `decideLocally(input: DecideInput, opts: { baseUrl: string; model: string; signal?: AbortSignal; fetch?: typeof fetch }): Promise<Decision>`. It **throws** on a network error, an HTTP error, a non-JSON reply, or a non-boolean `speak`. It returns `{ speak: false, about: '' }` when `speak` is true but `about` is blank.

- [ ] **Step 1: Write the failing tests.** Each uses a fake `fetch` that records the request and returns `new Response(JSON.stringify({ message: { content } }))`.

  ```ts
  it('posts to /api/chat with keep_alive 1m, no streaming, a schema and the image', ...)
  // baseUrl 'http://127.0.0.1:11434/v1/' → URL 'http://127.0.0.1:11434/api/chat'
  // body: model 'gemma4:12b', stream false, keep_alive '1m', format.type 'object'
  // body.messages[0].images[0] === Buffer.from(bytes).toString('base64')
  it('sends no images key when there is no image', ...)
  it('returns the decision', ...)
  // content '{"speak":true,"about":"the build failed on a missing price field"}' → same object
  it('treats speak with a blank about as quiet', ...)
  it('throws on HTTP 404 (model not pulled), on non-JSON content and on a missing speak', ...)
  it('the prompt carries the trigger, app, title, time, name, facts and recent remarks, and says quiet is normal', ...)
  // expect(decidePrompt(input)).toContain each of:
  //   detail, app, title, localTime, userName, a fact, a recent remark's text
  // and match /quiet/i
  ```

- [ ] **Step 2: Run** `npx vitest run tests/proactive.test.ts -t "local decision"`. Expected: FAIL, because the module is missing.

- [ ] **Step 3: Implement `core/proactiveModel.ts`.**
  - Normalize the address the same way `core/embeddings.ts:35` does: strip trailing `/`, then a trailing `/v1`.
  - Body: `{ model, stream: false, keep_alive: '1m', format: <schema: speak boolean, about string, both required>, options: { temperature: 0.4 }, messages: [{ role: 'user', content: decidePrompt(input), images?: [base64] }] }`.
  - Signal: `linkSignals(opts.signal, 120_000)`.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add core/proactiveModel.ts tests/proactive.test.ts
  git commit -m "Proactive: ask the local model whether to speak"
  ```

### Task 3: Glancing at the screen without the cloud

**Files:**
- Modify: `vision/types.ts` (`CaptureResult`), `vision/capture/electron.ts` (`persist()`), `vision/ScreenManager.ts`
- Test: `tests/vision.phase1.test.ts`, a new `describe('glance')` reusing `FakeCaptureProvider`

**Interfaces:**
- Produces:
  - `CaptureResult.thumb?: Uint8Array`: the bitmap of the 64-px-wide thumbnail `persist()` already makes for `hash`.
  - `ScreenManager.glance(): Promise<{ capture: CaptureResult; image: PreparedImage } | null>`.

- [ ] **Step 1: Write the failing tests**
  ```ts
  it('glance returns a prepared image of the active window', ...)       // result.image.bytes.length > 0
  it('glance leaves the chat\'s visual context and last capture alone', ...)
  // getVisualContext() === null and getLastCapture() === null afterwards;
  // the vision provider's analyze is never called (a vi.fn on the provider)
  it('glance returns null when vision is disabled or paused', ...)
  it('glance returns null when the active app is excluded', ...)       // active.application '1Password'
  it('glance shows LOOKING while it runs and clears it after', ...)     // getSnapshot().looking during capture
  ```

- [ ] **Step 2: Run** `npx vitest run tests/vision.phase1.test.ts -t glance`. Expected: FAIL, because `glance` is not a function.

- [ ] **Step 3: Implement**
  - In `persist()`, set `thumb: thumbnail.toBitmap()` on the result.
  - `glance()` does the following:
    1. Returns null unless `privacy.isEnabled()`.
    2. Gets `getActiveWindow(true)` and returns null without a title.
    3. Runs `privacy.canCapture` for that window and returns null if it's blocked.
    4. Captures the matching window (`listWindows` and `titlesMatch`), falling back to `captureDisplay(active.displayId)` after the display check.
    5. Sets `looking` and emits `VisionAnalysisStarted` / `VisionAnalysisCompleted`.
    6. Prepares the image with `this.prepareImage` (the existing 1600-px JPEG).
    7. Catches every error, logs it with `logger.warn('vision', …)`, and returns null.
  - It doesn't emit `UserRequestedVision` and doesn't call `interpret()`.

- [ ] **Step 4: Run** `npx vitest run tests/vision.phase1.test.ts`. Expected: PASS, with the old tests still green.

- [ ] **Step 5: Commit**
  ```bash
  git add vision/types.ts vision/capture/electron.ts vision/ScreenManager.ts tests/vision.phase1.test.ts
  git commit -m "Vision: glance at the active window without the vision provider"
  ```

### Task 4: The engine

**Files:**
- Create: `core/proactive.ts`
- Test: `tests/proactive.test.ts`, a new `describe('proactive engine')`

**Interfaces:**
- Consumes: everything from Tasks 1–3; `logger` from `core/logging.ts`.
- Produces:
  ```ts
  export interface ProactiveDeps {
    settings(): { proactivity: number; localModel: string; ollamaUrl: string; userName: string };
    busy(): boolean;
    glance(): Promise<{ capture: CaptureResult; image: PreparedImage } | null>;
    decide(input: DecideInput, opts: { baseUrl: string; model: string; signal: AbortSignal }): Promise<Decision>;
    write(about: string, signal: AbortSignal): Promise<string>;
    deliver(text: string): void;
    facts(query: string): string[];
    musingSources(): { threads: string[]; facts: string[] };
    loadState(key: string): string | null;
    saveState(key: string, value: string): void;
    now?(): number;
    random?(): number;
  }
  export class ProactiveEngine {
    constructor(deps: ProactiveDeps);
    observe(sample: ActivitySample & { quiet: boolean }): void;
    userMessage(text: string): void;
    /** Resolves when the trigger in flight, if any, has finished. */
    settled(): Promise<void>;
    stop(): void;
  }
  ```
  - State is kept in `loadState` / `saveState` under `'proactive_weights'` (a JSON `Record<ProactiveKind, number>`) and `'proactive_raised'` (a JSON `string[]`, newest 200 kept).

- [ ] **Step 1: Write the failing tests.** The fake deps use:
  - a clock you can advance
  - `random: () => 0` (so every weight roll passes and the musing timer is 20 min)
  - `glance` resolving to a capture with `thumb` set
  - `decide` / `write` / `deliver` as `vi.fn`
  - a `Map` for state

  The quickest trigger is a sample whose title is `'Build failed - code'`, with `idleMs: 5000`.
  ```ts
  it('error title → glance → decide → write → deliver', ...)
  // deliver called once with the write result;
  // decide input has image, trigger.kind 'error_title', facts from deps.facts
  it('stays quiet when the model says no', ...)              // write not called
  it('does nothing while quiet, at proactivity 0, or with an empty localModel', ...)  // glance not called
  it('one trigger at a time: a second trigger during a slow decide is dropped', ...)
  it('drops the remark if another app is in front once the decision is back', ...)  // write not called
  it('drops the remark if busy() turns true before delivery', ...)                  // deliver not called
  it('skips the model when the screen looks the same as the last glance of that app', ...)  // decide called once over two triggers
  it('a decide error is logged, not thrown, and logged at most once per 10 min', ...)
  // spy logger.warn; two failures 1 min apart → 1 warn
  it('a reply within 3 min keeps weight; a brush-off drops it to 0.7 and blocks the topic for 24 h', ...)
  // saved 'proactive_weights'.error_title === 0.7
  it('no reply but input after the remark → 0.95; no input at all → unchanged', ...)
  it('a musing raises an unraised thread and saves it to proactive_raised; with nothing to raise, nothing happens', ...)
  ```

- [ ] **Step 2: Run** `npx vitest run tests/proactive.test.ts -t "proactive engine"`. Expected: FAIL, because the module is missing.

- [ ] **Step 3: Implement `core/proactive.ts`** in the spec's order (Glance → Decide → Write → Deliver → Learn).
  - **`observe`:**
    - First, settle an expired pending remark (older than 3 min) as `ignored` if `now - idleMs > remark.at`. Otherwise it gets no outcome.
    - Always call `tracker.observe`, so the tracker state stays right even when the engine is off.
    - Drop the trigger if the engine is off or a trigger is already in flight.
    - Fill in musing topics via `pickMusingTopic`.
    - Then run `gateReason`.
  - **Glance:** keep the last `thumb` per app in a `Map`.
  - **Deliver:** before delivering, re-check the latest sample's `quiet`, `deps.busy()`, the user-message hold, and (for glance triggers) that the app is unchanged.
  - **On delivery:**
    - push `now` to `remarkTimes`
    - block the topic for 3 h
    - set the pending remark `{ at, kind, topic }`
    - log one `info` line: `kind`, `spoke`, `ms`
  - **Remark times and topic blocks** live in memory only. Add: `// shortcut: budget and cooldowns reset on restart, persist them in meta if restarts cause repeat remarks`.

- [ ] **Step 4: Run** `npx vitest run tests/proactive.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add core/proactive.ts tests/proactive.test.ts
  git commit -m "Proactive: engine from trigger to remark, with learning"
  ```

### Task 5: Wiring, config and Settings

**Files:**
- Modify:
  - `shared/types.ts` (`CompanionConfig.localModel: string`)
  - `config/defaults.ts` (`localModel: 'gemma4:12b'`)
  - `core/memory.ts` (make `getMeta` / `setMeta` public)
  - `core/assistant.ts`
  - `electron/main/companion.ts`
  - `src/ui/components/SettingsModal.tsx`
- Test: `tests/proactive.test.ts`, a new `describe('assistant wiring')`

**Interfaces:**
- Consumes: `ProactiveEngine` (Task 4), `decideLocally` (Task 2), `ScreenManager.glance` (Task 3), `completeText` from `core/consolidation.ts`, `buildSystemPrompt` from `core/personality.ts`.
- Produces:
  - `LylaAssistant.observeActivity(sample: ActivitySample & { quiet: boolean }): void`
  - `LylaAssistant.postRemark(text: string): void`

- [ ] **Step 1: Write the failing tests.** Use the `new LylaAssistant(structuredClone(DEFAULT_CONFIG), { memoryPath })` pattern from `tests/voice.test.ts`.
  ```ts
  it('defaults companion.localModel to gemma4:12b', ...)   // mergeConfig({}).companion.localModel
  it('postRemark shows the remark and saves it to the conversation', ...)
  // snapshot's last message is { role: 'assistant', content: text };
  // memory.sessionMessages(memory.session().id) contains it
  it('on the mock brain an error title never glances', ...)
  // spy on screens.glance; observeActivity with 'Build failed - code'; await settled → not called
  it('a typed message is credited to the engine', ...)
  // spy on (assistant as any).proactive.userMessage; await assistant.chat('hi') → called with 'hi'
  ```

- [ ] **Step 2: Run** `npx vitest run tests/proactive.test.ts -t "assistant wiring"`. Expected: FAIL.

- [ ] **Step 3: Implement the wiring.**
  - **`LylaAssistant`** builds `this.proactive` in its constructor:
    - **`settings`:** proactivity is `0` when `llm.provider === 'mock'`; `userName` is `user.preferredName || user.name`.
    - **`busy`:** `!!this.abort || this.state !== 'idle' || this.pendingConfirms.size > 0 || this.audioPlaying`.
    - **`glance`:** `this.screens.glance()`.
    - **`decide`:** `decideLocally`.
    - **`write`:** `completeText(this.llm, [system, user], signal).then(t => t.trim())`.
      - The system message is `buildSystemPrompt(personality, user, detectSeriousIntent(''))` plus the core-memory text. Extract the existing core lines from `memoryContext` into a private `coreMemoryText(): string` that both use.
      - The user message is: `You noticed: ${about}\nSay it to the user in one or two short sentences, in your own voice, unprompted. Don't mention screenshots, models, or that you decided to speak.`
    - **`deliver`:** `this.postRemark`.
    - **`facts`:** `q => this.memory.search(q, 5).map(f => f.content)`.
    - **`musingSources`:** threads from `this.memory.episodes(5)`, and up to 50 active facts that are **not** `sensitive`.
    - **`loadState` / `saveState`:** `memory.getMeta` / `memory.setMeta`.
  - **`postRemark`:** does what `announce` does (push, `emitSnapshot`, speak when idle), plus `this.persist(message)`.
  - **`chat()`:** calls `this.proactive.userMessage(userText)` right after the user message is pushed.
  - **`stopServices()`:** calls `this.proactive.stop()`.
  - **`companion.ts` `poll()`:** once the quiet decision is made, calls `deps.assistant.observeActivity({ now: Date.now(), foreground, idleMs: powerMonitor.getSystemIdleTime() * 1000, locked: suspended, ownPid: process.pid, quiet: next })`.
  - **`SettingsModal`:**
    - A Proactivity slider after Verbosity, copied from that block, with help text `How often she speaks up on her own. 0 = never.`
    - In the Companion section, a text field labelled `Local model for glances`, bound to `companion.localModel`, with help text `An Ollama model that can read images. Empty = she never speaks up on her own.`

- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: all tests pass and there are no type errors.

- [ ] **Step 5: Commit**
  ```bash
  git add shared/types.ts config/defaults.ts core/memory.ts core/assistant.ts electron/main/companion.ts src/ui/components/SettingsModal.tsx tests/proactive.test.ts
  git commit -m "Proactive: wire the engine into LYLA, with Settings"
  ```

### Task 6: Check it in the app, and docs

**Files:**
- Modify: `docs/COMPANION_PLAN.md` (the Part 4 proactive status line and roadmap row 5)

- [ ] **Step 1: Hand the manual check to the user.** It needs their screen and Ollama.
  1. Run `npm run electron:dev` with proactivity at 100.
  2. Save a Notepad file named `Build failed.txt` and keep it in front, without typing, for about 5 s.
  3. Expected:
     - the vision indicator shows LOOKING
     - within about 60 s a remark appears in the bubble and chat
     - the log shows one `proactive` info line
  4. Say "not now", then check that the next error-title remark is blocked.

- [ ] **Step 2: Update `COMPANION_PLAN.md`.** Add a Phase 5 status line in the same style as Phases 3–4: what was built, the spec path, and that the cost meter and quiet hours aren't built. Set roadmap row 5 to "Proactive loop and local glances built 2026-12-13; cost meter next".

- [ ] **Step 3: Commit**
  ```bash
  git add docs/COMPANION_PLAN.md
  git commit -m "Docs: Phase 5 proactive status"
  ```
