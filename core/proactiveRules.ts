/** Pure rules for LYLA speaking up on her own: triggers, the gate, the budget and learning. */

export type ProactiveKind = 'app_switch' | 'long_stretch' | 'error_title' | 'back' | 'time_of_day' | 'musing' | 'background_media';

export interface ProactiveTrigger {
  kind: ProactiveKind;
  /** Cooldown key. Musings get theirs from the engine once a memory is picked. */
  topic: string;
  app: string | null;
  title: string | null;
  /** Plain words for the local model, e.g. "in code for 45 min". */
  detail: string;
  /** Whether a glance at the screen helps decide. */
  glance: boolean;
  /** What a background remark is about, checked against the vision exclusion list. */
  about?: { app: string; title: string };
}

/** Something playing on the PC, from Windows' now-playing sessions. */
export interface NowPlaying {
  /** Process name, e.g. firefox or spotify. */
  app: string;
  title: string;
  artist: string;
  /** The player's window title, only when the session gave no title. */
  window: string | null;
  /** The player is the window in front, showing it. */
  inFocus: boolean;
}

/** A media session's app id as a process name. */
export function mediaAppName(id: string): string {
  const name = (id.split('!').pop() ?? id).replace(/\.exe$/i, '');
  // shortcut: Firefox's id is a hash of its install folder; map it properly if another app ever uses 16 hex digits.
  if (/^[0-9a-f]{16}$/i.test(name)) return 'firefox';
  if (/msedge/i.test(name)) return 'msedge';
  if (/chrome/i.test(name)) return 'chrome';
  return name.toLowerCase();
}

/** What is playing now, and whether it's out of sight. */
export function nowPlaying(
  sessions: Array<{ app: string; playing: boolean; title: string; artist: string }>,
  windows: Array<{ process: string; title: string }> | null,
  foreground: ActivitySample['foreground'],
): NowPlaying[] {
  return sessions
    .filter((s) => s.playing)
    .map((s) => {
      const app = mediaAppName(s.app);
      const title = s.title.trim();
      const front = foreground?.processName.toLowerCase() === app;
      // A browser in front on another tab is not showing what plays.
      const inFocus = front && (!title || foreground!.title.toLowerCase().includes(title.toLowerCase()));
      const window = title ? null : (windows?.find((w) => w.process.toLowerCase() === app)?.title ?? null);
      return { app, title, artist: s.artist.trim(), window, inFocus };
    });
}

/** One line for her chat context, so she can answer "what am I watching?". */
export function mediaContext(media: NowPlaying[]): string {
  if (!media.length) return '';
  const items = media.map((m) => `${describeMedia(m)} in ${m.app}${m.inFocus ? '' : ' (in the background)'}`);
  return `Playing on the PC right now (from Windows' now-playing info; the episode or scene is not known): ${items.join('; ')}.`;
}

function describeMedia(m: NowPlaying): string {
  if (m.title) return `"${m.title}"${m.artist ? ` by ${m.artist}` : ''}`;
  return m.window ? `something in the window "${m.window}"` : 'something';
}

export interface ActivitySample {
  now: number;
  foreground: { processName: string; title: string; processId: number | null } | null;
  /** Time since the last keyboard or mouse input. */
  idleMs: number;
  /** The PC is locked or asleep. */
  locked: boolean;
  /** LYLA's own process: her windows never count as an app. */
  ownPid: number;
  /** What is playing, when known. */
  media?: NowPlaying[];
}

const MIN = 60_000;
export const SWITCH_SETTLE_MS = 2 * MIN;
export const LONG_STRETCH_MS = 45 * MIN;
/** A pause longer than this makes a show or song count as new again. */
export const MEDIA_GAP_MS = 5 * MIN;
export const AWAY_MS = 10 * MIN;
export const MIN_GAP_MS = 10 * MIN;
export const CHAT_HOLD_MS = 5 * MIN;
export const INPUT_LULL_MS = 3_000;
export const TOPIC_COOLDOWN_MS = 3 * 60 * MIN;
export const BRUSH_OFF_COOLDOWN_MS = 24 * 60 * MIN;
export const REPLY_WINDOW_MS = 3 * MIN;
/** The gate's answer when everything passes except a pause in typing: worth waiting for. */
export const LULL_REASON = 'user is typing';
/** Input this recent means someone is at the PC. Longer than the 3 s poll, so no input is missed. */
const PRESENT_MS = 5_000;
const ERROR_TITLE = /\b(error|failed|exception|crash(ed)?|not responding)\b/i;

