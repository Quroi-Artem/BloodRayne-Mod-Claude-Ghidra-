#!/usr/bin/env node
// BloodRayne (Terminal Cut) modding toolkit - POD3 archives + TEX textures. No dependencies (Node 18+).
//
//   node brtool.js list     <file.pod> [filter]
//   node brtool.js extract  <file.pod> <outdir> [filter]        raw files
//   node brtool.js dumptex  <file.pod> <outdir> [filter]        TEX -> PNG directly (+ .meta.json)
//   node brtool.js tex2png  <in.tex|dir> <outdir>
//   node brtool.js png2tex  <in.png|dir> <outdir> [--max 2048] [--mips N]
//   node brtool.js pack     <dir> <out.pod> [--priority 2000] [--comment "..."]
//   node brtool.js verify   <file.pod>                          check all CRCs
//
// Formats (reverse engineered):
//  POD3 header 0x120 bytes: 'POD3', crc(hdr[8..0x120]) @4, comment[80] @8, count @58, auditCount @5C,
//   revision @60, priority @64, author[80] @68, copyright[80] @B8, indexOff @108, crc(index+strings) @10C,
//   stringTableSize @110, @114 0, @118 -1, crc(audit block) or -1 @11C.
//   Index entry (20 bytes): nameOff, size, offset, timestamp, crc(data). Then string table, then 312-byte audit records.
//   CRC = CRC-32/MPEG-2 (poly 04C11DB7, init FFFFFFFF, no reflect, no xorout).
//  TEX: 24-byte header u32[6] = {2, fmt, width, height, 0, extraMips}
//   fmt1: RGB palette[768] + u8 index per pixel, each mip level in turn
//   fmt2: RGB palette[768] + u8 index planes (all mips) + u8 alpha planes (all mips)
//   fmt3: BGRA u32 per pixel
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');

// ---------- CRC ----------
const CRCT = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let d = i << 24; for (let k = 0; k < 8; k++) d = d & 0x80000000 ? (d << 1) ^ 0x04C11DB7 : d << 1; CRCT[i] = d >>> 0; }
function crc(buf, c = 0xffffffff) { for (let i = 0; i < buf.length; i++) c = (CRCT[((c >>> 24) ^ buf[i]) & 255] ^ (c << 8)) >>> 0; return c; }

// ---------- POD ----------
function readPod(file) {
  const fd = fs.openSync(file, 'r');
  const h = Buffer.alloc(0x120); fs.readSync(fd, h, 0, 0x120, 0);
  if (h.toString('latin1', 0, 4) !== 'POD3') throw new Error(file + ': not a POD3 archive');
  const n = h.readUInt32LE(0x58), io = h.readUInt32LE(0x108), ss = h.readUInt32LE(0x110);
  const idx = Buffer.alloc(n * 20 + ss); fs.readSync(fd, idx, 0, idx.length, io);
  const entries = [];
  for (let i = 0; i < n; i++) {
    const o = i * 20, s = n * 20 + idx.readUInt32LE(o); let e = s; while (idx[e]) e++;
    entries.push({ name: idx.toString('latin1', s, e), size: idx.readUInt32LE(o + 4), off: idx.readUInt32LE(o + 8),
      time: idx.readUInt32LE(o + 12), crc: idx.readUInt32LE(o + 16) });
  }
  return { fd, header: h, entries, read: (en) => { const b = Buffer.alloc(en.size); fs.readSync(fd, b, 0, en.size, en.off); return b; } };
}
const match = (name, f) => !f || name.toLowerCase().includes(f.toLowerCase());
const toFs = (name) => name.split(/[\\/]/).join(path.sep);

