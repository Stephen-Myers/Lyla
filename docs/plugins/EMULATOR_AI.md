# Emulator AI plugin

Emulator AI is a separate Python desktop app. It uses local Ollama models to play GBA games through mGBA, either with one agent or with a team (Observer, Strategist, Coordinator, Executor). With this plugin, LYLA can start, control, watch, and supervise those runs by text or voice. It does not replace any Emulator AI agent.

The plugin talks to Emulator AI's **Lyla Local Plugin API v1**. The authoritative contract is Emulator AI's `docs/LYLA_PLUGIN_API.md`. Every detail LYLA depends on (paths, auth header, limits, error codes) is collected in [`plugins/emulator-ai/src/endpoints.ts`](../../plugins/emulator-ai/src/endpoints.ts). If the contract changes, update that file first.

The plugin is an optional add-on, shipped separately from LYLA as `emulator-ai-plugin-<version>.zip`. LYLA itself contains no Emulator AI code. See [PLUGINS.md](PLUGINS.md) for how plugins are built, installed, and loaded.

## Install and connect

LYLA shows the same steps in **Settings → Plugins → How to set up Emulator AI**.

1. Download `emulator-ai-plugin-<version>.zip` from the LYLA releases page. In LYLA, open **Settings → Plugins**, choose **Install plugin…**, and pick the zip.
2. Set up Emulator AI itself (Python 3.11+, Ollama with a vision model, mGBA 0.10+ with its bridge script loaded on a game you own). Emulator AI does not include games, and neither does LYLA.
3. In Emulator AI, enable the integration in the **INTEGRATION** tab, or in `config.toml`:, enable the integration in the **INTEGRATION** tab, or in `config.toml`:

   ```toml
   [integration]
   enabled = true
   host = "127.0.0.1"
   port = 8765
   token = "a-long-random-token"
   ```

4. Start Emulator AI (`python -m emulator_ai.cli ui`).
5. In LYLA, **Settings → Plugins**, check **Turn on Emulator AI**, keep the address `http://127.0.0.1:8765`, paste the same token, and click **Save**.
6. The **Emulator AI** panel on the right side should show **connected**.

The plugin is off by default. While it is off, LYLA does not load its code, its tools are not offered to the model, and it makes no network requests. **Remove** in Settings deletes its files but keeps its settings.

## Configuration

Settings are saved with the rest of LYLA's config in `%APPDATA%/lyla/lyla-config.json`, under `plugins["emulator-ai"]` (`enabled`, plus `settings` with the fields below). Configs from before the plugin split (`plugins.emulatorAi`) are migrated automatically.

