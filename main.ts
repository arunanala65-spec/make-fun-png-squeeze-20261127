// Squeeze screenshots into the smallest exact PNG (v2).
//
// Lossless PNG re-encoder for the make.fun png-squeeze bounty. Every output
// pixel equals the input pixel exactly (R, G, B and A, transparent colours
// included). For each image it tries every exact storage form the pixels
// allow (palette in four orders, grey, grey+alpha, RGB with or without a
// tRNS key, RGBA), several per-row filter plans (minimum signed sum,
// minimum entropy, and a brute-force search scored by real trial deflates),
// screens the candidates with zlib, and finishes the winner with the best
// of several zlib settings and a home-grown optimal-parsing deflate encoder
// (LZ77 match search + dynamic-programming token choice + canonical
// Huffman blocks). The custom stream is only used when it inflates back to
// the exact filtered bytes and beats zlib. Any failure on an instance
// falls back to copying the input file, which is itself a valid exact PNG.
//
// Deterministic: no clock, no randomness, budgets counted in work only.
// Node built-in modules only.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

// ---------------------------------------------------------------- CRC-32

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// ---------------------------------------------------------------- decode

const BPP = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error("bad signature");
  let width = 0, height = 0, bitDepth = 0, colorType = -1;
  let palette = null, trns = null;
  const idat = [];
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced input unsupported");
    } else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || !(colorType in BPP)) throw new Error("unsupported png");
  const bpp = BPP[colorType];
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < height * (stride + 1)) throw new Error("short image data");
  const rows = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? rows[dst + x - bpp] : 0;
      const b = y > 0 ? rows[up + x] : 0;
      const c = y > 0 && x >= bpp ? rows[up + x - bpp] : 0;
      const v = raw[src + x];
      rows[dst + x] =
        f === 0 ? v :
        f === 1 ? (v + a) & 0xff :
        f === 2 ? (v + b) & 0xff :
        f === 3 ? (v + ((a + b) >> 1)) & 0xff :
        f === 4 ? (v + paeth(a, b, c)) & 0xff :
        (() => { throw new Error("bad filter"); })();
    }
  }
  // Expand to RGBA.
  const rgba = new Uint8Array(width * height * 4);
  let trnsGrey = -1, trnsR = -1, trnsG = -1, trnsB = -1;
  if (trns && colorType === 0 && trns.length >= 2) trnsGrey = trns.readUInt16BE(0);
  if (trns && colorType === 2 && trns.length >= 6) {
    trnsR = trns.readUInt16BE(0); trnsG = trns.readUInt16BE(2); trnsB = trns.readUInt16BE(4);
  }
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (colorType === 6) {
      const s = i * 4;
      rgba[o] = rows[s]; rgba[o + 1] = rows[s + 1]; rgba[o + 2] = rows[s + 2]; rgba[o + 3] = rows[s + 3];
    } else if (colorType === 2) {
      const s = i * 3;
      const r = rows[s], g = rows[s + 1], b = rows[s + 2];
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b;
      rgba[o + 3] = r === trnsR && g === trnsG && b === trnsB ? 0 : 255;
    } else if (colorType === 3) {
      const idx = rows[i];
      rgba[o] = palette[idx * 3]; rgba[o + 1] = palette[idx * 3 + 1]; rgba[o + 2] = palette[idx * 3 + 2];
      rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (colorType === 4) {
      const s = i * 2;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = rows[s];
      rgba[o + 3] = rows[s + 1];
    } else {
      const g = rows[i];
      rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
      rgba[o + 3] = g === trnsGrey ? 0 : 255;
    }
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------- analysis

function analyse(rgba) {
  const colours = new Map(); // key -> {count, first, r, g, b, a}
  let opaque = true, grey = true, partialAlpha = false;
  const n = rgba.length / 4;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2], a = rgba[o + 3];
    if (a !== 255) opaque = false;
    if (a !== 0 && a !== 255) partialAlpha = true;
    if (r !== g || g !== b) grey = false;
    const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    const hit = colours.get(key);
    if (hit) hit.count++;
    else colours.set(key, { count: 1, first: i, r, g, b, a });
  }
  // tRNS key for RGB: exactly one RGB among fully transparent pixels, no
  // partial alpha, and no opaque pixel uses that RGB.
  let keyRgb = null;
  if (!partialAlpha && !opaque) {
    let found = null, ok = true;
    for (const c of colours.values()) {
      if (c.a === 0) {
        const rgb = (c.r << 16) | (c.g << 8) | c.b;
        if (found === null) found = rgb;
        else if (found !== rgb) { ok = false; break; }
      }
    }
    if (ok && found !== null) {
      for (const c of colours.values()) {
        if (c.a === 255 && ((c.r << 16) | (c.g << 8) | c.b) === found) { ok = false; break; }
      }
      if (ok) keyRgb = found;
    }
  }
  return { colours, opaque, grey, keyRgb };
}

