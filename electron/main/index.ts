import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  globalShortcut,
  net,
  protocol,
  safeStorage,
  shell,
} from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LylaAssistant } from '../../core/assistant';
import { loadConfig, saveConfig } from '../../config/store';
import { mergePlugins } from '../../config/defaults';
import { logger } from '../../core/logging';
import { Janitor, type RetentionRule } from '../../core/janitor';
import { closeAllMemoryStores, legacyMemoryFiles, memoryPathIn } from '../../core/memory';
import {
  IPC,
  type BrainRequest,
  type ListenCommand,
  type LylaConfig,
  type PluginActionResult,
  type PluginInfo,
  type UiMode,
} from '../../shared/types';
import { PluginInstallError, PluginStore } from '../../core/plugins/store';
import { createElectronCaptureProvider } from '../../vision/capture/electron';
import { preprocessWithElectron } from '../../vision/preprocess/electron';
import { PrivacyManager } from '../../vision/privacy';
import { ScreenManager } from '../../vision/ScreenManager';
import { createWindowInspector } from '../../vision/window/create';
import { avatarFraming, isAvatarCue, type AvatarInfo } from '../../shared/avatar';
import { avatarModelPath, avatarStamp, installAvatarFile, readAvatarModel } from './avatarFile';
import { startCompanion, type Companion } from './companion';
import { startUpdater } from './updater';
import { createPushToTalk } from './pushToTalk';
import { createWatch, type Watch } from './watch';
import { isPrivateAddress, startWatchServer } from './watch/server';
import { windowsUsb } from './watch/usb';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let assistant: LylaAssistant | null = null;
let companion: Companion | null = null;
let watch: Watch | null = null;
let pushToTalk: ReturnType<typeof createPushToTalk> | null = null;

const isDev = !app.isPackaged;

// One LYLA at a time: a second copy would write the same memory and config files.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) {
  app.quit();
} else {
  app.on('second-instance', () => showMain());
}

