import { nanoid } from 'nanoid';
import type {
  EmulatorAiSuggestion,
  EmulatorAiSupervisionConfig,
  LlmProviderId,
  SupervisionMode,
} from '../../shared/types';
import type { PreparedImage } from '../../vision/context';
import { logger } from '../../core/logging';
import type { PluginContext } from '../types';
import {
  SlidingWindowLimiter,
  digestEvents,
  heuristicHint,
  looksLikeRawControllerInput,
  messageSimilarity,
  truncate,
  type LoopFinding,
  type RunDigest,
} from './analysis';
import type { EmulatorEvent, Screenshot, Status } from './schemas';

const HOUR = 60 * 60 * 1000;
const MAX_PENDING_SUGGESTIONS = 5;
const CLOUD_PROVIDERS: ReadonlySet<LlmProviderId> = new Set(['openai', 'anthropic']);

/** What the supervisor needs from the plugin. Kept narrow so it is easy to test. */
export interface SupervisorDeps {
  ctx: PluginContext;
  getConfig(): EmulatorAiSupervisionConfig;
  isConnected(): boolean;
  getStatus(): Status | null;
  getEvents(): EmulatorEvent[];
  fetchScreenshot(): Promise<Screenshot | null>;
  /** Sends a validated hint to the Emulator AI team. */
  deliver(message: string): Promise<void>;
  report(text: string, importance: 'info' | 'important'): void;
  changed(): void;
  now?: () => number;
}

export interface ReviewOutcome {
  reviewed: boolean;
  reason?: string;
  findings: LoopFinding[];
  digest: RunDigest | null;
  action: 'none' | 'reported' | 'suggested' | 'sent' | 'blocked';
  hint?: string;
  blockedBy?: string;
}

export interface SupervisionState {
  mode: SupervisionMode;
  lastReviewAt: number | null;
  lastInterventionAt: number | null;
  modelRequestsThisHour: number;
  interventionsThisHour: number;
  note: string | null;
}

/**
 * Lyla's supervisory layer. It watches; in advisory mode it proposes hints for
 * approval, in autonomous mode it sends strategic hints within strict limits.
 * It never sends controller input and never replaces an Emulator AI role.
 */
export class Supervisor {
  private modelLimiter: SlidingWindowLimiter;
  private interventionLimiter: SlidingWindowLimiter;
  private sent: Array<{ message: string; at: number }> = [];
  private activeKinds = new Set<string>();
  private suggestions: EmulatorAiSuggestion[] = [];
  private lastReviewAt: number | null = null;
  private lastInterventionAt: number | null = null;
  private note: string | null = null;
  private reviewing = false;
  private currentRunId: string | null = null;

