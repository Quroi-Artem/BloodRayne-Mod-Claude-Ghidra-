#!/usr/bin/env node
// Port a BloodRayne 2 character onto a BloodRayne 1 character (skeleton, animations, dismemberment parts).
//   node br2_to_br1.js [BR2 name=RAYNE] [BR1 name=RAYNE] [--preview]
// Reads  work\br2\MODELS\<BR2>.BFM, work\br2\DATA\<BR2>.SKB, work\br2\ART\<BR2>*.png (see br2_extract.js)
// Writes work\pod_extra\MODELS\<BR1>.BFM (+ texture atlas PNGs to work\hd\ART with the BR1 texture names)
//
// 1. BR2 mesh in its bind pose (br2bfm.js).
// 2. Re-pose onto the BR1 skeleton: every limb segment that exists in both (Bip01 names) is rotated to the BR1
//    direction and its joint snapped onto the BR1 joint (linear blend skinning with the BR2 weights), so BR1
//    animations drive it exactly like the old mesh.
// 3. Weights: BR2 bone -> BR1 bone of the same name, else the nearest mapped ancestor (hair/face -> head, ...).
// 4. Body parts for dismemberment from the nearest BR1 surface (fit_character.js); BR1's alternate "evil"
//    hand/mouth/eyes become copies of the new ones.
// 5. Materials: BR1 characters have ONE texture -> body (512x1024) + hair (512x256) packed into one atlas.
'use strict';
const fs = require('fs'), path = require('path');
const t = require('./brtool.js'), bfm = require('./bfm.js'), br2 = require('./br2bfm.js'), fitc = require('./fit_character.js');

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const N2 = (args[0] || 'RAYNE').toUpperCase(), N1 = (args[1] || 'RAYNE').toUpperCase(), PREVIEW = process.argv.includes('--preview');
const W = path.join(__dirname, 'work');
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return l > 1e-12 ? a.map(x => x / l) : a.slice(); };
const scale = (a, s) => a.map(x => x * s);
// rotation matrix taking unit vector a onto unit vector b (Rodrigues)
function rotBetween(a, b) {
  a = norm(a); b = norm(b); const v = cross(a, b), c = dot(a, b), s = Math.hypot(...v);
  if (s < 1e-9) return c > 0 ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : [[-1, 0, 0], [0, -1, 0], [0, 0, 1]];
  const k = v.map(x => x / s), K = [[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]];
  const KK = K.map(r => [0, 1, 2].map(j => r[0] * K[0][j] + r[1] * K[1][j] + r[2] * K[2][j]));
  return [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? 1 : 0) + s * K[i][j] + (1 - c) * KK[i][j]));
}
const mv = (R, v) => R.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

// ---- BR2 source
const f2 = path.join(W, 'br2', 'MODELS', N2 + '.BFM');
const m2 = br2.readBR2(f2), names2 = br2.skbNames(path.join(W, 'br2', 'DATA', N2 + '.SKB'));
const { J: J2 } = br2.skeletonJoints(f2, m2, names2);
const raw2 = fs.readFileSync(f2), off2 = [...Array(m2.nBones)].map((_, i) => [0, 1, 2].map(k => raw2.readFloatLE(0x96c + i * 12 + k * 4)));
// BR2 parents: the bone whose joint + stored offset gives this joint (exact after skeletonJoints)
const parent2 = names2.map((_, i) => { if (i === 0) return -1; let best = -1, bd = 1e-3; for (let p = 0; p < m2.nBones; p++) { if (p === i) continue; const d = Math.hypot(...sub(sub(J2[i], J2[p]), off2[i])); if (d < bd) { bd = d; best = p; } } return best; });
// bones whose stored offset is in a rotated frame (lips): parent by name
names2.forEach((n, i) => { if (i > 0 && parent2[i] < 0) parent2[i] = names2.findIndex(x => x === (/^(Lip|tounge)/i.test(n) ? 'Jaw' : 'Bip01 Head')); });

// ---- BR1 target
const f1 = path.join(W, 'models', 'MODELS', N1 + '.BFM'), s1 = path.join(W, 'models', 'DATA', N1 + '.SKB');
const T = fitc.loadTemplate(f1, s1, { exclude: /^(evil|mouth_evil)/i });
const bones1 = T.bones, J1 = T.J, id1 = (n) => bones1.findIndex(b => b.name.toLowerCase() === n.toLowerCase());

