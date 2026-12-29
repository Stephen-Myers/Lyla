# Watch Stage 5: Away Mode (outline)

> **This is an outline, not a plan to build from yet.** Once stage 4 is merged, turn it into a full plan with superpowers:writing-plans. Have the user read that plan before building.

**Goal:** Without the PC, on any saved Wi-Fi including a phone hotspot, the watch talks to the AI services itself and is still the same Lyla.

**Spec:** `docs/superpowers/specs/2026-12-27-lyla-watch-design.md` ("The two ways she thinks", "Setup and security")

## What the design already fixes

- A separate switch, **off by default**. Turning it on copies API keys to the watch.
- The watch chooses at the start of each turn: the PC if it answers within 1.5 s, otherwise away. Never in the middle of a turn, and never by sending a question twice.
- She has the watch's apps, the time and the weather. No PC control and no web search, and she says so.
- She gets a copy of the personality settings, the core notes and a short set of saved facts, refreshed whenever the PC connects. Facts marked sensitive or awaiting review are **never** copied.
- Conversations while away are kept on the watch and given to the PC once each, so she can learn from them.
- The user picks a cloud model for away mode: OpenAI or Anthropic. Ollama can't be reached.
- The page warns about a lost watch and recommends separate keys with spending limits. Flash encryption stays off because it is permanent.
- Forget watch also says the keys must be revoked at each provider.
- The status shows `AWAY`.

## Likely tasks

1. **Prove it first (throwaway).** On the watch: one encrypted connection to each service with real certificate checking, streaming a chat answer, and memory left while her head moves. Only the user enters the keys.
2. **What may be copied:** one function on the PC that builds the copy, with tests that sensitive and unreviewed facts, chat history, PC details and unrelated keys never appear in it. Capped in size.
3. **Settings:** the away switch, the model, keys for the watch, the warning, several Wi-Fi networks. Keys and copied facts go over USB, or the stage 3 link once paired. Turning away mode off removes the keys, copied notes and facts from the watch.
4. **The second `Brain`:** transcription, then chat, then ElevenLabs sentence by sentence, behind the interface from stage 3. Prompt wording built by the PC and sent with the copy, so there is one Lyla to maintain and not two. Port the sentence cutter to `src/core` and test it against the same examples as `ai/speech/sentences.ts`.
5. **Her tools while away:** the same app actions as stage 4, called on the watch directly. Same rules: deletions need a touch, and "done" only after saving.
6. **Choosing the brain:** plain C++, tested: PC there, PC slow, PC gone mid-turn, no internet, a hotel page that wants a login, wrong key, no credit left.
7. **Giving conversations back:** each has an id, the PC remembers which it has taken, and the watch deletes one only after the PC confirms. Test the connection dropping at every point.
8. **The whole thing with the user,** away from home on a hotspot, including returning home mid-conversation.

## Questions for the user when planning

- Which model for away mode, and what monthly limit on its key. Look up current models and prices then; don't rely on memory.
- Whether to show what away mode has cost.
- How long to keep away conversations if the PC isn't seen for weeks.

## Watch out for

- Answers from the services, and text in copied facts, are untrusted input: limit sizes and check formats.
- The clock must be right for certificate checks. Set it from the PC or an internet time server, and explain the problem if it is wrong.
- The certificate list in the ESP32 package ages, and updates come only over USB. Check when it must be renewed.
- Never print keys over USB, in logs, or in an error from a service.
