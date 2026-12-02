const fs=require('fs');const b=fs.readFileSync(process.argv[2]);
// sections: .text va 0x1000 raw 0x400 ; .rdata va 0x1B9000 raw 0x1B7600 ; .data va 0x1F6000 raw 0x1F3800
const v2r=[[0x1000,0x400,0x1B7200],[0x1B9000,0x1B7600,0x3D000],[0x1F6000,0x1F3800,0x40000]];
const r2v=o=>{for(const[va,raw,sz]of v2r)if(o>=raw&&o<raw+sz)return 0x400000+va+(o-raw);return 0};
for(const str of ['loadOptimized','texture.cpp','Out of memory']){let i=-1;while((i=b.indexOf(str,i+1))>=0){const va=r2v(i);
 // find string start (walk back to 0)
 let s0=i;while(s0>0&&b[s0-1]!==0)s0--;const sva=r2v(s0);
 const refs=[];const pat=Buffer.alloc(4);pat.writeUInt32LE(sva);let j=-1;while((j=b.indexOf(pat,j+1))>=0&&j<0x1B7600)refs.push(r2v(j).toString(16));
 console.log(str,'@',sva.toString(16),JSON.stringify(b.toString('latin1',s0,i+str.length+30).split('\0')[0]),'refs',refs.join(' '));}}
