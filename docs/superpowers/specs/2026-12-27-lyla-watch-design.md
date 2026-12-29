# Lyla on the watch: design

Status: approved 2026-12-27. Date: 2026-12-27.

Items marked **(my call)** were not discussed; change any of them.

## What and why

The Waveshare ESP32-S3-Touch-AMOLED-2.06 starts straight into Lyla. Her head is on the screen, you talk to her and she answers aloud, and she can open and write in ordinary watch apps. I take the point to be one Lyla, on the desktop and on your wrist, with the same personality, voice and memory.

What you asked for:

- Lyla is the watch's main system, showing her 3D model, mainly the head.
- Two-way voice.
- Regular smartwatch apps that she can open and write in.
- She uses the PC when it is reachable and talks to the AI services directly when it isn't. PC mode is built first.

### Not included

- Phone notifications, calls, app installs, or a wake word.
- Syncing with Google or other calendars.
- Seeing or controlling the PC's screen while away from it.
- Updating the watch over Wi-Fi. Updates go over USB.

### It has failed if

- She claims to have written something that isn't in the app.
- Alarms depend on Wi-Fi or the PC.
- The watch behaves like a different character from the desktop Lyla.

## Facts it is built on

| Fact | Consequence |
|---|---|
| ESP32-S3R8, 8 MB PSRAM, 32 MB flash, 410 x 502 screen | No language model or live VRM rendering on the watch |
| Speaker, two microphones, clock chip, motion sensor, power chip | Voice, alarms and steps are possible |
| No vibration motor or included battery is documented | Alarms use sound and screen; battery life is unknown until measured |
| Waveshare's examples target ESP32 package 3.3.11; this PC has 4.0.0 | Use 3.3.11. 4.0 moves to ESP-IDF 6.1 and Waveshare doesn't mention it |
| Desktop Lyla accepts no connections from other devices | She needs a new watch link |
| Desktop voice is MP3; ElevenLabs also offers 16 kHz PCM | Watch replies use 16 kHz PCM, so the watch needs no MP3 decoder |
| No `.vrm` larger than 100 KB was found in the user folder on this PC | The head needs the model file from you |

## Approaches

**Where she thinks.** (1) PC only: simplest, but silent away from home. (2) Watch only: works anywhere, but has separate memory and keeps keys on the watch. (3) PC first, direct when it can't be reached. **You picked 3.**

**How her head is drawn.** (1) Render the VRM live: too heavy for this chip. (2) A simplified live 3D head: moves freely, but would no longer look like her. (3) Render the real model on the PC into images the watch plays back. **I picked 3**: it looks like her, but only has the angles and expressions rendered ahead of time.

**What the watch software is built with.** (1) Arduino with LVGL 9.3, matching your setup and Waveshare's examples. (2) ESP-IDF: more control, but a new toolchain. **I picked 1.**

## On the watch

```
+--------------------------+
| 10:42  Sun 27 Dec  PC 84%|   PC = using the PC, AWAY = direct,
|                          |   OFF = no connection
|        .-------.         |
|       /  Lyla's \        |
|       |   head  |        |   tap: talk
|       \         /        |   tap while she speaks: interrupt
|        '-------'         |   swipe up: apps
|                          |
|  "Added milk to To-do."  |   her words, fading after a few seconds
+--------------------------+
```

**Talking.** Tap her and speak. Recording ends after 0.8 s of silence, on a second tap, or at 60 s. She shows listening, thinking and speaking poses, and her mouth follows the loudness of her voice. There is no always-on microphone.

**Head.** Idle movement, blinking, mouth shapes, and the desktop's five moods: happy, sad, angry, surprised, relaxed. A PC script renders them from the `.vrm`. Until there is a model file, a simple placeholder orb is shown, as on the desktop.

Decided for stage 2 (2026-12-28):

- **Framing: head and shoulders.** You picked it over a face close-up and an upper-body view.
- **Movement in layers (my pick).** A 4-second loop of swaying and breathing, with separate eye and mouth pictures placed on top. Whole-picture film was the alternative: simpler, but only about a minute fits, and every mix of mood, mouth and position needs its own picture.
- **Exact pictures, not JPEG (my pick).** 16-bit colour, deflate-compressed: about 28 KB each for the stand-in, the same as JPEG, with no visible seams between layers and an unpacker already in the chip.
- **Stand-in model.** pixiv's `VRM1_Constraint_Twist_Sample` until your `.vrm` is available. Models and image packs are never committed.
- **Softer light than the desktop (my call),** so skin and white clothes don't wash out on this screen.

**Apps.**

| App | What Lyla can do in it |
|---|---|
| Notes | Create, read, add to, edit, delete |
| To-do | Add, read, tick off, delete |
| Alarms | Set, list, turn on or off, delete |
| Timer, Stopwatch | Start, pause, reset |
| Calendar (events kept on the watch) | Add, read, move, delete |
| Weather (Open-Meteo, no key) | Read |
| Steps (estimated from motion) | Read |
| Settings | Open only |

