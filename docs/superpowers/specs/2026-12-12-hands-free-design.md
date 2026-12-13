# Hands-free listening: design

**Status:** approved 2026-12-12 (Phase 4, part 2)

## Intent

Talk to LYLA without pressing anything while wearing a headset at the desk, for example while gaming or working. She notices you start speaking, notices when you stop, and sends what you said, exactly as a push-to-talk recording is sent today.

## Goals

- A **Hands-free listening** switch in Settings → Speech to text (the existing `voice.alwaysListening`, off by default), plus a hotkey to toggle it (`Alt+Shift+Space` by default; LYLA says in the chat when it turns on or off).
- While on, the mic stays open locally. Recording starts when your voice crosses a loudness threshold and ends after **800 ms** of silence. Speech shorter than **500 ms** is dropped without being sent. A recording still stops on its own at **60 s**.
- The existing `voice.sensitivity` (0–1, default 0.55) sets the threshold: higher means quieter speech counts.
- Talking while she is speaking or thinking interrupts her (barge-in), as push-to-talk does.
- Her orb shows a faint ring while hands-free is on, so an open mic is always visible.
- Alt+Space and clicking the orb still work while hands-free is on.

## Non-goals

- The wake word ("Hey LYLA"): a later step.
- Use across the room or with speakers: no echo cancellation of her own voice and no ML speech detector.

## Anti-goals

- No audio leaves the computer until speech is detected; detection runs locally in the renderer.
- The mic is never open when hands-free is off, speech-to-text is off, or LYLA is quitting.

## Constraints

- Detection lives in the main window's renderer next to `useMicrophone`, using Web Audio (`AnalyserNode`) on the same stream; the main process keeps the assistant state, as with push-to-talk.
- Clips go through the existing `VOICE_CLIP` path and `hear()`.
- Electron's CSP and sandbox are unchanged; no new dependency.

## Approaches

1. **Loudness threshold (chosen).** RMS level from an `AnalyserNode`, with a start delay and a silence timeout. No dependency, tiny CPU cost, good enough for a headset mic close to the mouth. Fooled by loud nearby noise.
2. **ML voice detector (Silero VAD via onnxruntime-web).** Tells speech from noise, so it works with speakers or across the room. Adds a few MB of model and WASM, and needs CSP changes for WASM. Not needed for a headset.
3. **Server-side detection (OpenAI Realtime).** Streams all audio continuously, which breaks the "nothing leaves until speech" anti-goal and costs money for silence.

Picked 1 because the user wears a headset at the desk.

## Decided

- Keep listening while she speaks (headset means she can't hear herself), so speech barges in.
- The hotkey is a new `voice.handsFreeHotkey` setting.

## Left to the builder

- The exact mapping from sensitivity to a dB threshold, and the start delay (around 150 ms) before a sound counts as speech.
- Whether to keep a short pre-roll so the first syllable isn't clipped.
- How the overlay learns hands-free is on (config snapshot or state).
