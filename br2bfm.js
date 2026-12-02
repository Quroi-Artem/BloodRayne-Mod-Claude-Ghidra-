#!/usr/bin/env node
// BloodRayne 2 character models (.BFM version 6) - geometry reader.
//   node br2bfm.js info|obj|render <MODEL.BFM> [out]
// Layout (reverse engineered from RAYNE.BFM): header like BR1 (v6, ?, parts, bones, ...), skeleton name, 58-byte part
// records, attachments, materials (BR2 has several), bone data, then a table of 42-byte chunk records:
//   u32 part, u16 other, {u32 fmt=2, u32 byteSize, u32 maxWeights=4, u32 nVerts, u32 nTris, u32 nBones}, u32 3, u32 ?, u32 1
// followed by every chunk's data back to back (same 128-byte vertex as BR1 + u16 triangles), ending at EOF.
// Joint positions are not needed from the skeleton file: in the bind pose every influence of a vertex points at the
// same world position, so J[b2] - J[b1] = pos1 - pos2 for multi-bone vertices (solved over the bone graph).
'use strict';
const fs = require('fs');

function readBR2(file) {
  const b = fs.readFileSync(file), U = (o) => b.readUInt32LE(o), F = (o) => b.readFloatLE(o);
  if (U(0) !== 6) throw new Error('not a BR2 (v6) BFM: version ' + U(0));
  const nParts = U(8), nBones = U(12);
  const parts = []; for (let i = 0; i < nParts; i++) { const o = 0x70 + i * 58; parts.push({ name: b.toString('latin1', o, o + 30).split('\0')[0], bone: U(o + 30) }); }
  const textures = []; { const s = b.toString('latin1'); for (const m of s.matchAll(/([\w ]+\.tif)/gi)) if (!/_(bumpmap|glossmap)/i.test(m[1])) textures.push(m[1]); }
  const hdr = [];
  for (let o = 0x70 + nParts * 58; o + 24 < b.length; o++)
    if (U(o) === 2 && U(o + 8) === 4 && U(o + 20) === nBones) { const nv = U(o + 12), nt = U(o + 16); if (nv > 0 && U(o + 4) === nv * 128 + nt * 6) { hdr.push({ o, nv, nt, size: U(o + 4), part: U(o - 6), other: b.readUInt16LE(o - 2) }); o += 30; } }
  let d = hdr[hdr.length - 1].o + 32; // verified: data runs exactly to EOF from here
  const chunks = [];
  for (const h of hdr) {
    const verts = [], tris = [];
    for (let i = 0; i < h.nv; i++, d += 128) {
      const f = (k) => F(d + k * 4), nw = U(d), w = [];
      for (let k = 0; k < Math.min(nw, 4); k++) w.push({ pos: [f(1 + k * 3), f(2 + k * 3), f(3 + k * 3)], weight: f(13 + k), bone: U(d + (20 + k) * 4) });
      verts.push({ w, normal: [f(17), f(18), f(19)], uv: [f(24), f(25)], tangent: [f(26), f(27), f(28)], binormal: [f(29), f(30), f(31)] });
    }
    for (let i = 0; i < h.nt; i++, d += 6) tris.push([0, 1, 2].map(k => b.readUInt16LE(d + k * 2)));
    chunks.push({ ...h, verts, tris });
  }
  if (d !== b.length) throw new Error(`data ends at ${d.toString(16)}, file ${b.length.toString(16)}`);
  return { nBones, parts, textures, chunks, materialOfChunk: null };
}

