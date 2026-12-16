# LYLA

**LYLA** (LYrate Lifeform Approximation) is a personal AI assistant for Windows. It is capable, playful, and useful — inspired by the *behavioral qualities* of assistants like JARVIS and Spider-Man 2099's LYLA, not a themed chatbot skin.

You talk to it in natural language. It can check the machine, open apps, remember things, look at your screens, and speak its replies.

https://youtu.be/jm5UvJ7xr0Q

## What it does

- Streaming chat with a tool loop, so actions are real and failures are reported
- Swappable language models: Mock, OpenAI, Anthropic, or a local Ollama server
- Screen vision: list displays, read the active window, and look at a screen, window, or region
- Memory you can store, recall, and forget, with confirmation before anything is written or removed
- Spoken replies through ElevenLabs
- Holographic desktop UI with avatar states, telemetry, an activity feed, and a vision panel
- Window layouts: minimal and desktop
- An always-on-top companion overlay you can drag to any monitor, and a tray menu
- Stop a running reply with the **Stop** button, `stop`, or `/stop`

## Quick start

```bash
npm install
npm run dev
```

Use the LYLA desktop window that opens. The Vite page in a normal browser has no Electron bridge, so the assistant will not start there.

```bash
npm test
```

### Build and publish an installer

```bash
npm run electron:build
```

This writes `release/LYLA Setup <version>.exe`. Installed copies check GitHub Releases at startup and every 6 hours, download new versions in the background, and install them when LYLA quits (the tray shows when one is ready).

To publish a release: bump `version` in `package.json`, then, with a GitHub token that can write releases:

```bash
GH_TOKEN=<your token> npx electron-builder --publish always
```

electron-builder uploads the installer and `latest.yml` to a draft release; publish the draft on GitHub to make the update available. The installer is not code-signed, so the first install from a browser download shows Windows SmartScreen: click **More info → Run anyway**. Updates LYLA downloads itself don't show it.

## Configure

Open **Settings** in the app. Config is saved on this machine under `%APPDATA%/lyla`, not in the repo.

### Language model

Choose **OpenAI**, **Anthropic**, or **Ollama**, then set the model and API key. For Ollama, the base URL is `http://127.0.0.1:11434/v1`.

**Mock** needs no key. It can still greet you and run system status, open app, search, and memory so you can try the flows offline. It does not read screen pixels.

### Voice

Turn on **Speak replies aloud**, pick **ElevenLabs**, and paste an API key plus a voice ID. Replies are spoken after they finish generating.

Listening, wake word, and speech-to-text are not wired up yet. `Alt+Space` only brings the window forward.

### Vision

**Allow screen vision** is on by default. Modes:

| Mode | Behavior |
|------|----------|
| On demand | Captures only when you ask it to look |
| Visual context | Samples the active application on an interval. No screenshots |
| Continuous | Reserved. It does not capture yet |

A vision model is optional. Leave it empty to use the chat model. With Ollama, a vision model such as `llava` can read the image locally.

**Keep vision on this machine** blocks OpenAI and Anthropic from receiving screenshots. Password managers and similar apps are excluded from capture. You can also pause vision without changing the rest of the settings.

### Companion overlay

While LYLA is open, a small orb sits on top of your other windows, bottom-right of the main screen at first. Her replies and plugin news show in a speech bubble that fades after a few seconds. Drag the orb to move her to any monitor; she remembers the spot. Hover to get a text box, and click the orb or bubble to bring up the full window. Clicks anywhere else go through to whatever is underneath.

She goes quiet (overlay hidden, nothing spoken aloud) while another app is fullscreen or another program is using the microphone, or when you turn on **Do Not Disturb** in the tray. Her messages still land in the chat. Apps listed under **Settings → Companion** can be fullscreen without hiding her, which is useful for an emulator. Vision and telemetry pause while the PC is locked or asleep.

She also notices what's playing out of sight, from Windows' now-playing info (the media panel by the volume control): the app, the title it reports, and whether it's playing. Netflix only reports "Netflix", so she knows a show is on but not which episode. She can mention it once when something has played in the background for about 2 minutes and once after 45, through the same quiet rules and cooldowns as her other remarks, and she knows it when you ask. Background windows are never screenshotted, and apps on the vision exclusion list are left out.

