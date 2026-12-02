#!/usr/bin/env node
// In-game test for the BST writer: flat-subdivide every chunk (4x triangles, same shape) and tile textures 3x denser.
//   node level_test.js [LEVEL=SEC_1B_TRAINING]  -> work\pod_extra\MODELS\<LEVEL>.BST, then run build.js
// Undo: delete that file and run build.js.
'use strict';
const fs = require('fs'), path = require('path'), bst = require('./bst.js');
const lvl = (process.argv[2] || 'SEC_1B_TRAINING').toUpperCase();
const m = bst.readBST(path.join(__dirname, 'work', 'levels', 'MODELS', lvl + '.BST'));
const lerp = (a, b) => a.map((x, k) => (x + b[k]) / 2), unit = (a) => { const l = Math.hypot(...a); return l ? a.map(x => x / l) : a; };
let before = 0, after = 0, maxV = 0;
for (const c of m.chunks) {
  before += c.tris.length;
  if (c.vfmt !== 6) continue;
  const verts = c.verts.slice(), cache = new Map(), tris = [];
  const mid = (i, j) => {
    const k = i < j ? i + '_' + j : j + '_' + i; if (cache.has(k)) return cache.get(k);
    const a = c.verts[i], b = c.verts[j];
    verts.push({ p: lerp(a.p, b.p), normal: unit(lerp(a.normal, b.normal)), uv: lerp(a.uv, b.uv), tangent: unit(lerp(a.tangent, b.tangent)),
      binormal: unit(lerp(a.binormal, b.binormal)), lm: lerp(a.lm, b.lm), ldir: unit(lerp(a.ldir, b.ldir)) });
    cache.set(k, verts.length - 1); return verts.length - 1;
  };
  for (const [a, b, d] of c.tris) { const ab = mid(a, b), bd = mid(b, d), da = mid(d, a); tris.push([a, ab, da], [ab, b, bd], [da, bd, d], [ab, bd, da]); }
  for (const v of verts) v.uv = v.uv.map(x => x * 3);
  Object.assign(c, { verts, tris, modified: true });
  after += tris.length; maxV = Math.max(maxV, verts.length);
}
const out = path.join(__dirname, 'work', 'pod_extra', 'MODELS', lvl + '.BST');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, bst.writeBST(m));
console.log(`${lvl}: ${before} -> ${after} triangles, largest chunk ${maxV} vertices, wrote ${out}`);
