#!/usr/bin/env node
// glTF bridge for BloodRayne character models (Blender: File > Import/Export > glTF 2.0).
//   node gltf.js export <MODEL.BFM> <SKELETON.SKB> <out.gltf> [texture.png]   game -> glTF (skinned, T-pose)
//   node gltf.js import <MODEL.BFM> <SKELETON.SKB> <edited.glb|gltf> <out.BFM> original BFM is the template
//
// Rules for edited files:
//  * Keep the armature: bone names must stay the same (vertices may use any existing bone, max 4 per vertex).
//  * One object per game part, named like the export (head, torso, seam_head_torso ...). Blender ".001"
//    suffixes are ignored. A part missing from the file keeps its original mesh.
//  * Max 65535 vertices per part. Bone positions are taken from the game skeleton, not from the file.
// Coordinates: game is left-handed (Y up), glTF right-handed -> X is mirrored, triangle winding swapped.
'use strict';
const fs = require('fs'), path = require('path');
const bfm = require('./bfm.js');

const mirror = (v) => [-v[0], v[1], v[2]];
const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(...a); return l ? a.map(x => x / l) : [0, 0, 0]; };

// ---------------- export ----------------
function exportGltf(bfmFile, skbFile, out, texPng) {
  const model = bfm.readBFM(bfmFile), bones = bfm.readSkeleton(skbFile), J = bfm.skin(model, bones);
  const bin = [], views = [], accessors = [];
  let byteLen = 0;
  const add = (typed, type, comp, count, target, minmax) => {
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (byteLen % 4)) % 4; if (pad) { bin.push(Buffer.alloc(pad)); byteLen += pad; }
    views.push({ buffer: 0, byteOffset: byteLen, byteLength: buf.length, ...(target ? { target } : {}) });
    bin.push(buf); byteLen += buf.length;
    accessors.push({ bufferView: views.length - 1, componentType: comp, count, type, ...(minmax || {}) });
    return accessors.length - 1;
  };
  const nodes = bones.map((b, i) => ({ name: b.name, translation: mirror(model.offsets[i]) }));
  bones.forEach((b, i) => { if (b.parent >= 0) (nodes[b.parent].children = nodes[b.parent].children || []).push(i); });
  const roots = bones.map((b, i) => b.parent < 0 ? i : -1).filter(i => i >= 0);
  const ibm = new Float32Array(bones.length * 16);
  J.forEach((j, i) => { const m = mirror(j); ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -m[0], -m[1], -m[2], 1], i * 16); });
  const skin = { name: 'Armature', joints: bones.map((_, i) => i), skeleton: roots[0], inverseBindMatrices: add(ibm, 'MAT4', 5126, bones.length) };
  const meshes = [];
  for (const c of model.chunks) {
    const n = c.verts.length, P = new Float32Array(n * 3), N = new Float32Array(n * 3), UV = new Float32Array(n * 2), JO = new Uint16Array(n * 4), W = new Float32Array(n * 4);
    c.verts.forEach((v, i) => {
      P.set(mirror(v.p), i * 3); N.set(norm(mirror(v.normal)), i * 3); UV.set(v.uv, i * 2);
      v.w.forEach((w, k) => { JO[i * 4 + k] = w.bone; W[i * 4 + k] = w.weight; });
    });
    const IX = new Uint16Array(c.tris.length * 3); c.tris.forEach((t, i) => IX.set([t[0], t[2], t[1]], i * 3));
    const mn = [0, 1, 2].map(k => Math.min(...[...Array(n)].map((_, i) => P[i * 3 + k]))), mx = [0, 1, 2].map(k => Math.max(...[...Array(n)].map((_, i) => P[i * 3 + k])));
    meshes.push({ name: c.name, primitives: [{ attributes: {
      POSITION: add(P, 'VEC3', 5126, n, 34962, { min: mn, max: mx }), NORMAL: add(N, 'VEC3', 5126, n, 34962),
      TEXCOORD_0: add(UV, 'VEC2', 5126, n, 34962), JOINTS_0: add(JO, 'VEC4', 5123, n, 34962), WEIGHTS_0: add(W, 'VEC4', 5126, n, 34962) },
      indices: add(IX, 'SCALAR', 5123, IX.length, 34963), material: 0 }] });
    nodes.push({ name: c.name, mesh: meshes.length - 1, skin: 0, extras: { part: c.part, other: c.other } });
  }
  const tex = texPng || model.textures[0].replace(/\.tif$/i, '.png');
  const gl = {
    asset: { version: '2.0', generator: 'BloodRayne Remaster Kit' }, scene: 0,
    scenes: [{ name: path.basename(bfmFile), nodes: [...roots, ...model.chunks.map((_, i) => bones.length + i)] }],
    nodes, meshes, skins: [skin],
    materials: [{ name: path.basename(tex, '.png'), pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } }],
    textures: [{ source: 0 }], images: [{ uri: path.basename(tex) }],
    buffers: [{ uri: path.basename(out).replace(/\.gltf$/i, '.bin'), byteLength: byteLen }], bufferViews: views, accessors,
  };
  fs.writeFileSync(out.replace(/\.gltf$/i, '.bin'), Buffer.concat(bin));
  fs.writeFileSync(out, JSON.stringify(gl, null, 1));
  return { parts: model.chunks.length, bones: bones.length };
}

