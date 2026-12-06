import type { EmulatorEvent, Profile } from './schemas';

// ---------- Profile matching ----------

export type ProfileMatch =
  | { kind: 'match'; profile: Profile }
  | { kind: 'ambiguous'; candidates: Profile[] }
  | { kind: 'none'; available: Profile[] };

/**
 * Resolve "Pokémon" or "fire red" to one saved profile. Ambiguous matches are
 * returned so Lyla can ask instead of guessing.
 */
export function matchProfile(query: string | undefined, profiles: Profile[]): ProfileMatch {
  if (!profiles.length) return { kind: 'none', available: [] };
  const q = normalize(query ?? '');
  if (!q) {
    return profiles.length === 1
      ? { kind: 'match', profile: profiles[0] }
      : { kind: 'ambiguous', candidates: profiles };
  }

  const exactCode = profiles.filter((p) => normalize(p.game_code) === q);
  if (exactCode.length === 1) return { kind: 'match', profile: exactCode[0] };
  const exactTitle = profiles.filter((p) => normalize(p.game_title) === q);
  if (exactTitle.length === 1) return { kind: 'match', profile: exactTitle[0] };

  const words = q.split(' ').filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  const scored = profiles
    .map((p) => {
      const hay = normalize(`${p.game_title} ${p.game_code}`);
      const hayWords = new Set(hay.split(' '));
      let score = 0;
      if (hay.includes(q)) score += 3;
      for (const w of words) {
        if (hayWords.has(w)) score += 2;
        else if (hay.includes(w)) score += 1;
      }
      return { p, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return { kind: 'none', available: profiles };
  const top = scored.filter((s) => s.score === scored[0].score);
  return top.length === 1
    ? { kind: 'match', profile: top[0].p }
    : { kind: 'ambiguous', candidates: top.map((s) => s.p) };
}

const STOP_WORDS = new Set(['the', 'game', 'play', 'playing', 'version', 'gba', 'of']);

export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// ---------- Message guards ----------

const BUTTON_TOKENS = new Set([
  'a', 'b', 'l', 'r', 'start', 'select', 'up', 'down', 'left', 'right',
  'press', 'hold', 'tap', 'then', 'x', 'times', 'ms', 'frames', 'and',
]);

/**
 * True when a message is just a controller sequence ("A A B UP LEFT", JSON
 * action dicts). Lyla gives strategy; it never drives the controller.
 */
export function looksLikeRawControllerInput(message: string): boolean {
  const text = message.trim();
  if (!text) return false;
  if (/["']?buttons["']?\s*:/.test(text) || /\bhold_ms\b|\bpost_delay_ms\b/.test(text)) return true;
  if (/^\s*[[{]/.test(text)) return true;
  const tokens = text
    .toLowerCase()
    .replace(/[,;+>\-|]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.replace(/^\d+x?$/, 'x'));
  if (tokens.length < 2) return false;
  const buttonish = tokens.filter((t) => BUTTON_TOKENS.has(t)).length;
  return buttonish / tokens.length >= 0.85;
}

/** Normalized form used to spot repeated hints. */
export function messageFingerprint(message: string): string {
  return normalize(message).split(' ').filter((w) => w.length > 2).sort().join(' ');
}

/** Word-set similarity in [0, 1]. */
export function messageSimilarity(a: string, b: string): number {
  const wa = new Set(messageFingerprint(a).split(' ').filter(Boolean));
  const wb = new Set(messageFingerprint(b).split(' ').filter(Boolean));
  if (!wa.size && !wb.size) return 1;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / (wa.size + wb.size - shared);
}

// ---------- Sliding-window limiter ----------

export class SlidingWindowLimiter {
  private stamps: number[] = [];
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  setLimit(limit: number): void {
    this.limit = limit;
  }

  count(now = Date.now()): number {
    this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
    return this.stamps.length;
  }

  canTake(now = Date.now()): boolean {
    return this.count(now) < this.limit;
  }

  take(now = Date.now()): boolean {
    if (!this.canTake(now)) return false;
    this.stamps.push(now);
    return true;
  }
}

// ---------- Gameplay analysis ----------

export interface LoopFinding {
  kind: 'repeated_actions' | 'repeated_instruction' | 'loop_warning' | 'errors' | 'no_progress';
  detail: string;
  /** Event ids the finding was drawn from. */
  eventIds: number[];
}

export interface RunDigest {
  turns: number;
  lastObjective: string | null;
  lastStrategy: string | null;
  lastObservation: string | null;
  lastOutcome: string | null;
  recentActions: string[];
  findings: LoopFinding[];
}

/** Compact button label for an action dict such as {buttons: ["A"], hold_ms: 80}. */
export function describeActions(actions: unknown): string {
  if (!Array.isArray(actions) || !actions.length) return '';
  return actions
    .map((action) => {
      if (action && typeof action === 'object' && 'buttons' in action) {
        const buttons = (action as { buttons?: unknown }).buttons;
        if (Array.isArray(buttons)) return buttons.map(String).join('+');
      }
      return typeof action === 'string' ? action : '?';
    })
    .join(', ');
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Text from an event field that may be a string, a list, or an object. In
 * Emulator AI's team mode a turn's observation is an object
 * ({scene, game_state, visible_text: [...], progress, ...}); visible_text holds
 * the words on screen, such as a menu's title.
 */
export function textOf(value: unknown): string | null {
  if (typeof value === 'string') return str(value);
  if (Array.isArray(value)) {
    const parts = value.map(textOf).filter((v): v is string => Boolean(v));
    return parts.length ? parts.join(' | ') : null;
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const parts = [
      textOf(o.visible_text) ? `On screen: ${textOf(o.visible_text)}` : null,
      textOf(o.scene),
      textOf(o.progress),
    ].filter((v): v is string => Boolean(v));
    return parts.length ? parts.join(' ') : null;
  }
  return null;
}

/**
 * Read recent decision events and look for loops: the same buttons again and
 * again, the same instruction, Emulator AI's own loop warnings, or errors.
 */
export function digestEvents(events: EmulatorEvent[], options: { repeatThreshold?: number } = {}): RunDigest {
  const threshold = options.repeatThreshold ?? 4;
  const turns = events.filter((e) => e.type === 'team.turn' || e.type === 'agent.decision');
  const digest: RunDigest = {
    turns: turns.length,
    lastObjective: null,
    lastStrategy: null,
    lastObservation: null,
    lastOutcome: null,
    recentActions: [],
    findings: [],
  };

  for (const turn of turns) {
    digest.lastObjective = str(turn.data.objective) ?? digest.lastObjective;
    digest.lastStrategy = str(turn.data.strategy) ?? str(turn.data.reasoning) ?? digest.lastStrategy;
    digest.lastObservation = textOf(turn.data.observation) ?? digest.lastObservation;
    // evaluation carries the evidence ("moved to the next menu"); outcome is often just "success".
    digest.lastOutcome = str(turn.data.evaluation) ?? str(turn.data.outcome) ?? digest.lastOutcome;
  }

  const actionRuns = turns.map((t) => ({
    id: t.id,
    actions: describeActions(t.data.executed_actions ?? t.data.actions),
    instruction: str(t.data.instruction),
  }));
  digest.recentActions = actionRuns.map((a) => a.actions).filter(Boolean).slice(-8);

  const tailRepeat = <K extends 'actions' | 'instruction'>(key: K) => {
    const items = actionRuns.filter((a) => a[key]);
    if (!items.length) return null;
    const last = items[items.length - 1];
    let n = 0;
    const ids: number[] = [];
    for (let i = items.length - 1; i >= 0 && items[i][key] === last[key]; i--) {
      n++;
      ids.push(items[i].id);
    }
    return n >= threshold ? { value: last[key] as string, n, ids } : null;
  };

  const actionRepeat = tailRepeat('actions');
  if (actionRepeat) {
    digest.findings.push({
      kind: 'repeated_actions',
      detail: `The same input (${actionRepeat.value}) was used ${actionRepeat.n} turns in a row.`,
      eventIds: actionRepeat.ids,
    });
  }
  const instructionRepeat = tailRepeat('instruction');
  if (instructionRepeat) {
    digest.findings.push({
      kind: 'repeated_instruction',
      detail: `The team repeated the instruction "${truncate(instructionRepeat.value, 80)}" ${instructionRepeat.n} times.`,
      eventIds: instructionRepeat.ids,
    });
  }

  const warnings = events.filter(
    (e) => e.type === 'agent.loop_warning' || (e.data.possible_stuck === true && e.type !== 'team.turn'),
  );
  if (warnings.length) {
    const last = warnings[warnings.length - 1];
    digest.findings.push({
      kind: 'loop_warning',
      detail: `Emulator AI flagged a possible loop: ${truncate(last.message, 160)}`,
      eventIds: warnings.map((w) => w.id),
    });
  }

  const errors = events.filter((e) => e.type === 'error' || e.level === 'ERROR');
  if (errors.length >= 2) {
    digest.findings.push({
      kind: 'errors',
      detail: `${errors.length} errors recently; latest: ${truncate(errors[errors.length - 1].message, 160)}`,
      eventIds: errors.map((e) => e.id),
    });
  }

  const outcomes = turns.slice(-threshold).map((t) => str(t.data.outcome) ?? str(t.data.evaluation) ?? '');
  if (
    outcomes.length >= threshold &&
    outcomes.every((o) => /\b(no change|unchanged|nothing happened|no progress|same screen|failed)\b/i.test(o))
  ) {
    digest.findings.push({
      kind: 'no_progress',
      detail: `The last ${outcomes.length} turns reported no visible progress.`,
      eventIds: turns.slice(-threshold).map((t) => t.id),
    });
  }

  return digest;
}

/** A plain hint for a finding, used when no model is allowed or available. */
export function heuristicHint(finding: LoopFinding, digest: RunDigest): string {
  const objective = digest.lastObjective ? ` Current objective: ${truncate(digest.lastObjective, 120)}.` : '';
  switch (finding.kind) {
    case 'repeated_actions':
      return `Lyla (supervisor): ${finding.detail} It does not seem to be working. Re-check the screen and try a different approach, such as opening the menu, moving in another direction, or backing out of the current dialog.${objective}`;
    case 'repeated_instruction':
      return `Lyla (supervisor): ${finding.detail} Consider re-planning the objective rather than repeating the same step.${objective}`;
    case 'no_progress':
      return `Lyla (supervisor): ${finding.detail} Look for what changed on screen, and try a different route or interaction.${objective}`;
    case 'errors':
      return `Lyla (supervisor): Several errors occurred. Slow down, re-observe the screen, and confirm the current state before acting.${objective}`;
    case 'loop_warning':
    default:
      return `Lyla (supervisor): You may be stuck in a loop. Step back, describe what is on screen, and choose a different action than the last few turns.${objective}`;
  }
}

export function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
