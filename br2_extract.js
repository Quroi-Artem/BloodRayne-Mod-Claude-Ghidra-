#!/usr/bin/env node
// Extract files from the BloodRayne 2 Terminal Cut PODs (same POD3 format as BR1).
//   node br2_extract.js <regex on path> [outDir=work\br2]
'use strict';
const t = require('./brtool.js'), fs = require('fs'), path = require('path');
const G = (process.env.BR2_GAME || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\BloodRayne 2 Terminal Cut') + '\\';
const re = new RegExp(process.argv[2] || '.', 'i'), out = process.argv[3] || path.join(__dirname, 'work', 'br2');
let n = 0;
for (const p of fs.readdirSync(G).filter(f => /\.pod$/i.test(f))) {
  const r = t.readPod(G + p);
  for (const e of r.entries) if (re.test(e.name)) {
    const f = path.join(out, ...e.name.split(/[\\/]/)); fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, r.read(e)); n++; if (n <= 60) console.log(p.padEnd(14), e.name, e.size);
  }
}
console.log(n, 'files ->', out);
