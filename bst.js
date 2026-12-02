#!/usr/bin/env node
// BloodRayne level geometry (.BST in PCSET.POD MODELS\): read, write, glTF bridge.
//   node bst.js info   <LEVEL.BST>
//   node bst.js export <LEVEL.BST> <out.gltf>                 textures from work\orig\ART copied next to it
//   node bst.js import <original LEVEL.BST> <edited.glb|gltf> <out.BST>
//
// Format (reverse engineered, version 17; all 43 stock levels rebuild byte-identical):
//  0x00 u32 17 ... 0x6C u32 materialCount, 0x70 materials (248 bytes each, same block as SMB/BFM)
//  ... lights, lightmap list (<LEVEL>_lx_N.tif = PCART2 lightmaps), scene node groups, collision/BSP,
//      AI path nodes  -> kept verbatim
//  Scene node record (64 bytes, preceded by u32 material index): char name[32], u32 flags, f32 bbox[6]
//      one node per render chunk, same order as the chunk table
//  Chunk table: N x {u32 2, u32 byteSize, u32 vfmt, u32 nVerts, u32 nTris, u32 ?, u32 1}
//  then for each chunk: vertices, u16 triangles  (runs to EOF)
//   vfmt 6 = 76 bytes: pos3 normal3 uv2 tangent3 binormal3 lightmapUV2 lightDir3
//   vfmt 2 = 32 bytes: pos3 u32 color[3] uv2   (test room only)
//  Coordinates: left-handed, Y up.
'use strict';
const fs = require('fs'), path = require('path');
const VSIZE = { 2: 32, 6: 76 };

function findTable(b) {
  for (let s = 0x70; s + 28 <= b.length; s += 2) {
    if (b.readUInt32LE(s) !== 2) continue;
    let o = s; const H = [];
    while (o + 28 <= b.length && b.readUInt32LE(o) === 2) {
      const h = [0, 1, 2, 3, 4, 5, 6].map(k => b.readUInt32LE(o + k * 4)), vs = VSIZE[h[2]];
      if (!vs || !h[3] || h[1] !== h[3] * vs + h[4] * 6) break;
      H.push(h); o += 28;
    }
    if (H.length && o + H.reduce((a, h) => a + h[1], 0) === b.length) return { start: s, H, data: o };
  }
  throw new Error('chunk table not found');
}

function readBST(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32LE(0) !== 17) throw new Error('unexpected BST version ' + b.readUInt32LE(0));
  const nMat = b.readUInt32LE(0x6c), materials = [];
  for (let i = 0; i < nMat; i++) materials.push(b.toString('latin1', 0x70 + i * 248 + 36, 0x70 + i * 248 + 104).split('\0')[0]);
  const t = findTable(b), chunks = [];
  let p = t.data;
  for (const h of t.H) {
    const vs = VSIZE[h[2]], verts = [], tris = [];
    for (let v = 0; v < h[3]; v++) {
      const o = p + v * vs, f = (q) => b.readFloatLE(o + q * 4);
      if (h[2] === 6) verts.push({ p: [f(0), f(1), f(2)], normal: [f(3), f(4), f(5)], uv: [f(6), f(7)], tangent: [f(8), f(9), f(10)], binormal: [f(11), f(12), f(13)], lm: [f(14), f(15)], ldir: [f(16), f(17), f(18)] });
      else verts.push({ p: [f(0), f(1), f(2)], raw: Buffer.from(b.subarray(o + 12, o + 24)), uv: [f(6), f(7)] });
    }
    const t0 = p + h[3] * vs;
    for (let k = 0; k < h[4]; k++) tris.push([0, 1, 2].map(q => b.readUInt16LE(t0 + k * 6 + q * 2)));
    chunks.push({ vfmt: h[2], hdr: h, verts, tris });
    p += h[1];
  }
  // node records: in file order, the k-th record whose bbox matches chunk k
  const tol = (a, c) => Math.abs(a - c) <= 0.02 + Math.abs(c) * 1e-4;
  const bbox = (c) => [0, 1, 2].map(k => Math.min(...c.verts.map(v => v.p[k]))).concat([0, 1, 2].map(k => Math.max(...c.verts.map(v => v.p[k]))));
  let k = 0, cb = chunks.length ? bbox(chunks[0]) : null;
  for (let o = 0x70 + nMat * 248 + 4; o + 64 <= t.start && k < chunks.length; o += 2) {
    if (b[o] < 0x20 || b[o] > 0x7e) continue;
    let ok = true; for (let q = 0; q < 6; q++) if (!tol(b.readFloatLE(o + 36 + q * 4), cb[q])) { ok = false; break; }
    if (!ok) continue;
    Object.assign(chunks[k], { node: o, name: b.toString('latin1', o, o + 32).split('\0')[0], material: b.readUInt32LE(o - 4) });
    k++; if (k < chunks.length) cb = bbox(chunks[k]); o += 62;
  }
  if (k !== chunks.length) throw new Error(`only ${k}/${chunks.length} chunks matched to scene nodes`);
  const lvl = path.basename(file).replace(/\.bst$/i, '').toUpperCase(), lmNums = new Set();
  for (const mm of b.toString('latin1', 0, t.start).toUpperCase().matchAll(/_LX_(\d+)\.TIF/g)) lmNums.add(+mm[1]);
  const lightmaps = [...lmNums].sort((x, y) => x - y).map(n => `${lvl}_LX_${n}`);
  return { raw: b, prefixEnd: t.start, materials, lightmaps, chunks };
}

