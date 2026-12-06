import http from 'node:http';
import { API_PREFIX, FIELD_LIMITS, RUN_START_FIELDS, SUPPORTED_API_VERSION } from '../endpoints';
import type { FetchLike } from '../client';

/**
 * In-memory stand-in for Emulator AI's Lyla Local Plugin API v1, following
 * docs/LYLA_PLUGIN_API.md: envelopes, bearer auth, strict query/body
 * validation, cursor events, run states, and error codes. Used by tests
 * (through `fetch`) and for manual UI work (through `listen`).
 */

export interface MockProfile {
  game_code: string;
  game_title: string;
  goal: string;
  mode: string;
  max_steps?: number;
  max_seconds?: number;
  notes?: string;
}

export interface MockEvent {
  id: number;
  timestamp: string;
  type: string;
  level: string;
  message: string;
  data: Record<string, unknown>;
}

export type MalformedKind = 'not_json' | 'bad_envelope' | 'bad_data';

export interface MockOptions {
  token?: string;
  apiVersion?: string;
  modes?: string[];
  features?: Record<string, boolean | string>;
  profiles?: MockProfile[];
  /** PNG returned by /screenshot; null means no archive yet. */
  screenshotBase64?: string | null;
}

type Json = Record<string, unknown>;

interface MockRun {
  active: boolean;
  state: string;
  run_id: string;
  mode: string;
  goal: string;
  profile_code: string | null;
  dry_run: boolean;
  step_through: boolean;
  current_step: number;
  started_at: string;
  outcome?: string;
  steps?: number;
  elapsed_seconds?: number;
  stop_reason?: string;
  error?: string;
  finished_at?: string;
}

export const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export const DEFAULT_PROFILES: MockProfile[] = [
  { game_code: 'BPRE', game_title: 'Pokemon FireRed Version', goal: 'Get the first badge', mode: 'team' },
  { game_code: 'BPGE', game_title: 'Pokemon LeafGreen Version', goal: 'Leave Pallet Town', mode: 'team' },
  { game_code: 'AMKE', game_title: 'Mario Kart Super Circuit', goal: 'Finish a race', mode: 'agent' },
];

export class MockEmulatorAi {
  token: string;
  apiVersion: string;
  modes: string[];
  features: Record<string, boolean | string>;
  profiles: MockProfile[];
  screenshotBase64: string | null;

  /** Simulate Emulator AI not running: every request fails at the network level. */
  offline = false;
  /** Make specific endpoints (e.g. '/status') return malformed responses. */
  malformed = new Map<string, MalformedKind>();
  /** Make the next N requests time out (never resolve until the client aborts). */
  hangRequests = 0;

  readonly requests: Array<{ method: string; path: string; body: unknown; auth: string | null }> = [];
  readonly messages: string[] = [];
  /** game_notes from the last /run/start, if any. */
  lastGameNotes: string | null = null;
  events: MockEvent[] = [];
  generation = 1;
  run: MockRun | null = null;
  lastRun: MockRun | null = null;
  history: Json[] = [];
  private nextEventId = 1;
  private runCounter = 0;
  private screenshotAt = new Date().toISOString();

  constructor(options: MockOptions = {}) {
    this.token = options.token ?? 'test-token';
    this.apiVersion = options.apiVersion ?? SUPPORTED_API_VERSION;
    this.modes = options.modes ?? ['agent', 'team'];
    this.features = {
      profiles: true,
      archived_screenshots: true,
      run_history: true,
      event_polling: true,
      team_messages: true,
      step_through: true,
      run_pause_resume: 'cooperative_turn_boundary',
      structured_decisions: true,
      loop_warnings: true,
      ...options.features,
    };
    this.profiles = options.profiles ?? DEFAULT_PROFILES;
    this.screenshotBase64 = options.screenshotBase64 === undefined ? PNG_1X1_BASE64 : options.screenshotBase64;
  }

  // ---------- Simulation helpers ----------

  emit(type: string, message: string, data: Json = {}, level = 'INFO'): MockEvent {
    const event: MockEvent = {
      id: this.nextEventId++,
      timestamp: new Date().toISOString(),
      type,
      level,
      message,
      data,
    };
    this.events.push(event);
    return event;
  }

