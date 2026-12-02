#!/usr/bin/env node
// Diagnostic: tiny POD with only the new Rayne (model + 3 textures).
//   node raynetest.js on   -> PCPOD.INI = stock list + RAYNETEST.POD (the 5 big REMASTER PODs are NOT listed)
//   node raynetest.js off  -> PCPOD.INI = stock list + REMASTER*.POD again
'use strict';
const t = require('./brtool.js'), fs = require('fs'), path = require('path');
const W = path.join(__dirname, 'work'), G = (process.env.BR_GAME || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\BloodRayne Terminal Cut');
const ini = path.join(G, 'PCPOD.INI');
const stock = fs.readFileSync(ini + '.orig', 'latin1').split(/\r?\n/).filter(Boolean).slice(1);
const mode = process.argv[2];
let list;
if (mode === 'on') {
  const files = [{ name: 'MODELS\\RAYNE.BFM', src: path.join(W, 'pod_extra', 'MODELS', 'RAYNE.BFM') }];
  for (const n of ['RAYNE', 'RAYNE_BUMPMAP', 'RAYNE_GLOSSMAP']) files.push({ name: 'ART\\' + n + '.TEX', src: path.join(W, 'build_tex', 'ART', n + '.TEX') });
  t.writePod(files, path.join(G, 'RAYNETEST.POD'), { comment: 'Rayne test' });
  list = [...stock, 'RAYNETEST.POD'];
} else {
  list = [...stock, ...fs.readdirSync(G).filter(f => /^REMASTER\d*\.POD$/i.test(f)).sort((a, b) => (parseInt(a.slice(8)) || 1) - (parseInt(b.slice(8)) || 1))];
}
fs.writeFileSync(ini, [String(list.length), ...list].join('\r\n') + '\r\n', 'latin1');
console.log(fs.readFileSync(ini, 'latin1'));
