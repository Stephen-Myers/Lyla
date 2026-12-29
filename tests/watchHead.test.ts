import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { writePack, type Body, type Picture } from '../shared/watchHead';

const picture = (x: number, y: number, w: number, h: number, seed: number): Picture => ({
  x,
  y,
  w,
  h,
  pixels: Uint16Array.from({ length: w * h }, (_, i) => (seed * 257 + i * 31) & 0xffff),
});

/** Two bodies: one with every mood and mouth, one with only the neutral lids. */
const tiny: Body[] = [
  {
    base: picture(0, 0, 8, 6, 1),
    eyes: Array.from({ length: 18 }, (_, i) => picture(2, 1, 4, 1, 10 + i)),
    mouths: Array.from({ length: 24 }, (_, i) => picture(3, 4, 2, 1, 40 + i)),
  },
  { base: picture(0, 0, 8, 6, 2), eyes: [0, 1, 2].map((i) => picture(1, 1, 5, 2, 70 + i)), mouths: [] },
];
const SIZE = { w: 8, h: 6 };

function refAt(pack: Buffer, index: number, body: number) {
  // Each body's row: 4 bytes, then its pictures' 16-byte entries.
  let at = 32;
  for (let b = 0; b < body; b++) at += 4 + 16 * (1 + pack[at]! + pack[at + 1]!);
  at += 4 + 16 * index;
  return {
    offset: pack.readUInt32LE(at),
    size: pack.readUInt32LE(at + 4),
    box: [8, 10, 12, 14].map((o) => pack.readUInt16LE(at + o)),
  };
}

describe('writePack', () => {
  const pack = Buffer.from(writePack(SIZE, tiny));

  it('writes the header, and the total again at the end', () => {
    const table = 4 + 16 * 43 + 4 + 16 * 4;
    expect(pack.toString('latin1', 0, 4)).toBe('LYH1');
    expect([4, 6, 8, 10].map((o) => pack.readUInt16LE(o))).toEqual([1, 8, 6, 2]);
    expect(pack.readUInt32LE(12)).toBe(table);
    expect(pack.readUInt32LE(16)).toBe(pack.length);
    expect(pack.readUInt32LE(20)).toBe(zlib.crc32(pack.subarray(32, 32 + table)));
    expect(pack.readUInt32LE(pack.length - 4)).toBe(pack.length);
  });

  it('gives back the same pictures', () => {
    const check = (body: number, index: number, want: Picture) => {
      const ref = refAt(pack, index, body);
      expect(ref.box).toEqual([want.x, want.y, want.w, want.h]);
      const out = zlib.inflateRawSync(pack.subarray(ref.offset, ref.offset + ref.size));
      expect(new Uint16Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length))).toEqual(want.pixels);
    };
    check(0, 0, tiny[0]!.base);
    check(0, 18, tiny[0]!.eyes[17]!);
    check(0, 19, tiny[0]!.mouths[0]!);
    check(1, 3, tiny[1]!.eyes[2]!);
  });

  it('stores identical pictures once', () => {
    const twin = Buffer.from(writePack(SIZE, [tiny[1]!, tiny[1]!]));
    expect(refAt(twin, 0, 0).offset).toBe(refAt(twin, 0, 1).offset);
  });

  it('refuses a pack that does not fit the watch', () => {
    expect(() => writePack(SIZE, tiny, 500)).toThrow('The head needs 0.1 MB; the watch has room for 0.0 MB');
  });

  // The watch's own test reads this file. After a format change: UPDATE_FIXTURES=1 npm test
  it('matches the pack the watch is tested with', () => {
    const file = path.join(__dirname, '../watch/tests/fixtures/tiny.lyh');
    if (process.env.UPDATE_FIXTURES) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, pack);
    }
    expect(fs.readFileSync(file).equals(pack)).toBe(true);
  });
});
