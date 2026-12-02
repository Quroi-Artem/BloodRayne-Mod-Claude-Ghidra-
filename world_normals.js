#!/usr/bin/env node
// Rebuild every world / prop bump map (normal map) for the HD textures, natively for the engine's own bump shaders.
//   node world_normals.js [--strength 0.5] [--filter NAME] [--dry]
// Why: the HD bump maps were produced by the photo upscaler (soft, not unit length) and stored as 8-bit paletted
// textures (256 normal directions -> stepped lighting). For each bump map used by a level (.BST) or prop (.SMB):
//   1. the ORIGINAL bump map (work\orig\ART) is enlarged to the HD colour texture's size with wrap-around bilinear
//      filtering of the normal vectors, re-normalised (keeps the artist's shapes, removes palette steps);
//   2. fine relief from the upscaled colour texture (high-passed luminance gradient: grain, mortar, cracks) is added,
//      with the X/Y sign convention measured from the original map (detail_normals.js method);
//   3. written to work\hd\ART\<BUMP>.png and listed in work\truecolor.txt so build.js stores it 32-bit.
// The previous HD bump map is moved to work\backup\bump_hd\ (run again = rebuilt from the originals, safe).
'use strict';
const fs = require('fs'), path = require('path'), t = require('./brtool.js'), smb = require('./smb.js');
const a = process.argv.slice(2), opt = (k, d) => { const i = a.indexOf(k); return i < 0 ? d : +a[i + 1]; };
const STR = opt('--strength', 0.5), FILTER = a.includes('--filter') ? a[a.indexOf('--filter') + 1].toUpperCase() : null, DRY = a.includes('--dry');
const W = path.join(__dirname, 'work'), ORIG = path.join(W, 'orig', 'ART'), HD = path.join(W, 'hd', 'ART'), BK = path.join(W, 'backup', 'bump_hd');
const key = (n) => path.parse(n).name.toUpperCase();

// ---- bump -> colour texture pairs from every level and prop material (248 bytes: 3 x {u32, char[68]} at +32)
const pairs = new Map(); // BUMP -> Map(DIFFUSE -> uses)
const addPair = (d, b) => { if (!d || !b) return; d = key(d); b = key(b); if (!pairs.has(b)) pairs.set(b, new Map()); pairs.get(b).set(d, (pairs.get(b).get(d) || 0) + 1); };
for (const f of fs.readdirSync(path.join(W, 'levels', 'MODELS')).filter(f => /\.bst$/i.test(f))) {
  const b = fs.readFileSync(path.join(W, 'levels', 'MODELS', f)), n = b.readUInt32LE(0x6c);
  for (let i = 0; i < n; i++) { const o = 0x70 + i * 248, s = [36, 108, 180].map(k => b.toString('latin1', o + k, o + k + 68).split('\0')[0]); addPair(s[0], s[1]); }
}
for (const f of fs.readdirSync(path.join(W, 'models', 'MODELS')).filter(f => /\.smb$/i.test(f))) {
  try { for (const obj of smb.readSMB(path.join(W, 'models', 'MODELS', f)).objects || []) addPair(obj.textures[0], obj.textures[1]); } catch (e) { /* unusual prop file */ }
}
console.log('bump maps referenced:', pairs.size);