function writeBST(model) {
  const head = Buffer.from(model.raw.subarray(0, model.prefixEnd));
  const parts = [head], tbl = Buffer.alloc(model.chunks.length * 28), data = [];
  model.chunks.forEach((c, i) => {
    const vs = VSIZE[c.vfmt], nv = c.verts.length, nt = c.tris.length;
    if (nv > 65535) throw new Error(`chunk ${i} (${c.name}): ${nv} vertices, max 65535`);
    [2, nv * vs + nt * 6, c.vfmt, nv, nt, c.hdr[5], c.hdr[6]].forEach((x, k) => tbl.writeUInt32LE(x >>> 0, i * 28 + k * 4));
    const vb = Buffer.alloc(nv * vs);
    c.verts.forEach((v, j) => {
      const o = j * vs, w = (q, x) => vb.writeFloatLE(x, o + q * 4);
      if (c.vfmt === 6) [...v.p, ...v.normal, ...v.uv, ...v.tangent, ...v.binormal, ...v.lm, ...v.ldir].forEach((x, q) => w(q, x));
      else { v.p.forEach((x, q) => w(q, x)); v.raw.copy(vb, o + 12); v.uv.forEach((x, q) => w(6 + q, x)); }
    });
    const ib = Buffer.alloc(nt * 6); c.tris.forEach((t, j) => t.forEach((x, q) => ib.writeUInt16LE(x, j * 6 + q * 2)));
    data.push(vb, ib);
    if (c.modified) { // refresh the scene node's bounding box
      const bb = [0, 1, 2].map(k => Math.min(...c.verts.map(v => v.p[k]))).concat([0, 1, 2].map(k => Math.max(...c.verts.map(v => v.p[k]))));
      bb.forEach((x, k) => head.writeFloatLE(x, c.node + 36 + k * 4));
    }
  });
  return Buffer.concat([...parts, tbl, ...data]);
}

// ---------- glTF ----------
const mirror = (v) => [-v[0], v[1], v[2]];
const chunkName = (c, i) => `${String(i).padStart(4, '0')}_${(c.name || 'chunk').replace(/[^\w\-]/g, '_')}`;

function exportGltf(bstFile, out, artDir) {
  const m = readBST(bstFile), bin = [], views = [], accessors = []; let len = 0;
  const add = (typed, type, comp, count, target, extra) => {
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength), pad = (4 - len % 4) % 4;
    if (pad) { bin.push(Buffer.alloc(pad)); len += pad; }
    views.push({ buffer: 0, byteOffset: len, byteLength: buf.length, ...(target ? { target } : {}) }); bin.push(buf); len += buf.length;
    accessors.push({ bufferView: views.length - 1, componentType: comp, count, type, ...(extra || {}) }); return accessors.length - 1;
  };
  const images = [], materials = m.materials.map((t) => {
    const png = path.basename(t).replace(/\.(tif|tga)$/i, '.png'), src = artDir && path.join(artDir, png.toUpperCase());
    const mat = { name: t, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.9 } };
    if (src && fs.existsSync(src)) { fs.copyFileSync(src, path.join(path.dirname(out), png)); images.push({ uri: png }); mat.pbrMetallicRoughness.baseColorTexture = { index: images.length - 1 }; }
    return mat;
  });
  const nodes = [], meshes = [];
  m.chunks.forEach((c, i) => {
    const n = c.verts.length, P = new Float32Array(n * 3), N = new Float32Array(n * 3), UV = new Float32Array(n * 2), LM = new Float32Array(n * 2);
    c.verts.forEach((v, k) => { P.set(mirror(v.p), k * 3); N.set(v.normal ? mirror(v.normal) : [0, 1, 0], k * 3); UV.set(v.uv, k * 2); LM.set(v.lm || [0, 0], k * 2); });
    const IX = new Uint16Array(c.tris.length * 3); c.tris.forEach((t, k) => IX.set([t[0], t[2], t[1]], k * 3));
    const mn = [0, 1, 2].map(k => Math.min(...[...Array(n)].map((_, q) => P[q * 3 + k]))), mx = [0, 1, 2].map(k => Math.max(...[...Array(n)].map((_, q) => P[q * 3 + k])));
    meshes.push({ name: chunkName(c, i), primitives: [{ attributes: { POSITION: add(P, 'VEC3', 5126, n, 34962, { min: mn, max: mx }), NORMAL: add(N, 'VEC3', 5126, n, 34962), TEXCOORD_0: add(UV, 'VEC2', 5126, n, 34962), TEXCOORD_1: add(LM, 'VEC2', 5126, n, 34962) },
      indices: add(IX, 'SCALAR', 5123, IX.length, 34963), material: c.material }] });
    nodes.push({ name: chunkName(c, i), mesh: i });
  });
  const gl = { asset: { version: '2.0', generator: 'BloodRayne Remaster Kit' }, scene: 0, scenes: [{ name: path.basename(bstFile), nodes: nodes.map((_, i) => i) }], nodes, meshes, materials,
    textures: images.map((_, i) => ({ source: i })), images, buffers: [{ uri: path.basename(out).replace(/\.gltf$/i, '.bin'), byteLength: len }], bufferViews: views, accessors };
  fs.writeFileSync(out.replace(/\.gltf$/i, '.bin'), Buffer.concat(bin)); fs.writeFileSync(out, JSON.stringify(gl));
  return m.chunks.length;
}

