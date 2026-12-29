import zlib from 'node:zlib';

/** Part of the watch's 410 x 502 screen, in 16-bit colour (RGB565). */
export interface Picture {
  x: number;
  y: number;
  w: number;
  h: number;
  pixels: Uint16Array;
}

/** One head position. Eyes are ordered mood * 3 + lid, mouths mood * 4 + shape. */
export interface Body {
  base: Picture;
  eyes: Picture[];
  mouths: Picture[];
}

/** The watch's `head` flash area, less its last 4 KB, which the `flashcheck` command writes. */
export const MAX_PACK_BYTES = 0x15ef000;

const VERSION = 1;
const HEADER_BYTES = 32;
const REF_BYTES = 16;

/** The image pack the watch plays. `head_pack.h` in the watch program reads it; keep the two in step. */
export function writePack(size: { w: number; h: number }, bodies: Body[], maxBytes = MAX_PACK_BYTES): Uint8Array {
  const tableBytes = bodies.reduce((n, b) => n + 4 + REF_BYTES * (1 + b.eyes.length + b.mouths.length), 0);
  const table = Buffer.alloc(tableBytes);
  const stored = new Map<string, { offset: number; size: number }>();
  const chunks: Buffer[] = [];
  let end = HEADER_BYTES + tableBytes;
  let at = 0;
  for (const body of bodies) {
    table.writeUInt8(body.eyes.length, at);
    table.writeUInt8(body.mouths.length, at + 1);
    at += 4;
    for (const p of [body.base, ...body.eyes, ...body.mouths]) {
      if (p.pixels.length !== p.w * p.h) throw new Error(`A picture has ${p.pixels.length} pixels, not ${p.w} x ${p.h}`);
      const data = zlib.deflateRawSync(new Uint8Array(p.pixels.buffer, p.pixels.byteOffset, p.pixels.byteLength), {
        level: 9,
      });
      const key = data.toString('latin1');
      let place = stored.get(key);
      if (!place) {
        place = { offset: end, size: data.length };
        stored.set(key, place);
        chunks.push(data);
        end += data.length;
      }
      table.writeUInt32LE(place.offset, at);
      table.writeUInt32LE(place.size, at + 4);
      [p.x, p.y, p.w, p.h].forEach((v, i) => table.writeUInt16LE(v, at + 8 + i * 2));
      at += REF_BYTES;
    }
  }
  const total = end + 4;
  if (total > maxBytes) {
    const need = Math.max(0.1, Math.ceil(total / 1e5) / 10).toFixed(1);
    throw new Error(`The head needs ${need} MB; the watch has room for ${(Math.floor(maxBytes / 1e5) / 10).toFixed(1)} MB`);
  }
  const header = Buffer.alloc(HEADER_BYTES);
  header.write('LYH1', 'latin1');
  [VERSION, size.w, size.h, bodies.length].forEach((v, i) => header.writeUInt16LE(v, 4 + i * 2));
  [tableBytes, total, zlib.crc32(table)].forEach((v, i) => header.writeUInt32LE(v, 12 + i * 4));
  // The total comes last too, so a copy that was cut short is recognised.
  const tail = Buffer.alloc(4);
  tail.writeUInt32LE(total);
  return new Uint8Array(Buffer.concat([header, table, ...chunks, tail]));
}
