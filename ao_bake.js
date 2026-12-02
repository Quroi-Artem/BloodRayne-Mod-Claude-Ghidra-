#!/usr/bin/env node
// Bake ambient occlusion of a character into its colour texture (darkens creases: straps, corset edges, armpits,
// between fingers, under hair).
//   node ao_bake.js <MODEL.BFM> <SKELETON.SKB> <texture.png> [--strength 0.6] [--dist 0.5] [--rays 64]
// Per vertex: cosine-weighted hemisphere rays against the model itself (bind pose) -> ambient visibility.
// The per-vertex value is rasterised into texture space through the UVs (with edge dilation so seams don't show)
// and multiplied into the texture in place (original kept as <texture>.noao.png and used as the source next time).
'use strict';
const fs = require('fs'), bfm = require('./bfm.js'), t = require('./brtool.js');
const a = process.argv.slice(2), opt = (k, d) => { const i = a.indexOf(k); return i < 0 ? d : +a[i + 1]; };
const [file, skb, texf] = a, STR = opt('--strength', 0.6), DIST = opt('--dist', 0.5), RAYS = opt('--rays', 64);

const m = bfm.readBFM(file), skel = bfm.readSkeleton(skb); bfm.skin(m, skel);
// the head and the hair swing / turn independently of the body: they do not cast baked AO (else a dark band appears on
// the neck and upper back wherever the hair rested in the bind pose)
const NOCAST = new RegExp(a.includes("--nocast") ? a[a.indexOf("--nocast") + 1] : "hair|head|brow", "i");
const domBone = (v) => { let b = -1, bw = -1; for (const x of v.w || []) if (x.weight > bw) { bw = x.weight; b = x.bone; } return b; };
const noCast = (v) => { const b = domBone(v); return b >= 0 && skel[b] && NOCAST.test(skel[b].name); };
const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]], dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };

// triangle soup + uniform grid
const tris = [];
// hair cards and blades (atlas right strip, u >= --occluder-umax) move independently: they don't cast baked AO
const UMAX = opt('--occluder-umax', 0.749);
// small separate pieces (chains, pendants, rings, laces: connected islands under --min-island triangles) don't cast
// either - they made hard dark lines ("black line on Rayne")
const MINI = opt('--min-island', 150);
const island = new Map(); // triangle -> island size (islands joined by shared positions)
{
  const pk = (p) => p.map(x => Math.round(x * 1e4)).join(','), parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) parent.set(a, b); };
  const list = [];
  for (const c of m.chunks) for (const tr of c.tris) { const ks = tr.map(i => pk(c.verts[i].p)); ks.forEach(k => { if (!parent.has(k)) parent.set(k, k); }); unite(ks[0], ks[1]); unite(ks[1], ks[2]); list.push([c, tr, ks[0]]); }
  const size = new Map(); for (const [, , k] of list) { const r = find(k); size.set(r, (size.get(r) || 0) + 1); }
  for (const [c, tr, k] of list) island.set(tr, size.get(find(k)));
}
let skippedSmall = 0, skippedHead = 0;
for (const c of m.chunks) for (const tr of c.tris) {
  if (tr.every(i => c.verts[i].uv[0] >= UMAX)) continue;
  if (island.get(tr) < MINI) { skippedSmall++; continue; }
  if (tr.every(i => noCast(c.verts[i]))) { skippedHead++; continue; }
  const P = tr.map(i => c.verts[i].p); if (Math.hypot(...cross(sub(P[1], P[0]), sub(P[2], P[0]))) > 1e-10) tris.push(P);
}
console.log(`occluders: ${tris.length} triangles (${skippedSmall} in small pieces, ${skippedHead} head/hair skipped)`);
const all = tris.flat(), lo = [0, 1, 2].map(k => Math.min(...all.map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...all.map(p => p[k])));
const CELL = DIST / 2, dim = [0, 1, 2].map(k => Math.max(1, Math.ceil((hi[k] - lo[k]) / CELL)));
const grid = new Map(), cid = (x, y, z) => (x * dim[1] + y) * dim[2] + z;
tris.forEach((P, i) => {
  const a0 = [0, 1, 2].map(k => Math.max(0, Math.floor((Math.min(P[0][k], P[1][k], P[2][k]) - lo[k]) / CELL)));
  const a1 = [0, 1, 2].map(k => Math.min(dim[k] - 1, Math.floor((Math.max(P[0][k], P[1][k], P[2][k]) - lo[k]) / CELL)));
  for (let x = a0[0]; x <= a1[0]; x++) for (let y = a0[1]; y <= a1[1]; y++) for (let z = a0[2]; z <= a1[2]; z++) { const k = cid(x, y, z); (grid.get(k) || grid.set(k, []).get(k)).push(i); }
});
// Moller-Trumbore
function hit(o, d) {
  const stamp = new Set();
  const steps = Math.ceil(DIST / (CELL * 0.5));
  for (let s = 0; s <= steps; s++) {
    const p = [0, 1, 2].map(k => o[k] + d[k] * DIST * s / steps), c = [0, 1, 2].map(k => Math.floor((p[k] - lo[k]) / CELL));
    if (c.some((v, k) => v < 0 || v >= dim[k])) continue;
    for (const i of grid.get(cid(c[0], c[1], c[2])) || []) {
      if (stamp.has(i)) continue; stamp.add(i);
      const [A, B, C] = tris[i], e1 = sub(B, A), e2 = sub(C, A), pv = cross(d, e2), det = dot(e1, pv);
      if (Math.abs(det) < 1e-9) continue;
      const inv = 1 / det, tv = sub(o, A), u = dot(tv, pv) * inv; if (u < 0 || u > 1) continue;
      const qv = cross(tv, e1), v = dot(d, qv) * inv; if (v < 0 || u + v > 1) continue;
      const tt = dot(e2, qv) * inv; if (tt > 1e-3 && tt < DIST) return true;
    }
  }
  return false;
}
// fixed cosine-weighted directions (golden spiral on the hemisphere)
const dirs = []; for (let i = 0; i < RAYS; i++) { const r = Math.sqrt((i + 0.5) / RAYS), ph = i * 2.399963; dirs.push([r * Math.cos(ph), r * Math.sin(ph), Math.sqrt(1 - r * r)]); }
const aoCache = new Map(), key = (p, n) => p.map(x => Math.round(x * 1e4)).join(',') + '|' + n.map(x => Math.round(x * 50)).join(',');
let done = 0, total = m.chunks.reduce((s, c) => s + c.verts.length, 0);
for (const c of m.chunks) for (const v of c.verts) {
  const n = norm(v.normal), k = key(v.p, n);
  if (aoCache.has(k)) { v.ao = aoCache.get(k); continue; }
  const tg = norm(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0])), bt = cross(n, tg);
  const o = v.p.map((x, i) => x + n[i] * 0.004);
  let free = 0;
  for (const d of dirs) { const w = [0, 1, 2].map(i => tg[i] * d[0] + bt[i] * d[1] + n[i] * d[2]); if (!hit(o, w)) free++; }
  v.ao = free / RAYS; aoCache.set(k, v.ao);
  if (++done % 4000 === 0) console.log(`ao ${done}/${total}`);
}

