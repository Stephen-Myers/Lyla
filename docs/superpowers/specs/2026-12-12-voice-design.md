# Phase 4: Voice — design

Draft 2026-12-12. Roadmap item 4 in `docs/COMPANION_PLAN.md`. This pass covers push-to-talk, sentence-by-sentence speech, barge-in and playback events. Hands-free listening (VAD) is a second pass.

## Intent

You talk to LYLA instead of typing, and she starts answering aloud as soon as her first sentence is written instead of after the whole reply. It fits the companion on the second monitor: press a key from any app, speak, and carry on with what you were doing. You can cut her off by pressing the key again.

## Goals

- **Push-to-talk on Alt+Space, from any app.** First press: if she is thinking or speaking, the reply and its audio stop (barge-in, through the existing `abortActive`), the microphone opens and her state becomes `listening` (the orb shows it in the overlay and the main window). Second press: recording stops and the clip is transcribed and sent as your message, exactly as if you had typed it (`handleSlashOrMessage`). Esc cancels without sending. After 60 s, recording stops and sends on its own. The main window is not brought forward.
- **No speech-to-text set up:** Alt+Space keeps today's behavior (brings up the main window to type).
- **Speech-to-text through any OpenAI-compatible transcription server.** Default server address `https://api.openai.com/v1`, default model `gpt-4o-mini-transcribe`. Pointing the address at a Whisper server on your own PC (for example speaches) keeps audio local. Request: `POST {address}/audio/transcriptions`, multipart with `file` (named `speech.webm`) and `model`; `Authorization: Bearer <key>` only when a key is set; response `{ text }`.
- **Sentence-by-sentence speech.** As reply tokens stream in, complete sentences are cut off and queued for text-to-speech while she keeps writing. Text written before a tool call ("Let me look") is spoken too. Plugin announcements use the same queue.
- **Playback events.** The renderer plays clips in order and tells the main process when its queue runs dry. Her state stays `speaking` from the first clip until the last one finishes, then goes `idle`. Plugin announcements keep waiting for `idle`, so they still never talk over a reply.
- **Settings → Voice** gains a "Speech to text" part: provider (None / OpenAI-compatible), server address, API key, model, microphone.
- **Errors show up in the chat** and are not saved to memory: "I couldn't hear that: <reason>" when the mic is missing or denied or the server fails, and "I didn't catch that." when the transcript is empty.

## Non-goals

- Hands-free listening (voice activity detection) and a wake word. Second pass.
- Hold-to-talk. Electron's global shortcuts only report the key press, never the release, so holding would need a native keyboard hook.
- Interrupting her by speaking, without the hotkey. That needs voice detection and echo cancellation.
- Lip sync and loudness data for the avatar (Phase 6). This pass only gives accurate start and end of speaking.
- Local Whisper bundled with LYLA, ElevenLabs speech-to-text, local text-to-speech.
- Changing the hotkey in Settings.

## Anti-goals

- The microphone is never open outside the span between the first press and send, cancel or the 60 s cutoff.
- The chat API key is never sent to a server other than OpenAI's.
- LYLA's own microphone use must not put her in quiet mode. This already holds: the privacy-store check ignores `process.execPath`.
- A reply is never cut off by a plugin announcement, and audio never plays out of order.

## Constraints

- Electron 35, sandboxed renderers, the existing `IPC` constants and `window.lyla` bridge.
- The CSP allows `connect-src 'self'` only, so every network call (transcription and text-to-speech) stays in the main process. The renderer only records and plays. `media-src blob:` already allows playback.
- Recording happens in the main window's renderer with `getUserMedia` and `MediaRecorder` (`audio/webm;codecs=opus`). The main window always exists while LYLA runs (closing it quits), so this works whether it is visible or not. Audio plays there too, as today (`useVoicePlayback`).
- The main process checks every clip it receives: it must be bytes, at most 10 MB, with an `audio/` MIME type. Clips under 0.5 s are dropped as accidental presses.
- Text-to-speech requests run one at a time, ahead of playback. ElevenLabs limits concurrent requests on smaller plans, and one clip takes longer to play than to make.
- Pure logic (sentence splitting, which key to use, clip checks) lives in modules with no Electron import so Vitest can test it.

