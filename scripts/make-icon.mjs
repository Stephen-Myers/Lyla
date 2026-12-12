// Draws LYLA's app icon (the holo orb) as a 256×256 PNG: node scripts/make-icon.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 256;
const C = S / 2;
const px = new Float64Array(S * S * 4); // straight RGBA, 0–1

const clamp = (v) => Math.max(0, Math.min(1, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** Paint `rgb` (0–255) over pixel i with coverage a. */
function over(i, rgb, a) {
  if (a <= 0) return;
  const da = px[i + 3];
  const oa = a + da * (1 - a);
  for (let k = 0; k < 3; k++) px[i + k] = (rgb[k] / 255 * a + px[i + k] * da * (1 - a)) / oa;
  px[i + 3] = oa;
}

const navy = [10, 18, 32];
const cyan = [77, 230, 255];
const teal = [26, 215, 181];
const white = [255, 255, 255];
const ink = [4, 16, 24];

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const dx = x + 0.5 - C;
    const dy = y + 0.5 - C;
    const d = Math.hypot(dx, dy);
    over(i, navy, clamp(122.5 - d)); // backdrop disc
    over(i, cyan, clamp(1 - Math.abs(d - 92) / 22) ** 3 * 0.35); // soft glow
    over(i, cyan, clamp(2.5 - Math.abs(d - 104)) * 0.85); // ring
    // Core: bright highlight upper-left fading through cyan to teal at the rim.
    const t = clamp(d / 74);
    const hl = clamp(1 - Math.hypot(dx + 24, dy + 28) / 34);
    over(i, mix(mix(cyan, teal, t * t), white, hl * 0.85), clamp(74.5 - d));
    for (const ex of [-26, 26]) over(i, ink, clamp(9.5 - Math.hypot(dx - ex, dy + 6))); // eyes
    const mx = Math.max(Math.abs(dx) - 13, 0); // mouth: a short rounded bar
    over(i, ink, clamp(3.5 - Math.hypot(mx, dy - 24)));
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0; // filter: none
  for (let x = 0; x < S * 4; x++) raw[y * (S * 4 + 1) + 1 + x] = Math.round(px[y * S * 4 + x] * 255);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA

mkdirSync('build', { recursive: true });
writeFileSync(
  'build/icon.png',
  Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]),
);
console.log('Wrote build/icon.png');