function showMain(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const iconPath = app.isPackaged
  ? path.join(process.resourcesPath, 'icon.png')
  : path.join(__dirname, '../../build/icon.png');

const mainVisible = () => Boolean(mainWindow?.isVisible() && !mainWindow.isMinimized());

/** Main UI, or the overlay with hash 'overlay'. */
function loadView(win: BrowserWindow, hash?: string): void {
  const devUrl = process.env.VITE_DEV_SERVER_URL || (isDev ? 'http://localhost:5173' : null);
  if (devUrl) void win.loadURL(hash ? `${devUrl}#${hash}` : devUrl);
  else void win.loadFile(path.join(__dirname, '../../dist/index.html'), hash ? { hash } : undefined);
}
let pluginStore: PluginStore | null = null;

/** Plugin UI code is served to the renderer from this scheme, never from arbitrary files. */
const PLUGIN_SCHEME = 'lyla-plugin';
protocol.registerSchemesAsPrivileged([
  { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

function registerPluginProtocol(store: PluginStore): void {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    const url = new URL(request.url);
    const file = store.resolveFile(url.hostname, decodeURIComponent(url.pathname.replace(/^\/+/, '')));
    if (!file) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Cache-Control', 'no-store');
    if (file.endsWith('.js') || file.endsWith('.mjs')) headers.set('Content-Type', 'text/javascript');
    return new Response(response.body, { status: response.status, headers });
  });
}

function pluginRendererUrl(id: string, file: string, version: string): string {
  return `${PLUGIN_SCHEME}://${id}/${file}?v=${encodeURIComponent(version)}`;
}

/** Development only: extra unpacked plugin folders, separated by the path delimiter. */
function devPluginDirs(): string[] {
  const raw = process.env.LYLA_DEV_PLUGINS;
  if (!raw) return [];
  return raw.split(path.delimiter).map((d) => path.resolve(d.trim())).filter(Boolean);
}

function resolvePreloadPath(): string {
  const candidates = [
    path.join(__dirname, '../preload/index.cjs'),
    path.join(__dirname, '../preload/index.mjs'),
    path.join(__dirname, '../preload/index.js'),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(`LYLA preload script not found. Looked in:\n${candidates.join('\n')}`);
  }
  return found;
}

const WINDOW_SIZES: Record<UiMode, { width: number; height: number }> = {
  minimal: { width: 420, height: 640 },
  desktop: { width: 1280, height: 820 },
};

function createWindow(): void {
  const preload = resolvePreloadPath();
  logger.info('electron', 'Using preload', { preload });

  mainWindow = new BrowserWindow({
    // Opens at the size of the mode it was left in.
    ...WINDOW_SIZES[(assistant?.getConfig() ?? loadConfig()).uiMode],
    minWidth: 420,
    minHeight: 520,
    backgroundColor: '#05080f',
    title: 'LYLA',
    icon: iconPath,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    logger.error('electron', 'Preload failed', { preloadPath, error: String(error) });
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  loadView(mainWindow);

  // Telemetry refreshes only while the window can be seen.
  const updateTelemetry = () => assistant?.setTelemetryActive(mainVisible());
  mainWindow.on('show', updateTelemetry);
  mainWindow.on('hide', updateTelemetry);
  mainWindow.on('minimize', updateTelemetry);
  mainWindow.on('restore', updateTelemetry);

  // Closing the main window quits LYLA, overlay included, so nothing keeps running.
  mainWindow.on('closed', () => {
    mainWindow = null;
    assistant?.setTelemetryActive(false);
    app.quit();
  });
}

function avatarInfo(): AvatarInfo {
  const config = assistant?.getConfig() ?? loadConfig();
  return {
    mode: config.companion.avatar,
    modelStamp: avatarStamp(avatarModelPath(app.getPath('userData'))),
    offsetX: config.companion.avatarOffsetX,
    offsetY: config.companion.avatarOffsetY,
    zoom: config.companion.avatarZoom,
    width: config.companion.avatarWidth,
    height: config.companion.avatarHeight,
  };
}

/** To the main window and the overlay. */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, payload);
}

function wireAssistant(instance: LylaAssistant): void {
  instance.on('stream', (chunk) => broadcast(IPC.STREAM, chunk));
  instance.on('state', (state) => broadcast(IPC.STATE, state));
  instance.on('snapshot', (snapshot) => broadcast(IPC.TELEMETRY, snapshot));
  instance.on('telemetry', (telemetry) => {
    mainWindow?.webContents.send(IPC.SYSTEM_TELEMETRY, telemetry);
  });
  instance.on('confirm', (payload) => {
    mainWindow?.webContents.send(IPC.CONFIRM, payload);
  });
  instance.on('confirmClosed', (id) => {
    mainWindow?.webContents.send(IPC.CONFIRM_CLOSED, id);
  });
  instance.on('speak', (payload) => {
    if (payload.to === 'pc') mainWindow?.webContents.send(IPC.SPEAK, payload);
  });
  instance.on('stopSpeak', () => {
    mainWindow?.webContents.send(IPC.STOP_SPEAK);
  });
  instance.on('pluginSnapshot', (payload) => {
    mainWindow?.webContents.send(IPC.PLUGIN_SNAPSHOT, payload);
  });
  instance.on('brain', (snapshot) => {
    mainWindow?.webContents.send(IPC.BRAIN, snapshot);
  });
  instance.on('configChanged', (config) => {
    saveConfig(config);
    companion?.refresh();
  });
  instance.on('pluginsChanged', (plugins) => {
    mainWindow?.webContents.send(IPC.PLUGINS_CHANGED, plugins);
  });
}

let janitor: Janitor | null = null;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What LYLA keeps in its user-data folder, and for how long. */
function retentionRules(userData: string, captureDir: string, keepCaptures: boolean): RetentionRule[] {
  return [
    {
      id: 'captures',
      label: 'Saved screenshots',
      dir: captureDir,
      match: /\.(png|jpe?g)$/i,
      ...(keepCaptures ? { maxFiles: 50, maxAgeMs: DAY_MS } : { maxFiles: 0 }),
      clearable: true,
    },
    {
      id: 'logs',
      label: 'Logs',
      dir: path.join(userData, 'logs'),
      match: /^lyla-\d{4}-\d{2}-\d{2}(-\d+)?\.log$/,
      maxAgeMs: 14 * DAY_MS,
      keep: () => [logger.currentLogPath()],
      clearable: true,
    },
    {
      id: 'config-backups',
      label: 'Config backups',
      dir: userData,
      match: /^lyla-config\.json\.corrupt-\d+\.bak$/,
      maxFiles: 3,
      clearable: true,
    },
    {
      id: 'memory',
      label: 'Memory',
      dir: path.dirname(memoryPathIn(userData)),
      match: /\.(db|db-wal|db-shm|json|bak)$/,
      clearable: false,
    },
  ];
}

/** Merge a settings change into the saved config and hand it to the assistant. */
/** Chromium slows timers in hidden windows, which would deafen hands-free while the window is minimized or under a game. */
function keepListeningWhenHidden(config: LylaConfig): void {
  mainWindow?.webContents.setBackgroundThrottling(!config.voice.alwaysListening);
}

function applyConfig(partial: Partial<LylaConfig>): LylaConfig {
  const current = assistant?.getConfig() ?? loadConfig();
  const next = saveConfig({
    ...current,
    ...partial,
    personality: { ...current.personality, ...partial.personality },
    voice: { ...current.voice, ...partial.voice },
    permissions: { ...current.permissions, ...partial.permissions },
    user: { ...current.user, ...partial.user },
    llm: { ...current.llm, ...partial.llm },
    logging: { ...current.logging, ...partial.logging },
    vision: { ...current.vision, ...partial.vision },
    memory: { ...current.memory, ...partial.memory },
    companion: { ...current.companion, ...partial.companion },
    watch: { ...current.watch, ...partial.watch },
    // Only settings change here; turning a plugin on or off goes through SET_PLUGIN_ENABLED.
    plugins: mergePlugins(
      Object.fromEntries(
        Object.entries({ ...current.plugins, ...partial.plugins }).map(([id, entry]) => [
          id,
          { enabled: current.plugins[id]?.enabled ?? false, settings: entry?.settings ?? {} },
        ]),
      ),
    ),
  });
  assistant?.setConfig(next);
  keepListeningWhenHidden(next);
  return next;
}

/** Where the watch may find this PC, the likeliest first. */
function homeAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((all) => all ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isPrivateAddress(a.address) && !a.address.startsWith('169.254.'))
    .map((a) => a.address)
    .sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')));
}

function startWatch(instance: LylaAssistant): Watch {
  const made = createWatch({
    file: path.join(app.getPath('userData'), 'watch-pairing.bin'),
    box: { encrypt: (text) => safeStorage.encryptString(text), decrypt: (bytes) => safeStorage.decryptString(bytes) },
    assistant: instance,
    enabled: () => instance.getConfig().watch.enabled,
    setEnabled: (on) => void applyConfig({ watch: { enabled: on } }),
    changed: (status) => mainWindow?.webContents.send(IPC.WATCH_CHANGED, status),
    usb: windowsUsb,
    startServer: startWatchServer,
    addresses: homeAddresses,
    computer: os.hostname(),
  });
  ipcMain.handle(IPC.GET_WATCH, () => made.look());
  ipcMain.handle(IPC.SET_WATCH_ENABLED, (_event, on: unknown) => made.setEnabled(on === true));
  ipcMain.handle(IPC.SETUP_WATCH, (_event, wifi: { wifiName?: unknown; wifiPassword?: unknown } | undefined) =>
    made.setup({ wifiName: String(wifi?.wifiName ?? ''), wifiPassword: String(wifi?.wifiPassword ?? '') }),
  );
  ipcMain.handle(IPC.FORGET_WATCH, () => made.forget());
  void made.start();
  return made;
}

function registerIpc(): void {
  ipcMain.handle(IPC.GET_CONFIG, () => assistant?.getConfig() ?? loadConfig());

  ipcMain.handle(IPC.SET_CONFIG, (_event, { watch: _own, ...partial }: Partial<LylaConfig>) => {
    // The watch has its own buttons, which act at once; Save would undo them with what it saw earlier.
    const next = applyConfig(partial);
    companion?.refresh();
    broadcast(IPC.AVATAR_CHANGED, avatarInfo());
    // Turning off "Save screenshots" removes the ones already saved.
    janitor?.sweep();
    return next;
  });

  ipcMain.handle(IPC.MEMORY, async (_event, request: BrainRequest) => {
    if (!assistant || !request || typeof request.action !== 'string') return null;
    if (request.action === 'export') {
      const data = await assistant.handleBrain(request);
      const options = {
        title: 'Export LYLA memory',
        defaultPath: `lyla-memory-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      };
      const picked = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
      if (picked.canceled || !picked.filePath) return { ok: false };
      fs.writeFileSync(picked.filePath, JSON.stringify(data, null, 2), 'utf8');
      return { ok: true, path: picked.filePath };
    }
    if (request.action === 'wipe') {
      const options = {
        type: 'warning' as const,
        buttons: ['Cancel', 'Erase everything'],
        defaultId: 0,
        cancelId: 0,
        title: 'Erase LYLA memory',
        message: 'Erase all of LYLA\'s memory?',
        detail: 'Every remembered fact, saved conversation, and core note will be deleted. This cannot be undone. Export first if you want a copy.',
      };
      const answer = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
      if (answer.response !== 1) return assistant.brainSnapshot();
    }
    return assistant.handleBrain(request);
  });

  ipcMain.handle(IPC.GET_STORAGE, () => janitor?.usage() ?? []);
  ipcMain.handle(IPC.GET_USAGE, () => assistant?.getUsage() ?? null);
  ipcMain.handle(IPC.CLEAR_STORAGE, (_event, id: string) => janitor?.clear(id) ?? []);

  ipcMain.handle(IPC.GET_SNAPSHOT, () => assistant?.getSnapshot() ?? null);

  ipcMain.handle(IPC.SEND_MESSAGE, async (_event, text: string) => {
    if (!assistant) return;
    await assistant.handleSlashOrMessage(text);
  });

  ipcMain.handle(IPC.STOP, () => {
    assistant?.abortActive('Stopped by user');
  });

  ipcMain.handle(IPC.SET_UI_MODE, (_event, requested: UiMode) => {
    const mode: UiMode = requested === 'minimal' ? 'minimal' : 'desktop';
    assistant?.setUiMode(mode);
    const current = assistant?.getConfig() ?? loadConfig();
    saveConfig({ ...current, uiMode: mode });
    if (!mainWindow) return mode;
    const size = WINDOW_SIZES[mode];
    mainWindow.setSize(size.width, size.height, true);
    return mode;
  });

  ipcMain.handle(IPC.CONFIRM_RESPONSE, (_event, id: string, accepted: boolean) => {
    assistant?.resolveConfirm(id, accepted);
  });

  ipcMain.handle(IPC.GET_PLUGIN_SNAPSHOT, (_event, id: string) =>
    typeof id === 'string' ? (assistant?.getPluginSnapshot(id) ?? null) : null,
  );

  ipcMain.handle(
    IPC.PLUGIN_ACTION,
    async (_event, id: string, action: string, args: unknown): Promise<PluginActionResult> => {
      if (!assistant) return { ok: false, message: 'Assistant is not ready.' };
      if (typeof id !== 'string' || typeof action !== 'string') {
        return { ok: false, message: 'Invalid plugin action.' };
      }
      return assistant.handlePluginAction(id, action, args);
    },
  );

  ipcMain.handle(IPC.LIST_PLUGINS, (): PluginInfo[] => assistant?.listPlugins() ?? []);

  ipcMain.handle(IPC.SET_PLUGIN_ENABLED, async (_event, id: string, enabled: boolean) => {
    if (!assistant || typeof id !== 'string' || typeof enabled !== 'boolean') return assistant?.listPlugins() ?? [];
    return assistant.setPluginEnabled(id, enabled);
  });

  ipcMain.handle(IPC.INSTALL_PLUGIN, async (): Promise<{ ok: boolean; message: string; plugins: PluginInfo[] }> => {
    const list = () => assistant?.listPlugins() ?? [];
    if (!pluginStore || !mainWindow) return { ok: false, message: 'LYLA is not ready.', plugins: list() };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Install a LYLA plugin',
      properties: ['openFile'],
      filters: [{ name: 'LYLA plugin', extensions: ['zip'] }],
    });
    const zipPath = picked.filePaths[0];
    if (picked.canceled || !zipPath) return { ok: false, message: '', plugins: list() };
    try {
      const { manifest } = pluginStore.inspectZip(zipPath);
      const existing = list().find((p) => p.id === manifest.id && p.installed);
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'Install plugin',
        message: `${existing ? 'Replace' : 'Install'} ${manifest.name} ${manifest.version}?`,
        detail:
          (existing ? `Version ${existing.version} is installed now.\n\n` : '') +
          'Plugins run inside LYLA with the same access to this computer as LYLA itself. ' +
          'Only install plugins from a source you trust, such as the official LYLA releases page.',
        buttons: [existing ? 'Replace' : 'Install', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      if (answer.response !== 0) return { ok: false, message: '', plugins: list() };
      pluginStore.installZip(zipPath);
      await assistant?.syncPlugins();
      logger.info('plugin', `Installed ${manifest.id} ${manifest.version}`);
      return { ok: true, message: `${manifest.name} ${manifest.version} installed.`, plugins: list() };
    } catch (error) {
      const message =
        error instanceof PluginInstallError ? error.message : `Install failed: ${error instanceof Error ? error.message : String(error)}`;
      logger.warn('plugin', 'Install failed', error);
      return { ok: false, message, plugins: list() };
    }
  });

  ipcMain.handle(IPC.UNINSTALL_PLUGIN, async (_event, id: string) => {
    const list = () => assistant?.listPlugins() ?? [];
    if (!pluginStore || !mainWindow || typeof id !== 'string') return { ok: false, message: '', plugins: list() };
    const info = list().find((p) => p.id === id);
    if (!info?.installed) return { ok: false, message: 'That plugin is not installed.', plugins: list() };
    const answer = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: 'Remove plugin',
      message: `Remove ${info.name}?`,
      detail: 'Its files are deleted from LYLA. Your settings for it are kept, so reinstalling restores them.',
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer.response !== 0) return { ok: false, message: '', plugins: list() };
    if (info.enabled) await assistant?.setPluginEnabled(id, false);
    const removed = pluginStore.uninstall(id);
    await assistant?.syncPlugins();
    return {
      ok: removed,
      message: removed ? `${info.name} removed.` : 'That plugin is a development folder and cannot be removed here.',
      plugins: list(),
    };
  });

  ipcMain.handle(IPC.VOICE_CLIP, (_event, clip: unknown) => {
    // A clip can also come unasked (the mic failed or was unplugged): stop waiting for one.
    // Hands-free clips aren't push-to-talk's, so they leave its recording alone.
    if ((clip as { source?: unknown } | null)?.source !== 'hands-free') pushToTalk?.reset();
    return assistant?.hear(clip);
  });
  ipcMain.on(IPC.VOICE_SPEECH, (_event, what: unknown) => {
    if (what === 'start') {
      assistant?.heardSpeech();
    } else if (what === 'drop') assistant?.cancelListening();
  });
  ipcMain.on(IPC.PLAYBACK_IDLE, () => assistant?.playbackIdle());

  ipcMain.handle(IPC.GET_AVATAR, () => avatarInfo());
  ipcMain.handle(IPC.LOAD_AVATAR_MODEL, () => readAvatarModel(avatarModelPath(app.getPath('userData'))));
  ipcMain.handle(IPC.CHOOSE_AVATAR, async (): Promise<{ ok: boolean; message: string }> => {
    if (!mainWindow) return { ok: false, message: 'LYLA is not ready.' };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "Choose LYLA's 3D model",
      properties: ['openFile'],
      filters: [{ name: 'VRM model', extensions: ['vrm'] }],
    });
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return { ok: false, message: '' };
    try {
      const result = installAvatarFile(file, avatarModelPath(app.getPath('userData')));
      if (!result.ok) return result;
      logger.info('avatar', `Model set from ${path.basename(file)}`);
      broadcast(IPC.AVATAR_CHANGED, avatarInfo());
      return { ok: true, message: `${path.basename(file)} loaded.` };
    } catch (error) {
      return { ok: false, message: `Couldn't copy the model: ${error instanceof Error ? error.message : String(error)}` };
    }
  });
  let framingSave: NodeJS.Timeout | undefined;
  ipcMain.on(IPC.SET_AVATAR_FRAMING, (_event, value: unknown) => {
    const framing = avatarFraming(value);
    if (!framing) return;
    const framed = {
      avatarOffsetX: framing.offsetX,
      avatarOffsetY: framing.offsetY,
      avatarZoom: framing.zoom,
      avatarWidth: framing.width,
      avatarHeight: framing.height,
    };
    broadcast(IPC.AVATAR_CHANGED, { ...avatarInfo(), ...framing });
    companion?.previewSize({ ...(assistant?.getConfig() ?? loadConfig()).companion, ...framed });
    clearTimeout(framingSave);
    // Saved once the slider rests: saving rebuilds the assistant's providers.
    framingSave = setTimeout(() => {
      applyConfig({ companion: framed } as Partial<LylaConfig>);
      companion?.refresh();
    }, 500);
  });
  ipcMain.on(IPC.AVATAR_CUE, (_event, cue: unknown) => {
    if (isAvatarCue(cue)) broadcast(IPC.AVATAR_CUE, cue);
  });

  ipcMain.handle(IPC.RUN_COMMAND, async (_event, command: string) => {
    if (!assistant) return;
    await assistant.handleSlashOrMessage(command);
  });
}

app.whenReady().then(() => {
  if (!isPrimaryInstance) return;
  const config = loadConfig();
  logger.configure(config.logging);
  const userData = app.getPath('userData');
  logger.initFileSink(userData);
  const memoryPath = memoryPathIn(userData);
  const captureDir = path.join(app.getPath('userData'), 'vision-captures');
  // One PowerShell helper answers both screen vision and quiet-mode checks.
  const inspector = createWindowInspector();
  const screenManager = new ScreenManager({
    capture: createElectronCaptureProvider({
      captureDir,
      inspector,
      keepCaptures: () => (assistant?.getConfig() ?? config).vision.keepCaptures,
    }),
    privacy: new PrivacyManager(config.vision),
    config: config.vision,
    prepareImage: preprocessWithElectron,
  });
  janitor = new Janitor(() =>
    retentionRules(userData, captureDir, (assistant?.getConfig() ?? config).vision.keepCaptures),
  );
  janitor.start();
  pluginStore = new PluginStore(path.join(app.getPath('userData'), 'plugins'), isDev ? devPluginDirs() : []);
  registerPluginProtocol(pluginStore);
  assistant = new LylaAssistant(config, {
    screenManager,
    memoryPath,
    legacyMemoryFiles: legacyMemoryFiles(userData),
    pluginSource: pluginStore, pluginRendererUrl, windowInspector: inspector });
  wireAssistant(assistant);
  assistant.start();
  registerIpc();
  createWindow();
  watch = startWatch(assistant);
  keepListeningWhenHidden(assistant.getConfig());
  companion = startCompanion({
    preload: resolvePreloadPath(),
    loadView,
    iconPath,
    inspector,
    assistant,
    getConfig: () => assistant?.getConfig() ?? loadConfig(),
    applyConfig,
    showMain,
    mainVisible,
  });
  startUpdater((version) => companion?.setUpdateReady(version));

  // The main window records and plays audio; it exists for as long as LYLA runs.
  const listen = (command: ListenCommand) => mainWindow?.webContents.send(IPC.VOICE_LISTEN, command);
  const talk = createPushToTalk({
    canListen: () => assistant?.canListen() ?? false,
    fallback: showMain,
    start: () => {
      assistant?.startListening();
      listen({ action: 'start', deviceId: assistant?.getConfig().voice.microphoneDeviceId ?? null });
    },
    finish: (action) => {
      listen({ action });
      if (action === 'cancel') assistant?.cancelListening();
    },
    armEscape: (on) => {
      if (on) globalShortcut.register('Escape', () => talk.escape());
      else globalShortcut.unregister('Escape');
    },
  });
  pushToTalk = talk;
  // Clicking her orb on the overlay talks, like the talk key; it opens the window only if speech-to-text is off.
  ipcMain.on(IPC.TALK_PRESS, () => talk.press());

  try {
    globalShortcut.register(config.voice.hotkey || 'Alt+Space', () => talk.press());
  } catch (error) {
    logger.warn('hotkey', 'Failed to register hotkey', error);
  }
  const handsFreeKey = config.voice.handsFreeHotkey || 'Alt+Shift+Space';
  const toggleHandsFree = () =>
    assistant?.toggleHandsFree((on) => {
      const voice = (assistant?.getConfig() ?? loadConfig()).voice;
      applyConfig({ voice: { ...voice, alwaysListening: on } });
    });
  try {
    if (!globalShortcut.register(handsFreeKey, toggleHandsFree)) {
      logger.warn('hotkey', 'Could not register the hands-free hotkey', handsFreeKey);
    }
  } catch (error) {
    logger.warn('hotkey', 'Invalid hands-free hotkey', error);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  companion?.dispose();
  companion = null;
  pushToTalk?.dispose();
  void watch?.stop();
  janitor?.stop();
  assistant?.stopServices();
  closeAllMemoryStores();
  globalShortcut.unregisterAll();
});
