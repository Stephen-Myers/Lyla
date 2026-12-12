# Companion Shell Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An always-on-top overlay (orb, speech bubble, hover input) that works on any monitor, a tray menu, automatic quiet mode, power pauses, a sandboxed renderer, and an installable build that updates itself from GitHub Releases.

**Architecture:** The overlay is a second `BrowserWindow` that loads the same renderer bundle with `#overlay`. A new main-process module (`electron/main/companion.ts`) owns the overlay window, tray, quiet polling and power events; its decisions come from a pure module (`electron/main/companionRules.ts`) that Vitest covers. The existing PowerShell helper gains a `mic` command.

**Tech Stack:** Electron 35, React 19, Vite 6, Vitest 3, electron-builder 25, electron-updater, @fontsource.

**Spec:** `docs/superpowers/specs/2026-12-11-companion-shell-design.md`

## Global Constraints

- No start at login, no hide-to-tray on close, no code signing.
- Closing the main window quits the app, overlay included; no LYLA process stays running.
- Quiet when: Do Not Disturb, or another program uses the mic, or the foreground window exactly covers a display and its process is not on the allow list.
- While quiet: overlay hidden (never `show()`, only `showInactive()` when it returns), nothing spoken; chat still updates.
- Bubble: newest assistant message, visible while streaming and 8 s after complete; messages present when the overlay loads are not shown.
- Drag threshold 4 px; quiet poll 3 s; updater check at startup and every 6 h, packaged builds only.
- Overlay position fallback: bottom-right of the primary display's work area, 24 px margin.
- Commands in docs and hand-offs are Git Bash.

## Review Focus

1. **Clicking the desktop** makes Explorer's full-screen "Program Manager" window the foreground; LYLA must not go quiet. (Task 1 test `explorer is never fullscreen`.)
2. **A maximized window with an auto-hidden taskbar** reports bounds 8 px past each edge; that is not fullscreen. (Task 1 test `maximized window is not fullscreen`.)
3. **Display scaling at 125–150 %** may give the helper physical pixels; a fullscreen game must still count. (Task 1 test `matches physical bounds`.)
4. **LYLA's own window in front, or LYLA's own mic use** must not make it quiet. (Task 1 tests `own window` and `own mic`.)
5. **PowerShell helper missing or timed out** returns null; LYLA stays not-quiet unless Do Not Disturb is on. (Task 1 test `helper failure`.)

---

### Task 1: Pure companion rules

**Files:**
- Create: `electron/main/companionRules.ts` (no `electron` import)
- Test: `tests/companion.test.ts`

