/** Shared types used by main process, preload, and renderer. */

import type { AvatarMode } from './avatar';

export type UiMode = 'minimal' | 'desktop';

export type AssistantState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'working'
  | 'warning'
  | 'error'
  | 'celebrating'
  | 'amused';

export type PermissionLevel = 'safe' | 'confirm' | 'dangerous' | 'disabled';

export type LlmProviderId = 'openai' | 'anthropic' | 'ollama' | 'mock';

export type ProactivityLevel = 'disabled' | 'minimal' | 'normal' | 'proactive';

export interface PersonalityConfig {
  humor: number;
  sarcasm: number;
  verbosity: number;
  formality: number;
  proactivity: number;
  lylaMode: boolean;
  nickname: string;
  speakingSpeed: number;
  /** The user's own description of LYLA's character: tastes, quirks, how bold she is. */
  notes: string;
}

export interface VoiceConfig {
  enabled: boolean;
  wakeWordEnabled: boolean;
  wakeWord: string;
  alwaysListening: boolean;
  pushToTalk: boolean;
  sensitivity: number;
  hotkey: string;
  /** Toggles hands-free listening (alwaysListening). */
  handsFreeHotkey: string;
  ttsProvider: 'edge' | 'openai' | 'elevenlabs' | 'local' | 'none';
  /** 'openai' means any OpenAI-compatible transcription server. */
  sttProvider: 'openai' | 'none';
  /** Transcription server, e.g. https://api.openai.com/v1 or a local Whisper server. */
  sttBaseUrl: string;
  /** Empty: the OpenAI chat key is used, but only for api.openai.com. */
  sttApiKey: string;
  sttModel: string;
  /** ElevenLabs voice ID (from the voice URL / voice settings). */
  voiceId: string;
  /** ElevenLabs (or other TTS) API key. */
  apiKey: string;
  /** ElevenLabs model, e.g. eleven_v4, eleven_v4_turbo or eleven_multilingual_v2. */
  modelId: string;
  microphoneDeviceId: string | null;
}

/** The pairing secret is not here: every window can read the settings. */
export interface WatchConfig {
  /** Listen for the paired watch. */
  enabled: boolean;
}

export interface WatchStatus {
  enabled: boolean;
  paired: boolean;
  connected: boolean;
  /** Plugged in, as far as Windows said last time. */
  usb: boolean;
  problem: string;
}

export interface WatchDetails extends WatchStatus {
  /** What the watch has to do without. */
  missing: '' | 'stt' | 'voice' | 'stt,voice';
  /** The Wi-Fi this PC is on, exactly as it is spelled. */
  wifiName: string;
}

export interface WatchResult {
  ok: boolean;
  message: string;
}

export interface PermissionConfig {
  computerControl: boolean;
  fileReading: boolean;
  fileModification: PermissionLevel;
  applicationInstall: PermissionLevel;
  purchases: PermissionLevel;
  systemDestruction: PermissionLevel;
  terminalExecution: PermissionLevel;
  webAccess: boolean;
  clipboardAccess: boolean;
}

export interface UserProfile {
  name: string;
  preferredName: string;
  timezone: string;
  location: string;
  preferences: Record<string, unknown>;
  communicationStyle: Record<string, unknown>;
  projects: string[];
}

export interface LlmConfig {
  provider: LlmProviderId;
  model: string;
  apiKey: string;
  baseUrl: string;
  temperature: number;
  maxTokens: number;
  streaming: boolean;
}

export interface LoggingConfig {
  level: 'debug' | 'info' | 'warn' | 'error';
  conversationLogging: boolean;
}

export type VisionMode = 'on_demand' | 'visual_context' | 'continuous';

export interface VisionConfig {
  /** Master switch for any screen vision. */
  enabled: boolean;
  /** Temporary pause without changing other settings. */
  paused: boolean;
  mode: VisionMode;
  /** Lightweight active-window sampling interval (visual_context mode). */
  contextIntervalMs: number;
  /** Reserved for later continuous capture; unused in Phase 1. */
  continuousIntervalMs: number;
  /** When on, cloud vision providers refuse to send the screen off this machine. */
  localOnly: boolean;
  /** Optional vision model. Leave empty to use the chat model. */
  model: string;
  excludedApplications: string[];
  excludedDisplayIds: string[];
  /** Save each screenshot as a PNG for debugging. Off: images stay in memory only. */
  keepCaptures: boolean;
}

