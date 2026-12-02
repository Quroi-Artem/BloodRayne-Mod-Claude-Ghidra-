const fs=require('fs');const b=fs.readFileSync(process.argv[2]);let n=0;const lo=0x1F63520,hi=0x1F657A0;const hits={};
for(let o=0x400;o<0x1B7600-4;o++){const v=b.readUInt32LE(o);if(v>=lo&&v<hi){n++;const va=0x401000+o-0x400;const k=(v-lo)%0x2E0;hits[k.toString(16)]=(hits[k.toString(16)]||0)+1;}}
console.log('refs into light array',n);console.log(JSON.stringify(hits));
let c=0;const pat=Buffer.from([0xFC,0x34,0xF6,0x01]);let j=-1;const sites=[];while((j=b.indexOf(pat,j+1))>=0&&j<0x1B7600){c++;sites.push((0x401000+j-0x400).toString(16));}console.log('refs to light count',c,sites.join(' '));
