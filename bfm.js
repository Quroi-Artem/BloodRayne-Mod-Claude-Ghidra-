#!/usr/bin/env node
// BloodRayne character models: .BFM (skinned mesh, MODELS\) + .SKB (skeleton/anims, DATA\)
//   node bfm.js obj    <model.BFM> <skeleton.SKB> <out.obj>      export bind-pose mesh (+ .mtl)
//   node bfm.js render <model.BFM> <skeleton.SKB> <out.png> [front|side|back]   quick preview
//   node bfm.js info   <model.BFM>
//
// BFM layout (reverse engineered, version 2):
//   u32 version=2, u32 ?, u32 partCount, u32 boneCount, u32, u32, char skeleton[80]
//   partCount x {char name[30], u32 bone, float bbox[6]}                   (58 bytes)
//   material: float[8] then 3 x {u32 slot, char texture[68]} (diffuse, bump, gloss)
//   boneCount x vec3 jointOffset (from parent, bind pose has no rotation), then 2 x boneCount vec3 (bounds?)
//   boneCount x u32 flags, boneCount x i32 firstChild, ...
//   per chunk: u32 partIndex, i32 otherPart (-1 = main part mesh, else seam/stitch between the two parts), {u32 fmt=2, u32 byteSize, u32 maxWeights=4, u32 nVerts, u32 nTris, u32 boneCount, u32 0}
//     nVerts x 128-byte vertex: u32 nWeights, vec3 pos[4] (bone-local), float weight[4], vec3 normal, u32 bone[4],
//                              vec2 uv, vec3 tangent, vec3 binormal
//     nTris x u16[3]
'use strict';
const fs = require('fs'), path = require('path');

function readSkeleton(skbFile) {
  const s = fs.readFileSync(skbFile), n = s.readUInt32LE(4), bones = [];
  for (let i = 0; i < n; i++) { const o = 8 + i * 36; bones.push({ name: s.toString('latin1', o, o + 32).split('\0')[0], parent: s.readInt32LE(o + 32) }); }
  return bones;
}

function readBFM(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32LE(0) !== 2) throw new Error('unexpected BFM version ' + b.readUInt32LE(0));
  const nParts = b.readUInt32LE(8), nBones = b.readUInt32LE(12);
  const skeleton = b.toString('latin1', 0x18, 0x68).split('\0')[0];
  const parts = [];
  for (let i = 0; i < nParts; i++) { const o = 0x68 + i * 58; parts.push({ name: b.toString('latin1', o, o + 30).split('\0')[0], bone: b.readUInt32LE(o + 30) }); }
  let o = 0x68 + nParts * 58 + 32;
  const textures = [];
  for (let i = 0; i < 3; i++, o += 72) textures.push(b.toString('latin1', o + 4, o + 72).split('\0')[0]);
  const offsets = []; for (let i = 0; i < nBones; i++) offsets.push([0, 1, 2].map(k => b.readFloatLE(o + i * 12 + k * 4)));
  const off = { bones: o, boneBounds: o + nBones * 12, flags: o + nBones * 36, children: o + nBones * 40 };
  off.count = off.children + nBones * 4 + 12;          // 12 unknown bytes (vec3?) kept verbatim
  off.chunks = off.count + 4;
  const nChunks = b.readUInt32LE(off.count), chunks = [];
  let p = off.chunks;
  const pn = (i) => parts[i] ? parts[i].name : 'part' + i;
  for (let c = 0; c < nChunks; c++) {
    // main part: {part, -1}; seam between two parts (dismemberment stitch): {partA, partB}
    const part = b.readUInt32LE(p), other = b.readInt32LE(p + 4);
    const fmt = b.readUInt32LE(p + 8), size = b.readUInt32LE(p + 12), mw = b.readUInt32LE(p + 16), nv = b.readUInt32LE(p + 20), nt = b.readUInt32LE(p + 24);
    if (fmt !== 2 || mw !== 4 || b.readUInt32LE(p + 28) !== nBones || size !== nv * 128 + nt * 6) throw new Error(`bad chunk ${c} @${p.toString(16)}`);
    const verts = [], tris = [];
    let v = p + 36;
    for (let i = 0; i < nv; i++, v += 128) {
      const nw = b.readUInt32LE(v), f = (k) => b.readFloatLE(v + k * 4);
      const w = [];
      for (let k = 0; k < Math.min(nw, 4); k++) w.push({ pos: [f(1 + k * 3), f(2 + k * 3), f(3 + k * 3)], weight: f(13 + k), bone: b.readUInt32LE(v + (20 + k) * 4) });
      verts.push({ w, normal: [f(17), f(18), f(19)], uv: [f(24), f(25)], tangent: [f(26), f(27), f(28)], binormal: [f(29), f(30), f(31)] });
    }
    for (let i = 0; i < nt; i++) tris.push([0, 1, 2].map(k => b.readUInt16LE(v + i * 6 + k * 2)));
    chunks.push({ part, other, seam: other >= 0, name: other >= 0 ? `seam_${pn(part)}_${pn(other)}` : pn(part), verts, tris });
    p = v + nt * 6;
  }
  if (p !== b.length) throw new Error(`unparsed trailing data @${p.toString(16)}`);
  return { raw: b, off, nBones, skeleton, parts, textures, offsets, chunks };
}

