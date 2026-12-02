#!/usr/bin/env node
// Lightmap enhancement bake: ambient occlusion + one bounce of indirect light, ray traced against the level geometry,
// on top of the original (artist) lightmaps.   node lm_bake.js <LEVEL e.g. SEC_1C_CHURCH> [--rays 48] [--ao 0.65]
//   [--aodist 7] [--bounce 0.7] [--bdist 24] [--preview] [--threads N]
// Level structure (rayne1.exe PORTAL.CPP CRoom::loadBinary, verified by normal/lightmap correlation): the BST has
// rooms; each room record holds ONE lightmap page name (<LEVEL>_lx_N.tif) followed by its geometry pieces, and the
// geometry chunks are stored room by room -> chunk k uses the page named most recently before its scene node.
// Lightmap UVs are used as stored (no V flip).
// Per lightmap texel: position/normal from rasterising the room's triangles in lightmap space, then cosine-weighted
// rays: AO (hits within --aodist, distance falloff) and bounce (hit surface's ORIGINAL lightmap x its colour).
// new = orig * (1 - ao*(1-visibility)) + bounce * avgIncoming. Foliage (alpha textures) blocks rays only partly.
// Output: work\hd\ART\<LEVEL>_LX_N.png (build.js packs them 32-bit). --preview writes before/after PNGs to work\lmbake.
'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs'), path = require('path'), os = require('os');

if (!isMainThread) { worker(); return; }

const t = require('./brtool.js'), bst = require('./bst.js');
const A = process.argv.slice(2), opt = (k, d) => { const i = A.indexOf(k); return i < 0 ? d : +A[i + 1]; };
const LVL = (A.find(x => !x.startsWith('--') && isNaN(+x)) || 'SEC_1C_CHURCH').toUpperCase();
const RAYS = opt('--rays', 48), AO = opt('--ao', 0.65), AODIST = opt('--aodist', 7), BOUNCE = opt('--bounce', 0.7), BDIST = opt('--bdist', 24);
const THREADS = opt('--threads', Math.max(1, os.cpus().length - 1)), PREVIEW = A.includes('--preview');
const W = path.join(__dirname, 'work'), ORIG2 = path.join(W, 'orig2', 'ART'), ORIG = path.join(W, 'orig', 'ART'), HD = path.join(W, 'hd', 'ART');
const T0 = Date.now(), log = (...x) => console.log(((Date.now() - T0) / 1000).toFixed(1) + 's', ...x);