  /** One Team turn. Defaults are a plausible Pokémon turn. */
  simulateTurn(turn: {
    buttons?: string[];
    instruction?: string;
    objective?: string;
    /** The scene, as the observer describes it. */
    observation?: string;
    /** Words on screen, such as a menu title. */
    visibleText?: string[];
    /** What changed after the turn (the evaluation's evidence). */
    outcome?: string;
    message?: string;
  } = {}): MockEvent | null {
    if (!this.run?.active) return null;
    this.run.current_step++;
    if (this.run.step_through) this.run.state = 'waiting_for_step';
    const buttons = turn.buttons ?? ['A'];
    return this.emit('team.turn', turn.message ?? turn.instruction ?? 'Advance the dialog', {
      run_id: this.run.run_id,
      step: this.run.current_step,
      // Shaped like the real Emulator AI's team.turn: an object, with the words on screen in visible_text.
      observation: {
        scene: turn.observation ?? 'A dialog box is open in Oak\'s lab.',
        game_state: 'dialogue',
        visible_text: turn.visibleText ?? [],
        progress: '',
        danger: '',
        uncertainty: '',
      },
      objective: turn.objective ?? this.run.goal,
      strategy: 'Progress through the dialog.',
      instruction: turn.instruction ?? 'Advance the dialog',
      actions: [{ buttons, hold_ms: 80 }],
      requested_actions: [{ buttons, hold_ms: 80 }],
      executed_actions: [{ buttons, hold_ms: 80 }],
      outcome: 'success',
      evaluation: turn.outcome ?? 'The dialog advanced.',
      stop: false,
      stop_reason: '',
    });
  }

  loopWarning(message = 'Repeated A presses without screen change'): void {
    this.emit('agent.loop_warning', message, { logger: 'team', possible_stuck: true }, 'WARNING');
  }

  finishRun(outcome = 'completed', stopReason = 'Step limit reached'): void {
    if (!this.run) return;
    const finished: MockRun = {
      ...this.run,
      active: false,
      state: 'idle',
      outcome,
      steps: this.run.current_step,
      elapsed_seconds: 12.5,
      stop_reason: stopReason,
      error: '',
      finished_at: new Date().toISOString(),
    };
    this.lastRun = finished;
    this.run = null;
    this.history.unshift({
      id: this.history.length + 1,
      started_at: finished.started_at,
      finished_at: finished.finished_at,
      mode: finished.mode,
      goal: finished.goal,
      game_title: this.profiles.find((p) => p.game_code === finished.profile_code)?.game_title ?? '',
      game_code: finished.profile_code ?? '',
      dry_run: finished.dry_run,
      outcome,
      steps: finished.steps,
      elapsed_seconds: finished.elapsed_seconds,
      stop_reason: stopReason,
    });
    this.emit('run.finished', `Run ${outcome}`, { run_id: finished.run_id, run: finished });
  }

  /** Drop the journal, as when Emulator AI's integration is reconfigured. */
  resetJournal(): void {
    this.events = [];
    this.generation++;
  }

  updateScreenshot(base64 = PNG_1X1_BASE64): void {
    this.screenshotBase64 = base64;
    this.screenshotAt = new Date(Date.now() + 1).toISOString();
  }

  // ---------- HTTP handling ----------

  handle(
    method: string,
    rawPath: string,
    headers: Record<string, string | undefined>,
    rawBody: string | undefined,
  ): { status: number; body: string } {
    const url = new URL(rawPath, 'http://127.0.0.1');
    const path = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : null;
    const auth = headers.authorization ?? headers.Authorization ?? null;
    let parsedBody: unknown = undefined;

    const ok = (data: unknown) => ({ status: 200, body: JSON.stringify({ ok: true, data }) });
    const fail = (status: number, code: string, message: string) => ({
      status,
      body: JSON.stringify({ ok: false, error: { code, message } }),
    });

    if (!path) return fail(404, 'not_found', 'Unknown endpoint');

    const bad = this.malformed.get(path);
    if (bad === 'not_json') return { status: 200, body: '<html>oops</html>' };
    if (bad === 'bad_envelope') return { status: 200, body: JSON.stringify({ result: 'weird' }) };

    const routes: Record<string, string> = {
      '/health': 'GET',
      '/capabilities': 'GET',
      '/status': 'GET',
      '/profiles': 'GET',
      '/screenshot': 'GET',
      '/history': 'GET',
      '/events': 'GET',
      '/run/start': 'POST',
      '/run/stop': 'POST',
      '/run/pause': 'POST',
      '/run/resume': 'POST',
      '/run/step': 'POST',
      '/message': 'POST',
    };
    const expected = routes[path];
    if (!expected) return fail(404, 'not_found', 'Unknown endpoint');
    if (expected !== method) return fail(405, 'method_not_allowed', 'Method not allowed');

    if (path !== '/health' && auth !== `Bearer ${this.token}`) {
      return fail(401, 'unauthorized', 'Missing or incorrect bearer token');
    }

    const allowedQuery: Record<string, string[]> = { '/history': ['limit'], '/events': ['after', 'limit'] };
    for (const key of url.searchParams.keys()) {
      if (!(allowedQuery[path] ?? []).includes(key)) {
        return fail(400, 'validation_error', `Unknown query parameter: ${key}`);
      }
    }

    if (method === 'POST') {
      const contentType = headers['content-type'] ?? headers['Content-Type'] ?? '';
      if (!contentType.startsWith('application/json')) {
        return fail(415, 'unsupported_media_type', 'Content-Type must be application/json');
      }
      if ((rawBody ?? '').length > FIELD_LIMITS.maxBodyBytes) {
        return fail(413, 'payload_too_large', 'Body too large');
      }
      try {
        parsedBody = JSON.parse(rawBody ?? '');
      } catch {
        return fail(400, 'invalid_json', 'Body is not valid JSON');
      }
      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        return fail(400, 'validation_error', 'Body must be a JSON object');
      }
    }
    this.requests.push({ method, path, body: parsedBody, auth });