// Rebuild a BFM from a model returned by readBFM (geometry may be edited). Everything not derived from the
// geometry (skeleton offsets, materials, unknown fields) is copied from the original file.
// Recomputed: per-part boxes, per-bone boxes, bone-used flags, chunk table.
function writeBFM(model, bones) {
  const { raw, off, nBones } = model;
  const head = Buffer.from(raw.subarray(0, off.chunks));
  const J = bindPose(model, bones);
  const minmax = (P) => P.length ? [0, 1, 2].map(k => Math.min(...P.map(p => p[k]))).concat([0, 1, 2].map(k => Math.max(...P.map(p => p[k])))) : [0, 0, 0, 0, 0, 0];
  // per-part box: skinned (bind) position of the part's main mesh, relative to the part bone's joint.
  // Only recomputed for parts whose mesh was edited (c.modified), and never shrunk below the original box
  // (a few stock models have boxes that don't match their mesh exactly).
  model.parts.forEach((pt, i) => {
    const c = model.chunks.find(c => c.part === i && !c.seam); if (!c || !c.modified) return;
    const P = c.verts.map(v => { const w = [0, 0, 0]; for (const x of v.w) for (let k = 0; k < 3; k++) w[k] += x.weight * (J[x.bone][k] + x.pos[k]); return w.map((x, k) => x - J[pt.bone][k]); });
    const at = (k) => 0x68 + i * 58 + 34 + k * 4;
    minmax(P).forEach((x, k) => head.writeFloatLE(k < 3 ? Math.min(x, raw.readFloatLE(at(k))) : Math.max(x, raw.readFloatLE(at(k))), at(k)));
  });
  // per-bone box over bone-local positions; flag 0 = unused
  const per = Array.from({ length: nBones }, () => []);
  for (const c of model.chunks) for (const v of c.verts) for (const w of v.w) per[w.bone].push(w.pos);
  for (let i = 0; i < nBones; i++) {
    minmax(per[i]).forEach((x, k) => head.writeFloatLE(x, off.boneBounds + i * 24 + k * 4));
    const fl = head.readUInt32LE(off.flags + i * 4);
    if (!per[i].length) head.writeUInt32LE(0, off.flags + i * 4); else if (fl === 0) head.writeUInt32LE(2, off.flags + i * 4);
  }
  head.writeUInt32LE(model.chunks.length, off.count);
  const parts = [head];
  for (const c of model.chunks) {
    const nv = c.verts.length, nt = c.tris.length;
    if (nv > 65535) throw new Error(`${c.name}: ${nv} vertices, max 65535 per part`);
    const h = Buffer.alloc(36);
    [c.part, c.other, 2, nv * 128 + nt * 6, 4, nv, nt, nBones, 0].forEach((x, k) => k === 1 ? h.writeInt32LE(x, k * 4) : h.writeUInt32LE(x, k * 4));
    const vb = Buffer.alloc(nv * 128);
    c.verts.forEach((v, i) => {
      const o = i * 128, f = (k, x) => vb.writeFloatLE(x, o + k * 4);
      vb.writeUInt32LE(v.w.length, o);
      v.w.forEach((w, k) => { w.pos.forEach((x, j) => f(1 + k * 3 + j, x)); f(13 + k, w.weight); vb.writeUInt32LE(w.bone, o + (20 + k) * 4); });
      v.normal.forEach((x, j) => f(17 + j, x)); v.uv.forEach((x, j) => f(24 + j, x));
      v.tangent.forEach((x, j) => f(26 + j, x)); v.binormal.forEach((x, j) => f(29 + j, x));
    });
    const ib = Buffer.alloc(nt * 6);
    c.tris.forEach((t, i) => t.forEach((x, k) => ib.writeUInt16LE(x, i * 6 + k * 2)));
    parts.push(h, vb, ib);
  }
  return Buffer.concat(parts);
}

function bindPose(model, bones) {
  const world = [];
  for (let i = 0; i < model.nBones; i++) {
    const p = bones[i].parent, off = model.offsets[i];
    world[i] = p < 0 ? off.slice() : [0, 1, 2].map(k => world[p][k] + off[k]);
  }
  return world;
}

function skin(model, bones) {
  const J = bindPose(model, bones);
  for (const c of model.chunks) for (const v of c.verts) {
    v.p = [0, 0, 0];
    for (const w of v.w) for (let k = 0; k < 3; k++) v.p[k] += w.weight * (J[w.bone][k] + w.pos[k]);
  }
  return J;
}