  constructor(private deps: SupervisorDeps) {
    const cfg = deps.getConfig();
    this.modelLimiter = new SlidingWindowLimiter(cfg.maxModelRequestsPerHour, HOUR);
    this.interventionLimiter = new SlidingWindowLimiter(cfg.maxInterventionsPerHour, HOUR);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  getState(): SupervisionState {
    const now = this.now();
    return {
      mode: this.deps.getConfig().mode,
      lastReviewAt: this.lastReviewAt,
      lastInterventionAt: this.lastInterventionAt,
      modelRequestsThisHour: this.modelLimiter.count(now),
      interventionsThisHour: this.interventionLimiter.count(now),
      note: this.note,
    };
  }

  getSuggestions(): EmulatorAiSuggestion[] {
    return [...this.suggestions];
  }

  /** Reset per-run memory when a new run starts. */
  private trackRun(runId: string | null): void {
    if (runId === this.currentRunId) return;
    this.currentRunId = runId;
    this.activeKinds.clear();
    const hadSuggestions = this.suggestions.length > 0;
    this.suggestions = [];
    if (hadSuggestions) this.deps.changed();
  }

  async review(): Promise<ReviewOutcome> {
    const empty = (reason: string): ReviewOutcome => ({
      reviewed: false,
      reason,
      findings: [],
      digest: null,
      action: 'none',
    });
    if (this.reviewing) return empty('A review is already running.');
    if (!this.deps.isConnected()) return empty('Emulator AI is not connected.');
    const status = this.deps.getStatus();
    const run = status?.run;
    if (!run?.active) {
      this.trackRun(null);
      return empty('No run is active.');
    }
    if (run.state !== 'running') {
      // Paused, waiting for a step, starting, or stopping: nothing is being played.
      return empty(`The run is ${run.state.replace(/_/g, ' ')}.`);
    }

    this.reviewing = true;
    try {
      const cfg = this.deps.getConfig();
      this.modelLimiter.setLimit(cfg.maxModelRequestsPerHour);
      this.interventionLimiter.setLimit(cfg.maxInterventionsPerHour);
      this.trackRun(run.run_id ?? null);
      this.lastReviewAt = this.now();

      const events = eventsForRun(this.deps.getEvents(), run.run_id ?? null).slice(-60);
      const digest = digestEvents(events);
      const findings = [...digest.findings];
      if (status?.possible_stuck && !findings.some((f) => f.kind === 'loop_warning')) {
        findings.push({
          kind: 'loop_warning',
          detail: `Emulator AI reports the run may be stuck${warningText(status.latest_loop_warning)}.`,
          eventIds: [],
        });
      }

      // A problem is reported once per episode: it stays "active" until a review
      // no longer sees it, so a loop that keeps growing is not re-announced.
      const fresh = findings.filter((f) => !this.activeKinds.has(f.kind));
      this.activeKinds = new Set(findings.map((f) => f.kind));

      // Autonomous mode may try again on a problem that persists after a hint;
      // the cooldown, duplicate check, and hourly limit pace those attempts.
      const persisting = cfg.mode === 'autonomous' && !fresh.length ? findings[0] : undefined;
      if (!fresh.length && !persisting) {
        this.deps.changed();
        return { reviewed: true, findings, digest, action: 'none' };
      }

      const primary = fresh[0] ?? persisting!;
      if (fresh.length) this.deps.report(`The game AI may be stuck. ${primary.detail}`, 'important');

      if (cfg.mode === 'passive') {
        this.deps.changed();
        return { reviewed: true, findings: fresh, digest, action: 'reported' };
      }

      if (run.mode && run.mode !== 'team') {
        this.note = 'Hints go to the Team Message queue, which only Team mode reads.';
        this.deps.changed();
        return { reviewed: true, findings: fresh, digest, action: 'reported' };
      }

      const hint = await this.composeHint(primary, digest, events);

      if (cfg.mode === 'advisory') {
        this.addSuggestion(hint, primary.detail);
        this.deps.report(
          `Suggested hint for the team: "${truncate(hint, 200)}". Approve it in the Emulator AI panel, or tell me to send it.`,
          'important',
        );
        this.deps.changed();
        return { reviewed: true, findings: fresh, digest, action: 'suggested', hint };
      }

      const blocked = this.interventionBlock(hint);
      if (blocked) {
        this.note = blocked;
        logger.info('emulator-ai', 'Supervisor intervention held', { reason: blocked });
        this.deps.changed();
        return { reviewed: true, findings: fresh, digest, action: 'blocked', hint, blockedBy: blocked };
      }

      await this.deliverHint(hint);
      this.deps.report(`I sent the team a hint: "${truncate(hint, 200)}"`, 'important');
      this.deps.changed();
      return { reviewed: true, findings: fresh, digest, action: 'sent', hint };
    } catch (error) {
      this.note = `Review failed: ${error instanceof Error ? error.message : String(error)}`;
      logger.warn('emulator-ai', 'Supervisor review failed', error);
      this.deps.changed();
      return { reviewed: true, reason: this.note, findings: [], digest: null, action: 'none' };
    } finally {
      this.reviewing = false;
    }
  }

  /** Why an autonomous hint may not go out now, or null when it may. */
  interventionBlock(hint: string): string | null {
    const cfg = this.deps.getConfig();
    const now = this.now();
    if (looksLikeRawControllerInput(hint)) return 'The hint looked like controller input, which Lyla never sends.';
    if (this.lastInterventionAt != null && now - this.lastInterventionAt < cfg.interventionCooldownMs) {
      const wait = Math.ceil((cfg.interventionCooldownMs - (now - this.lastInterventionAt)) / 1000);
      return `Cooling down: the next hint may go out in ${wait}s.`;
    }
    if (!this.interventionLimiter.canTake(now)) {
      return `Reached the limit of ${cfg.maxInterventionsPerHour} hints per hour.`;
    }
    if (this.isDuplicate(hint, now)) return 'A matching hint was already sent recently.';
    return null;
  }

  isDuplicate(hint: string, now = this.now()): boolean {
    const windowMs = this.deps.getConfig().duplicateWindowMs;
    this.sent = this.sent.filter((s) => now - s.at < Math.max(windowMs, 0));
    return this.sent.some((s) => messageSimilarity(s.message, hint) >= 0.8);
  }

  private async deliverHint(hint: string): Promise<void> {
    const now = this.now();
    await this.deps.deliver(hint);
    this.interventionLimiter.take(now);
    this.lastInterventionAt = now;
    this.sent.push({ message: hint, at: now });
    this.note = null;
  }

  private addSuggestion(message: string, reason: string): void {
    if (this.suggestions.some((s) => messageSimilarity(s.message, message) >= 0.8)) return;
    this.suggestions = [
      ...this.suggestions,
      { id: nanoid(8), message, reason, createdAt: this.now() },
    ].slice(-MAX_PENDING_SUGGESTIONS);
  }

  /** Approve a pending advisory suggestion and send it. Duplicate and input guards still apply. */
  async approve(id?: string): Promise<{ ok: boolean; message: string }> {
    const suggestion = id ? this.suggestions.find((s) => s.id === id) : this.suggestions.at(-1);
    if (!suggestion) return { ok: false, message: 'There is no pending suggestion to send.' };
    if (looksLikeRawControllerInput(suggestion.message)) {
      return { ok: false, message: 'That suggestion looks like controller input, so I will not send it.' };
    }
    if (this.isDuplicate(suggestion.message)) {
      this.suggestions = this.suggestions.filter((s) => s.id !== suggestion.id);
      this.deps.changed();
      return { ok: false, message: 'A matching hint was already sent recently.' };
    }
    await this.deliverHint(suggestion.message);
    this.suggestions = this.suggestions.filter((s) => s.id !== suggestion.id);
    this.deps.changed();
    return { ok: true, message: `Sent to the team: "${truncate(suggestion.message, 200)}"` };
  }

  dismiss(id?: string): { ok: boolean; message: string } {
    const before = this.suggestions.length;
    this.suggestions = id ? this.suggestions.filter((s) => s.id !== id) : this.suggestions.slice(0, -1);
    this.deps.changed();
    return before === this.suggestions.length
      ? { ok: false, message: 'There is no pending suggestion to dismiss.' }
      : { ok: true, message: 'Dismissed the suggestion.' };
  }

  /**
   * Whether gameplay data may go to the configured model. Cloud providers need
   * the user's explicit allowCloudModels; the mock brain is never useful here.
   */
  modelAccess(): { allowed: boolean; reason: string | null } {
    const llm = this.deps.ctx.getLlmConfig();
    if (llm.provider === 'mock') return { allowed: false, reason: 'No model is configured (mock brain).' };
    if (CLOUD_PROVIDERS.has(llm.provider) && !this.deps.getConfig().allowCloudModels) {
      return {
        allowed: false,
        reason: `Gameplay data stays on this machine: ${llm.provider} is a cloud provider and cloud supervision is off.`,
      };
    }
    return { allowed: true, reason: null };
  }

  visionAccess(): { allowed: boolean; reason: string | null } {
    const model = this.modelAccess();
    if (!model.allowed) return model;
    if (!this.deps.getConfig().useVision) return { allowed: false, reason: 'Screenshot reading is off.' };
    const llm = this.deps.ctx.getLlmConfig();
    const vision = this.deps.ctx.getVisionConfig();
    if (CLOUD_PROVIDERS.has(llm.provider) && vision.localOnly) {
      return { allowed: false, reason: '"Keep vision on this machine" is on.' };
    }
    return { allowed: true, reason: null };
  }

  /** Ask the model for a hint within budget; fall back to a plain heuristic hint. */
  private async composeHint(finding: LoopFinding, digest: RunDigest, events: EmulatorEvent[]): Promise<string> {
    const fallback = heuristicHint(finding, digest);
    const access = this.modelAccess();
    if (!access.allowed) {
      this.note = access.reason;
      return fallback;
    }
    if (!this.modelLimiter.take(this.now())) {
      this.note = 'Model request limit reached; using a plain hint.';
      return fallback;
    }

    let screen = '';
    const visionOk = this.visionAccess();
    if (visionOk.allowed && this.modelLimiter.take(this.now())) {
      screen = await this.readScreenshot('What is happening in this game screen? Note menus, dialogs, and obstacles.');
    }

    const prompt = [
      'You supervise an autonomous Game Boy Advance AI team (Observer, Strategist, Coordinator, Executor).',
      'You cannot press buttons. Give one short strategic hint, at most two sentences, that helps the team get unstuck.',
      'Do not list button sequences. Do not repeat what they are already doing. Reply with the hint only.',
      '',
      `Problem: ${finding.detail}`,
      digest.lastObjective ? `Objective: ${digest.lastObjective}` : '',
      digest.lastStrategy ? `Strategy: ${truncate(digest.lastStrategy, 300)}` : '',
      digest.lastObservation ? `Last observation: ${truncate(digest.lastObservation, 300)}` : '',
      digest.recentActions.length ? `Recent inputs: ${digest.recentActions.join(' | ')}` : '',
      screen ? `Screenshot reading: ${screen}` : '',
      'Recent events:',
      ...events.slice(-12).map((e) => `- [${e.type}] ${truncate(e.message, 160)}`),
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const text = await collectCompletion(this.deps.ctx, prompt, 30_000);
      const hint = sanitizeHint(text);
      if (!hint || looksLikeRawControllerInput(hint)) return fallback;
      return `Lyla (supervisor): ${hint}`;
    } catch (error) {
      this.note = `Model hint failed: ${error instanceof Error ? error.message : String(error)}`;
      return fallback;
    }
  }

  /** Read the latest archived screenshot with the vision provider. Empty string when unavailable. */
  async readScreenshot(question: string): Promise<string> {
    const shot = await this.deps.fetchScreenshot().catch(() => null);
    if (!shot) return '';
    return describeScreenshot(this.deps.ctx, shot, question);
  }
}

export function eventsForRun(events: EmulatorEvent[], runId: string | null): EmulatorEvent[] {
  if (!runId) return events;
  let start = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'run.started' && runIdOf(events[i]) === runId) {
      start = i;
      break;
    }
  }
  const scoped = start >= 0 ? events.slice(start) : events;
  return scoped.filter((e) => {
    const id = runIdOf(e);
    return id == null || id === runId;
  });
}

