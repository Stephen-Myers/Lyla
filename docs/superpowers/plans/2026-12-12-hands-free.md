# Hands-free listening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Talk to LYLA without pressing a key: a local loudness gate opens and closes recordings that go through the existing transcription path.

**Architecture:** A pure speech gate (`ai/speech/gate.ts`) turns loudness readings into start/end/drop events and is unit-tested. The assistant publishes `handsFree` in its snapshot when the setting is on and speech-to-text works; the main window's `useHandsFree` hook opens the mic, feeds the gate from a Web Audio `AnalyserNode`, records with `MediaRecorder`, tells the main process when speech starts (barge-in) or is dropped, and sends finished clips through the existing `VOICE_CLIP` → `hear()` path. A global hotkey toggles the setting.

**Tech Stack:** Electron 35, React 19, TypeScript, Vitest (node environment), Web Audio API, MediaRecorder.

**Spec:** `docs/superpowers/specs/2026-12-12-hands-free-design.md`

## Global Constraints

- Silence before sending: **800 ms**. Speech shorter than **500 ms** is dropped. Recording cap: **60 s** (`MAX_LISTEN_MS`).
- `voice.alwaysListening` is the switch, off by default. `voice.sensitivity` (0–1, default 0.55): higher means quieter speech counts.
- New setting `voice.handsFreeHotkey`, default `'Alt+Shift+Space'`.
- No audio leaves the computer until the gate says speech started; nothing new in the CSP; no new dependency.
- The mic is closed whenever `snapshot.handsFree` is null.

## Review Focus

- Push-to-talk pressed during a hands-free recording: push-to-talk takes over; the hands-free recording is discarded, not sent twice.
- Hands-free turned off mid-recording: the recording is discarded and the mic closes.
- A sound that starts and stops under 500 ms (a cough, a keyboard clack): dropped, and the assistant returns to its previous state instead of sitting in "listening".
- Speech-to-text turned off in Settings while hands-free is on: `handsFree` becomes null and the mic closes.
- Continuous loud noise: the recording still stops at 60 s.

---

### Task 1: Speech gate

**Files:**
- Create: `ai/speech/gate.ts`
- Test: `tests/voice.test.ts` (new `describe('speech gate')`)

**Interfaces:**
- Produces: `thresholdDb(sensitivity: number): number` (sensitivity 0 → -30 dB, 1 → -60 dB, linear; clamp sensitivity to 0..1); `createSpeechGate(opts?: { startMs?: number; silenceMs?: number; minSpeechMs?: number; maxMs?: number })` with defaults 150 / 800 / 500 / 60 000, returning `{ push(levelDb: number, threshold: number, nowMs: number): 'start' | 'end' | 'drop' | null; reset(): void }`.

- [ ] **Step 1: Write the failing tests**

```ts
describe('speech gate', () => {
  const feed = (gate: ReturnType<typeof createSpeechGate>, from: number, to: number, db: number) => {
    const out: string[] = [];
    for (let t = from; t < to; t += 50) { const e = gate.push(db, -45, t); if (e) out.push(`${e}@${t}`); }
    return out;
  };
  it('maps sensitivity to a threshold', () => {
    expect(thresholdDb(0)).toBe(-30); expect(thresholdDb(1)).toBe(-60); expect(thresholdDb(2)).toBe(-60);
  });
  it('starts after 150 ms of sound and ends after 800 ms of silence', () => {
    const g = createSpeechGate();
    expect(feed(g, 0, 1000, -20)).toEqual(['start@150']);
    expect(feed(g, 1000, 2000, -70)).toEqual(['end@1800']);
  });
  it('ignores a blip shorter than the start delay', () => {
    const g = createSpeechGate();
    expect([...feed(g, 0, 100, -20), ...feed(g, 100, 2000, -70)]).toEqual([]);
  });
  it('drops speech shorter than 500 ms', () => {
    const g = createSpeechGate();
    expect([...feed(g, 0, 400, -20), ...feed(g, 400, 1500, -70)]).toEqual(['start@150', 'drop@1200']);
  });
  it('ends at the 60 s cap under constant noise, then waits for silence before starting again', () => {
    const g = createSpeechGate();
    const out = feed(g, 0, 61_000, -20);
    expect(out).toEqual(['start@150', 'end@60150']);
  });
});
```

Timing rules the tests pin: `start` fires when `now - firstLoudReading >= startMs`; silence is measured from the first quiet reading after speech; the cap is measured from `start`. Speech length = time from the first loud reading of the segment to the last loud reading; `drop` replaces `end` when that is under `minSpeechMs`. After a cap `end`, the gate stays closed until a silent reading.

- [ ] **Step 2: Run** `npx vitest run tests/voice.test.ts -t "speech gate"` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement `ai/speech/gate.ts`** as described by the interface.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Voice: speech gate for hands-free listening"`.

### Task 2: Config, snapshot and main-process wiring

**Files:**
- Modify: `shared/types.ts`, `config/defaults.ts`, `core/assistant.ts`, `electron/main/index.ts`, `electron/preload/index.ts`
- Test: `tests/voice.test.ts` (new `describe('hands-free')`)

