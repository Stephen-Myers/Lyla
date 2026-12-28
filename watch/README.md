# Lyla on the watch

The program for the Waveshare ESP32-S3-Touch-AMOLED-2.06. The design is in
[docs/superpowers/specs/2026-12-27-lyla-watch-design.md](../docs/superpowers/specs/2026-12-27-lyla-watch-design.md).

You need the Arduino IDE with the **esp32** board package, version **3.3.11**.

| Command | What it does |
|---|---|
| `npm run watch:setup` | Fetches Waveshare's libraries (about 92 MB, once) |
| `npm run watch:build` | Builds the program |
| `npm run watch:flash -- --port COM3` | Builds it and puts it on the watch |
