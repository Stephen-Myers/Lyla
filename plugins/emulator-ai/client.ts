import type { z } from 'zod';
import {
  CLIENT_ERROR_CODES,
  ENDPOINTS,
  ERROR_CODES,
  FIELD_LIMITS,
  QUERY_LIMITS,
  RUN_MODES,
  authHeaders,
  buildUrl,
  isLoopbackUrl,
  type EndpointName,
} from './endpoints';
import {
  capabilitiesSchema,
  errorEnvelopeSchema,
  eventsSchema,
  healthSchema,
  historySchema,
  messageResultSchema,
  profilesSchema,
  runControlSchema,
  screenshotSchema,
  statusSchema,
  successEnvelopeSchema,
  type Capabilities,
  type EventsPage,
  type Health,
  type HistoryRun,
  type MessageResult,
  type Profile,
  type RunControl,
  type Screenshot,
  type Status,
} from './schemas';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface EmulatorAiClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs: number;
  fetch?: FetchLike;
}

export class EmulatorAiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'EmulatorAiError';
  }

  /** True when the failure means Emulator AI cannot be reached at all. */
  get isConnectionFailure(): boolean {
    return this.code === CLIENT_ERROR_CODES.network || this.code === CLIENT_ERROR_CODES.timeout;
  }

  get isUnauthorized(): boolean {
    return this.code === ERROR_CODES.unauthorized || this.status === 401;
  }
}

export interface RunStartRequest {
  mode?: 'agent' | 'team';
  goal?: string;
  profile_code?: string;
  max_steps?: number;
  max_seconds?: number;
  dry_run?: boolean;
  step_through?: boolean;
  game_notes?: string;
}

/**
 * Typed client for the Lyla Local Plugin API. Every request goes through
 * a fixed endpoint table and validated bodies; nothing here builds an
 * arbitrary URL or forwards model-written HTTP.
 */
export class EmulatorAiClient {
  private options: EmulatorAiClientOptions;
  private capabilities: Capabilities | null = null;

  constructor(options: EmulatorAiClientOptions) {
    this.options = options;
  }

  configure(options: Partial<EmulatorAiClientOptions>): void {
    this.options = { ...this.options, ...options };
  }

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  /** Capabilities from the last discovery; used to refuse unsupported calls up front. */
  setCapabilities(capabilities: Capabilities | null): void {
    this.capabilities = capabilities;
  }

  getCapabilities(): Capabilities | null {
    return this.capabilities;
  }

  supports(feature: string): boolean {
    if (!this.capabilities) return true;
    const value = this.capabilities.features[feature];
    return value === true || (typeof value === 'string' && value.length > 0);
  }

  supportsMode(mode: string): boolean {
    if (!this.capabilities || !this.capabilities.modes.length) return true;
    return this.capabilities.modes.includes(mode);
  }

  health(): Promise<Health> {
    return this.request('health', healthSchema);
  }

  async discoverCapabilities(): Promise<Capabilities> {
    const caps = await this.request('capabilities', capabilitiesSchema);
    this.capabilities = caps;
    return caps;
  }

  status(): Promise<Status> {
    return this.request('status', statusSchema);
  }

  async profiles(): Promise<Profile[]> {
    return (await this.request('profiles', profilesSchema)).profiles;
  }

  screenshot(): Promise<Screenshot> {
    return this.request('screenshot', screenshotSchema);
  }

  async history(limit: number = QUERY_LIMITS.history.default): Promise<HistoryRun[]> {
    const { min, max, param } = QUERY_LIMITS.history;
    const value = clampInt(limit, min, max);
    return (await this.request('history', historySchema, { query: { [param]: value } })).runs;
  }

  events(after: number, limit: number = QUERY_LIMITS.events.default): Promise<EventsPage> {
    const { min, max, afterParam, limitParam } = QUERY_LIMITS.events;
    return this.request('events', eventsSchema, {
      query: { [afterParam]: Math.max(0, Math.floor(after)), [limitParam]: clampInt(limit, min, max) },
    });
  }

