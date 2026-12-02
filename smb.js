#!/usr/bin/env node
// BloodRayne static models / props (.SMB in PCMODEL.POD MODELS\): read, write, glTF bridge.
//   node smb.js info   <X.SMB>
//   node smb.js export <X.SMB> <out.gltf>                   (textures: PNGs from work\orig\ART copied next to it)
//   node smb.js import <original X.SMB> <edited.glb|gltf> <out.SMB>
//   node smb.js render <X.SMB> <out.png> [front|side|top]
//
// Format (reverse engineered; all 1097 stock files parse to EOF and rebuild byte-identical):
//  u32 version=4, u32 3, u32 objectCount, u32 0, f32 50.0
//  per object:
//   char name[32] (garbage after the NUL is preserved), u32 visible (1 render, 0 collision-only), u32 nVerts,
//   u32 1, u32 nTris, u32 compact
//   material (248 bytes): f32[8] (1,1,32,..) + 3 x {u32, char texture[68]} (diffuse, bump, gloss)
//   if nVerts == 0: nothing more
//   compact == 0: {u32 2, u32 byteSize, u32 vfmt, u32 nVerts, u32 nTris, u32 ?, u32 1} vertices, u16 tris, f32 bbox[6]
//   compact == 1: vertices (vfmt 1), u16 tris   (no header, no bbox)
//   vfmt 1 = 32-byte vertex: pos3 normal3 uv2
//   vfmt 6 = 76-byte vertex: pos3 normal3 uv2 tangent3 binormal3 f32[5]=0 (bump-mapped)
//  Coordinates: left-handed, Y up (same as characters).
'use strict';
const fs = require('fs'), path = require('path');
const VSIZE = { 1: 32, 6: 76 };

function readSMB(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32LE(0) !== 4) throw new Error('unexpected SMB version ' + b.readUInt32LE(0));
  const n = b.readUInt32LE(8), objects = [];
  let o = 0x14;
  for (let i = 0; i < n; i++) {
    const rawName = Buffer.from(b.subarray(o, o + 32)), name = rawName.toString('latin1').split('\0')[0];
    const [visible, nv, m, nt, compact] = [0, 1, 2, 3, 4].map(k => b.readUInt32LE(o + 32 + k * 4));
    if (m !== 1) throw new Error(`object ${i}: material count ${m}`);
    const material = Buffer.from(b.subarray(o + 52, o + 300));
    const textures = [0, 1, 2].map(k => material.toString('latin1', 36 + k * 72, 104 + k * 72).split('\0')[0]);
    o += 300;
    const obj = { name, rawName, visible, compact, material, textures, vfmt: 1, hdr: null, verts: [], tris: [] };
    if (nv) {
      let v0;
      if (!compact) { obj.hdr = [0, 1, 2, 3, 4, 5, 6].map(k => b.readUInt32LE(o + k * 4)); obj.vfmt = obj.hdr[2]; v0 = o + 28; }
      else v0 = o;
      const vs = VSIZE[obj.vfmt]; if (!vs) throw new Error(`object ${i}: unknown vertex format ${obj.vfmt}`);
      for (let k = 0; k < nv; k++) {
        const f = (q) => b.readFloatLE(v0 + k * vs + q * 4), v = { p: [f(0), f(1), f(2)], normal: [f(3), f(4), f(5)], uv: [f(6), f(7)] };
        if (obj.vfmt === 6) { v.tangent = [f(8), f(9), f(10)]; v.binormal = [f(11), f(12), f(13)]; v.extra = [f(14), f(15), f(16), f(17), f(18)]; }
        obj.verts.push(v);
      }
      const t0 = v0 + nv * vs;
      for (let k = 0; k < nt; k++) obj.tris.push([0, 1, 2].map(q => b.readUInt16LE(t0 + k * 6 + q * 2)));
      o = t0 + nt * 6 + (compact ? 0 : 24);
    }
    objects.push(obj);
  }
  if (o !== b.length) throw new Error(`trailing data at ${o}`);
  return { header: Buffer.from(b.subarray(0, 0x14)), objects };
}