By hand, you can type with an on-screen keyboard. When Lyla uses an app, it opens and you see the change appear. Every deletion asks on the watch, and only a touch confirms it. She reports success only after the watch has saved the change.

**Sleep (my call).** The screen turns off after 15 s; the power button wakes it. Alarms use the clock chip and ring while asleep. Wi-Fi is off while asleep, so waking takes a moment to reconnect.

## The two ways she thinks

**PC mode.** The watch sends your recording to desktop Lyla, who transcribes, answers and speaks as usual. She uses the same chat, memory and personality. That turn's voice plays on the watch, not the PC. Permissions work as they do now, and any confirmation appears on both the watch and PC; the first answer counts.

- **One conversation (my call).** Desktop Lyla handles one reply at a time, and a new message stops the current one. The watch joins that same conversation, so speaking on the watch interrupts a reply on the PC, and the other way round.
- **Muting (my call).** Muting the PC, Do Not Disturb, or a fullscreen game doesn't silence the watch. The watch has its own volume and mute.
- **No voice set up.** If speech-to-text or ElevenLabs isn't set up in Lyla, the watch says which one is missing. Without ElevenLabs, replies appear as text.

**Away mode.** On any saved Wi-Fi, including a phone hotspot, the watch calls speech-to-text, the chat model and ElevenLabs itself.

- She has the watch apps, the time and the weather. She has no PC control or web search, and says so.
- She uses a copy of your personality settings, your core notes (about you, your relationship, your goals) and a short set of saved facts, refreshed whenever the PC connects. Facts marked sensitive or awaiting review are never copied.
- Away conversations are stored on the watch and handed to the PC on reconnection, once each, so she can learn from them.
- Ollama and other servers on your PC can't be reached, so you choose a cloud model for away mode in Lyla's settings: OpenAI or Anthropic.

**Switching.** The watch chooses at the start of each turn: PC if it answers within 1.5 s, otherwise away mode. It never switches during a turn. If the PC drops out after accepting a request, she says so instead of repeating it, because an action may already have run.

**No connection.** She says she can't think right now. Every app except Weather still works by hand.

## Setup and security

First-time setup is over the USB cable, from a new **Settings → Watch** page. It sends the Wi-Fi details, a pairing secret and the PC's certificate fingerprint. This replaces the pairing code I first suggested, because nothing secret crosses Wi-Fi before the devices trust each other.

- The PC link is encrypted, accepts only the paired watch, and is off until you turn it on. Windows may ask to allow it through the firewall; allow private networks only.
- Watch input is checked like any untrusted input: size limits and strict message formats.
- **Away mode is a separate switch, off by default.** Turning it on copies API keys to the watch.
- **Risk:** someone holding a lost watch could extract those keys, your Wi-Fi password, the copied notes and facts, and anything saved in the watch's apps. The chip can encrypt its storage, but turning that on is permanent, so it is not used. Use separate keys with spending limits for the watch. Settings shows this warning.
- **Forget watch** blocks it from the PC. Keys must also be revoked at each provider; the page says so.

## Parts

Everything goes in the main Lyla repository, because the watch and PC must agree on the same messages.

| Part | Responsibility |
|---|---|
| `watch/` | Arduino sketch: hardware drivers, screens, apps, storage, head player, voice |
| `watch/` brain interface | One interface with two versions, PC and direct, so screens and apps don't care which is used |
| `electron/main/watch/` | The PC link: connection, pairing, message checks |
| `tools/watch.ts` | The app tools; each runs on the watch and returns its real result |
| `core/assistant.ts` | Small change: a turn knows whether it came from the watch, so its audio goes there |
| `scripts/` head renderer | Turns the `.vrm` into the watch's image pack |
| Settings → Watch | Setup, away mode, forget watch |

The watch holds the only live copy of its app data, so there is nothing to merge. App data has its own storage area and survives software updates. Files are saved so that losing power mid-save keeps the previous version.

## Build order

Each stage gets its own plan and ends with something you can try on the watch.

1. **Board basics:** screen, touch, sound in and out, clock, battery, sleep.
2. **Her head:** renderer and player. Starts with a throwaway speed test to choose image size and frame rate; aim for 15 frames a second or better.
3. **Talking through the PC:** USB setup, the link, voice both ways.
4. **Apps:** all of them by hand, then her tools.
5. **Away mode:** direct services, copied facts, conversation hand-back.

## Testing

- PC side: Vitest, as in the rest of Lyla. Covers messages, pairing, routing audio, confirmations, and which facts may be copied.
- Watch logic that needs no hardware (storage, alarms, mode choice, message parsing): tests run on the PC.
- Hardware: a short checklist per stage on the real watch, including power loss while saving, Wi-Fi dropping mid-reply, and an alarm firing while asleep.

## Needed from you

1. Lyla's `.vrm` file, before stage 2.
2. The watch connected by a USB data cable, for stage 1. The PC did not see it when checked.
3. Before away mode: separate, spending-limited keys, which you enter yourself.

## Left to the builder

Image format and frame counts, exact message formats, screen styling (following the desktop's holographic look), storage layout, and step-counting method.
