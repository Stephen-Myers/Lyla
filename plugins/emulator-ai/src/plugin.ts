import type { LylaPlugin, PluginActionResult, PluginContext, ToolDefinition } from '../../../plugin-sdk';
import type {
  EmulatorAiConfig,
  EmulatorAiSnapshot,
  EmulatorConnectionState,
  EmulatorRunMode,
  SupervisionMode,
} from './types';
import { configFromSettings, settingsFromConfig } from './settings';
import { EmulatorAiClient, EmulatorAiError, type FetchLike } from './client';
import { ACTIVE_RUN_STATES, CLIENT_ERROR_CODES, ERROR_CODES, FIELD_LIMITS, SUPPORTED_API_VERSION } from './endpoints';
import {
  digestEvents,
  looksLikeRawControllerInput,
  matchProfile,
  truncate,
  type ProfileMatch,
} from './analysis';
import type { Capabilities, EmulatorEvent, Health, HistoryRun, Profile, Screenshot, Status } from './schemas';
import { Supervisor, describeScreenshot, eventsForRun, type ReviewOutcome } from './supervisor';
import { Director } from './director';
import { MENU_RULE, findGameSheet, parseGameSheets, sheetForTeam } from './games';
import { createEmulatorAiTools } from './tools';
import { ClarificationNeeded, friendlyError } from './errors';

export { ClarificationNeeded, friendlyError };

export const EMULATOR_AI_PLUGIN_ID = 'emulator-ai';

const EVENT_BUFFER = 300;
const MAX_DRAIN_PAGES = 5;
const TURN_ANNOUNCE_GAP_MS = 30_000;

export interface EmulatorAiPluginOptions {
  fetch?: FetchLike;
  now?: () => number;
  /** Turn off timers in tests; drive with pollOnce() and supervisor.review(). */
  autoTimers?: boolean;
}

export type RunControlAction = 'pause' | 'resume' | 'stop' | 'step' | 'continue';

/**
 * Emulator AI integration. Talks to the Lyla Local Plugin API, keeps a live
 * picture of the run, and exposes validated operations to tools and the UI.
 */
export class EmulatorAiPlugin implements LylaPlugin<EmulatorAiSnapshot> {
  readonly id = EMULATOR_AI_PLUGIN_ID;
  readonly name = 'Emulator AI';

  private config: EmulatorAiConfig;
  readonly client: EmulatorAiClient;
  readonly supervisor: Supervisor;
  readonly director: Director;

  private connection: EmulatorConnectionState = 'disabled';
  private connectionDetail: string | null = null;
  private health: Health | null = null;
  private capabilities: Capabilities | null = null;
  private status: Status | null = null;
  private profiles: Profile[] = [];
  private events: EmulatorEvent[] = [];
  private cursor = 0;
  private generation: number | null = null;
  private baselined = false;
  private screenshot: Screenshot | null = null;
  private failures = 0;
  private running = false;
  private polling = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private superTimer: ReturnType<typeof setInterval> | null = null;
  private preferredMode: EmulatorRunMode;
  /** True once the user picked a mode this session; otherwise a profile's saved mode wins. */
  private preferredModeChosen = false;
  private lastTurnAnnounceAt = 0;
  private updatedAt = 0;

