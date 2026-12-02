#!/usr/bin/env node
// Per-surface gloss maps for the engine's own specular shaders (levels and props).
//   node world_gloss.js [--size 512] [--minShared 3] [--dry]
// Most world materials point at a handful of shared 64x64 gloss tiles (spec_metal, spec_concrete, spec_map_1/2, ...),
// so the highlight has nothing to do with the surface under it. For every material whose gloss map is shared by at
// least --minShared different colour textures:
//   - a new gloss map <COLOUR>_GLOSSMAP is generated from the HD colour texture: the shared map's mean brightness is
//     the material's overall shininess (the artist's choice), modulated per pixel (raised / bright detail shinier,
//     cracks, grime and dark dirt duller; metals tinted by their colour);
//   - the material's gloss slot is pointed at it (levels -> work\pod_extra\MODELS\<LEVEL>.BST, props -> .SMB);
//   - new textures are listed in work\new_textures.json (build.js uses it as their format record: 32-bit).
// Undo: delete the written .BST/.SMB files in pod_extra\MODELS, the *_GLOSSMAP pngs listed in new_textures.json.
'use strict';
const fs = require('fs'), path = require('path'), t = require('./brtool.js');
const a = process.argv.slice(2), opt = (k, d) => { const i = a.indexOf(k); return i < 0 ? d : +a[i + 1]; };
const SIZE = opt('--size', 512), MIN_SHARED = opt('--minShared', 3), DRY = a.includes('--dry');
const W = path.join(__dirname, 'work'), HD = path.join(W, 'hd', 'ART'), ORIG = path.join(W, 'orig', 'ART'), OUTM = path.join(W, 'pod_extra', 'MODELS');
const key = (n) => path.parse(n).name.toUpperCase();
const png = (dir, n) => { const p = path.join(dir, n + '.png'); return fs.existsSync(p) ? p : null; };

// ---- every material block: levels (table at 0x70) and props (one material per object, smb.js layout)
const files = [];
for (const f of fs.readdirSync(path.join(W, 'levels', 'MODELS')).filter(f => /\.bst$/i.test(f))) {
  const src = fs.existsSync(path.join(OUTM, f)) ? path.join(OUTM, f) : path.join(W, 'levels', 'MODELS', f);
  const b = Buffer.from(fs.readFileSync(src)), n = b.readUInt32LE(0x6c), mats = [];
  for (let i = 0; i < n; i++) mats.push(0x70 + i * 248);
  files.push({ f, b, mats });
}
{ // props: walk objects like smb.js readSMB (material = 248 bytes at object + 52)
  const smb = require('./smb.js');
  for (const f of fs.readdirSync(path.join(W, 'models', 'MODELS')).filter(f => /\.smb$/i.test(f))) {
    const src = fs.existsSync(path.join(OUTM, f)) ? path.join(OUTM, f) : path.join(W, 'models', 'MODELS', f);
    let b; try { b = Buffer.from(fs.readFileSync(src)); smb.readSMB(src); } catch (e) { continue; }
    // locate material blocks by their signature (f32 1.0 at +0, f32 32.0 at +8) followed by a .tif name at +36
    const mats = [];
    for (let o = 0; o + 248 <= b.length; o += 4) if (b.readFloatLE(o) === 1 && b.readFloatLE(o + 8) === 32 && /\.tif$/i.test(b.toString('latin1', o + 36, o + 104).split('\0')[0])) mats.push(o);
    if (mats.length) files.push({ f, b, mats });
  }
}
const slot = (b, o, k) => b.toString('latin1', o + 36 + k * 72, o + 104 + k * 72).split('\0')[0];
const setSlot = (b, o, k, s) => { b.fill(0, o + 36 + k * 72, o + 104 + k * 72); b.write(s, o + 36 + k * 72, 'latin1'); };

// shared gloss maps: used by >= MIN_SHARED different colour textures
const users = new Map();
for (const { b, mats } of files) for (const o of mats) { const g = slot(b, o, 2), d = slot(b, o, 0); if (g && d) { const k = key(g); if (!users.has(k)) users.set(k, new Set()); users.get(k).add(key(d)); } }
const shared = new Set([...users].filter(([, s]) => s.size >= MIN_SHARED).map(([g]) => g));
console.log('shared gloss maps:', [...shared].join(', '));

const meanOf = (g) => { const p = png(HD, g) || png(ORIG, g); if (!p) return 0.4; const im = t.pngDecode(fs.readFileSync(p)); let s = 0; for (let i = 0; i < im.w * im.h; i++) s += (im.rgba[i * 4] + im.rgba[i * 4 + 1] + im.rgba[i * 4 + 2]) / 765; return s / (im.w * im.h); };
const glossMean = new Map([...shared].map(g => [g, meanOf(g)]));
const isMetal = (g) => /metal|ceramic|chrome|steel/i.test(g);
const made = new Map(); // COLOUR -> new gloss name
const newTex = fs.existsSync(path.join(W, 'new_textures.json')) ? JSON.parse(fs.readFileSync(path.join(W, 'new_textures.json'))) : {};

