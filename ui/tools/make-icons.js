// Renders the app icons (PNG) for the web manifest without any image library:
// a dark rounded tile with a clock ring, drawn with signed-distance functions and 4x supersampling.
//   node tools/make-icons.js      -> public/icons/icon-192.png, icon-512.png, apple-touch-icon.png
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'public', 'icons');
const BG = [0x1a, 0x1a, 0x19], RING = [0x86, 0xb6, 0xef], HAND = [0xf0, 0xef, 0xec];

// --- minimal PNG writer ---
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// --- geometry (all in unit coordinates, 0..1) ---
const segDist = (px, py, ax, ay, bx, by) => {
  const vx = bx - ax, vy = by - ay, wx = px - ax, wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
};
function shade(x, y, { rounded }) {
  // Rounded-square tile; the whole canvas for maskable use, or rounded corners for "any".
  if (rounded) {
    const r = 0.22, cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
    if (Math.hypot(x - cx, y - cy) > r) return null;
  }
  const d = Math.hypot(x - 0.5, y - 0.5);
  if (Math.abs(d - 0.29) <= 0.035) return RING;                                  // clock ring
  if (segDist(x, y, 0.5, 0.5, 0.5, 0.31) <= 0.032) return HAND;                   // hour hand (up)
  if (segDist(x, y, 0.5, 0.5, 0.63, 0.58) <= 0.032) return HAND;                  // minute hand
  return BG;
}
function render(size, opts) {
  const SS = 4, buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const c = shade((x + (sx + 0.5) / SS) / size, (y + (sy + 0.5) / SS) / size, opts);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const i = (y * size + x) * 4;
    if (a) { buf[i] = r / a; buf[i + 1] = g / a; buf[i + 2] = b / a; buf[i + 3] = (255 * a) / (SS * SS); }
  }
  return png(size, buf);
}

fs.mkdirSync(OUT, { recursive: true });
// Full-bleed tiles: Android masks them itself, and square icons are what desktop and iOS expect.
for (const [name, size, rounded] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['apple-touch-icon.png', 180, false]]) {
  const file = path.join(OUT, name);
  fs.writeFileSync(file, render(size, { rounded }));
  console.log(`${name} ${fs.statSync(file).size} bytes`);
}