function writePod(files, out, { priority = 2000, comment = 'Remaster mod', author = 'BloodRayne Remaster' } = {}) {
  // files: [{name: 'ART\\X.TEX', src: path}] - streamed so huge PODs don't need RAM
  // The engine finds files with a binary search using _stricmp (names lower-cased, unsigned compare), so the index
  // MUST be sorted the same way: upper-case sorting puts '_' (0x5F) after the letters and makes files unfindable.
  const key = (s) => s.toLowerCase();
  files.sort((a, b) => { const x = key(a.name), y = key(b.name); return x < y ? -1 : x > y ? 1 : 0; });
  const fd = fs.openSync(out, 'w');
  let off = 0x120; const ents = []; const names = [];
  let strSize = 0;
  for (const f of files) {
    const data = fs.readFileSync(f.src);
    fs.writeSync(fd, data, 0, data.length, off);
    const nb = Buffer.from(f.name.toUpperCase() + '\0', 'latin1');
    ents.push({ nameOff: strSize, size: data.length, off, time: Math.floor(fs.statSync(f.src).mtimeMs / 1000) >>> 0, crc: crc(data) });
    names.push(nb); strSize += nb.length; off += data.length;
  }
  const idx = Buffer.alloc(ents.length * 20);
  ents.forEach((e, i) => { idx.writeUInt32LE(e.nameOff, i * 20); idx.writeUInt32LE(e.size, i * 20 + 4); idx.writeUInt32LE(e.off, i * 20 + 8); idx.writeUInt32LE(e.time, i * 20 + 12); idx.writeUInt32LE(e.crc, i * 20 + 16); });
  const index = Buffer.concat([idx, ...names]);
  fs.writeSync(fd, index, 0, index.length, off);
  const h = Buffer.alloc(0x120);
  h.write('POD3', 0, 'latin1'); h.write(comment.slice(0, 79), 8, 'latin1');
  h.writeUInt32LE(ents.length, 0x58); h.writeUInt32LE(0, 0x5c); h.writeUInt32LE(1000, 0x60); h.writeUInt32LE(priority, 0x64);
  h.write(author.slice(0, 79), 0x68, 'latin1'); h.write('Mod', 0xb8, 'latin1');
  h.writeUInt32LE(off, 0x108); h.writeUInt32LE(crc(index), 0x10c); h.writeUInt32LE(strSize, 0x110);
  h.writeUInt32LE(0, 0x114); h.writeUInt32LE(0xffffffff, 0x118); h.writeUInt32LE(0xffffffff, 0x11c);
  h.writeUInt32LE(crc(h.subarray(8)), 4);
  fs.writeSync(fd, h, 0, 0x120, 0); fs.closeSync(fd);
  return ents.length;
}

function verifyPod(file) {
  const p = readPod(file), h = p.header, n = p.entries.length, ss = h.readUInt32LE(0x110);
  const ok = (a, b) => a === b ? 'OK' : `BAD (${a.toString(16)} vs ${b.toString(16)})`;
  console.log('header crc :', ok(crc(h.subarray(8)), h.readUInt32LE(4)));
  const idx = Buffer.alloc(n * 20 + ss); fs.readSync(p.fd, idx, 0, idx.length, h.readUInt32LE(0x108));
  console.log('index crc  :', ok(crc(idx), h.readUInt32LE(0x10c)));
  let bad = 0; for (const e of p.entries) if (crc(p.read(e)) !== e.crc) { bad++; console.log('  bad file crc:', e.name); }
  console.log(`file crcs  : ${n - bad}/${n} OK, priority ${h.readUInt32LE(0x64)}`);
}