// ---- bone map BR2 -> BR1
// same bone, different name in BR2 (the breasts are jiggle bones in BR1's RAYNE.JUG, so they must map exactly)
const ALIAS = { jaw: 'Bip01 Jaw', left_breast: 'Bip01 L Breast', right_breast: 'Bip01 R Breast',
  // face: BR1's lip sync (charactr.cpp, 'phonemes' sequence) poses these four bones per syllable, animations move the brow
  lip_top: 'Bip01 Ulip', lip_bottom: 'Bip01 Llip', lip_corners: 'Bip01 Cornerlip',
  // upper eyelids ride BR1's brow bone (no Rayne animation or lip sync uses it): enhance.asi slides it down to blink
  eye_lid_left: 'Bip01 Brow', eye_lid_right: 'Bip01 Brow',
  // eyeballs and brows on hair chains the port never uses (taken out of RAYNE.JUG physics, see make_face_jug.js); their joints
  // move to the BR2 eye centres / brows, enhance.asi rotates the eyes (glances) and moves the brows (blood rage)
  eye_left: 'Bip01 L Hair_B01', eye_right: 'Bip01 R Hair_B01', brow_left: 'Bip01 L Hair_E01', brow_right: 'Bip01 R Hair_E01' };
// face bones keep BR1's own joint position (relative to the adapted head/jaw): phoneme poses are authored for it
const FACE1 = /^Bip01 (Ulip|Llip|Cornerlip|Brow)$/i;
const direct = names2.map(n => { let i = id1(n); if (i < 0 && ALIAS[n.toLowerCase()]) i = id1(ALIAS[n.toLowerCase()]); return i; });
const map = names2.map((_, i) => { for (let x = i; x >= 0; x = parent2[x]) if (direct[x] >= 0) return direct[x]; return id1('Bip01 Pelvis'); });

// ---- re-pose: rotations per BR2 bone from segments present in both skeletons
const SEG = [['Spine', 'Spine1'], ['Spine1', 'Spine2'], ['Spine2', 'Neck'], ['Neck', 'Head'],
  // no separate Clavicle segment: a collarbone rotation different from the upper arm's pulled the shoulder skin
  // into a spike ("shoulders look like spikes"); the shoulder now follows the upper arm
  ...['L', 'R'].flatMap(s => [[`${s} UpperArm`, `${s} Forearm`], [`${s} Forearm`, `${s} Hand`], [`${s} Hand`, `${s} Finger2`],
    [`${s} Thigh`, `${s} Calf`], [`${s} Calf`, `${s} Foot`], [`${s} Foot`, `${s} Toe0`]])];
const id2 = (n) => names2.findIndex(x => x.toLowerCase() === n.toLowerCase());
const R = new Array(m2.nBones).fill(null);
for (const [a, b] of SEG) {
  const a2 = id2('Bip01 ' + a), b2 = id2('Bip01 ' + b), a1 = id1('Bip01 ' + a), b1 = id1('Bip01 ' + b);
  if ([a2, b2, a1, b1].some(x => x < 0)) { console.log('  (segment missing:', a, '->', b + ')'); continue; }
  R[a2] = rotBetween(sub(J2[b2], J2[a2]), sub(J1[b1], J1[a1]));
}
const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const rotOf = (i) => { for (let x = i; x >= 0; x = parent2[x]) if (R[x]) return R[x]; return I3; };
// overall scale: pelvis -> head height
const hgt = (J, a, b) => Math.hypot(...sub(J[b], J[a]));
const S = (J1[id1('Bip01 Pelvis')][1] - J1[id1('Bip01 L Foot')][1]) / (J2[id2('Bip01 Pelvis')][1] - J2[id2('Bip01 L Foot')][1]);
// lower body snaps onto the BR1 joints (feet stay on the ground in BR1 animations); the upper body keeps BR2's
// proportions and the BR1 skeleton offsets in the new model are changed to match (animations rotate joints)
const LOWER = /^Bip01 (Pelvis|Spine|[LR] (Thigh|Calf|Foot|Toe0))$/i;
// posed joint positions: mapped Bip01 joints snap onto BR1, everything else follows its parent
const P = new Array(m2.nBones).fill(null);
const posed = (i) => {
  if (P[i]) return P[i];
  if (direct[i] >= 0 && LOWER.test(names2[i])) return (P[i] = J1[direct[i]]);
  const p = parent2[i]; if (p < 0) return (P[i] = J1[id1('Bip01 Pelvis')]);
  return (P[i] = add(posed(p), mv(rotOf(p), scale(sub(J2[i], J2[p]), S))));
};
for (let i = 0; i < m2.nBones; i++) posed(i);

