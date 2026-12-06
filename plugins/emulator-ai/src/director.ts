import type { PluginContext, PluginPersona } from '../../../plugin-sdk';
import {
  SlidingWindowLimiter,
  describeActions,
  looksLikeRawControllerInput,
  messageSimilarity,
  truncate,
} from './analysis';
import type { EmulatorEvent, Screenshot, Status } from './schemas';
import { describeScreenshot, eventsForRun } from './supervisor';
import type { EmulatorAiDirectorConfig, EmulatorAiDirectorDecision } from './types';

const HOUR_MS = 60 * 60 * 1000;
const DECISION_TIMEOUT_MS = 45_000;
const MAX_DIRECTION_CHARS = 500;
const MAX_COMMENTARY_CHARS = 280;

/** Why LYLA weighs in at a step. */
export type KeyMomentKind = 'start' | 'choice' | 'stuck' | 'battle' | 'new_place' | 'check_in';

export interface KeyMoment {
  kind: KeyMomentKind;
  detail: string;
}

/**
 * Kinds of choice a player makes, most specific first. Telling them apart
 * lets back-to-back choices (gender, then name, then rival's name, then
 * starter) each get a decision, while one naming screen that lasts several
 * turns gets only one.
 */
const CHOICE_KINDS: Array<[kind: string, pattern: RegExp]> = [
  ['rival name', /\b(rival'?s name|name (?:your|the|his|her) rival)\b/i],
  ['name', /\b(your name|name entry|naming|enter (?:a |your |his |her )?name|nickname|what(?:'s| is) your name)\b/i],
  ['gender', /\b(boy or (?:a )?girl|are you a boy|are you a girl|gender)\b/i],
  ['look', /\b(outfit|appearance|skin colou?r|hair(?:style| colou?r)?|character (?:creation|select)|clothes)\b/i],
  ['starter', /\b(starter|first pok[eé]mon|your partner)\b/i],
  ['yes or no', /\b(yes or no|yes\/no)\b/i],
  ['difficulty', /\b(difficulty)\b/i],
  ['option', /\b(choose|choice|pick (?:a|one|your)|select (?:a|one|your)|which (?:one|do you))\b/i],
];

export function choiceKind(text: string): string | null {
  for (const [kind, pattern] of CHOICE_KINDS) if (pattern.test(text)) return kind;
  return null;
}
const BATTLE_PATTERN = /\b(battle|wild \w+ appeared|trainer wants|gym leader|challenge[sd]? you|fight)\b/i;
const NEW_PLACE_PATTERN =
  /\b((?:entered|reached|arrived (?:at|in)) (?:a |an |the )?(?:new )?(?:route|town|city|village|area|room|building|house|cave|forest|gym|center|centre|map|island|tower)|new (?:area|town|route|city|room|map)|welcome to)\b/i;

export interface DirectorDeps {
  ctx: PluginContext;
  getConfig(): EmulatorAiDirectorConfig;
  getStatus(): Status | null;
  getEvents(): EmulatorEvent[];
  fetchScreenshot(): Promise<Screenshot | null>;
  /** Model and screenshot permissions (cloud gating), shared with the supervisor. */
  modelAccess(): { allowed: boolean; reason: string | null };
  visionAccess(): { allowed: boolean; reason: string | null };
  /** Send a validated message to the Emulator AI team. */
  deliver(message: string): Promise<void>;
  /** Release one step of a step-through run. */
  step(): Promise<void>;
  /** LYLA says something in the conversation. */
  say(text: string, important: boolean): void;
  changed(): void;
  now?: () => number;
}

export interface DirectorState {
  enabled: boolean;
  directing: boolean;
  thinking: boolean;
  decisionsThisHour: number;
  lastDecision: EmulatorAiDirectorDecision | null;
  note: string | null;
}

/**
 * LYLA as the player. Runs she directs use Emulator AI's step-through: before
 * each turn the team waits, LYLA looks at what just happened and, at key
 * moments, decides in character what the team should do next. Then she
 * releases the turn. She never presses buttons herself; the team does.
 */
export class Director {
  private limiter: SlidingWindowLimiter;
  private task: Promise<void> | null = null;
  private runId: string | null = null;
  private handledKey: string | null = null;
  private decidedKey: string | null = null;
  private lastEventId = 0;
  private lastDecisionAt = 0;
  private runStartedAt = 0;
  private startHandled = false;
  private activeTags = new Set<KeyMomentKind>();
  private lastChoiceKind: string | null = null;
  private directions: string[] = [];
  private lastDecision: EmulatorAiDirectorDecision | null = null;
  private note: string | null = null;
  private blockedNoticeRun: string | null = null;
  private thinking = false;

  constructor(private deps: DirectorDeps) {
    this.limiter = new SlidingWindowLimiter(deps.getConfig().maxDecisionsPerHour, HOUR_MS);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  getState(): DirectorState {
    const cfg = this.deps.getConfig();
    const run = this.deps.getStatus()?.run;
    return {
      enabled: cfg.enabled,
      directing: Boolean(cfg.enabled && run?.active && run.step_through),
      thinking: this.thinking,
      decisionsThisHour: this.limiter.count(this.now()),
      lastDecision: this.lastDecision,
      note: this.note,
    };
  }

  /** Resolves when any decision in progress has finished (tests). */
  idle(): Promise<void> {
    return this.task ?? Promise.resolve();
  }

  /**
   * Called after every status refresh. If a run LYLA directs is waiting before
   * a turn, handle that step once. Never throws.
   */
  onStatus(): Promise<void> {
    if (this.task) return this.task;
    const cfg = this.deps.getConfig();
    const run = this.deps.getStatus()?.run;
    if (!run?.active) {
      this.trackRun(null);
      return Promise.resolve();
    }
    this.trackRun(run.run_id ?? null);
    if (!cfg.enabled || !run.step_through || run.state !== 'waiting_for_step') return Promise.resolve();
    const key = `${run.run_id}:${run.current_step ?? '?'}:${this.latestEventId()}`;
    if (key === this.handledKey) return Promise.resolve();
    this.handledKey = key;
    this.task = this.handleStep(key).finally(() => {
      this.task = null;
    });
    return this.task;
  }

  private trackRun(runId: string | null): void {
    if (runId === this.runId) return;
    this.runId = runId;
    this.handledKey = null;
    this.decidedKey = null;
    this.lastDecisionAt = 0;
    this.runStartedAt = this.now();
    this.startHandled = false;
    this.activeTags.clear();
    this.lastChoiceKind = null;
    this.directions = [];
    this.note = null;
    // Start reading turns from this run's beginning.
    this.lastEventId = 0;
  }

  private latestEventId(): number {
    const events = this.deps.getEvents();
    return events.length ? events[events.length - 1].id : 0;
  }

  private async handleStep(key: string): Promise<void> {
    try {
      if (this.decidedKey !== key) {
        this.decidedKey = key;
        await this.maybeDecide();
      }
    } catch (error) {
      this.note = `Decision failed: ${error instanceof Error ? error.message : String(error)}`;
      this.deps.ctx.logger.warn('Director decision failed', error);
    }
    try {
      await this.deps.step();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The run moved on by itself (stopped, paused, or stepped elsewhere): nothing to release.
      if (!/invalid_run_state|not waiting|no_active_run|no emulator ai run/i.test(message)) {
        this.handledKey = null; // retry the release on the next poll, without deciding again
        this.note = `Could not release the next turn: ${message}`;
        this.deps.ctx.logger.warn('Director step failed', error);
      }
    }
    this.deps.changed();
  }

  private async maybeDecide(): Promise<void> {
    const status = this.deps.getStatus();
    const run = status?.run;
    if (!run) return;
    const turns = eventsForRun(this.deps.getEvents(), run.run_id ?? null).filter((e) => e.id > this.lastEventId);
    this.lastEventId = Math.max(this.lastEventId, ...turns.map((e) => e.id), 0);

    const moment = this.detectKeyMoment(turns, status);
    if (!moment) return;

    const model = this.deps.modelAccess();
    if (!model.allowed) {
      this.note = `Not deciding: ${model.reason}`;
      if (this.blockedNoticeRun !== run.run_id) {
        this.blockedNoticeRun = run.run_id ?? null;
        this.deps.say(`I can't make the calls in this run: ${model.reason} I'll let the team play turn by turn.`, true);
      }
      return;
    }
    const cfg = this.deps.getConfig();
    this.limiter.setLimit(cfg.maxDecisionsPerHour);
    if (!this.limiter.take(this.now())) {
      this.note = `Decision budget used up (${cfg.maxDecisionsPerHour} per hour); the team plays on its own until it frees up.`;
      return;
    }

    this.thinking = true;
    this.deps.changed();
    try {
      const screen = await this.readScreen(moment);
      const reply = await this.ask(moment, turns, status, screen);
      const decision = parseDecision(reply);
      let direction = decision.direction;
      if (direction && looksLikeRawControllerInput(direction)) {
        this.deps.ctx.logger.info('Director direction dropped: controller input', { direction });
        direction = null;
      }
      if (direction && this.directions.some((d) => messageSimilarity(d, direction!) > 0.85)) direction = null;
      if (direction) {
        await this.deps.deliver(`LYLA (the player) decides: ${direction}`);
        this.directions = [...this.directions, direction].slice(-10);
      }
      const commentary = cfg.commentary ? decision.commentary : null;
      if (commentary) this.deps.say(commentary, false);
      this.lastDecisionAt = this.now();
      this.lastDecision = {
        at: this.lastDecisionAt,
        step: run.current_step ?? null,
        reason: moment.detail,
        direction,
        commentary,
      };
      this.note = null;
    } finally {
      this.thinking = false;
    }
  }

  /** Is this step worth a decision? Cheap text checks only; no model calls. */
  detectKeyMoment(turns: EmulatorEvent[], status: Status | null): KeyMoment | null {
    const cfg = this.deps.getConfig();
    const decisions = turns.filter((e) => e.type === 'team.turn' || e.type === 'agent.decision');
    const turnText = (e: EmulatorEvent): string =>
      [e.message, ...['observation', 'objective', 'instruction', 'outcome', 'strategy', 'reasoning'].map((k) => e.data[k])]
        .filter((v): v is string => typeof v === 'string')
        .join(' \n ');
    const text = decisions.map(turnText).join(' \n ');

    // The kind of choice on screen now, from the latest turn. A new kind is a
    // new decision; the same kind over several turns is the same screen.
    let newChoice: string | null = null;
    if (decisions.length) {
      const kind = choiceKind(turnText(decisions[decisions.length - 1]));
      if (kind && kind !== this.lastChoiceKind) newChoice = kind;
      this.lastChoiceKind = kind;
    }

    const tags = new Set<KeyMomentKind>();
    if (BATTLE_PATTERN.test(text)) tags.add('battle');
    if (NEW_PLACE_PATTERN.test(text)) tags.add('new_place');
    const stuck = Boolean(status?.possible_stuck) || turns.some((e) => e.type === 'agent.loop_warning');
    if (stuck) tags.add('stuck');

    const fresh = [...tags].filter((t) => !this.activeTags.has(t));
    this.activeTags = tags;

    if (!this.startHandled) {
      this.startHandled = true;
      return { kind: 'start', detail: 'the run is starting, so set how you want to play it' };
    }
    if (newChoice) return { kind: 'choice', detail: `a choice is on screen (${newChoice})` };
    if (fresh.includes('stuck')) return { kind: 'stuck', detail: 'the team seems stuck' };
    if (fresh.includes('battle')) return { kind: 'battle', detail: 'a battle is starting' };
    if (fresh.includes('new_place')) return { kind: 'new_place', detail: 'the team reached a new place' };
    if (this.now() - (this.lastDecisionAt || this.runStartedAt) >= Math.max(30, cfg.checkInSeconds) * 1000) {
      return { kind: 'check_in', detail: 'a regular check-in' };
    }
    return null;
  }

  private async readScreen(moment: KeyMoment): Promise<string> {
    if (!this.deps.visionAccess().allowed) return '';
    const shot = await this.deps.fetchScreenshot().catch(() => null);
    if (!shot) return '';
    const question =
      moment.kind === 'choice' || moment.kind === 'start'
        ? 'What is on this game screen? Read any menu, question, or options exactly, including a name-entry screen.'
        : 'Briefly, what is happening on this game screen?';
    return describeScreenshot(this.deps.ctx, shot, question);
  }

  private async ask(moment: KeyMoment, turns: EmulatorEvent[], status: Status | null, screen: string): Promise<string> {
    const persona = this.persona();
    const run = status?.run;
    const game = status?.emulator?.game_title || run?.profile_code || 'a Game Boy Advance game';
    const recent = turns
      .filter((e) => e.type === 'team.turn' || e.type === 'agent.decision')
      .slice(-6)
      .map((e) => {
        const d = e.data;
        const parts = [
          typeof d.observation === 'string' ? `saw: ${truncate(d.observation, 220)}` : '',
          typeof d.objective === 'string' ? `aim: ${truncate(d.objective, 120)}` : '',
          describeActions(d.executed_actions ?? d.actions) ? `pressed: ${describeActions(d.executed_actions ?? d.actions)}` : '',
          typeof d.outcome === 'string' ? `result: ${truncate(d.outcome, 160)}` : '',
        ].filter(Boolean);
        return `- step ${String(d.step ?? '?')}: ${parts.join('; ') || truncate(e.message, 200)}`;
      });
    const system = [
      `You are ${persona.name}, playing a video game through Emulator AI's agent team. The team reads the screen and presses the buttons; you are the player and you make the decisions.`,
      `Your personality: ${persona.description}`,
      `Make the choices a player makes, and let your personality show in them: your character's name, gender, and look; partners and team; where to explore; how boldly to battle; what to buy or say.`,
      `Answer with JSON only: {"direction": string or null, "commentary": string or null}.`,
      `"direction": one or two plain sentences telling the team what you want now. Spell out any exact choice (for a name, give it letter by letter and keep it short enough for the game's name screen; Pokémon GBA names allow 7 letters). Describe goals, never button presses or input sequences. Use null if the team should just carry on.`,
      `"commentary": one short line said out loud to the person watching, in your voice, like a streamer reacting to the moment. ${persona.verbosity < 40 ? 'Keep it very short.' : ''} Use null if there is nothing worth saying.`,
      `Stay within the game. Keep the run's goal in mind.`,
    ].join('\n');
    const user = [
      `Game: ${game}. Goal: ${run?.goal ?? 'not set'}. Mode: ${run?.mode ?? 'team'}. Step ${run?.current_step ?? 0}.`,
      `Why you're weighing in: ${moment.detail}.`,
      recent.length ? `Latest turns (newest last):\n${recent.join('\n')}` : 'No turns have been played yet.',
      screen ? `The screen right now: ${truncate(screen, 600)}` : '',
      this.directions.length ? `Your earlier directions this run: ${this.directions.slice(-4).map((d) => `"${truncate(d, 120)}"`).join('; ')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const llm = this.deps.ctx.createLlm();
    let out = '';
    for await (const event of llm.completeStream({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      signal: AbortSignal.timeout(DECISION_TIMEOUT_MS),
    })) {
      if (event.type === 'token' && event.token) out += event.token;
      if (event.type === 'error') throw new Error(event.error || 'Model error');
    }
    return out.trim();
  }

  private persona(): PluginPersona {
    const fromLyla = typeof this.deps.ctx.getPersona === 'function' ? this.deps.ctx.getPersona() : null;
    return (
      fromLyla ?? {
        name: 'LYLA',
        nickname: '',
        humor: 60,
        sarcasm: 35,
        verbosity: 30,
        formality: 40,
        proactivity: 50,
        playful: true,
        notes: '',
        description: 'LYLA is playful, curious, and quick-witted.',
      }
    );
  }
}

/** Read the model's JSON reply. Anything unparseable becomes commentary only, never a direction. */
export function parseDecision(raw: string): { direction: string | null; commentary: string | null } {
  const clean = (value: unknown, max: number): string | null => {
    if (typeof value !== 'string') return null;
    const text = value.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text || /^(null|none|n\/a)\.?$/i.test(text)) return null;
    return truncate(text, max);
  };
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]) as Record<string, unknown>;
      return {
        direction: clean(parsed.direction, MAX_DIRECTION_CHARS),
        commentary: clean(parsed.commentary, MAX_COMMENTARY_CHARS),
      };
    } catch {
      // fall through
    }
  }
  return { direction: null, commentary: clean(raw.replace(/[{}"]/g, ''), MAX_COMMENTARY_CHARS) };
}
