const t=require(__dirname+'/../brtool.js'),fs=require('fs');
const im=t.pngDecode(fs.readFileSync(process.argv[2]));
// find run lengths of horizontal equal pixels -> histogram
const h={}; for(let y=0;y<im.h;y+=5){let run=1;for(let x=1;x<im.w;x++){const i=(y*im.w+x)*4,j=i-4;const eq=Math.abs(im.rgba[i]-im.rgba[j])<2&&Math.abs(im.rgba[i+1]-im.rgba[j+1])<2;if(eq)run++;else{h[run]=(h[run]||0)+1;run=1;}}}
console.log(Object.entries(h).sort((a,b)=>b[1]-a[1]).slice(0,15).map(e=>e.join(':')).join(' '));
// crop 512x512 at given offset scaled into out
const [ox,oy]=[+process.argv[3]||0,+process.argv[4]||0], S=512, out=Buffer.alloc(S*S*4);
for(let y=0;y<S;y++)for(let x=0;x<S;x++){const sx=Math.min(im.w-1,ox+x),sy=Math.min(im.h-1,oy+y),i=(sy*im.w+sx)*4,o=(y*S+x)*4;out[o]=im.rgba[i];out[o+1]=im.rgba[i+1];out[o+2]=im.rgba[i+2];out[o+3]=255;}
fs.writeFileSync(process.argv[5],t.pngEncode(S,S,out));