// ---------------- import ----------------
function loadGltf(file) {
  const raw = fs.readFileSync(file); let gl, bins = [];
  if (raw.readUInt32LE(0) === 0x46546c67) { // GLB
    let o = 12; while (o < raw.length) { const len = raw.readUInt32LE(o), type = raw.readUInt32LE(o + 4), d = raw.subarray(o + 8, o + 8 + len); if (type === 0x4e4f534a) gl = JSON.parse(d.toString('utf8')); else if (type === 0x004e4942) bins.push(d); o += 8 + len; }
  } else gl = JSON.parse(raw.toString('utf8'));
  const buffers = (gl.buffers || []).map((b, i) => !b.uri ? bins[i] || bins[0] : b.uri.startsWith('data:') ? Buffer.from(b.uri.split(',')[1], 'base64') : fs.readFileSync(path.join(path.dirname(file), decodeURIComponent(b.uri))));
  const read = (ai) => {
    const a = gl.accessors[ai], v = gl.bufferViews[a.bufferView], buf = buffers[v.buffer];
    const nc = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type], cs = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[a.componentType];
    const stride = v.byteStride || nc * cs, base = (v.byteOffset || 0) + (a.byteOffset || 0), out = [];
    const rd = { 5120: (o) => buf.readInt8(o), 5121: (o) => buf.readUInt8(o), 5122: (o) => buf.readInt16LE(o), 5123: (o) => buf.readUInt16LE(o), 5125: (o) => buf.readUInt32LE(o), 5126: (o) => buf.readFloatLE(o) }[a.componentType];
    const nmax = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType];
    for (let i = 0; i < a.count; i++) { const e = []; for (let k = 0; k < nc; k++) { let x = rd(base + i * stride + k * cs); if (a.normalized) x = Math.max(x / nmax, -1); e.push(x); } out.push(nc === 1 ? e[0] : e); }
    return out;
  };
  return { gl, read };
}

const M = {
  mul(a, b) { const r = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r_ = 0; r_ < 4; r_++) for (let k = 0; k < 4; k++) r[c * 4 + r_] += a[k * 4 + r_] * b[c * 4 + k]; return r; },
  trs(n) {
    if (n.matrix) return n.matrix.slice();
    const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, t[0], t[1], t[2], 1];
  },
  pt(m, p) { return [0, 1, 2].map(r => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]); },
  dir(m, p) { return [0, 1, 2].map(r => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2]); },
};

function tangents(verts, tris) {
  const T = verts.map(() => [0, 0, 0]), B = verts.map(() => [0, 0, 0]);
  for (const t of tris) {
    const [a, b, d] = t.map(i => verts[i]), e1 = sub(b.p, a.p), e2 = sub(d.p, a.p);
    const du1 = b.uv[0] - a.uv[0], dv1 = b.uv[1] - a.uv[1], du2 = d.uv[0] - a.uv[0], dv2 = d.uv[1] - a.uv[1], r = du1 * dv2 - du2 * dv1;
    if (!r) continue;
    for (const i of t) for (let k = 0; k < 3; k++) { T[i][k] += (dv2 * e1[k] - dv1 * e2[k]) / r; B[i][k] += (du1 * e2[k] - du2 * e1[k]) / r; }
  }
  verts.forEach((v, i) => {
    const n = v.normal, t = norm(sub(T[i], n.map(x => x * dot(n, T[i]))));
    const b0 = sub(B[i], n.map(x => x * dot(n, B[i]))), b = norm(sub(b0, t.map(x => x * dot(t, b0))));
    v.tangent = t; v.binormal = b;
  });
}

