const t=require(__dirname+'/../brtool.js'),fs=require('fs'),path=require('path');
const dir='work/orig2/ART'; const res=[];
for(const f of fs.readdirSync(dir).filter(f=>/_LX_\d+\.png$/i.test(f))){
 const im=t.pngDecode(fs.readFileSync(path.join(dir,f))); const h=new Array(40).fill(0); let tot=0;
 for(let y=0;y<im.h;y+=7){let run=1;for(let x=1;x<im.w;x++){const i=(y*im.w+x)*4;const eq=im.rgba[i]===im.rgba[i-4]&&im.rgba[i+1]===im.rgba[i-3]&&im.rgba[i+2]===im.rgba[i-2];if(eq)run++;else{if(run<40)h[run]++;tot++;run=1;}}}
 // blockiness: share of runs that are multiples of 4 (>=4)
 let m4=0; for(let r=4;r<40;r+=4)m4+=h[r]; let o=0; for(let r=4;r<40;r++) if(r%4)o+=h[r];
 res.push([f,im.w,(m4/(o+1)).toFixed(2)]);
}
res.sort((a,b)=>b[2]-a[2]); console.log(res.slice(0,25).map(r=>r.join(' ')).join('\n'));
