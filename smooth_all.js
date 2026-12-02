#!/usr/bin/env node
// Batch smooth-subdivide every character into work\pod_extra\MODELS (then run build.js).
//   node smooth_all.js [--levels 1] [--rayne 2] [--alpha 0.75]
'use strict';
const fs = require('fs'), path = require('path');
const bfm = require('./bfm.js'), { subdivideOnce } = require('./subdivide.js'), { tangents } = require('./gltf.js');
const a = process.argv.slice(2), opt = (n, d) => { const i = a.indexOf(n); return i < 0 ? d : +a[i + 1]; };
const levels = opt('--levels', 1), raynel = opt('--rayne', 2), alpha = opt('--alpha', 0.75);
const SRC = path.join(__dirname, 'work', 'models'), OUT = path.join(__dirname, 'work', 'pod_extra', 'MODELS');
fs.mkdirSync(OUT, { recursive: true });
const skbs = fs.readdirSync(path.join(SRC, 'DATA'));
let before = 0, after = 0, n = 0;
for (const f of fs.readdirSync(path.join(SRC, 'MODELS')).filter(f => /\.bfm$/i.test(f))) {
  const model = bfm.readBFM(path.join(SRC, 'MODELS', f));
  const skb = skbs.find(s => s.toUpperCase() === model.skeleton.replace(/\.skl$/i, '.SKB').toUpperCase());
  const bones = bfm.readSkeleton(path.join(SRC, 'DATA', skb)), J = bfm.skin(model, bones);
  const lv = /^RAYNE\.BFM$/i.test(f) ? raynel : levels;
  const t0 = model.chunks.reduce((s, c) => s + c.tris.length, 0);
  for (let i = 0; i < lv; i++) subdivideOnce(model, J, alpha);
  for (const c of model.chunks) tangents(c.verts, c.tris);
  const t1 = model.chunks.reduce((s, c) => s + c.tris.length, 0);
  fs.writeFileSync(path.join(OUT, f.toUpperCase()), bfm.writeBFM(model, bones));
  before += t0; after += t1; n++;
  console.log(`${f.padEnd(24)} x${4 ** lv}  ${t0} -> ${t1} tris`);
}
console.log(`\n${n} models, ${before} -> ${after} triangles total. Now run: node build.js`);
