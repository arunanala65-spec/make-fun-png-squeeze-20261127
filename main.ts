// png-squeeze-01-run-20261127 entry: squeeze each 1280x720 screenshot into the smallest exact PNG.
//
// For every instance under the input directory this program decodes the stored RGBA screenshot,
// picks the cheapest exact PNG form for it (palette, grey, grey+alpha, RGB with an optional
// transparency key, or RGBA), tries fixed and per-row adaptive PNG filters plus a brute-force
// per-row filter search scored by real deflate runs, and keeps the smallest zlib stream it finds.
// Every pixel decodes back exactly, including the colour of fully transparent pixels: palette and
// colour-type reductions are used only when they hold the image without changing a single sample.
//
// Local run on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateSync, inflateSync } from 'node:zlib';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- PNG chunks

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TAB = (() => {
  const tab = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tab[n] = c;
  }
  return tab;
})();

function crcOf(bytes, from, to) {
  let c = -1;
  for (let i = from; i < to; i++) c = CRC_TAB[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunkBytes(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crcOf(out, 4, 8 + data.length));
  return out;
}

function assemblePng(width, height, colourType, palette, trns, zlibStream) {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colourType;
  const parts = [Uint8Array.from(SIG), chunkBytes('IHDR', ihdr)];
  if (palette !== null) parts.push(chunkBytes('PLTE', palette));
  if (trns !== null) parts.push(chunkBytes('tRNS', trns));
  parts.push(chunkBytes('IDAT', zlibStream));
  parts.push(chunkBytes('IEND', new Uint8Array(0)));
  let total = 0;
  for (const p of parts) total += p.length;
  const png = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    png.set(p, at);
    at += p.length;
  }
  return png;
}

// Bytes a PNG of this form spends outside its zlib stream (signature + chunk framing).
function framingBytes(form) {
  let n = 8 + 25 + 12 + 12; // signature, IHDR, IEND, IDAT framing
  if (form.plte !== null) n += 12 + form.plte.length;
  if (form.trns !== null) n += 12 + form.trns.length;
  return n;
}

// ---------------------------------------------------------------- PNG decoding

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paethPick(a, b, c) {
  const p = a + b - c;
  const da = Math.abs(p - a);
  const db = Math.abs(p - b);
  const dc = Math.abs(p - c);
  if (da <= db && da <= dc) return a;
  return db <= dc ? b : c;
}

function decodeToRgba(bytes) {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIG[i]) throw new Error('bad signature');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let head = null;
  let palette = null;
  let trns = null;
  const idats = [];
  while (at + 12 <= bytes.length) {
    const len = dv.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (at + 12 + len > bytes.length) throw new Error('truncated chunk');
    if (crcOf(bytes, at + 4, at + 8 + len) !== dv.getUint32(at + 8 + len)) throw new Error('bad crc');
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const h = new DataView(data.buffer, data.byteOffset, 13);
      head = { w: h.getUint32(0), h: h.getUint32(4), depth: data[8], ct: data[9], inter: data[12] };
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idats.push(Buffer.from(data));
    else if (type === 'IEND') break;
    else throw new Error('unexpected chunk ' + type);
  }
  if (head === null || idats.length === 0) throw new Error('incomplete png');
  if (head.depth !== 8 || head.inter !== 0 || !(head.ct in CHANNELS)) throw new Error('unsupported png');
  const bpp = CHANNELS[head.ct];
  const stride = head.w * bpp;
  const raw = inflateSync(Buffer.concat(idats), { maxOutputLength: head.h * (stride + 1) + 1 });
  if (raw.length !== head.h * (stride + 1)) throw new Error('inflated size mismatch');
  const samples = new Uint8Array(head.h * stride);
  for (let y = 0; y < head.h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;
    if (ft === 0) {
      samples.set(raw.subarray(src, src + stride), dst);
    } else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[dst + i] = raw[src + i] + (i >= bpp ? samples[dst + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[dst + i] = raw[src + i] + (y > 0 ? samples[up + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? samples[dst + i - bpp] : 0;
        const above = y > 0 ? samples[up + i] : 0;
        samples[dst + i] = raw[src + i] + ((left + above) >> 1);
      }
    } else if (ft === 4) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[dst + i - bpp] : 0;
        const b = y > 0 ? samples[up + i] : 0;
        const c = y > 0 && i >= bpp ? samples[up + i - bpp] : 0;
        samples[dst + i] = raw[src + i] + paethPick(a, b, c);
      }
    } else throw new Error('bad filter type');
  }
  const n = head.w * head.h;
  const rgba = new Uint8Array(n * 4);
  if (head.ct === 6) {
    rgba.set(samples);
  } else if (head.ct === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (head.ct === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (head.ct === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s];
      rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    if (palette === null) throw new Error('palette missing');
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i] * 3;
      rgba[d] = palette[e];
      rgba[d + 1] = palette[e + 1];
      rgba[d + 2] = palette[e + 2];
      rgba[d + 3] = trns !== null && samples[i] < trns.length ? trns[samples[i]] : 255;
    }
  }
  return { width: head.w, height: head.h, rgba };
}

