# LYLA

**LYLA** (LYrate Lifeform Approximation) is a personal AI assistant for Windows. It is capable, playful, and useful — inspired by the *behavioral qualities* of assistants like JARVIS and Spider-Man 2099's LYLA, not a themed chatbot skin.

You talk to it in natural language, by typing or out loud. It can check the machine, open apps, use your browser, search the web, remember things, look at your screens, and speak its replies.

Demo: https://youtu.be/vGrE1i8dQUA

## What it does

- Streaming chat with a tool loop, so actions are real and failures are reported
- Swappable language models: Mock, OpenAI, Anthropic, or a local Ollama server
- Screen vision: list displays, read the active window, and look at a screen, window, or region
- Web search and page reading in the background, plus switching tabs and using pages in your browser
- Long-term memory: she learns from conversations, and you can review, edit, export, or erase it all in the Brain panel
- Spoken replies through ElevenLabs, sentence by sentence while the reply is still being written
- Voice input by push-to-talk or hands-free, and you can interrupt her by talking
- Remarks of her own now and then, decided by a local model
- Usage and cost tracking for paid models and voice, with an optional daily limit on her unprompted remarks
- Holographic desktop UI with avatar states, telemetry, an activity feed, and a vision panel
- An orb or your own 3D character (`.vrm`) that lip-syncs, gestures, and changes expression
- Window layouts: minimal and desktop
- An always-on-top companion overlay you can drag to any monitor, and a tray menu
- Stop a running reply with the **Stop** button, `stop`, or `/stop`

## Quick start

