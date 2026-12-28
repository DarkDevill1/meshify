#!/usr/bin/env node
/**
 * Writes the sample photos: a toy, a mug and a shaded apple. The PNG encoder
 * here is the smallest correct one: 8 bit RGBA, no filtering, one IDAT chunk.
 *
 *   node samples/make-samples.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { makeToyImage, makeMugImage, makeImage, setPixel, fillRect } from '../test/fixtures.mjs';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(image) {
  const { width, height, data } = image;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width * 4; x += 1) {
      raw[y * (width * 4 + 1) + 1 + x] = data[y * width * 4 + x];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function makeApple(size = 240) {
  const image = makeImage(size, size, [246, 245, 241]);
  const cx = size * 0.5;
  const cy = size * 0.54;
  const rx = size * 0.31;
  const ry = size * 0.33;
  const light = [-0.5, -0.62, 0.6];
  const lightLength = Math.hypot(...light);
  const lx = light[0] / lightLength;
  const ly = light[1] / lightLength;
  const lz = light[2] / lightLength;

  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y += 1) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x += 1) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const r2 = nx * nx + ny * ny;
      if (r2 > 1) continue;
      const nz = Math.sqrt(Math.max(0, 1 - r2));
      const diffuse = Math.max(0, nx * lx + ny * ly + nz * lz);
      const shade = 0.34 + 0.92 * diffuse;
      const rim = Math.pow(1 - nz, 2) * 0.25;
      setPixel(image, x, y, [
        Math.min(255, 196 * shade + 40 * rim),
        Math.min(255, 42 * shade + 26 * rim),
        Math.min(255, 48 * shade + 22 * rim)
      ]);
    }
  }

  // stem
  fillRect(image, Math.round(cx) - 3, Math.round(cy - ry) - 16, Math.round(cx) + 3, Math.round(cy - ry) + 6, [92, 62, 34]);
  // leaf
  for (let i = 0; i < 26; i += 1) {
    const t = i / 26;
    const lx2 = Math.round(cx + 6 + t * 34);
    const ly2 = Math.round(cy - ry - 10 - Math.sin(t * Math.PI) * 12);
    fillRect(image, lx2, ly2 - 2, lx2 + 3, ly2 + 2, [66, 132, 62]);
  }
  return image;
}

const out = path.resolve(path.dirname(new URL(import.meta.url).pathname), '.');

const samples = {
  'toy.png': makeToyImage(220),
  'mug.png': makeMugImage(180),
  'apple.png': makeApple(240)
};

for (const [name, image] of Object.entries(samples)) {
  const png = encodePng(image);
  fs.writeFileSync(path.join(out, name), png);
  process.stdout.write('Wrote samples/' + name + ' (' + png.length + ' bytes, ' + image.width + 'x' + image.height + ')\n');
}