// ---------- PNG ----------
function pngEncode(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, 'latin1'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32 ? zlib.crc32(td) : crc32png(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
let PT; function crc32png(b) { if (!PT) { PT = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; PT[i] = c >>> 0; } } let c = 0xffffffff; for (const x of b) c = PT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function pngDecode(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let p = 8, w, h, depth, ct, interlace, pal, trns; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), t = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len); p += 12 + len;
    if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; ct = d[9]; interlace = d[12]; }
    else if (t === 'PLTE') pal = d; else if (t === 'tRNS') trns = d; else if (t === 'IDAT') idat.push(d); else if (t === 'IEND') break;
  }
  if (interlace) throw new Error('interlaced PNG not supported - re-save without interlacing');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct]; if (!ch) throw new Error('unsupported PNG color type ' + ct);
  if (depth < 8 && ct !== 3 && ct !== 0) throw new Error('unsupported bit depth');
  const bpp = Math.max(1, (ch * depth) >> 3), stride = (w * ch * depth + 7) >> 3;
  const raw = zlib.inflateSync(Buffer.concat(idat)), px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, b = y ? px[dst + x - stride] : 0, c = x >= bpp && y ? px[dst + x - stride - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + x] = v & 255;
    }
  }
  const out = Buffer.alloc(w * h * 4);
  const sample = (row, i) => { // i = sample index within row
    if (depth === 8) return px[row + i]; if (depth === 16) return px[row + i * 2];
    const bits = px[row + ((i * depth) >> 3)] >> (8 - depth - ((i * depth) & 7)) & ((1 << depth) - 1);
    return ct === 3 ? bits : Math.round(bits * 255 / ((1 << depth) - 1));
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = y * stride, o = (y * w + x) * 4;
    if (ct === 6) { for (let k = 0; k < 4; k++) out[o + k] = sample(r, x * 4 + k); }
    else if (ct === 2) { for (let k = 0; k < 3; k++) out[o + k] = sample(r, x * 3 + k); out[o + 3] = 255; }
    else if (ct === 0) { out[o] = out[o + 1] = out[o + 2] = sample(r, x); out[o + 3] = 255; }
    else if (ct === 4) { out[o] = out[o + 1] = out[o + 2] = sample(r, x * 2); out[o + 3] = sample(r, x * 2 + 1); }
    else { const i = sample(r, x); out[o] = pal[i * 3]; out[o + 1] = pal[i * 3 + 1]; out[o + 2] = pal[i * 3 + 2]; out[o + 3] = trns && i < trns.length ? trns[i] : 255; }
  }
  return { w, h, rgba: out };
}

// ---------- TEX ----------
function texDecode(buf) {
  const [type, fmt, w, h, , mips] = [0, 1, 2, 3, 4, 5].map(i => buf.readUInt32LE(i * 4));
  if (type !== 2) throw new Error('unknown TEX type ' + type);
  const out = Buffer.alloc(w * h * 4), n = w * h;
  if (fmt === 1 || fmt === 2) {
    const pal = buf.subarray(24, 24 + 768), d = 24 + 768;
    let all = 0; for (let m = 0; m <= mips; m++) all += Math.max(1, w >> m) * Math.max(1, h >> m);
    for (let i = 0; i < n; i++) { // fmt2: alpha plane follows the index planes of ALL mip levels
      const ix = buf[d + i];
      out[i * 4] = pal[ix * 3]; out[i * 4 + 1] = pal[ix * 3 + 1]; out[i * 4 + 2] = pal[ix * 3 + 2];
      out[i * 4 + 3] = fmt === 1 ? 255 : buf[d + all + i];
    }
  } else if (fmt === 3) {
    for (let i = 0; i < n; i++) { const s = 24 + i * 4; out[i * 4] = buf[s + 2]; out[i * 4 + 1] = buf[s + 1]; out[i * 4 + 2] = buf[s]; out[i * 4 + 3] = buf[s + 3]; }
  } else throw new Error('unknown TEX format ' + fmt);
  return { fmt, w, h, mips, rgba: out };
}

function resize(src, sw, sh, dw, dh) { // box/bilinear-ish area average
  if (sw === dw && sh === dh) return src;
  const out = Buffer.alloc(dw * dh * 4), fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx)), y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    let r = 0, g = 0, b = 0, a = 0, c = 0;
    for (let yy = y0; yy < Math.min(y1, sh); yy++) for (let xx = x0; xx < Math.min(x1, sw); xx++) {
      const s = (yy * sw + xx) * 4, al = src[s + 3]; r += src[s] * al; g += src[s + 1] * al; b += src[s + 2] * al; a += al; c++;
    }
    const o = (y * dw + x) * 4;
    if (a) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
    out[o + 3] = Math.round(a / c);
  }
  return out;
}
const pow2 = (v, max) => { let p = 1; while (p * 2 <= v && p * 2 <= max) p *= 2; return p; };