  startRun(request: RunStartRequest): Promise<RunControl> {
    const body = validateRunStart(request);
    if (body.mode && !this.supportsMode(body.mode)) {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.unsupported,
        `Emulator AI does not offer ${body.mode} mode.`,
      );
    }
    return this.request('runStart', runControlSchema, { body });
  }

  stopRun(): Promise<RunControl> {
    return this.request('runStop', runControlSchema, { body: {} });
  }

  pauseRun(): Promise<RunControl> {
    return this.request('runPause', runControlSchema, { body: {} });
  }

  resumeRun(): Promise<RunControl> {
    return this.request('runResume', runControlSchema, { body: {} });
  }

  stepRun(): Promise<RunControl> {
    return this.request('runStep', runControlSchema, { body: {} });
  }

  sendMessage(message: string): Promise<MessageResult> {
    const trimmed = message.trim();
    if (!trimmed) {
      throw new EmulatorAiError(CLIENT_ERROR_CODES.invalidRequest, 'The message is empty.');
    }
    if (trimmed.length > FIELD_LIMITS.messageMaxChars) {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.invalidRequest,
        `Messages are limited to ${FIELD_LIMITS.messageMaxChars} characters.`,
      );
    }
    return this.request('message', messageResultSchema, { body: { message: trimmed } });
  }

  private async request<S extends z.ZodTypeAny>(
    name: EndpointName,
    schema: S,
    options: { query?: Record<string, number>; body?: object } = {},
  ): Promise<z.output<S>> {
    const spec = ENDPOINTS[name];
    const { baseUrl, token, timeoutMs } = this.options;

    if (!isLoopbackUrl(baseUrl)) {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.notConfigured,
        'The Emulator AI address must be on this machine (127.0.0.1 or localhost).',
      );
    }
    if (spec.auth && !token.trim()) {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.notConfigured,
        'Add the Emulator AI token in Settings → Emulator AI.',
      );
    }
    if ('feature' in spec && spec.feature && !this.supports(spec.feature)) {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.unsupported,
        `This Emulator AI build does not support ${spec.feature.replace(/_/g, ' ')}.`,
      );
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(spec.auth ? authHeaders(token.trim()) : {}),
    };
    let payload: string | undefined;
    if (spec.method === 'POST') {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(options.body ?? {});
      if (Buffer.byteLength(payload) > FIELD_LIMITS.maxBodyBytes) {
        throw new EmulatorAiError(CLIENT_ERROR_CODES.invalidRequest, 'Request body is too large.');
      }
    }

    const fetchImpl = this.options.fetch ?? (globalThis.fetch as FetchLike);
    let response: Response;
    try {
      response = await fetchImpl(buildUrl(baseUrl, spec.path, options.query), {
        method: spec.method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(Math.max(500, timeoutMs)),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new EmulatorAiError(
        timedOut ? CLIENT_ERROR_CODES.timeout : CLIENT_ERROR_CODES.network,
        timedOut
          ? `Emulator AI did not answer within ${Math.round(timeoutMs / 1000)}s.`
          : `Cannot reach Emulator AI at ${baseUrl}.`,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.malformed,
        `Emulator AI sent a response that is not JSON (HTTP ${response.status}).`,
        response.status,
      );
    }

    const failure = errorEnvelopeSchema.safeParse(json);
    if (failure.success) {
      throw new EmulatorAiError(
        failure.data.error.code,
        failure.data.error.message || failure.data.error.code,
        response.status,
      );
    }
    const success = successEnvelopeSchema.safeParse(json);
    if (!success.success || !response.ok) {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.malformed,
        `Emulator AI sent an unexpected response envelope (HTTP ${response.status}).`,
        response.status,
      );
    }
    const data = schema.safeParse(success.data.data);
    if (!data.success) {
      const issue = data.error.issues[0];
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.malformed,
        `Emulator AI ${name} response is malformed${issue ? ` (${issue.path.join('.') || 'root'}: ${issue.message})` : ''}.`,
        response.status,
      );
    }
    return data.data;
  }
}

export function validateRunStart(request: RunStartRequest): RunStartRequest {
  const body: RunStartRequest = {};
  const fail = (message: string): never => {
    throw new EmulatorAiError(CLIENT_ERROR_CODES.invalidRequest, message);
  };
  if (request.mode !== undefined) {
    if (!(RUN_MODES as readonly string[]).includes(request.mode)) fail('Mode must be agent or team.');
    body.mode = request.mode;
  }
  if (request.goal !== undefined) {
    const goal = request.goal.trim();
    if (goal) {
      if (goal.length > FIELD_LIMITS.goalMaxChars) fail('The goal is too long.');
      body.goal = goal;
    }
  }
  if (request.profile_code !== undefined) {
    const code = request.profile_code.trim();
    if (code) {
      if (code.length > FIELD_LIMITS.profileCodeMaxChars) fail('The profile code is too long.');
      body.profile_code = code;
    }
  }
  if (!body.goal && !body.profile_code) fail('Starting a run needs a saved profile or a goal.');
  if (request.max_steps !== undefined) {
    const { min, max } = FIELD_LIMITS.maxSteps;
    if (!Number.isInteger(request.max_steps) || request.max_steps < min || request.max_steps > max) {
      fail(`max_steps must be a whole number from ${min} to ${max}.`);
    }
    body.max_steps = request.max_steps;
  }
  if (request.max_seconds !== undefined) {
    if (!(request.max_seconds > 0 && request.max_seconds <= FIELD_LIMITS.maxSecondsMax)) {
      fail('max_seconds must be above 0 and at most 86400.');
    }
    body.max_seconds = request.max_seconds;
  }
  if (request.dry_run !== undefined) body.dry_run = Boolean(request.dry_run);
  if (request.step_through !== undefined) body.step_through = Boolean(request.step_through);
  if (request.game_notes !== undefined) {
    if (request.game_notes.length > FIELD_LIMITS.gameNotesMaxChars) fail('Game notes are too long.');
    body.game_notes = request.game_notes;
  }
  return body;
}

function clampInt(value: number, min: number, max: number): number {
  const n = Number.isFinite(value) ? Math.floor(value) : min;
  return Math.min(max, Math.max(min, n));
}
