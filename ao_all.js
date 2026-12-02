#!/usr/bin/env node
// Bake ambient occlusion into every BR1 character's HD colour texture (ao_bake.js per model).
//   node ao_all.js [--strength 0.45]
// Uses the installed (smoothed) models in work\pod_extra\MODELS. A texture shared by several models is baked once.
// Originals are kept as <texture>.png.noao.png (ao_bake.js always starts from those, so re-running is safe).
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process'), bfm = require('./bfm.js');
const a = process.argv.slice(2), STR = a.includes('--strength') ? a[a.indexOf('--strength') + 1] : '0.45';
const W = path.join(__dirname, 'work'), MOD = path.join(W, 'pod_extra', 'MODELS'), DATA = path.join(W, 'models', 'DATA'), HD = path.join(W, 'hd', 'ART');
const skbs = fs.readdirSync(DATA), done = new Set();
for (const f of fs.readdirSync(MOD).filter(f => /\.BFM$/i.test(f) && !/^RAYNE\.BFM$/i.test(f))) {
  const m = bfm.readBFM(path.join(MOD, f));
  const tex = path.parse(m.textures[0] || '').name.toUpperCase(), png = path.join(HD, tex + '.png');
  if (!tex || !fs.existsSync(png)) { console.log(`${f}: no HD texture (${m.textures[0]})`); continue; }
  if (done.has(tex)) { console.log(`${f}: ${tex} already baked`); continue; }
  const skb = skbs.find(s => s.toUpperCase() === m.skeleton.replace(/\.skl$/i, '.SKB').toUpperCase());
  try {
    const out = execFileSync('node', [path.join(__dirname, 'ao_bake.js'), path.join(MOD, f), path.join(DATA, skb), png, '--strength', STR, '--dist', '0.5', '--rays', '32', '--pad', '0', '--occluder-umax', '2'], { encoding: 'utf8' });
    console.log(`${f.padEnd(22)} ${out.trim().split('\n').pop()}`); done.add(tex);
  } catch (e) { console.log(`${f}: FAILED ${e.message.split('\n')[0]}`); }
}
console.log(`baked ${done.size} textures`);
