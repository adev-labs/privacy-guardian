// Renders the toolbar and store icons (icons/*.png) from the shield outline
// used in the UI. No image tooling needed: a small rasterizer with 8x8
// supersampling writes RGBA PNGs through node:zlib.
import { writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const outDir = fileURLToPath(new URL('../icons/', import.meta.url));
const SIZES = [16, 32, 48, 128];
const SAMPLES = 8;

// Same geometry as the inline SVG logo (viewBox 0 0 128 128).
const SHIELD = [
  ['M', 64, 8], ['C', 82, 18, 100, 22, 112, 22], ['L', 112, 58], ['C', 112, 88, 92, 108, 64, 120],
  ['C', 36, 108, 16, 88, 16, 58], ['L', 16, 22], ['C', 28, 22, 46, 18, 64, 8],
];
const CHECK = [[42, 64], [58, 80], [88, 48]];
const CHECK_WIDTH = 13;

const THEMES = {
  on: { top: [22, 196, 133], bottom: [5, 128, 86] },
  off: { top: [160, 168, 178], bottom: [112, 120, 132] },
};

function flatten(path) {
  const points = [];
  let x = 0;
  let y = 0;
  for (const [cmd, ...a] of path) {
    if (cmd === 'M' || cmd === 'L') {
      [x, y] = a;
      points.push([x, y]);
    } else if (cmd === 'C') {
      const [x1, y1, x2, y2, x3, y3] = a;
      for (let i = 1; i <= 24; i++) {
        const t = i / 24;
        const u = 1 - t;
        points.push([
          u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
          u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
        ]);
      }
      [x, y] = [x3, y3];
    }
  }
  return points;
}

const polygon = flatten(SHIELD);

function insidePolygon(px, py) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distanceToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function onCheck(px, py) {
  for (let i = 0; i < CHECK.length - 1; i++) {
    if (distanceToSegment(px, py, CHECK[i], CHECK[i + 1]) <= CHECK_WIDTH / 2) return true;
  }
  return false;
}

function render(size, theme) {
  const pixels = Buffer.alloc(size * size * 4);
  const scale = 128 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let shield = 0;
      let check = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const px = (x + (sx + 0.5) / SAMPLES) * scale;
          const py = (y + (sy + 0.5) / SAMPLES) * scale;
          if (insidePolygon(px, py)) {
            shield++;
            if (onCheck(px, py)) check++;
          }
        }
      }
      const total = SAMPLES * SAMPLES;
      const alpha = shield / total;
      if (alpha === 0) continue;
      const t = Math.min(1, Math.max(0, ((y + 0.5) * scale - 8) / 112));
      const base = theme.top.map((c, i) => c + (theme.bottom[i] - c) * t);
      const white = check / shield;
      const color = base.map((c) => Math.round(c + (255 - c) * white));
      const o = (y * size + x) * 4;
      pixels[o] = color[0];
      pixels[o + 1] = color[1];
      pixels[o + 2] = color[2];
      pixels[o + 3] = Math.round(alpha * 255);
    }
  }
  return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const [name, theme] of Object.entries(THEMES)) {
  for (const size of SIZES) {
    const file = name === 'on' ? `icon-${size}.png` : `icon-off-${size}.png`;
    await writeFile(`${outDir}${file}`, encodePng(size, render(size, theme)));
  }
}
console.log(`Wrote ${SIZES.length * Object.keys(THEMES).length} icons to icons/`);
