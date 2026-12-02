#!/usr/bin/env node
// Textured software preview of a BR1 character (.BFM) in bind pose, with back-face culling like the game.
//   node render_tex.js <MODEL.BFM> <SKELETON.SKB> <texture.png> <out.png> [front|back|side] [size] [--cull]
'use strict';
const fs = require('fs'), bfm = require('./bfm.js'), t = require('./brtool.js');
const [file, skb, texf, out, view = 'front', sizeArg] = process.argv.slice(2), CULL = process.argv.includes('--cull');
const size = +(sizeArg && !sizeArg.startsWith('--') ? sizeArg : 900);
let m; if (/.json$/i.test(file)) m = { chunks: JSON.parse(fs.readFileSync(file, 'utf8')).chunks }; else { m = bfm.readBFM(file); bfm.skin(m, bfm.readSkeleton(skb)); }
const tex = t.pngDecode(fs.readFileSync(texf));
const proj = (p) => view === 'back' ? [-p[0], p[1], -p[2]] : view === 'side' ? [p[2], p[1], -p[0]] : [p[0], p[1], p[2]];
const P = m.chunks.flatMap(c => c.tris.flat().map(i => proj(c.verts[i].p))), mn = [0, 1].map(k => Math.min(...P.map(p => p[k]))), mx = [0, 1].map(k => Math.max(...P.map(p => p[k])));
const sc = size * 0.92 / Math.max(mx[0] - mn[0], mx[1] - mn[1]), img = Buffer.alloc(size * size * 4), zb = new Float32Array(size * size).fill(-1e9);
for (let i = 0; i < size * size; i++) { img[i * 4] = 60; img[i * 4 + 1] = 70; img[i * 4 + 2] = 90; img[i * 4 + 3] = 255; }
let culled = 0, drawn = 0;
for (const c of m.chunks) for (const tr of c.tris) {
  const V = tr.map(i => c.verts[i]);
  const q = V.map(v => { const p = proj(v.p); return [(p[0] - (mn[0] + mx[0]) / 2) * sc + size / 2, size / 2 - (p[1] - (mn[1] + mx[1]) / 2) * sc, p[2]]; });
  const area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]);
  if (!area) continue;
  // camera looks along +z toward the model (z = depth, larger = closer); game draws one winding only
  if (CULL && area > 0) { culled++; continue; }
  drawn++;
  const nn = V.map(v => proj(v.normal)).reduce((a, x) => a.map((y, k) => y + x[k]), [0, 0, 0]), nl = Math.hypot(...nn) || 1;
  const sh = 0.35 + 0.65 * Math.max(0, (nn[0] * 0.3 + nn[1] * 0.4 - nn[2] * 0.85) / nl);
  for (let y = Math.max(0, Math.floor(Math.min(q[0][1], q[1][1], q[2][1]))); y <= Math.min(size - 1, Math.ceil(Math.max(q[0][1], q[1][1], q[2][1]))); y++)
    for (let x = Math.max(0, Math.floor(Math.min(q[0][0], q[1][0], q[2][0]))); x <= Math.min(size - 1, Math.ceil(Math.max(q[0][0], q[1][0], q[2][0]))); x++) {
      const w0 = ((q[1][0] - x) * (q[2][1] - y) - (q[1][1] - y) * (q[2][0] - x)) / area, w1 = ((q[2][0] - x) * (q[0][1] - y) - (q[2][1] - y) * (q[0][0] - x)) / area, w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * q[0][2] + w1 * q[1][2] + w2 * q[2][2], i = y * size + x; if (z < zb[i]) continue; zb[i] = z;
      const u = w0 * V[0].uv[0] + w1 * V[1].uv[0] + w2 * V[2].uv[0], v = w0 * V[0].uv[1] + w1 * V[1].uv[1] + w2 * V[2].uv[1];
      const tx = Math.min(tex.w - 1, Math.max(0, Math.floor(((u % 1) + 1) % 1 * tex.w))), ty = Math.min(tex.h - 1, Math.max(0, Math.floor(((v % 1) + 1) % 1 * tex.h))), ti = (ty * tex.w + tx) * 4;
      for (let k = 0; k < 3; k++) img[i * 4 + k] = Math.min(255, tex.rgba[ti + k] * (0.6 + 0.6 * sh));
    }
}
fs.writeFileSync(out, t.pngEncode(size, size, img));
console.log(`${out}: ${drawn} drawn, ${culled} culled`);