// ---------------------------------------------------------------- image analysis

function keyOf(r, g, b, a) {
  return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

function analyse(rgba) {
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let tooMany = false;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!tooMany) {
      const k = keyOf(rgba[d], rgba[d + 1], rgba[d + 2], rgba[d + 3]);
      const seen = counts.get(k);
      if (seen === undefined) {
        if (counts.size >= 256) {
          tooMany = true;
          counts.clear();
        } else counts.set(k, 1);
      } else counts.set(k, seen + 1);
    }
  }
  let colours = null;
  if (!tooMany) {
    colours = [];
    for (const [k, count] of counts) {
      colours.push({ r: k >>> 24, g: (k >>> 16) & 255, b: (k >>> 8) & 255, a: k & 255, count });
    }
  }
  return { opaque, grey, colours };
}

// The single colour value that may stand for full transparency via tRNS, or null.
function transparencyKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  const firstSeen = new Map(colours.map((c, i) => [keyOf(c.r, c.g, c.b, c.a), i]));
  const entries = [...colours].sort((x, y) => {
    const tx = x.a === 255 ? 1 : 0;
    const ty = y.a === 255 ? 1 : 0;
    if (tx !== ty) return tx - ty;
    if (tx === 0 && x.a !== y.a) return x.a - y.a;
    let byOrder;
    if (order === 'lum') byOrder = lum(x) - lum(y);
    else if (order === 'seen') byOrder = firstSeen.get(keyOf(x.r, x.g, x.b, x.a)) - firstSeen.get(keyOf(y.r, y.g, y.b, y.a));
    else byOrder = y.count - x.count;
    if (byOrder !== 0) return byOrder;
    return x.r - y.r || x.g - y.g || x.b - y.b || x.a - y.a;
  });
  const index = new Map();
  const plte = new Uint8Array(entries.length * 3);
  let lastClear = -1;
  entries.forEach((c, i) => {
    index.set(keyOf(c.r, c.g, c.b, c.a), i);
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) lastClear = i;
  });
  const trns = lastClear < 0 ? null : Uint8Array.from(entries.slice(0, lastClear + 1), (c) => c.a);
  const indices = new Uint8Array(rgba.length / 4);
  for (let i = 0, d = 0; i < indices.length; i++, d += 4) {
    indices[i] = index.get(keyOf(rgba[d], rgba[d + 1], rgba[d + 2], rgba[d + 3]));
  }
  return { ct: 3, bpp: 1, samples: indices, plte, trns, tag: 'palette-' + order };
}

