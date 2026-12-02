const t=require(__dirname+'/../brtool.js'),fs=require('fs');const im=t.pngDecode(fs.readFileSync(process.argv[2]));
const x0=Math.floor(im.w*+process.argv[3]),y0=Math.floor(im.h*+process.argv[4]),W=Math.floor(im.w*+process.argv[5]),H=Math.floor(im.h*+process.argv[6]);
const S=Math.max(1,Math.ceil(Math.max(W,H)/768)),ow=Math.floor(W/S),oh=Math.floor(H/S),out=Buffer.alloc(ow*oh*4);
for(let y=0;y<oh;y++)for(let x=0;x<ow;x++){const i=((y0+y*S)*im.w+x0+x*S)*4,o=(y*ow+x)*4;out[o]=im.rgba[i];out[o+1]=im.rgba[i+1];out[o+2]=im.rgba[i+2];out[o+3]=255;}
fs.writeFileSync(process.argv[7],t.pngEncode(ow,oh,out));console.log(im.w,im.h,ow,oh);