// ---- adapted BR1 skeleton (joint positions), written into the model's offset table
const inv = new Map(); names2.forEach((n, i) => { if (direct[i] >= 0) inv.set(direct[i], i); });
const J1n = [];
for (let b = 0; b < bones1.length; b++) {
  const p = bones1[b].parent, i2 = inv.get(b);
  if (i2 !== undefined && /^Bip01 /i.test(bones1[b].name) && !FACE1.test(bones1[b].name)) J1n[b] = posed(i2);
  else J1n[b] = p < 0 ? J1[b] : add(J1n[p], sub(J1[b], J1[p]));
}
const moved = bones1.map((b, i) => Math.hypot(...sub(J1n[i], J1[i]))).reduce((a, x) => Math.max(a, x), 0);
console.log('skeleton adapted to BR2 proportions, max joint move', moved.toFixed(2));
T.J.splice(0, T.J.length, ...J1n);
if (process.env.FACE_DBG) for (const [a, b] of [['Lip_top','Bip01 Ulip'],['Lip_bottom','Bip01 Llip'],['Lip_corners','Bip01 Cornerlip'],['Brow_left','Bip01 Brow'],['Jaw','Bip01 Jaw']]) console.log(a, posed(id2(a)).map(x=>x.toFixed(3)).join(','), b, J1n[id1(b)].map(x=>x.toFixed(3)).join(','));

// jiggle physics: BR1 simulates the hair chains / hair bands listed in RAYNE.JUG. Every BR2 hair (and ribbon) bone
// is bound to the nearest BR1 hair-physics bone at the same depth or deeper in its chain, so the hair swings in BR1.
{
  const hair1 = bones1.map((b, i) => i).filter(i => /Hair_|Bk Hair|Band0/i.test(bones1[i].name) && !/Hair_[BE]0/i.test(bones1[i].name));
  const depth2 = (i) => { const m = names2[i].match(/(\d\d)$/); return m ? +m[1] : 0; };
  const depth1 = (i) => { const m = bones1[i].name.match(/(\d\d)$/); return m ? +m[1] - 1 : 0; };
  let n = 0;
  names2.forEach((nm, i) => {
    if (!/^(hair_|ribbin)/i.test(nm)) return;
    // hair roots (…00) stay on the head: binding them to physics made the whole hairdo lift off like a helmet
    if (/^hair_/i.test(nm) && depth2(i) === 0) return;
    let best = -1, bd = Infinity;
    for (const b of hair1) { const d = Math.hypot(...sub(posed(i), J1n[b])) + 0.15 * Math.abs(depth1(b) - depth2(i)); if (d < bd) { bd = d; best = b; } }
    if (best >= 0) { map[i] = best; n++; }
  });
  console.log('hair bones bound to BR1 hair physics:', n);
}

