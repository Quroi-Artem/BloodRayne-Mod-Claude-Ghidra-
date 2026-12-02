#!/usr/bin/env node
// Add fine surface detail (stitching, laces, leather grain) to a normal map, derived from the colour texture.
//   node detail_normals.js <colour.png> <normalmap.png> [--strength 0.6] [--umax 1]
// Height = high-passed luminance (dark = recessed). Its gradient becomes a detail normal that is blended into the
// existing normal map (xy added, renormalised). The X/Y sign convention is measured from the existing normal map
// (correlation with the luminance gradient), so detail is not inverted. Original kept as <normalmap>.nodetail.png.
'use strict';
const fs = require('fs'), t = require('./brtool.js');
const a = process.argv.slice(2), opt = (k, d) => { const i = a.indexOf(k); return i < 0 ? d : +a[i + 1]; };
const [colf, nf] = a, STR = opt('--strength', 0.6), UMAX = opt('--umax', 1);
const src = fs.existsSync(nf + '.nodetail.png') ? nf + '.nodetail.png' : nf;
if (src === nf) fs.copyFileSync(nf, nf + '.nodetail.png');
let col = t.pngDecode(fs.readFileSync(colf)); const nm = t.pngDecode(fs.readFileSync(src)), W = nm.w, H = nm.h;
if (col.w !== W || col.h !== H) col = { w: W, h: H, rgba: t.resize(col.rgba, col.w, col.h, W, H) };
const L = new Float32Array(W * H);
for (let i = 0; i < W * H; i++) L[i] = (0.3 * col.rgba[i * 4] + 0.59 * col.rgba[i * 4 + 1] + 0.11 * col.rgba[i * 4 + 2]) / 255;
// high pass: luminance minus a 9x9 box blur (separable)
const box = (src, r) => { const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) { let s = 0; for (let x = -r; x <= r; x++) s += src[y * W + Math.min(W - 1, Math.max(0, x))]; for (let x = 0; x < W; x++) { tmp[y * W + x] = s / (2 * r + 1); s += src[y * W + Math.min(W - 1, x + r + 1)] - src[y * W + Math.max(0, x - r)]; } }
  for (let x = 0; x < W; x++) { let s = 0; for (let y = -r; y <= r; y++) s += tmp[Math.min(H - 1, Math.max(0, y)) * W + x]; for (let y = 0; y < H; y++) { out[y * W + x] = s / (2 * r + 1); s += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x]; } }
  return out; };
const bl = box(L, 4), Hh = new Float32Array(W * H); for (let i = 0; i < W * H; i++) Hh[i] = L[i] - bl[i];
// gradients
const gx = new Float32Array(W * H), gy = new Float32Array(W * H);
for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; gx[i] = (Hh[i + 1] - Hh[i - 1]) * 0.5; gy[i] = (Hh[i + W] - Hh[i - W]) * 0.5; }
// sign convention: correlate existing normal xy with the (low-passed) luminance gradient
let cx = 0, cy = 0;
const bg = box(L, 2);
for (let y = 2; y < H - 2; y += 2) for (let x = 2; x < Math.floor(W * UMAX) - 2; x += 2) {
  const i = y * W + x, nx = nm.rgba[i * 4] / 127.5 - 1, ny = nm.rgba[i * 4 + 1] / 127.5 - 1;
  cx += nx * (bg[i + 1] - bg[i - 1]); cy += ny * (bg[i + W] - bg[i - W]);
}
// a surface rising toward +x tilts its normal toward -x: nx ~ -dh/dx  =>  negative correlation means "dark = low"
const sx = cx <= 0 ? -1 : 1, sy = cy <= 0 ? -1 : 1;
console.log(`convention: correlation x ${cx.toFixed(2)} y ${cy.toFixed(2)} -> sign x ${sx} y ${sy}`);
const K = STR * 6; // gradient of the high-passed height is small; scale to a useful tilt
for (let y = 0; y < H; y++) for (let x = 0; x < Math.floor(W * UMAX); x++) {
  const i = y * W + x; let nx = nm.rgba[i * 4] / 127.5 - 1, ny = nm.rgba[i * 4 + 1] / 127.5 - 1, nz = nm.rgba[i * 4 + 2] / 127.5 - 1;
  nx += sx * gx[i] * K; ny += sy * gy[i] * K;
  const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  nm.rgba[i * 4] = Math.round((nx * 0.5 + 0.5) * 255); nm.rgba[i * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255); nm.rgba[i * 4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
}
fs.writeFileSync(nf, t.pngEncode(W, H, nm.rgba));
console.log(`detail added to ${nf} (strength ${STR})`);
