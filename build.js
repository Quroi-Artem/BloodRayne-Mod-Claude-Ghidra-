#!/usr/bin/env node
// One-step build: every PNG under work\hd (same relative path as in work\orig or work\orig2, e.g. work\hd\ART\RAYNE.png)
// -> 32-bit TEX (original mip count kept), plus raw files under work\pod_extra (models etc.) -> REMASTER.POD -> game folder.
//   node build.js [--max 2048] [--no-install]
'use strict';
const fs = require('fs'), path = require('path');
const t = require('./brtool.js');

const ROOT = __dirname, WORK = path.join(ROOT, 'work'), HD = path.join(WORK, 'hd');
const GAME = (process.env.BR_GAME || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\BloodRayne Terminal Cut');
const args = process.argv.slice(2);
const max = args.includes('--max') ? +args[args.indexOf('--max') + 1] : 2048;
const install = !args.includes('--no-install');
const truecolor = args.includes('--truecolor'), fullmips = args.includes('--fullmips');
// --world-max N: size cap for world / prop / enemy textures (the engine keeps every texture of a level in RAM as well:
// a 32-bit 2048 texture costs ~21 MB there, 1024 ~5 MB; the game is 32-bit). Rayne and lightmaps keep --max.
const worldMax = args.includes('--world-max') ? +args[args.indexOf('--world-max') + 1] : 0;
// --gloss-max N: gloss maps 8-bit at most N; --bump-max N: bump maps at most N (both: RAM, see above)
const glossMax = args.includes('--gloss-max') ? +args[args.indexOf('--gloss-max') + 1] : 0;
const bumpMax = args.includes('--bump-max') ? +args[args.indexOf('--bump-max') + 1] : 0;

function walk(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]); }
const EXTRA = path.join(WORK, 'pod_extra'); // raw game files packed as-is, e.g. pod_extra\MODELS\RAYNE.BFM