LYLA runs on Windows. There is no published installer yet, so run her from source with [Node.js](https://nodejs.org) 24:

```bash
npm install
npm run dev
```

Use the LYLA desktop window that opens. The Vite page in a normal browser has no Electron bridge, so the assistant will not start there.

```bash
npm test
```

The tests need a Node.js build whose SQLite includes full-text search (FTS5). Node 24 has it; on Node 23.6, the memory tests fail with `no such module: fts5`.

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

**Speaking.** Under **Settings → Voice (ElevenLabs)**, turn on **Speak replies aloud** and paste an API key plus a voice ID. LYLA sends each sentence to ElevenLabs as soon as the model finishes writing it, so she starts talking before the reply is done.

With an `eleven_v4` model, she can also direct her own delivery with audio tags such as `[laughs]` or `[whispers]`. The tags are never read aloud or shown in the chat, and they drive the 3D character's expressions.

**Listening.** Under **Settings → Speech to text**, set the provider to **OpenAI-compatible**. It uses OpenAI by default and can reuse your OpenAI chat key. To keep audio on your PC, point the server address at a local Whisper server.

| Control | What it does |
|---------|--------------|
| `Alt+Space` | Starts recording; press again to send. It sends on its own after 60 seconds. |
| `Esc` | Cancels the recording |
| `Alt+Shift+Space` | Turns hands-free listening on or off |

If speech to text is off, `Alt+Space` brings the window forward instead.

**Hands-free** is off by default and meant for a headset. The microphone stays open, but a loudness check on your PC decides when you are talking, and nothing is sent until it hears about half a second of sound. A recording ends after 0.8 seconds of silence. Loud background noise can set it off; the **Sensitivity** slider adjusts that.

**Interrupting her.** Pressing `Alt+Space` stops her voice and the reply right away. In hands-free, she stops once what you said is transcribed and contains words, so a cough or a noise doesn't cut her off.

There is no wake word yet.

### Memory

Everything is stored in a SQLite database on your PC. After a conversation ends, a background pass summarizes it and picks out lasting facts, merging duplicates and replacing outdated ones. That pass uses your chat model unless you set another under **Settings → Memory**, where you can also turn learning off.

| When she learns something new | Behavior |
|------|----------|
| Save it | Saves without asking |
| Save it, but ask about sensitive things | The default. Health, money, relationships, legal matters, and anything read from your screen wait for your review |
| Always ask in the Brain panel | Everything waits for your review |

Asking her to remember or forget something always brings up a confirmation. Forgetting also removes it from saved conversations, so she doesn't learn it again.

To search memory by meaning as well as keywords, run `ollama pull nomic-embed-text`. Without it, she uses keywords only.

### Vision

**Allow screen vision** is on by default. Modes:

| Mode | Behavior |
|------|----------|
| On demand | Captures only when you ask it to look |
| Visual context | Samples the active application on an interval. No screenshots |
| Continuous | Reserved. It does not capture yet |

A vision model is optional. Leave it empty to use the chat model. With Ollama, a vision model such as `llava` can read the image locally.

**Keep vision on this machine** blocks OpenAI and Anthropic from receiving screenshots. Screenshots are not written to disk unless you turn on **Save screenshots to disk**, which keeps the newest 50 from the last day. Password managers and similar apps are excluded from capture. You can also pause vision without changing the rest of the settings.

### Companion overlay

While LYLA is open, a small orb sits on top of your other windows, bottom-right of the main screen at first. Her replies and plugin news show in a speech bubble that fades after a few seconds. Drag the orb to move her to any monitor; she remembers the spot. Hover to get a text box, and click the orb or bubble to bring up the full window. Clicks anywhere else go through to whatever is underneath.

She goes quiet (overlay hidden, nothing spoken aloud) while another app is fullscreen or another program is using the microphone, or when you turn on **Do Not Disturb** in the tray. Her messages still land in the chat. Apps listed under **Settings → Companion** can be fullscreen without hiding her, which is useful for an emulator. Vision and telemetry pause while the PC is locked or asleep.

She also notices what's playing out of sight, from Windows' now-playing info (the media panel by the volume control): the app, the title it reports, and whether it's playing. Netflix only reports "Netflix", so she knows a show is on but not which episode. She can mention it once when something has played in the background for about 2 minutes and once after 45, through the same quiet rules and cooldowns as her other remarks, and she knows it when you ask. Background windows are never screenshotted, and apps on the vision exclusion list are left out.

To swap the orb for a 3D character, choose a `.vrm` file under **Settings → Companion**. You can adjust her camera and size there.

The tray icon has Open, Show overlay, Mute, Pause vision, Do Not Disturb, and Quit. Closing the main window quits LYLA completely. LYLA never starts on its own at login.

### Watch

LYLA can also live on a [Waveshare ESP32-S3-Touch-AMOLED-2.06 watch](watch/README.md): tap her, talk, and the answer plays on your wrist. The watch talks only to this PC over your home Wi-Fi, so LYLA must be open. Put the program on the watch first, then plug it in and use **Settings → Watch**. Questions asked there join the same chat, and anything that needs your OK can be answered on either one.

### Speaking up on her own

LYLA can make a short remark when you switch apps, work on one thing for a long time, hit an error, or come back to the PC. A local Ollama model (`gemma4:12b` by default) may glance at the screen to decide whether it's worth saying anything, and that screenshot goes only to Ollama. If the answer is yes, your chat model writes the remark from a one-line description.

She adjusts to whether you reply or brush her off. The **Proactivity** slider under **Settings → Personality** sets how often she speaks up (0 is never), and clearing the local model turns it off too.

### Usage and cost

**Settings → Usage** counts tokens, transcribed audio, and spoken characters for today, the last 7 days, and this month. Enter your providers' prices to see costs. An optional daily limit stops her unprompted remarks until midnight; it does not block replies you ask for. Local models are not counted.

### Plugins (optional)

LYLA works on its own. Optional add-ons are separate .zip files, installed from **Settings → Plugins → Install plugin…**. None are on the [releases page](https://github.com/Stephen-Myers/Lyla/releases) yet, so build them with `npm run build:plugins`, which writes them to `release/plugins/`. Each plugin has an on/off switch and a setup guide there. See [docs/plugins/PLUGINS.md](docs/plugins/PLUGINS.md).

- **Emulator AI.** LYLA starts, controls, and supervises [Emulator AI](docs/plugins/EMULATOR_AI.md), a separate app whose own agents play GBA games. Install `emulator-ai-plugin-<version>.zip`, turn it on, paste the integration token, then ask "Start playing", "Pause the game", or "Why is the AI stuck?". Turn on **Director mode** to make LYLA the player: she makes the in-game choices (names, character, starter, how boldly to play) in character, shaped by her personality and your Personality notes, and comments as she plays. For games whose character creation options are hard to find, add a character creation sheet (JSON, in Settings) so she and the team know every option. Supervision defaults to passive (watch and report). To try it without Emulator AI, run `npm run mock:emulator-ai`.

## Things to try

| You say | LYLA does |
|--------|-----------|
| `Hey LYLA` | Says hello |
| `What's my system status?` | Reads CPU, memory, and battery |
| `Open Chrome` | Launches Chrome |
| `Search for the best Japanese learning resources` | Searches DuckDuckGo in the background and answers from the results |
| `Remember that I want to learn Japanese` | Stores a memory after you confirm |
| `What do I want to learn?` | Recalls that memory |
| `What screens do I have?` | Lists connected displays |
| `Look at my screen and explain what I'm working on` | Captures and describes the display |
| `stop`, `/stop`, or the Stop button | Aborts the active reply |

Web search and page reading run in the background: LYLA fetches DuckDuckGo's results and the pages she picks herself, so your browser, game or show keeps focus and nothing in it changes. She identifies herself as `LYLA/0.1`, needs no keys, extension or browser setup, and won't read addresses on your own PC or home network. Some sites refuse background readers (Fandom wikis, for one); she then says she couldn't read the page and tries another result rather than guessing. Ask her to open a page if you want it in your browser.

She can also work your browser (Firefox, Chrome, Edge and others) through Windows UI Automation, the accessibility layer screen readers use: switch, open and close tabs, and on the page you're looking at, read its buttons, links and fields, click, type, and scroll. Typing and scrolling use real keystrokes, so she brings the browser forward first and stops if another app takes focus. She asks first (a banner in the main window) before clicks like Buy, Send, Post or Delete and before pressing Enter outside a search box, and never types into password fields.

## Layout

```
electron/          Main process and the secure preload bridge
core/              Assistant, personality, memory, permissions, logging
ai/                Language models, text-to-speech, speech-to-text, and hands-free listening
vision/            Capture, privacy, display layout, and visual understanding
tools/             Tools (schema, permission, execute)
plugin-sdk/        The contract between LYLA and installable plugins (types only)
core/plugins/      Plugin store (zip install), manager (on/off), and host
plugins/           Optional plugin packages, each built to its own release zip
tasks/             Placeholder for later scheduling and automations
config/            Defaults and persistent settings
shared/            IPC and shared types
src/ui/            Holographic React interface
watch/             The program for the watch, and the tools that build and install it
tests/             Automated tests
```

## Design rules

- Natural language first. Slash commands are optional.
- Personality never overrides safety, intent, or accuracy.
- Tools do real work. A failed action is not reported as done.
- Asking her to remember or forget something needs confirmation. What she learns by herself follows your save setting.
- Providers are swappable (`LLMProvider`, vision understanding, `VoiceProvider`, `SpeechToTextProvider`).

## Privacy

- The watch connection is off until you set up a watch. It accepts only that watch, only from your own network, and is encrypted. The secret is kept encrypted on this PC. The watch holds your Wi-Fi password, but none of your API keys. It listens only after you tap it.
- Settings and memory live in `%APPDATA%/lyla` (`lyla-config.json` and `memory/lyla.db`). Each API key is sent only to the service it belongs to.
- Conversations are saved in the memory database. They are not written to logs unless conversation logging is turned on.
- With a cloud provider, your messages, the memories she uses, and any screenshots you ask her to read go to that provider. Text she speaks goes to ElevenLabs, and voice recordings go to the speech-to-text server you set.
- Screenshots stay in memory unless you turn on **Save screenshots to disk**, which keeps them in the app's user-data folder.
- Background awareness reads only Windows' now-playing titles and, when a player gives none, its window title. Nothing about it is saved.
- The microphone is off unless you are recording or hands-free is on. In hands-free, sound is checked on your PC and nothing is sent until it hears speech.