function luminance(c) { return (c.r * 299 + c.g * 587 + c.b * 114) / 1000; }

function paletteOrder(colours, mode) {
  const list = [...colours.values()];
  const trans = list.filter((c) => c.a < 255);
  const solid = list.filter((c) => c.a === 255);
  const byCount = (x, y) => y.count - x.count || x.first - y.first;
  trans.sort(byCount);
  if (mode === "freq") solid.sort(byCount);
  else if (mode === "lum") solid.sort((x, y) => luminance(x) - luminance(y) || x.first - y.first);
  else if (mode === "first") solid.sort((x, y) => x.first - y.first);
  else solid.sort((x, y) =>
    ((x.r >> 5) - (y.r >> 5)) || ((x.g >> 5) - (y.g >> 5)) || ((x.b >> 5) - (y.b >> 5)) ||
    luminance(x) - luminance(y) || x.first - y.first);
  return trans.concat(solid);
}

// Exact storage forms: {colorType, bpp, rows (packed, unfiltered), plte, trns}
function buildForms(img, info) {
  const { width, height, rgba } = img;
  const forms = [];
  const n = width * height;
  if (info.colours.size <= 256) {
    for (const mode of ["freq", "lum", "first", "bucket"]) {
      const order = paletteOrder(info.colours, mode);
      const indexOf = new Map();
      order.forEach((c, i) => indexOf.set(((c.r << 24) | (c.g << 16) | (c.b << 8) | c.a) >>> 0, i));
      const rows = Buffer.alloc(n);
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        rows[i] = indexOf.get(((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]) >>> 0);
      }
      const plte = Buffer.alloc(order.length * 3);
      order.forEach((c, i) => { plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b; });
      let lastAlpha = -1;
      order.forEach((c, i) => { if (c.a < 255) lastAlpha = i; });
      let trns = null;
      if (lastAlpha >= 0) {
        trns = Buffer.alloc(lastAlpha + 1);
        order.forEach((c, i) => { if (i <= lastAlpha) trns[i] = c.a; });
      }
      forms.push({ colorType: 3, bpp: 1, rows, plte, trns, name: "pal-" + mode });
    }
  }
  if (info.grey && info.opaque) {
    const rows = Buffer.alloc(n);
    for (let i = 0; i < n; i++) rows[i] = rgba[i * 4];
    forms.push({ colorType: 0, bpp: 1, rows, plte: null, trns: null, name: "grey" });
  }
  if (info.grey && !info.opaque) {
    const rows = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) { rows[i * 2] = rgba[i * 4]; rows[i * 2 + 1] = rgba[i * 4 + 3]; }
    forms.push({ colorType: 4, bpp: 2, rows, plte: null, trns: null, name: "grey-alpha" });
  }
  if (info.opaque) {
    const rows = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      rows[i * 3] = rgba[i * 4]; rows[i * 3 + 1] = rgba[i * 4 + 1]; rows[i * 3 + 2] = rgba[i * 4 + 2];
    }
    forms.push({ colorType: 2, bpp: 3, rows, plte: null, trns: null, name: "rgb" });
  }
  if (info.keyRgb !== null) {
    const rows = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      rows[i * 3] = rgba[i * 4]; rows[i * 3 + 1] = rgba[i * 4 + 1]; rows[i * 3 + 2] = rgba[i * 4 + 2];
    }
    const trns = Buffer.alloc(6);
    trns.writeUInt16BE((info.keyRgb >> 16) & 0xff, 0);
    trns.writeUInt16BE((info.keyRgb >> 8) & 0xff, 2);
    trns.writeUInt16BE(info.keyRgb & 0xff, 4);
    forms.push({ colorType: 2, bpp: 3, rows, plte: null, trns, name: "rgb-trns" });
  }
  forms.push({ colorType: 6, bpp: 4, rows: Buffer.from(rgba), plte: null, trns: null, name: "rgba" });
  return forms;
}