function texEncode(rgba, w, h, { max = 2048, mips = null } = {}) {
  const tw = pow2(w, max), th = pow2(h, max);
  let lvl = resize(rgba, w, h, tw, th);
  // mips: extra levels below the top one; -1 = full chain down to 1x1 (the engine accepts up to log2(size)+1 levels, RENDD3D.CPP)
  const levels = mips == null ? 0 : mips === -1 ? Math.log2(Math.min(tw, th)) : mips; // 0 = engine default for that texture
  const parts = [];
  const hdr = Buffer.alloc(24); [2, 3, tw, th, 0, levels].forEach((v, i) => hdr.writeUInt32LE(v, i * 4)); parts.push(hdr);
  let cw = tw, chh = th;
  for (let m = 0; m <= levels; m++) {
    const b = Buffer.alloc(cw * chh * 4);
    for (let i = 0; i < cw * chh; i++) { b[i * 4] = lvl[i * 4 + 2]; b[i * 4 + 1] = lvl[i * 4 + 1]; b[i * 4 + 2] = lvl[i * 4]; b[i * 4 + 3] = lvl[i * 4 + 3]; }
    parts.push(b);
    if (m < levels) { const nw = Math.max(1, cw >> 1), nh = Math.max(1, chh >> 1); lvl = resize(lvl, cw, chh, nw, nh); cw = nw; chh = nh; }
  }
  return { buf: Buffer.concat(parts), w: tw, h: th };
}

// ---------- 8-bit palettized encoding (fmt1 / fmt2) ----------
function quantize(rgba, n) { // median cut on a sample + k-means refinement -> 256-colour palette
  const step = Math.max(1, Math.floor(n / 65536)), pts = [];
  for (let i = 0; i < n; i += step) pts.push([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
  let boxes = [pts];
  while (boxes.length < 256) {
    let bi = -1, best = -1, ch = 0;
    boxes.forEach((b, i) => { if (b.length < 2) return; for (let c = 0; c < 3; c++) { let lo = 255, hi = 0; for (const p of b) { if (p[c] < lo) lo = p[c]; if (p[c] > hi) hi = p[c]; } if ((hi - lo) * Math.sqrt(b.length) > best) { best = (hi - lo) * Math.sqrt(b.length); bi = i; ch = c; } } });
    if (bi < 0 || best <= 0) break;
    const b = boxes[bi].sort((x, y) => x[ch] - y[ch]), m = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, m), b.slice(m));
  }
  let pal = boxes.map(b => [0, 1, 2].map(c => b.reduce((s, p) => s + p[c], 0) / b.length));
  for (let it = 0; it < 4; it++) { // k-means
    const acc = pal.map(() => [0, 0, 0, 0]);
    for (const p of pts) { let bi = 0, bd = 1e9; for (let k = 0; k < pal.length; k++) { const d = (p[0] - pal[k][0]) ** 2 + (p[1] - pal[k][1]) ** 2 + (p[2] - pal[k][2]) ** 2; if (d < bd) { bd = d; bi = k; } } const a = acc[bi]; a[0] += p[0]; a[1] += p[1]; a[2] += p[2]; a[3]++; }
    pal = pal.map((c, k) => acc[k][3] ? acc[k].slice(0, 3).map(x => x / acc[k][3]) : c);
  }
  while (pal.length < 256) pal.push([0, 0, 0]);
  return pal.map(c => c.map(x => Math.round(x)));
}
function mapToPalette(rgba, n, pal, cache) {
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], key = (r >> 2) << 12 | (g >> 2) << 6 | (b >> 2);
    let v = cache[key];
    if (v === 255 + 1) { let bd = 1e9; for (let k = 0; k < 256; k++) { const d = (r - pal[k][0]) ** 2 + (g - pal[k][1]) ** 2 + (b - pal[k][2]) ** 2; if (d < bd) { bd = d; v = k; } } cache[key] = v; }
    out[i] = v;
  }
  return out;
}
// fmt 1 (opaque) or 2 (with alpha): palette[768], index planes of all mips, (fmt2) alpha planes of all mips
function texEncode8(rgba, w, h, { max = 2048, mips = 0, fmt = 1 } = {}) {
  const tw = pow2(w, max), th = pow2(h, max);
  const levels = []; let lvl = resize(rgba, w, h, tw, th), cw = tw, ch = th;
  for (let m = 0; m <= mips; m++) { levels.push({ px: lvl, w: cw, h: ch }); if (m < mips) { const nw = Math.max(1, cw >> 1), nh = Math.max(1, ch >> 1); lvl = resize(lvl, cw, ch, nw, nh); cw = nw; ch = nh; } }
  const pal = quantize(levels[0].px, tw * th), cache = new Uint16Array(1 << 18).fill(256);
  const hdr = Buffer.alloc(24); [2, fmt, tw, th, 0, mips].forEach((v, i) => hdr.writeUInt32LE(v, i * 4));
  const palB = Buffer.from(pal.flat());
  const idx = levels.map(l => mapToPalette(l.px, l.w * l.h, pal, cache));
  const parts = [hdr, palB, ...idx];
  if (fmt === 2) for (const l of levels) { const a = Buffer.alloc(l.w * l.h); for (let i = 0; i < a.length; i++) a[i] = l.px[i * 4 + 3]; parts.push(a); }
  return { buf: Buffer.concat(parts), w: tw, h: th };
}

