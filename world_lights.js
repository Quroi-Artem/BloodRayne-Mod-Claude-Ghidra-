#!/usr/bin/env node
// Turn the levels' lamps into real light sources (engine feature the designers mostly left off).
//   node world_lights.js [--no-shadows] [--radius-scale 1]
// Every CLiteBulb in the mission files (WORLD\*.MSN, plain text) that is switched on and has a halo gets
//   lightEmitLight 1  -> the engine registers it as a dynamic light (characters and lit props are lit by it)
//   castShadows    1  -> characters cast a shadow from it
// The engine keeps at most 10 dynamic lights per frame; enhance.asi keeps the nearest ones when more are visible.
// Output: work\pod_extra\WORLD\<MISSION>.MSN. Undo: delete those files and run build.js --reuse-tex.
'use strict';
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2), SHADOWS = !a.includes('--no-shadows');
const RS = a.includes('--radius-scale') ? +a[a.indexOf('--radius-scale') + 1] : 1;
const SRC = path.join(__dirname, 'work', 'world', 'WORLD'), OUT = path.join(__dirname, 'work', 'pod_extra', 'WORLD');
fs.mkdirSync(OUT, { recursive: true });
let total = 0, lamps = 0, files = 0, glows = 0, fires = 0;
for (const f of fs.readdirSync(SRC).filter(f => /\.msn$/i.test(f))) {
  const lines = fs.readFileSync(path.join(SRC, f), 'latin1').split('\r\n');
  let inLamp = false, inGlass = false, inFlame = false, block = [], changed = 0;
  // fires / candles / torches (CFlame): the engine lights its surroundings with a flickering warm light whose radius is
  // globeScalar * intensity * (0.45..1.45) (flame update ~0x46c0xx), but nearly every flame has globeScalar 0.
  // Give each flame a light sized by the flame: candles a small pool, bonfires a big one (big fires cast shadows).
  const flame = () => {
    const sizeL = block.find(s => s.includes('// flameSize')) || '', size = Math.max(...(sizeL.trim().split(/\s+/)[0] || '0').split(',').map(Number).filter(x => !isNaN(x)), 0);
    for (let i = 0; i < block.length; i++) {
      if (/\/\/ globeScalar$/.test(block[i]) && parseFloat(block[i]) === 0) { const g = size < 0.6 ? 6 : Math.min(35, 10 + 8 * size); block[i] = `\t${+g.toFixed(2)}    // globeScalar`; changed++; fires++; }
      else if (/\/\/ intensity$/.test(block[i]) && parseFloat(block[i]) === 0) { block[i] = '\t1    // intensity'; changed++; }
      else if (SHADOWS && size >= 1 && /\/\/ castShadows$/.test(block[i]) && !/^\t1 /.test(block[i])) { block[i] = '\t1    // castShadows'; changed++; }
    }
    out.push(...block); block = [];
  };
  // stained glass windows: the engine's unused window glow (glowTexture) with the warm lamp glow -> lit from inside
  const glass = () => {
    const tex = (block.find(s => s.includes('// glassTexture')) || '');
    if (/STND|STAIN|_SG\.TIF/i.test(tex)) for (let i = 0; i < block.length; i++) {
      if (/\/\/ glowTexture$/.test(block[i]) && /^\t""/.test(block[i])) { block[i] = '\t"LA1_LITEGLOW.TIF"    // glowTexture'; changed++; glows++; }
      else if (/\/\/ glowOpacity$/.test(block[i])) block[i] = '\t0.45    // glowOpacity';
    }
    out.push(...block); block = [];
  };
  const out = [];
  const flush = () => {
    const val = (k) => { const l = block.find(s => s.includes('// ' + k)); return l ? l.trim().split(/\s+/)[0] : null; };
    const on = val('lightState') === '1' && val('lightHaloFlag') === '1' && val('enabled') === '1';
    if (on) {
      lamps++;
      for (let i = 0; i < block.length; i++) {
        if (/\/\/ lightEmitLight$/.test(block[i]) && !/^\t1 /.test(block[i])) { block[i] = '\t1    // lightEmitLight'; changed++; }
        else if (SHADOWS && /\/\/ castShadows$/.test(block[i]) && !/^\t1 /.test(block[i])) { block[i] = '\t1    // castShadows'; changed++; }
        else if (RS !== 1 && /\/\/ lightRadius$/.test(block[i])) { const v = parseFloat(block[i]); block[i] = `\t${+(v * RS).toFixed(2)}    // lightRadius`; changed++; }
      }
    }
    out.push(...block); block = [];
  };
  for (const l of lines) {
    if (/^\{ CLiteBulb /.test(l)) { inLamp = true; block = [l]; continue; }
    if (inLamp) { block.push(l); if (/^\} CLiteBulb /.test(l)) { inLamp = false; flush(); } continue; }
    if (/^\{ CFlame /.test(l)) { inFlame = true; block = [l]; continue; }
    if (inFlame) { block.push(l); if (/^\} CFlame /.test(l)) { inFlame = false; flame(); } continue; }
    if (/^\{ CGlass /.test(l)) { inGlass = true; block = [l]; continue; }
    if (inGlass) { block.push(l); if (/^\} CGlass /.test(l)) { inGlass = false; glass(); } continue; }
    out.push(l);
  }
  if (changed) { fs.writeFileSync(path.join(OUT, f), out.join('\r\n'), 'latin1'); files++; total += changed; }
}
console.log(`lit lamps: ${lamps}; glowing stained-glass windows: ${glows}; lit fires: ${fires}; settings changed: ${total} in ${files} mission files -> ${OUT}`);
