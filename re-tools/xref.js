const fs=require('fs');const b=fs.readFileSync(process.argv[2]);const tgt=parseInt(process.argv[3],16);const pat=Buffer.alloc(4);pat.writeUInt32LE(tgt);
let j=-1;const out=[];while((j=b.indexOf(pat,j+1))>=0&&j<0x1B7600){out.push((0x401000+j-0x400).toString(16)+':'+b.slice(j-3,j+8).toString('hex'));}console.log(out.join('\n'));
