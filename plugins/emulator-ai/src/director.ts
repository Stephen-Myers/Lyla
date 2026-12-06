import type { PluginContext, PluginPersona } from '../../../plugin-sdk';
import {
  SlidingWindowLimiter,
  describeActions,
  looksLikeRawControllerInput,
  messageSimilarity,
  textOf,
  truncate,
} from './analysis';
import type { EmulatorEvent, Screenshot, Status } from './schemas';
import { describeScreenshot, eventsForRun } from './supervisor';
import { MENU_RULE, describePick, findGameSheet, findMenu, findOption, optionInText, type GameMenu, type GameSheet } from './games';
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
  /** A character creation menu from the game's sheet, decided on its own. */
  menu?: GameMenu;
}

/**
 * Character creation ends after this many turns with no menu on screen once
 * every menu has been seen, or after CREATION_QUIET_TURNS if some never were
 * (menus the team described in other words). Generous on purpose: intros,
 * confirmations and slow moves on a menu all pass without a menu being named.
 */
const CREATION_SETTLE_TURNS = 3;
const CREATION_QUIET_TURNS = 12;

/**
 * Kinds of choice a player makes, most specific first. Telling them apart
 * lets back-to-back choices (gender, then name, then rival's name, then
 * starter) each get a decision, while one naming screen that lasts several
 * turns gets only one.
 */
