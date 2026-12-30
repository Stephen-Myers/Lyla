import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type AssistantSnapshot,
  type AssistantState,
  type ListenCommand,
  type LylaConfig,
  type PluginActionResult,
  type PluginInfo,
  type SpeakPayload,
  type StreamChunk,
  type BrainRequest,
  type BrainSnapshot,
  type StorageUsage,
  type UsageReport,
  type SystemTelemetry,
  type UiMode,
  type VoiceClip,
  type WatchDetails,
  type WatchResult,
  type WatchStatus,
} from '../../shared/types';
import type { AvatarCue, AvatarFraming, AvatarInfo } from '../../shared/avatar';

export interface LylaBridge {
  getConfig: () => Promise<LylaConfig>;
  setConfig: (partial: Partial<LylaConfig>) => Promise<LylaConfig>;
  getSnapshot: () => Promise<AssistantSnapshot | null>;
  sendMessage: (text: string) => Promise<void>;
  stop: () => Promise<void>;
  setUiMode: (mode: UiMode) => Promise<UiMode>;
  respondConfirm: (id: string, accepted: boolean) => Promise<void>;
  onStream: (cb: (chunk: StreamChunk) => void) => () => void;
  onState: (cb: (state: AssistantState) => void) => () => void;
  onSnapshot: (cb: (snapshot: AssistantSnapshot) => void) => () => void;
  onTelemetry: (cb: (telemetry: SystemTelemetry) => void) => () => void;
  onConfirm: (cb: (payload: { id: string; message: string }) => void) => () => void;
  onConfirmClosed: (cb: (id: string) => void) => () => void;
  onSpeak: (cb: (payload: SpeakPayload) => void) => () => void;
  onStopSpeak: (cb: () => void) => () => void;
  /** Main window only: start, stop or cancel recording. */
  onVoiceListen: (cb: (command: ListenCommand) => void) => () => void;
  voiceClip: (clip: VoiceClip) => Promise<void>;
  /** Hands-free: speech started (interrupt her) or was too short to send. */
  voiceSpeech: (event: 'start' | 'drop') => void;
  /** Every queued clip has finished playing. */
  playbackIdle: () => void;
  getAvatar: () => Promise<AvatarInfo>;
  onAvatarChanged: (cb: (info: AvatarInfo) => void) => () => void;
  /** Moves the camera on her in every window now; saved shortly after. */
  setAvatarFraming: (framing: AvatarFraming) => void;
  /** The chosen .vrm file's bytes, or null when there is none. */
  loadAvatarModel: () => Promise<Uint8Array | null>;
  /** Opens a file picker in the main window and copies the chosen .vrm in. */
  chooseAvatar: () => Promise<{ ok: boolean; message: string }>;
  /** Main window only: mouth movement for the clip that just started playing. */
  avatarCue: (cue: AvatarCue) => void;
  onAvatarCue: (cb: (cue: AvatarCue) => void) => () => void;
  getPluginSnapshot: (id: string) => Promise<unknown>;
  pluginAction: (id: string, action: string, args?: unknown) => Promise<PluginActionResult>;
  onPluginSnapshot: (cb: (payload: { id: string; snapshot: unknown }) => void) => () => void;
  listPlugins: () => Promise<PluginInfo[]>;
  setPluginEnabled: (id: string, enabled: boolean) => Promise<PluginInfo[]>;
  installPlugin: () => Promise<PluginInstallResult>;
  uninstallPlugin: (id: string) => Promise<PluginInstallResult>;
  onPluginsChanged: (cb: (plugins: PluginInfo[]) => void) => () => void;
  getStorage: () => Promise<StorageUsage[]>;
  getUsage: () => Promise<UsageReport | null>;
  memory: <T = unknown>(request: BrainRequest) => Promise<T>;
  onBrain: (cb: (snapshot: BrainSnapshot) => void) => () => void;
  clearStorage: (id: string) => Promise<StorageUsage[]>;
  /** Overlay only: let clicks through (false) or catch them (true). */
  overlayInteractive: (on: boolean) => void;
  /** The overlay takes keyboard focus only while its text box is in use. */
  overlayTyping: (on: boolean) => void;
  overlayDrag: (dx: number, dy: number) => void;
  overlayDragEnd: () => void;
  showMain: () => void;
  /** Same as the talk key: start or send a recording. */
  talkPress: () => void;
  getWatch: () => Promise<WatchDetails>;
  setWatchEnabled: (on: boolean) => Promise<void>;
  /** Sends the plugged-in watch its Wi-Fi and a new pairing, and waits for it to connect. */
  setupWatch: (wifi: { wifiName: string; wifiPassword: string }) => Promise<WatchResult>;
  forgetWatch: () => Promise<WatchResult>;
  onWatch: (cb: (status: WatchStatus) => void) => () => void;
}

