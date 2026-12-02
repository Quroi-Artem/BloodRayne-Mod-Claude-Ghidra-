#!/usr/bin/env node
// Smooth-subdivide a BloodRayne character (crack-free across parts/seams).
//   node subdivide.js <MODEL.BFM> <SKELETON.SKB> <out.BFM> [--levels 2] [--alpha 0.75] [--bighead 1.5]
// Each level splits every triangle into 4; new edge points are Phong-tessellated (curved using vertex normals,
// alpha = 0 flat ... 1 fully rounded). Weights/UVs/normals are interpolated. --bighead is a visible test marker.
'use strict';
const fs = require('fs');
const bfm = require('./bfm.js'), { tangents } = require('./gltf.js');

const key = (p) => p.map(x => Math.round(x * 1e4)).join(',');
const norm = (a) => { const l = Math.hypot(...a); return l ? a.map(x => x / l) : a; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function worldWeights(v) { const m = new Map(); for (const w of v.w) m.set(w.bone, (m.get(w.bone) || 0) + w.weight); return m; }
function finishWeights(m, p, J) {
  let a = [...m].filter(([, w]) => w > 1e-4).sort((x, y) => y[1] - x[1]).slice(0, 4);
  const s = a.reduce((t, [, w]) => t + w, 0);
  return a.map(([bone, w]) => ({ bone, weight: w / s, pos: p.map((x, k) => x - J[bone][k]) }));
}

function subdivideOnce(model, J, alpha) {
  // smooth normal per unique position over the WHOLE model -> identical midpoints in every part/seam
  const acc = new Map();
  for (const c of model.chunks) for (const v of c.verts) { const k = key(v.p), a = acc.get(k) || [0, 0, 0]; acc.set(k, a.map((x, i) => x + v.normal[i])); }
  const sn = (p) => norm(acc.get(key(p)));
  const mid = (a, b) => {
    const m = a.p.map((x, k) => (x + b.p[k]) / 2), e = b.p.map((x, k) => x - a.p[k]), na = sn(a.p), nb = sn(b.p);
    const da = dot(e, na), db = dot(e, nb);
    return m.map((x, k) => x + alpha * (db * nb[k] - da * na[k]) / 4);
  };
  for (const c of model.chunks) {
    const verts = c.verts.slice(), cache = new Map(), tris = [];
    const edge = (i, j) => {
      const k = i < j ? i + '_' + j : j + '_' + i; if (cache.has(k)) return cache.get(k);
      const a = c.verts[i], b = c.verts[j], p = mid(a, b);
      const wa = worldWeights(a), wb = worldWeights(b), wm = new Map();
      for (const [bn, w] of wa) wm.set(bn, (wm.get(bn) || 0) + w / 2); for (const [bn, w] of wb) wm.set(bn, (wm.get(bn) || 0) + w / 2);
      verts.push({ p, w: finishWeights(wm, p, J), normal: norm(a.normal.map((x, k) => x + b.normal[k])), uv: a.uv.map((x, k) => (x + b.uv[k]) / 2) });
      cache.set(k, verts.length - 1); return verts.length - 1;
    };
    for (const [a, b, d] of c.tris) { const ab = edge(a, b), bd = edge(b, d), da = edge(d, a); tris.push([a, ab, da], [ab, b, bd], [da, bd, d], [ab, bd, da]); }
    Object.assign(c, { verts, tris, modified: true });
  }
}

function bigHead(model, J, bones, factor) {
  const head = bones.findIndex(b => /head$/i.test(b.name)); if (head < 0) throw new Error('no head bone');
  const inHead = new Set([head]); let grew = true;
  while (grew) { grew = false; bones.forEach((b, i) => { if (!inHead.has(i) && inHead.has(b.parent)) { inHead.add(i); grew = true; } }); }
  for (const c of model.chunks) for (const v of c.verts) {
    const h = v.w.reduce((s, w) => s + (inHead.has(w.bone) ? w.weight : 0), 0); if (!h) continue;
    const f = 1 + (factor - 1) * h; v.p = v.p.map((x, k) => J[head][k] + (x - J[head][k]) * f);
    v.w = finishWeights(worldWeights(v), v.p, J); c.modified = true;
  }
}

if (require.main === module) {
  const a = process.argv.slice(2), opt = (n, d) => { const i = a.indexOf(n); return i < 0 ? d : +a[i + 1]; };
  const [src, skb, out] = a;
  const model = bfm.readBFM(src), bones = bfm.readSkeleton(skb), J = bfm.skin(model, bones);
  const levels = opt('--levels', 2), alpha = opt('--alpha', 0.75), big = opt('--bighead', 0);
  const before = model.chunks.reduce((s, c) => s + c.tris.length, 0);
  for (let i = 0; i < levels; i++) subdivideOnce(model, J, alpha);
  if (big) bigHead(model, J, bones, big);
  for (const c of model.chunks) tangents(c.verts, c.tris);
  const maxV = Math.max(...model.chunks.map(c => c.verts.length));
  fs.writeFileSync(out, bfm.writeBFM(model, bones));
  console.log(`${before} -> ${model.chunks.reduce((s, c) => s + c.tris.length, 0)} triangles, largest part ${maxV} vertices, wrote ${out}`);
}
module.exports = { subdivideOnce, bigHead };