// ---------------------------------------------------------------- filters

function filterRowInto(type, rows, y, stride, bpp, out, outOff) {
  const base = y * stride;
  const up = base - stride;
  for (let x = 0; x < stride; x++) {
    const a = x >= bpp ? rows[base + x - bpp] : 0;
    const b = y > 0 ? rows[up + x] : 0;
    const c = y > 0 && x >= bpp ? rows[up + x - bpp] : 0;
    const v = rows[base + x];
    out[outOff + x] =
      type === 0 ? v :
      type === 1 ? (v - a) & 0xff :
      type === 2 ? (v - b) & 0xff :
      type === 3 ? (v - ((a + b) >> 1)) & 0xff :
      (v - paeth(a, b, c)) & 0xff;
  }
}

function signedAbs(v) { return v < 128 ? v : 256 - v; }

// Cheap plans in one pass: the five fixed filters plus per-row minimum
// signed sum and minimum entropy. Returns [{plan, raw}].
function applyCheapPlans(form, width, height) {
  const stride = width * form.bpp;
  const names = ["fixed0", "fixed1", "fixed2", "fixed3", "fixed4", "msum", "ment"];
  const raws = names.map(() => Buffer.alloc(height * (stride + 1)));
  const variants = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
  const freq = new Uint32Array(256);
  const touched = [];
  for (let y = 0; y < height; y++) {
    const outOff = y * (stride + 1);
    let bestSum = 0, bestSumScore = Infinity, bestEnt = 0, bestEntScore = Infinity;
    for (let t = 0; t < 5; t++) {
      const v = variants[t];
      filterRowInto(t, form.rows, y, stride, form.bpp, v, 0);
      raws[t][outOff] = t;
      v.copy(raws[t], outOff + 1);
      let sum = 0;
      for (let x = 0; x < stride; x++) sum += signedAbs(v[x]);
      if (sum < bestSumScore) { bestSumScore = sum; bestSum = t; }
      touched.length = 0;
      for (let x = 0; x < stride; x++) {
        if (freq[v[x]] === 0) touched.push(v[x]);
        freq[v[x]]++;
      }
      let ent = 0;
      for (const k of touched) { ent -= freq[k] * Math.log2(freq[k]); freq[k] = 0; }
      if (ent < bestEntScore) { bestEntScore = ent; bestEnt = t; }
    }
    raws[5][outOff] = bestSum;
    variants[bestSum].copy(raws[5], outOff + 1);
    raws[6][outOff] = bestEnt;
    variants[bestEnt].copy(raws[6], outOff + 1);
  }
  return names.map((plan, i) => ({ plan, raw: raws[i] }));
}

// Brute-force plan: per row, the filter whose real trial deflate (level 4,
// the stream so far as dictionary) is smallest.
function applyBrute(form, width, height) {
  const stride = width * form.bpp;
  const raw = Buffer.alloc(height * (stride + 1));
  const scratch = Buffer.alloc(stride);
  const rowBytes = Buffer.alloc(stride + 1);
  for (let y = 0; y < height; y++) {
    const outOff = y * (stride + 1);
    let bestType = 0, bestScore = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRowInto(t, form.rows, y, stride, form.bpp, scratch, 0);
      rowBytes[0] = t;
      scratch.copy(rowBytes, 1);
      const dict = raw.subarray(Math.max(0, outOff - 32768), outOff);
      const score = deflateSync(rowBytes, { level: 4, memLevel: 9, dictionary: dict }).length;
      if (score < bestScore) { bestScore = score; bestType = t; }
    }
    raw[outOff] = bestType;
    filterRowInto(bestType, form.rows, y, stride, form.bpp, raw, outOff + 1);
  }
  return raw;
}