// ---- geometry + page per chunk
const m = bst.readBST(path.join(W, 'levels', 'MODELS', LVL + '.BST'));
const s = m.raw.toString('latin1'), marks = []; { const re = /_lx_(\d+)\.tif/ig; let r; while ((r = re.exec(s)) && r.index < m.prefixEnd) marks.push([r.index, +r[1]]); }
const pageOf = m.chunks.map(c => { let p = -1; for (const [o, n] of marks) { if (o < c.node) p = n; else break; } return p; });
const pageNums = [...new Set(pageOf.filter(p => p >= 0))].sort((a, b) => a - b);
// pages: original lightmaps (RGBA8) packed into one shared buffer
const pages = new Map(); let pOff = 0;
for (const n of pageNums) { const im = t.pngDecode(fs.readFileSync(path.join(ORIG2, `${LVL}_LX_${n}.png`))); pages.set(n, { n, w: im.w, h: im.h, off: pOff, rgba: im.rgba }); pOff += im.w * im.h * 4; }
const pageBuf = new SharedArrayBuffer(pOff), pageU8 = new Uint8Array(pageBuf);
for (const p of pages.values()) pageU8.set(p.rgba, p.off);
// material colour (mean of the HD texture) and foliage flag (alpha texture)
const matInfo = new Map();
const mats = []; { const b = m.raw, n = b.readUInt32LE(0x6c); for (let i = 0; i < n; i++) mats.push(b.toString('latin1', 0x70 + i * 248 + 36, 0x70 + i * 248 + 104).split('\0')[0]); }
const matOf = (i) => {
  if (matInfo.has(i)) return matInfo.get(i);
  const name = path.parse(mats[i] || '').name.toUpperCase(); let col = [0.45, 0.45, 0.45], foliage = 0;
  const p = [HD, ORIG].map(d => path.join(d, name + '.png')).find(fs.existsSync);
  if (p) { const im = t.pngDecode(fs.readFileSync(p)); let r = 0, g = 0, bb = 0, k = 0, cut = 0; for (let j = 0; j < im.w * im.h; j += 7) { const a = im.rgba[j * 4 + 3]; if (a < 128) { cut++; continue; } r += im.rgba[j * 4]; g += im.rgba[j * 4 + 1]; bb += im.rgba[j * 4 + 2]; k++; }
    if (k) col = [r, g, bb].map(x => Math.min(0.85, x / k / 255)); foliage = cut / (cut + k) > 0.05 ? 1 : 0; }
  if (/GRASS|CAT-TAIL|REED|LEAF|LEAVES|MOSS|FERN|VINE|BUSH|SWAMPTREE/i.test(name)) foliage = 1;
  const v = { col, foliage }; matInfo.set(i, v); return v;
};
// triangles
const tri = [];
m.chunks.forEach((c, ci) => { if (c.vfmt !== 6 || pageOf[ci] < 0) return; const mi = matOf(c.material); for (const [a, b, d] of c.tris) tri.push({ v: [c.verts[a], c.verts[b], c.verts[d]], page: pageOf[ci], col: mi.col, fol: mi.foliage }); });
log(LVL, 'chunks', m.chunks.length, 'triangles', tri.length, 'lightmap pages', pageNums.length);
const NT = tri.length;
const tri2vnRaw = tri.map(tr => [0, 1, 2].map(k => tr.v[0].normal[k] + tr.v[1].normal[k] + tr.v[2].normal[k]));
const TV = new Float32Array(new SharedArrayBuffer(NT * 9 * 4)), TL = new Float32Array(new SharedArrayBuffer(NT * 6 * 4)), TI = new Float32Array(new SharedArrayBuffer(NT * 5 * 4));
tri.forEach((tr, i) => { for (let k = 0; k < 3; k++) { TV.set(tr.v[k].p, i * 9 + k * 3); TL.set(tr.v[k].lm, i * 6 + k * 2); } TI.set([tr.page, tr.col[0], tr.col[1], tr.col[2], tr.fol], i * 5); });
// ---- BVH (binned SAH on centroids), flattened: nodes = [minx,miny,minz,maxx,maxy,maxz, left|first, count] (count 0 = inner)
const order = new Uint32Array(NT).map((_, i) => i), cen = new Float32Array(NT * 3), bmin = new Float32Array(NT * 3), bmax = new Float32Array(NT * 3);
for (let i = 0; i < NT; i++) for (let k = 0; k < 3; k++) { const a = TV[i * 9 + k], b = TV[i * 9 + 3 + k], c = TV[i * 9 + 6 + k]; bmin[i * 3 + k] = Math.min(a, b, c); bmax[i * 3 + k] = Math.max(a, b, c); cen[i * 3 + k] = (a + b + c) / 3; }
const nodes = []; // flat array of numbers, 8 per node
function build(lo, hi) {
  const id = nodes.length / 8; nodes.push(0, 0, 0, 0, 0, 0, 0, 0);
  let mn = [1e30, 1e30, 1e30], mx = [-1e30, -1e30, -1e30], cmn = [1e30, 1e30, 1e30], cmx = [-1e30, -1e30, -1e30];
  for (let i = lo; i < hi; i++) { const t2 = order[i]; for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], bmin[t2 * 3 + k]); mx[k] = Math.max(mx[k], bmax[t2 * 3 + k]); cmn[k] = Math.min(cmn[k], cen[t2 * 3 + k]); cmx[k] = Math.max(cmx[k], cen[t2 * 3 + k]); } }
  for (let k = 0; k < 3; k++) { nodes[id * 8 + k] = mn[k]; nodes[id * 8 + 3 + k] = mx[k]; }
  const n = hi - lo;
  if (n <= 4) { nodes[id * 8 + 6] = lo; nodes[id * 8 + 7] = n; return id; }
  let ax = 0; for (let k = 1; k < 3; k++) if (cmx[k] - cmn[k] > cmx[ax] - cmn[ax]) ax = k;
  let split = lo + (n >> 1);
  if (cmx[ax] - cmn[ax] > 1e-6) {
    const B = 12, cnt = new Array(B).fill(0), bb = Array.from({ length: B }, () => [1e30, 1e30, 1e30, -1e30, -1e30, -1e30]);
    const bin = (t2) => Math.min(B - 1, Math.floor((cen[t2 * 3 + ax] - cmn[ax]) / (cmx[ax] - cmn[ax]) * B));
    for (let i = lo; i < hi; i++) { const t2 = order[i], b2 = bin(t2); cnt[b2]++; for (let k = 0; k < 3; k++) { bb[b2][k] = Math.min(bb[b2][k], bmin[t2 * 3 + k]); bb[b2][3 + k] = Math.max(bb[b2][3 + k], bmax[t2 * 3 + k]); } }
    const area = (q) => q[3] < q[0] ? 0 : 2 * ((q[3] - q[0]) * (q[4] - q[1]) + (q[4] - q[1]) * (q[5] - q[2]) + (q[5] - q[2]) * (q[3] - q[0]));
    let best = Infinity, bi = -1;
    for (let sp = 1; sp < B; sp++) { const L = [1e30, 1e30, 1e30, -1e30, -1e30, -1e30], R = L.slice(); let nl = 0, nr = 0;
      for (let j = 0; j < sp; j++) { nl += cnt[j]; for (let k = 0; k < 3; k++) { L[k] = Math.min(L[k], bb[j][k]); L[3 + k] = Math.max(L[3 + k], bb[j][3 + k]); } }
      for (let j = sp; j < B; j++) { nr += cnt[j]; for (let k = 0; k < 3; k++) { R[k] = Math.min(R[k], bb[j][k]); R[3 + k] = Math.max(R[3 + k], bb[j][3 + k]); } }
      const c2 = area(L) * nl + area(R) * nr; if (nl && nr && c2 < best) { best = c2; bi = sp; } }
    if (bi > 0) { let i = lo, j = hi - 1; while (i <= j) { if (bin(order[i]) < bi) i++; else { const tmp = order[i]; order[i] = order[j]; order[j] = tmp; j--; } } split = i; if (split === lo || split === hi) split = lo + (n >> 1); }
  }
  if (split === lo + (n >> 1) && !(cmx[ax] - cmn[ax] > 1e-6)) { /* all centroids equal: median split */ }
  else if (split === lo + (n >> 1)) { const sub = Array.from(order.subarray(lo, hi)).sort((p, q) => cen[p * 3 + ax] - cen[q * 3 + ax]); order.set(sub, lo); }
  build(lo, split); const rgt = build(split, hi); // left child is always id + 1
  nodes[id * 8 + 6] = rgt; nodes[id * 8 + 7] = 0; return id;
}
build(0, NT);
// reorder triangle arrays by BVH order so leaves are contiguous (tri2vn follows)
const tri2vn = Array.from(order, o2 => tri2vnRaw[o2]);
{ const tv = TV.slice(), tl = TL.slice(), ti = TI.slice(); for (let i = 0; i < NT; i++) { const o2 = order[i]; TV.set(tv.subarray(o2 * 9, o2 * 9 + 9), i * 9); TL.set(tl.subarray(o2 * 6, o2 * 6 + 6), i * 6); TI.set(ti.subarray(o2 * 5, o2 * 5 + 5), i * 5); } }
const NB = new Float32Array(new SharedArrayBuffer(nodes.length * 4)); NB.set(nodes);
log('BVH nodes', nodes.length / 8);

