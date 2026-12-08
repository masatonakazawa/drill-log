// Run: node tools/make-icons.js  → writes icon-180.png and icon-512.png (blue tile, white stopwatch ring + hand).
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function crc32(buf) {
  let c, crc = ~0;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  const cx = size / 2, cy = size * 0.54, R = size * 0.3, w = size * 0.055;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
      const ring = Math.abs(d - R) < w / 2;
      const hand = Math.abs(dx) < w / 2.4 && dy < 0 && dy > -R * 0.68;
      const hub = d < w * 0.8;
      const crown = Math.abs(dx) < w * 1.1 && y > cy - R - w * 2.6 && y < cy - R - w * 0.4;
      const on = ring || hand || hub || crown;
      const i = y * (size * 3 + 1) + 1 + x * 3;
      raw[i] = on ? 255 : 0x18; raw[i + 1] = on ? 255 : 0x4f; raw[i + 2] = on ? 255 : 0x95;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
for (const s of [180, 512]) fs.writeFileSync(path.join(__dirname, '..', `icon-${s}.png`), png(s));
console.log('icons written');