  constructor(
    private ctx: PluginContext,
    private options: EmulatorAiPluginOptions = {},
  ) {
    this.config = configFromSettings(ctx.getSettings());
    this.preferredMode = this.config.defaultMode;
    this.client = new EmulatorAiClient({
      baseUrl: this.config.baseUrl,
      token: this.config.token,
      timeoutMs: this.config.requestTimeoutMs,
      fetch: options.fetch,
    });
    this.supervisor = new Supervisor({
      ctx,
      getConfig: () => this.config.supervision,
      isConnected: () => this.connection === 'connected',
      getStatus: () => this.status,
      getEvents: () => this.events,
      fetchScreenshot: () => this.refreshScreenshot(true),
      deliver: async (message) => {
        await this.deliverMessage(message);
      },
      report: (text, importance) => this.notify(text, importance),
      changed: () => this.changed(),
      now: options.now,
    });
    this.director = new Director({
      ctx,
      getConfig: () => this.config.director,
      getStatus: () => this.status,
      getEvents: () => this.events,
      fetchScreenshot: () => this.refreshScreenshot(true),
      modelAccess: () => this.supervisor.modelAccess(),
      visionAccess: () => this.supervisor.visionAccess(),
      deliver: async (message) => {
        await this.deliverMessage(message);
      },
      step: async () => {
        await this.client.stepRun();
      },
      say: (text, important) => this.say(text, important),
      changed: () => this.changed(),
      getSheets: () => parseGameSheets(this.config.gameSheets).sheets,
      profileTitle: () => {
        const code = this.status?.run?.profile_code;
        return (code && this.profiles.find((p) => p.game_code === code)?.game_title) || null;
      },
      now: options.now,
    });
    if (!this.config.enabled) this.connection = 'disabled';
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  // ---------- LylaPlugin ----------

  isEnabled(): boolean {
    return this.config.enabled;
  }

  getConfig(): EmulatorAiConfig {
    return this.config;
  }

  tools(): ToolDefinition<any>[] {
    return createEmulatorAiTools(this);
  }

  promptHints(): string[] {
    const run = this.status?.run;
    return [
      'Emulator AI plugin: a separate app whose own AI agents play GBA games. You supervise it; you never press buttons or replace its agents.',
      'Use the emulator_ai_* tools for game requests ("start playing", "pause the game", "tell the team...", "what are the agents doing", "why is it stuck").',
      'If several game profiles match, ask the user which one. Hints to the team are strategy in plain language, never button sequences.',
      this.config.director.enabled
        ? 'Director mode is ON: you are the player. Runs go turn by turn and you make the in-game choices (names, character, partners, risks) in character, at key moments. Use emulator_ai_set_director to turn it off.'
        : 'Director mode is off. If the user wants you to be the player and make the in-game choices yourself, use emulator_ai_set_director.',
      `Emulator AI connection: ${this.connection}${run?.active ? `; run ${run.state} (${run.mode ?? 'unknown'} mode, step ${run.current_step ?? '?'})` : '; no active run'}. Supervision: ${this.config.supervision.mode}.`,
    ];
  }

  start(): void {
    if (!this.config.enabled) {
      this.stop();
      this.setConnection('disabled', null);
      return;
    }
    if (this.running) return;
    this.running = true;
    if (this.connection === 'disabled') this.setConnection('connecting', null);
    if (this.options.autoTimers !== false) {
      this.schedulePoll(0);
      this.restartSupervisorTimer();
    }
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.superTimer) clearInterval(this.superTimer);
    this.pollTimer = null;
    this.superTimer = null;
  }

  /** LYLA saved new settings for this plugin. */
  settingsChanged(): void {
    const next = configFromSettings(this.ctx.getSettings());
    const prev = this.config;
    this.config = next;
    if (prev.defaultMode !== next.defaultMode) {
      this.preferredMode = next.defaultMode;
      this.preferredModeChosen = false;
    }
    this.client.configure({ baseUrl: next.baseUrl, token: next.token, timeoutMs: next.requestTimeoutMs });

    if (!next.enabled) {
      this.stop();
      this.setConnection('disabled', null);
      return;
    }
    const endpointChanged = prev.baseUrl !== next.baseUrl || prev.token !== next.token || !prev.enabled;
    if (endpointChanged) {
      this.resetSession();
      this.setConnection('connecting', null);
      if (this.running && this.options.autoTimers !== false) this.schedulePoll(0);
    }
    if (this.running && prev.supervision.intervalMs !== next.supervision.intervalMs) {
      this.restartSupervisorTimer();
    }
    if (prev.pollIntervalMs !== next.pollIntervalMs && this.running && this.options.autoTimers !== false) {
      this.schedulePoll(0);
    }
    this.changed();
  }

  getSnapshot(): EmulatorAiSnapshot {
    const run = this.status?.run ?? null;
    const shown = run?.active ? run : (run?.last_run ?? run);
    const sup = this.supervisor.getState();
    return {
      enabled: this.config.enabled,
      connection: this.connection,
      connectionDetail: this.connectionDetail,
      apiVersion: this.health?.api_version ?? null,
      applicationVersion: this.health?.application_version ?? null,
      baseUrl: this.config.baseUrl,
      features: this.capabilities?.features ?? {},
      modes: this.capabilities?.modes ?? [],
      profiles: this.profiles.map((p) => ({
        gameCode: p.game_code,
        gameTitle: p.game_title,
        goal: p.goal,
        mode: p.mode,
      })),
      run: shown
        ? {
            active: Boolean(shown.active),
            state: shown.state,
            runId: shown.run_id ?? null,
            mode: shown.mode ?? null,
            goal: shown.goal ?? null,
            profileCode: shown.profile_code ?? null,
            currentStep: shown.current_step ?? shown.steps ?? null,
            stepThrough: Boolean(shown.step_through),
            outcome: shown.outcome ?? null,
            stopReason: shown.stop_reason ?? null,
          }
        : null,
      emulator: this.status?.emulator
        ? {
            connected: this.status.emulator.connected,
            gameTitle: this.status.emulator.game_title ?? null,
            frame: this.status.emulator.frame ?? null,
          }
        : null,
      possibleStuck: Boolean(this.status?.possible_stuck),
      latestLoopWarning: loopWarningText(this.status?.latest_loop_warning),
      events: this.events.slice(-40).map((e) => ({
        id: e.id,
        timestamp: e.timestamp,
        type: e.type,
        level: e.level,
        message: e.message,
      })),
      supervision: { ...sup, mode: this.config.supervision.mode },
      suggestions: this.supervisor.getSuggestions(),
      director: this.director.getState(),
      preferredMode: this.preferredMode,
      screenshotAt: this.screenshot?.captured_at ?? null,
      updatedAt: this.updatedAt,
    };
  }

