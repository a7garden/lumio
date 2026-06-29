// Generates a 1024×1024 RGBA PNG (violet→magenta gradient + aperture mark)
// used as the source for `tauri icon`. Pure Node: zlib for IDAT, manual CRC32.
// Run: `bun scripts/gen-icon.mjs && bunx tauri icon src-tauri/icons/source.png`

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const W = 1024;
const H = 1024;
const rgba = new Uint8Array(W * H * 4);

// sRGB approximation of oklch(0.55 0.22 285) → oklch(0.6 0.2 325).
const c0 = [86, 70, 224];
const c1 = [206, 76, 196];

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const t = (x + y) / (2 * (W - 1));
    const i = (y * W + x) * 4;
    rgba[i] = Math.round(c0[0] + (c1[0] - c0[0]) * t);
    rgba[i + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * t);
    rgba[i + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * t);
    rgba[i + 3] = 255;
  }
}

// Composite a near-white aperture ring + lens core, plus a film baseline bar.
function blendWhite(x, y, alpha) {
  const i = (y * W + x) * 4;
  rgba[i] = Math.round(rgba[i] + (255 - rgba[i]) * alpha);
  rgba[i + 1] = Math.round(rgba[i + 1] + (255 - rgba[i + 1]) * alpha);
  rgba[i + 2] = Math.round(rgba[i + 2] + (255 - rgba[i + 2]) * alpha);
}

const cx = W / 2;
const cy = H / 2 - 30;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dx = x - cx;
    const dy = y - cy;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 240 && d < 300) blendWhite(x, y, 0.95);
    else if (d < 70) blendWhite(x, y, 0.98);
  }
}
for (let y = 760; y < 800; y++) {
  for (let x = 360; x < 664; x++) blendWhite(x, y, 0.85);
}

// Raw scanlines: one filter byte (0) per row, followed by RGBA pixels.
const raw = Buffer.alloc((W * 4 + 1) * H);
let o = 0;
for (let y = 0; y < H; y++) {
  raw[o++] = 0;
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    raw[o++] = rgba[i];
    raw[o++] = rgba[i + 1];
    raw[o++] = rgba[i + 2];
    raw[o++] = rgba[i + 3];
  }
}

const compressed = deflateSync(raw);

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // color type RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  sig,
  chunk("IHDR", ihdr),
  chunk("IDAT", compressed),
  chunk("IEND", Buffer.alloc(0)),
]);

const outDir = join(process.cwd(), "src-tauri", "icons");
mkdirSync(outDir, { recursive: true });
const out = join(outDir, "source.png");
writeFileSync(out, png);
console.log(`wrote ${out} (${png.length} bytes)`);