function importGltf(bfmFile, skbFile, gltfFile, out, log = console.log) {
  const model = bfm.readBFM(bfmFile), bones = bfm.readSkeleton(skbFile), J = bfm.bindPose(model, bones);
  const { gl, read } = loadGltf(gltfFile);
  // world matrices of all nodes (rest pose as exported)
  const world = [], parent = [];
  gl.nodes.forEach((n, i) => (n.children || []).forEach(c => { parent[c] = i; }));
  const W = (i) => world[i] || (world[i] = parent[i] === undefined ? M.trs(gl.nodes[i]) : M.mul(W(parent[i]), M.trs(gl.nodes[i])));
  const boneIdx = new Map(bones.map((b, i) => [b.name, i]));
  const byName = new Map(model.chunks.map((c, i) => [c.name.toLowerCase(), i]));
  const seen = new Set(); let replaced = 0;
  gl.nodes.forEach((node, ni) => {
    if (node.mesh === undefined) return;
    const name = node.name.replace(/\.\d{3}$/, '').toLowerCase();
    const ci = byName.get(name);
    if (ci === undefined) throw new Error(`object "${node.name}" doesn't match any game part (expected names like ${model.chunks.slice(0, 3).map(c => c.name).join(', ')})`);
    if (seen.has(ci)) throw new Error(`two objects map to part "${name}" - join them into one object`);
    seen.add(ci);
    const skin = node.skin !== undefined ? gl.skins[node.skin] : null;
    if (!skin) throw new Error(`object "${node.name}" has no armature/skin`);
    const ibm = read(skin.inverseBindMatrices);
    const jointGame = skin.joints.map(j => { const b = boneIdx.get(gl.nodes[j].name); if (b === undefined) throw new Error(`unknown bone "${gl.nodes[j].name}" - don't rename/add bones`); return b; });
    const jointMat = skin.joints.map((j, k) => M.mul(W(j), ibm[k]));
    const verts = [], tris = [];
    for (const prim of gl.meshes[node.mesh].primitives) {
      if ((prim.mode ?? 4) !== 4) throw new Error(`${node.name}: only triangle meshes are supported`);
      const a = prim.attributes, P = read(a.POSITION), N = a.NORMAL !== undefined ? read(a.NORMAL) : null, UV = a.TEXCOORD_0 !== undefined ? read(a.TEXCOORD_0) : null;
      if (a.JOINTS_0 === undefined) throw new Error(`${node.name}: no bone weights`);
      const JS = [read(a.JOINTS_0), a.JOINTS_1 !== undefined ? read(a.JOINTS_1) : null], WS = [read(a.WEIGHTS_0), a.WEIGHTS_1 !== undefined ? read(a.WEIGHTS_1) : null];
      const base = verts.length;
      for (let i = 0; i < P.length; i++) {
        let inf = [];
        for (let s = 0; s < 2; s++) if (JS[s]) for (let k = 0; k < 4; k++) if (WS[s][i][k] > 1e-4) inf.push({ j: JS[s][i][k], w: WS[s][i][k] });
        inf.sort((x, y) => y.w - x.w); inf = inf.slice(0, 4);
        const sum = inf.reduce((s, x) => s + x.w, 0); if (!sum) throw new Error(`${node.name}: vertex ${i} has no bone weight`);
        // bind-pose position in glTF space: sum w * (jointWorld * inverseBind) * v
        let p = [0, 0, 0], n = [0, 0, 0];
        for (const x of inf) { const m = jointMat[x.j], q = M.pt(m, P[i]); const d = N ? M.dir(m, N[i]) : [0, 0, 0]; for (let k = 0; k < 3; k++) { p[k] += x.w / sum * q[k]; n[k] += x.w / sum * d[k]; } }
        p = mirror(p); n = norm(mirror(n));
        // merge duplicate weights on the same game bone
        const wb = new Map(); for (const x of inf) { const b = jointGame[x.j]; wb.set(b, (wb.get(b) || 0) + x.w / sum); }
        const w = [...wb].map(([bone, weight]) => ({ bone, weight, pos: sub(p, J[bone]) }));
        verts.push({ p, w, normal: n, uv: UV ? UV[i] : [0, 0] });
      }
      const IX = prim.indices !== undefined ? read(prim.indices) : [...Array(P.length).keys()];
      for (let i = 0; i + 2 < IX.length; i += 3) tris.push([base + IX[i], base + IX[i + 2], base + IX[i + 1]]); // undo winding swap
    }
    if (verts.length > 65535) throw new Error(`${node.name}: ${verts.length} vertices (max 65535 per part) - split or decimate it`);
    if (verts.some(v => !v.normal.some(x => x))) log(`  warning: ${node.name} has vertices without normals`);
    tangents(verts, tris);
    const c = model.chunks[ci];
    const before = `${c.verts.length}v/${c.tris.length}t`;
    Object.assign(c, { verts, tris, modified: true }); replaced++;
    log(`  ${c.name.padEnd(28)} ${before} -> ${verts.length}v/${tris.length}t`);
  });
  const kept = model.chunks.filter((_, i) => !seen.has(i)).map(c => c.name);
  if (kept.length) log(`  kept original mesh for ${kept.length} part(s): ${kept.slice(0, 8).join(', ')}${kept.length > 8 ? ' ...' : ''}`);
  const buf = bfm.writeBFM(model, bones);
  fs.writeFileSync(out, buf);
  return { replaced, kept: kept.length, bytes: buf.length };
}

module.exports = { exportGltf, importGltf, loadGltf, tangents };
if (require.main === module) {
  const [cmd, a, b, c, d] = process.argv.slice(2);
  if (cmd === 'export') { const r = exportGltf(a, b, c, d); console.log(`wrote ${c} (${r.parts} parts, ${r.bones} bones)`); }
  else if (cmd === 'import') { const r = importGltf(a, b, c, d); console.log(`wrote ${d}: ${r.replaced} parts replaced, ${r.kept} kept, ${r.bytes} bytes`); }
  else console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 13).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
}