function makeGloss(d, g) {
  const name = d + '_GLOSSMAP';
  if (made.has(d)) return made.get(d);
  const cp = png(HD, d); if (!cp) { made.set(d, null); return null; }
  const col0 = t.pngDecode(fs.readFileSync(cp)), sw = Math.min(SIZE, col0.w), sh = Math.round(col0.h * sw / col0.w);
  const col = col0.w === sw ? col0 : { w: sw, h: sh, rgba: t.resize(col0.rgba, col0.w, col0.h, sw, sh) };
  const N = sw * sh, L = new Float32Array(N); let mean = 0;
  for (let i = 0; i < N; i++) { L[i] = (0.3 * col.rgba[i * 4] + 0.59 * col.rgba[i * 4 + 1] + 0.11 * col.rgba[i * 4 + 2]) / 255; mean += L[i]; }
  mean = Math.max(0.05, mean / N);
  // wrap-around box blur for the local average (cavity = darker than surroundings)
  const r = Math.max(2, Math.round(sw / 96)), tmp = new Float32Array(N), bl = new Float32Array(N), wx = (x) => ((x % sw) + sw) % sw, wy = (y) => ((y % sh) + sh) % sh;
  for (let y = 0; y < sh; y++) { let s = 0; for (let x = -r; x <= r; x++) s += L[y * sw + wx(x)]; for (let x = 0; x < sw; x++) { tmp[y * sw + x] = s / (2 * r + 1); s += L[y * sw + wx(x + r + 1)] - L[y * sw + wx(x - r)]; } }
  for (let x = 0; x < sw; x++) { let s = 0; for (let y = -r; y <= r; y++) s += tmp[wy(y) * sw + x]; for (let y = 0; y < sh; y++) { bl[y * sw + x] = s / (2 * r + 1); s += tmp[wy(y + r + 1) * sw + x] - tmp[wy(y - r) * sw + x]; } }
  const base = glossMean.get(g), metal = isMetal(g), out = Buffer.alloc(N * 4);
  for (let i = 0; i < N; i++) {
    const rel = L[i] / mean, hp = (L[i] - bl[i]) / mean;
    // saturation: rust, moss and painted dirt are duller than bare material
    const R = col.rgba[i * 4] / 255, G = col.rgba[i * 4 + 1] / 255, B = col.rgba[i * 4 + 2] / 255, mx = Math.max(R, G, B), sat = mx > 0.02 ? (mx - Math.min(R, G, B)) / mx : 0;
    let v = base * Math.min(1.7, Math.max(0.12, 0.45 + 0.55 * rel + 1.6 * hp)) * (1 - 0.45 * Math.max(0, sat - 0.35));
    v = Math.min(1, v);
    for (let k = 0; k < 3; k++) { const tint = metal ? 0.55 + 0.45 * (col.rgba[i * 4 + k] / 255) / Math.max(0.05, L[i]) : 1; out[i * 4 + k] = Math.round(Math.min(1, v * tint) * 255); }
    out[i * 4 + 3] = 255;
  }
  if (!DRY) {
    fs.writeFileSync(path.join(HD, name + '.png'), t.pngEncode(sw, sh, out));
    const dm = path.join(ORIG, d + '.meta.json'), mips = fs.existsSync(dm) ? JSON.parse(fs.readFileSync(dm)).mips : 2;
    newTex[name + '.png'] = { name: 'ART\\' + name + '.TEX', fmt: 3, w: sw, h: sh, mips };
  }
  made.set(d, name); return name;
}

let changed = 0, filesChanged = 0;
for (const fl of files) {
  let any = false;
  for (const o of fl.mats) {
    const g = key(slot(fl.b, o, 2)), d = key(slot(fl.b, o, 0));
    if (!shared.has(g) || !d) continue;
    const n = makeGloss(d, g); if (!n) continue;
    const s = n + '.tif'; if (s.length > 67) continue;
    setSlot(fl.b, o, 2, s); any = true; changed++;
  }
  if (any && !DRY) { fs.mkdirSync(OUTM, { recursive: true }); fs.writeFileSync(path.join(OUTM, fl.f), fl.b); filesChanged++; }
}
if (!DRY) fs.writeFileSync(path.join(W, 'new_textures.json'), JSON.stringify(newTex, null, 1));
console.log(`materials repointed: ${changed} in ${filesChanged} files; new gloss maps: ${[...made.values()].filter(Boolean).length}`);
