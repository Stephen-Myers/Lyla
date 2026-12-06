import type { EmulatorAiConfig, EmulatorAiSettings } from './types';
import { GAME_SHEETS_MAX } from './games';

export const DEFAULT_SETTINGS: EmulatorAiSettings = {
  baseUrl: 'http://127.0.0.1:8765',
  token: '',
  requestTimeoutMs: 8000,
  pollIntervalMs: 2500,
  maxReconnectDelayMs: 30000,
  defaultMode: 'team',
  spokenUpdates: 'important',
  supervision: {
    mode: 'passive',
    intervalMs: 20000,
    interventionCooldownMs: 120000,
    duplicateWindowMs: 600000,
    maxModelRequestsPerHour: 30,
    maxInterventionsPerHour: 6,
    useVision: true,
    allowCloudModels: false,
  },
  director: {
    enabled: false,
    checkInSeconds: 180,
    maxDecisionsPerHour: 30,
    commentary: true,
  },
  runNotes: '',
  gameSheets: '',
};

export const RUN_NOTES_MAX = 8000;

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function pick<T>(value: unknown, fallback: T, ok: (v: unknown) => boolean): T {
  return ok(value) ? (value as T) : fallback;
}

const isString = (v: unknown) => typeof v === 'string';
const isBool = (v: unknown) => typeof v === 'boolean';
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const oneOf = (...values: string[]) => (v: unknown) => typeof v === 'string' && values.includes(v);

/** Saved settings (whatever shape they are in) merged over the defaults, with bad values dropped. */
export function mergeSettings(raw: unknown): EmulatorAiSettings {
  const s = obj(raw);
  const sup = obj(s.supervision);
  const dir = obj(s.director);
  const d = DEFAULT_SETTINGS;
  const ds = d.supervision;
  const dd = d.director;
  return {
    baseUrl: pick(s.baseUrl, d.baseUrl, (v) => isString(v) && (v as string).trim() !== ''),
    token: pick(s.token, d.token, isString),
    requestTimeoutMs: pick(s.requestTimeoutMs, d.requestTimeoutMs, isNum),
    pollIntervalMs: pick(s.pollIntervalMs, d.pollIntervalMs, isNum),
    maxReconnectDelayMs: pick(s.maxReconnectDelayMs, d.maxReconnectDelayMs, isNum),
    defaultMode: pick(s.defaultMode, d.defaultMode, oneOf('agent', 'team')),
    spokenUpdates: pick(s.spokenUpdates, d.spokenUpdates, oneOf('off', 'important', 'all')),
    supervision: {
      mode: pick(sup.mode, ds.mode, oneOf('passive', 'advisory', 'autonomous')),
      intervalMs: pick(sup.intervalMs, ds.intervalMs, isNum),
      interventionCooldownMs: pick(sup.interventionCooldownMs, ds.interventionCooldownMs, isNum),
      duplicateWindowMs: pick(sup.duplicateWindowMs, ds.duplicateWindowMs, isNum),
      maxModelRequestsPerHour: pick(sup.maxModelRequestsPerHour, ds.maxModelRequestsPerHour, isNum),
      maxInterventionsPerHour: pick(sup.maxInterventionsPerHour, ds.maxInterventionsPerHour, isNum),
      useVision: pick(sup.useVision, ds.useVision, isBool),
      allowCloudModels: pick(sup.allowCloudModels, ds.allowCloudModels, isBool),
    },
    director: {
      enabled: pick(dir.enabled, dd.enabled, isBool),
      checkInSeconds: pick(dir.checkInSeconds, dd.checkInSeconds, isNum),
      maxDecisionsPerHour: pick(dir.maxDecisionsPerHour, dd.maxDecisionsPerHour, isNum),
      commentary: pick(dir.commentary, dd.commentary, isBool),
    },
    runNotes: typeof s.runNotes === 'string' ? s.runNotes.slice(0, RUN_NOTES_MAX) : d.runNotes,
    gameSheets: typeof s.gameSheets === 'string' ? s.gameSheets.slice(0, GAME_SHEETS_MAX) : d.gameSheets,
  };
}

/** The running config: the plugin only runs while the user has it turned on. */
export function configFromSettings(raw: unknown): EmulatorAiConfig {
  return { enabled: true, ...mergeSettings(raw) };
}

export function settingsFromConfig(config: EmulatorAiConfig): EmulatorAiSettings {
  const { enabled: _enabled, ...settings } = config;
  return settings;
}