function exportObj(model, out) {
  const base = path.basename(out, '.obj'), tex = model.textures[0].replace(/\.tif$/i, '.png');
  let s = `# BloodRayne BFM export\nmtllib ${base}.mtl\n`, vi = 1;
  for (const c of model.chunks) {
    s += `o ${c.name}\nusemtl skin\n`;
    for (const v of c.verts) s += `v ${v.p.map(x => x.toFixed(5)).join(' ')}\n`;
    for (const v of c.verts) s += `vt ${v.uv[0].toFixed(5)} ${(1 - v.uv[1]).toFixed(5)}\n`;
    for (const v of c.verts) s += `vn ${v.normal.map(x => x.toFixed(5)).join(' ')}\n`;
    for (const t of c.tris) s += 'f ' + t.map(i => `${i + vi}/${i + vi}/${i + vi}`).join(' ') + '\n';
    vi += c.verts.length;
  }
  fs.writeFileSync(out, s);
  fs.writeFileSync(out.replace(/\.obj$/i, '.mtl'), `newmtl skin\nKd 1 1 1\nmap_Kd ${tex}\n`);
}

function render(model, out, view = 'front', size = 768) {
  const { pngEncode } = require('./brtool.js');
  const all = model.chunks.flatMap(c => c.verts.map(v => v.p));
  const proj = (p) => view === 'side' ? [p[2], p[1], -p[0]] : view === 'back' ? [-p[0], p[1], -p[2]] : [p[0], p[1], p[2]];
  const P = all.map(proj), min = [0, 1].map(k => Math.min(...P.map(p => p[k]))), max = [0, 1].map(k => Math.max(...P.map(p => p[k])));
  const sc = (size * 0.9) / Math.max(max[0] - min[0], max[1] - min[1]);
  const img = Buffer.alloc(size * size * 4), zb = new Float32Array(size * size).fill(-1e9);
  for (let i = 0; i < size * size; i++) { img[i * 4] = img[i * 4 + 1] = img[i * 4 + 2] = 40; img[i * 4 + 3] = 255; }
  const light = [0.4, 0.5, 0.75];
  for (const c of model.chunks) for (const t of c.tris) {
    const q = t.map(i => { const p = proj(c.verts[i].p); return [(p[0] - (min[0] + max[0]) / 2) * sc + size / 2, size / 2 - (p[1] - (min[1] + max[1]) / 2) * sc, p[2]]; });
    const n = t.map(i => proj(c.verts[i].normal)).reduce((a, x) => a.map((y, k) => y + x[k]), [0, 0, 0]);
    const nl = Math.hypot(...n) || 1, shade = Math.max(0.15, (n[0] * light[0] + n[1] * light[1] + n[2] * light[2]) / nl);
    const hue = [(c.part * 97) % 255, (c.part * 57 + 80) % 255, (c.part * 31 + 160) % 255];
    const [a, b2, d] = q, x0 = Math.max(0, Math.floor(Math.min(a[0], b2[0], d[0]))), x1 = Math.min(size - 1, Math.ceil(Math.max(a[0], b2[0], d[0])));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b2[1], d[1]))), y1 = Math.min(size - 1, Math.ceil(Math.max(a[1], b2[1], d[1])));
    const area = (b2[0] - a[0]) * (d[1] - a[1]) - (b2[1] - a[1]) * (d[0] - a[0]); if (!area) continue;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const w0 = ((b2[0] - x) * (d[1] - y) - (b2[1] - y) * (d[0] - x)) / area, w1 = ((d[0] - x) * (a[1] - y) - (d[1] - y) * (a[0] - x)) / area, w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * a[2] + w1 * b2[2] + w2 * d[2], i = y * size + x; if (z < zb[i]) continue; zb[i] = z;
      for (let k = 0; k < 3; k++) img[i * 4 + k] = Math.min(255, hue[k] * 0.35 + 165 * shade);
    }
  }
  fs.writeFileSync(out, pngEncode(size, size, img));
}

module.exports = { readSkeleton, readBFM, writeBFM, bindPose, skin, exportObj, render };
if (require.main === module) {
  const [cmd, bfm, skb, out, view] = process.argv.slice(2);
  const model = readBFM(bfm);
  if (cmd === 'info') {
    console.log(`skeleton ${model.skeleton}, ${model.nBones} bones, textures ${model.textures.join(', ')}`);
    let tv = 0, tt = 0; for (const c of model.chunks) { tv += c.verts.length; tt += c.tris.length; console.log(`  ${c.name.padEnd(16)} ${c.verts.length} verts ${c.tris.length} tris`); }
    console.log(`total ${tv} verts, ${tt} tris in ${model.chunks.length} parts`);
  } else {
    skin(model, readSkeleton(skb));
    if (cmd === 'obj') { exportObj(model, out); console.log('wrote', out); }
    else if (cmd === 'render') { render(model, out, view); console.log('wrote', out); }
  }
}
