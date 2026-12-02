#!/usr/bin/env node
// AI texture upscaling pipeline (Real-ESRGAN ncnn-vulkan, GPU).
//   node hd.js upscale [--model remacri-4x] [--filter NAME] [--src work\orig\ART] [--out work\hd_master\ART]
//       -> 4x masters (PNG) with seamless tiling (wrap padding) and alpha preserved.
//   node hd.js install [--max 1024]
//       -> work\hd\ART (sized for the game: <= --max, 8-bit textures stay 8-bit) for build.js
// Skips baked lightmaps (*_LX_*) and textures already upscaled (delete the master to redo).
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const t = require('./brtool.js');
const ROOT = __dirname, WORK = path.join(ROOT, 'work');
const EXE = path.join(ROOT, 'downloads', 'esrgan', 'bin', 'realesrgan-ncnn-vulkan.exe');
const a = process.argv.slice(2), opt = (n, d) => { const i = a.indexOf(n); return i < 0 ? d : a[i + 1]; };

function pad(img, p) { // wrap-around padding so tiling textures stay seamless
  const W = img.w + 2 * p, H = img.h + 2 * p, out = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = ((x - p) % img.w + img.w) % img.w, sy = ((y - p) % img.h + img.h) % img.h, s = (sy * img.w + sx) * 4, d = (y * W + x) * 4;
    out[d] = img.rgba[s]; out[d + 1] = img.rgba[s + 1]; out[d + 2] = img.rgba[s + 2]; out[d + 3] = 255;
  }
  return { w: W, h: H, rgba: out };
}
function bilinearAlpha(img, W, H) {
  const out = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fx = (x + 0.5) * img.w / W - 0.5, fy = (y + 0.5) * img.h / H - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
    const g = (xx, yy) => img.rgba[(((yy % img.h) + img.h) % img.h * img.w + ((xx % img.w) + img.w) % img.w) * 4 + 3];
    out[y * W + x] = Math.round((g(x0, y0) * (1 - ax) + g(x0 + 1, y0) * ax) * (1 - ay) + (g(x0, y0 + 1) * (1 - ax) + g(x0 + 1, y0 + 1) * ax) * ay);
  }
  return out;
}

function upscale() {
  const model = opt('--model', 'remacri-4x'), filter = opt('--filter', ''), src = opt('--src', path.join(WORK, 'orig', 'ART')), dst = opt('--out', path.join(WORK, 'hd_master', 'ART'));
  const tmpIn = path.join(WORK, 'esr_in'), tmpOut = path.join(WORK, 'esr_out');
  fs.rmSync(tmpIn, { recursive: true, force: true }); fs.rmSync(tmpOut, { recursive: true, force: true });
  fs.mkdirSync(tmpIn, { recursive: true }); fs.mkdirSync(tmpOut, { recursive: true }); fs.mkdirSync(dst, { recursive: true });
  const all = fs.readdirSync(src).filter(f => /\.png$/i.test(f) && !/_LX_\d+/i.test(f) && f.toUpperCase().includes(filter.toUpperCase()) && !fs.existsSync(path.join(dst, f)));
  const batch = +opt('--batch', 300);
  console.log(`${all.length} textures to upscale`);
  for (let i = 0; i < all.length; i += batch) { upscaleBatch(all.slice(i, i + batch), model, src, dst, tmpIn, tmpOut); console.log(`progress ${Math.min(i + batch, all.length)}/${all.length}`); }
  fs.rmSync(tmpIn, { recursive: true, force: true }); fs.rmSync(tmpOut, { recursive: true, force: true });
}

function upscaleBatch(files, model, src, dst, tmpIn, tmpOut) {
  for (const d of [tmpIn, tmpOut]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  const info = {};
  for (const f of files) {
    const img = t.pngDecode(fs.readFileSync(path.join(src, f))), p = Math.max(4, Math.round(Math.min(img.w, img.h) / 16));
    fs.writeFileSync(path.join(tmpIn, f), t.pngEncode(img.w + 2 * p, img.h + 2 * p, pad(img, p).rgba));
    info[f] = { p, img };
  }
  if (!files.length) { console.log('nothing to do'); return; }
  console.log(`upscaling ${files.length} textures with ${model} ...`);
  const t0 = Date.now();
  execFileSync(EXE, ['-i', tmpIn, '-o', tmpOut, '-n', model, '-s', '4', '-f', 'png', '-m', path.join(path.dirname(EXE), 'models')], { stdio: ['ignore', 'ignore', 'inherit'] });
  let n = 0;
  for (const f of files) {
    const outFile = path.join(tmpOut, f); if (!fs.existsSync(outFile)) { console.log('  missing output for', f); continue; }
    const up = t.pngDecode(fs.readFileSync(outFile)), { p, img } = info[f], W = img.w * 4, H = img.h * 4, P = p * 4;
    const crop = Buffer.alloc(W * H * 4), alpha = bilinearAlpha(img, W, H);
    for (let y = 0; y < H; y++) { up.rgba.copy(crop, y * W * 4, ((y + P) * up.w + P) * 4, ((y + P) * up.w + P + W) * 4); for (let x = 0; x < W; x++) crop[(y * W + x) * 4 + 3] = alpha[y * W + x]; }
    fs.writeFileSync(path.join(dst, f), t.pngEncode(W, H, crop));
    const meta = path.join(src, f.replace(/\.png$/i, '.meta.json')); if (fs.existsSync(meta)) fs.copyFileSync(meta, path.join(dst, path.basename(meta)));
    n++;
  }
  console.log(`  batch: ${n} masters (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}

function install() {
  const max = +opt('--max', 1024), src = path.join(WORK, 'hd_master', 'ART'), dst = path.join(WORK, 'hd', 'ART');
  fs.mkdirSync(dst, { recursive: true });
  let n = 0;
  for (const f of fs.readdirSync(src).filter(f => /\.png$/i.test(f))) {
    const img = t.pngDecode(fs.readFileSync(path.join(src, f)));
    let w = img.w, h = img.h; while (w > max || h > max) { w >>= 1; h >>= 1; }
    fs.writeFileSync(path.join(dst, f), t.pngEncode(w, h, t.resize(img.rgba, img.w, img.h, w, h))); n++;
  }
  console.log(`prepared ${n} textures (max ${max}px) in ${dst} - now run: node build.js`);
}

if (a[0] === 'upscale') upscale(); else if (a[0] === 'install') install();
else console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 8).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