/** Turns activity samples into at most one trigger each. */
export class ActivityTracker {
  private app: string | null = null;
  private stretchStart = 0;
  /** The current stretch began with a switch from another app (not at startup). */
  private switched = false;
  private switchFired = false;
  private stretchFired = false;
  private lastAt: number | null = null;
  private awayStart: number | null = null;
  /** Minutes away, waiting to be reported as back or time of day. */
  private backAfter: number | null = null;
  private nextMusingAt: number | null = null;
  private seenErrors = new Set<string>();
  /** Background media by app and title: when it started, when last heard, which remarks fired. */
  private media = new Map<string, { m: NowPlaying; since: number; lastSeen: number; fired: 0 | 1 | 2 }>();
  private dayParts = new Set<string>();

  constructor(private readonly random: () => number = Math.random) {}

  observe(s: ActivitySample): ProactiveTrigger | null {
    const { now } = s;
    // No samples for a while: the PC was asleep.
    if (this.lastAt !== null && now - this.lastAt >= AWAY_MS) this.awayStart ??= this.lastAt;
    this.lastAt = now;
    this.nextMusingAt ??= this.musingFrom(now);
    if (s.locked) {
      this.awayStart ??= now;
      return null;
    }
    if (s.idleMs >= AWAY_MS) this.awayStart ??= now - s.idleMs;
    const present = s.idleMs < PRESENT_MS;
    this.trackMedia(s);

    if (present && this.awayStart !== null) {
      const away = now - this.awayStart;
      this.awayStart = null;
      if (away >= AWAY_MS) {
        this.backAfter = Math.round(away / MIN);
        this.stretchStart = now;
        this.stretchFired = false;
        this.nextMusingAt = this.musingFrom(now);
      }
    }

    const fg = s.foreground && s.foreground.processId !== s.ownPid ? s.foreground : null;
    const app = fg ? fg.processName.toLowerCase() : null;
    if (app && app !== this.app) {
      this.switched = this.app !== null;
      this.app = app;
      this.stretchStart = now;
      this.switchFired = false;
      this.stretchFired = false;
    }
    const make = (kind: ProactiveKind, topic: string, detail: string, glance: boolean): ProactiveTrigger => ({
      kind,
      topic,
      app: this.app,
      title: fg?.title ?? null,
      detail,
      glance,
    });

    if (fg && app && ERROR_TITLE.test(fg.title)) {
      const key = `${app}:${fg.title}`;
      if (!this.seenErrors.has(key)) {
        this.seenErrors.add(key);
        return make('error_title', key, `error in the window title: ${fg.title}`, true);
      }
    }

    const part = present ? this.dayPart(now) : null;
    if (part) {
      const back = this.backAfter;
      this.backAfter = null;
      const detail = `first time at the PC this ${part}${back !== null ? `, back after ${back} min away` : ''}`;
      return make('time_of_day', part, detail, false);
    }
    if (this.backAfter !== null) {
      const back = this.backAfter;
      this.backAfter = null;
      return make('back', 'back', `back after ${back} min away`, false);
    }

    if (fg && app && this.awayStart === null) {
      if (this.switched && !this.switchFired && now - this.stretchStart >= SWITCH_SETTLE_MS) {
        this.switchFired = true;
        return make('app_switch', app, `switched to ${app}`, true);
      }
      if (!this.stretchFired && now - this.stretchStart >= LONG_STRETCH_MS) {
        this.stretchFired = true;
        return make('long_stretch', app, `in ${app} for ${Math.round((now - this.stretchStart) / MIN)} min`, true);
      }
    }

    const playing = this.awayStart === null ? this.mediaDue(now) : null;
    if (playing) {
      const { m, key, long, min } = playing;
      const where = this.app ? ` while the user is in ${this.app}` : '';
      return {
        ...make('background_media', `media:${key}:${long ? 'long' : 'new'}`, `${describeMedia(m)} has been playing in ${m.app} in the background for ${min} min${where}`, false),
        about: { app: m.app, title: m.title || m.window || '' },
      };
    }

    if (present && now >= this.nextMusingAt) {
      this.nextMusingAt = this.musingFrom(now);
      return make('musing', '', '', false);
    }
    return null;
  }

  private trackMedia(s: ActivitySample): void {
    for (const [key, e] of this.media) if (s.now - e.lastSeen > MEDIA_GAP_MS) this.media.delete(key);
    for (const m of s.media ?? []) {
      // Only time spent out of sight counts: a show you're watching in front needs no remark.
      if (m.inFocus) continue;
      const key = `${m.app}:${m.title || m.window || ''}`;
      const e = this.media.get(key) ?? { m, since: s.now, lastSeen: s.now, fired: 0 };
      e.m = m;
      e.lastSeen = s.now;
      this.media.set(key, e);
    }
  }