// joint positions from multi-influence vertices (least squares over the bone graph, BFS from the most used bone)
function solveJoints(model) {
  const edges = new Map(), use = new Array(model.nBones).fill(0);
  for (const c of model.chunks) for (const v of c.verts) {
    v.w.forEach(w => use[w.bone]++);
    for (let i = 1; i < v.w.length; i++) {
      const a = v.w[0], x = v.w[i]; if (a.bone === x.bone) continue;
      const k = a.bone + '_' + x.bone, d = [0, 1, 2].map(j => a.pos[j] - x.pos[j]); // J[x] - J[a]
      const e = edges.get(k) || { a: a.bone, b: x.bone, s: [0, 0, 0], n: 0 }; e.s = e.s.map((s, j) => s + d[j]); e.n++; edges.set(k, e);
    }
  }
  const adj = Array.from({ length: model.nBones }, () => []);
  for (const e of edges.values()) { const d = e.s.map(s => s / e.n); adj[e.a].push([e.b, d]); adj[e.b].push([e.a, d.map(x => -x)]); }
  const J = new Array(model.nBones).fill(null);
  let comps = 0;
  for (const root of [...use.keys()].sort((x, y) => use[y] - use[x])) {
    if (J[root] || !use[root]) continue; comps++;
    J[root] = [0, 0, 0]; const q = [root];
    while (q.length) { const x = q.shift(); for (const [y, d] of adj[x]) if (!J[y]) { J[y] = J[x].map((v, j) => v + d[j]); q.push(y); } }
  }
  return { J: J.map(j => j || [0, 0, 0]), components: comps };
}

function skin(model, J) {
  for (const c of model.chunks) for (const v of c.verts) { v.p = [0, 0, 0]; for (const w of v.w) for (let k = 0; k < 3; k++) v.p[k] += w.weight * (J[w.bone][k] + w.pos[k]); }
}


