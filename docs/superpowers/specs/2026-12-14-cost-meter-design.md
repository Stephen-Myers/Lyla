# Cost meter

Written 2026-12-14. Finishes Phase 5 of `docs/COMPANION_PLAN.md` ("a $/day meter in Settings").

## Intent

Catch it if LYLA starts quietly costing real money while she runs all day. It doesn't need to be exact accounting.

## What it counts (everything paid)

- **Chat model tokens** (input and output), tagged by purpose:
  - `chat`: replies and tool steps
  - `memory`: summaries and fact learning (the background model)
  - `remarks`: what she writes on her own
  - `plugins`: model calls made by plugins
- **Cloud vision tokens**, tagged `vision`.
- **Speech-to-text:** seconds of audio sent.
- **Voice (ElevenLabs):** characters spoken.
- **Not counted:** local Ollama calls (gemma4 glances, embeddings, an Ollama chat provider) are recorded as tokens at $0.

## Where the numbers come from

- **OpenAI Responses:** `response.completed` → `response.usage.input_tokens` / `output_tokens`.
- **OpenAI-compatible chat completions:** send `stream_options: { include_usage: true }`. The final chunk carries `usage.prompt_tokens` / `completion_tokens`.
- **Anthropic:** `message_start.message.usage.input_tokens` plus `message_delta.usage.output_tokens`.
- **Vision providers:** the usage field of the same responses.
- **Speech-to-text:** the clip's `durationMs`. **Voice:** the length of the text sent.
- **A provider that reports nothing** records nothing. The meter undercounts rather than guesses.

## Prices

There's one editable set in Settings → Usage, all starting empty (`null`):

- $ per million input tokens
- $ per million output tokens
- $ per minute of speech-to-text
- $ per 1,000 voice characters

One input/output price pair covers the main model, the background model and vision. `shortcut: one token price for every cloud model, add per-model prices if the background or vision model is priced differently`.

Without a price, that line shows counts (tokens, minutes, characters) instead of dollars.

## What you see (Settings → Usage)

- Today, the last 7 days and this month: the total in dollars (or counts), plus today split by purpose.
- The price fields.
- A **daily limit** in dollars, empty by default.

## Daily limit

Once today's cost reaches the limit, her unprompted remarks stop until midnight, and one note in the chat says so. Your own chat keeps working. Without prices, the limit does nothing.

## Storage

A new `usage_daily` table in the memory database: day (local date), purpose, input tokens, output tokens, audio ms and characters, added to as calls finish. Totals only, never conversation text. The Janitor doesn't need to touch it; it's a handful of rows a day.

## Approach

Usage rides on the existing stream `done` event and vision result, so no call site changes how it works. A small wrapper tags each model connection with its purpose when the assistant creates it, so counts stay right even as call sites are added.
