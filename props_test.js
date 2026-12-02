#!/usr/bin/env node
// In-game test for the SMB writer: enlarge every VISIBLE prop object 1.4x (collision objects untouched).
// Output: work\pod_extra\MODELS\*.SMB  -> run build.js. Undo: delete those .SMB files and run build.js.
'use strict';
const fs = require('fs'), path = require('path'), smb = require('./smb.js');
const SRC = path.join(__dirname, 'work', 'models', 'MODELS'), OUT = path.join(__dirname, 'work', 'pod_extra', 'MODELS');
const F = +(process.argv[2] || 1.4);
fs.mkdirSync(OUT, { recursive: true });
let files = 0, objs = 0;
for (const f of fs.readdirSync(SRC).filter(f => /\.smb$/i.test(f))) {
  const m = smb.readSMB(path.join(SRC, f));
  for (const o of m.objects) {
    if (!o.visible || !o.verts.length) continue;
    const mn = [0, 1, 2].map(k => Math.min(...o.verts.map(v => v.p[k]))), mx = [0, 1, 2].map(k => Math.max(...o.verts.map(v => v.p[k])));
    const c = [(mn[0] + mx[0]) / 2, mn[1], (mn[2] + mx[2]) / 2];
    for (const v of o.verts) v.p = v.p.map((x, k) => c[k] + (x - c[k]) * F);
    objs++;
  }
  fs.writeFileSync(path.join(OUT, f.toUpperCase()), smb.writeSMB(m)); files++;
}
console.log(`scaled ${objs} visible objects in ${files} files by ${F}`);
