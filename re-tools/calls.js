const fs=require('fs');const b=fs.readFileSync(process.argv[2]);const base=0x400000,raw=0x400,va=0x1000,end=0x1B7600;
const hits={};for(let o=raw;o<end-5;o++){if(b[o]!==0xE8)continue;const rel=b.readInt32LE(o+1);const src=base+va+(o-raw);const dst=src+5+rel;if(dst===0x401060||dst===0x401080){(hits[dst.toString(16)]=hits[dst.toString(16)]||[]).push(src.toString(16));}}
for(const k in hits)console.log(k,hits[k].length,hits[k].slice(0,80).join(' '));