export interface VisionSnapshot {
  enabled: boolean;
  paused: boolean;
  mode: VisionMode;
  looking: boolean;
  indicator: string;
  displays: Array<{
    id: string;
    index: number;
    label: string;
    name: string;
    width: number;
    height: number;
    scalePercent: number;
    rotation: number;
    position: 'primary' | 'left' | 'right' | 'above' | 'below' | 'secondary';
    isPrimary: boolean;
  }>;
  activeWindow: {
    title: string;
    application: string;
    processName: string;
    displayId: string | null;
    displayLabel: string | null;
  } | null;
  lastObservation: string | null;
  lastCaptureAt: number | null;
}

/** Saved state of one installable plugin. */
export interface PluginConfigEntry {
  enabled: boolean;
  /** Plugin-owned settings. LYLA stores them and never interprets them. */
  settings: Record<string, unknown>;
}

/**
 * How LYLA saves what she learns from conversations:
 * - auto: everything she learns is saved.
 * - ask-sensitive: ordinary facts are saved; health, relationships, money,
 *   and anything seen on screen wait for approval in the Brain panel.
 * - ask: everything waits for approval.
 */
export type MemorySavePolicy = 'auto' | 'ask-sensitive' | 'ask';

export interface MemoryConfig {
  /** Learn facts and episode summaries from conversations on her own. */
  autoLearn: boolean;
  savePolicy: MemorySavePolicy;
  /** Local embeddings through Ollama; off means keyword search only. */
  embeddings: 'ollama' | 'off';
  embeddingModel: string;
  ollamaUrl: string;
  /** Model for summaries and learning; blank uses the chat model. */
  backgroundModel: string;
}

/** The always-on-top overlay and when LYLA keeps quiet. */
/** Prices the user enters for the cost meter. Null = not priced. */
export interface UsageConfig {
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  sttPerMin: number | null;
  voicePer1kChars: number | null;
  /** Dollars per day; once reached she stops speaking up on her own until tomorrow. */
  dailyLimit: number | null;
}

/** What she has used of paid services, by purpose. */
export type UsagePurpose = 'chat' | 'memory' | 'remarks' | 'plugins' | 'vision' | 'speech_to_text' | 'voice';

export interface UsageDelta {
  inputTokens?: number;
  outputTokens?: number;
  audioMs?: number;
  chars?: number;
}

/** One day's totals for one purpose. */
export interface UsageRow {
  day: string;
  purpose: UsagePurpose;
  inputTokens: number;
  outputTokens: number;
  audioMs: number;
  chars: number;
}

export interface UsageTotal {
  /** Dollars for the priced parts, or null when something was used and nothing of it has a price. */
  dollars: number | null;
  /** Some usage had no price, so dollars leaves it out. */
  unpriced: boolean;
  inputTokens: number;
  outputTokens: number;
  audioMs: number;
  chars: number;
}

export interface UsageSummary {
  today: UsageTotal;
  week: UsageTotal;
  month: UsageTotal;
  byPurpose: Array<UsageTotal & { purpose: UsagePurpose }>;
}

/** Settings → Usage: the totals plus the prices they were priced with. */
export interface UsageReport {
  summary: UsageSummary;
  prices: UsageConfig;
}

export interface CompanionConfig {
  overlay: boolean;
  /** Process names that may be fullscreen without making LYLA quiet, e.g. an emulator. */
  allowFullscreenApps: string[];
  /** Top-left of the overlay window in screen coordinates; null puts it bottom-right of the main display. */
  overlayPosition: { x: number; y: number } | null;
  /** Ollama model that glances at the screen and decides whether she speaks up. Empty turns that off. */
  localModel: string;
  /** The orb, or the 3D character from `avatar/avatar.vrm` (the orb while there is no file). */
  avatar: AvatarMode;
  /** Centimetres to move the 3D character up (+) or down (−) in her frame, for models whose head is cut off. */
  avatarOffsetY: number;
  /** Centimetres to move her right (+) or left (−) in her frame. */
  avatarOffsetX: number;
  /** Camera zoom in percent; 100 is head and shoulders, lower shows more of her. */
  avatarZoom: number;
  /** The 3D character's size in the overlay, in pixels; the overlay window grows to fit. */
  avatarWidth: number;
  avatarHeight: number;
}

export type FactKind = 'fact' | 'preference' | 'person' | 'goal' | 'event' | 'note';
export type FactStatus = 'active' | 'pending' | 'archived' | 'superseded';
/** Always-in-prompt notes, edited in the Brain panel. */
export type CoreSection = 'about_you' | 'relationship' | 'goals';