const stage = path.join(WORK, 'build_tex');
// --reuse-tex: keep the textures converted by the last build (work\build_tex) and only refresh pod_extra files
const reuse = args.includes('--reuse-tex') && fs.existsSync(stage);
if (!reuse) fs.rmSync(stage, { recursive: true, force: true });
// with --reuse-tex only PNGs newer than their converted TEX are converted again (incremental build)
const pngs = fs.existsSync(HD) ? walk(HD).filter(f => /\.png$/i.test(f)) : [];
let n = 0, warn = 0, reused = 0;
// textures that must stay 32-bit even when the original was 8-bit (one name per line, e.g. ART\RAYNE.TEX)
const tcFile = path.join(WORK, 'truecolor.txt');
const truecolorNames = new Set(fs.existsSync(tcFile) ? fs.readFileSync(tcFile, 'utf8').split(/\r?\n/).map(s => s.trim().toUpperCase()).filter(Boolean) : []);
const ntFile = path.join(WORK, 'new_textures.json'), newTextures = fs.existsSync(ntFile) ? JSON.parse(fs.readFileSync(ntFile)) : {};
for (const f of pngs) {
  const rel = path.relative(HD, f);
  const metaFile = ['orig', 'orig2'].map(d => path.join(WORK, d, rel.replace(/\.png$/i, '.meta.json'))).find(fs.existsSync);
  // textures that did not exist in the game (e.g. per-surface gloss maps from world_gloss.js): format record in new_textures.json
  const newMeta = newTextures[path.basename(rel)] || newTextures[rel];
  if (!metaFile && !newMeta) { if (!/.png.[a-z_]+(.png)?$/i.test(rel)) { console.log('WARN no original texture matches', rel, '- skipped (check the name/folder)'); warn++; } continue; }
  const meta = metaFile ? JSON.parse(fs.readFileSync(metaFile)) : newMeta;
  const out = path.join(stage, path.dirname(meta.name.replace(/\\/g, path.sep)), path.basename(meta.name));
  if (reuse && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(f).mtimeMs) { reused++; n++; continue; }
  const img = t.pngDecode(fs.readFileSync(f));
  if (img.w * meta.h !== img.h * meta.w) { console.log('WARN aspect ratio changed for', rel, `(${meta.w}x${meta.h} -> ${img.w}x${img.h})`); warn++; }
  // 8-bit originals stay 8-bit (new 256-colour palette, 1/4 the memory) unless --truecolor or listed in truecolor.txt
  const tc = truecolor || truecolorNames.has(meta.name.toUpperCase());
  const capped = worldMax && !/^ART[\\/]RAYNE|_LX_\d+/i.test(meta.name);
  let lim = capped ? Math.min(max, worldMax) : max;
  // the engine keeps every level texture in RAM as stored: gloss maps (near grey) go 8-bit (lossless enough, 1/4),
  // bump maps get their own size cap (broad relief, upscaled from 256 originals)
  const isGloss = /GLOSSMAP/i.test(meta.name), isBump = /BUMPMAP/i.test(meta.name);
  if (isGloss && glossMax) lim = Math.min(lim, glossMax);
  if (isBump && bumpMax) lim = Math.min(lim, bumpMax);
  const gloss8 = isGloss && glossMax > 0;
  const opaque = () => { for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] < 255) return false; return true; };
  const tex = ((meta.fmt === 1 || meta.fmt === 2) && !tc) || gloss8
    ? t.texEncode8(img.rgba, img.w, img.h, gloss8
      ? (() => { const s = Math.min(1 << Math.floor(Math.log2(img.w)), lim), s2 = Math.min(1 << Math.floor(Math.log2(img.h)), lim); return { max: lim, mips: fullmips ? Math.log2(Math.min(s, s2)) : meta.mips, fmt: opaque() ? 1 : 2 }; })()
      : { max: lim, mips: meta.mips, fmt: meta.fmt })
    // (4096 + added mip chain for Rayne hard-crashed the game on 2026-11-30: keep original size limits/mips)
    // --fullmips: complete mip chain (distant surfaces stop shimmering); Rayne keeps the original count (4096 crash note)
    : t.texEncode(img.rgba, img.w, img.h, { max: lim, mips: fullmips && !/^ART[\\/]RAYNE/i.test(meta.name) ? -1 : meta.mips });
  if (reuse) console.log('converted', meta.name, tc ? '(32-bit)' : '');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, tex.buf);
  n++; if (n % 250 === 0 || pngs.length < 50) console.log(`${n}/${pngs.length}  ${meta.name}  ${meta.w}x${meta.h} -> ${tex.w}x${tex.h}`);
}
let extra = 0;
// reuse mode: drop staged non-texture files that are no longer in pod_extra (e.g. removed models)
if (reuse) {
  const want = new Set(fs.existsSync(EXTRA) ? walk(EXTRA).map(f => path.relative(EXTRA, f).toUpperCase()) : []);
  for (const f of walk(stage)) { const rel = path.relative(stage, f).toUpperCase(); if (!/\.TEX$/.test(rel) && !want.has(rel)) fs.rmSync(f); }
}
if (fs.existsSync(EXTRA)) for (const f of walk(EXTRA)) {
  const out = path.join(stage, path.relative(EXTRA, f)); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.copyFileSync(f, out);
  extra++; if (extra % 200 === 0) console.log(`${extra} raw files...`);
}
if (!n && !extra) { console.log('Nothing to build: put textures in ' + HD + ' or raw files in ' + EXTRA); process.exit(1); }
// split into REMASTER.POD, REMASTER2.POD, ... each below --split MB (default 1500) so no file nears the 2 GB limit
const splitMB = args.includes('--split') ? +args[args.indexOf('--split') + 1] : 1500;
const files = walk(stage).map(src => ({ src, name: path.relative(stage, src).split(path.sep).join('\\'), size: fs.statSync(src).size }));
const groups = [[]]; let cur = 0;
for (const f of files) { if (cur + f.size > splitMB * 1048576 && groups[groups.length - 1].length) { groups.push([]); cur = 0; } groups[groups.length - 1].push(f); cur += f.size; }
const podNames = groups.map((g, i) => i ? `REMASTER${i + 1}.POD` : 'REMASTER.POD');
const isMod = f => /^REMASTER\d*\.POD$/i.test(f.trim());
for (const f of fs.readdirSync(WORK).filter(isMod)) fs.rmSync(path.join(WORK, f));
groups.forEach((g, i) => {
  const pod = path.join(WORK, podNames[i]);
  // The engine searches mounted PODs in order and the FIRST one containing a file wins (and may sort them by this
  // value ascending), so the mod PODs get the lowest value and are listed first in PCPOD.INI.
  t.writePod(g, pod, { comment: 'BloodRayne Remaster', priority: 1 });
  console.log(`Built ${pod}: ${g.length} files, ${(fs.statSync(pod).size / 1048576).toFixed(0)} MB`);
});
console.log(`\n${n} textures + ${extra} other files in ${groups.length} POD(s) (${warn} warnings)`);

if (install) {
  const ini = path.join(GAME, 'PCPOD.INI');
  if (!fs.existsSync(ini + '.orig')) fs.copyFileSync(ini, ini + '.orig');
  const lines = fs.readFileSync(ini, 'latin1').split(/\r?\n/).filter(Boolean).slice(1).filter(l => !isMod(l) && !/^RAYNETEST\.POD$/i.test(l.trim()));
  for (const f of fs.readdirSync(GAME).filter(isMod)) fs.rmSync(path.join(GAME, f));
  lines.unshift(...podNames); // FIRST: the engine takes a file from the first POD that has it
  fs.writeFileSync(ini, [String(lines.length), ...lines].join('\r\n') + '\r\n', 'latin1');
  for (const p of podNames) fs.copyFileSync(path.join(WORK, p), path.join(GAME, p));
  console.log('Installed', podNames.join(', '), 'to', GAME);
}
