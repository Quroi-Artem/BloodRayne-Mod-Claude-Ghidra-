const t=require(__dirname+'/../brtool.js'),fs=require('fs');const A='work/hd/ART/RAYNE.png',N='work/hd/ART/RAYNE.png.noao.png';
const a=t.pngDecode(fs.readFileSync(A)),n=t.pngDecode(fs.readFileSync(N));const x0=Math.floor(0.35*a.w),x1=Math.ceil(0.555*a.w),y0=0,y1=Math.ceil(0.375*a.h);
for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){const i=(y*a.w+x)*4;for(let k=0;k<4;k++)a.rgba[i+k]=n.rgba[i+k];}
fs.writeFileSync(A,t.pngEncode(a.w,a.h,a.rgba));console.log('restored un-shaded torso skin',x0,y0,x1,y1);