export interface MemoryFact {
  id: string;
  content: string;
  kind: FactKind;
  status: FactStatus;
  pinned: boolean;
  sensitive: boolean;
  importance: number;
  source: 'user' | 'learned' | 'imported';
  /** Set on a pending suggestion to add this to a core section. */
  coreSection: CoreSection | null;
  episodeId: string | null;
  createdAt: number;
  updatedAt: number;
  lastRecalledAt: number | null;
  recallCount: number;
}

export interface MemoryEpisode {
  id: string;
  startedAt: number;
  endedAt: number;
  summary: string;
  topics: string[];
  mood: string;
  openThreads: string[];
}

/** What the Brain panel shows. */
export interface BrainSnapshot {
  /** Facts used for the latest reply. */
  used: MemoryFact[];
  /** Learned facts waiting for approval. */
  pending: MemoryFact[];
  core: Record<CoreSection, string>;
  stats: { active: number; archived: number; pending: number; episodes: number; messages: number };
  embeddings: 'ready' | 'off' | 'unavailable';
  /** A background learning pass is running. */
  learning: boolean;
}

export type BrainRequest =
  | { action: 'get' }
  | { action: 'search'; query: string; includeArchived?: boolean }
  | { action: 'episodes'; limit?: number }
  | { action: 'forget'; id: string }
  | { action: 'pin'; id: string; pinned: boolean }
  | { action: 'approve'; id: string }
  | { action: 'reject'; id: string }
  | { action: 'setCore'; section: CoreSection; content: string }
  | { action: 'learnNow' }
  | { action: 'export' }
  | { action: 'wipe' };

export interface LylaConfig {
  version: number;
  uiMode: UiMode;
  /** Show each tool call's result in the chat, not only her replies. */
  showToolSteps: boolean;
  personality: PersonalityConfig;
  voice: VoiceConfig;
  permissions: PermissionConfig;
  user: UserProfile;
  llm: LlmConfig;
  logging: LoggingConfig;
  vision: VisionConfig;
  memory: MemoryConfig;
  companion: CompanionConfig;
  usage: UsageConfig;
  watch: WatchConfig;
  /** Keyed by plugin id. */
  plugins: Record<string, PluginConfigEntry>;
}

/** What the UI knows about a plugin: from the catalog, the install folder, or both. */
export interface PluginInfo {
  id: string;
  name: string;
  description: string;
  installed: boolean;
  enabled: boolean;
  /** Loaded and running in the main process. */
  active: boolean;
  version: string | null;
  /** URL of renderer.js when installed and it has one. */
  rendererUrl: string | null;
  /** Why it could not load, if it failed. */
  error: string | null;
  /** True for LYLA's own catalog entries, which have a setup guide. */
  catalog: boolean;
  /** Where to download it (catalog entries). */
  downloadUrl: string | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: number;
  toolName?: string;
  toolCallId?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  status?: 'pending' | 'streaming' | 'complete' | 'error' | 'cancelled';
}