function channelForm(rgba, info) {
  const key = info.opaque ? null : transparencyKey(rgba, info.grey);
  let ct;
  let trns = null;
  if (info.grey) {
    ct = info.opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = info.opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 255, 0, key & 255);
  }
  const bpp = CHANNELS[ct];
  const n = rgba.length / 4;
  let samples;
  if (ct === 6) {
    samples = rgba;
  } else {
    samples = new Uint8Array(n * bpp);
    for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += bpp) {
      if (ct === 0) samples[s] = rgba[d];
      else if (ct === 4) {
        samples[s] = rgba[d];
        samples[s + 1] = rgba[d + 3];
      } else {
        samples[s] = rgba[d];
        samples[s + 1] = rgba[d + 1];
        samples[s + 2] = rgba[d + 2];
      }
    }
  }
  return { ct, bpp, samples, plte: null, trns, tag: 'type' + ct };
}

function formsFor(rgba, info) {
  const forms = [];
  if (info.colours !== null) {
    forms.push(paletteForm(rgba, info.colours, 'freq'));
    forms.push(paletteForm(rgba, info.colours, 'lum'));
    forms.push(paletteForm(rgba, info.colours, 'seen'));
    if (!info.grey) return forms; // one byte a pixel beats three or four at this size
  }
  forms.push(channelForm(rgba, info));
  return forms;
}

// ---------------------------------------------------------------- PNG filtering

function filterInto(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
  } else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  } else if (type === 3) {
    for (let i = 0; i < n; i++) {
      const left = i >= bpp ? cur[i - bpp] : 0;
      const above = prev === null ? 0 : prev[i];
      out[i] = cur[i] - ((left + above) >> 1);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paethPick(a, b, c);
    }
  }
}

function signedCost(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

// Integer log table for the entropy estimate: score = sum c * log2(c), larger means flatter.
const LOG_TAB = (() => {
  const tab = new Int32Array(8192);
  for (let c = 1; c < tab.length; c++) tab[c] = Math.round(Math.log2(c) * 1024);
  return tab;
})();

function entropyScore(row, hist) {
  hist.fill(0);
  for (let i = 0; i < row.length; i++) hist[row[i]]++;
  let s = 0;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    if (c > 0) s += c * LOG_TAB[c];
  }
  return s;
}