| Setting | Default | Notes |
|---|---|---|
| `enabled` | `false` | Master switch |
| `baseUrl` | `http://127.0.0.1:8765` | Loopback only. Any other host is refused so the token never leaves the machine |
| `token` | empty | Bearer token. Every endpoint except `/health` needs it |
| `requestTimeoutMs` | 8000 | Per request |
| `pollIntervalMs` | 2500 | Status and event polling while connected |
| `maxReconnectDelayMs` | 30000 | Upper bound for exponential backoff while disconnected |
| `defaultMode` | `team` | Mode for a new run when neither the user nor the profile picks one |
| `spokenUpdates` | `important` | `off`, `important` (run start or end, stuck, hints), or `all` (also turn summaries, at most one every 30 s) |
| `supervision.mode` | `passive` | `passive`, `advisory`, or `autonomous` |
| `supervision.intervalMs` | 20000 | How often the supervisor reviews the run |
| `supervision.interventionCooldownMs` | 120000 | Minimum gap between autonomous hints |
| `supervision.duplicateWindowMs` | 600000 | A hint similar to one sent within this window is not sent again |
| `supervision.maxModelRequestsPerHour` | 30 | Model and vision calls the supervisor may make per hour |
| `supervision.maxInterventionsPerHour` | 6 | Autonomous hints per hour |
| `supervision.useVision` | `true` | Read the game screenshot with the vision model when allowed |
| `supervision.allowCloudModels` | `false` | Let OpenAI or Anthropic see screenshots and gameplay history (also applies to Director mode) |
| `director.enabled` | `false` | Director mode: LYLA is the player (see below) |
| `director.checkInSeconds` | 180 | LYLA weighs in at least this often, even without a key moment |
| `director.maxDecisionsPerHour` | 30 | Model calls Director mode may make per hour |
| `director.commentary` | `true` | In-character comments in the chat, spoken unless `spokenUpdates` is `off` |
| `runNotes` | empty | Added to the game notes of every run LYLA starts, after the profile's own notes |
| `gameSheets` | empty | Character creation sheets as JSON (see [Character creation sheets](#character-creation-sheets)). Stored only in your own config |

## Using it

Ask LYLA in the chat, or by voice once speech input exists (see Voice below).

| You say | Tool | What happens |
|---|---|---|
| "Start playing Pokémon." | `emulator_ai_start_run` | Matches a saved profile. If FireRed and LeafGreen both match, LYLA asks which one |
| "Use team mode." | `emulator_ai_set_mode` | Sets the mode for the next run. A running run keeps its mode |
| "Pause the game." | `emulator_ai_run_control` | Cooperative pause at the next turn boundary |
| "Continue playing." | `emulator_ai_run_control` | Resumes, or releases the next step in step-through mode |
| "Next step." | `emulator_ai_run_control` | Releases one step-through turn |
| "Stop the emulator AI." | `emulator_ai_run_control` | Cancels the active run |
| "Tell the team to heal before the next battle." | `emulator_ai_send_message` | Queues a Team Message |
| "What are the agents doing?" / "What progress have you made?" | `emulator_ai_status` | Run state, step, goal, and recent agent activity |
| "Why is the AI stuck?" | `emulator_ai_diagnose` | Loop warnings, repeated inputs or instructions, errors, pause or step state |
| "Describe what is happening in the game." | `emulator_ai_describe_game` | Reads the latest screenshot, or falls back to the agents' last observation |
| "What happened in previous runs?" | `emulator_ai_history` | Recent runs from Emulator AI's history |
| "Which games can you play?" | `emulator_ai_list_profiles` | Saved profiles |
| "Switch to advisory supervision." | `emulator_ai_set_supervision` | Autonomous asks you to confirm first |
| "Send that hint." / "Dismiss that hint." | `emulator_ai_review_suggestion` | Approve or drop an advisory suggestion |
| "You play." / "Take over the game." / "Stop directing." | `emulator_ai_set_director` | Director mode on or off. Turning it on asks you to confirm first |

Each tool maps to one validated operation. The model never writes URLs, HTTP requests, or controller input. Request bodies are built from fixed fields and checked against the API limits before they are sent: mode `agent` or `team`, goal up to 4000 characters, message up to 2000, `max_steps` from 1 to 999.

The **Emulator AI** panel has the same controls. It shows connection, run state, the latest screenshot, recent agent activity, a hint box, the supervision selector, and any pending suggestions. Buttons for features that Emulator AI does not advertise in `/capabilities` are hidden.

### Voice

Spoken updates use LYLA's existing text-to-speech (Settings → Voice). They play only when LYLA is idle, so they never interrupt a reply. LYLA has no speech-to-text yet (see the README). Spoken commands will reach these tools once it does, because they go through the same chat pipeline.

### Mock brain

With the **Mock** LLM provider, the phrases in the table above are routed to the right tools offline. Real models pick the tools from their descriptions.

## Director mode: LYLA is the player

In Director mode LYLA makes the player's decisions and the Emulator AI team carries them out, like the "AI plays the game" videos. Her personality decides how she plays: the sliders and **Personality notes** in Settings → Personality (for example "loves fire types, names everything after snacks, reckless in battle").

How it works:

1. Runs LYLA starts in Director mode use Emulator AI's **step-through**: the team waits before every turn. The game notes tell the team that LYLA is the player and that her messages carry her decisions.
2. Each time the team waits, LYLA reads the turns since the last pause and checks for a **key moment**. These are the start of the run, a choice on screen (name entry, boy or girl, starter, yes or no, character look), the team getting stuck, a battle starting, reaching a new place, or a check-in every `checkInSeconds`. This check is plain text matching and costs no model calls.
3. At a key moment, LYLA reads the screenshot (when allowed) and decides in character. She sends a direction to the team as a Team Message starting with "LYLA (the player) decides:" and makes a short in-character comment in the chat, spoken if spoken updates are on.
4. She releases the turn. Ordinary turns are released right away, so the game keeps moving.

Rules that still hold: her directions are goals in plain words, never button presses (anything that reads as controller input is dropped), and the team still reads the screen and presses the buttons. Decisions are limited to `maxDecisionsPerHour`; past that the team plays on its own until the budget frees up. With a cloud model and `allowCloudModels` off, LYLA can't direct: she says so once and keeps releasing turns.

Notes:

- Emulator AI's API has no way to stop at a choice and ask LYLA directly. Her direction reaches the team before its next turn, so a choice that appears and is answered within one turn can be missed.
- Turning Director mode on during a run that was not started turn by turn takes effect on the next run.
- Any step-through run is driven by LYLA while Director mode is on, including one started from Emulator AI's own window.

### Character creation sheets

Some games have character creation menus that are hard to look up. You can give the plugin a sheet for such a game: each page's options in the order the game shows them. No game's data ships with the plugin. Sheets are JSON in **Settings → Emulator AI → Character creation sheets** (shown when Director mode is on), saved in your own config. For example, for a made-up game:

```json
[{
  "title": "Sample Quest",
  "match": ["sample quest"],
  "menus": [
    { "prompt": "Choose a character", "options": ["Male", "Female"] },
    { "prompt": "Choose a hair color", "options": ["Brown", "Blonde", "Black", "Pink"] },
    { "prompt": "Choose a jacket color", "options": ["Red", "Black", "Navy", "Pink"], "match": ["coat color"] }
  ]
}]
```

- `title`: the game's name, shown in Settings and to the team.
- `match`: words that appear in the game's profile title in Emulator AI, the emulator's game title, or the profile code. Use the profile title, since a ROM may report a different game in its header. Defaults to the title.
- `menus`: in the order the game asks. `prompt` is the page title as the game shows it; `options` are in on-screen order. A page counts as on screen when its prompt appears, or the prompt without "Choose a" when that leaves two or more words ("hair color"). `match` adds more phrases. "color" and "colour" count as the same.

How a sheet is used:

- **The team** gets the sheet in its game notes on every run, Director mode or not. Each page opens showing its first option, and each RIGHT press moves to the next one, so option 10 takes 9 RIGHT presses. (Seen in a real run: one RIGHT press from the first option gave the second.) On these pages the team presses RIGHT once per turn, never presses RIGHT and A in the same turn, and presses A only once the count is reached. Settings shows each sheet with this explanation.
- **LYLA**, in Director mode, picks her whole look in character when the run starts, so the team has it before the first page. Her picks go to the team with where each option is, for example "Choose a hair color": Pink (option 4 of 4, 3 RIGHT presses on this screen). The picks may use the page's name or a short name such as "gender", "skin" or "hair". Picks that aren't real options are dropped. Her decisions, her picks and each reminder are written to LYLA's log, so a run can be checked against what the team did.
- **At each page**, the plugin reminds the team of her pick for that page and the next one, with counts. This costs no model calls. If her start plan left a page out, she decides that page on the spot. Moving the cursor on the same page doesn't trigger anything new.
- **After character creation**, she goes back to key moments only. A page only counts when the team reports seeing it, not when its plans mention one (its plans repeat LYLA's picks long before the pages appear). In team mode that report is an object: the page title is in its `visible_text`, and the turn's `evaluation` names the page it moved on to. When a turn mentions two pages, the one mentioned last is the one on screen. Creation is over after 3 turns with no page once every page has been seen, or after 12 turns with no page. The panel shows which phase she is in.

Why the plan comes first: LYLA learns which page is on screen from the team's report of a turn it has already played. On these pages the team often confirms straight away, so a pick sent only when a page is spotted can arrive too late.

## Supervision modes

The supervisor reviews the active run every `intervalMs`. It reads the run's events and looks for the following:

Supervision applies to runs that are playing on their own. While a run waits between turns (step-through, including Director mode), the supervisor does not review it.

- the same buttons for 4 or more turns in a row
- the same team instruction repeated
- turns that report no change or no progress
- Emulator AI's own `agent.loop_warning` and `possible_stuck`
- repeated errors

Each finding is handled once.

| Mode | On a finding |
|---|---|
| **Passive** (default) | Tells you. Sends nothing and makes no model calls |
| **Advisory** | Tells you and drafts a hint. The hint goes out only when you approve it, in the panel or by saying "send that hint" |
| **Autonomous** | Sends a strategic hint itself, within the cooldown, the hourly limit, and duplicate suppression. Held hints are explained in the panel |

Hints come from the configured model when one is allowed and within budget. Otherwise a plain built-in hint is used. Hints are delivered only for Team runs, because Emulator AI reads them from the Team Message queue. Agent runs are only reported.

LYLA never sends controller input. Any message that reads as button presses, such as `A A B UP` or `{"buttons": [...]}`, is refused, whether you, the model, or the supervisor wrote it. LYLA never calls emulator commands and has no path around Emulator AI's controller validation or the Executor. The API does not offer any of these either.

## Models and privacy

The supervisor and `emulator_ai_describe_game` use LYLA's own provider setting (Mock, Ollama, OpenAI, or Anthropic). Nothing is hard-coded to one provider.

- **Ollama (local):** screenshots and history stay on this machine and are used freely.
- **OpenAI or Anthropic:** the background supervisor sends no screenshot or gameplay history unless `allowCloudModels` is on. When you ask LYLA to describe the game, it asks before sending that one screenshot. **Keep vision on this machine** (Settings → Vision) also blocks cloud screenshots.
- **Mock:** no model is used. You get the agents' text observations and the built-in hints.

Screenshot reading uses the vision model when one is available. Without one, LYLA falls back to the agents' latest observation and the run status.

## API expectations

| Method | Path | Used for |
|---|---|---|
| GET | `/api/v1/health` | Connection and `api_version` (must be `v1`). No auth |
| GET | `/api/v1/capabilities` | `modes`, `features`. Calls for missing features are refused before sending |
| GET | `/api/v1/status` | Run state, emulator, `possible_stuck`, `latest_loop_warning` |
| GET | `/api/v1/profiles` | Profile matching |
| GET | `/api/v1/screenshot` | Latest archived PNG (`mime_type`, `image_base64`, `captured_at`) |
| GET | `/api/v1/history?limit=` | Previous runs |
| GET | `/api/v1/events?after=&limit=` | Cursor polling |
| POST | `/api/v1/run/start` | `profile_code`, `mode`, `goal`, `step_through` |
| POST | `/api/v1/run/stop`, `/pause`, `/resume`, `/step` | Body `{}` |
| POST | `/api/v1/message` | `{"message": "..."}` |

Envelopes are `{"ok": true, "data": ...}` and `{"ok": false, "error": {"code", "message"}}`. Responses are validated with zod. A response that is not JSON, has the wrong envelope, or is missing required fields is reported as `malformed_response`. It never counts as success.

How events are polled:

1. The first poll is `after=0` and is treated as a baseline. Old events are not announced.
2. Later polls use `next_cursor`. When `has_more` is set, up to 5 pages are drained in one poll.
3. When `cursor_expired` is set, the plugin starts again from `after=0` and does not announce the rebuilt history.

How connection problems are handled:

- A network failure or timeout marks the plugin **not reachable** and starts exponential backoff, up to `maxReconnectDelayMs`. On success the plugin reconnects and rediscovers capabilities.
- A 401 marks it **token rejected**.
- An `api_version` other than `v1` marks it **incompatible**.

A plugin failure never reaches LYLA's chat loop. The plugin host catches errors from plugin lifecycle calls, snapshots, and actions.

## Testing

```bash
npm test
```

`tests/emulator-ai.test.ts` runs against `MockEmulatorAi` ([`plugins/emulator-ai/src/mock/server.ts`](../../plugins/emulator-ai/src/mock/server.ts)), an in-memory implementation of the v1 contract. It covers envelopes, bearer auth, strict query and body validation, cursor events, run states, and error codes. The tests cover:

- connection and auth
- natural-language tool routing
- run controls
- message delivery and the controller-input guard
- screenshot decoding and the privacy gates
- event monitoring and rebaselining
- disconnection, recovery, and timeouts
- unsupported capabilities and modes
- supervision limits (cooldown, duplicates, hourly caps, model budget, cloud gating)
- malformed responses
- an end-to-end chat turn through `LylaAssistant`
- a real loopback HTTP round trip

### Manual testing without Emulator AI

```bash
npm run mock:emulator-ai      # serves the mock on http://127.0.0.1:8765, token "test-token"
npm run dev                   # in another terminal
```

Build and install the plugin (`npm run build:plugin:emulator-ai`, then **Settings → Plugins → Install plugin…** with `release/plugins/emulator-ai-plugin-<version>.zip`), turn it on, and use token `test-token`. For quicker iteration, skip installing: set `LYLA_DEV_PLUGINS=plugins/emulator-ai/dist` before `npm run dev` and LYLA loads the built folder directly. While a run is active, the mock produces a turn every 3 s and periodically falls into an "A, A, A" loop with a loop warning, so you can watch each supervision mode react. Set `EMULATOR_AI_TOKEN` or `EMULATOR_AI_PORT` to change the token or port.

### Against the real Emulator AI

1. Enable the integration in Emulator AI and start it.
2. Check it is up: `curl.exe http://127.0.0.1:8765/api/v1/health`
3. Configure LYLA as above, then try the phrases from the table. Use a profile with `step_through` or `dry_run` first if you want to avoid controller input while testing.

## Code map

Everything lives in `plugins/emulator-ai/`. Its source imports only *types* from LYLA (through `plugin-sdk/`); a test enforces this.

| File | Role |
|---|---|
| `manifest.json` | Plugin id, version, and LYLA plugin API version |
| `scripts/build.mjs` | Builds `dist/main.js` and `dist/renderer.js` and packs the release zip |
| `src/main.ts` | Main-process entry: `activate(ctx)` |
| `src/renderer.tsx` | UI entry: `activateRenderer(api)` returns the panel, settings section, and CSS |
| `src/settings.ts`, `src/types.ts` | Settings defaults and validation; the plugin's own types |
| `src/endpoints.ts` | All API constants and endpoint mappings |
| `src/schemas.ts` | Response validation |
| `src/client.ts` | Typed HTTP client, request validation, error mapping |
| `src/plugin.ts` | Connection, polling, backoff, events, operations, UI actions |
| `src/supervisor.ts` | Supervision modes, limits, model and vision use |
| `src/director.ts` | Director mode: key-moment detection, in-character decisions, step release |
| `src/games.ts` | Character creation sheets: parsing the settings JSON, matching games and pages, press counts |
| `src/analysis.ts` | Profile matching, loop detection, hint guards |
| `src/tools.ts` | LLM tools |
| `src/mockIntents.ts` | Phrase routing for the Mock brain |
| `src/Panel.tsx`, `src/SettingsSection.tsx`, `src/panel.css` | Panel and Settings UI |
| `src/shims/` | Point `react` at LYLA's copy at runtime |
| `src/mock/` | Mock server and CLI |
