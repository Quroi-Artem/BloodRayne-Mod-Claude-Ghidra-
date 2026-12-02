#!/usr/bin/env node
// Recolour the ported BR2 Rayne atlas to BloodRayne 1's palette (pale cool skin, deep auburn hair, crimson leather),
// keeping all BR2 detail: per-class colour transfer in Lab space (mean/std of each class matched to BR1's texture).
//   node rayne_grade.js [--strength 0.85] [--stats]      (then re-run ao_bake.js for the final RAYNE.png)
// Input : work\hd\ART\RAYNE.png.noao.png  (BR2 atlas before AO; the original is kept in work\backup\RAYNE.noao.orig.png)
//         work\hd\ART\RAYNE.png.br1_backup (BR1 texture = palette reference)
// Atlas (br2_to_br1.js): body = left 75% of the width, hair = right strip top quarter, BR1 blades = the rest (untouched).
'use strict';
const fs = require('fs'), path = require('path'), t = require('./brtool.js');
const A = process.argv.slice(2), STR = A.includes('--strength') ? +A[A.indexOf('--strength') + 1] : 0.85, STATS = A.includes('--stats');
const HD = path.join(__dirname, 'work', 'hd', 'ART'), BK = path.join(__dirname, 'work', 'backup');
const src = path.join(HD, 'RAYNE.png.noao.png'), orig = path.join(BK, 'RAYNE.noao.orig.png');
if (!fs.existsSync(orig)) fs.copyFileSync(src, orig);
const img = t.pngDecode(fs.readFileSync(orig)), ref = t.pngDecode(fs.readFileSync(path.join(HD, 'RAYNE.png.br1_backup')));