**Interfaces:**
- Consumes: `Rect` from `vision/types`, `ForegroundWindow` from `vision/window/inspector`.
- Produces:
  - `interface MicEntry { app: string; start: number; stop: number }` — declared in `vision/window/inspector.ts` (Task 2 uses it there) and imported here.
  - `isFullscreen(win: Rect, displayRects: Rect[]): boolean` — every edge within 2 px of some rect.
  - `micInUse(entries: MicEntry[] | null, ownExePath: string): boolean` — `stop === 0 && start > 0`, ignoring the entry whose `app` (with `#` read as `\`) equals `ownExePath`, case-insensitive.
  - `shouldBeQuiet(input: { dnd: boolean; micInUse: boolean; foreground: ForegroundWindow | null; displayRects: Rect[]; allowApps: string[]; ownPid: number }): boolean` — order: dnd, mic, null foreground → false, own pid → false, process `explorer` → false, allow list (case-insensitive, `.exe` optional) → false, else `isFullscreen`.
  - `overlayPosition(saved: { x: number; y: number } | null, workAreas: Rect[], primaryWorkArea: Rect, size: { width: number; height: number }): { x: number; y: number }` — saved if the window's centre lies in some work area, else primary bottom-right with 24 px margin.

- [ ] **Step 1: Write the failing tests** in `tests/companion.test.ts`:
  - `exact display bounds are fullscreen`: `isFullscreen({x:0,y:0,width:1920,height:1080}, [{x:0,y:0,width:1920,height:1080}])` → true; on a second display at x=1920 → true.
  - `maximized window is not fullscreen`: `{x:-8,y:-8,width:1936,height:1096}` vs 1920×1080 → false.
  - `matches physical bounds`: `{x:0,y:0,width:2880,height:1620}` vs rects `[{0,0,1920,1080},{0,0,2880,1620}]` → true.
  - `explorer is never fullscreen`: foreground `processName: 'explorer'` covering the display → `shouldBeQuiet` false.
  - `own window`: `processId === ownPid` covering the display → false.
  - `allow list`: `processName: 'retroarch'`, allow `['RetroArch.exe']` → false; allow `[]` → true.
  - `helper failure`: foreground null, micInUse false, dnd false → false; dnd true → true.
  - `own mic`: entries `[{app:'C:#LYLA#LYLA.exe',start:5,stop:0}]`, own `C:\LYLA\LYLA.exe` → false; add `{app:'Zoom.exe…',start:5,stop:0}` → true; `{start:5,stop:9}` → false; null → false.
  - `overlay position`: saved inside a work area → returned unchanged; saved at `{x:5000,y:0}` with only a 1920×1040 primary and size 340×260 → `{x:1556,y:756}`; null → same fallback.
- [ ] **Step 2:** Run `npx vitest run tests/companion.test.ts` — FAIL (module missing).
- [ ] **Step 3:** Implement the four functions in `electron/main/companionRules.ts`.
- [ ] **Step 4:** Run `npx vitest run tests/companion.test.ts` — PASS.
- [ ] **Step 5:** Commit `electron/main/companionRules.ts tests/companion.test.ts`.

### Task 2: Microphone query in the window helper

**Files:**
- Modify: `vision/window/windows.ts`, `vision/window/inspector.ts`
- Test: `tests/companion.test.ts`

**Interfaces:**
- Consumes: `MicEntry` from `vision/window/inspector.ts` (Task 1).
- Produces: `WindowInspector.getMicrophoneUsers?(): Promise<MicEntry[] | null>`; `parseMicEntries(raw: string | null): MicEntry[] | null` exported from `windows.ts`.

- [ ] **Step 1: Failing tests:** `parseMicEntries('[{"app":"a","start":1,"stop":0}]')` → one entry; `'[]'` → `[]`; `null` and `'nope'` → null. Plus a `skipIf(process.platform !== 'win32')` test that `getMicrophoneUsers()` resolves to an array and the same helper process answers a following `getForegroundWindow()`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** In `SERVER_SCRIPT` add `Get-LylaMic`: read children of `HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone` and its `NonPackaged` subkey, keep those with `LastUsedTimeStart`, output `ConvertTo-Json -Compress -InputObject @($items)` with fields `app` (PSChildName), `start`, `stop`. The loop answers `mic` with it and anything else with the foreground payload. Generalize `request()` to `request(command: 'fg' | 'mic'): Promise<string | null>` behind the existing queue.
- [ ] **Step 4:** Run `npx vitest run tests/companion.test.ts tests/performance.test.ts` — PASS.
- [ ] **Step 5:** Commit.

### Task 3: Config, IPC, bridge, and speech silencing

**Files:**
- Modify: `shared/types.ts`, `config/defaults.ts`, `electron/preload/index.ts`, `core/assistant.ts`, `electron/main/index.ts`
- Test: `tests/companion.test.ts`

**Interfaces:**
- Produces:
  - `interface CompanionConfig { overlay: boolean; allowFullscreenApps: string[]; overlayPosition: { x: number; y: number } | null }`, `LylaConfig.companion`. Default `{ overlay: true, allowFullscreenApps: [], overlayPosition: null }`; `mergeConfig` and the `SET_CONFIG` merge keep arrays whole like `vision.excludedApplications`.
  - IPC: `OVERLAY_INTERACTIVE: 'lyla:overlay-interactive'`, `OVERLAY_DRAG: 'lyla:overlay-drag'`, `OVERLAY_DRAG_END: 'lyla:overlay-drag-end'`, `SHOW_MAIN: 'lyla:show-main'`.
  - Bridge: `overlayInteractive(on: boolean): void`, `overlayDrag(dx: number, dy: number): void`, `overlayDragEnd(): void`, `showMain(): void` (all `ipcRenderer.send`).
  - `LylaAssistant.setSilenced(silenced: boolean): void` — while true, `speak()` returns to idle without synthesizing; turning it on emits `stopSpeak`.
  - `LylaAssistant.setVisionSuspended(suspended: boolean): void` — `screens.stop()` / `screens.start()`.
  - In `index.ts`, extract the `SET_CONFIG` body into `applyConfig(partial: Partial<LylaConfig>): LylaConfig` (also merges `companion`).
- [ ] **Step 1: Failing tests:** `mergeConfig({})` has the default `companion`; `mergeConfig({ companion: { allowFullscreenApps: ['x'] } as never })` keeps `['x']` and `overlay: true`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement the types, defaults, merge, bridge, assistant methods and `applyConfig`.
- [ ] **Step 4:** `npm run typecheck && npm test` — PASS.
- [ ] **Step 5:** Commit.

### Task 4: Overlay view

**Files:**
- Create: `src/ui/Overlay.tsx`
- Modify: `src/ui/main.tsx` (render `Overlay` and add `overlay` class to `<html>` when `location.hash === '#overlay'`), `src/ui/styles.css`

**Interfaces:**
- Consumes: bridge from Task 3; `HoloAvatar`; `onSnapshot`, `onState`, `getSnapshot`, `sendMessage`.

- [ ] **Step 1:** Build `Overlay`: transparent page; orb bottom-right; bubble above it with the newest assistant message (ids present in the first snapshot are ignored; hide 8 s after `status === 'complete'`, stays while hovered); input shown while the orb or bubble is hovered or the input has focus or text, Enter sends and clears. Hit elements carry `data-hit`; a `mousemove` listener calls `overlayInteractive(true/false)` only when the value changes, and `mouseleave` on the document sends false. Orb uses pointer capture: movement sends `overlayDrag(dx, dy)` from `screenX/screenY` deltas; on release, total movement under 4 px calls `showMain()`, otherwise `overlayDragEnd()`.
- [ ] **Step 2:** CSS: `html.overlay, html.overlay body, html.overlay #root { background: transparent }`; bubble in the existing holo palette; no `backdrop-filter`.
- [ ] **Step 3:** `npm run typecheck` — PASS. Commit.

### Task 5: Main-process companion (overlay window, tray, quiet, power, close quits)

**Files:**
- Create: `electron/main/companion.ts`
- Modify: `electron/main/index.ts`

**Interfaces:**
- Consumes: Tasks 1–3. One `WindowsWindowInspector` created in `index.ts` via `createWindowInspector()` and passed both to `createElectronCaptureProvider({ inspector })` and the companion.
- Produces: `startCompanion(deps: { preload: string; loadView(win: BrowserWindow, hash?: string): void; iconPath: string; inspector: WindowInspector; assistant: LylaAssistant; getConfig(): LylaConfig; applyConfig(p: Partial<LylaConfig>): LylaConfig; showMain(): void }): { setUpdateReady(version: string): void; dispose(): void }`.

- [ ] **Step 1:** Overlay window 340×260: `frame:false, transparent:true, resizable:false, skipTaskbar:true, alwaysOnTop:true, hasShadow:false, show:false`, `sandbox:true`, `setAlwaysOnTop(true, 'floating')`, `setIgnoreMouseEvents(true, { forward: true })`, placed by `overlayPosition(...)`; re-placed on `screen` `display-removed` / `display-metrics-changed`. IPC: interactive → `setIgnoreMouseEvents(!on, { forward: true })`; drag → `setPosition(x+dx, y+dy)`; drag end → `applyConfig({ companion: { ...c, overlayPosition } })`; show-main → `deps.showMain()`.
- [ ] **Step 2:** Tray from `iconPath` resized to 16 px, tooltip "LYLA", click → showMain. Menu: Open LYLA; Show overlay (checkbox, saved via `applyConfig`); Mute (runtime); Pause vision (checkbox on `vision.paused`, via `applyConfig`); Do Not Disturb (runtime); `Update ${v} ready, installs when you quit` (disabled, only after `setUpdateReady`); separator; Quit → `app.quit()`. Rebuild the menu on every change.
- [ ] **Step 3:** Every 3 s (skipped while suspended): foreground + mic from the inspector, display rects = each display's `bounds` plus `screen.dipToScreenRect(null, bounds)`, `shouldBeQuiet(...)` with `ownPid: process.pid`, `micInUse(entries, process.execPath)`. Apply: `assistant.setSilenced(muted || quiet)`; overlay `showInactive()` when `companion.overlay && !quiet`, else `hide()`. Log each quiet change with its reason at info level.
- [ ] **Step 4:** `powerMonitor` `lock-screen`/`suspend` → suspended, `assistant.setVisionSuspended(true)`, `setTelemetryActive(false)`; `unlock-screen`/`resume` → reverse (telemetry follows main-window visibility as today).
- [ ] **Step 5:** In `index.ts`: broadcast `STREAM`, `STATE`, `TELEMETRY` (snapshot) to all windows; keep the others main-window only. `mainWindow.on('closed')` → `app.quit()`. Move shutdown work from `window-all-closed` to `will-quit` and add `companion.dispose()`. Main window gets `sandbox: true` and `icon`. `iconPath`: `build/icon.png` in dev, `process.resourcesPath/icon.png` packaged.
- [ ] **Step 6:** `npm run typecheck && npm test` — PASS. Run `npm run dev`, then check by hand: the orb appears; dragging it to another monitor and restarting brings it back there; clicking it raises the main window; hovering shows the input and a message sent there gets a reply in the bubble; clicks elsewhere pass through; a fullscreen video hides it (log shows the reason); closing the main window ends every LYLA process (`tasklist | grep -i electron` is empty). Commit.

### Task 6: Settings → Companion

**Files:**
- Modify: `src/ui/components/SettingsModal.tsx`

- [ ] **Step 1:** A "Companion" `<h2>` after Vision with a "Show overlay" checkbox and a comma-separated "Apps that can be fullscreen without hiding LYLA" field bound to `draft.companion` (split, trim, drop empties), following the Vision section's patterns.
- [ ] **Step 2:** `npm run typecheck` — PASS; in `npm run dev`, saving the setting hides and shows the overlay. Commit.

### Task 7: Hardening (CSP and fonts)

**Files:**
- Modify: `index.html`, `src/ui/main.tsx`, `package.json`

- [ ] **Step 1:** `npm i -D @fontsource/orbitron @fontsource/sora`; import Orbitron 400/500/600/700 and Sora 300/400/500/600 CSS in `main.tsx`; remove the Google Fonts links.
- [ ] **Step 2:** CSP becomes `default-src 'self'; script-src 'self' lyla-plugin:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self' lyla-plugin:; media-src 'self' blob:`.
- [ ] **Step 3:** `npm run build` passes; `npm run dev` shows the same fonts, no CSP errors in the console, and the Emulator AI panel loads when enabled. Commit.

### Task 8: Icon, packaging, auto-update

**Files:**
- Create: `scripts/make-icon.mjs`, `build/icon.png`, `electron/main/updater.ts`
- Modify: `package.json`, `vite.config.ts`, `electron/main/index.ts`, `README.md`

**Interfaces:**
- Produces: `startUpdater(onReady: (version: string) => void): void` — no-op unless `app.isPackaged`; `autoDownload` on, `autoInstallOnAppQuit` on, errors logged as warnings, check now and every 6 h (`unref`).

- [ ] **Step 1:** `scripts/make-icon.mjs` writes a 256×256 RGBA PNG of the orb (dark disc, cyan ring, two eyes) with `node:zlib`; run `node scripts/make-icon.mjs`; look at `build/icon.png`.
- [ ] **Step 2:** `npm i electron-updater`; add it to the main build's `external`; implement `updater.ts`; call it in `index.ts` with `companion.setUpdateReady`.
- [ ] **Step 3:** `package.json` `build`: `"publish": [{ "provider": "github", "owner": "Stephen-Myers", "repo": "Lyla" }]`, `"extraResources": [{ "from": "build/icon.png", "to": "icon.png" }]`, `win.icon: "build/icon.png"`.
- [ ] **Step 4:** `npm run electron:build` completes and writes `release/LYLA Setup 0.1.0.exe` and `release/latest.yml`.
- [ ] **Step 5:** Launch `release/win-unpacked/LYLA.exe`; check its log for "LYLA online", no errors about `node:sqlite` or the window helper, the overlay and tray appear, and closing the window leaves no `LYLA.exe` in `tasklist`.
- [ ] **Step 6:** README: how to publish a release in Git Bash (bump `version`, `GH_TOKEN=... npx electron-builder --publish always`), and that the installer is unsigned (SmartScreen: More info → Run anyway). Update `docs/COMPANION_PLAN.md` Phase 3 status. Commit.
