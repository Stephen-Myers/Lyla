import type { PreparedImage } from '../vision/context';
import type { CaptureResult } from '../vision/types';
import { logger } from './logging';
import type { DecideInput, Decision } from './proactiveModel';
import {
  ActivityTracker,
  adjustWeight,
  BRUSH_OFF_COOLDOWN_MS,
  CHAT_HOLD_MS,
  gateReason,
  isBrushOff,
  LULL_REASON,
  pickMusingTopic,
  REPLY_WINDOW_MS,
  screensAlike,
  TOPIC_COOLDOWN_MS,
  type ActivitySample,
  type Outcome,
  type ProactiveKind,
  type ProactiveTrigger,
} from './proactiveRules';

export interface ProactiveDeps {
  settings(): { proactivity: number; localModel: string; ollamaUrl: string; userName: string };
  /** A reply, confirm, recording or speech is in progress. */
  busy(): boolean;
  glance(): Promise<{ capture: CaptureResult; image: PreparedImage } | null>;
  decide(input: DecideInput, opts: { baseUrl: string; model: string; signal: AbortSignal }): Promise<Decision>;
  write(about: string, signal: AbortSignal): Promise<string>;
  deliver(text: string): void;
  facts(query: string): string[];
  /** The app or title is on the vision exclusion list. */
  excluded(app: string | null, title: string | null): boolean;
  musingSources(): { threads: string[]; facts: string[] };
  loadState(key: string): string | null;
  saveState(key: string, value: string): void;
  now?(): number;
  random?(): number;
}

type Sample = ActivitySample & { quiet: boolean };

const WEIGHTS_KEY = 'proactive_weights';
const RAISED_KEY = 'proactive_raised';
const WARN_EVERY_MS = 10 * 60_000;
/** How long a trigger waits for a pause in typing before it is dropped. */
const HOLD_MS = 60_000;
/** Least time between two local decisions. */
const LOCAL_GAP_MS = 5 * 60_000;

/** Trigger → gate → glance → decide → write → deliver → learn. */
export class ProactiveEngine {
  private readonly tracker: ActivityTracker;
  private readonly now: () => number;
  private readonly random: () => number;
  private latest: Sample | null = null;
  private lastUserMessageAt = 0;
  // shortcut: budget and cooldowns reset on restart, persist them in meta if restarts cause repeat remarks
  private remarks: Array<{ at: number; text: string }> = [];
  private topicBlockedUntil = new Map<string, number>();
  private thumbs = new Map<string, Uint8Array>();
  /** Her last remark, waiting to see how the user reacts. */
  private pending: { at: number; kind: ProactiveKind; topic: string } | null = null;
  private inFlight: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private lastWarnAt = -Infinity;
  /** A trigger waiting for a pause in typing, with its one roll against the learned weight. */
  private held: { trigger: ProactiveTrigger; since: number; roll: number } | null = null;
  private lastDecideAt = -Infinity;

  constructor(private readonly deps: ProactiveDeps) {
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.tracker = new ActivityTracker(this.random);
  }

  /** One activity sample, from every quiet-mode poll. */
  observe(sample: Sample): void {
    this.latest = sample;
    this.settleIgnored(sample);
    // The tracker sees every sample, so its clocks stay right even while she can't speak.
    const fresh = this.tracker.observe(sample);
    if (this.held && (fresh || sample.now - this.held.since > HOLD_MS)) this.held = null;
    if (this.inFlight) return;
    const { proactivity, localModel } = this.deps.settings();
    if (!localModel.trim()) return;
    let entry = this.held;
    if (fresh) {
      const trigger = this.prepare(fresh);
      if (!trigger) return;
      // One roll per trigger, so waiting for a lull doesn't buy extra chances past the learned weight.
      entry = { trigger, since: sample.now, roll: this.random() };
    }
    if (!entry) return;
    const { trigger } = entry;
    // Each decision may reload a 9 GB model; app-switch churn mustn't do that every few minutes.
    if (this.now() - this.lastDecideAt < LOCAL_GAP_MS) {
      this.held = null;
      logger.debug('proactive', `Skipped ${trigger.kind}: too soon after the last local decision`);
      return;
    }
    const reason = gateReason({
      now: sample.now,
      proactivity,
      quiet: sample.quiet,
      busy: this.deps.busy(),
      lastUserMessageAt: this.lastUserMessageAt,
      idleMs: sample.idleMs,
      remarkTimes: this.remarks.map((r) => r.at),
      topicBlockedUntil: this.topicBlockedUntil.get(trigger.topic),
      weight: this.weights()[trigger.kind] ?? 1,
      roll: entry.roll,
    });
    // The first moment back is mid-input by definition; wait a little for a pause instead of losing it.
    if (reason === LULL_REASON) {
      this.held = entry;
      return;
    }
    this.held = null;
    if (reason) {
      logger.debug('proactive', `Skipped ${trigger.kind}: ${reason}`);
      return;
    }
    const abort = new AbortController();
    this.abort = abort;
    this.inFlight = this.run(trigger, abort.signal)
      .catch((error) => this.warn('Speaking up failed', error))
      .finally(() => {
        this.inFlight = null;
        if (this.abort === abort) this.abort = null;
      });
  }

  /** The user sent a message, typed or spoken. */
  userMessage(text: string): void {
    const now = this.now();
    this.lastUserMessageAt = now;
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const outcome: Outcome =
      now - p.at > REPLY_WINDOW_MS ? 'ignored' : isBrushOff(text) ? 'brushed_off' : 'replied';
    if (outcome === 'brushed_off') this.topicBlockedUntil.set(p.topic, now + BRUSH_OFF_COOLDOWN_MS);
    this.learn(p.kind, outcome);
  }

