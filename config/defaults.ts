import type { LylaConfig, PluginConfigEntry } from '../shared/types';
import { resolveModelForProvider } from './llmDefaults';

export const CONFIG_VERSION = 1;

export const DEFAULT_CONFIG: LylaConfig = {
  version: CONFIG_VERSION,
  uiMode: 'desktop',
  showToolSteps: false,
  personality: {
    humor: 60,
    sarcasm: 35,
    verbosity: 30,
    formality: 40,
    proactivity: 50,
    lylaMode: true,
    nickname: '',
    speakingSpeed: 1.05,
    notes: '',
  },
  voice: {
    enabled: false,
    wakeWordEnabled: true,
    wakeWord: 'Hey LYLA',
    alwaysListening: false,
    pushToTalk: true,
    sensitivity: 0.55,
    hotkey: 'Alt+Space',
    handsFreeHotkey: 'Alt+Shift+Space',
    ttsProvider: 'none',
    sttProvider: 'none',
    sttBaseUrl: 'https://api.openai.com/v1',
    sttApiKey: '',
    sttModel: 'gpt-transcribe',
    voiceId: '',
    apiKey: '',
    modelId: 'eleven_multilingual_v2',
    microphoneDeviceId: null,
  },
  permissions: {
    computerControl: true,
    fileReading: true,
    fileModification: 'confirm',
    applicationInstall: 'confirm',
    purchases: 'dangerous',
    systemDestruction: 'disabled',
    terminalExecution: 'confirm',
    webAccess: true,
    clipboardAccess: true,
  },
  user: {
    name: '',
    preferredName: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    location: '',
    preferences: {},
    communicationStyle: {},
    projects: [],
  },
  llm: {
    provider: 'mock',
    model: 'lyla-local',
    apiKey: '',
    baseUrl: '',
    temperature: 0.7,
    maxTokens: 2048,
    streaming: true,
  },
  logging: {
    level: 'info',
    conversationLogging: false,
  },
  vision: {
    enabled: true,
    paused: false,
    mode: 'on_demand',
    contextIntervalMs: 10000,
    continuousIntervalMs: 3000,
    localOnly: false,
    model: '',
    excludedApplications: [],
    excludedDisplayIds: [],
    keepCaptures: false,
  },
  memory: {
    autoLearn: true,
    savePolicy: 'ask-sensitive',
    embeddings: 'ollama',
    embeddingModel: 'nomic-embed-text',
    ollamaUrl: 'http://127.0.0.1:11434',
    backgroundModel: '',
  },
  companion: {
    overlay: true,
    allowFullscreenApps: [],
    overlayPosition: null,
    localModel: 'gemma4:12b',
    avatar: 'orb',
    avatarOffsetY: 0,
    avatarOffsetX: 0,
    avatarZoom: 100,
    avatarWidth: 180,
    avatarHeight: 260,
  },
  usage: { inputPerMTok: null, outputPerMTok: null, sttPerMin: null, voicePer1kChars: null, dailyLimit: null },
  watch: { enabled: false },
  plugins: {},
};

export function mergeConfig(partial: Partial<LylaConfig> | undefined): LylaConfig {
  if (!partial) return structuredClone(DEFAULT_CONFIG);
  const merged: LylaConfig = {
    ...DEFAULT_CONFIG,
    ...partial,
    // Older configs may hold 'immersive', which was removed; it opens as desktop.
    uiMode: partial.uiMode === 'minimal' ? 'minimal' : 'desktop',
    showToolSteps: partial.showToolSteps === true,
    personality: { ...DEFAULT_CONFIG.personality, ...partial.personality },
    voice: {
      ...DEFAULT_CONFIG.voice,
      ...partial.voice,
      // Older configs may hold 'whisper' or 'local', which were never built.
      sttProvider: partial.voice?.sttProvider === 'openai' ? 'openai' : 'none',
    },
    permissions: { ...DEFAULT_CONFIG.permissions, ...partial.permissions },
    user: {
      ...DEFAULT_CONFIG.user,
      ...partial.user,
      preferences: {
        ...DEFAULT_CONFIG.user.preferences,
        ...(partial.user?.preferences ?? {}),
      },
      communicationStyle: {
        ...DEFAULT_CONFIG.user.communicationStyle,
        ...(partial.user?.communicationStyle ?? {}),
      },
      projects: partial.user?.projects ?? DEFAULT_CONFIG.user.projects,
    },
    llm: { ...DEFAULT_CONFIG.llm, ...partial.llm },
    logging: { ...DEFAULT_CONFIG.logging, ...partial.logging },
    vision: {
      ...DEFAULT_CONFIG.vision,
      ...partial.vision,
      excludedApplications:
        partial.vision?.excludedApplications ?? DEFAULT_CONFIG.vision.excludedApplications,
      excludedDisplayIds:
        partial.vision?.excludedDisplayIds ?? DEFAULT_CONFIG.vision.excludedDisplayIds,
    },
    memory: { ...DEFAULT_CONFIG.memory, ...partial.memory },
    companion: {
      ...DEFAULT_CONFIG.companion,
      ...partial.companion,
      allowFullscreenApps: partial.companion?.allowFullscreenApps ?? DEFAULT_CONFIG.companion.allowFullscreenApps,
    },
    usage: { ...DEFAULT_CONFIG.usage, ...partial.usage },
    watch: { enabled: partial.watch?.enabled === true },
    plugins: mergePlugins(partial.plugins),
  };
  merged.llm.model = resolveModelForProvider(merged.llm.provider, merged.llm.model);
  return merged;
}

/**
 * Normalize stored plugin entries. Also migrates the pre-plugin-system
 * `plugins.emulatorAi` block into the `emulator-ai` entry.
 */
export function mergePlugins(partial: unknown): Record<string, PluginConfigEntry> {
  const out: Record<string, PluginConfigEntry> = {};
  if (!partial || typeof partial !== 'object') return out;
  for (const [key, value] of Object.entries(partial as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const v = value as Record<string, unknown>;
    if (key === 'emulatorAi' && !('settings' in v)) {
      const { enabled, ...settings } = v;
      if (!out['emulator-ai']) out['emulator-ai'] = { enabled: enabled === true, settings };
      continue;
    }
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(key)) continue;
    const settings = v.settings && typeof v.settings === 'object' && !Array.isArray(v.settings) ? v.settings : {};
    out[key] = { enabled: v.enabled === true, settings: settings as Record<string, unknown> };
  }
  return out;
}