## Approaches

**Where speech becomes text** (picked by the user):

1. **Any OpenAI-compatible server, with a server address setting (chosen).** Works right away with OpenAI, costs under a cent a minute, and the same code reaches a local Whisper server if you run one later. One extra settings field over plain cloud.
2. **Local Whisper bundled into LYLA.** Free and private, but a 150–500 MB model download, slower on a CPU, and a native program to ship and update with every release.
3. **ElevenLabs speech-to-text with the existing voice key.** No new key, but tied to one vendor and no path to running locally.

**How speech streams** (builder's call):

1. **One text-to-speech request per sentence (chosen).** Uses the existing ElevenLabs REST call. Stopping and ordering are simple: a queue and an abort.
2. **ElevenLabs' streaming-input WebSocket.** Lower latency, but a stateful socket per reply, harder abort and order handling, and ElevenLabs-only.

## Decided

- **Config (`VoiceConfig`):** `sttProvider` narrows to `'openai' | 'none'`, where `'openai'` means any OpenAI-compatible server. Any other stored value reads as `'none'`. New fields: `sttBaseUrl` (default `https://api.openai.com/v1`), `sttApiKey` (default empty), `sttModel` (default `gpt-4o-mini-transcribe`). `microphoneDeviceId` already exists. Unused fields (`wakeWord…`, `alwaysListening`, `sensitivity`) stay untouched for the second pass.
- **Which key is sent:** `sttApiKey` when set. When it is empty, the chat key is used only if the chat provider is OpenAI and the server host is `api.openai.com`. Otherwise no `Authorization` header is sent.
- **Who owns what:** the main process owns the hotkey, Esc (registered only while listening), the 60 s timer and the listening flag. It sends the main window "start" (with the microphone ID), "stop" and "cancel". The renderer answers "stop" with the recorded bytes through an `invoke` call. The Assistant gets methods to set and clear `listening` and to take a clip, transcribe it and send the text.
- **While a clip is being transcribed** her state is `thinking`. Pressing Alt+Space then drops that transcript (it is never sent) and starts listening again.
- **Sentence splitting:** a sentence ends at `.`, `!`, `?` or `…` followed by whitespace, or at a line break. Nothing is cut while a code fence is open. Each piece goes through the existing `textForSpeech`. Pieces left empty by it (a code block) are skipped. Whatever remains when the reply ends is spoken as the last piece.
- **State:** while clips are queued or playing, state stays `speaking`. When the reply is done, nothing is waiting to be synthesized, and the renderer reports its queue empty, state becomes `idle`. `abortActive` clears the text-to-speech queue, aborts the request in flight and tells the renderer to stop (as today).
- **ElevenLabs provider:** each request gets its own abort, linked to the reply's signal. Starting a request no longer aborts the one before it. `stop()` aborts whatever is in flight.
- **Muted, quiet mode or voice off:** nothing is queued for speech, as today. Push-to-talk still works and she answers in text.

## Left to the builder

- Minimum sentence length before a piece is sent (to avoid choppy one-word clips), as long as a short first sentence like "Sure!" isn't held for long.
- Microphone list in Settings: `enumerateDevices()` labels can be blank until the mic has been used once; fall back to "Microphone 1, 2…".
- Exact IPC channel names and wording of the Settings hints.
- Tests: sentence splitting, key choice, clip checks, the transcription request's shape against a fake `fetch`, and the Assistant emitting one `speak` per sentence in order and going `idle` only after the renderer reports its queue empty. Recording and playback with a real microphone are checked by hand in the app.