  async handleAction(action: string, args: unknown): Promise<PluginActionResult> {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (action) {
      case 'refresh':
        await this.pollOnce();
        return { ok: this.connection === 'connected', message: this.describeConnection() };
      case 'reconnect':
        this.resetSession();
        this.setConnection('connecting', null);
        await this.pollOnce();
        return { ok: this.connection === 'connected', message: this.describeConnection() };
      case 'getScreenshot': {
        const shot = await this.refreshScreenshot(true);
        return shot
          ? {
              ok: true,
              message: 'ok',
              data: {
                mimeType: shot.mime_type,
                base64: shot.image_base64,
                capturedAt: shot.captured_at,
                width: shot.width ?? null,
                height: shot.height ?? null,
              },
            }
          : { ok: false, message: 'No screenshot is available yet.' };
      }
      case 'start':
        return this.toAction(() =>
          this.startRun({
            game: typeof a.profileCode === 'string' ? a.profileCode : undefined,
            mode: a.mode === 'agent' || a.mode === 'team' ? a.mode : undefined,
            goal: typeof a.goal === 'string' ? a.goal : undefined,
            stepThrough: typeof a.stepThrough === 'boolean' ? a.stepThrough : undefined,
          }),
        );
      case 'pause':
      case 'resume':
      case 'stop':
      case 'step':
      case 'continue':
        return this.toAction(() => this.control(action));
      case 'setMode':
        if (a.mode !== 'agent' && a.mode !== 'team') return { ok: false, message: 'Mode must be agent or team.' };
        return { ok: true, message: this.setPreferredMode(a.mode) };
      case 'setDirector':
        if (typeof a.enabled !== 'boolean') return { ok: false, message: 'enabled must be true or false.' };
        return { ok: true, message: this.setDirector(a.enabled) };
      case 'setSupervision':
        if (a.mode !== 'passive' && a.mode !== 'advisory' && a.mode !== 'autonomous') {
          return { ok: false, message: 'Unknown supervision mode.' };
        }
        return { ok: true, message: this.setSupervisionMode(a.mode) };
      case 'sendMessage':
        if (typeof a.message !== 'string') return { ok: false, message: 'Message text is required.' };
        return this.toAction(() => this.sendUserMessage(a.message as string));
      case 'approveSuggestion':
        return this.supervisor.approve(typeof a.id === 'string' ? a.id : undefined);
      case 'dismissSuggestion':
        return this.supervisor.dismiss(typeof a.id === 'string' ? a.id : undefined);
      case 'review': {
        const outcome = await this.supervisor.review();
        return { ok: outcome.reviewed, message: describeReview(outcome) };
      }
      default:
        return { ok: false, message: `Unknown Emulator AI action: ${action}` };
    }
  }

  private async toAction(fn: () => Promise<string>): Promise<PluginActionResult> {
    try {
      return { ok: true, message: await fn() };
    } catch (error) {
      return { ok: false, message: friendlyError(error) };
    }
  }

  // ---------- Connection and polling ----------