const CHOICE_KINDS: Array<[kind: string, pattern: RegExp]> = [
  ['rival name', /\b(rival'?s name|name (?:your|the|his|her) rival)\b/i],
  ['name', /\b(your name|name entry|naming|enter (?:a |your |his |her )?name|nickname|what(?:'s| is) your name)\b/i],
  ['gender', /\b(boy or (?:a )?girl|are you a boy|are you a girl|gender|male or female|choose (?:a|your) character)\b/i],
  ['look', /\b(outfit|appearance|skin (?:colou?r|tone)|hair(?:style| colou?r)?|(?:jacket|trim|shirt|hat) colou?r|character (?:creation|select)|clothes)\b/i],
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
  /** Character creation sheets from the user's settings. */
  getSheets?: () => GameSheet[];
  /** The current run's saved profile title, which names the game better than a ROM header. */
  profileTitle?: () => string | null;
  now?: () => number;
}

export interface DirectorState {
  enabled: boolean;
  directing: boolean;
  thinking: boolean;
  decisionsThisHour: number;
  lastDecision: EmulatorAiDirectorDecision | null;
  note: string | null;
  /** 'character_creation' while LYLA picks each menu in turn; null for key moments. */
  phase: 'character_creation' | null;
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
  private creation: 'before' | 'active' | 'done' = 'before';
  private menusSeen = new Set<string>();
  private quietTurns = 0;
  /** LYLA's character creation picks, by menu prompt. */
  private picks = new Map<string, string>();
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
    const directing = Boolean(cfg.enabled && run?.active && run.step_through);
    return {
      enabled: cfg.enabled,
      directing,
      thinking: this.thinking,
      decisionsThisHour: this.limiter.count(this.now()),
      lastDecision: this.lastDecision,
      note: this.note,
      phase: directing && this.creation === 'active' ? 'character_creation' : null,
    };
  }

  /** The built-in sheet for the game being played, if there is one. */
  private sheet(status: Status | null): GameSheet | null {
    return findGameSheet(this.deps.getSheets?.() ?? [], this.deps.profileTitle?.(), status?.emulator?.game_title, status?.run?.profile_code);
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
    this.creation = 'before';
    this.menusSeen.clear();
    this.quietTurns = 0;
    this.picks.clear();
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

    // A creation menu she already picked for: remind the team, no model call.
    if (moment.menu && this.picks.has(moment.menu.prompt)) {
      await this.remindMenu(moment.menu, status, run.current_step ?? null);
      return;
    }

    const model = this.deps.modelAccess();
    if (!model.allowed) {
      this.note = `Not deciding: ${model.reason}`;
      this.deps.ctx.logger.info('Director skipped a decision', { reason: moment.detail, why: model.reason });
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
      this.deps.ctx.logger.info('Director skipped a decision', { reason: moment.detail, why: 'hourly budget used up' });
      return;
    }

    this.thinking = true;
    this.deps.changed();
    try {
      const screen = await this.readScreen(moment);
      const reply = await this.ask(moment, turns, status, screen);
      const decision = parseDecision(reply);
      const sheet = this.sheet(status);
      if (sheet && moment.kind === 'start') this.storePicks(sheet, decision.picks);
      if (moment.menu) {
        // A menu decided on the spot: keep her pick and send it with its count.
        const pick = optionInText(moment.menu, decision.direction ?? '');
        if (pick) {
          this.picks.set(moment.menu.prompt, pick);
          const commentary = cfg.commentary ? decision.commentary : null;
          if (commentary) this.deps.say(commentary, false);
          await this.remindMenu(moment.menu, status, run.current_step ?? null, commentary);
          return;
        }
      }
      let direction = decision.direction;
      if (direction && looksLikeRawControllerInput(direction)) {
        this.deps.ctx.logger.info('Director direction dropped: controller input', { direction });
        direction = null;
      }
      if (direction && this.directions.some((d) => messageSimilarity(d, direction!) > 0.85)) direction = null;
      const plan = moment.kind === 'start' && sheet ? this.planMessage(sheet) : '';
      if (direction || plan) {
        await this.deps.deliver(`LYLA (the player) decides: ${[direction, plan].filter(Boolean).join(' ')}`);
        if (direction) this.directions = [...this.directions, direction].slice(-10);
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
      // Logged so a run can be checked afterwards against what the team did.
      this.deps.ctx.logger.info('Director decision', {
        step: run.current_step ?? null,
        reason: moment.detail,
        direction,
        picks: moment.kind === 'start' && this.picks.size ? Object.fromEntries(this.picks) : undefined,
        rawPicks: moment.kind === 'start' ? decision.picks : undefined,
      });
      this.note = null;
    } finally {
      this.thinking = false;
    }
  }

  /** Keep the start decision's look picks that name a real option. */
  private storePicks(sheet: GameSheet, picks: Record<string, string> | undefined): void {
    if (!picks) return;
    const entries = Object.entries(picks);
    // Other names a model may use for a menu.
    const aliases: Record<string, string[]> = { character: ['gender', 'sex', 'boy or girl'], skin: ['skin'], jacket: ['coat'] };
    for (const menu of sheet.menus) {
      const key = menu.prompt.toLowerCase();
      const extra = Object.entries(aliases).filter(([word]) => key.includes(word)).flatMap(([, names]) => names);
      // Accept the full prompt ("Choose a hair color"), a short key ("hair color", "hair"), or an alias ("gender").
      const value = entries.find(([k]) => {
        const name = k.toLowerCase().replace(/colour/g, 'color').trim();
        return name === key || (name.length >= 4 && key.includes(name)) || extra.some((a) => name.includes(a));
      })?.[1];
      const option = typeof value === 'string' ? findOption(menu, value) : null;
      if (option) this.picks.set(menu.prompt, option);
    }
  }

  /** The look she picked at the start, with where each option is. */
  private planMessage(sheet: GameSheet): string {
    const lines = sheet.menus
      .filter((m) => this.picks.has(m.prompt))
      .map((m) => describePick(m, this.picks.get(m.prompt)!));
    if (!lines.length) return '';
    return `My character creation picks: ${lines.join('; ')}. ${MENU_RULE}`;
  }

  /** Tell the team the pick for this menu and the next one, with counts. */
  private async remindMenu(menu: GameMenu, status: Status | null, step: number | null, commentary: string | null = null): Promise<void> {
    const sheet = this.sheet(status);
    const pick = this.picks.get(menu.prompt);
    if (!pick) return;
    const next = sheet ? sheet.menus[sheet.menus.indexOf(menu) + 1] : undefined;
    const nextPick = next && this.picks.get(next.prompt);
    const text = [
      `Now on ${describePick(menu, pick)}.`,
      next && nextPick ? `Next, ${describePick(next, nextPick)}.` : '',
      'One RIGHT press per turn; press A only once the count is reached.',
    ]
      .filter(Boolean)
      .join(' ');
    await this.deps.deliver(`LYLA (the player) decides: ${text}`);
    this.lastDecisionAt = this.now();
    this.lastDecision = { at: this.lastDecisionAt, step, reason: `character creation: "${menu.prompt}"`, direction: text, commentary };
    this.deps.ctx.logger.info('Director reminder', { step, menu: menu.prompt, pick });
    this.note = null;
  }

  /** Is this step worth a decision? Cheap text checks only; no model calls. */
  detectKeyMoment(turns: EmulatorEvent[], status: Status | null): KeyMoment | null {
    const cfg = this.deps.getConfig();
    const decisions = turns.filter((e) => e.type === 'team.turn' || e.type === 'agent.decision');
    const turnText = (e: EmulatorEvent): string =>
      [e.message, ...['observation', 'objective', 'instruction', 'evaluation', 'outcome', 'strategy', 'reasoning'].map((k) => textOf(e.data[k]))]
        .filter((v): v is string => Boolean(v))
        .join(' \n ');
    const text = decisions.map(turnText).join(' \n ');
    // What the team saw, without its plans: the plans repeat LYLA's picks
    // ("choose Female, option 2") long before the menu is on screen. The
    // observation (with visible_text) is the screen before the turn; the
    // evaluation describes the screen after it ("moved on to 'Choose a jacket
    // colour'"), so it goes last and wins when both name a menu.
    const screenText = (e: EmulatorEvent): string => {
      const seen = [textOf(e.data.observation), textOf(e.data.evaluation)].filter((v): v is string => Boolean(v));
      return seen.length ? seen.join(' \n ') : e.message;
    };

    // The kind of choice on screen now, from the latest turn. A new kind is a
    // new decision; the same kind over several turns is the same screen.
    // In a game with a sheet, character creation is decided one menu at a
    // time; once it's over, LYLA goes back to key moments only.
    let newChoice: string | null = null;
    let newMenu: GameMenu | null = null;
    const sheet = this.sheet(status);
    if (decisions.length) {
      const latest = turnText(decisions[decisions.length - 1]);
      const latestScreen = screenText(decisions[decisions.length - 1]);
      const menu = sheet && this.creation !== 'done' ? findMenu(sheet, latestScreen) : null;
      if (menu) {
        this.creation = 'active';
        this.quietTurns = 0;
        this.menusSeen.add(menu.prompt);
        const kind = `menu:${menu.prompt}`;
        if (kind !== this.lastChoiceKind) newMenu = menu;
        this.lastChoiceKind = kind;
      } else {
        if (this.creation === 'active') {
          this.quietTurns += decisions.length;
          const allSeen = sheet ? sheet.menus.every((m) => this.menusSeen.has(m.prompt)) : true;
          if ((allSeen && this.quietTurns >= CREATION_SETTLE_TURNS) || this.quietTurns >= CREATION_QUIET_TURNS) {
            this.creation = 'done';
            this.note = 'Character creation is done; back to key moments.';
          }
        }
        const kind = choiceKind(latest);
        if (kind && kind !== this.lastChoiceKind) newChoice = kind;
        this.lastChoiceKind = kind;
      }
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
    if (newMenu) return { kind: 'choice', detail: `character creation: "${newMenu.prompt}"`, menu: newMenu };
    if (newChoice) return { kind: 'choice', detail: `a choice is on screen (${newChoice})` };
    // During character creation only the menus matter.
    if (this.creation === 'active') return null;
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
    const sheet = this.sheet(status);
    let creationNote = '';
    if (sheet && moment.menu) {
      const options = moment.menu.options.map((o, i) => `${i + 1}. ${o}`).join(', ');
      creationNote = `Character creation in ${sheet.title}, one menu at a time. On screen now: "${moment.menu.prompt}". Its options, in order: ${options}. Decide only this menu: your direction names exactly one of these options by its exact name (for example "${moment.menu.prompt}: ${moment.menu.options[Math.min(1, moment.menu.options.length - 1)]}"). Keep your look consistent with your earlier picks.`;
    } else if (sheet && moment.kind === 'start' && this.creation !== 'done') {
      const menus = sheet.menus.map((m) => `- ${m.prompt}: ${m.options.join(', ')}`).join('\n');
      const example = Object.fromEntries(sheet.menus.map((m) => [m.prompt, m.options[Math.min(1, m.options.length - 1)]]));
      creationNote = `${sheet.title} starts with character creation, in this order. Pick your whole look now, in character, so the team has it before the menus appear. Use these options only, by their exact names:\n${menus}\nAdd your picks to the JSON as "picks", keyed by the menu, for example "picks": ${JSON.stringify(example)}. Your direction can say the name and the overall plan; the picks are sent to the team with where each option is.`;
    }
    const recent = turns
      .filter((e) => e.type === 'team.turn' || e.type === 'agent.decision')
      .slice(-6)
      .map((e) => {
        const d = e.data;
        const parts = [
          textOf(d.observation) ? `saw: ${truncate(textOf(d.observation)!, 260)}` : '',
          typeof d.objective === 'string' ? `aim: ${truncate(d.objective, 120)}` : '',
          describeActions(d.executed_actions ?? d.actions) ? `pressed: ${describeActions(d.executed_actions ?? d.actions)}` : '',
          textOf(d.evaluation) ?? textOf(d.outcome) ? `result: ${truncate((textOf(d.evaluation) ?? textOf(d.outcome))!, 160)}` : '',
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
      creationNote,
    ]
      .filter(Boolean)
      .join('\n');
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
export function parseDecision(raw: string): {
  direction: string | null;
  commentary: string | null;
  /** Character creation picks by menu, when she was asked for them. */
  picks?: Record<string, string>;
} {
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
      const picks =
        parsed.picks && typeof parsed.picks === 'object' && !Array.isArray(parsed.picks)
          ? Object.fromEntries(
              Object.entries(parsed.picks as Record<string, unknown>)
                .filter((e): e is [string, string] => typeof e[1] === 'string')
                .map(([k, v]) => [truncate(k, 60), truncate(v, 40)]),
            )
          : undefined;
      return {
        direction: clean(parsed.direction, MAX_DIRECTION_CHARS),
        commentary: clean(parsed.commentary, MAX_COMMENTARY_CHARS),
        ...(picks && Object.keys(picks).length ? { picks } : {}),
      };
    } catch {
      // fall through
    }
  }
  return { direction: null, commentary: clean(raw.replace(/[{}"]/g, ''), MAX_COMMENTARY_CHARS) };
}