// ---- rasterise every triangle into its page (texel -> position, normal); keep the triangle covering the texel centre
const texels = []; // per page: { pos Float32(w*h*3), nrm, valid Uint8 }
const R = new Map();
for (const p of pages.values()) R.set(p.n, { pos: new Float32Array(p.w * p.h * 3), nrm: new Float32Array(p.w * p.h * 3), valid: new Uint8Array(p.w * p.h), cov: new Float32Array(p.w * p.h) });
for (let i = 0; i < NT; i++) {
  const pn = TI[i * 5], p = pages.get(pn), r = R.get(pn); if (!p) continue;
  const u = [0, 1, 2].map(k => TL[i * 6 + k * 2] * p.w - 0.5), v = [0, 1, 2].map(k => TL[i * 6 + k * 2 + 1] * p.h - 0.5);
  const den = (v[1] - v[2]) * (u[0] - u[2]) + (u[2] - u[1]) * (v[0] - v[2]); if (Math.abs(den) < 1e-12) continue;
  const P = [0, 1, 2].map(k => [TV[i * 9 + k * 3], TV[i * 9 + k * 3 + 1], TV[i * 9 + k * 3 + 2]]);
  const e1 = [0, 1, 2].map(k => P[1][k] - P[0][k]), e2 = [0, 1, 2].map(k => P[2][k] - P[0][k]);
  let fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]; const fl = Math.hypot(...fn) || 1; fn = fn.map(x => x / fl);
  const x0 = Math.max(0, Math.floor(Math.min(...u)) - 1), x1 = Math.min(p.w - 1, Math.ceil(Math.max(...u)) + 1), y0 = Math.max(0, Math.floor(Math.min(...v)) - 1), y1 = Math.min(p.h - 1, Math.ceil(Math.max(...v)) + 1);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    let a = ((v[1] - v[2]) * (x - u[2]) + (u[2] - u[1]) * (y - v[2])) / den, b = ((v[2] - v[0]) * (x - u[2]) + (u[0] - u[2]) * (y - v[2])) / den, c = 1 - a - b;
    const inside = Math.min(a, b, c); if (inside < -0.75 * Math.abs(1 / Math.sqrt(Math.abs(den)))) continue; // conservative: texels touching the triangle
    const idx = y * p.w + x; if (r.valid[idx] && r.cov[idx] >= inside) continue;
    // clamp barycentrics into the triangle (texels just outside an edge take the edge point)
    a = Math.max(0, a); b = Math.max(0, b); c = Math.max(0, c); const sb = a + b + c; a /= sb; b /= sb; c /= sb;
    for (let k = 0; k < 3; k++) r.pos[idx * 3 + k] = a * P[0][k] + b * P[1][k] + c * P[2][k];
    // face normal (the engine's vertex normals are smoothed across creases; AO wants the actual surface)
    const vn = [0, 1, 2].map(k => tri2vn[i][k]); const sg = vn[0] * fn[0] + vn[1] * fn[1] + vn[2] * fn[2] < 0 ? -1 : 1;
    for (let k = 0; k < 3; k++) r.nrm[idx * 3 + k] = fn[k] * sg;
    r.valid[idx] = 1; r.cov[idx] = inside;
  }
}
let totalTex = 0; for (const r of R.values()) for (let i = 0; i < r.valid.length; i++) totalTex += r.valid[i];
log('texels to bake', totalTex);

