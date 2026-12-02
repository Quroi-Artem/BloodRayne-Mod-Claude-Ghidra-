#!/usr/bin/env node
// RTX Remix PBR materials from BloodRayne's own maps (automatic, no Remix toolkit needed).
//   node materials.js [--max 1024] [--flip-green] [--no-normals] [--emissive 6]
// Input : <game>\rtx_comp\texture_names.txt  (Remix texture hash -> game file name, written by the hook while playing;
//         it grows every session, so re-run this after playing new levels)
//         work\hd\ART\*.png (upscaled albedo + _BUMPMAP normal maps + _GLOSSMAP specular maps)
//         material triplets (diffuse, bump, gloss) from every level (.BST) and prop (.SMB)
// Output: <game>\rtx-remix\mods\BloodRayneMaterials\mod.usda + textures\*.dds (BC1/BC3 sRGB albedo, BC5 normals, BC4 roughness)
//
// Remix facts used (dxvk-remix remix-1.6.1 source): mods = rtx-remix\mods\<folder>\mod.usda; replacement material key =
// legacy material hash = stage-0 texture image hash (= the hook's hash); inputs:diffuse_texture, normalmap_texture,
// reflectionroughness_texture, reflection_roughness_constant, metallic_constant, enable_emission, emissive_mask_texture,
// emissive_intensity; replacement textures must be .dds. Normal maps: octahedral encoded (Remix toolkit format).
// Undo: delete the BloodRayneMaterials folder.
'use strict';
const fs = require('fs'), path = require('path');
const t = require('./brtool.js');

const GAME = (process.env.BR_GAME || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\BloodRayne Terminal Cut');
const W = path.join(__dirname, 'work'), HD = path.join(W, 'hd', 'ART');
const MOD = path.join(GAME, 'rtx-remix', 'mods', 'BloodRayneMaterials'), TEX = path.join(MOD, 'textures');
const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args[i + 1]; };
const MAX = +opt('--max', 1024), FLIPG = args.includes('--flip-green'), NONORM = args.includes('--no-normals');
const EMISSIVE_INTENSITY = +opt('--emissive', 6);

// ---------------------------------------------------------------- names
const base = (n) => path.parse(n.replace(/\\/g, '/')).name.toUpperCase();
const hdIndex = new Map(fs.readdirSync(HD).filter(f => /\.png$/i.test(f)).map(f => [base(f), path.join(HD, f)]));

const EXCLUDE = /BBWHITE|HUD|FONT|MENU|_LX_|REFLECT|VISIONS/i;
const PARTICLE = /FLAMESTRIP|DUSTSTRIP|GUTSTRIP|BLOODSTRIP|SMOKE|SPARK|FLAME|FIRE|EXPLO|MUZZLE|SPIRIT|FLARE|STEAM|SPLASH/i;
const EMISSIVE = /LITEGLOW|LIGHTBULB|FLIGHTBULB|LITEBULB|_LAMPGLOW|NEON|LAVA|_GLOW/i;

// diffuse -> {bump, gloss} from the game's own material blocks (248 bytes: f32[8] + 3 x {u32, char[68]})
const triplets = new Map();
function addMaterialBlock(buf, o) {
  const s = (k) => buf.toString('latin1', o + 36 + k * 72, o + 104 + k * 72).split('\0')[0];
  const d = s(0), b = s(1), g = s(2);
  if (d && (b || g) && !triplets.has(base(d))) triplets.set(base(d), { bump: b ? base(b) : null, gloss: g ? base(g) : null });
}
for (const dir of [path.join(W, 'levels', 'MODELS')]) if (fs.existsSync(dir))
  for (const f of fs.readdirSync(dir).filter(f => /\.bst$/i.test(f))) {
    const b = fs.readFileSync(path.join(dir, f)), n = b.readUInt32LE(0x6c);
    for (let i = 0; i < n; i++) addMaterialBlock(b, 0x70 + i * 248);
  }
{
  const smb = require('./smb.js'), dir = path.join(W, 'models', 'MODELS');
  for (const f of fs.readdirSync(dir).filter(f => /\.smb$/i.test(f)))
    for (const o of smb.readSMB(path.join(dir, f)).objects) addMaterialBlock(o.material, 0);
}
// fallback: the naming patterns used by the artists
function guess(b, kind) {
  const c = kind === 'bump' ? [b + '_BUMPMAP', b + 'B_BUMPMAP', b + '_B_BUMPMAP', b + '_BUMP_BUMPMAP'] : [b + '_GLOSSMAP', b + 'G_GLOSSMAP', b + '_G_GLOSSMAP'];
  return c.find(x => hdIndex.has(x)) || null;
}