export interface PluginInstallResult {
  ok: boolean;
  message: string;
  plugins: PluginInfo[];
}

const bridge: LylaBridge = {
  getWatch: () => ipcRenderer.invoke(IPC.GET_WATCH),
  setWatchEnabled: (on) => ipcRenderer.invoke(IPC.SET_WATCH_ENABLED, on),
  setupWatch: (wifi) => ipcRenderer.invoke(IPC.SETUP_WATCH, wifi),
  forgetWatch: () => ipcRenderer.invoke(IPC.FORGET_WATCH),
  onWatch: (cb) => {
    const listener = (_event: IpcRendererEvent, status: WatchStatus) => cb(status);
    ipcRenderer.on(IPC.WATCH_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.WATCH_CHANGED, listener);
  },
  getConfig: () => ipcRenderer.invoke(IPC.GET_CONFIG),
  setConfig: (partial) => ipcRenderer.invoke(IPC.SET_CONFIG, partial),
  getSnapshot: () => ipcRenderer.invoke(IPC.GET_SNAPSHOT),
  sendMessage: (text) => ipcRenderer.invoke(IPC.SEND_MESSAGE, text),
  stop: () => ipcRenderer.invoke(IPC.STOP),
  setUiMode: (mode) => ipcRenderer.invoke(IPC.SET_UI_MODE, mode),
  respondConfirm: (id, accepted) => ipcRenderer.invoke(IPC.CONFIRM_RESPONSE, id, accepted),
  onStream: (cb) => {
    const listener = (_event: IpcRendererEvent, chunk: StreamChunk) => cb(chunk);
    ipcRenderer.on(IPC.STREAM, listener);
    return () => ipcRenderer.removeListener(IPC.STREAM, listener);
  },
  onState: (cb) => {
    const listener = (_event: IpcRendererEvent, state: AssistantState) => cb(state);
    ipcRenderer.on(IPC.STATE, listener);
    return () => ipcRenderer.removeListener(IPC.STATE, listener);
  },
  onSnapshot: (cb) => {
    const listener = (_event: IpcRendererEvent, snapshot: AssistantSnapshot) => cb(snapshot);
    ipcRenderer.on(IPC.TELEMETRY, listener);
    return () => ipcRenderer.removeListener(IPC.TELEMETRY, listener);
  },
  onTelemetry: (cb) => {
    const listener = (_event: IpcRendererEvent, telemetry: SystemTelemetry) => cb(telemetry);
    ipcRenderer.on(IPC.SYSTEM_TELEMETRY, listener);
    return () => ipcRenderer.removeListener(IPC.SYSTEM_TELEMETRY, listener);
  },
  onConfirm: (cb) => {
    const listener = (_event: IpcRendererEvent, payload: { id: string; message: string }) =>
      cb(payload);
    ipcRenderer.on(IPC.CONFIRM, listener);
    return () => ipcRenderer.removeListener(IPC.CONFIRM, listener);
  },
  onConfirmClosed: (cb) => {
    const listener = (_event: IpcRendererEvent, id: string) => cb(id);
    ipcRenderer.on(IPC.CONFIRM_CLOSED, listener);
    return () => ipcRenderer.removeListener(IPC.CONFIRM_CLOSED, listener);
  },
  onSpeak: (cb) => {
    const listener = (_event: IpcRendererEvent, payload: SpeakPayload) => cb(payload);
    ipcRenderer.on(IPC.SPEAK, listener);
    return () => ipcRenderer.removeListener(IPC.SPEAK, listener);
  },
  onStopSpeak: (cb) => {
    const listener = () => cb();
    ipcRenderer.on(IPC.STOP_SPEAK, listener);
    return () => ipcRenderer.removeListener(IPC.STOP_SPEAK, listener);
  },
  onVoiceListen: (cb) => {
    const listener = (_event: IpcRendererEvent, command: ListenCommand) => cb(command);
    ipcRenderer.on(IPC.VOICE_LISTEN, listener);
    return () => ipcRenderer.removeListener(IPC.VOICE_LISTEN, listener);
  },
  voiceClip: (clip) => ipcRenderer.invoke(IPC.VOICE_CLIP, clip),
  voiceSpeech: (event) => ipcRenderer.send(IPC.VOICE_SPEECH, event),
  playbackIdle: () => ipcRenderer.send(IPC.PLAYBACK_IDLE),
  getAvatar: () => ipcRenderer.invoke(IPC.GET_AVATAR),
  onAvatarChanged: (cb) => {
    const listener = (_event: IpcRendererEvent, info: AvatarInfo) => cb(info);
    ipcRenderer.on(IPC.AVATAR_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.AVATAR_CHANGED, listener);
  },
  setAvatarFraming: (framing) => ipcRenderer.send(IPC.SET_AVATAR_FRAMING, framing),
  loadAvatarModel: () => ipcRenderer.invoke(IPC.LOAD_AVATAR_MODEL),
  chooseAvatar: () => ipcRenderer.invoke(IPC.CHOOSE_AVATAR),
  avatarCue: (cue) => ipcRenderer.send(IPC.AVATAR_CUE, cue),
  onAvatarCue: (cb) => {
    const listener = (_event: IpcRendererEvent, cue: AvatarCue) => cb(cue);
    ipcRenderer.on(IPC.AVATAR_CUE, listener);
    return () => ipcRenderer.removeListener(IPC.AVATAR_CUE, listener);
  },
  getPluginSnapshot: (id) => ipcRenderer.invoke(IPC.GET_PLUGIN_SNAPSHOT, id),
  pluginAction: (id, action, args) => ipcRenderer.invoke(IPC.PLUGIN_ACTION, id, action, args ?? {}),
  onPluginSnapshot: (cb) => {
    const listener = (_event: IpcRendererEvent, payload: { id: string; snapshot: unknown }) =>
      cb(payload);
    ipcRenderer.on(IPC.PLUGIN_SNAPSHOT, listener);
    return () => ipcRenderer.removeListener(IPC.PLUGIN_SNAPSHOT, listener);
  },
  listPlugins: () => ipcRenderer.invoke(IPC.LIST_PLUGINS),
  setPluginEnabled: (id, enabled) => ipcRenderer.invoke(IPC.SET_PLUGIN_ENABLED, id, enabled),
  installPlugin: () => ipcRenderer.invoke(IPC.INSTALL_PLUGIN),
  uninstallPlugin: (id) => ipcRenderer.invoke(IPC.UNINSTALL_PLUGIN, id),
  getStorage: () => ipcRenderer.invoke(IPC.GET_STORAGE),
  getUsage: () => ipcRenderer.invoke(IPC.GET_USAGE),
  memory: (request) => ipcRenderer.invoke(IPC.MEMORY, request),
  onBrain: (cb) => {
    const listener = (_event: IpcRendererEvent, snapshot: BrainSnapshot) => cb(snapshot);
    ipcRenderer.on(IPC.BRAIN, listener);
    return () => ipcRenderer.removeListener(IPC.BRAIN, listener);
  },
  clearStorage: (id) => ipcRenderer.invoke(IPC.CLEAR_STORAGE, id),
  overlayInteractive: (on) => ipcRenderer.send(IPC.OVERLAY_INTERACTIVE, on),
  overlayTyping: (on) => ipcRenderer.send(IPC.OVERLAY_TYPING, on),
  overlayDrag: (dx, dy) => ipcRenderer.send(IPC.OVERLAY_DRAG, dx, dy),
  overlayDragEnd: () => ipcRenderer.send(IPC.OVERLAY_DRAG_END),
  showMain: () => ipcRenderer.send(IPC.SHOW_MAIN),
  talkPress: () => ipcRenderer.send(IPC.TALK_PRESS),
  onPluginsChanged: (cb) => {
    const listener = (_event: IpcRendererEvent, plugins: PluginInfo[]) => cb(plugins);
    ipcRenderer.on(IPC.PLUGINS_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.PLUGINS_CHANGED, listener);
  },
};

contextBridge.exposeInMainWorld('lyla', bridge);