// ------------------------------------------------- optimal-parsing deflate

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function lenSymbol(len) {
  if (len === 258) return 285;
  let s = 0;
  while (s < 28 && LEN_BASE[s + 1] <= len) s++;
  return 257 + s;
}
function distSymbol(dist) {
  let s = 0;
  while (s < 29 && DIST_BASE[s + 1] <= dist) s++;
  return s;
}

function findMatches(raw) {
  const n = raw.length;
  const mLen = new Int32Array(n);
  const mDist = new Int32Array(n);
  const head = new Int32Array(1 << 15).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const hash3 = (i) => (((raw[i] << 10) ^ (raw[i + 1] << 5) ^ raw[i + 2]) * 0x9e37) >>> 17 & 0x7fff;
  for (let i = 0; i + 2 < n; i++) {
    const maxL = Math.min(258, n - i);
    let best = 0, bestD = 0;
    if (i > 0 && mLen[i - 1] > 3) { // the match at i-1 extends to i with one less byte
      best = Math.min(mLen[i - 1] - 1, maxL);
      bestD = mDist[i - 1];
    }
    const h = hash3(i);
    let cand = head[h];
    let tries = 0;
    while (cand >= 0 && tries < 64 && best < maxL) {
      const d = i - cand;
      if (d > 32768) break;
      if (raw[cand + best] === raw[i + best]) {
        let l = 0;
        while (l < maxL && raw[cand + l] === raw[i + l]) l++;
        if (l > best) { best = l; bestD = d; }
      }
      cand = prev[cand];
      tries++;
    }
    if (best >= 3) { mLen[i] = best; mDist[i] = bestD; }
    prev[i] = head[h];
    head[h] = i;
  }
  return { mLen, mDist };
}

const LEN_CANDIDATES = (() => {
  const table = new Array(259);
  const bounds = [13, 17, 25, 33, 49, 65, 97, 129, 193, 258];
  for (let ml = 3; ml <= 258; ml++) {
    const set = new Set();
    for (let l = 3; l <= Math.min(ml, 12); l++) set.add(l);
    for (const b of bounds) if (b <= ml) set.add(b);
    set.add(ml);
    table[ml] = [...set].sort((a, b) => a - b);
  }
  return table;
})();

function parseTokens(raw, mLen, mDist, litLen, distLen) {
  const n = raw.length;
  const lenCost = new Float64Array(259);
  for (let l = 3; l <= 258; l++) {
    const s = lenSymbol(l);
    lenCost[l] = litLen[s] + LEN_EXTRA[s - 257];
  }
  const cost = new Float64Array(n + 1).fill(Infinity);
  const from = new Int32Array(n + 1).fill(-1);
  const tokLen = new Int32Array(n + 1);
  const tokDist = new Int32Array(n + 1);
  cost[0] = 0;
  for (let i = 0; i < n; i++) {
    const c = cost[i];
    if (c === Infinity) continue;
    const lc = c + litLen[raw[i]];
    if (lc < cost[i + 1]) { cost[i + 1] = lc; from[i + 1] = i; tokLen[i + 1] = 1; tokDist[i + 1] = 0; }
    const ml = mLen[i];
    if (ml >= 3) {
      const d = mDist[i];
      const ds = distSymbol(d);
      const dc = distLen[ds] + DIST_EXTRA[ds];
      for (const L of LEN_CANDIDATES[ml]) {
        const nc = c + lenCost[L] + dc;
        if (nc < cost[i + L]) { cost[i + L] = nc; from[i + L] = i; tokLen[i + L] = L; tokDist[i + L] = d; }
      }
    }
  }
  const toks = [];
  let p = n;
  while (p > 0) {
    const f = from[p];
    if (f < 0) throw new Error("parse failed");
    toks.push({ pos: f, len: tokLen[p], dist: tokDist[p] });
    p = f;
  }
  toks.reverse();
  return toks;
}