  /** Fill in a musing's topic, and keep excluded apps out of it. Null drops the trigger. */
  private prepare(trigger: ProactiveTrigger): ProactiveTrigger | null {
    if (trigger.kind === 'musing') {
      const { threads, facts } = this.deps.musingSources();
      const pick = pickMusingTopic(threads, facts, new Set(this.raised()));
      if (!pick) return null;
      trigger = { ...trigger, topic: pick.topic, detail: pick.detail };
    }
    if (trigger.about && this.deps.excluded(trigger.about.app, trigger.about.title)) return null;
    if ((trigger.app || trigger.title) && this.deps.excluded(trigger.app, trigger.title)) {
      // Never about an excluded app; other triggers go ahead without naming what's in front.
      return trigger.glance ? null : { ...trigger, app: null, title: null };
    }
    return trigger;
  }

  /** Resolves when the trigger in flight, if any, has finished. */
  async settled(): Promise<void> {
    await this.inFlight;
  }

  stop(): void {
    this.abort?.abort();
  }

  private async run(trigger: ProactiveTrigger, signal: AbortSignal): Promise<void> {
    const started = this.now();
    let image: DecideInput['image'] = null;
    if (trigger.glance) {
      const look = await this.deps.glance();
      if (signal.aborted) return;
      if (look) {
        const key = trigger.app ?? '';
        const previous = this.thumbs.get(key);
        if (look.capture.thumb) this.thumbs.set(key, look.capture.thumb);
        if (screensAlike(previous, look.capture.thumb)) {
          logger.debug('proactive', `${trigger.kind}: screen unchanged, skipped`);
          return;
        }
        image = { bytes: look.image.bytes, mimeType: look.image.mimeType };
      }
    }

    const settings = this.deps.settings();
    let decision: Decision;
    this.lastDecideAt = this.now();
    try {
      decision = await this.deps.decide(
        {
          trigger,
          image,
          localTime: new Date(started).toLocaleString(undefined, { weekday: 'long', hour: '2-digit', minute: '2-digit' }),
          userName: settings.userName,
          facts: this.deps.facts([trigger.app, trigger.title, trigger.detail].filter(Boolean).join(' ')),
          recentRemarks: this.remarks.slice(-3).map((r) => ({ text: r.text, agoMin: Math.round((started - r.at) / 60_000) })),
        },
        { baseUrl: settings.ollamaUrl, model: settings.localModel, signal },
      );
    } catch (error) {
      if (!signal.aborted) this.warn('Local model unavailable, staying quiet', error);
      return;
    }
    if (signal.aborted) return;
    // Considered once, spoken or not, so a declined thought doesn't come back every musing.
    if (trigger.kind === 'musing') this.markRaised(trigger.topic);
    if (!decision.speak) {
      logger.info('proactive', `${trigger.kind}: stayed quiet (${this.now() - started} ms)`);
      return;
    }
    logger.debug('proactive', `${trigger.kind}: about to speak`, decision.about);
    if (!this.sameMoment(trigger)) {
      logger.info('proactive', `${trigger.kind}: the moment passed`);
      return;
    }

    let text: string;
    try {
      text = (await this.deps.write(decision.about, signal)).trim();
    } catch (error) {
      if (!signal.aborted) logger.warn('proactive', 'Writing the remark failed', errorText(error));
      return;
    }
    if (signal.aborted || !text) return;
    if (this.latest?.quiet || this.deps.busy() || this.now() - this.lastUserMessageAt < CHAT_HOLD_MS || !this.sameMoment(trigger)) {
      logger.info('proactive', `${trigger.kind}: dropped at delivery`);
      return;
    }

    const at = this.now();
    this.deps.deliver(text);
    this.remarks = [...this.remarks, { at, text }].slice(-20);
    this.topicBlockedUntil.set(trigger.topic, at + TOPIC_COOLDOWN_MS);
    this.pending = { at, kind: trigger.kind, topic: trigger.topic };
    logger.info('proactive', `${trigger.kind}: spoke (${at - started} ms)`);
  }

  /** A remark about the screen still fits only if the same app is in front. */
  private sameMoment(trigger: ProactiveTrigger): boolean {
    if (!trigger.glance) return true;
    const fg = this.latest?.foreground;
    return Boolean(fg && fg.processId !== this.latest?.ownPid && fg.processName.toLowerCase() === trigger.app);
  }

  /** Three minutes without a reply: ignored, but only if the user was at the PC to see it. */
  private settleIgnored(sample: Sample): void {
    const p = this.pending;
    if (!p || sample.now - p.at <= REPLY_WINDOW_MS) return;
    this.pending = null;
    if (sample.now - sample.idleMs > p.at) this.learn(p.kind, 'ignored');
  }

  private learn(kind: ProactiveKind, outcome: Outcome): void {
    const weights = this.weights();
    weights[kind] = adjustWeight(weights[kind] ?? 1, outcome);
    this.deps.saveState(WEIGHTS_KEY, JSON.stringify(weights));
  }

  private weights(): Partial<Record<ProactiveKind, number>> {
    const parsed = parseJson(this.deps.loadState(WEIGHTS_KEY));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'number'));
  }

  private raised(): string[] {
    const parsed = parseJson(this.deps.loadState(RAISED_KEY));
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  }

  private markRaised(topic: string): void {
    const list = [...this.raised().filter((t) => t !== topic), topic].slice(-200);
    this.deps.saveState(RAISED_KEY, JSON.stringify(list));
  }

  private warn(message: string, error: unknown): void {
    const now = this.now();
    if (now - this.lastWarnAt < WARN_EVERY_MS) return;
    this.lastWarnAt = now;
    logger.warn('proactive', message, errorText(error));
  }
}

function parseJson(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