function importGltf(bstFile, gltfFile, out, log = console.log) {
  const { loadGltf, tangents } = require('./gltf.js');
  const m = readBST(bstFile), { gl, read } = loadGltf(gltfFile);
  const parent = []; gl.nodes.forEach((n, i) => (n.children || []).forEach(c => { parent[c] = i; }));
  const trs = (n) => { if (n.matrix) return n.matrix; const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0, 2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, t[0], t[1], t[2], 1]; };
  const mul = (a, c) => { const r = new Array(16).fill(0); for (let i = 0; i < 4; i++) for (let q = 0; q < 4; q++) for (let k = 0; k < 4; k++) r[i * 4 + q] += a[k * 4 + q] * c[i * 4 + k]; return r; };
  const world = []; const W = (i) => world[i] || (world[i] = parent[i] === undefined ? trs(gl.nodes[i]) : mul(W(parent[i]), trs(gl.nodes[i])));
  const norm = (a) => { const l = Math.hypot(...a); return l ? a.map(x => x / l) : a; };
  const seen = new Set(); let n = 0;
  gl.nodes.forEach((node, ni) => {
    if (node.mesh === undefined) return;
    const mm = /^(\d+)_/.exec(node.name); if (!mm) throw new Error(`object "${node.name}" must keep its NNNN_ prefix`);
    const idx = +mm[1], c = m.chunks[idx]; if (!c) throw new Error(`${node.name}: no chunk #${idx}`);
    if (c.vfmt !== 6) throw new Error(`${node.name}: only bump-mapped (vfmt 6) chunks can be imported`);
    if (seen.has(idx)) throw new Error(`two objects map to chunk #${idx}`); seen.add(idx);
    const M = W(ni), verts = [], tris = [];
    for (const prim of gl.meshes[node.mesh].primitives) {
      const a = prim.attributes, P = read(a.POSITION), N = a.NORMAL !== undefined ? read(a.NORMAL) : null, UV = a.TEXCOORD_0 !== undefined ? read(a.TEXCOORD_0) : null, LM = a.TEXCOORD_1 !== undefined ? read(a.TEXCOORD_1) : null;
      const base = verts.length;
      P.forEach((p, k) => {
        const wp = [0, 1, 2].map(r => M[r] * p[0] + M[4 + r] * p[1] + M[8 + r] * p[2] + M[12 + r]);
        const wn = N ? norm([0, 1, 2].map(r => M[r] * N[k][0] + M[4 + r] * N[k][1] + M[8 + r] * N[k][2])) : [0, 1, 0];
        verts.push({ p: mirror(wp), normal: mirror(wn), uv: UV ? UV[k] : [0, 0], lm: LM ? LM[k] : [0, 0], ldir: mirror(wn) });
      });
      const IX = prim.indices !== undefined ? read(prim.indices) : [...Array(P.length).keys()];
      for (let k = 0; k + 2 < IX.length; k += 3) tris.push([base + IX[k], base + IX[k + 2], base + IX[k + 1]]);
    }
    tangents(verts, tris);
    Object.assign(c, { verts, tris, modified: true }); n++;
  });
  log(`  replaced ${n} chunks, kept ${m.chunks.length - n}`);
  fs.writeFileSync(out, writeBST(m));
  return n;
}

module.exports = { readBST, writeBST, exportGltf, importGltf, VSIZE };
if (require.main === module) {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === 'info') {
    const m = readBST(a), tris = m.chunks.reduce((s, c) => s + c.tris.length, 0);
    console.log(`${m.chunks.length} chunks, ${tris} triangles, ${m.materials.length} materials, lightmaps: ${m.lightmaps.join(' ')}`);
    const by = {}; m.chunks.forEach(c => { by[c.material] = (by[c.material] || 0) + c.tris.length; });
    Object.entries(by).sort((x, y) => y[1] - x[1]).slice(0, 15).forEach(([k, t]) => console.log(`  ${String(t).padStart(7)} tris  ${m.materials[k]}`));
  } else if (cmd === 'export') console.log(`wrote ${b} (${exportGltf(a, b, c || path.join(__dirname, 'work', 'orig', 'ART'))} chunks)`);
  else if (cmd === 'import') { importGltf(a, b, c); console.log('wrote', c); }
  else console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 5).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
}