function huffLengths(freq, maxBits) {
  const n = freq.length;
  const lengths = new Array(n).fill(0);
  const used = [];
  for (let i = 0; i < n; i++) if (freq[i] > 0) used.push(i);
  if (used.length === 0) return lengths;
  if (used.length === 1) { lengths[used[0]] = 1; return lengths; }
  const depth = new Array(n).fill(0);
  let nodes = used.map((s) => ({ f: freq[s], leaves: [s] }));
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.f - b.f);
    const a = nodes.shift(), b = nodes.shift();
    for (const s of a.leaves) depth[s]++;
    for (const s of b.leaves) depth[s]++;
    nodes.push({ f: a.f + b.f, leaves: a.leaves.concat(b.leaves) });
  }
  const bl = new Array(maxBits + 1).fill(0);
  let overflow = 0;
  for (const s of used) {
    let d = depth[s];
    if (d > maxBits) { d = maxBits; overflow++; }
    lengths[s] = d;
    bl[d]++;
  }
  while (overflow > 0) {
    let bits = maxBits - 1;
    while (bits > 0 && bl[bits] === 0) bits--;
    bl[bits]--; bl[bits + 1] += 2; bl[maxBits]--;
    overflow -= 2;
  }
  const sorted = used.slice().sort((a, b) => freq[b] - freq[a] || a - b);
  let idx = 0;
  for (let bits = 1; bits <= maxBits; bits++)
    for (let k = 0; k < bl[bits]; k++) lengths[sorted[idx++]] = bits;
  return lengths;
}

function kraftOk(lengths) {
  let used = 0, sum = 0;
  for (const l of lengths) if (l > 0) { used++; sum += 2 ** (15 - l); }
  return used >= 2 && sum === 2 ** 15;
}

function canonCodes(lengths) {
  const max = Math.max(...lengths);
  const bl = new Array(max + 1).fill(0);
  for (const l of lengths) if (l) bl[l]++;
  const next = new Array(max + 1).fill(0);
  let code = 0;
  for (let b = 1; b <= max; b++) { code = (code + bl[b - 1]) << 1; next[b] = code; }
  const codes = new Array(lengths.length).fill(0);
  lengths.forEach((l, i) => { if (l) codes[i] = next[l]++; });
  return codes;
}

function reverseBits(v, bits) {
  let r = 0;
  for (let i = 0; i < bits; i++) r = (r << 1) | ((v >> i) & 1);
  return r;
}

class BitWriter {
  constructor(capacity) {
    this.buf = new Uint8Array(capacity);
    this.pos = 0;
    this.acc = 0;
    this.nbits = 0;
  }
  write(value, bits) { // LSB-first fields
    this.acc |= value << this.nbits;
    this.nbits += bits;
    while (this.nbits >= 8) {
      this.buf[this.pos++] = this.acc & 0xff;
      this.acc >>>= 8;
      this.nbits -= 8;
    }
  }
  writeCode(code, bits) { // Huffman codes go MSB-first
    this.write(reverseBits(code, bits), bits);
  }
  finish() {
    if (this.nbits > 0) this.buf[this.pos++] = this.acc & 0xff;
    return Buffer.from(this.buf.subarray(0, this.pos));
  }
}