function writeSMB(model) {
  const out = [Buffer.from(model.header)];
  out[0].writeUInt32LE(model.objects.length, 8);
  for (const obj of model.objects) {
    const nv = obj.verts.length, nt = obj.tris.length, vs = VSIZE[obj.vfmt];
    if (nv > 65535) throw new Error(`${obj.name}: ${nv} vertices (max 65535 per object)`);
    const h = Buffer.alloc(52); obj.rawName.copy(h, 0, 0, 32);
    [obj.visible, nv, 1, nt, obj.compact].forEach((x, k) => h.writeUInt32LE(x, 32 + k * 4));
    out.push(h, obj.material);
    if (!nv) continue;
    if (!obj.compact) {
      const ch = Buffer.alloc(28), hd = obj.hdr || [2, 0, obj.vfmt, 0, 0, 0, 1];
      [2, nv * vs + nt * 6, obj.vfmt, nv, nt, hd[5], hd[6]].forEach((x, k) => ch.writeUInt32LE(x, k * 4));
      out.push(ch);
    }
    const vb = Buffer.alloc(nv * vs);
    obj.verts.forEach((v, i) => {
      const vals = [...v.p, ...v.normal, ...v.uv];
      if (obj.vfmt === 6) vals.push(...(v.tangent || [0, 0, 0]), ...(v.binormal || [0, 0, 0]), ...(v.extra || [0, 0, 0, 0, 0]));
      vals.forEach((x, q) => vb.writeFloatLE(x, i * vs + q * 4));
    });
    const ib = Buffer.alloc(nt * 6); obj.tris.forEach((t, i) => t.forEach((x, q) => ib.writeUInt16LE(x, i * 6 + q * 2)));
    out.push(vb, ib);
    if (!obj.compact) {
      const bb = Buffer.alloc(24);
      [0, 1, 2].map(k => Math.min(...obj.verts.map(v => v.p[k]))).concat([0, 1, 2].map(k => Math.max(...obj.verts.map(v => v.p[k])))).forEach((x, k) => bb.writeFloatLE(x, k * 4));
      out.push(bb);
    }
  }
  return Buffer.concat(out);
}

// ---------- glTF ----------
const mirror = (v) => [-v[0], v[1], v[2]];
const exportName = (obj, i) => `${String(i).padStart(2, '0')}_${obj.name.replace(/[^\w\-]/g, '_') || 'object'}${obj.visible ? '' : '_COLLISION'}`;

function exportGltf(smbFile, out, artDir) {
  const model = readSMB(smbFile), bin = [], views = [], accessors = [];
  let len = 0;
  const add = (typed, type, comp, count, target, extra) => {
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength), pad = (4 - len % 4) % 4;
    if (pad) { bin.push(Buffer.alloc(pad)); len += pad; }
    views.push({ buffer: 0, byteOffset: len, byteLength: buf.length, ...(target ? { target } : {}) }); bin.push(buf); len += buf.length;
    accessors.push({ bufferView: views.length - 1, componentType: comp, count, type, ...(extra || {}) }); return accessors.length - 1;
  };
  const texList = [], matIdx = new Map();
  const material = (tex) => {
    const key = (tex || '').toUpperCase(); if (matIdx.has(key)) return matIdx.get(key);
    let m = { name: key || 'untextured', pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 } };
    if (tex) {
      const png = path.basename(tex).replace(/\.(tif|tga)$/i, '.png'), src = artDir && path.join(artDir, png.toUpperCase());
      if (src && fs.existsSync(src)) fs.copyFileSync(src, path.join(path.dirname(out), png));
      texList.push(png); m.pbrMetallicRoughness.baseColorTexture = { index: texList.length - 1 };
    }
    const all = (exportGltf.mats = exportGltf.mats || []); all.push(m); matIdx.set(key, all.length - 1); return all.length - 1;
  };
  exportGltf.mats = [];
  const nodes = [], meshes = [];
  model.objects.forEach((obj, i) => {
    const nm = exportName(obj, i);
    if (!obj.verts.length) { nodes.push({ name: nm }); return; }
    const n = obj.verts.length, P = new Float32Array(n * 3), N = new Float32Array(n * 3), UV = new Float32Array(n * 2);
    obj.verts.forEach((v, k) => { P.set(mirror(v.p), k * 3); N.set(mirror(v.normal), k * 3); UV.set(v.uv, k * 2); });
    const IX = new Uint16Array(obj.tris.length * 3); obj.tris.forEach((t, k) => IX.set([t[0], t[2], t[1]], k * 3));
    const mn = [0, 1, 2].map(k => Math.min(...[...Array(n)].map((_, q) => P[q * 3 + k]))), mx = [0, 1, 2].map(k => Math.max(...[...Array(n)].map((_, q) => P[q * 3 + k])));
    meshes.push({ name: nm, primitives: [{ attributes: { POSITION: add(P, 'VEC3', 5126, n, 34962, { min: mn, max: mx }), NORMAL: add(N, 'VEC3', 5126, n, 34962), TEXCOORD_0: add(UV, 'VEC2', 5126, n, 34962) },
      indices: add(IX, 'SCALAR', 5123, IX.length, 34963), material: material(obj.textures[0]) }] });
    nodes.push({ name: nm, mesh: meshes.length - 1 });
  });
  const gl = { asset: { version: '2.0', generator: 'BloodRayne Remaster Kit' }, scene: 0, scenes: [{ name: path.basename(smbFile), nodes: nodes.map((_, i) => i) }],
    nodes, meshes, materials: exportGltf.mats, textures: texList.map((_, i) => ({ source: i })), images: texList.map(uri => ({ uri })),
    buffers: [{ uri: path.basename(out).replace(/\.gltf$/i, '.bin'), byteLength: len }], bufferViews: views, accessors };
  fs.writeFileSync(out.replace(/\.gltf$/i, '.bin'), Buffer.concat(bin));
  fs.writeFileSync(out, JSON.stringify(gl, null, 1));
  return model.objects.length;
}

