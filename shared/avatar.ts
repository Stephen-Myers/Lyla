import type { AssistantState } from './types';

/** VRM preset expressions LYLA's face can take. */
export type Mood = 'happy' | 'sad' | 'angry' | 'surprised' | 'relaxed';
export type AvatarMode = 'orb' | 'vrm';
/** Body movements she makes on top of breathing and talking. */
export type Gesture = 'wave' | 'nod' | 'shake' | 'shrug' | 'cheer';
export const GESTURES: readonly Gesture[] = ['wave', 'nod', 'shake', 'shrug', 'cheer'];

/**
 * Where the camera looks at her and how big she is in the overlay. Offsets are centimetres (+ right / up);
 * zoom is a percent, 100 = head and shoulders; width and height are the overlay character's pixels.
 */
export interface AvatarFraming {
  offsetX: number;
  offsetY: number;
  zoom: number;
  width: number;
  height: number;
}

export const FRAMING_LIMITS: Record<keyof AvatarFraming, readonly [number, number]> = {
  offsetX: [-50, 50],
  offsetY: [-100, 40],
  zoom: [30, 250],
  width: [120, 600],
  height: [160, 760],
};

/** What the windows need to know to draw her; `modelStamp` is the model file's mtime, null with no file. */
export interface AvatarInfo extends AvatarFraming {
  mode: AvatarMode;
  modelStamp: number | null;
}

/** One spoken clip's mouth movement, sent when it starts playing. `atMs` is how far in playback already was. */
export interface AvatarCue {
  levels: number[];
  frameMs: number;
  atMs: number;
  mood: Mood | null;
  /** A movement for this sentence, like a wave for "Hey!". */
  gesture?: Gesture | null;
}

export const AVATAR_MAX_BYTES = 200 * 1024 * 1024;
export const LEVEL_FRAME_MS = 33;
/** About 100 s of speech at 33 ms a level; one clip is one sentence. */
const MAX_CUE_LEVELS = 3000;

const MOOD_WORDS: Record<Mood, string[]> = {
  happy: ['laughs', 'laughing', 'giggles', 'chuckles', 'excited', 'happy', 'cheerful', 'playful'],
  sad: ['sighs', 'sad', 'crying', 'sorrowful'],
  angry: ['angry', 'annoyed', 'frustrated'],
  surprised: ['gasps', 'surprised', 'shocked', 'amazed'],
  relaxed: ['whispers', 'calm', 'gentle', 'softly'],
};
const TAG_MOODS = new Map<string, Mood>(
  Object.entries(MOOD_WORDS).flatMap(([mood, words]) => words.map((w) => [w, mood as Mood] as const)),
);

/** The face for the first audio tag in the text that has one, e.g. "[laughs softly]" → happy. */
export function moodFromText(text: string): Mood | null {
  for (const [, tag] of text.matchAll(/\[([^\]]{1,40})\]/g)) {
    for (const word of tag!.toLowerCase().split(/[\s,]+/)) {
      const mood = TAG_MOODS.get(word);
      if (mood) return mood;
    }
  }
  return null;
}

const GESTURE_TAGS: Record<string, Gesture> = {
  waves: 'wave',
  waving: 'wave',
  nods: 'nod',
  nodding: 'nod',
  'shakes head': 'shake',
  shrugs: 'shrug',
  shrugging: 'shrug',
  cheers: 'cheer',
  cheering: 'cheer',
};

