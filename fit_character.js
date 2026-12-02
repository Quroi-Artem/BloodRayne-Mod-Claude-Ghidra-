#!/usr/bin/env node
// Turn any character mesh into a working BloodRayne 1 character (skinning + dismemberment parts), using an
// existing BR1 model as the template for skeleton, weights and body parts.
//   node fit_character.js <template.BFM> <template.SKB> <mesh.obj> <out.BFM> [--texture NAME.TIF]
// The mesh must already stand in the template's bind pose (BR1: T-pose, game coordinates, same scale);
// a converter for a foreign game (e.g. BloodRayne 2) does that re-posing before calling fit().
//
// Per new vertex: closest point on the template surface (normal-compatible) -> barycentric blend of the
// template's bone weights (max 4 bones). Per triangle: body part of its vertices' dominant bones; triangles
// whose corners fall in two parts go to that pair's seam chunk (dismemberment stitch) when the template has one.
'use strict';
const fs = require('fs');
const bfm = require('./bfm.js'), { tangents } = require('./gltf.js');

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return l > 1e-12 ? mul(a, 1 / l) : a; };

// closest point on triangle (Ericson, Real-Time Collision Detection) -> barycentric (u,v,w) for a,b,c
function closestBary(p, a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [1 - v, v, 0]; }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [1 - w, 0, w]; }
  const va = d3 * d6 - d5 * d4; if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [0, 1 - w, w]; }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den; return [1 - v - w, v, w];
}

function loadTemplate(bfmFile, skbFile, { exclude = null } = {}) {
  const model = bfm.readBFM(bfmFile), bones = bfm.readSkeleton(skbFile), J = bfm.skin(model, bones);
  const ref = []; // reference triangles: corners (world), weight maps, face normal, part
  for (const c of model.chunks) for (const t of c.tris) {
    if (exclude && exclude.test(c.name)) continue;
    const V = t.map(i => c.verts[i]);
    const fn = norm(cross(sub(V[1].p, V[0].p), sub(V[2].p, V[0].p)));
    ref.push({ P: V.map(v => v.p), W: V.map(v => v.w.map(w => [w.bone, w.weight])), fn, part: c.seam ? -1 : c.part });
  }
  // uniform grid over triangle bounding boxes
  const all = ref.flatMap(r => r.P), lo = [0, 1, 2].map(k => Math.min(...all.map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...all.map(p => p[k])));
  const cell = Math.max(...[0, 1, 2].map(k => hi[k] - lo[k])) / 48, grid = new Map(), key = (x, y, z) => x + ',' + y + ',' + z;
  const ci = (p, k) => Math.floor((p[k] - lo[k]) / cell);
  ref.forEach((r, i) => {
    const a = [0, 1, 2].map(k => ci([Math.min(...r.P.map(p => p[0])), Math.min(...r.P.map(p => p[1])), Math.min(...r.P.map(p => p[2]))], k));
    const b = [0, 1, 2].map(k => ci([Math.max(...r.P.map(p => p[0])), Math.max(...r.P.map(p => p[1])), Math.max(...r.P.map(p => p[2]))], k));
    for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) { const k = key(x, y, z); (grid.get(k) || grid.set(k, []).get(k)).push(i); }
  });
  // bone -> body part (walk up the hierarchy until a bone owns a part)
  const partOfBone = bones.map((_, b) => { for (let x = b; x >= 0; x = bones[x].parent) { const p = model.parts.findIndex(pt => pt.bone === x); if (p >= 0) return p; } return 0; });
  // learned from the template: which part each dominant bone's vertices belong to (majority vote)
  const votes = bones.map(() => new Map());
  // excluded (alternate, e.g. "evil") parts don't vote: they get copies of the normal parts afterwards, and geometry
  // assigned to them would be overwritten (lost Rayne's chin to mouth_evil)
  for (const c of model.chunks) if (!c.seam && !(exclude && exclude.test(c.name))) for (const v of c.verts) { const d = v.w.reduce((a, w) => w.weight > a.weight ? w : a, v.w[0]).bone; votes[d].set(c.part, (votes[d].get(c.part) || 0) + 1); }
  votes.forEach((m, b) => { if (m.size) partOfBone[b] = [...m].sort((x, y) => y[1] - x[1])[0][0]; });
  return { model, bones, J, ref, grid, cell, lo, key, ci, partOfBone };
}

function nearest(T, p, n) {
  const c = [0, 1, 2].map(k => T.ci(p, k));
  let best = null, bd = Infinity;
  for (let r = 0; r < 8 && (!best || r <= 2); r++) { // grow the search ring until something is found (+2 rings for safety)
    for (let x = c[0] - r; x <= c[0] + r; x++) for (let y = c[1] - r; y <= c[1] + r; y++) for (let z = c[2] - r; z <= c[2] + r; z++) {
      if (Math.max(Math.abs(x - c[0]), Math.abs(y - c[1]), Math.abs(z - c[2])) !== r) continue;
      for (const i of T.grid.get(T.key(x, y, z)) || []) {
        const R = T.ref[i], bc = closestBary(p, ...R.P), q = add(add(mul(R.P[0], bc[0]), mul(R.P[1], bc[1])), mul(R.P[2], bc[2]));
        let d = Math.hypot(...sub(p, q));
        if (n && dot(n, R.fn) < 0) d = d * 4 + T.cell; // facing the other way (other leg, inner arm): strongly penalised
        if (d < bd) { bd = d; best = { R, bc }; }
      }
    }
  }
  return best;
}

