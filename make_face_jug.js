#!/usr/bin/env node
// RAYNE.JUG without the hair chains that the ported BR2 face uses as eye / brow bones (L/R Hair_B*, L/R Hair_E*),
// so the jiggle physics no longer moves them.   node make_face_jug.js  -> work\pod_extra\MODELS\RAYNE.JUG
'use strict';
const fs = require('fs'), path = require('path');
const src = path.join(__dirname, 'work', 'world', 'MODELS', 'RAYNE.JUG'), dst = path.join(__dirname, 'work', 'pod_extra', 'MODELS', 'RAYNE.JUG');
const L = fs.readFileSync(src, 'latin1').split('\r\n');
const k = L.indexOf('boneList'), n = +L[k - 1], out = L.slice(0, k + 1); let kept = 0;
for (let i = 0; i < n; i++) { const name = L[k + 1 + i * 2], data = L[k + 2 + i * 2]; if (/Hair_[BE]0/i.test(name)) continue; out.push(name, data); kept++; }
out[k - 1] = String(kept);
out.push(...L.slice(k + 1 + n * 2));
fs.writeFileSync(dst, out.join('\r\n'), 'latin1');
console.log('RAYNE.JUG:', n, '->', kept, 'physics bones, wrote', dst);
