const fs=require('fs'),path=require('path');const st='work/build_tex';const acc={};
const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);
for(const f of walk(st).filter(f=>/\.tex$/i.test(f))){const n=path.basename(f).toUpperCase();const k=/GLOSSMAP/.test(n)?'gloss':/BUMPMAP/.test(n)?'bump':/_LX_\d+/.test(n)?'lightmap':/^RAYNE/.test(n)?'rayne':'colour';
 const b=fs.readFileSync(f).subarray(0,24);const fmt=b.readUInt32LE(4);const a=acc[k]||(acc[k]={n:0,mb:0,fmt:{}});a.n++;a.mb+=fs.statSync(f).size/1048576;a.fmt[fmt]=(a.fmt[fmt]||0)+1;}
for(const k in acc)console.log(k.padEnd(9),acc[k].n,'files',acc[k].mb.toFixed(0),'MB','formats',JSON.stringify(acc[k].fmt));