// ---------------------------------------------------------------- image helpers
function load(name) { const p = hdIndex.get(name); if (!p) return null; return t.pngDecode(fs.readFileSync(p)); }
function resize(img, w, h) { // box filter down (or nearest up)
  if (img.w === w && img.h === h) return img;
  const out = new Uint8Array(w * h * 4), sx = img.w / w, sy = img.h / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * sx), y0 = Math.floor(y * sy), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx)), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    const acc = [0, 0, 0, 0]; let n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * img.w + xx) * 4; for (let c = 0; c < 4; c++) acc[c] += img.rgba[i + c]; n++; }
    for (let c = 0; c < 4; c++) out[(y * w + x) * 4 + c] = Math.round(acc[c] / n);
  }
  return { w, h, rgba: out };
}
function fit(img) { const s = Math.min(1, MAX / Math.max(img.w, img.h)); return resize(img, Math.max(4, Math.round(img.w * s)), Math.max(4, Math.round(img.h * s))); }
function mips(img) { const l = [img]; while (l[l.length - 1].w > 4 && l[l.length - 1].h > 4) { const p = l[l.length - 1]; l.push(resize(p, Math.max(4, p.w >> 1), Math.max(4, p.h >> 1))); } return l; }

// ---------------------------------------------------------------- BC encoders (4x4 blocks)
function block(img, bx, by, c) { const v = new Array(16); for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const xx = Math.min(img.w - 1, bx * 4 + x), yy = Math.min(img.h - 1, by * 4 + y); v[y * 4 + x] = img.rgba[(yy * img.w + xx) * 4 + c]; } return v; }
function bc4(vals, out, o) { // single channel, 8-value mode
  let lo = 255, hi = 0; for (const v of vals) { if (v < lo) lo = v; if (v > hi) hi = v; }
  out[o] = hi; out[o + 1] = lo;
  const pal = [hi, lo]; for (let i = 1; i < 7; i++) pal.push(((7 - i) * hi + i * lo) / 7);
  let bits = 0n;
  vals.forEach((v, i) => { let best = 0, bd = 1e9; pal.forEach((p, k) => { const d = Math.abs(p - v); if (d < bd) { bd = d; best = k; } }); if (hi === lo) best = 0; bits |= BigInt(best) << BigInt(3 * i); });
  for (let k = 0; k < 6; k++) out[o + 2 + k] = Number((bits >> BigInt(8 * k)) & 0xffn);
}
const to565 = (c) => ((c[0] >> 3) << 11) | ((c[1] >> 2) << 5) | (c[2] >> 3);
const from565 = (v) => [((v >> 11) & 31) * 255 / 31, ((v >> 5) & 63) * 255 / 63, (v & 31) * 255 / 31];
function bc1(px, out, o) { // px: 16 x [r,g,b]; principal-axis endpoints, 4-colour mode
  const m = [0, 1, 2].map(c => px.reduce((s, p) => s + p[c], 0) / 16);
  const cov = [0, 0, 0, 0, 0, 0]; for (const p of px) { const d = [p[0] - m[0], p[1] - m[1], p[2] - m[2]]; cov[0] += d[0] * d[0]; cov[1] += d[0] * d[1]; cov[2] += d[0] * d[2]; cov[3] += d[1] * d[1]; cov[4] += d[1] * d[2]; cov[5] += d[2] * d[2]; }
  let ax = [1, 1, 1]; for (let it = 0; it < 6; it++) { const n = [cov[0] * ax[0] + cov[1] * ax[1] + cov[2] * ax[2], cov[1] * ax[0] + cov[3] * ax[1] + cov[4] * ax[2], cov[2] * ax[0] + cov[4] * ax[1] + cov[5] * ax[2]]; const l = Math.hypot(...n); if (l < 1e-6) break; ax = n.map(x => x / l); }
  let mn = 1e9, mx = -1e9; for (const p of px) { const d = (p[0] - m[0]) * ax[0] + (p[1] - m[1]) * ax[1] + (p[2] - m[2]) * ax[2]; if (d < mn) mn = d; if (d > mx) mx = d; }
  const cl = (v) => Math.max(0, Math.min(255, Math.round(v)));
  let e0 = to565(m.map((x, k) => cl(x + ax[k] * mx))), e1 = to565(m.map((x, k) => cl(x + ax[k] * mn)));
  if (e0 < e1) [e0, e1] = [e1, e0];
  let idx = 0;
  if (e0 !== e1) {
    const c0 = from565(e0), c1 = from565(e1), pal = [c0, c1, c0.map((x, k) => (2 * x + c1[k]) / 3), c0.map((x, k) => (x + 2 * c1[k]) / 3)];
    px.forEach((p, i) => { let best = 0, bd = 1e9; pal.forEach((q, k) => { const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (d < bd) { bd = d; best = k; } }); idx |= best << (2 * i); });
  }
  out.writeUInt16LE(e0, o); out.writeUInt16LE(e1, o + 2); out.writeUInt32LE(idx >>> 0, o + 4);
}
// DXGI: 72 BC1_UNORM_SRGB, 78 BC3_UNORM_SRGB, 80 BC4_UNORM, 83 BC5_UNORM
function writeDDS(file, img, dxgi) {
  const levels = mips(img), bpb = dxgi === 72 || dxgi === 80 ? 8 : 16;
  const parts = [];
  for (const L of levels) {
    const bw = Math.ceil(L.w / 4), bh = Math.ceil(L.h / 4), buf = Buffer.alloc(bw * bh * bpb);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * bpb;
      if (dxgi === 80) bc4(block(L, bx, by, 0), buf, o);
      else if (dxgi === 83) { bc4(block(L, bx, by, 0), buf, o); bc4(block(L, bx, by, 1), buf, o + 8); }
      else {
        const r = block(L, bx, by, 0), g = block(L, bx, by, 1), b = block(L, bx, by, 2), px = r.map((x, i) => [x, g[i], b[i]]);
        if (dxgi === 78) { bc4(block(L, bx, by, 3), buf, o); bc1(px, buf, o + 8); } else bc1(px, buf, o);
      }
    }
    parts.push(buf);
  }
  const h = Buffer.alloc(4 + 124 + 20);
  h.write('DDS ', 0, 'latin1');
  const H = (off, v) => h.writeUInt32LE(v >>> 0, 4 + off);
  H(0, 124); H(4, 0x1 | 0x2 | 0x4 | 0x1000 | 0x20000 | 0x80000); H(8, img.h); H(12, img.w); H(16, parts[0].length); H(24, levels.length);
  H(72, 32); H(76, 0x4); h.write('DX10', 4 + 80, 'latin1'); H(104, 0x1000 | 0x400000 | 0x8);
  h.writeUInt32LE(dxgi, 128); h.writeUInt32LE(3, 132); h.writeUInt32LE(0, 136); h.writeUInt32LE(1, 140); h.writeUInt32LE(0, 144);
  fs.writeFileSync(file, Buffer.concat([h, ...parts]));
}

