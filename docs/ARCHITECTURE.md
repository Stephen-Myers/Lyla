# LYLA Architecture Plan

## Environment

| Item | Choice |
|------|--------|
| OS | Windows 10/11 |
| Shell | Electron main (Node) + React renderer |
| Language | TypeScript end-to-end |
| UI | Vite + React 19, original holographic visual identity |
| Persistence | `electron-store` (config), JSON memory store (Phase 1) |
| Telemetry | `systeminformation` |
| Tests | Vitest |

## Why this stack

- Native-feeling desktop app with system control from the main process
- Fast holographic UI iteration in React
- Clear security boundary via `contextBridge` IPC
- Provider abstractions so Claude / OpenAI / Ollama / local voice can plug in without rewrites

## Phased delivery

1. **Foundation** — shell, config, logging, assistant, LLM, personality, conversation UI ✅
2. **Voice** — wake word, STT (Whisper), TTS (`VoiceProvider`), barge-in
3. **Tools** — filesystem, clipboard, screenshots, media, richer browser research
4. **Memory** — stronger ranking, task memory UI, forget controls polish
5. **Agent** — multi-step plans, background jobs, Claude Code delegation hook
6. **Interface** — richer avatar/expression, immersive polish
7. **Automation** — reminders, schedules, proactive levels
8. **Hardening** — security review, performance, broader tests

## The watch

`electron/main/watch` listens on port 47820 while a watch is paired and allowed. TLS 1.2 with a shared
secret (PSK) proves both sides; only private addresses are accepted, one watch at a time. Frames are a
4-byte length, a kind byte, then flat JSON or 16 kHz mono sound.

A question from the watch goes through the same assistant, chat and permissions as one from the PC. A turn
remembers where it came from, so its sound goes to the watch and not to the PC. The program on the watch
is in [watch/](../watch/README.md).

## Security defaults

- Computer control + web: on
- File modify / terminal / installs: confirm
- Purchases: always confirm
- System destruction: disabled