// atlas layout: body texture gets the left BODY_W of the width (it carries the face/outfit detail), hair the top
// quarter of the remaining strip, BR1 blades the rest of the strip
const BODY_W = 0.75;
// ---- build the mesh in BR1 space; atlas UVs (material 0 = hair -> right top quarter strip, 1 = body -> left half)
const mesh = { noSeams: true, verts: [], tris: [], copyParts: { evilhand: 'lhand', mouth_evil: 'mouth', evileye_LEFT: 'eye_LEFT', evileye_RIGHT: 'eye_RIGHT' } };
for (const c of m2.chunks) {
  if (/lash/i.test((m2.parts[c.part] || {}).name || '')) continue; // alpha-cutout eyelashes: BR1 draws characters opaque
  // hair pieces (part_tophair, part_zhair) use rayne_hair.tif, everything else RAYNE.tif (the chunk header field at
  // +28 is NOT the material index: zhair has 1 there but its UVs are for the hair texture)
  const mat = /hair/i.test((m2.parts[c.part] || {}).name || '') ? 0 : 1, base = mesh.verts.length;
  for (const v of c.verts) {
    let p = [0, 0, 0], n = [0, 0, 0];
    for (const w of v.w) { const Rb = rotOf(w.bone); p = add(p, scale(add(posed(w.bone), mv(Rb, scale(w.pos, S))), w.weight)); n = add(n, scale(mv(Rb, v.normal), w.weight)); }
    const wm = new Map(); for (const w of v.w) wm.set(map[w.bone], (wm.get(map[w.bone]) || 0) + w.weight);
    const ws = [...wm].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([bone, weight]) => ({ bone, weight }));
    const uv = mat === 0 ? [BODY_W + v.uv[0] * (1 - BODY_W), v.uv[1] * 0.25] : [v.uv[0] * BODY_W, v.uv[1]];
    mesh.verts.push({ p, normal: norm(n), uv, w: ws });
  }
  for (const tr of c.tris) mesh.tris.push(tr.map(i => i + base));
}
if (process.env.BR2_DUMP) fs.writeFileSync(process.env.BR2_DUMP, JSON.stringify({ chunks: [{ verts: mesh.verts.map(v => ({ p: v.p, normal: v.normal, uv: v.uv })), tris: mesh.tris }] }));
for (const v of mesh.verts) v.partFromBone = true;
const r = fitc.fit(T, mesh);
// write the adapted joint offsets (bone-local from parent) into the model header
{
  const mdl = r.model;
  bones1.forEach((b, i) => { const o = b.parent < 0 ? J1n[i] : sub(J1n[i], J1n[b.parent]); mdl.offsets[i] = o; o.forEach((x, k) => mdl.raw.writeFloatLE(x, mdl.off.bones + i * 12 + k * 4)); });
}
// ---- BR1 Rayne's arm blades are part of her body mesh (blade bones under the forearms): keep the original blade
// geometry (bone-local positions, so it follows the blade bones) and remap its UVs into the free atlas area
// (right half below the hair) where the BR1 texture's blade region is copied.
const BLADE_UV = [[0.208, 0.503], [0.925, 0.980]], BLADE_RECT = [[BODY_W, 0.25], [1.0, 1.0]];
const bladeUV = (uv) => [0, 1].map(k => BLADE_RECT[0][k] + (uv[k] - BLADE_UV[0][k]) / (BLADE_UV[1][k] - BLADE_UV[0][k]) * (BLADE_RECT[1][k] - BLADE_RECT[0][k]));
let bladeTris = 0;
if (/^RAYNE$/i.test(N1)) {
  const stock = bfm.readBFM(f1);
  const isBlade = (v) => /Blade/.test(bones1[v.w.reduce((a, w) => w.weight > a.weight ? w : a, v.w[0]).bone].name);
  for (const c1 of stock.chunks) {
    const tris = c1.tris.filter(t => t.every(i => isBlade(c1.verts[i]))); if (!tris.length) continue;
    const dst = r.model.chunks.find(c => c.name === c1.name); if (!dst) continue;
    const remap = new Map();
    for (const t of tris) dst.tris.push(t.map(i => {
      if (!remap.has(i)) { const v = c1.verts[i]; remap.set(i, dst.verts.length); dst.verts.push({ ...v, w: v.w.map(w => ({ ...w })), uv: bladeUV(v.uv) }); }
      return remap.get(i);
    }));
    dst.modified = true; bladeTris += tris.length;
  }
  console.log('kept BR1 arm blades:', bladeTris, 'triangles');
}
// The engine creates one vertex buffer per piece and a 0-byte buffer fails ("APIDLLallocVertexBuffer - Unable to
// create vertex buffer"): pieces the new mesh doesn't use (BR1 hair rings, seams, ...) get one invisible
// degenerate triangle at their own bone.
for (const c of r.model.chunks) if (!c.verts.length || !c.tris.length) {
  const bone = r.model.parts[c.part] ? r.model.parts[c.part].bone : 0;
  const v = () => ({ p: J1n[bone].slice(), w: [{ bone, weight: 1, pos: [0, 0, 0] }], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0], binormal: [0, 0, 1] });
  Object.assign(c, { verts: [v(), v(), v()], tris: [[0, 1, 2]], modified: true });
}
const out = path.join(W, 'pod_extra', 'MODELS', N1 + '.BFM');
const buf = bfm.writeBFM(r.model, bones1);
if (PREVIEW) {
  const pv = path.join(W, 'br2', N1 + '_ported.BFM'); fs.writeFileSync(pv, buf);
  const mm = bfm.readBFM(pv); bfm.skin(mm, bones1);
  for (const view of ['front', 'side']) bfm.render(mm, path.join(W, 'br2', `ported_${view}.png`), view);
  console.log('preview written to', path.join(W, 'br2'), '(nothing installed)');
} else {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const bk = path.join(W, 'backup', 'MODELS'); fs.mkdirSync(bk, { recursive: true }); if (fs.existsSync(out) && !fs.existsSync(path.join(bk, N1 + '.BFM'))) fs.copyFileSync(out, path.join(bk, N1 + '.BFM')); // previous (smoothed) model
  fs.writeFileSync(out, buf); console.log('wrote', out);
}