The tray icon has Open, Show overlay, Mute, Pause vision, Do Not Disturb, and Quit. Closing the main window quits LYLA completely. LYLA never starts on its own at login.

### Plugins (optional)

LYLA works on its own. Optional add-ons are separate downloads on the [releases page](https://github.com/Stephen-Myers/Lyla/releases), installed from **Settings → Plugins → Install plugin…** (pick the .zip). Each plugin has an on/off switch and a setup guide there. See [docs/plugins/PLUGINS.md](docs/plugins/PLUGINS.md).

- **Emulator AI.** LYLA starts, controls, and supervises [Emulator AI](docs/plugins/EMULATOR_AI.md), a separate app whose own agents play GBA games. Install `emulator-ai-plugin-<version>.zip`, turn it on, paste the integration token, then ask "Start playing", "Pause the game", or "Why is the AI stuck?". Turn on **Director mode** to make LYLA the player: she makes the in-game choices (names, character, starter, how boldly to play) in character, shaped by her personality and your Personality notes, and comments as she plays. For games whose character creation options are hard to find, add a character creation sheet (JSON, in Settings) so she and the team know every option. Supervision defaults to passive (watch and report). To try it without Emulator AI, run `npm run mock:emulator-ai`.

## Things to try

| You say | LYLA does |
|--------|-----------|
| `Hey LYLA` | Responds immediately |
| `What's my system status?` | Reads CPU, memory, and battery |
| `Open Chrome` | Launches Chrome |
| `Search for the best Japanese learning resources` | Searches DuckDuckGo in the background and answers from the results |
| `Remember that I want to learn Japanese` | Stores a memory after you confirm |
| `What do I want to learn?` | Recalls that memory |
| `What screens do I have?` | Lists connected displays |
| `Look at my screen and explain what I'm working on` | Captures and describes the display |
| `Actually stop` / Stop button | Aborts the active reply |

Web search and page reading run in the background: LYLA fetches DuckDuckGo's results and the pages she picks herself, so your browser, game or show keeps focus and nothing in it changes. She identifies herself as `LYLA/0.1`, needs no keys, extension or browser setup, and won't read addresses on your own PC or home network. Some sites refuse background readers (Fandom wikis, for one); she then says she couldn't read the page and tries another result rather than guessing. Ask her to open a page if you want it in your browser.

She can also work your browser (Firefox, Chrome, Edge and others) through Windows UI Automation, the accessibility layer screen readers use: switch, open and close tabs, and on the page you're looking at, read its buttons, links and fields, click, type, and scroll. Typing and scrolling use real keystrokes, so she brings the browser forward first and stops if another app takes focus. She asks first (a banner in the main window) before clicks like Buy, Send, Post or Delete and before pressing Enter outside a search box, and never types into password fields.

## Layout

```
electron/          Main process and the secure preload bridge
core/              Assistant, personality, memory, permissions, logging
ai/                Language-model and speech provider abstractions
vision/            Capture, privacy, display layout, and visual understanding
tools/             Tools (schema, permission, execute)
plugin-sdk/        The contract between LYLA and installable plugins (types only)
core/plugins/      Plugin store (zip install), manager (on/off), and host
plugins/           Optional plugin packages, each built to its own release zip
tasks/             Placeholder for later scheduling and automations
config/            Defaults and persistent settings
shared/            IPC and shared types
src/ui/            Holographic React interface
tests/             Automated tests
```

## Design rules

- Natural language first. Slash commands are optional.
- Personality never overrides safety, intent, or accuracy.
- Tools do real work. A failed action is not reported as done.
- Remembering and forgetting ask for confirmation.
- Providers are swappable (`LLMProvider`, vision understanding, `VoiceProvider`).

## Privacy

- Settings and memory live in `%APPDATA%/lyla` (`lyla-config.json` and the memory store). API keys stay there.
- Conversation text is not written to logs unless conversation logging is turned on.
- Screen captures used for vision stay in the app user-data folder.
- Background awareness reads only Windows' now-playing titles and, when a player gives none, its window title. Nothing about it is saved.
- There is no always-on microphone. Speech today is playback only.

