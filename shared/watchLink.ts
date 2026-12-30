/**
 * What the watch and the PC say to each other. The watch's half is watch/lyla_watch/src/core/link_message;
 * both are tested against watch/tests/fixtures/link.txt.
 *
 * A frame is the length of what follows (4 bytes, little-endian), a kind (1 byte), and a body: one flat JSON
 * object, or 16 kHz 16-bit mono sound.
 */
import { z } from 'zod';

export const LINK_PORT = 47820;
export const LINK_VERSION = 1;
export const LINK_RATE = 16000;
export const MAX_JSON = 2048;
export const MAX_SOUND = 4096;
/** The longest text the watch shows at once. */
export const MAX_TEXT = 300;
/** Half a second to a minute. */
export const QUESTION_SAMPLES = [8000, 960000] as const;

const KIND_JSON = 1;
const KIND_SOUND = 2;

const count = z.number().int().min(0).max(0x7fffffff);
const fromWatch = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), version: count }).strict(),
  z
    .object({
      type: z.literal('ask'),
      turn: count,
      samples: count.min(QUESTION_SAMPLES[0]).max(QUESTION_SAMPLES[1]),
      voice: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal('listen') }).strict(),
  z.object({ type: z.literal('stop') }).strict(),
  z.object({ type: z.literal('answer'), id: z.string().max(40), accepted: z.boolean() }).strict(),
  z.object({ type: z.literal('played'), turn: count, samples: count }).strict(),
  z.object({ type: z.literal('ping') }).strict(),
]);
export type FromWatch = z.infer<typeof fromWatch>;

export type ToWatch =
  | { type: 'welcome'; version: number; missing: '' | 'stt' | 'voice' | 'stt,voice' }
  | { type: 'accepted'; turn: number }
  | { type: 'state'; turn: number; state: 'thinking' | 'working' | 'speaking' }
  | { type: 'say'; turn: number; text: string; mood: string; samples: number }
  | { type: 'confirm'; id: string; message: string; whole: boolean }
  | { type: 'closed'; id: string }
  | { type: 'note'; turn: number; text: string }
  | { type: 'done'; turn: number }
  | { type: 'pong' };

export type Frame = { message: FromWatch } | { sound: Uint8Array };

/** The other side sent something that isn't ours. Never holds what it sent. */
export class LinkError extends Error {}

function frame(kind: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 5);
  new DataView(out.buffer).setUint32(0, body.length + 1, true);
  out[4] = kind;
  out.set(body, 5);
  return out;
}

export function encodeMessage(message: ToWatch): Uint8Array {
  return frame(KIND_JSON, new TextEncoder().encode(JSON.stringify(message)));
}

export function encodeSound(pcm: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = [];
  for (let at = 0; at < pcm.length; at += MAX_SOUND) frames.push(frame(KIND_SOUND, pcm.subarray(at, at + MAX_SOUND)));
  return frames;
}

/** Puts frames back together. After it throws once, the connection can only be closed. */
export class FrameReader {
  private held: Uint8Array = new Uint8Array(0);
  private broken = false;

  push(bytes: Uint8Array): Frame[] {
    if (this.broken) throw new LinkError('The connection is already broken');
    try {
      return this.read(bytes);
    } catch (error) {
      this.broken = true;
      this.held = new Uint8Array(0);
      throw error;
    }
  }

  private read(bytes: Uint8Array): Frame[] {
    // Not a Buffer, whose slice() would share memory instead of copying.
    let data = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    if (this.held.length) {
      data = new Uint8Array(this.held.length + bytes.length);
      data.set(this.held);
      data.set(bytes, this.held.length);
    }
    const frames: Frame[] = [];
    let at = 0;
    while (data.length - at >= 4) {
      const length = new DataView(data.buffer, data.byteOffset + at, 4).getUint32(0, true);
      if (length === 0 || length > MAX_SOUND + 1) throw new LinkError('Wrong frame length');
      if (data.length - at < 5) break;
      const kind = data[at + 4];
      if (kind !== KIND_JSON && kind !== KIND_SOUND) throw new LinkError('Unknown kind of frame');
      if (kind === KIND_JSON && length > MAX_JSON + 1) throw new LinkError('Message too long');
      if (kind === KIND_SOUND && (length === 1 || length % 2 === 0)) throw new LinkError('Wrong sound length');
      if (data.length - at < length + 4) break;
      const body = data.slice(at + 5, at + 4 + length);
      frames.push(kind === KIND_SOUND ? { sound: body } : { message: parseMessage(body) });
      at += length + 4;
    }
    this.held = data.slice(at);
    return frames;
  }
}

function parseMessage(body: Uint8Array): FromWatch {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw new LinkError('Unreadable message');
  }
  const parsed = fromWatch.safeParse(value);
  if (!parsed.success) throw new LinkError('Unknown message');
  return parsed.data;
}

/** Cuts at spaces where it can, and never through the middle of a character. */
export function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let end = rest.lastIndexOf(' ', max);
    if (end <= 0) {
      end = max;
      const last = rest.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--;
    }
    parts.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
