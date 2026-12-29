import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  encodeMessage,
  encodeSound,
  FrameReader,
  LinkError,
  MAX_JSON,
  MAX_SOUND,
  splitText,
  type FromWatch,
  type ToWatch,
} from '../shared/watchLink';

// The watch's own tests read the same file, so the two sides can't drift apart.
const examples = new Map(
  fs
    .readFileSync(path.join(__dirname, '../watch/tests/fixtures/link.txt'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(' ') as [string, string]),
);
const bytes = (name: string) => new Uint8Array(Buffer.from(examples.get(name)!, 'hex'));

const fromWatch: FromWatch[] = [
  { type: 'hello', version: 1 },
  { type: 'ask', turn: 7, samples: 16000, voice: true },
  { type: 'listen' },
  { type: 'stop' },
  { type: 'answer', id: 'c1', accepted: false },
  { type: 'played', turn: 7, samples: 8000 },
  { type: 'ping' },
];
const toWatch: ToWatch[] = [
  { type: 'welcome', version: 1, missing: 'stt,voice' },
  { type: 'accepted', turn: 7 },
  { type: 'state', turn: 7, state: 'working' },
  { type: 'say', turn: 7, text: '"Café"\n😀 ok', mood: 'happy', samples: 24000 },
  { type: 'confirm', id: 'c1', message: 'Delete C:\\old?', whole: true },
  { type: 'closed', id: 'c1' },
  { type: 'note', turn: 7, text: "I didn't catch that." },
  { type: 'done', turn: 7 },
  { type: 'pong' },
];

/** A frame with any length, kind and body, right or wrong. */
function raw(kind: number, body: Uint8Array | string, length?: number): Uint8Array {
  const content = Buffer.from(body as string);
  const head = Buffer.alloc(5);
  head.writeUInt32LE(length ?? content.length + 1);
  head[4] = kind;
  return new Uint8Array(Buffer.concat([head, content]));
}
const read = (data: Uint8Array) => new FrameReader().push(data);

describe('messages between the watch and the PC', () => {
  it.each(fromWatch)('reads $type', (message) => {
    expect(read(bytes(message.type))).toEqual([{ message }]);
  });

  it.each(toWatch)('writes $type', (message) => {
    expect(Buffer.from(encodeMessage(message)).toString('hex')).toBe(examples.get(message.type));
  });

  it('reads and writes sound', () => {
    const sound = new Uint8Array([1, 0, 0xff, 0x7f]);
    expect(read(bytes('sound'))).toEqual([{ sound }]);
    expect(encodeSound(sound).map((f) => Buffer.from(f).toString('hex'))).toEqual([examples.get('sound')]);
  });

  it('cuts long sound into frames that join up again', () => {
    const sound = Uint8Array.from({ length: MAX_SOUND * 2 + 10 }, (_, i) => i & 0xff);
    const frames = encodeSound(sound);
    expect(frames).toHaveLength(3);
    const reader = new FrameReader();
    const back = frames.flatMap((f) => reader.push(f)).map((f) => ('sound' in f ? f.sound : new Uint8Array()));
    expect(Buffer.concat(back)).toEqual(Buffer.from(sound));
  });

  it('reads frames however the network cuts them up', () => {
    const both = Buffer.concat([bytes('ask'), bytes('ping')]);
    expect(read(new Uint8Array(both))).toHaveLength(2);
    const reader = new FrameReader();
    const one = [...both].flatMap((byte) => reader.push(Uint8Array.of(byte)));
    expect(one).toEqual([{ message: fromWatch[1] }, { message: { type: 'ping' } }]);
  });

  it.each<[string, Uint8Array]>([
    ['an empty frame', raw(1, '', 0)],
    ['an unknown kind', raw(3, 'xx')],
    ['a message that is too long, before it arrives', raw(1, '', MAX_JSON + 2)],
    ['sound that is too long, before it arrives', raw(2, '', MAX_SOUND + 3)],
    ['a huge length, before the kind arrives', new Uint8Array([0xff, 0xff, 0xff, 0x7f])],
    ['half a sample', raw(2, new Uint8Array(3))],
    ['no sound at all', raw(2, '')],
    ['text that is not JSON', raw(1, '{"type":')],
    ['text that is not UTF-8', raw(1, new Uint8Array([0x22, 0xff, 0x22]))],
    ['a list', raw(1, '[]')],
    ['an unknown type', raw(1, '{"type":"say","turn":1}')],
    ['an extra key', raw(1, '{"type":"stop","now":true}')],
    ['a missing key', raw(1, '{"type":"ask","turn":7,"samples":16000}')],
    ['a turn below zero', raw(1, '{"type":"played","turn":-1,"samples":0}')],
    ['a broken turn', raw(1, '{"type":"played","turn":1.5,"samples":0}')],
    ['a turn in quotes', raw(1, '{"type":"played","turn":"1","samples":0}')],
    ['too short a question', raw(1, '{"type":"ask","turn":7,"samples":7999,"voice":true}')],
    ['too long a question', raw(1, '{"type":"ask","turn":7,"samples":960001,"voice":true}')],
  ])('refuses %s', (_name, data) => {
    const reader = new FrameReader();
    expect(() => reader.push(data)).toThrow(LinkError);
    // Nothing after a broken frame can be trusted.
    expect(() => reader.push(bytes('ping'))).toThrow(LinkError);
  });

  it('splits long text at spaces and never inside a character', () => {
    expect(splitText('one two three', 8)).toEqual(['one two', 'three']);
    expect(splitText('short', 300)).toEqual(['short']);
    expect(splitText('', 300)).toEqual([]);
    expect(splitText('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(splitText('ab😀cd', 3)).toEqual(['ab', '😀c', 'd']);
  });
});
