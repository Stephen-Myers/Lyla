/**
 * Every Emulator AI API detail Lyla depends on, in one place.
 *
 * Source of truth: Emulator AI `docs/LYLA_PLUGIN_API.md` (Lyla Local Plugin API v1).
 * If that document changes, adjust this file first; the client, mock server,
 * and tests all read from it.
 */

export const API_PREFIX = '/api/v1';

/** Major API version this plugin speaks. Health reports it as "v1". */
export const SUPPORTED_API_VERSION = 'v1';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8765';

export type HttpMethod = 'GET' | 'POST';

export interface EndpointSpec {
  method: HttpMethod;
  path: string;
  /** Health is the only public endpoint. */
  auth: boolean;
  /** Capability key from /capabilities `features` this endpoint needs, if any. */
  feature?: string;
}

export const ENDPOINTS = {
  health: { method: 'GET', path: '/health', auth: false },
  capabilities: { method: 'GET', path: '/capabilities', auth: true },
  status: { method: 'GET', path: '/status', auth: true },
  profiles: { method: 'GET', path: '/profiles', auth: true, feature: 'profiles' },
  screenshot: { method: 'GET', path: '/screenshot', auth: true, feature: 'archived_screenshots' },
  history: { method: 'GET', path: '/history', auth: true, feature: 'run_history' },
  events: { method: 'GET', path: '/events', auth: true, feature: 'event_polling' },
  runStart: { method: 'POST', path: '/run/start', auth: true },
  runStop: { method: 'POST', path: '/run/stop', auth: true },
  runPause: { method: 'POST', path: '/run/pause', auth: true, feature: 'run_pause_resume' },
  runResume: { method: 'POST', path: '/run/resume', auth: true, feature: 'run_pause_resume' },
  runStep: { method: 'POST', path: '/run/step', auth: true, feature: 'step_through' },
  message: { method: 'POST', path: '/message', auth: true, feature: 'team_messages' },
} as const satisfies Record<string, EndpointSpec>;

export type EndpointName = keyof typeof ENDPOINTS;

/** Query parameters the API accepts. It rejects unknown ones. */
export const QUERY_LIMITS = {
  history: { param: 'limit', min: 1, max: 100, default: 20 },
  events: { afterParam: 'after', limitParam: 'limit', min: 1, max: 200, default: 100 },
} as const;

/** Field limits from the spec, enforced before a request is sent. */
export const FIELD_LIMITS = {
  goalMaxChars: 4000,
  profileCodeMaxChars: 64,
  gameNotesMaxChars: 20000,
  messageMaxChars: 2000,
  maxSteps: { min: 1, max: 999 },
  maxSecondsMax: 86400,
  maxBodyBytes: 64 * 1024,
} as const;

/** Allowed POST /run/start fields. The API rejects unknown fields. */
export const RUN_START_FIELDS = [
  'mode',
  'goal',
  'profile_code',
  'max_steps',
  'max_seconds',
  'dry_run',
  'step_through',
  'game_notes',
] as const;

export const RUN_MODES = ['agent', 'team'] as const;

/** Run states from the spec. Unknown states are passed through as-is. */
export const ACTIVE_RUN_STATES = new Set([
  'starting',
  'running',
  'waiting_for_step',
  'pausing',
  'paused',
  'stopping',
]);

/** Error codes from the spec that Lyla treats specially. */
export const ERROR_CODES = {
  unauthorized: 'unauthorized',
  runConflict: 'run_conflict',
  noActiveRun: 'no_active_run',
  invalidRunState: 'invalid_run_state',
  profileNotFound: 'profile_not_found',
  screenshotNotFound: 'screenshot_not_found',
  serverBusy: 'server_busy',
  backendTimeout: 'backend_timeout',
} as const;

/** Client-side codes for failures that never got a valid API envelope. */
export const CLIENT_ERROR_CODES = {
  network: 'network_error',
  timeout: 'client_timeout',
  malformed: 'malformed_response',
  unsupported: 'unsupported_capability',
  invalidRequest: 'invalid_request',
  notConfigured: 'not_configured',
} as const;

export function authHeaders(token: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function buildUrl(baseUrl: string, path: string, query?: Record<string, string | number>): string {
  const base = (baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  const url = new URL(`${base}${API_PREFIX}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value));
  return url.toString();
}

/** The API binds to loopback only; Lyla refuses anything else so a token never leaves the machine. */
export function isLoopbackUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}