export interface ToolActivity {
  id: string;
  name: string;
  description: string;
  status: 'running' | 'success' | 'error' | 'cancelled';
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

export interface SystemTelemetry {
  cpu: number;
  memory: number;
  memoryUsedGb: number;
  memoryTotalGb: number;
  battery?: number;
  charging?: boolean;
  diskUsedPercent?: number;
  networkOnline: boolean;
  timestamp: number;
}

export interface AssistantSnapshot {
  state: AssistantState;
  messages: ChatMessage[];
  activities: ToolActivity[];
  telemetry: SystemTelemetry | null;
  vision: VisionSnapshot | null;
  activeTaskIds: string[];
  listening: boolean;
  /** Set while hands-free listening is on and speech-to-text works: the main window keeps the mic open. */
  handsFree: { deviceId: string | null; sensitivity: number } | null;
  online: boolean;
}

export interface StreamChunk {
  type: 'token' | 'activity' | 'state' | 'tool_result' | 'done' | 'error' | 'cancelled';
  content?: string;
  activity?: ToolActivity;
  state?: AssistantState;
  messageId?: string;
  error?: string;
}

/** Where a turn came from, and so where her voice goes. */
export type TurnFrom = 'pc' | 'watch';

export interface SpeakPayload {
  mimeType: string;
  /** Empty when the watch should only show the text. */
  base64: string;
  text: string;
  to: TurnFrom;
}

/** What one kind of LYLA's files uses on disk (Settings → Storage). */
export interface StorageUsage {
  id: string;
  label: string;
  files: number;
  bytes: number;
  clearable: boolean;
}

export const IPC = {
  GET_CONFIG: 'lyla:get-config',
  SET_CONFIG: 'lyla:set-config',
  GET_SNAPSHOT: 'lyla:get-snapshot',
  SEND_MESSAGE: 'lyla:send-message',
  STOP: 'lyla:stop',
  SET_UI_MODE: 'lyla:set-ui-mode',
  STREAM: 'lyla:stream',
  STATE: 'lyla:state',
  /** Assistant snapshots (chat, activity, vision). The name is historical. */
  TELEMETRY: 'lyla:telemetry',
  SYSTEM_TELEMETRY: 'lyla:system-telemetry',
  CONFIRM: 'lyla:confirm',
  CONFIRM_RESPONSE: 'lyla:confirm-response',
  CONFIRM_CLOSED: 'lyla:confirm-closed',
  RUN_COMMAND: 'lyla:run-command',
  GET_STORAGE: 'lyla:get-storage',
  GET_USAGE: 'lyla:get-usage',
  MEMORY: 'lyla:memory',
  BRAIN: 'lyla:brain',
  CLEAR_STORAGE: 'lyla:clear-storage',
  SPEAK: 'lyla:speak',
  STOP_SPEAK: 'lyla:stop-speak',
  PLUGIN_SNAPSHOT: 'lyla:plugin-snapshot',
  GET_PLUGIN_SNAPSHOT: 'lyla:get-plugin-snapshot',
  PLUGIN_ACTION: 'lyla:plugin-action',
  LIST_PLUGINS: 'lyla:list-plugins',
  INSTALL_PLUGIN: 'lyla:install-plugin',
  UNINSTALL_PLUGIN: 'lyla:uninstall-plugin',
  SET_PLUGIN_ENABLED: 'lyla:set-plugin-enabled',
  PLUGINS_CHANGED: 'lyla:plugins-changed',
  OVERLAY_INTERACTIVE: 'lyla:overlay-interactive',
  OVERLAY_TYPING: 'lyla:overlay-typing',
  OVERLAY_DRAG: 'lyla:overlay-drag',
  OVERLAY_DRAG_END: 'lyla:overlay-drag-end',
  SHOW_MAIN: 'lyla:show-main',
  TALK_PRESS: 'lyla:talk-press',
  /** Main → main window: start, stop or cancel recording. */
  VOICE_LISTEN: 'lyla:voice-listen',
  /** Main window → main: the recorded clip (or the recorder's error). */
  VOICE_CLIP: 'lyla:voice-clip',
  VOICE_SPEECH: 'lyla:voice-speech',
  /** Main window → main: every queued clip has finished playing. */
  PLAYBACK_IDLE: 'lyla:playback-idle',
  GET_AVATAR: 'lyla:get-avatar',
  LOAD_AVATAR_MODEL: 'lyla:load-avatar-model',
  CHOOSE_AVATAR: 'lyla:choose-avatar',
  /** Settings → main: camera framing from the sliders; shown at once, saved when they rest. */
  SET_AVATAR_FRAMING: 'lyla:set-avatar-framing',
  /** Main → every window: the avatar mode or model file changed. */
  AVATAR_CHANGED: 'lyla:avatar-changed',
  /** Main window → main → every window: mouth movement for the clip that just started playing. */
  AVATAR_CUE: 'lyla:avatar-cue',
  GET_WATCH: 'lyla:get-watch',
  SET_WATCH_ENABLED: 'lyla:set-watch-enabled',
  SETUP_WATCH: 'lyla:setup-watch',
  FORGET_WATCH: 'lyla:forget-watch',
  /** Main → main window: the watch's status changed. */
  WATCH_CHANGED: 'lyla:watch-changed',
} as const;

/** `source: 'hands-free'` marks clips push-to-talk didn't ask for, so they don't end a push-to-talk recording. */
export type VoiceClip = (
  | { bytes: Uint8Array; mimeType: string; durationMs: number }
  | { error: string }
) & { source?: 'hands-free' };

export type ListenCommand =
  | { action: 'start'; deviceId: string | null }
  | { action: 'stop' }
  | { action: 'cancel' };

/** Result of a UI-initiated plugin action. */
export interface PluginActionResult {
  ok: boolean;
  message: string;
  data?: unknown;
}