// ---------------------------------------------------------------- texture builders (cached per game texture name)
const made = new Map();
function albedo(name) {
  const k = 'a:' + name; if (made.has(k)) return made.get(k);
  const img = load(name); if (!img) { made.set(k, null); return null; }
  const f = fit(img), alpha = f.rgba.some((v, i) => i % 4 === 3 && v < 250), file = name.replace(/[^A-Z0-9_-]/gi, '_') + '_a.dds';
  writeDDS(path.join(TEX, file), f, alpha ? 78 : 72); made.set(k, file); return file;
}
function normal(name) {
  const k = 'n:' + name; if (made.has(k)) return made.get(k);
  const img = load(name); if (!img) { made.set(k, null); return null; }
  const f = fit(img), o = new Uint8Array(f.w * f.h * 4);
  for (let i = 0; i < f.w * f.h; i++) {
    let x = f.rgba[i * 4] / 127.5 - 1, y = f.rgba[i * 4 + 1] / 127.5 - 1, z = f.rgba[i * 4 + 2] / 127.5 - 1;
    if (FLIPG) y = -y;
    const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
    const s = Math.abs(x) + Math.abs(y) + Math.abs(z); let px = x / s, py = y / s;
    if (z < 0) { const ox = (1 - Math.abs(py)) * Math.sign(px || 1), oy = (1 - Math.abs(px)) * Math.sign(py || 1); px = ox; py = oy; }
    o[i * 4] = Math.round((px * 0.5 + 0.5) * 255); o[i * 4 + 1] = Math.round((py * 0.5 + 0.5) * 255); o[i * 4 + 3] = 255;
  }
  const file = name.replace(/[^A-Z0-9_-]/gi, '_') + '_n.dds'; writeDDS(path.join(TEX, file), { w: f.w, h: f.h, rgba: o }, 83); made.set(k, file); return file;
}
function roughness(name) {
  const k = 'r:' + name; if (made.has(k)) return made.get(k);
  const img = load(name); if (!img) { made.set(k, null); return null; }
  const f = fit(img), o = new Uint8Array(f.w * f.h * 4);
  for (let i = 0; i < f.w * f.h; i++) { // brighter specular = smoother; 1.0 -> 0.25 roughness, 0 -> 0.95
    const lum = (0.3 * f.rgba[i * 4] + 0.59 * f.rgba[i * 4 + 1] + 0.11 * f.rgba[i * 4 + 2]) / 255;
    o[i * 4] = Math.round((0.95 - 0.7 * Math.min(1, lum * 1.4)) * 255);
  }
  const file = name.replace(/[^A-Z0-9_-]/gi, '_') + '_r.dds'; writeDDS(path.join(TEX, file), { w: f.w, h: f.h, rgba: o }, 80); made.set(k, file); return file;
}