function importGltf(smbFile, gltfFile, out, log = console.log) {
  const { loadGltf, tangents } = require('./gltf.js');
  const model = readSMB(smbFile), { gl, read } = loadGltf(gltfFile);
  // node world transforms (props are unskinned, so object transforms must be applied)
  const parent = []; gl.nodes.forEach((n, i) => (n.children || []).forEach(c => { parent[c] = i; }));
  const trs = (n) => { if (n.matrix) return n.matrix; const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0, 2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, t[0], t[1], t[2], 1]; };
  const mul = (a, b) => { const r = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let q = 0; q < 4; q++) for (let k = 0; k < 4; k++) r[c * 4 + q] += a[k * 4 + q] * b[c * 4 + k]; return r; };
  const world = []; const W = (i) => world[i] || (world[i] = parent[i] === undefined ? trs(gl.nodes[i]) : mul(W(parent[i]), trs(gl.nodes[i])));
  const norm = (a) => { const l = Math.hypot(...a); return l ? a.map(x => x / l) : a; };
  const seen = new Set(); let replaced = 0;
  gl.nodes.forEach((node, ni) => {
    if (node.mesh === undefined) return;
    const m = /^(\d+)_/.exec(node.name); if (!m) throw new Error(`object "${node.name}" must keep its NN_ prefix from the export`);
    const idx = +m[1], obj = model.objects[idx]; if (!obj) throw new Error(`${node.name}: no object #${idx} in the original`);
    if (seen.has(idx)) throw new Error(`two objects map to #${idx} - join them`); seen.add(idx);
    const M = W(ni), verts = [], tris = [];
    for (const prim of gl.meshes[node.mesh].primitives) {
      const P = read(prim.attributes.POSITION), N = prim.attributes.NORMAL !== undefined ? read(prim.attributes.NORMAL) : null, UV = prim.attributes.TEXCOORD_0 !== undefined ? read(prim.attributes.TEXCOORD_0) : null;
      const base = verts.length;
      P.forEach((p, k) => {
        const wp = [0, 1, 2].map(r => M[r] * p[0] + M[4 + r] * p[1] + M[8 + r] * p[2] + M[12 + r]);
        const wn = N ? norm([0, 1, 2].map(r => M[r] * N[k][0] + M[4 + r] * N[k][1] + M[8 + r] * N[k][2])) : [0, 1, 0];
        verts.push({ p: mirror(wp), normal: mirror(wn), uv: UV ? UV[k] : [0, 0] });
      });
      const IX = prim.indices !== undefined ? read(prim.indices) : [...Array(P.length).keys()];
      for (let k = 0; k + 2 < IX.length; k += 3) tris.push([base + IX[k], base + IX[k + 2], base + IX[k + 1]]);
    }
    if (verts.length > 65535) throw new Error(`${node.name}: ${verts.length} vertices (max 65535 per object)`);
    if (obj.vfmt === 6) tangents(verts, tris);
    log(`  ${node.name.padEnd(34)} ${obj.verts.length}v/${obj.tris.length}t -> ${verts.length}v/${tris.length}t`);
    Object.assign(obj, { verts, tris }); replaced++;
  });
  fs.writeFileSync(out, writeSMB(model));
  return { replaced, kept: model.objects.length - seen.size };
}