function adler32(buf) {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function emitBlock(bw, raw, toks, isFinal) {
  const litFreq = new Array(288).fill(0);
  const distFreq = new Array(32).fill(0);
  for (const t of toks) {
    if (t.len === 1) litFreq[raw[t.pos]]++;
    else { litFreq[lenSymbol(t.len)]++; distFreq[distSymbol(t.dist)]++; }
  }
  litFreq[256]++;
  const litLen = huffLengths(litFreq, 15);
  let distLen = huffLengths(distFreq, 15);
  if (distLen.filter((l) => l > 0).length === 1) {
    const free = distLen.findIndex((l) => l === 0);
    distLen[free] = 1; // keep the distance code complete
  }
  if (!kraftOk(litLen) || !kraftOk(distLen)) throw new Error("bad huffman lengths");
  const litCode = canonCodes(litLen);
  const distCode = canonCodes(distLen);
  let hlit = 288;
  while (hlit > 257 && litLen[hlit - 1] === 0) hlit--;
  let hdist = 32;
  while (hdist > 1 && distLen[hdist - 1] === 0) hdist--;
  const seq = litLen.slice(0, hlit).concat(distLen.slice(0, hdist));
  // Run-length encode the code lengths.
  const rle = []; // {sym, extra, bits}
  for (let i = 0; i < seq.length;) {
    const v = seq[i];
    let run = 1;
    while (i + run < seq.length && seq[i + run] === v) run++;
    if (v === 0) {
      let left = run;
      while (left >= 11) { const take = Math.min(left, 138); rle.push({ sym: 18, extra: take - 11, bits: 7 }); left -= take; }
      if (left >= 3) { rle.push({ sym: 17, extra: left - 3, bits: 3 }); left = 0; }
      while (left-- > 0) rle.push({ sym: 0, extra: 0, bits: 0 });
    } else {
      rle.push({ sym: v, extra: 0, bits: 0 });
      let left = run - 1;
      while (left >= 3) { const take = Math.min(left, 6); rle.push({ sym: 16, extra: take - 3, bits: 2 }); left -= take; }
      while (left-- > 0) rle.push({ sym: v, extra: 0, bits: 0 });
    }
    i += run;
  }
  const clFreq = new Array(19).fill(0);
  for (const r of rle) clFreq[r.sym]++;
  const clLen = huffLengths(clFreq, 7);
  if (clLen.filter((l) => l > 0).length === 1) clLen[clLen.findIndex((l) => l === 0)] = 1;
  const clCode = canonCodes(clLen);
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  bw.write(isFinal ? 1 : 0, 1);
  bw.write(2, 2);
  bw.write(hlit - 257, 5);
  bw.write(hdist - 1, 5);
  bw.write(hclen - 4, 4);
  for (let i = 0; i < hclen; i++) bw.write(clLen[CL_ORDER[i]], 3);
  for (const r of rle) {
    bw.writeCode(clCode[r.sym], clLen[r.sym]);
    if (r.bits) bw.write(r.extra, r.bits);
  }
  for (const t of toks) {
    if (t.len === 1) {
      const b = raw[t.pos];
      bw.writeCode(litCode[b], litLen[b]);
    } else {
      const ls = lenSymbol(t.len);
      bw.writeCode(litCode[ls], litLen[ls]);
      const le = LEN_EXTRA[ls - 257];
      if (le) bw.write(t.len - LEN_BASE[ls - 257], le);
      const ds = distSymbol(t.dist);
      bw.writeCode(distCode[ds], distLen[ds]);
      const de = DIST_EXTRA[ds];
      if (de) bw.write(t.dist - DIST_BASE[ds], de);
    }
  }
  bw.writeCode(litCode[256], litLen[256]);
}

function optimalDeflate(raw) {
  const { mLen, mDist } = findMatches(raw);
  const fixedLit = new Array(288);
  for (let i = 0; i < 288; i++) fixedLit[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
  const fixedDist = new Array(32).fill(5);
  let toks = parseTokens(raw, mLen, mDist, fixedLit, fixedDist);
  for (let iter = 0; iter < 2; iter++) {
    const litFreq = new Array(288).fill(0);
    const distFreq = new Array(32).fill(0);
    for (const t of toks) {
      if (t.len === 1) litFreq[raw[t.pos]]++;
      else { litFreq[lenSymbol(t.len)]++; distFreq[distSymbol(t.dist)]++; }
    }
    litFreq[256]++;
    const litLen = huffLengths(litFreq, 15);
    const distLen = huffLengths(distFreq, 15);
    toks = parseTokens(raw, mLen, mDist, litLen, distLen);
  }
  // Emit in blocks of about 256 KiB of filtered data, each with its own
  // dynamic Huffman tables built from that block's tokens.
  const bw = new BitWriter(raw.length + 1024);
  const BLOCK = 1 << 18;
  const groups = [];
  let group = [], groupBytes = 0;
  for (const t of toks) {
    group.push(t);
    groupBytes += t.len;
    if (groupBytes >= BLOCK) { groups.push(group); group = []; groupBytes = 0; }
  }
  if (group.length || groups.length === 0) groups.push(group);
  groups.forEach((g, gi) => emitBlock(bw, raw, g, gi === groups.length - 1));
  const body = bw.finish();
  const out = Buffer.alloc(body.length + 6);
  out[0] = 0x78; out[1] = 0xda;
  body.copy(out, 2);
  out.writeUInt32BE(adler32(raw), body.length + 2);
  return out;
}

// ---------------------------------------------------------------- encode

function encodePng(form, width, height, stream) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = form.colorType;
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr)];
  if (form.plte) parts.push(chunk("PLTE", form.plte));
  if (form.trns) parts.push(chunk("tRNS", form.trns));
  parts.push(chunk("IDAT", stream));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function squeeze(img) {
  const info = analyse(img.rgba);
  const forms = buildForms(img, info);
  const candidates = []; // {form, raw, plan, size6} — sizes include the form's chunk overhead
  const overhead = (form) => (form.plte ? 12 + form.plte.length : 0) + (form.trns ? 12 + form.trns.length : 0);
  const screen6 = (c) => { c.size6 = deflateSync(c.raw, { level: 6, memLevel: 9 }).length + overhead(c.form); return c; };
  for (const form of forms) {
    const plans = applyCheapPlans(form, img.width, img.height).map((p) => screen6({ form, ...p }));
    plans.sort((a, b) => a.size6 - b.size6);
    candidates.push(...plans.slice(0, 2)); // keep each form's two best raws
  }
  // Brute-force filter search on the three forms whose cheap plans deflate
  // smallest at level 6.
  const formBest = new Map();
  for (const c of candidates) {
    const cur = formBest.get(c.form);
    if (cur === undefined || c.size6 < cur) formBest.set(c.form, c.size6);
  }
  const topForms = [...formBest.entries()].sort((a, b) => a[1] - b[1]).slice(0, 3).map((e) => e[0]);
  for (const form of topForms) {
    candidates.push(screen6({ form, raw: applyBrute(form, img.width, img.height), plan: "brute" }));
  }
  candidates.sort((a, b) => a.size6 - b.size6);
  const finalists = candidates.slice(0, 2).map((c) => ({
    ...c,
    stream: deflateSync(c.raw, { level: 9, memLevel: 8 }),
  }));
  finalists.sort((a, b) => a.stream.length + overhead(a.form) - (b.stream.length + overhead(b.form)));
  const winner = finalists[0];
  let bestStream = winner.stream;
  for (const opts of [{ level: 9, memLevel: 9 }, { level: 9, memLevel: 9, strategy: 1 }]) {
    const s = deflateSync(winner.raw, opts);
    if (s.length < bestStream.length) bestStream = s;
  }
  if (winner.raw.length >= 4096) {
    try {
      const custom = optimalDeflate(winner.raw);
      if (custom.length < bestStream.length && inflateSync(custom).equals(winner.raw)) {
        bestStream = custom;
      }
    } catch { /* keep the zlib stream */ }
  }
  return encodePng(winner.form, img.width, img.height, bestStream);
}

// ---------------------------------------------------------------- main

const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
const IDS = ["i001", "i002", "i003", "i004", "i005", "i006", "i007", "i008"];

for (const id of IDS) {
  const inPath = join(inputDir, id, "image.png");
  const outPath = join(outputDir, id, "image.png");
  let input;
  try {
    input = readFileSync(inPath);
  } catch {
    continue;
  }
  let output = input; // copying the input is always a valid exact answer
  try {
    output = squeeze(decodePng(input));
  } catch { /* keep the copy */ }
  mkdirSync(join(outputDir, id), { recursive: true });
  writeFileSync(outPath, output);
}