// ---------------------------------------------------------------- main
const namesFile = path.join(GAME, 'rtx_comp', 'texture_names.txt');
const entries = fs.readFileSync(namesFile, 'latin1').split(/\r?\n/).map(l => l.match(/^0x([0-9A-F]{16}) (.+)$/i)).filter(Boolean).map(m => ({ hash: m[1].toUpperCase(), name: base(m[2]) }));
fs.mkdirSync(TEX, { recursive: true });
const mats = []; let nN = 0, nR = 0, nE = 0, skipped = 0;
for (const { hash, name } of entries) {
  if (EXCLUDE.test(name) || PARTICLE.test(name) || /_BUMPMAP|_GLOSSMAP/.test(name)) { skipped++; continue; }
  const tr = triplets.get(name) || {};
  const bump = NONORM ? null : (tr.bump && hdIndex.has(tr.bump) ? tr.bump : guess(name, 'bump'));
  const gloss = tr.gloss && hdIndex.has(tr.gloss) ? tr.gloss : guess(name, 'gloss');
  const emissive = EMISSIVE.test(name);
  if (!bump && !gloss && !emissive) { skipped++; continue; }
  const a = albedo(name); if (!a) { skipped++; continue; }
  const m = { hash, name, a, n: bump ? normal(bump) : null, r: gloss ? roughness(gloss) : null, emissive };
  if (m.n) nN++; if (m.r) nR++; if (emissive) nE++;
  mats.push(m);
  if (mats.length % 25 === 0) console.log(`${mats.length} materials...`);
}

const L = ['#usda 1.0', '(', '    doc = "BloodRayne RTX: PBR materials generated from the game\'s own bump/gloss maps by materials.js"', '    metersPerUnit = 0.01', '    upAxis = "Y"', ')', '', 'over "RootNode"', '{', '    over "Looks"', '    {'];
for (const m of mats) {
  const p = `/RootNode/Looks/mat_${m.hash}/Shader.outputs:out`;
  L.push(`        # ${m.name}`, `        def Material "mat_${m.hash}"`, '        {',
    `            token outputs:mdl:displacement.connect = <${p}>`, `            token outputs:mdl:surface.connect = <${p}>`, `            token outputs:mdl:volume.connect = <${p}>`,
    '            def Shader "Shader"', '            {',
    '                uniform token info:implementationSource = "sourceAsset"',
    '                uniform asset info:mdl:sourceAsset = @AperturePBR_Opacity.mdl@',
    '                uniform token info:mdl:sourceAsset:subIdentifier = "AperturePBR_Opacity"',
    `                asset inputs:diffuse_texture = @./textures/${m.a}@ ( colorSpace = "auto" )`);
  if (m.n) L.push(`                asset inputs:normalmap_texture = @./textures/${m.n}@ ( colorSpace = "raw" )`);
  if (m.r) L.push(`                asset inputs:reflectionroughness_texture = @./textures/${m.r}@ ( colorSpace = "raw" )`);
  else L.push('                float inputs:reflection_roughness_constant = 0.8');
  L.push('                float inputs:metallic_constant = 0');
  if (m.emissive) L.push('                bool inputs:enable_emission = 1', `                asset inputs:emissive_mask_texture = @./textures/${m.a}@ ( colorSpace = "auto" )`, `                float inputs:emissive_intensity = ${EMISSIVE_INTENSITY}`);
  L.push('                token outputs:out', '            }', '        }');
}
L.push('    }', '}', '');
fs.writeFileSync(path.join(MOD, 'mod.usda'), L.join('\n'));
const mb = fs.readdirSync(TEX).reduce((s, f) => s + fs.statSync(path.join(TEX, f)).size, 0) / 1048576;
console.log(`${mats.length} Remix materials (${nN} normal maps, ${nR} roughness maps, ${nE} emissive) from ${entries.length} seen textures, ${skipped} skipped; textures ${mb.toFixed(0)} MB -> ${MOD}`);