function render(smbFile, out, view = 'front', size = 640) {
  const { pngEncode } = require('./brtool.js');
  const model = readSMB(smbFile), proj = (p) => view === 'side' ? [p[2], p[1], -p[0]] : view === 'top' ? [p[0], -p[2], p[1]] : p;
  const objs = model.objects.filter(o => o.visible && o.verts.length);
  const P = objs.flatMap(o => o.verts.map(v => proj(v.p))), mn = [0, 1].map(k => Math.min(...P.map(p => p[k]))), mx = [0, 1].map(k => Math.max(...P.map(p => p[k])));
  const sc = size * 0.9 / Math.max(mx[0] - mn[0], mx[1] - mn[1], 1e-6), img = Buffer.alloc(size * size * 4), zb = new Float32Array(size * size).fill(-1e9);
  for (let i = 0; i < size * size; i++) { img.fill(40, i * 4, i * 4 + 3); img[i * 4 + 3] = 255; }
  objs.forEach((o, oi) => {
    const hue = [(oi * 97) % 255, (oi * 57 + 80) % 255, (oi * 31 + 160) % 255];
    for (const t of o.tris) {
      const q = t.map(i => { const p = proj(o.verts[i].p); return [(p[0] - (mn[0] + mx[0]) / 2) * sc + size / 2, size / 2 - (p[1] - (mn[1] + mx[1]) / 2) * sc, p[2]]; });
      const nn = t.map(i => proj(o.verts[i].normal)).reduce((a, x) => a.map((y, k) => y + x[k]), [0, 0, 0]), nl = Math.hypot(...nn) || 1;
      const sh = Math.max(0.15, (nn[0] * 0.4 + nn[1] * 0.5 + nn[2] * 0.75) / nl);
      const [a, b, d] = q, area = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]); if (!area) continue;
      for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1], d[1]))); y <= Math.min(size - 1, Math.ceil(Math.max(a[1], b[1], d[1]))); y++)
        for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], d[0]))); x <= Math.min(size - 1, Math.ceil(Math.max(a[0], b[0], d[0]))); x++) {
          const w0 = ((b[0] - x) * (d[1] - y) - (b[1] - y) * (d[0] - x)) / area, w1 = ((d[0] - x) * (a[1] - y) - (d[1] - y) * (a[0] - x)) / area, w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * a[2] + w1 * b[2] + w2 * d[2], i = y * size + x; if (z < zb[i]) continue; zb[i] = z;
          for (let k = 0; k < 3; k++) img[i * 4 + k] = Math.min(255, hue[k] * 0.35 + 165 * sh);
        }
    }
  });
  fs.writeFileSync(out, pngEncode(size, size, img));
}

module.exports = { readSMB, writeSMB, exportGltf, importGltf, render };
if (require.main === module) {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === 'info') {
    const m = readSMB(a);
    m.objects.forEach((o, i) => console.log(`${exportName(o, i).padEnd(34)} ${String(o.verts.length).padStart(5)}v ${String(o.tris.length).padStart(5)}t  vfmt${o.vfmt}${o.compact ? ' compact' : ''}  ${o.textures.filter(Boolean).join(', ')}`));
  } else if (cmd === 'export') console.log(`wrote ${b} (${exportGltf(a, b, c || path.join(__dirname, 'work', 'orig', 'ART'))} objects)`);
  else if (cmd === 'import') { const r = importGltf(a, b, c); console.log(`wrote ${c}: ${r.replaced} objects replaced, ${r.kept} kept`); }
  else if (cmd === 'render') { render(a, b, c); console.log('wrote', b); }
  else console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 6).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
}