// mesh: { verts: [{ p, normal, uv }], tris: [[a,b,c]] } in the template's bind pose
function fit(T, mesh, log = console.log) {
  const { model, J, partOfBone } = T;
  const vw = mesh.verts.map(v => {
    const r = nearest(T, v.p, v.normal); if (!r) throw new Error('no template surface near ' + v.p);
    if (v.w) { // weights supplied by the converter (e.g. BR2 skinning mapped onto BR1 bones)
      v._part = v.partFromBone ? partOfBone[v.w.reduce((m, x) => x.weight > m.weight ? x : m, v.w[0]).bone] : (r.R.part >= 0 ? r.R.part : partOfBone[v.w[0].bone]);
      const s = v.w.reduce((t, x) => t + x.weight, 0);
      return v.w.map(x => ({ bone: x.bone, weight: x.weight / s, pos: sub(v.p, J[x.bone]) }));
    }
    const m = new Map();
    r.R.W.forEach((ws, k) => ws.forEach(([b, w]) => m.set(b, (m.get(b) || 0) + w * r.bc[k])));
    let a = [...m].filter(([, w]) => w > 1e-3).sort((x, y) => y[1] - x[1]).slice(0, 4);
    const s = a.reduce((t, [, w]) => t + w, 0);
    v._part = r.R.part >= 0 ? r.R.part : partOfBone[a[0][0]]; // part of the nearest template surface
    return a.map(([bone, w]) => ({ bone, weight: w / s, pos: sub(v.p, J[bone]) }));
  });
  const vpart = mesh.verts.map(v => v._part);
  const seamKey = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
  const seams = new Map(model.chunks.filter(c => c.seam).map(c => [seamKey(c.part, c.other), c]));
  const groups = new Map(); // chunk -> {map old->new, verts, tris}
  let toSeam = 0;
  for (const t of mesh.tris) {
    const ps = [...new Set(t.map(i => vpart[i]))];
    let chunk;
    // mesh.noSeams: bridging triangles go into the main parts (in-game, BR1 seam pieces showed as see-through bands at
    // Rayne's waist and thighs)
    if (!mesh.noSeams && ps.length === 2 && seams.has(seamKey(ps[0], ps[1]))) { chunk = seams.get(seamKey(ps[0], ps[1])); toSeam++; }
    else { // majority part
      const cnt = new Map(); t.forEach(i => cnt.set(vpart[i], (cnt.get(vpart[i]) || 0) + 1));
      const p = [...cnt].sort((x, y) => y[1] - x[1])[0][0];
      chunk = model.chunks.find(c => !c.seam && c.part === p) || model.chunks.find(c => !c.seam);
    }
    let g = groups.get(chunk); if (!g) groups.set(chunk, g = { map: new Map(), verts: [], tris: [] });
    g.tris.push(t.map(i => {
      if (!g.map.has(i)) { const v = mesh.verts[i]; g.map.set(i, g.verts.length); g.verts.push({ p: v.p, w: vw[i], normal: norm(v.normal), uv: v.uv }); }
      return g.map.get(i);
    }));
  }
  for (const c of model.chunks) {
    const g = groups.get(c) || { verts: [], tris: [] };
    if (g.verts.length > 65535) throw new Error(`${c.name}: ${g.verts.length} vertices (max 65535)`);
    tangents(g.verts, g.tris);
    Object.assign(c, { verts: g.verts, tris: g.tris, modified: true });
  }
  for (const [dst, src] of Object.entries(mesh.copyParts || {})) {
    const d = model.chunks.find(c => c.name === dst), sc = model.chunks.find(c => c.name === src);
    if (d && sc) Object.assign(d, { verts: sc.verts.map(v => ({ ...v, w: v.w.map(w => ({ ...w })) })), tris: sc.tris.map(t => t.slice()), modified: true });
  }
  log(`fit: ${mesh.verts.length} verts, ${mesh.tris.length} tris -> ${groups.size} chunks (${toSeam} seam triangles)`);
  return { model, weights: vw, vpart };
}

function readObj(file) {
  const P = [], N = [], UV = [], verts = [], tris = [], cache = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const s = line.trim().split(/\s+/);
    if (s[0] === 'v') P.push(s.slice(1, 4).map(Number)); else if (s[0] === 'vn') N.push(s.slice(1, 4).map(Number));
    else if (s[0] === 'vt') UV.push([+s[1], 1 - +s[2]]);
    else if (s[0] === 'f') {
      const idx = s.slice(1).map(x => { if (cache.has(x)) return cache.get(x); const [a, b, c] = x.split('/').map(y => y ? +y - 1 : -1); verts.push({ p: P[a], uv: b >= 0 ? UV[b] : [0, 0], normal: c >= 0 ? N[c] : [0, 1, 0] }); cache.set(x, verts.length - 1); return verts.length - 1; });
      for (let k = 1; k + 1 < idx.length; k++) tris.push([idx[0], idx[k], idx[k + 1]]);
    }
  }
  return { verts, tris };
}

module.exports = { loadTemplate, fit, readObj };
if (require.main === module) {
  const a = process.argv.slice(2);
  if (a.length < 4) { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 6).join('\n')); process.exit(1); }
  const T = loadTemplate(a[0], a[1]), r = fit(T, readObj(a[2]));
  const ti = a.indexOf('--texture'); if (ti >= 0) { /* material texture rename: handled by the converter that ships textures */ }
  fs.writeFileSync(a[3], bfm.writeBFM(r.model, T.bones)); console.log('wrote', a[3]);
}