// rasterise per-vertex AO into UV space
const src = fs.existsSync(texf + '.noao.png') ? texf + '.noao.png' : texf;
if (src === texf) fs.copyFileSync(texf, texf + '.noao.png');
const img = t.pngDecode(fs.readFileSync(src)), W = img.w, H = img.h;
const aoMap = new Float32Array(W * H).fill(-1);
for (const c of m.chunks) for (const tr of c.tris) {
  const V = tr.map(i => c.verts[i]), q = V.map(v => [v.uv[0] * W - 0.5, v.uv[1] * H - 0.5]);
  const area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]); if (Math.abs(area) < 1e-9) continue;
  const x0 = Math.max(0, Math.floor(Math.min(q[0][0], q[1][0], q[2][0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(q[0][0], q[1][0], q[2][0])));
  const y0 = Math.max(0, Math.floor(Math.min(q[0][1], q[1][1], q[2][1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(q[0][1], q[1][1], q[2][1])));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const w0 = ((q[1][0] - x) * (q[2][1] - y) - (q[1][1] - y) * (q[2][0] - x)) / area, w1 = ((q[2][0] - x) * (q[0][1] - y) - (q[2][1] - y) * (q[0][0] - x)) / area, w2 = 1 - w0 - w1;
    if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
    const ao = w0 * V[0].ao + w1 * V[1].ao + w2 * V[2].ao, i = y * W + x;
    aoMap[i] = aoMap[i] < 0 ? ao : Math.min(aoMap[i], ao);
  }
}
// dilate 4 px so UV seams don't show bright edges
for (let it = 0; it < 4; it++) { const cp = aoMap.slice(); for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; if (cp[i] >= 0) continue; let s = 0, n = 0; for (const j of [i - 1, i + 1, i - W, i + W]) if (cp[j] >= 0) { s += cp[j]; n++; } if (n) aoMap[i] = s / n; } }
// light blur to hide the per-vertex interpolation
const blur = aoMap.slice();
for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; if (aoMap[i] < 0) continue; let s = 0, n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const v = aoMap[i + dy * W + dx]; if (v >= 0) { s += v; n++; } } blur[i] = s / n; }
let sum = 0, cnt = 0;
for (let i = 0; i < W * H; i++) {
  if (blur[i] < 0) continue;
  const f = 1 - STR * (1 - Math.pow(blur[i], 0.8));
  for (let k = 0; k < 3; k++) img.rgba[i * 4 + k] = Math.round(img.rgba[i * 4 + k] * f);
  sum += blur[i]; cnt++;
}
// edge padding: grow every UV island's colours 16 px into the unused background so mip levels don't pull the
// atlas background into the seams (thin dark lines along UV seams)
{
  const cov = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) cov[i] = aoMap[i] >= 0 ? 1 : 0;
  for (let it = 0; it < (opt('--pad', 16) | 0); it++) {
    const add = [];
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; if (cov[i]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (cov[j]) { r += img.rgba[j * 4]; g += img.rgba[j * 4 + 1]; b += img.rgba[j * 4 + 2]; n++; }
      if (n) add.push([i, r / n, g / n, b / n]);
    }
    for (const [i, r, g, b] of add) { img.rgba[i * 4] = r; img.rgba[i * 4 + 1] = g; img.rgba[i * 4 + 2] = b; cov[i] = 1; }
  }
}
fs.writeFileSync(texf, t.pngEncode(W, H, img.rgba));
console.log(`baked AO into ${texf}: average visibility ${(sum / cnt).toFixed(2)}, strength ${STR}`);