// ---------- helpers ----------
function walk(dir, ext) { const r = []; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) r.push(...walk(p, ext)); else if (!ext || e.name.toLowerCase().endsWith(ext)) r.push(p); } return r; }
function inputs(inp, ext) { return fs.statSync(inp).isDirectory() ? walk(inp, ext).map(f => [f, path.relative(inp, f)]) : [[inp, path.basename(inp)]]; }
function opt(args, name, def) { const i = args.indexOf(name); if (i < 0) return def; const v = args[i + 1]; args.splice(i, 2); return v; }
function writeOut(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); }

// ---------- CLI ----------
const [cmd, ...args] = process.argv.slice(2);
const cmds = {
  list([pod, filter]) { for (const e of readPod(pod).entries) if (match(e.name, filter)) console.log(String(e.size).padStart(10), e.name); },
  extract([pod, out, filter]) { const p = readPod(pod); let n = 0; for (const e of p.entries) if (match(e.name, filter)) { writeOut(path.join(out, toFs(e.name)), p.read(e)); n++; } console.log(`extracted ${n} files to ${out}`); },
  dumptex([pod, out, filter]) {
    const p = readPod(pod); let n = 0;
    for (const e of p.entries) if (/\.tex$/i.test(e.name) && match(e.name, filter)) {
      try { const t = texDecode(p.read(e)); const base = path.join(out, toFs(e.name)).replace(/\.tex$/i, '');
        writeOut(base + '.png', pngEncode(t.w, t.h, t.rgba)); writeOut(base + '.meta.json', JSON.stringify({ name: e.name, fmt: t.fmt, w: t.w, h: t.h, mips: t.mips }));
        n++; if (n % 250 === 0) console.log(n, '...'); } catch (err) { console.log('skip', e.name, err.message); }
    }
    console.log(`converted ${n} textures to ${out}`);
  },
  tex2png([inp, out]) { for (const [f, rel] of inputs(inp, '.tex')) { const t = texDecode(fs.readFileSync(f)); writeOut(path.join(out, rel.replace(/\.tex$/i, '.png')), pngEncode(t.w, t.h, t.rgba)); console.log(rel, `fmt${t.fmt} ${t.w}x${t.h}`); } },
  png2tex(a) {
    const max = +opt(a, '--max', 2048), forceMips = opt(a, '--mips', null); const [inp, out] = a;
    for (const [f, rel] of inputs(inp, '.png')) {
      const img = pngDecode(fs.readFileSync(f));
      let mips = forceMips != null ? +forceMips : 0;
      const meta = f.replace(/\.png$/i, '.meta.json');
      if (forceMips == null && fs.existsSync(meta)) mips = JSON.parse(fs.readFileSync(meta)).mips; // keep original mip count
      const t = texEncode(img.rgba, img.w, img.h, { max, mips });
      writeOut(path.join(out, rel.replace(/\.png$/i, '.TEX')), t.buf);
      console.log(rel, `${img.w}x${img.h} -> fmt3 ${t.w}x${t.h} mips ${mips}`);
    }
  },
  pack(a) {
    const priority = +opt(a, '--priority', 2000), comment = opt(a, '--comment', 'Remaster mod'); const [dir, out] = a;
    const files = walk(dir).map(f => ({ src: f, name: path.relative(dir, f).split(path.sep).join('\\') }));
    console.log(`packed ${writePod(files, out, { priority, comment })} files into ${out} (priority ${priority})`);
  },
  verify([pod]) { verifyPod(pod); },
};
module.exports = { crc, readPod, writePod, pngEncode, pngDecode, texDecode, texEncode, texEncode8, resize };
if (require.main === module) {
  if (!cmds[cmd]) { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 11).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(1); }
  cmds[cmd](args);
}
