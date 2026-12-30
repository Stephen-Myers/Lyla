# Watch Stage 4: Apps (outline)

> **This is an outline, not a plan to build from yet.** Once stage 3 is merged, turn it into a full plan with superpowers:writing-plans, using the interfaces stage 3 really ended up with. Have the user read that plan before building.

**Goal:** Ordinary watch apps you can use by hand, and that Lyla can open and write in.

**Spec:** `docs/superpowers/specs/2026-12-27-lyla-watch-design.md` ("Apps", "Parts", "It has failed if")

**Build all the apps by hand first, then her tools.** That order is in the approved design.

## What the design already fixes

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

- When she uses an app, it opens and you see the change.
- Every deletion asks on the watch, and only a touch there confirms it. Not her, and not the PC.
- She says something was done only after the watch has saved it and said so.
- The watch holds the only live copy. Nothing is synced.
- Losing power in the middle of saving keeps the previous version.
- Alarms never depend on Wi-Fi or the PC.
- Apps open with a swipe up from her. Typing uses an on-screen keyboard.

## Likely tasks

1. **Storage.** LittleFS on the existing 4 MB `userdata` area. Save by writing a new file, checking it, then renaming it over the old one. Plain C++ behind a small file interface, so PC tests can cut the power at every step of a save. Never format on a failed start unless the area is blank: show the problem instead, or one bad read would erase everything. Limits per app, and a clear "full" message.
2. **Notes, To-do and Calendar:** the data and rules in `src/core`, tested on the PC. Ids that are never reused, so "delete the second one" can't hit the wrong item.
3. **Alarms, Timer, Stopwatch.** The clock chip holds one alarm: always set it to the next one due, and set it again after every change, ring and restart. Repeat days, snooze, several due in the same minute, one that came due while the watch was off, and the clock being changed. Replaces the test-only `wake-in`.
4. **App screens and keyboard:** the app list, one screen per app, back by swiping, LVGL's keyboard. Try one app with the user before doing the rest.
5. **Weather and Steps.** Open-Meteo is a public service: send only the place, rounded to about 10 km, and say so on the page. Show how old the weather is. Steps from the motion chip, tested on recorded movements, reset at midnight.
6. **Settings app:** volume, mute, brightness, screen time, text color (asked for on 2026-12-29: another model may make her words hard to read), Wi-Fi state, storage left. Takes over stage 3's swipe-down panel or keeps it as a shortcut.
7. **Her tools:** `tools/watch.ts`. The PC sends one action, the watch does it, saves it, shows it, and returns the real result. New messages on the stage 3 link: `do {id, app, action, ...}` and `did {id, ok, text}`. An id the watch has already done returns its first result instead of doing it twice. No answer within 10 s means "I don't know whether that was saved", never "done". The tools exist only while the watch is connected, for turns from the PC as well as the watch.
8. **The whole thing with the user:** a list of checks like stage 3's, including pulling the power while saving, and an alarm during a turn.

## Questions for the user when planning

- Where the weather is for: typed once in Settings → Watch, or found from the internet address? Recommended: typed.
- 12-hour time was chosen for the clock on 2026-12-28. Use it in Alarms and Calendar too? Recommended: yes.
- Should alarms get louder until answered, and for how long? There is no vibration motor.
- Fahrenheit or Celsius.

## Watch out for

- The watch gets the time only when it is set up, so it misses later time zone and daylight saving changes. The PC could send it at every connection.
- Stage 3's reader takes only flat messages. Keep `do` flat; lists come back from the watch as text.
- What she reads from notes goes to the chat model. Text inside a note is data, not an instruction to her.
- `userdata` is marked `spiffs` in `partitions.csv`. LittleFS can use it by name; check this first.
- Internal memory is tight after Wi-Fi. Build a screen when it opens and free it when it closes.