// sRGB <-> Lab (D65)
const lin = (c) => (c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4), gam = (c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const f = (x) => x > 216 / 24389 ? Math.cbrt(x) : (24389 / 27 * x + 16) / 116, fi = (x) => x * x * x > 216 / 24389 ? x * x * x : (116 * x - 16) / (24389 / 27);
function lab(r, g, b) { r = lin(r); g = lin(g); b = lin(b); const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b, Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const fx = f(X), fy = f(Y), fz = f(Z); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; }
function rgb(L, a, b) { const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200; const X = fi(fx) * 0.95047, Y = fi(fy), Z = fi(fz) * 1.08883;
  const r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z, g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z, bb = 0.0557 * X - 0.204 * Y + 1.057 * Z; return [r, g, bb].map(v => Math.max(0, Math.min(255, Math.round(gam(Math.max(0, v)))))); }
// soft class memberships from hue / saturation / lightness
const hsl = (r, g, b) => { const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, l = (mx + mn) / 2, d = mx - mn; let h = 0;
  if (d > 1e-6) { if (mx === r / 255) h = ((g - b) / 255 / d) % 6; else if (mx === g / 255) h = (b - r) / 255 / d + 2; else h = (r - g) / 255 / d + 4; h *= 60; if (h < 0) h += 360; }
  return [h, d < 1e-6 ? 0 : d / (1 - Math.abs(2 * l - 1)), l]; };
const smooth = (e0, e1, x) => { const t2 = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t2 * t2 * (3 - 2 * t2); };
const band = (x, a, b, w) => smooth(a - w, a, x) * (1 - smooth(b, b + w, x));
function classes(r, g, b, hairRegion) {
  const [h, s, l] = hsl(r, g, b), hh = h > 180 ? h - 360 : h; // hue around red: -180..180
  const skin = band(hh, 8, 40, 8) * band(s, 0.12, 0.62, 0.1) * smooth(0.3, 0.42, l) * (hairRegion ? 0 : 1);
  const red = band(hh, -25, 12, 6) * smooth(0.45, 0.62, s) * smooth(0.06, 0.14, l) * (1 - skin) * (hairRegion ? 0 : 1);
  const hair = hairRegion ? smooth(0.25, 0.4, s) * smooth(0.04, 0.1, l) : 0;
  return { skin, red, hair };
}
function stats(im, region, wantHairRegion) {
  const acc = { skin: [0, 0, 0, 0, 0, 0, 0], red: [0, 0, 0, 0, 0, 0, 0], hair: [0, 0, 0, 0, 0, 0, 0] };
  for (let y = 0; y < im.h; y += 2) for (let x = 0; x < im.w; x += 2) {
    const reg = region(x / im.w, y / im.h); if (!reg) continue;
    const i = (y * im.w + x) * 4, c = classes(im.rgba[i], im.rgba[i + 1], im.rgba[i + 2], reg === 'hair' || wantHairRegion === 'all');
    const L = lab(im.rgba[i], im.rgba[i + 1], im.rgba[i + 2]);
    for (const k of ['skin', 'red', 'hair']) { const w = c[k]; if (w < 0.05) continue; const q = acc[k]; q[0] += w; for (let j = 0; j < 3; j++) { q[1 + j] += w * L[j]; q[4 + j] += w * L[j] * L[j]; } }
  }
  const out = {}; for (const k in acc) { const q = acc[k], n = q[0] || 1, m = [q[1] / n, q[2] / n, q[3] / n]; out[k] = { n: q[0], mean: m, sd: [0, 1, 2].map(j => Math.sqrt(Math.max(1e-3, q[4 + j] / n - m[j] * m[j]))) }; }
  return out;
}
// BR2 atlas regions; BR1 reference: whole texture, its hair = saturated orange-red pixels (classified as 'hair' everywhere)
const regionBR2 = (u, v) => u < 0.75 ? 'body' : v < 0.25 ? 'hair' : null;
const sBR2 = stats(img, regionBR2);
const sBR1 = stats(ref, () => 'body'), sBR1hair = stats(ref, () => 'hair', 'all');
const target = { skin: sBR1.skin, red: sBR1.red, hair: sBR1hair.hair };
const fmt = (s) => `n ${Math.round(s.n)} L ${s.mean[0].toFixed(1)}±${s.sd[0].toFixed(1)} a ${s.mean[1].toFixed(1)}±${s.sd[1].toFixed(1)} b ${s.mean[2].toFixed(1)}±${s.sd[2].toFixed(1)}`;
for (const k of ['skin', 'red', 'hair']) console.log(k.padEnd(5), 'BR2', fmt(sBR2[k]), '\n      BR1', fmt(target[k]));
if (STATS) process.exit(0);

const out = Buffer.from(img.rgba);
for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
  const reg = regionBR2(x / img.w, y / img.h); if (!reg) continue;
  const i = (y * img.w + x) * 4, r = img.rgba[i], g = img.rgba[i + 1], b = img.rgba[i + 2], c = classes(r, g, b, reg === 'hair'), L = lab(r, g, b);
  let acc = [0, 0, 0], wsum = 0;
  for (const k of ['skin', 'red', 'hair']) {
    const w = c[k] * STR * (k === 'red' ? 0.7 : 1); if (w < 0.01) continue; const S = sBR2[k], T = target[k];
    // lightness keeps more of its own contrast (detail), chroma follows the reference fully
    const n = [0, 1, 2].map(j => T.mean[j] + (L[j] - S.mean[j]) * (j === 0 ? Math.min(1.3, T.sd[0] / S.sd[0]) : T.sd[j] / S.sd[j]));
    for (let j = 0; j < 3; j++) acc[j] += w * n[j]; wsum += w;
  }
  if (wsum < 0.01) continue;
  const keep = Math.max(0, 1 - wsum), nL = [0, 1, 2].map(j => acc[j] + keep * L[j]).map((v, j) => wsum > 1 ? acc[j] / wsum : v);
  const o = rgb(nL[0], nL[1], nL[2]); out[i] = o[0]; out[i + 1] = o[1]; out[i + 2] = o[2];
}
fs.writeFileSync(src, t.pngEncode(img.w, img.h, out));
console.log('wrote', src, '(strength', STR + ') - now run ao_bake.js to produce RAYNE.png');