// Joint positions: exact for every bone group connected through multi-bone vertices (solveJoints); each
// disconnected group (head, eyes, hair strands, ribbons, finger tips) is moved as a whole so that its top bone sits at
// parent joint + its stored offset (offset table at 0x96c). Parents of those top bones come from the bone names.
function skeletonJoints(file, model, names) {
  const b = fs.readFileSync(file), F = (o) => b.readFloatLE(o), n = model.nBones;
  const off = [...Array(n)].map((_, i) => [0, 1, 2].map(k => F(0x96c + i * 12 + k * 4)));
  const use = new Array(n).fill(0), adj = Array.from({ length: n }, () => new Set());
  for (const c of model.chunks) for (const v of c.verts) { v.w.forEach(w => use[w.bone]++); for (let i = 1; i < v.w.length; i++) { adj[v.w[0].bone].add(v.w[i].bone); adj[v.w[i].bone].add(v.w[0].bone); } }
  const S = solveJoints(model).J, comp = new Array(n).fill(-1); let nc = 0;
  for (let i = 0; i < n; i++) { if (comp[i] >= 0) continue; const q = [i]; comp[i] = nc; while (q.length) { const x = q.pop(); for (const y of adj[x]) if (comp[y] < 0) { comp[y] = nc; q.push(y); } } nc++; }
  const id = (nm) => names.findIndex(x => x.toLowerCase() === nm.toLowerCase());
  const parentByName = (nm) => {
    let m;
    if ((m = nm.match(/^(Bip01 [LR] Finger\d)(\d)$/))) return id(m[1]);
    if ((m = nm.match(/^(.*?)(\d\d)$/)) && +m[2] > 0) { const p = id(m[1] + String(+m[2] - 1).padStart(2, '0')); if (p >= 0) return p; return -2; }
    if (/^Bip01 Neck$/i.test(nm)) return id('Bip01 Spine2');
    if (/^Bip01 Head$/i.test(nm)) return id('Bip01 Neck');
    if (/^(tounge|Lip_bottom)$/i.test(nm)) return id('Jaw');
    return id('Bip01 Head');
  };
  const J = new Array(n).fill(null), placed = new Array(nc).fill(false);
  const root = comp[id('Bip01 Pelvis')]; placed[root] = true;
  for (let i = 0; i < n; i++) if (comp[i] === root) J[i] = S[i];
  for (let pass = 0; pass < 20; pass++) for (let c = 0; c < nc; c++) {
    if (placed[c]) continue;
    const bones = [...Array(n).keys()].filter(i => comp[i] === c);
    // top bone: the one whose name-parent lies outside this group and is already placed
    for (const t of bones) {
      const p = parentByName(names[t]); if (p < 0 || comp[p] === c || !J[p]) continue;
      const target = J[p].map((x, k) => x + off[t][k]), d = target.map((x, k) => x - S[t][k]);
      for (const i of bones) J[i] = S[i].map((x, k) => x + d[k]);
      placed[c] = true; break;
    }
  }
  // groups still unplaced (unknown parent, e.g. ribbons): best attachment by distance to the placed mesh
  const vertsOf = (c) => model.chunks.flatMap(ch => ch.verts.filter(v => comp[v.w[0].bone] === c));
  const placedPts = () => model.chunks.flatMap(ch => ch.verts.filter(v => placed[comp[v.w[0].bone]]).map(v => { const p = [0, 0, 0]; for (const w of v.w) for (let k = 0; k < 3; k++) p[k] += w.weight * (J[w.bone][k] + w.pos[k]); return p; }));
  for (let pass = 0; pass < 6; pass++) for (let c = 0; c < nc; c++) {
    if (placed[c]) continue;
    const bones = [...Array(n).keys()].filter(i => comp[i] === c), vs = vertsOf(c); if (!vs.length) continue;
    // top bone = lowest number in the group whose name has the smallest index
    const t = bones.slice().sort((a, b) => names[a].localeCompare(names[b]))[0];
    // only groups chained to an already placed group by name (ribbin_x02 -> ribbin_x01) or totally unknown
    const P = placedPts(); let best = null;
    for (let p = 0; p < n; p++) {
      if (!J[p] || comp[p] === c) continue;
      const d = J[p].map((x, k) => x + off[t][k] - S[t][k]);
      let sum = 0; for (const v of vs) { const q = [0, 0, 0]; for (const w of v.w) for (let k = 0; k < 3; k++) q[k] += w.weight * (S[w.bone][k] + d[k] + w.pos[k]); let mn = Infinity; for (const r of P) { const dd = (r[0] - q[0]) ** 2 + (r[1] - q[1]) ** 2 + (r[2] - q[2]) ** 2; if (dd < mn) mn = dd; } sum += Math.sqrt(mn); }
      if (!best || sum < best.sum) best = { sum, d, p };
    }
    if (best) { for (const i of bones) J[i] = S[i].map((x, k) => x + best.d[k]); placed[c] = true; }
    // chained groups (…02 after …01) are handled again by the name pass
    for (let again = 0; again < 20; again++) for (let c2 = 0; c2 < nc; c2++) {
      if (placed[c2]) continue;
      for (const t2 of [...Array(n).keys()].filter(i => comp[i] === c2)) {
        const p = parentByName(names[t2]); if (p < 0 || comp[p] === c2 || !J[p]) continue;
        const d = J[p].map((x, k) => x + off[t2][k] - S[t2][k]);
        for (const i of [...Array(n).keys()].filter(i => comp[i] === c2)) J[i] = S[i].map((x, k) => x + d[k]);
        placed[c2] = true; break;
      }
    }
  }
  const missing = placed.filter((x, c) => !x && [...Array(n).keys()].some(i => comp[i] === c && use[i])).length;
  return { J: J.map(j => j || [0, 0, 0]), groups: nc, missing };
}
function skbNames(file) { const s = fs.readFileSync(file), n = s.readUInt32LE(4); return [...Array(n)].map((_, i) => s.toString('latin1', 8 + i * 72, 8 + i * 72 + 32).split('\0')[0]); }

module.exports = { readBR2, solveJoints, skin, skeletonJoints, skbNames };
if (require.main === module) {
  const [cmd, file, out] = process.argv.slice(2);
  const m = readBR2(file), skb = process.argv[6] || file.replace(/MODELS[\\/](\w+)\.BFM$/i, 'DATA/$1.SKB'), names = skbNames(skb), { J, groups, missing } = skeletonJoints(file, m, names), components = groups + " groups, unplaced " + missing; skin(m, J);
  let err = 0, n = 0; for (const c of m.chunks) for (const v of c.verts) for (const w of v.w) { err = Math.max(err, Math.hypot(...[0, 1, 2].map(k => J[w.bone][k] + w.pos[k] - v.p[k]))); n++; }
  console.log(`${m.chunks.length} chunks, ${m.chunks.reduce((s, c) => s + c.verts.length, 0)} verts, ${m.chunks.reduce((s, c) => s + c.tris.length, 0)} tris, ${m.nBones} bones, skeleton pieces ${components}, max skin mismatch ${err.toFixed(4)}`);
  console.log('textures', m.textures.join(', '));
  if (cmd === 'render') require('./bfm.js').render({ chunks: m.chunks }, out, process.argv[5] || 'front');
}