    const data = this.route(path, url.searchParams, (parsedBody ?? {}) as Json);
    if ('error' in data) return fail(data.status, data.error, data.message);
    if (bad === 'bad_data') return ok({ unexpected: true });
    return ok(data.data);
  }

  private route(
    path: string,
    query: URLSearchParams,
    body: Json,
  ): { data: unknown } | { error: string; status: number; message: string } {
    const err = (status: number, error: string, message: string) => ({ status, error, message });
    const now = new Date().toISOString();

    switch (path) {
      case '/health':
        return {
          data: {
            service: 'emulator-ai-lyla-integration',
            application_version: '0.1.0',
            api_version: this.apiVersion,
            status: 'ok',
            timestamp: now,
          },
        };
      case '/capabilities':
        return {
          data: {
            api_version: this.apiVersion,
            application_version: '0.1.0',
            modes: this.modes,
            features: this.features,
            event_cursor: 'Pass the returned next_cursor as ?after=<id> on the next poll.',
            unsupported: ['arbitrary_shell_commands', 'lua_execution', 'raw_emulator_protocol', 'raw_controller_input'],
          },
        };
      case '/status': {
        const warning = [...this.events].reverse().find((e) => e.type === 'agent.loop_warning') ?? null;
        const runStart = this.run ? Date.parse(this.run.started_at) : null;
        return {
          data: {
            application: { name: 'emulator-ai', version: '0.1.0' },
            integration: { enabled: true, listening: true, api_version: this.apiVersion, authentication_required: true },
            run: this.run
              ? { ...this.run, last_run: this.lastRun }
              : { active: false, state: 'idle', last_run: this.lastRun },
            emulator: {
              backend: 'mgba',
              connected: true,
              running: true,
              paused: false,
              has_game: true,
              game_title: this.run ? this.profiles.find((p) => p.game_code === this.run?.profile_code)?.game_title ?? 'Game' : null,
              game_code: this.run?.profile_code ?? null,
              frame: 1000 + this.events.length * 60,
            },
            possible_stuck: Boolean(this.run && warning && runStart != null && Date.parse(warning.timestamp) >= runStart),
            latest_loop_warning: warning ? { id: warning.id, message: warning.message, timestamp: warning.timestamp } : null,
          },
        };
      }
      case '/profiles':
        return { data: { profiles: this.profiles } };
      case '/screenshot':
        if (!this.screenshotBase64) return err(404, 'screenshot_not_found', 'No archived PNG is available');
        return {
          data: {
            mime_type: 'image/png',
            image_base64: this.screenshotBase64,
            captured_at: this.screenshotAt,
            width: 240,
            height: 160,
            source: 'archive',
          },
        };
      case '/history': {
        const limit = intParam(query.get('limit'), 20, 1, 100);
        if (limit == null) return err(400, 'validation_error', 'limit must be 1..100');
        return { data: { runs: this.history.slice(0, limit) } };
      }
      case '/events': {
        const after = intParam(query.get('after'), 0, 0, Number.MAX_SAFE_INTEGER);
        const limit = intParam(query.get('limit'), 100, 1, 200);
        if (after == null || limit == null) return err(400, 'validation_error', 'Invalid after/limit');
        const latest = this.nextEventId - 1;
        const oldest = this.events[0]?.id ?? this.nextEventId;
        const expired = after > latest || (after > 0 && after < oldest - 1);
        if (expired) {
          return {
            data: {
              events: [],
              next_cursor: after,
              latest_cursor: latest,
              generation: this.generation,
              has_more: false,
              cursor_expired: true,
            },
          };
        }
        const pending = this.events.filter((e) => e.id > after);
        const page = pending.slice(0, limit);
        return {
          data: {
            events: page,
            next_cursor: page.length ? page[page.length - 1].id : after,
            latest_cursor: latest,
            generation: this.generation,
            has_more: pending.length > page.length,
            cursor_expired: false,
          },
        };
      }
      case '/run/start': {
        const unknown = Object.keys(body).filter((k) => !(RUN_START_FIELDS as readonly string[]).includes(k));
        if (unknown.length) return err(400, 'validation_error', `Unknown field: ${unknown[0]}`);
        if (this.run?.active) return err(409, 'run_conflict', 'Another UI/API run is already active');
        const profile = typeof body.profile_code === 'string' ? this.profiles.find((p) => p.game_code === body.profile_code) : undefined;
        if (body.profile_code !== undefined && !profile) return err(404, 'profile_not_found', 'Profile not found');
        const mode = (body.mode as string | undefined) ?? profile?.mode ?? 'team';
        if (!['agent', 'team'].includes(mode)) return err(400, 'validation_error', 'mode must be agent or team');
        const goal = (body.goal as string | undefined) ?? profile?.goal;
        if (!goal) return err(400, 'validation_error', 'goal is required without a profile');
        this.runCounter++;
        this.run = {
          active: true,
          // Step-through waits before every turn, including the first.
          state: body.step_through ? 'waiting_for_step' : 'running',
          run_id: `run-${this.runCounter}`,
          mode,
          goal,
          profile_code: profile?.game_code ?? null,
          dry_run: Boolean(body.dry_run),
          step_through: Boolean(body.step_through),
          current_step: 0,
          started_at: now,
        };
        this.lastGameNotes = typeof body.game_notes === 'string' ? body.game_notes : null;
        this.emit('run.started', 'Run started', { run_id: this.run.run_id, run: { ...this.run } });
        return { data: { accepted: true, run: { ...this.run, last_run: null } } };
      }
      case '/run/stop':
      case '/run/pause':
      case '/run/resume':
      case '/run/step': {
        if (Object.keys(body).length) return err(400, 'validation_error', 'Body must be {}');
        if (!this.run?.active) return err(409, 'no_active_run', 'No active run');
        if (path === '/run/stop') {
          this.run.state = 'stopping';
          const snapshot = { ...this.run };
          this.finishRun('cancelled', 'Stopped by API');
          return { data: { run: snapshot } };
        }
        if (path === '/run/pause') {
          this.run.state = 'paused';
          this.emit('run.state', 'Run paused', { run_id: this.run.run_id, run: { ...this.run } });
          return { data: { run: { ...this.run, state: 'pausing' } } };
        }
        if (path === '/run/resume') {
          this.run.state = 'running';
          this.emit('run.state', 'Run resumed', { run_id: this.run.run_id, run: { ...this.run } });
          return { data: { run: { ...this.run } } };
        }
        if (!this.run.step_through || this.run.state !== 'waiting_for_step') {
          return err(409, 'invalid_run_state', 'Not waiting for a step');
        }
        this.run.state = 'running';
        return { data: { released: true, run: { ...this.run, state: 'waiting_for_step' } } };
      }
      case '/message': {
        const unknown = Object.keys(body).filter((k) => k !== 'message');
        if (unknown.length) return err(400, 'validation_error', `Unknown field: ${unknown[0]}`);
        if (typeof body.message !== 'string' || !body.message.trim()) {
          return err(400, 'validation_error', 'message is required');
        }
        const message = body.message.trim();
        if (message.length > FIELD_LIMITS.messageMaxChars) return err(400, 'validation_error', 'message too long');
        this.messages.push(message);
        this.emit('message.queued', 'Message queued', {
          message,
          persistent_for_run: true,
          ...(this.run ? { run_id: this.run.run_id } : {}),
        });
        return { data: { queued: true, message } };
      }
      default:
        return err(404, 'not_found', 'Unknown endpoint');
    }
  }

  /** A fetch implementation backed by this mock, for unit tests. */
  get fetch(): FetchLike {
    return async (input, init) => {
      if (this.offline) throw new TypeError('fetch failed');
      if (this.hangRequests > 0) {
        this.hangRequests--;
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })),
          );
        });
      }
      const url = new URL(input);
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const result = this.handle(
        init?.method ?? 'GET',
        `${url.pathname}${url.search}`,
        headers,
        typeof init?.body === 'string' ? init.body : undefined,
      );
      return new Response(result.body, {
        status: result.status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    };
  }

  /** Serve the mock on loopback for manual testing of the Lyla UI. */
  listen(port = 8765, host = '127.0.0.1'): Promise<http.Server> {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if (this.offline) {
          req.socket.destroy();
          return;
        }
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
        const result = this.handle(req.method ?? 'GET', req.url ?? '/', headers, body || undefined);
        res.writeHead(result.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(result.body);
      });
    });
    return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
  }
}

function intParam(value: string | null, fallback: number, min: number, max: number): number | null {
  if (value == null) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}
