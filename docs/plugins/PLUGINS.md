# LYLA plugins

LYLA ships without optional integrations. A plugin is a separate download that the user installs from a .zip, turns on in **Settings → Plugins**, and can remove again. LYLA never downloads plugin code itself.

## For users

1. Download the plugin zip from the [LYLA releases page](https://github.com/Stephen-Myers/Lyla/releases).
2. In LYLA, open **Settings → Plugins** and choose **Install plugin…**. Pick the zip. LYLA shows the plugin's name and version and warns that plugins run with LYLA's own access to the computer. Install only plugins you trust.
3. Check **Turn on …** for the plugin. Its settings appear under the switch, and its panel appears on the right side of the main window.
4. **How to set up …** under each plugin explains what else it needs.

Known plugins (currently Emulator AI) are listed with their switch and setup guide even before they are installed. Turning one on before it is installed is fine: it starts once it is installed.

Installed plugins live in `%APPDATA%/lyla/plugins/<id>/`. Their settings are kept in `lyla-config.json` under `plugins.<id>`, and survive removing and reinstalling the plugin.

## Releasing

Each GitHub release carries the LYLA installer and, as separate assets, one zip per plugin.

```bash
npm run electron:build              # LYLA itself (release/)
npm run build:plugin:emulator-ai    # release/plugins/emulator-ai-plugin-<version>.zip
```

Bump `version` in the plugin's `manifest.json` for each plugin release. Installing a newer zip over an older one replaces it; LYLA reloads the plugin without a restart.

## How it works

| Part | Where | Role |
|---|---|---|
| SDK | `plugin-sdk/` | The contract: `PluginContext`, `LylaPlugin`, the manifest schema, renderer types. `PLUGIN_API_VERSION` is 1 |
| Store | `core/plugins/store.ts` | Scans the plugins folder, validates manifests, installs zips (size limits, no unsafe paths, temp folder then swap), loads `main.js` |
| Manager | `core/plugins/manager.ts` | Loads only plugins the user turned on; deactivates on off, remove, or new version; records errors |
| Host | `core/plugins/host.ts` | Registers a plugin's tools while it is active, guards every call so a broken plugin cannot crash LYLA; plugins cannot replace built-in tools |
| Catalog | `config/pluginCatalog.ts` | Known plugins with download link and setup guide |
| UI | `src/ui/plugins.tsx`, `src/ui/components/PluginsSection.tsx` | Loads `renderer.js` for enabled plugins and shows panels and Settings |

A plugin package contains:

- `manifest.json`: `id`, `name`, `version`, `lylaApi` (must equal LYLA's plugin API version), `main`, optional `renderer`, `description`, `author`, `homepage`.
- `main.js`: an ES module exporting `activate(ctx: PluginContext): LylaPlugin`. It runs in LYLA's main process and gets everything through `ctx`: settings, logging, LYLA's model providers, notifications, and Mock-brain phrase routing. It bundles its own libraries.
- `renderer.js` (optional): an ES module exporting `activateRenderer(api)`, which returns a `Panel`, a `SettingsSection`, and `css`. LYLA serves it from the `lyla-plugin://<id>/` scheme, which only resolves files inside that plugin's folder. React is LYLA's copy, provided on `globalThis.__LYLA_PLUGIN_RUNTIME__`; plugin bundles alias `react` to it (see `plugins/emulator-ai/src/shims`).

Plugin source may import only *types* from LYLA. `tests/plugins.test.ts` checks this for Emulator AI and loads its built bundle.

## Developing a plugin

Put the package in `plugins/<id>/` with a `manifest.json`, `src/main.ts`, optional `src/renderer.tsx`, and a build script modeled on `plugins/emulator-ai/scripts/build.mjs`. During development, point LYLA at the built folder instead of installing the zip each time:

```powershell
$env:LYLA_DEV_PLUGINS = "plugins/emulator-ai/dist"; npm run dev
```

Development folders show up as installed but cannot be removed from Settings. To list a plugin in Settings before it is installed, add it to `config/pluginCatalog.ts`.