const findPng = (dir, name) => { const p = path.join(dir, name + '.png'); return fs.existsSync(p) ? p : null; };
const tc = new Set(fs.existsSync(path.join(W, 'truecolor.txt')) ? fs.readFileSync(path.join(W, 'truecolor.txt'), 'utf8').split(/\r?\n/).map(s => s.trim().toUpperCase()).filter(Boolean) : []);
fs.mkdirSync(BK, { recursive: true });
let done = 0, skipped = 0; const conv = { agree: 0, measured: 0 };
for (const [bump, dmap] of pairs) {
  if (FILTER && !bump.includes(FILTER)) continue;
  const srcP = findPng(ORIG, bump), metaP = path.join(ORIG, bump + '.meta.json');
  const diff = [...dmap].sort((x, y) => y[1] - x[1]).map(x => x[0]).find(d => findPng(HD, d));
  if (!srcP || !fs.existsSync(metaP) || !diff) { skipped++; continue; }
  const src = t.pngDecode(fs.readFileSync(srcP)), col0 = t.pngDecode(fs.readFileSync(findPng(HD, diff)));
  // base shapes: the upscaled HD bump map when there is one (crisper than enlarging the 256px original), else the original
  const hdBumpP = fs.existsSync(path.join(BK, bump + '.png')) ? path.join(BK, bump + '.png') : findPng(HD, bump);
  const base = hdBumpP ? t.pngDecode(fs.readFileSync(hdBumpP)) : src;
  // target size: the HD colour texture's resolution, in the bump map's own aspect ratio
  const scale = Math.max(1, Math.min(8, Math.round(Math.max(col0.w / src.w, col0.h / src.h))));
  const Wt = src.w * scale, Ht = src.h * scale;
  // 1. original normals, wrap-around bilinear enlargement of the vectors
  const N = new Float32Array(Wt * Ht * 3);
  const bs = base.w / Wt; // base texels per output texel
  const sv = (x, y, k) => base.rgba[(((y % base.h) + base.h) % base.h * base.w + (((x % base.w) + base.w) % base.w)) * 4 + k] / 127.5 - 1;
  for (let y = 0; y < Ht; y++) for (let x = 0; x < Wt; x++) {
    const fx = (x + 0.5) * bs - 0.5, fy = (y + 0.5) * (base.h / Ht) - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
    let v = [0, 0, 0];
    for (let k = 0; k < 3; k++) v[k] = (sv(x0, y0, k) * (1 - ax) + sv(x0 + 1, y0, k) * ax) * (1 - ay) + (sv(x0, y0 + 1, k) * (1 - ax) + sv(x0 + 1, y0 + 1, k) * ax) * ay;
    const l = Math.hypot(...v) || 1; for (let k = 0; k < 3; k++) N[(y * Wt + x) * 3 + k] = v[k] / l;
  }
  // 2. detail from the HD colour texture (resized to the bump size), wrap-around high pass
  const col = col0.w === Wt && col0.h === Ht ? col0 : { w: Wt, h: Ht, rgba: t.resize(col0.rgba, col0.w, col0.h, Wt, Ht) };
  const L = new Float32Array(Wt * Ht);
  for (let i = 0; i < Wt * Ht; i++) L[i] = (0.3 * col.rgba[i * 4] + 0.59 * col.rgba[i * 4 + 1] + 0.11 * col.rgba[i * 4 + 2]) / 255;
  const box = (s, r) => { const tmp = new Float32Array(Wt * Ht), out = new Float32Array(Wt * Ht), wx = (x) => ((x % Wt) + Wt) % Wt, wy = (y) => ((y % Ht) + Ht) % Ht;
    for (let y = 0; y < Ht; y++) { let acc = 0; for (let x = -r; x <= r; x++) acc += s[y * Wt + wx(x)]; for (let x = 0; x < Wt; x++) { tmp[y * Wt + x] = acc / (2 * r + 1); acc += s[y * Wt + wx(x + r + 1)] - s[y * Wt + wx(x - r)]; } }
    for (let x = 0; x < Wt; x++) { let acc = 0; for (let y = -r; y <= r; y++) acc += tmp[wy(y) * Wt + x]; for (let y = 0; y < Ht; y++) { out[y * Wt + x] = acc / (2 * r + 1); acc += tmp[wy(y + r + 1) * Wt + x] - tmp[wy(y - r) * Wt + x]; } }
    return out; };
  const r = Math.max(2, Math.round(scale * 1.5)), bl = box(L, r), Hh = new Float32Array(Wt * Ht);
  for (let i = 0; i < Wt * Ht; i++) Hh[i] = L[i] - bl[i];
  const at = (arr, x, y) => arr[(((y % Ht) + Ht) % Ht) * Wt + (((x % Wt) + Wt) % Wt)];
  // sign convention: original normal xy vs low-passed luminance gradient
  const bg = box(L, Math.max(1, scale)); let cx = 0, cy = 0;
  for (let y = 0; y < Ht; y += 2) for (let x = 0; x < Wt; x += 2) { const i = y * Wt + x; cx += N[i * 3] * (at(bg, x + 1, y) - at(bg, x - 1, y)); cy += N[i * 3 + 1] * (at(bg, x, y + 1) - at(bg, x, y - 1)); }
  const sx = cx <= 0 ? -1 : 1, sy = cy <= 0 ? -1 : 1; conv.measured++; if (sx === -1 && sy === 1) conv.agree++;
  const K = STR * 6;
  const out = Buffer.alloc(Wt * Ht * 4);
  for (let y = 0; y < Ht; y++) for (let x = 0; x < Wt; x++) {
    const i = y * Wt + x;
    let nx = N[i * 3] + sx * (at(Hh, x + 1, y) - at(Hh, x - 1, y)) * 0.5 * K, ny = N[i * 3 + 1] + sy * (at(Hh, x, y + 1) - at(Hh, x, y - 1)) * 0.5 * K, nz = N[i * 3 + 2];
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    out[i * 4] = Math.round((nx * 0.5 + 0.5) * 255); out[i * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255); out[i * 4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    out[i * 4 + 3] = src.rgba[((Math.floor(y / scale)) * src.w + Math.floor(x / scale)) * 4 + 3];
  }
  if (!DRY) {
    const dst = path.join(HD, bump + '.png');
    if (fs.existsSync(dst) && !fs.existsSync(path.join(BK, bump + '.png'))) fs.renameSync(dst, path.join(BK, bump + '.png'));
    fs.writeFileSync(dst, t.pngEncode(Wt, Ht, out));
    tc.add(JSON.parse(fs.readFileSync(metaP)).name.toUpperCase());
  }
  done++; if (done % 100 === 0 || FILTER) console.log(`${done}  ${bump}  ${src.w}x${src.h} -> ${Wt}x${Ht}  detail from ${diff}  sign ${sx},${sy}`);
}
if (!DRY) fs.writeFileSync(path.join(W, 'truecolor.txt'), [...tc].sort().join('\r\n') + '\r\n');
console.log(`rebuilt ${done} bump maps, skipped ${skipped} (no original or no HD colour texture); sign conventions: ${conv.agree}/${conv.measured} = (-1,+1)`);