**Interfaces:**
- Consumes: `canListen()`, `startListening()`, `cancelListening()`, `hear()` from `core/assistant.ts`.
- Produces:
  - `VoiceConfig.handsFreeHotkey: string` (default `'Alt+Shift+Space'`).
  - `AssistantSnapshot.handsFree: { deviceId: string | null; sensitivity: number } | null`, non-null exactly when `config.voice.alwaysListening && canListen()`.
  - `LylaAssistant.toggleHandsFree(): void`: flips `voice.alwaysListening` through the config-saving callback the main process already uses (`applyConfig`) and adds a notice "Hands-free listening is on." / "…off." (or "Speech-to-text is off — turn it on in Settings → Speech to text." when it can't listen). Add it in main if the assistant has no way to save config; the notices still go through `assistant.notice`-style chat notes.
  - IPC `VOICE_SPEECH: 'lyla:voice-speech'` (renderer → main, payload `'start' | 'drop'`): `'start'` calls `assistant.startListening()` unless already listening; `'drop'` calls `assistant.cancelListening()`. Preload: `voiceSpeech(event: 'start' | 'drop'): void`.
  - Global shortcut `config.voice.handsFreeHotkey` → toggle; re-register when the hotkey setting changes is not required (restart applies it, like the talk key).

- [ ] **Step 1: Write the failing tests**: snapshot `handsFree` is null by default; non-null with `{deviceId: null, sensitivity: 0.55}` once `alwaysListening` is true and `sttProvider` is `'openai'`; null again when `sttProvider` becomes `'none'`; `mergeConfig` fills `handsFreeHotkey` with `'Alt+Shift+Space'`.
- [ ] **Step 2: Run** `npx vitest run tests/voice.test.ts -t "hands-free"` — Expected: FAIL.
- [ ] **Step 3: Implement** the fields, snapshot value, toggle, IPC handler, preload method and hotkey.
- [ ] **Step 4: Run** the same command and `npm run typecheck` — Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `git commit -m "Voice: hands-free setting, hotkey and snapshot"`.

### Task 3: Renderer hook, Settings switch and orb ring

**Files:**
- Create: `src/ui/hooks/useHandsFree.ts`
- Modify: `src/ui/hooks/useMicrophone.ts` (export `openMic`, `closeMic`), `src/ui/App.tsx`, `src/ui/components/SettingsModal.tsx`, `src/ui/Overlay.tsx`, `src/ui/HoloAvatar` or overlay CSS for the ring

**Interfaces:**
- Consumes: `createSpeechGate`, `thresholdDb` (Task 1); `snapshot.handsFree`, `window.lyla.voiceSpeech`, `window.lyla.voiceClip` (Task 2); the existing `VOICE_LISTEN` start command (push-to-talk).
- Produces: `useHandsFree(handsFree: AssistantSnapshot['handsFree']): void`, mounted in `App.tsx` with `snapshot.handsFree`.

Behaviour:
- When `handsFree` is non-null: open the mic (`openMic(deviceId)`), create an `AudioContext` + `AnalyserNode` (fftSize 1024), read RMS every 50 ms, convert to dB (`20 * log10(rms)`, floor -100), and push into the gate with `thresholdDb(sensitivity)`.
- `start`: begin a `MediaRecorder` on the same stream (`audio/webm;codecs=opus`) and call `voiceSpeech('start')`.
- `end`: stop the recorder and send `{bytes, mimeType, durationMs}` through `voiceClip`.
- `drop`: stop and discard, call `voiceSpeech('drop')`.
- A push-to-talk `start` arriving while a hands-free recording runs: discard it and `reset()` the gate; pause the gate until push-to-talk's `stop`/`cancel`.
- When `handsFree` becomes null or the component unmounts: discard any recording, close the `AudioContext`, close the mic.
- Settings → Speech to text: a "Hands-free listening" checkbox bound to `voice.alwaysListening`, a "Sensitivity" range input (0–1, step 0.05) bound to `voice.sensitivity`, and a line naming the toggle hotkey.
- Overlay: when `snapshot.handsFree` is non-null, the orb gets a class that draws a faint cyan ring.

- [ ] **Step 1: Implement** the hook, Settings controls and ring (renderer code; the gate logic it depends on is covered by Task 1's tests).
- [ ] **Step 2: Run** `npm run typecheck` and `npx vitest run` — Expected: no type errors, all tests pass.
- [ ] **Step 3: Hand check** with `npm run dev`: turn on hands-free; speak a sentence → it is sent and answered; cough → nothing sent; talk over her reply → she stops; press Alt+Space mid-sentence → only the push-to-talk clip is sent; turn hands-free off → the mic indicator in Windows' taskbar goes away.
- [ ] **Step 4: Commit** `git commit -m "Voice: hands-free listening in the main window, Settings and orb ring"`.

### Task 4: Docs

- [ ] Update the Phase 4 status line in `docs/COMPANION_PLAN.md`: hands-free listening built; the wake word remains. Commit `git commit -m "Docs: hands-free listening status"`.
