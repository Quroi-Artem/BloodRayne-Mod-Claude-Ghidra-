#!/usr/bin/env node
// Smooth subdivision for props (.SMB): more polygons where the surface is meant to be round.
//   node smooth_props.js [--levels 1] [--alpha 0.8] [--max-angle 70] [--only NAME,...] [--render]
// Reads work\models\MODELS\*.SMB, writes work\pod_extra\MODELS\*.SMB (then run build.js).
// Undo: delete work\pod_extra\MODELS\*.SMB and run build.js.
//
// Every triangle splits into 4 per level. A new edge point is Phong-curved (using the vertex normals) ONLY when
// the edge is smooth: every triangle that uses the edge has the same normal at both ends. Hard edges (box corners,
// split normals), flat faces (normal = face normal) and texture seams stay exactly where they were, and both sides
// of an edge always compute the same point, so there are no cracks. Original vertices never move, collision objects
// (visible = 0) are not touched -> props still collide like before.
'use strict';
const fs = require('fs'), path = require('path'), smb = require('./smb.js');
const SRC = path.join(__dirname, 'work', 'models', 'MODELS'), OUT = path.join(__dirname, 'work', 'pod_extra', 'MODELS');

const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args[i + 1]; };
const MAXTRIS = +opt('--max-tris', 8000), LEVELS = +opt('--levels', 1), ALPHA = +opt('--alpha', 0.8), MAXANG = +opt('--max-angle', 70);
const ONLY = opt('--only', '') ? opt('--only', '').toUpperCase().split(',') : null, RENDER = args.includes('--render');

const key = (p) => p.map(x => Math.round(x * 1e3)).join(',');
const norm = (a) => { const l = Math.hypot(...a); return l > 1e-12 ? a.map(x => x / l) : a.slice(); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lerp = (a, b, t = 0.5) => a.map((x, k) => x + (b[k] - x) * t);
const sub = (a, b) => a.map((x, k) => x - b[k]), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const FACE_ANG = +opt('--face-angle', 32), COS_FACE = Math.cos(FACE_ANG * Math.PI / 180);
const COS_SAME = Math.cos(8 * Math.PI / 180), COS_MAX = Math.cos(MAXANG * Math.PI / 180);

function subdivideObject(o) {
  const V = o.verts, T = o.tris;
  // per position-edge: the normals each triangle uses at both ends
  const info = new Map();
  for (const t of T) for (let e = 0; e < 3; e++) {
    const a = t[e], b = t[(e + 1) % 3], ka = key(V[a].p), kb = key(V[b].p);
    if (ka === kb) continue;
    const k = ka < kb ? ka + '|' + kb : kb + '|' + ka, lo = ka < kb ? a : b, hi = ka < kb ? b : a;
    let r = info.get(k); if (!r) info.set(k, r = { na: [], nb: [], faceOk: true });
    r.na.push(V[lo].normal); r.nb.push(V[hi].normal);
    // the vertex normals must belong to THIS surface (smoothing across a sharp corner = puffy caps)
    const [p0, p1, p2] = t.map(i => V[i].p), fn = norm(cross(sub(p1, p0), sub(p2, p0)));
    if (!(dot(norm(V[a].normal), fn) > COS_FACE && dot(norm(V[b].normal), fn) > COS_FACE)) r.faceOk = false;
  }
  const agree = (ns) => ns.every(n => dot(norm(n), norm(ns[0])) > COS_SAME);
  const curved = new Map(); // edge key -> {na, nb} averaged normals, or null = keep straight
  for (const [k, r] of info) {
    let c = null;
    if (r.faceOk && agree(r.na) && agree(r.nb)) {
      const na = norm(r.na.reduce((s, n) => s.map((x, i) => x + n[i]), [0, 0, 0])), nb = norm(r.nb.reduce((s, n) => s.map((x, i) => x + n[i]), [0, 0, 0]));
      if (dot(na, nb) > COS_MAX && dot(na, nb) < 0.99999) c = { na, nb };
    }
    curved.set(k, c);
  }
  const verts = V.slice(), tris = [], cache = new Map();
  let bent = 0;
  const mid = (i, j) => {
    const ck = i < j ? i + '_' + j : j + '_' + i; if (cache.has(ck)) return cache.get(ck);
    const a = V[i], b = V[j], ka = key(a.p), kb = key(b.p);
    const lo = ka < kb ? a : b, hi = ka < kb ? b : a, c = curved.get(ka < kb ? ka + '|' + kb : kb + '|' + ka);
    // computed in a fixed (lo -> hi) order so both triangles of a shared edge get the identical point
    let p = lerp(lo.p, hi.p);
    if (c) {
      const e = hi.p.map((x, k) => x - lo.p[k]), da = dot(e, c.na), db = dot(e, c.nb);
      p = p.map((x, k) => x + ALPHA * (db * c.nb[k] - da * c.na[k]) / 4); bent++;
    }
    const v = { p, normal: norm(lerp(a.normal, b.normal)), uv: lerp(a.uv, b.uv) };
    if (a.tangent) { v.tangent = norm(lerp(a.tangent, b.tangent)); v.binormal = norm(lerp(a.binormal, b.binormal)); v.extra = a.extra.slice(); }
    verts.push(v); cache.set(ck, verts.length - 1); return verts.length - 1;
  };
  for (const [x, y, z] of T) {
    const a = mid(x, y), b = mid(y, z), c = mid(z, x);
    tris.push([x, a, c], [a, y, b], [c, b, z], [a, b, c]);
  }
  return { verts, tris, bent };
}

fs.mkdirSync(OUT, { recursive: true });
let files = 0, changed = 0, before = 0, after = 0;
for (const f of fs.readdirSync(SRC).filter(f => /\.smb$/i.test(f))) {
  if (ONLY && !ONLY.includes(path.parse(f).name.toUpperCase())) continue;
  const m = smb.readSMB(path.join(SRC, f));
  let any = false;
  for (const o of m.objects) {
    if (!o.visible || !o.verts.length) continue;
    before += o.tris.length;
    for (let l = 0; l < LEVELS; l++) {
      const r = subdivideObject(o);
      if (!r.bent || r.verts.length > 65535 || r.tris.length > MAXTRIS) break; // nothing round / engine limit / budget
      o.verts = r.verts; o.tris = r.tris; any = true;
    }
    after += o.tris.length;
  }
  if (!any) continue; // only ship props that actually changed
  const out = path.join(OUT, f.toUpperCase());
  fs.writeFileSync(out, smb.writeSMB(m)); changed++;
  smb.readSMB(out); // sanity: re-parse
  if (RENDER) { // previews go OUTSIDE pod_extra (everything in pod_extra gets packed)
    const pv = path.join(__dirname, 'work', 'props_preview'), n = path.parse(f).name; fs.mkdirSync(pv, { recursive: true });
    smb.render(path.join(SRC, f), path.join(pv, n + '_before.png'), 'side'); smb.render(out, path.join(pv, n + '_after.png'), 'side');
  }
  files++;
}
console.log(`smoothed ${changed} props (${before} -> ${after} visible triangles), levels ${LEVELS}, alpha ${ALPHA}`);