// ---- jobs: flat list of texels, split across workers; results AO (1) + bounce (3) + inside flag
const JP = new Float32Array(new SharedArrayBuffer(totalTex * 6 * 4)), JR = new Float32Array(new SharedArrayBuffer(totalTex * 5 * 4)), JIDX = [];
{ let j = 0; for (const [pn, r] of R) for (let i = 0; i < r.valid.length; i++) if (r.valid[i]) { JP.set(r.pos.subarray(i * 3, i * 3 + 3), j * 6); JP.set(r.nrm.subarray(i * 3, i * 3 + 3), j * 6 + 3); JIDX.push([pn, i]); j++; } }
const pageList = [...pages.values()].map(p => ({ n: p.n, w: p.w, h: p.h, off: p.off }));
let doneW = 0;
const chunk = Math.ceil(totalTex / THREADS);
for (let w = 0; w < THREADS; w++) {
  const wk = new Worker(__filename, { workerData: { TV: TV.buffer, TL: TL.buffer, TI: TI.buffer, NB: NB.buffer, JP: JP.buffer, JR: JR.buffer, pageBuf, pageList, from: w * chunk, to: Math.min(totalTex, (w + 1) * chunk), RAYS, AODIST, BDIST, seed: w + 1 } });
  wk.on('message', (msg) => { if (msg === 'done') { doneW++; if (doneW === THREADS) finish(); } });
  wk.on('error', (e) => { console.error(e); process.exit(1); });
}