  private schedulePoll(delayMs: number): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (!this.running) return;
    this.pollTimer = setTimeout(() => {
      void this.pollOnce().finally(() => {
        if (this.running) this.schedulePoll(this.nextDelay());
      });
    }, delayMs);
  }

  private restartSupervisorTimer(): void {
    if (this.superTimer) clearInterval(this.superTimer);
    if (this.options.autoTimers === false) return;
    const interval = Math.max(5_000, this.config.supervision.intervalMs);
    this.superTimer = setInterval(() => {
      void this.supervisor.review();
    }, interval);
  }

  /** Poll interval while connected; exponential backoff while not. */
  nextDelay(): number {
    // While LYLA directs, a waiting turn should be picked up quickly.
    if (this.connection === 'connected' && this.director.getState().directing) return 500;
    if (this.connection === 'connected') return Math.max(500, this.config.pollIntervalMs);
    const base = Math.max(1000, this.config.pollIntervalMs);
    const delay = base * 2 ** Math.min(this.failures, 8);
    return Math.min(delay, Math.max(base, this.config.maxReconnectDelayMs));
  }

  private resetSession(): void {
    this.health = null;
    this.capabilities = null;
    this.client.setCapabilities(null);
    this.status = null;
    this.events = [];
    this.cursor = 0;
    this.generation = null;
    this.baselined = false;
    this.screenshot = null;
    this.failures = 0;
  }

  /** One poll cycle. Never throws: failures change the connection state instead. */
  async pollOnce(): Promise<void> {
    if (!this.config.enabled || this.polling) return;
    this.polling = true;
    try {
      if (this.connection !== 'connected') await this.connect();
      if (this.connection !== 'connected') return;
      await this.pollEvents();
      await this.refreshStatus();
      if (this.status?.run?.active) await this.refreshScreenshot(false);
      void this.director.onStatus();
      this.failures = 0;
      this.changed();
    } catch (error) {
      this.handleFailure(error);
    } finally {
      this.polling = false;
    }
  }

  private async connect(): Promise<void> {
    this.setConnection('connecting', null);
    const health = await this.client.health();
    if (health.api_version !== SUPPORTED_API_VERSION) {
      this.health = health;
      this.failures++;
      this.setConnection(
        'incompatible',
        `Emulator AI speaks API ${health.api_version}; this plugin speaks ${SUPPORTED_API_VERSION}.`,
      );
      return;
    }
    this.health = health;
    this.capabilities = await this.client.discoverCapabilities();
    try {
      this.profiles = await this.client.profiles();
    } catch (error) {
      if (!(error instanceof EmulatorAiError && error.code === CLIENT_ERROR_CODES.unsupported)) throw error;
      this.profiles = [];
    }
    const wasDown = this.failures > 0;
    this.failures = 0;
    this.setConnection('connected', null);
    this.ctx.logger.info('Connected', {
      api: health.api_version,
      app: health.application_version,
    });
    if (wasDown) this.notify('Reconnected to Emulator AI.', 'info');
  }

  private handleFailure(error: unknown): void {
    const wasConnected = this.connection === 'connected';
    this.failures++;
    if (error instanceof EmulatorAiError) {
      if (error.isUnauthorized) {
        this.setConnection('unauthorized', 'Emulator AI rejected the token. Check Settings → Emulator AI.');
      } else if (error.code === CLIENT_ERROR_CODES.notConfigured) {
        this.setConnection('disconnected', error.message);
      } else if (error.isConnectionFailure) {
        this.setConnection('disconnected', error.message);
        if (wasConnected) this.notify('Lost the connection to Emulator AI. I will keep trying.', 'important');
      } else if (error.code === CLIENT_ERROR_CODES.malformed) {
        this.connectionDetail = error.message;
        if (!wasConnected) this.setConnection('incompatible', error.message);
      } else {
        this.connectionDetail = error.message;
      }
    } else {
      this.setConnection('disconnected', error instanceof Error ? error.message : String(error));
    }
    this.ctx.logger.warn('Poll failed', {
      error: error instanceof Error ? error.message : String(error),
      failures: this.failures,
    });
    this.changed();
  }

  private setConnection(state: EmulatorConnectionState, detail: string | null): void {
    const changed = this.connection !== state || this.connectionDetail !== detail;
    this.connection = state;
    this.connectionDetail = detail;
    if (changed) this.changed();
  }

  private async refreshStatus(): Promise<Status> {
    this.status = await this.client.status();
    return this.status;
  }

  private async pollEvents(): Promise<void> {
    if (!this.client.supports('event_polling')) return;
    let rebaselined = false;
    for (let page = 0; page < MAX_DRAIN_PAGES; page++) {
      const result = await this.client.events(this.cursor);
      if (result.cursor_expired && !rebaselined && this.cursor !== 0) {
        rebaselined = true;
        // Rebaseline: the journal moved on; treat the next page as a fresh snapshot.
        this.cursor = 0;
        this.events = [];
        this.baselined = false;
        this.generation = result.generation ?? null;
        continue;
      }
      this.generation = result.generation ?? this.generation;
      const fresh = result.events.filter((e) => e.id > this.cursor);
      this.cursor = Math.max(this.cursor, result.next_cursor);
      if (fresh.length) {
        this.events = [...this.events, ...fresh].slice(-EVENT_BUFFER);
        if (this.baselined) this.announceEvents(fresh);
      }
      if (!result.has_more) break;
    }
    this.baselined = true;
  }

  private announceEvents(events: EmulatorEvent[]): void {
    for (const event of events) {
      const run = (event.data.run ?? {}) as Record<string, unknown>;
      switch (event.type) {
        case 'run.started':
          this.notify(
            `Emulator AI started a ${String(run.mode ?? 'new')} run${run.goal ? `: ${truncate(String(run.goal), 120)}` : ''}.`,
            'important',
          );
          break;
        case 'run.finished': {
          const outcome = String(run.outcome ?? 'finished');
          const reason = run.stop_reason ? ` (${truncate(String(run.stop_reason), 100)})` : '';
          this.notify(`The Emulator AI run ended: ${outcome}${reason}.`, 'important');
          break;
        }
        case 'run.state':
          if (run.state === 'paused') this.notify('The Emulator AI run is paused.', 'info');
          break;
        case 'team.turn':
        case 'agent.decision': {
          const now = this.now();
          if (now - this.lastTurnAnnounceAt >= TURN_ANNOUNCE_GAP_MS) {
            this.lastTurnAnnounceAt = now;
            this.notify(`Step ${String(event.data.step ?? '?')}: ${truncate(event.message, 140)}`, 'info');
          }
          break;
        }
        case 'error':
          this.notify(`Emulator AI reported an error: ${truncate(event.message, 160)}`, 'info');
          break;
        default:
          break;
      }
    }
  }

  async refreshScreenshot(force: boolean): Promise<Screenshot | null> {
    if (!this.client.supports('archived_screenshots')) return null;
    if (!force && this.connection !== 'connected') return this.screenshot;
    try {
      const shot = await this.client.screenshot();
      if (shot.captured_at !== this.screenshot?.captured_at) {
        this.screenshot = shot;
        this.changed();
      }
      return shot;
    } catch (error) {
      if (error instanceof EmulatorAiError && error.code === ERROR_CODES.screenshotNotFound) return null;
      if (force) throw error;
      this.ctx.logger.debug('Screenshot refresh failed', error);
      return this.screenshot;
    }
  }

  private notify(text: string, importance: 'info' | 'important'): void {
    const spoken = this.config.spokenUpdates;
    if (importance === 'info' && spoken !== 'all') return;
    this.ctx.notify({
      pluginId: this.id,
      text,
      importance,
      speak: spoken === 'all' || (spoken === 'important' && importance === 'important'),
    });
  }

  private changed(): void {
    this.updatedAt = this.now();
    try {
      this.ctx.snapshotChanged();
    } catch {
      // UI refresh must never break polling.
    }
  }

  describeConnection(): string {
    switch (this.connection) {
      case 'connected':
        return `Connected to Emulator AI ${this.health?.application_version ?? ''} (API ${this.health?.api_version ?? '?'}).`.replace('  ', ' ');
      case 'disabled':
        return 'The Emulator AI plugin is turned off. Turn it on in Settings → Emulator AI.';
      case 'unauthorized':
        return 'Emulator AI rejected the token. Check the token in Settings → Emulator AI.';
      case 'incompatible':
        return `Emulator AI is not compatible: ${this.connectionDetail ?? 'unexpected responses'}.`;
      case 'connecting':
        return 'Connecting to Emulator AI…';
      default:
        return `Emulator AI is not reachable${this.connectionDetail ? `: ${this.connectionDetail}` : ''}. Make sure it is running with the integration enabled.`;
    }
  }

  // ---------- Operations used by tools and the UI ----------

  /** Connect now if needed, so a voice command does not wait for the next poll. */
  async ensureConnected(): Promise<void> {
    if (!this.config.enabled) {
      throw new EmulatorAiError(CLIENT_ERROR_CODES.notConfigured, this.describeConnection());
    }
    if (this.connection !== 'connected') await this.pollOnce();
    if (this.connection !== 'connected') {
      throw new EmulatorAiError(CLIENT_ERROR_CODES.network, this.describeConnection());
    }
  }

  async getProfiles(refresh = false): Promise<Profile[]> {
    await this.ensureConnected();
    if (refresh || !this.profiles.length) {
      this.profiles = await this.client.profiles();
      this.changed();
    }
    return this.profiles;
  }

  async getStatus(): Promise<Status> {
    await this.ensureConnected();
    return this.refreshStatus();
  }

  getCachedStatus(): Status | null {
    return this.status;
  }

  getRecentEvents(limit = 20): EmulatorEvent[] {
    const runId = this.status?.run?.run_id ?? null;
    const scoped = this.status?.run?.active ? eventsForRun(this.events, runId) : this.events;
    return scoped.slice(-limit);
  }

  resolveProfile(game: string | undefined): ProfileMatch {
    return matchProfile(game, this.profiles);
  }

  async startRun(input: {
    game?: string;
    mode?: EmulatorRunMode;
    goal?: string;
    stepThrough?: boolean;
  }): Promise<string> {
    await this.ensureConnected();
    const status = await this.refreshStatus();
    if (status.run?.active) {
      throw new EmulatorAiError(
        ERROR_CODES.runConflict,
        `A run is already ${status.run.state}. Stop it first or say "continue playing".`,
      );
    }
    let profile: Profile | undefined;
    if (input.game || !input.goal) {
      await this.getProfiles(true).catch(() => this.profiles);
      const match = this.resolveProfile(input.game);
      if (match.kind === 'ambiguous') {
        throw new ClarificationNeeded(
          `Which game did you mean? ${match.candidates.map((p) => `${p.game_title || p.game_code} (${p.game_code})`).join(', ')}.`,
        );
      }
      if (match.kind === 'none') {
        if (!input.goal) {
          const list = match.available.map((p) => p.game_title || p.game_code).join(', ');
          throw new ClarificationNeeded(
            list
              ? `I could not find a saved profile for "${input.game ?? ''}". Saved profiles: ${list}. Which one?`
              : 'Emulator AI has no saved game profiles yet. Save one in Emulator AI, or give me a goal to start with.',
          );
        }
      } else {
        profile = match.profile;
      }
    }
    // Explicit request > mode chosen this session > the profile's saved mode > default.
    const mode =
      input.mode ??
      (this.preferredModeChosen || !profile ? this.preferredMode : asRunMode(profile.mode) ?? this.preferredMode);
    const directed = this.config.director.enabled && input.stepThrough !== false;
    const result = await this.client.startRun({
      profile_code: profile?.game_code,
      goal: input.goal,
      mode,
      // LYLA directs by stepping through the run turn by turn.
      step_through: directed ? true : input.stepThrough,
      game_notes: this.composeGameNotes(profile, directed),
    });
    await this.refreshStatus().catch(() => null);
    this.changed();
    const run = result.run;
    return `Started ${profile ? (profile.game_title || profile.game_code) : 'a run'} in ${run?.mode ?? mode} mode${run?.goal ? ` with the goal "${truncate(run.goal, 120)}"` : ''}.`;
  }

  async control(action: RunControlAction): Promise<string> {
    await this.ensureConnected();
    const status = await this.refreshStatus();
    const run = status.run;
    if (!run?.active || !ACTIVE_RUN_STATES.has(run.state)) {
      throw new EmulatorAiError(ERROR_CODES.noActiveRun, 'No Emulator AI run is active right now.');
    }
    let resolved: Exclude<RunControlAction, 'continue'> = action === 'continue' ? 'resume' : action;
    if (action === 'continue') {
      if (run.state === 'waiting_for_step') resolved = 'step';
      else if (run.state === 'running' || run.state === 'starting') return 'The run is already playing.';
    }
    const call = {
      pause: () => this.client.pauseRun(),
      resume: () => this.client.resumeRun(),
      stop: () => this.client.stopRun(),
      step: () => this.client.stepRun(),
    }[resolved];
    const result = await call();
    await this.refreshStatus().catch(() => null);
    this.changed();
    const state = result.run?.state ?? this.status?.run?.state ?? 'updated';
    const verb = { pause: 'Pause requested', resume: 'Resumed', stop: 'Stop requested', step: 'Released one step' }[resolved];
    const note =
      resolved === 'pause' ? ' It pauses at the next turn boundary.' : resolved === 'stop' ? ' The run is winding down.' : '';
    return `${verb}; the run is now ${state.replace(/_/g, ' ')}.${note}`;
  }

  /**
   * Game notes for a new run: the profile's own notes, the user's run notes,
   * a built-in sheet of the game's character options when it is a known game,
   * and, when LYLA directs, how the team should treat her decisions.
   * Undefined keeps Emulator AI's default (the profile notes).
   */
  composeGameNotes(profile: Profile | undefined, directed: boolean): string | undefined {
    const own = this.config.runNotes.trim();
    const sheet = findGameSheet(
      parseGameSheets(this.config.gameSheets).sheets,
      profile?.game_title,
      profile?.game_code,
      this.status?.emulator?.game_title,
    );
    if (!own && !directed && !sheet) return undefined;
    const name = this.ctx.getPersona?.().name ?? 'LYLA';
    const parts = [
      profile?.notes?.trim() ?? '',
      sheet ? sheetForTeam(sheet) : '',
      own ? `Run notes:\n${own}` : '',
      directed
        ? `${name} is the player for this run. She makes the in-game choices (names, character, looks, partners, how boldly to play) and sends them as team messages starting with "${name} (the player) decides:". Follow her decisions; you read the screen and handle the controls.${
            sheet
              ? ` For character creation she sends her pick for each menu with where it is (for example "option 10 of 10, 9 moves from the first option"). Use the option she names for that menu, not the default. ${MENU_RULE}`
              : ''
          }`
        : '',
    ].filter(Boolean);
    return parts.join('\n\n').slice(0, FIELD_LIMITS.gameNotesMaxChars);
  }

  setDirector(enabled: boolean): string {
    this.config = { ...this.config, director: { ...this.config.director, enabled } };
    this.ctx.saveSettings(settingsFromConfig(this.config));
    this.changed();
    if (!enabled) {
      return this.status?.run?.active && this.status.run.step_through
        ? 'Director mode is off. This run still waits before each turn; say "continue" to release turns, or stop it and start a normal run.'
        : 'Director mode is off. The team makes its own choices again.';
    }
    const run = this.status?.run;
    return run?.active && !run.step_through
      ? 'Director mode is on. This run was not started turn by turn, so I take over from the next run.'
      : run?.active
        ? 'Director mode is on. I am making the calls from the next turn.'
        : 'Director mode is on. Start a run and I will make the in-game choices.';
  }

  /** LYLA speaks in the conversation: commentary and director notices. */
  private say(text: string, important: boolean): void {
    const spoken = this.config.spokenUpdates;
    this.ctx.notify({
      pluginId: this.id,
      text,
      importance: important ? 'important' : 'info',
      speak: spoken !== 'off',
    });
  }

  setPreferredMode(mode: EmulatorRunMode): string {
    this.preferredMode = mode;
    this.preferredModeChosen = true;
    this.changed();
    const active = this.status?.run?.active;
    return active
      ? `${mode === 'team' ? 'Team' : 'Agent'} mode will be used for the next run. The current run keeps its mode.`
      : `${mode === 'team' ? 'Team' : 'Agent'} mode selected for the next run.`;
  }

  setSupervisionMode(mode: SupervisionMode): string {
    this.config = { ...this.config, supervision: { ...this.config.supervision, mode } };
    this.ctx.saveSettings(settingsFromConfig(this.config));
    this.changed();
    const detail = {
      passive: 'I will watch and report without intervening.',
      advisory: 'I will suggest hints for you to approve before anything is sent.',
      autonomous: `I may send strategic hints on my own, at most ${this.config.supervision.maxInterventionsPerHour} per hour with a ${Math.round(this.config.supervision.interventionCooldownMs / 1000)}s cooldown.`,
    }[mode];
    return `Supervision set to ${mode}. ${detail}`;
  }

  /** A hint the user asked Lyla to pass on. */
  async sendUserMessage(message: string): Promise<string> {
    await this.ensureConnected();
    const text = message.trim();
    if (looksLikeRawControllerInput(text)) {
      throw new EmulatorAiError(
        CLIENT_ERROR_CODES.invalidRequest,
        'That reads as raw controller input. I only pass on strategy and hints; the team chooses the buttons.',
      );
    }
    const result = await this.deliverMessage(text);
    const run = this.status?.run;
    const agentNote = run?.active && run.mode === 'agent' ? ' Note: Agent mode may not read team messages.' : '';
    return `Told the team: "${truncate(result, 200)}".${agentNote}`;
  }

  private async deliverMessage(message: string): Promise<string> {
    if (looksLikeRawControllerInput(message)) {
      throw new EmulatorAiError(CLIENT_ERROR_CODES.invalidRequest, 'Refusing to send controller input.');
    }
    const result = await this.client.sendMessage(message);
    if (!result.queued) throw new EmulatorAiError('not_queued', 'Emulator AI did not queue the message.');
    return result.message ?? message.trim();
  }

  async history(limit: number): Promise<HistoryRun[]> {
    await this.ensureConnected();
    return this.client.history(limit);
  }

  /**
   * Describe the game screen. Uses the vision model when allowed; otherwise
   * falls back to the agents' own latest observation.
   */
  async describeGame(question: string | undefined, confirmCloud: (provider: string) => Promise<boolean>): Promise<string> {
    await this.ensureConnected();
    await this.refreshStatus();
    const digest = digestEvents(this.getRecentEvents(30));
    const textual = [
      digest.lastObservation ? `The agents' latest observation: ${truncate(digest.lastObservation, 400)}` : '',
      digest.lastObjective ? `Objective: ${truncate(digest.lastObjective, 200)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    let access = this.supervisor.visionAccess();
    const llm = this.ctx.getLlmConfig();
    if (!access.allowed && (llm.provider === 'openai' || llm.provider === 'anthropic') && this.config.supervision.useVision && !this.ctx.getVisionConfig().localOnly) {
      if (await confirmCloud(llm.provider)) access = { allowed: true, reason: null };
    }
    let seen = '';
    if (access.allowed) {
      const shot = await this.refreshScreenshot(true).catch(() => null);
      if (shot) {
        seen = await describeScreenshot(
          this.ctx,
          shot,
          question || 'Describe what is happening in this Game Boy Advance game screen.',
        );
      }
    }
    if (seen) return `From the latest game screenshot: ${seen}${textual ? `\n${textual}` : ''}`;
    if (textual) {
      return `${textual}${access.reason ? `\n(I did not read the screenshot: ${access.reason})` : ''}`;
    }
    return 'There is no recent observation from the agents yet, and I could not read the screenshot.';
  }

  /** Why might the AI be stuck? Uses Emulator AI's warnings and Lyla's loop heuristics. */
  async diagnose(): Promise<string> {
    const status = await this.getStatus();
    const run = status.run;
    if (!run?.active) {
      const last = run?.last_run;
      return last
        ? `No run is active. The last run ended ${last.outcome ?? 'unknown'}${last.stop_reason ? ` (${last.stop_reason})` : ''}${last.error ? `, error: ${last.error}` : ''}.`
        : 'No run is active.';
    }
    const events = this.getRecentEvents(40);
    const digest = digestEvents(events);
    const lines = [`Run ${run.run_id ?? ''} is ${run.state.replace(/_/g, ' ')} at step ${run.current_step ?? '?'} (${run.mode ?? '?'} mode).`];
    if (run.state === 'waiting_for_step') lines.push('It is in step-through mode, waiting for a step release. Say "next step" or "continue".');
    if (run.state === 'paused' || run.state === 'pausing') lines.push('It is paused. Say "continue playing" to resume.');
    if (status.emulator && !status.emulator.connected) lines.push('The emulator itself is not connected.');
    if (status.possible_stuck) lines.push(`Emulator AI flags it as possibly stuck${loopWarningText(status.latest_loop_warning) ? `: ${loopWarningText(status.latest_loop_warning)}` : ''}.`);
    for (const f of digest.findings) lines.push(f.detail);
    if (digest.lastObjective) lines.push(`Current objective: ${truncate(digest.lastObjective, 160)}`);
    if (digest.lastOutcome) lines.push(`Last outcome: ${truncate(digest.lastOutcome, 160)}`);
    if (!digest.findings.length && !status.possible_stuck && run.state === 'running') {
      lines.push('I do not see a loop in the recent turns.');
    }
    return lines.join('\n');
  }
}

function asRunMode(value: string | undefined): EmulatorRunMode | null {
  return value === 'agent' || value === 'team' ? value : null;
}

function loopWarningText(warning: unknown): string | null {
  if (!warning) return null;
  if (typeof warning === 'string') return truncate(warning, 200);
  if (typeof warning === 'object' && typeof (warning as { message?: unknown }).message === 'string') {
    return truncate((warning as { message: string }).message, 200);
  }
  return null;
}

export function describeReview(outcome: ReviewOutcome): string {
  if (!outcome.reviewed) return outcome.reason ?? 'Nothing to review.';
  switch (outcome.action) {
    case 'none':
      return outcome.reason ?? 'No problems spotted in the recent turns.';
    case 'reported':
      return `Reported: ${outcome.findings[0]?.detail ?? 'a possible problem'}`;
    case 'suggested':
      return `Suggested a hint for approval: ${outcome.hint}`;
    case 'sent':
      return `Sent a hint: ${outcome.hint}`;
    case 'blocked':
      return `Held a hint back: ${outcome.blockedBy}`;
    default:
      return 'Reviewed.';
  }
}
