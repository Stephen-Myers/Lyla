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

/** Radians, except breath (-1 to 1) and gaze (metres from the camera to where she looks). */
export interface HeadPose {
  yaw: number;
  roll: number;
  breath: number;
  gazeX: number;
  gazeY: number;
}

/** Pictures in each loop: 4 seconds at 15 a second. */
export const LOOP = 60;
/** Pictures between the idle loop and another one, and where in the idle loop they start. */
export const STEPS = 5;
export const ENTRIES = [0, 15, 30, 45];

/** What listening and thinking add to the idle sway, as on the desktop. */
const LISTENING = { roll: 0.08, yaw: 0, gazeX: 0, gazeY: 0 };
const THINKING = { roll: 0, yaw: 0.15, gazeX: 0.5, gazeY: 0.3 };

/** `at` is a place in the loop; `amount` of `lean` is added to the sway every loop shares. */
function poseAt(at: number, lean: typeof LISTENING, amount: number): HeadPose {
  const turn = (at / LOOP) * 2 * Math.PI;
  return {
    yaw: Math.sin(turn) * 0.04 + lean.yaw * amount,
    roll: Math.sin(turn + 1) * 0.02 + lean.roll * amount,
    breath: Math.sin(turn),
    gazeX: lean.gazeX * amount,
    gazeY: lean.gazeY * amount,
  };
}

/** Every head position, in pack order: the idle, listening and thinking loops, then the steps into the last two. */
export function bodyList(): { pose: HeadPose; moods: boolean }[] {
  const loop = (lean: typeof LISTENING, amount: number, moods: boolean) =>
    Array.from({ length: LOOP }, (_, i) => ({ pose: poseAt(i, lean, amount), moods }));
  const steps = (lean: typeof LISTENING) =>
    ENTRIES.flatMap((entry) =>
      Array.from({ length: STEPS }, (_, s) => {
        const p = (s + 1) / (STEPS + 1);
        return { pose: poseAt(entry + p * STEPS, lean, p * p * (3 - 2 * p)), moods: false };
      }),
    );
  return [
    ...loop(LISTENING, 0, true),
    ...loop(LISTENING, 1, false),
    ...loop(THINKING, 1, false),
    ...steps(LISTENING),
    ...steps(THINKING),
  ];
}

/** The smallest part of `now` that holds every difference from `before` in rows `top` to `bottom`. */
export function changedArea(
  before: Uint16Array,
  now: Uint16Array,
  size: { w: number; h: number },
  top: number,
  bottom: number,
): Picture {
  let [x0, x1, y0, y1] = [size.w, -1, bottom, -1];
  for (let y = top; y < bottom; y++) {
    for (let x = 0; x < size.w; x++) {
      if (before[y * size.w + x] === now[y * size.w + x]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = y;
    }
  }
  if (x1 < 0) [x0, x1, y0, y1] = [0, 0, top, top];
  const [w, h] = [x1 - x0 + 1, y1 - y0 + 1];
  const pixels = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) pixels.set(now.subarray((y0 + y) * size.w + x0, (y0 + y) * size.w + x0 + w), y * w);
  return { x: x0, y: y0, w, h, pixels };
}