// Checked against how a sentence starts, so "No problem" or "Hi-fi" don't count.
const GESTURE_WORDS: Array<[RegExp, Gesture]> = [
  [/^(hey|hi|hello|heya|hiya|howdy|good (morning|afternoon|evening)|welcome back)\b(?!-)/i, 'wave'],
  [/^(bye|goodbye|see (you|ya)|good ?night|take care|catch you later)\b/i, 'wave'],
  [/\b(i don'?t know|i'?m not sure|no idea|who knows|hard to say)\b/i, 'shrug'],
  [/^(yay|woo+|hooray|let'?s go+)\b/i, 'cheer'],
  [/^(yes|yeah|yep|yup|sure|of course|absolutely|definitely|exactly|got it|okay|ok)\b/i, 'nod'],
  [/^(no|nope|nah)\b(?![\s,]+(problem|worries|way|prob|need)\b)/i, 'shake'],
];

/** The movement one spoken sentence calls for: a tag such as [nods] first, else how it starts. */
export function gestureFromText(text: string): Gesture | null {
  for (const [, tag] of text.matchAll(/\[([^\]]{1,40})\]/g)) {
    const gesture = GESTURE_TAGS[tag!.toLowerCase().trim()];
    if (gesture) return gesture;
  }
  const words = text.replace(/\[[^\]]*\]/g, ' ').replace(/^[\s"'“‘(*_-]+/, '');
  return GESTURE_WORDS.find(([pattern]) => pattern.test(words))?.[1] ?? null;
}

export function stateMood(state: AssistantState): Mood | null {
  if (state === 'celebrating' || state === 'amused') return 'happy';
  if (state === 'error') return 'sad';
  return null;
}

/** Loudness (RMS) per frame, scaled so the loudest frame is 1. */
export function loudnessLevels(samples: Float32Array, sampleRate: number, frameMs: number): number[] {
  const frame = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const levels: number[] = [];
  for (let start = 0; start < samples.length; start += frame) {
    const end = Math.min(start + frame, samples.length);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i]! * samples[i]!;
    levels.push(Math.sqrt(sum / (end - start)));
  }
  const peak = levels.reduce((a, b) => Math.max(a, b), 0);
  return peak > 0 ? levels.map((l) => l / peak) : levels;
}

export function levelAt(levels: number[], frameMs: number, elapsedMs: number): number {
  if (elapsedMs < 0) return 0;
  return levels[Math.floor(elapsedMs / frameMs)] ?? 0;
}

/** 30 fps while anything is happening, 10 fps idle. */
export function frameIntervalMs(state: AssistantState): number {
  return state === 'idle' ? 100 : 1000 / 30;
}

/** A .vrm is binary glTF: it starts with the ASCII magic "glTF". */
export function isVrmFile(head: Uint8Array): boolean {
  return head.length >= 4 && head[0] === 0x67 && head[1] === 0x6c && head[2] === 0x54 && head[3] === 0x46;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** A framing from a renderer, clamped to the slider ranges; null if it isn't one. */
export function avatarFraming(value: unknown): AvatarFraming | null {
  const v = value as Partial<AvatarFraming> | null;
  if (!v || ![v.offsetX, v.offsetY, v.zoom, v.width, v.height].every(finite)) return null;
  const clamp = (n: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, n));
  return {
    offsetX: clamp(v.offsetX!, FRAMING_LIMITS.offsetX),
    offsetY: clamp(v.offsetY!, FRAMING_LIMITS.offsetY),
    zoom: clamp(v.zoom!, FRAMING_LIMITS.zoom),
    // Whole pixels: they size a window.
    width: Math.round(clamp(v.width!, FRAMING_LIMITS.width)),
    height: Math.round(clamp(v.height!, FRAMING_LIMITS.height)),
  };
}

/** Checks a cue from a renderer before the main process passes it on to other windows. */
export function isAvatarCue(value: unknown): value is AvatarCue {
  const c = value as Partial<AvatarCue> | null;
  return (
    !!c &&
    Array.isArray(c.levels) &&
    c.levels.length <= MAX_CUE_LEVELS &&
    c.levels.every(finite) &&
    finite(c.frameMs) &&
    c.frameMs > 0 &&
    finite(c.atMs) &&
    c.atMs >= 0 &&
    (c.mood === null || (typeof c.mood === 'string' && Object.hasOwn(MOOD_WORDS, c.mood))) &&
    (c.gesture == null || GESTURES.includes(c.gesture))
  );
}