// ---- texture atlases (1024x1024, BR1 texture names); 32-bit is forced for these in build.js
const tex1 = r.model.textures; // [diffuse, bump, gloss]
let AS = 2048; // atlas size, set per map (upscaled BR2 textures from work/br2/ART_HD when present)
const atlas = (bodyName, hairName, dstName, flat, size = 2048) => {
  AS = size;
  const ld = (n) => { const hd = path.join(W, 'br2', 'ART_HD', n + '.png'), fpath = fs.existsSync(hd) ? hd : path.join(W, 'br2', 'ART', n + '.png'); return fs.existsSync(fpath) ? t.pngDecode(fs.readFileSync(fpath)) : null; };
  const body = ld(bodyName), hair = ld(hairName), A = Buffer.alloc(AS * AS * 4);
  for (let i = 0; i < AS * AS; i++) A.set(flat, i * 4);
  const opaque = dstName === tex1[0];
  // BR2's gloss maps are much brighter than BR1's; BR1 turns them into strong white reflections -> halve them
  const dim = dstName === tex1[2] ? 0.5 : 1;
  if (dim !== 1) for (const im of [body, hair]) if (im) for (let i = 0; i < im.rgba.length; i += 4) for (let k = 0; k < 3; k++) im.rgba[i + k] = Math.round(im.rgba[i + k] * dim);
  const blit = (img, x0, y0, w, h) => { if (!img) return; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const sx = Math.min(img.w - 1, Math.floor(x * img.w / w)), sy = Math.min(img.h - 1, Math.floor(y * img.h / h)); A.set(img.rgba.subarray((sy * img.w + sx) * 4, (sy * img.w + sx) * 4 + 4), ((y0 + y) * AS + x0 + x) * 4); if (opaque) A[((y0 + y) * AS + x0 + x) * 4 + 3] = 255; } };
  blit(body, 0, 0, Math.round(AS * BODY_W), AS); blit(hair, Math.round(AS * BODY_W), 0, AS - Math.round(AS * BODY_W), AS / 4);
  // BR1 blade texture region (from the BR1 HD texture, kept as *.br1_backup) into the blade rectangle
  if (bladeTris) {
    const bk = path.join(W, 'hd', 'ART', path.parse(dstName).name.toUpperCase() + '.png.br1_backup');
    if (fs.existsSync(bk)) {
      const src = t.pngDecode(fs.readFileSync(bk)), [u0, v0] = BLADE_UV[0], [u1, v1] = BLADE_UV[1];
      const x0 = Math.round(BLADE_RECT[0][0] * AS), y0 = Math.round(BLADE_RECT[0][1] * AS), w = Math.round((BLADE_RECT[1][0] - BLADE_RECT[0][0]) * AS), h = Math.round((BLADE_RECT[1][1] - BLADE_RECT[0][1]) * AS);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx = Math.min(src.w - 1, Math.floor((u0 + (u1 - u0) * (x + 0.5) / w) * src.w)), sy = Math.min(src.h - 1, Math.floor((v0 + (v1 - v0) * (y + 0.5) / h) * src.h));
        const o = ((y0 + y) * AS + x0 + x) * 4; A.set(src.rgba.subarray((sy * src.w + sx) * 4, (sy * src.w + sx) * 4 + 4), o); if (opaque) A[o + 3] = 255;
      }
    }
  }
  const dst = path.join(PREVIEW ? path.join(W, 'br2') : path.join(W, 'hd', 'ART'), path.parse(dstName).name.toUpperCase() + '.png');
  if (!PREVIEW && fs.existsSync(dst) && !fs.existsSync(dst + '.br1_backup')) fs.copyFileSync(dst, dst + '.br1_backup');
  fs.writeFileSync(dst, t.pngEncode(AS, AS, A)); console.log('atlas', dst);
};
if (process.argv.includes('--keep-tex')) { console.log('textures kept (--keep-tex)'); process.exit(0); }
atlas(N2, N2 + '_HAIR', tex1[0], [0, 0, 0, 255], 2048); // 4096 crashed the game (hard crash, 2026-11-30)
atlas(N2 + '_BUMPMAP', N2 + '_HAIR_BUMPMAP', tex1[1], [128, 128, 255, 255]);
atlas(N2 + '_GLOSSMAP', N2 + '_HAIR_GLOSSMAP', tex1[2], [0, 0, 0, 255]);