  /** Once when something has played in the background for 2 min, once more at 45 min. */
  private mediaDue(now: number): { m: NowPlaying; key: string; long: boolean; min: number } | null {
    for (const [key, e] of this.media) {
      const { m } = e;
      if (e.lastSeen !== now) continue;
      const age = now - e.since;
      const long = e.fired < 2 && age >= LONG_STRETCH_MS;
      if (long || (e.fired === 0 && age >= SWITCH_SETTLE_MS)) {
        e.fired = long ? 2 : 1;
        return { m, key, long, min: Math.round(age / MIN) };
      }
    }
    return null;
  }

  private musingFrom(now: number): number {
    return now + 20 * MIN + this.random() * 40 * MIN;
  }

  /** "morning" or "evening" the first time it is seen today, else null. */
  private dayPart(now: number): string | null {
    const date = new Date(now);
    const h = date.getHours();
    const part = h >= 5 && h < 11 ? 'morning' : h >= 17 && h < 22 ? 'evening' : null;
    if (!part) return null;
    const key = `${date.toDateString()} ${part}`;
    if (this.dayParts.has(key)) return null;
    this.dayParts.add(key);
    return part;
  }
}

export interface GateInput {
  now: number;
  proactivity: number;
  quiet: boolean;
  busy: boolean;
  lastUserMessageAt: number;
  idleMs: number;
  /** Her remarks, oldest first. */
  remarkTimes: number[];
  topicBlockedUntil: number | undefined;
  weight: number;
  /** A random number in [0, 1). */
  roll: number;
}

/** Why a trigger may not become a remark, or null when it may. The typing lull is checked last. */
export function gateReason(i: GateInput): string | null {
  if (i.proactivity <= 0) return 'proactivity is 0';
  if (i.quiet) return 'quiet mode';
  if (i.busy) return 'busy';
  if (i.now - i.lastUserMessageAt < CHAT_HOLD_MS) return 'chatting';
  const last = i.remarkTimes.at(-1);
  if (last !== undefined && i.now - last < MIN_GAP_MS) return 'too soon after the last remark';
  const lastHour = i.remarkTimes.filter((t) => i.now - t < 60 * MIN).length;
  if (lastHour + 1 > remarksPerHour(i.proactivity)) return 'hourly budget used';
  if (i.topicBlockedUntil !== undefined && i.now < i.topicBlockedUntil) return 'topic cooling down';
  if (i.roll >= i.weight) return 'learned weight';
  if (i.idleMs < INPUT_LULL_MS) return LULL_REASON;
  return null;
}

/** 0 at proactivity 0; a straight line through 1 at 1, 2 at 50 and 6 at 100. */
export function remarksPerHour(p: number): number {
  if (p <= 0) return 0;
  return p <= 50 ? 1 + (p - 1) / 49 : 2 + ((p - 50) * 4) / 50;
}

export type Outcome = 'replied' | 'ignored' | 'brushed_off';

const WEIGHT_STEP: Record<Outcome, number> = { replied: 0.1, ignored: -0.05, brushed_off: -0.3 };

export function adjustWeight(weight: number, outcome: Outcome): number {
  const next = Math.round((weight + WEIGHT_STEP[outcome]) * 100) / 100;
  return Math.min(1, Math.max(0.2, next));
}

/** A short reply that waves her off. Longer replies that happen to say "later" are conversation. */
export function isBrushOff(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length <= 6 && /\b(not now|later|stop|shh+|be quiet|not interested)\b/i.test(text);
}

/** Two thumbnails differ by at most 4 per byte on average. */
export function screensAlike(a?: Uint8Array, b?: Uint8Array): boolean {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length <= 4;
}

/** Something from memory she hasn't raised: an open thread first, then a fact. */
export function pickMusingTopic(
  threads: string[],
  facts: string[],
  raised: ReadonlySet<string>,
): { topic: string; detail: string } | null {
  const thread = threads.find((t) => !raised.has(`thread:${t}`));
  if (thread) return { topic: `thread:${thread}`, detail: `open thread: ${thread}` };
  const fact = facts.find((f) => !raised.has(`fact:${f}`));
  if (fact) return { topic: `fact:${fact}`, detail: `something you know about them: ${fact}` };
  return null;
}