function finish() {
  log('ray tracing done');
  fs.mkdirSync(HD, { recursive: true }); if (PREVIEW) fs.mkdirSync(path.join(W, 'lmbake'), { recursive: true });
  const res = new Map(); for (const [pn, r] of R) res.set(pn, { ao: new Float32Array(r.valid.length).fill(-1), b: new Float32Array(r.valid.length * 3), inside: new Uint8Array(r.valid.length) });
  JIDX.forEach(([pn, i], j) => { const q = res.get(pn); q.ao[i] = JR[j * 5]; q.b.set(JR.subarray(j * 5 + 1, j * 5 + 4), i * 3); q.inside[i] = JR[j * 5 + 4] > 0.5 ? 1 : 0; });
  for (const p of pages.values()) {
    const q = res.get(p.n), r = R.get(p.n), N = p.w * p.h;
    // texels inside geometry (rays mostly hit back faces) and uncovered texels take the average of valid neighbours
    const ok = new Uint8Array(N); for (let i = 0; i < N; i++) ok[i] = r.valid[i] && !q.inside[i] ? 1 : 0;
    // smooth AO and bounce within covered texels (3 passes of 3x3, valid-weighted) -> removes ray noise
    let ao = q.ao, bo = q.b;
    for (let pass = 0; pass < 5; pass++) {
      const ao2 = new Float32Array(N), bo2 = new Float32Array(N * 3), ok2 = new Uint8Array(N);
      for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
        let sw = 0, sa = 0, sb0 = 0, sb1 = 0, sb2 = 0; const i0 = y * p.w + x;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= p.w || yy >= p.h) continue; const i = yy * p.w + xx; if (!ok[i]) continue; const wgt = dx || dy ? 1 : 2; sw += wgt; sa += ao[i] * wgt; sb0 += bo[i * 3] * wgt; sb1 += bo[i * 3 + 1] * wgt; sb2 += bo[i * 3 + 2] * wgt; }
        if (sw) { ao2[i0] = sa / sw; bo2[i0 * 3] = sb0 / sw; bo2[i0 * 3 + 1] = sb1 / sw; bo2[i0 * 3 + 2] = sb2 / sw; ok2[i0] = r.valid[i0] || ok[i0] ? 1 : 0; }
      }
      ao = ao2; bo = bo2; for (let i = 0; i < N; i++) ok[i] = ok2[i] && r.valid[i] ? 1 : ok[i];
    }
    const src = p.rgba, out = Buffer.from(src);
    for (let i = 0; i < N; i++) {
      if (!r.valid[i] || !ok[i]) continue;
      const vis = Math.min(1, Math.max(0, ao[i])), dark = 1 - AO * (1 - vis);
      for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.max(0, Math.min(255, Math.round(src[i * 4 + k] * dark + BOUNCE * bo[i * 3 + k])));
    }
    // padding texels (no triangle): copy the nearest baked neighbour's ratio so bilinear filtering at chart edges matches
    fs.writeFileSync(path.join(HD, `${LVL}_LX_${p.n}.png`), t.pngEncode(p.w, p.h, out));
    if (PREVIEW) { fs.writeFileSync(path.join(W, 'lmbake', `${LVL}_LX_${p.n}_before.png`), t.pngEncode(p.w, p.h, src)); fs.writeFileSync(path.join(W, 'lmbake', `${LVL}_LX_${p.n}_after.png`), t.pngEncode(p.w, p.h, out)); }
  }
  log('wrote', pages.size, 'lightmaps to', HD);
}