function runIdOf(event: EmulatorEvent): string | null {
  const direct = event.data.run_id;
  if (typeof direct === 'string') return direct;
  const run = event.data.run;
  if (run && typeof run === 'object' && typeof (run as { run_id?: unknown }).run_id === 'string') {
    return (run as { run_id: string }).run_id;
  }
  return null;
}

function warningText(warning: unknown): string {
  if (!warning) return '';
  if (typeof warning === 'string') return `: ${truncate(warning, 160)}`;
  if (typeof warning === 'object' && typeof (warning as { message?: unknown }).message === 'string') {
    return `: ${truncate((warning as { message: string }).message, 160)}`;
  }
  return '';
}

function sanitizeHint(text: string): string {
  const cleaned = text.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || /^none\.?$/i.test(cleaned)) return '';
  return truncate(cleaned, 400);
}

/** Run one tool-free completion through Lyla's provider abstraction. */
export async function collectCompletion(ctx: PluginContext, prompt: string, timeoutMs: number): Promise<string> {
  const llm = ctx.createLlm();
  let out = '';
  for await (const event of llm.completeStream({
    messages: [
      { role: 'system', content: 'You are Lyla, supervising a game-playing AI. Be brief and concrete.' },
      { role: 'user', content: prompt },
    ],
    signal: AbortSignal.timeout(timeoutMs),
  })) {
    if (event.type === 'token' && event.token) out += event.token;
    if (event.type === 'error') throw new Error(event.error || 'Model error');
  }
  return out.trim();
}

export function screenshotToImage(shot: Screenshot): PreparedImage {
  return {
    bytes: Buffer.from(shot.image_base64, 'base64'),
    mimeType: shot.mime_type as PreparedImage['mimeType'],
    width: shot.width ?? 240,
    height: shot.height ?? 160,
  };
}

export async function describeScreenshot(ctx: PluginContext, shot: Screenshot, question: string): Promise<string> {
  try {
    const result = await ctx.createVision().analyze({
      image: screenshotToImage(shot),
      question,
      hint: { application: 'Emulator AI (GBA)' },
      signal: AbortSignal.timeout(45_000),
    });
    if (result.source !== 'model') return '';
    return truncate(result.reading.summary || result.reading.visibleText.join(' '), 600);
  } catch (error) {
    logger.warn('emulator-ai', 'Screenshot reading failed', error);
    return '';
  }
}
