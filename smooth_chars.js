#!/usr/bin/env node
// Character polish v2: smooth shading + smooth subdivision for every BR1 character except Rayne (BR2 port).
//   node smooth_chars.js [--angle 60] [--alpha 0.75]
// 1. Smooth shading: the 2002 models use split ("hard") normals almost everywhere, so faces/bodies look like flat
//    panels. Every vertex normal is replaced by the average of all normals at the same position that are within
//    --angle degrees (real hard edges like blade edges/collars stay sharp).
// 2. Smooth subdivision (subdivide.js): 2 levels (x16) for story characters seen in close-ups, 1 level (x4) for
//    common enemies that appear in crowds.
// Output: work\pod_extra\MODELS\*.BFM (then build.js --reuse-tex). Rayne is never touched here.
'use strict';
const fs = require('fs'), path = require('path');
const bfm = require('./bfm.js'), { subdivideOnce } = require('./subdivide.js'), { tangents } = require('./gltf.js');
const a = process.argv.slice(2), opt = (n, d) => { const i = a.indexOf(n); return i < 0 ? d : +a[i + 1]; };
const MAXV = opt('--maxverts', 16000), ANGLE = opt('--angle', 60), alpha = opt('--alpha', 0.75), COS = Math.cos(ANGLE * Math.PI / 180);
const SRC = path.join(__dirname, 'work', 'models'), OUT = path.join(__dirname, 'work', 'pod_extra', 'MODELS');
// story / boss characters (close-ups in cutscenes) get two levels
const STORY = /^(MENTOR|KRISTINE|BELIAR|BUTCHERESS|HEDROX|HEINRICH|KAZI|MARAI_2|MARAI3|NAZI_BARROCK|OLDMAN|QUEEN|TWIN|YOUNGGIRL|VAMPETTE|VAMP|HICKS|GMONEY|SS_OFFICER|GGG_OFFICER)\.BFM$/i;

const norm = (v) => { const l = Math.hypot(...v); return l > 1e-12 ? v.map(x => x / l) : v; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function smoothNormals(model) {
  const key = (p) => p.map(x => Math.round(x * 1e4)).join(',');
  const groups = new Map();
  for (const c of model.chunks) for (const v of c.verts) { const k = key(v.p); (groups.get(k) || groups.set(k, []).get(k)).push(v); }
  let changed = 0;
  const out = new Map();
  for (const vs of groups.values()) {
    if (vs.length < 2) continue;
    for (const v of vs) {
      const n0 = norm(v.normal); let s = [0, 0, 0];
      for (const u of vs) { const n = norm(u.normal); if (dot(n, n0) >= COS) s = s.map((x, i) => x + n[i]); }
      const n = norm(s); if (dot(n, n0) < 0.9999) changed++;
      out.set(v, n);
    }
  }
  for (const [v, n] of out) v.normal = n;
  return changed;
}

fs.mkdirSync(OUT, { recursive: true });
const skbs = fs.readdirSync(path.join(SRC, 'DATA'));
let before = 0, after = 0, n = 0;
for (const f of fs.readdirSync(path.join(SRC, 'MODELS')).filter(f => /\.bfm$/i.test(f))) {
  if (/^RAYNE\.BFM$/i.test(f)) continue; // BR2 port lives in pod_extra already
  const model = bfm.readBFM(path.join(SRC, 'MODELS', f));
  const skb = skbs.find(s => s.toUpperCase() === model.skeleton.replace(/\.skl$/i, '.SKB').toUpperCase());
  const bones = bfm.readSkeleton(path.join(SRC, 'DATA', skb)), J = bfm.skin(model, bones);
  const t0 = model.chunks.reduce((s, c) => s + c.tris.length, 0);
  const sm = smoothNormals(model);
  // hard crash on 2026-11-30 with Mynce at 35k vertices; BR2 Rayne runs fine with 17k -> a second level only while
  // the whole model stays under that proven size (probably a fixed shadow-volume / skinning buffer in the engine)
  const total = (m) => m.chunks.reduce((s, c) => s + c.verts.length, 0);
  let lv = 1; subdivideOnce(model, J, alpha);
  if (STORY.test(f) && total(model) * 4 <= MAXV) { subdivideOnce(model, J, alpha); lv = 2; }
  for (const c of model.chunks) tangents(c.verts, c.tris);
  if (model.chunks.some(c => !c.verts.length || !c.tris.length)) throw new Error(f + ': empty piece (engine would crash)');
  if (model.chunks.some(c => c.verts.length > 65535)) throw new Error(f + ': piece over 65535 vertices');
  const t1 = model.chunks.reduce((s, c) => s + c.tris.length, 0);
  fs.writeFileSync(path.join(OUT, f.toUpperCase()), bfm.writeBFM(model, bones));
  before += t0; after += t1; n++;
  console.log(`${f.padEnd(22)} ${lv === 2 ? 'story x16' : 'crowd x4 '}  ${t0} -> ${t1} tris, ${sm} normals smoothed`);
}
console.log(`\n${n} characters, ${before} -> ${after} triangles. Now run: node build.js --reuse-tex`);