// ================= worker: ray tracing =================
function worker() {
  const d = workerData, TV = new Float32Array(d.TV), TL = new Float32Array(d.TL), TI = new Float32Array(d.TI), NB = new Float32Array(d.NB);
  const JP = new Float32Array(d.JP), JR = new Float32Array(d.JR), PG = new Uint8Array(d.pageBuf);
  const pmap = new Map(d.pageList.map(p => [p.n, p]));
  let seed = d.seed * 2654435761 >>> 0; const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
  const stack = new Int32Array(128);
  let hitT = 0, hitI = -1, hitU = 0, hitV = 0, hitBack = false, folT = 1e9, backT = 1e9;
  function trace(ox, oy, oz, dx, dy, dz, tmax) {
    hitT = tmax; hitI = -1; folT = 1e9; backT = 1e9;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz; let sp = 0; stack[sp++] = 0;
    while (sp) {
      const n = stack[--sp], b = n * 8;
      let t1 = (NB[b] - ox) * ix, t2 = (NB[b + 3] - ox) * ix, tn = Math.min(t1, t2), tf = Math.max(t1, t2);
      t1 = (NB[b + 1] - oy) * iy; t2 = (NB[b + 4] - oy) * iy; tn = Math.max(tn, Math.min(t1, t2)); tf = Math.min(tf, Math.max(t1, t2));
      t1 = (NB[b + 2] - oz) * iz; t2 = (NB[b + 5] - oz) * iz; tn = Math.max(tn, Math.min(t1, t2)); tf = Math.min(tf, Math.max(t1, t2));
      if (tf < Math.max(tn, 0) || tn > hitT) continue;
      const cnt = NB[b + 7], first = NB[b + 6];
      if (cnt === 0) { stack[sp++] = first; stack[sp++] = n + 1; continue; } // inner: [6] = right child, left = n + 1
      for (let i = first; i < first + cnt; i++) {
        const o = i * 9, e1x = TV[o + 3] - TV[o], e1y = TV[o + 4] - TV[o + 1], e1z = TV[o + 5] - TV[o + 2], e2x = TV[o + 6] - TV[o], e2y = TV[o + 7] - TV[o + 1], e2z = TV[o + 8] - TV[o + 2];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-9 && det < 1e-9) continue;
        const inv = 1 / det, sx = ox - TV[o], sy = oy - TV[o + 1], sz = oz - TV[o + 2], u = (sx * px + sy * py + sz * pz) * inv; if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = (dx * qx + dy * qy + dz * qz) * inv; if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv; if (tt <= 0.02 || tt >= hitT) continue;
        if (det < 0) { if (tt < backT) backT = tt; continue; } // seen from behind: underlayers, far sides -> not a blocker
        if (TI[i * 5 + 4] > 0.5) { if (tt < folT) folT = tt; continue; } // foliage: partial occluder, rays pass through
        hitT = tt; hitI = i; hitU = u; hitV = v; hitBack = det < 0;
      }
    }
  }
  for (let j = d.from; j < d.to; j++) {
    const px = JP[j * 6], py = JP[j * 6 + 1], pz = JP[j * 6 + 2]; let nx = JP[j * 6 + 3], ny = JP[j * 6 + 4], nz = JP[j * 6 + 5];
    // tangent frame
    const ax = Math.abs(nx) < 0.9 ? 1 : 0, ay = ax ? 0 : 1; let tx = ny * 0 - nz * ay, ty = nz * ax - nx * 0, tz = nx * ay - ny * ax; const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    let occ = 0, br = 0, bg = 0, bb = 0, back = 0, front = 0;
    const ox = px + nx * 0.03, oy = py + ny * 0.03, oz = pz + nz * 0.03;
    for (let r = 0; r < d.RAYS; r++) {
      const u1 = (r + rnd()) / d.RAYS, u2 = rnd(), rr = Math.sqrt(u1), ph = 6.2831853 * u2;
      const lx = rr * Math.cos(ph), ly = rr * Math.sin(ph), lz = Math.sqrt(Math.max(0, 1 - u1));
      const dx = tx * lx + bx * ly + nx * lz, dy = ty * lx + by * ly + ny * lz, dz = tz * lx + bz * ly + nz * lz;
      trace(ox, oy, oz, dx, dy, dz, d.BDIST);
      if (backT < 0.6 && (hitI < 0 || backT < hitT)) back++;
      if (folT < d.AODIST && (hitI < 0 || folT < hitT)) occ += 0.3 * (1 - folT / d.AODIST);
      if (hitI < 0) continue;
      // which side was hit: dot(ray, face normal) > 0 -> back face (we are behind / inside a surface)
      const o = hitI * 9, e1x = TV[o + 3] - TV[o], e1y = TV[o + 4] - TV[o + 1], e1z = TV[o + 5] - TV[o + 2], e2x = TV[o + 6] - TV[o], e2y = TV[o + 7] - TV[o + 1], e2z = TV[o + 8] - TV[o + 2];
      const fnx = e1y * e2z - e1z * e2y, fny = e1z * e2x - e1x * e2z, fnz = e1x * e2y - e1y * e2x;
      const isBack = dx * fnx + dy * fny + dz * fnz > 0;
      if (hitT < d.AODIST) { occ += 1 - hitT / d.AODIST; front++; }
      // bounce: hit surface's original lightmap x its colour
      const pg = pmap.get(TI[hitI * 5]); if (!pg) continue;
      const w0 = 1 - hitU - hitV, lu = w0 * TL[hitI * 6] + hitU * TL[hitI * 6 + 2] + hitV * TL[hitI * 6 + 4], lv = w0 * TL[hitI * 6 + 1] + hitU * TL[hitI * 6 + 3] + hitV * TL[hitI * 6 + 5];
      const x = Math.min(pg.w - 1, Math.max(0, Math.floor(lu * pg.w))), y = Math.min(pg.h - 1, Math.max(0, Math.floor(lv * pg.h))), q = pg.off + (y * pg.w + x) * 4;
      br += PG[q] * TI[hitI * 5 + 1]; bg += PG[q + 1] * TI[hitI * 5 + 2]; bb += PG[q + 2] * TI[hitI * 5 + 3];
    }
    JR[j * 5] = 1 - occ / d.RAYS; JR[j * 5 + 1] = br / d.RAYS; JR[j * 5 + 2] = bg / d.RAYS; JR[j * 5 + 3] = bb / d.RAYS;
    JR[j * 5 + 4] = back > d.RAYS * 0.4 ? 1 : 0;
  }
  parentPort.postMessage('done');
}
