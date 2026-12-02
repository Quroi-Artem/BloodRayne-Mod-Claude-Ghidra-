const fs=require('fs');const b=fs.readFileSync(process.argv[2]);const lo=parseInt(process.argv[3],16),hi=parseInt(process.argv[4],16);const out=[];
for(let o=0x400;o<0x1B7600-4;o++){const v=b.readUInt32LE(o);if(v>=lo&&v<hi)out.push((0x401000+o-0x400).toString(16)+'->'+v.toString(16));}console.log(out.join(' '));