// Filtered raw data for one form under one plan: a fixed type 0-4, 'msum', 'ent' or 'brute'.
function filteredRaw(form, width, height, plan) {
  const stride = width * form.bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trials = [];
  for (let t = 0; t < 5; t++) trials.push(new Uint8Array(stride));
  const hist = new Int32Array(256);
  const withByte = new Uint8Array(stride + 1);
  for (let y = 0; y < height; y++) {
    const cur = form.samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : form.samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof plan === 'number') {
      raw[at] = plan;
      filterInto(plan, cur, prev, form.bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    let pick = 0;
    if (plan === 'brute') {
      const dict = raw.subarray(Math.max(0, at - 32768), at);
      let bestLen = Infinity;
      for (let t = 0; t < 5; t++) {
        filterInto(t, cur, prev, form.bpp, trials[t]);
        withByte[0] = t;
        withByte.set(trials[t], 1);
        const opts = dict.length === 0
          ? { level: 4, memLevel: 9 }
          : { level: 4, memLevel: 9, dictionary: dict };
        const len = deflateSync(withByte, opts).length;
        if (len < bestLen) {
          bestLen = len;
          pick = t;
        }
      }
    } else {
      let best = plan === 'ent' ? -Infinity : Infinity;
      for (let t = 0; t < 5; t++) {
        filterInto(t, cur, prev, form.bpp, trials[t]);
        const cost = plan === 'ent' ? entropyScore(trials[t], hist) : signedCost(trials[t]);
        const better = plan === 'ent' ? cost > best : cost < best;
        if (better) {
          best = cost;
          pick = t;
        }
      }
    }
    raw[at] = pick;
    raw.set(trials[pick], at + 1);
  }
  return raw;
}

// ---------------------------------------------------------------- squeezing

const SCREEN_OPTS = { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };
// Tier A weighs every candidate raw with the house baseline's own setting (level 9, default
// strategy, memLevel 8) so a fixed-Paeth candidate can never lose to the baseline on its own form.
const TIER_A_OPTS = { level: 9, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };
// Tier B then tries two more settings on the winning raw alone.
const TIER_B_OPTS = [
  { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY },
  { level: 9, memLevel: 9, strategy: constants.Z_FILTERED },
];
const PLANS = [0, 1, 2, 3, 4, 'msum', 'ent'];

function squeeze(image) {
  const { width, height, rgba } = image;
  const info = analyse(rgba);
  const forms = formsFor(rgba, info);
  // Screen every form under every cheap plan at level 6; remember the best raw per form,
  // and each form's fixed-Paeth raw (the baseline's filter) for the final round.
  let screenBest = null; // {form, plan, raw, total}
  const perFormBest = [];
  const paethRaws = [];
  for (const form of forms) {
    const frame = framingBytes(form);
    let formBest = null;
    for (const plan of PLANS) {
      const raw = filteredRaw(form, width, height, plan);
      if (plan === 4) paethRaws.push({ form, plan, raw });
      const total = frame + deflateSync(raw, SCREEN_OPTS).length;
      if (formBest === null || total < formBest.total) formBest = { form, plan, raw, total };
      if (screenBest === null || total < screenBest.total) screenBest = { form, plan, raw, total };
    }
    perFormBest.push(formBest);
  }
  // Brute-force filter search on the winning form of each kind (best palette, best channels).
  const bruteTargets = [];
  const bestPalette = perFormBest.filter((b) => b.form.ct === 3).sort((a, b) => a.total - b.total)[0];
  const bestChannels = perFormBest.filter((b) => b.form.ct !== 3).sort((a, b) => a.total - b.total)[0];
  if (bestPalette) bruteTargets.push(bestPalette.form);
  if (bestChannels) bruteTargets.push(bestChannels.form);
  const candidates = [{ form: screenBest.form, plan: screenBest.plan, raw: screenBest.raw }];
  const seenCand = new Set([screenBest.form.tag + '|' + screenBest.plan]);
  const addCand = (form, plan, raw) => {
    const key = form.tag + '|' + plan;
    if (seenCand.has(key)) return;
    seenCand.add(key);
    candidates.push({ form, plan, raw });
  };
  for (const b of perFormBest) addCand(b.form, b.plan, b.raw);
  for (const form of bruteTargets) addCand(form, 'brute', filteredRaw(form, width, height, 'brute'));
  for (const p of paethRaws) addCand(p.form, p.plan, p.raw);
  // Tier A: every candidate at level 9 with the baseline's setting. Tier B: the winner retried
  // with a larger hash table and the filtered strategy. Keep the smallest complete PNG.
  let winner = null;
  for (const cand of candidates) {
    const stream = deflateSync(cand.raw, TIER_A_OPTS);
    const total = framingBytes(cand.form) + stream.length;
    if (winner === null || total < winner.total) {
      winner = { form: cand.form, raw: cand.raw, stream: new Uint8Array(stream), total };
    }
  }
  for (const opts of TIER_B_OPTS) {
    const stream = deflateSync(winner.raw, opts);
    const total = framingBytes(winner.form) + stream.length;
    if (total < winner.total) winner = { form: winner.form, raw: winner.raw, stream: new Uint8Array(stream), total };
  }
  return assemblePng(width, height, winner.form.ct, winner.form.plte, winner.form.trns, winner.stream);
}

// ---------------------------------------------------------------- driver

function main() {
  const ids = readdirSync(IN_DIR).sort();
  for (const id of ids) {
    const inPath = join(IN_DIR, id, 'image.png');
    let st;
    try {
      st = lstatSync(join(IN_DIR, id));
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    let stored;
    try {
      stored = readFileSync(inPath);
    } catch {
      continue;
    }
    mkdirSync(join(OUT_DIR, id), { recursive: true });
    let answer;
    try {
      answer = squeeze(decodeToRgba(new Uint8Array(stored)));
      if (answer.length >= stored.length) answer = new Uint8Array(stored);
    } catch {
      answer = new Uint8Array(stored); // exact copy: valid, just large
    }
    writeFileSync(join(OUT_DIR, id, 'image.png'), answer);
  }
}

main();
