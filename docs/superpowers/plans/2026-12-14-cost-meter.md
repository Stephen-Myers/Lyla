# Cost Meter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Count every paid call LYLA makes, price it with user-entered prices, show today, the last 7 days and this month in Settings → Usage, and stop unprompted remarks once a daily limit is reached.

**Spec:** `docs/superpowers/specs/2026-12-14-cost-meter-design.md`

## Global Constraints

- **Purposes:** `chat`, `memory`, `remarks`, `plugins`, `vision`, `speech_to_text`, `voice`.
- **Prices:** in `config.usage` (`inputPerMTok`, `outputPerMTok`, `sttPerMin`, `voicePer1kChars`, `dailyLimit`). All default to `null`.
- **Local and mock calls:** Ollama and mock providers record tokens at $0.
- **No content stored:** totals only.
- **No new dependencies.**

## Review Focus

- **A provider sends no usage:** nothing is recorded, and nothing crashes.
- **Some prices empty:** the lines without a price show counts. Dollar totals cover only the priced lines and say so.
- **Day rollover:** local midnight starts a new row, and the limit resets.
- **Reaching the limit:** remarks stop with one chat note, not one per trigger. Chat keeps working.

---

### Task 1: Providers report usage

**Files:** `ai/llm/provider.ts`, `ai/llm/openaiResponses.ts`, `vision/understand/provider.ts`, `vision/understand/openai.ts`, `vision/understand/anthropic.ts`. Test: `tests/usage.test.ts`.

**Produces:**
- `LlmStreamEvent.usage?: { inputTokens: number; outputTokens: number }`, set on the `done` event.
- `VisionReadingResult.usage?`, with the same shape.

- [ ] **Failing tests** (fake SSE `fetch`, as in `tests/phase0.test.ts`):
  - Responses: `response.completed` with `usage {input_tokens: 120, output_tokens: 30}` → `done.usage` is `{120, 30}`.
  - Chat completions: the request body has `stream_options.include_usage === true`, and a final chunk with `usage {prompt_tokens: 50, completion_tokens: 7}` → `{50, 7}`.
  - Anthropic: `message_start.message.usage.input_tokens: 40` and `message_delta.usage.output_tokens: 9` → `{40, 9}`.
  - No usage in the stream → `done.usage` is undefined.
- [ ] **Implement, run, commit.**

### Task 2: Meter, store and prices

**Files:**
- Create `core/usage.ts`.
- Modify `core/memory.ts`: a new SCHEMA entry `usage_daily(day TEXT, purpose TEXT, input_tokens, output_tokens, audio_ms, chars INTEGER, PRIMARY KEY(day, purpose))`, plus the methods `addUsage(day, purpose, delta)` and `usageRows(fromDay)`.
- Test: `tests/usage.test.ts`.

**Produces:**
- `type UsagePurpose` (the purposes above)
- `interface UsageDelta { inputTokens?; outputTokens?; audioMs?; chars? }`
- `localDay(now): string` (YYYY-MM-DD, local time)
- `costOf(row, prices, local: boolean)`. It returns `{ dollars: number | null; ... }`: tokens × price/1e6, minutes × sttPerMin, chars/1000 × voicePer1kChars. A null price leaves that part out; null when nothing on the row is priced.
- `summarizeUsage(rows, prices, today)`, which returns `{ today, week, month, byPurposeToday }`. Each entry has its dollars and its counts.
- `meteredLlm(llm, purpose, record)`: wraps `completeStream`, passes events through, and calls `record(purpose, usage)` on `done.usage`.
- `meteredVision(vision, purpose, record)`, the same for `analyze`.

- [ ] **Failing tests:**
  - `costOf` with all prices set → the exact dollars. With prices null → `dollars` is null.
  - `summarizeUsage` sums the 7-day and month windows.
  - `meteredLlm` records usage once and passes events through unchanged.
  - Memory: `addUsage` twice for the same day and purpose adds up. `usageRows` filters by day.
- [ ] **Implement, run, commit.**

### Task 3: Wiring, limit and Settings

**Files:** `shared/types.ts` (the `UsageConfig` type and IPC `GET_USAGE`), `config/defaults.ts`, `core/assistant.ts`, `electron/main/index.ts`, `electron/preload/index.ts`, `src/ui/components/SettingsModal.tsx` (a new Usage section). Test: `tests/usage.test.ts`.

**Assistant:**
- **Wrapping each model connection:**
  - `this.llm` → `chat`
  - `backgroundLlm()` → `memory`
  - the proactive write → `remarks`, a separate wrap of the main model
  - plugin `createLlm` → `plugins`
  - plugin `createVision` and `screens.setVision` → `vision`
- **Speech-to-text:** record `audioMs: clip.durationMs` after a successful transcribe. **Voice:** record `chars: text.length` after synthesize.
- **Local providers** (`ollama`, `mock`) are priced at $0.
- **`getUsage()`** returns `summarizeUsage(...)` plus the prices.
- **The limit:**
  - The proactive `settings().proactivity` is 0 while today's dollars ≥ `dailyLimit`.
  - The first time today, `postRemark`-style note: "I've reached today's spending limit, so I'll stay quiet until tomorrow unless you talk to me." It's saved once per day, in the `meta` key `usage_limit_noted`.

- [ ] **Failing tests:**
  - `mergeConfig({}).usage` is all null.
  - Assistant with a fake LLM that reports usage → after `chat('hi')`, `getUsage().today` has those tokens under `chat`.
  - Reaching the limit makes proactive `proactivity` 0 and adds exactly one note.
- [ ] **Implement, then add the Settings Usage section:** the price inputs, the daily limit, and the today / 7 days / month lines with today's split by purpose. It refreshes on open via `window.lyla.getUsage()`.
- [ ] **Run `npm test` and `npm run typecheck`, commit, and update `docs/COMPANION_PLAN.md`** (Phase 5 done).
