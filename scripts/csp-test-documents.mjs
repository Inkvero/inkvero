// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// Writes the test documents of the content security policy check (scripts/csp-check.mjs) into a folder.
//
//   node scripts/csp-test-documents.mjs <folder>
//
// Every document is generated here, with nothing but this repository's dependencies: fonts are Liberation (from
// packages/pdf-editor/fonts, SIL OFL) and Source Sans 3 (the `source-sans` dev dependency, SIL OFL, for the
// OpenType font with CFF outlines); images and colour profiles are synthetic; the JPEG, PNG, JBIG2, CCITT and
// JPEG 2000 streams are written by the small encoders below. Nothing is read from outside the repository.
//
// Two groups, by what pdf.js needs to show them:
//   host    pages that need no WebAssembly: embedded TrueType and CFF fonts, standard fonts, JPEG, PNG with and
//           without alpha, vector graphics, a transparency group, an sRGB output intent
//   wasm    pages that pdf.js decodes with WebAssembly when it can: ICCBased colour with a non-sRGB profile,
//           DeviceCMYK, JPEG 2000, JBIG2, CCITT fax (group 4) and a Type 4 (PostScript calculator) function
// and `big100`, a document of 100 pages with text, images, scan pages (JBIG2, CCITT, JPEG 2000), links,
// bookmarks and a comment, and `encrypted`, a one-page document with the password `userpw` (RC4, 40 bit).
//
// JPEG 2000 pictures are encoded with `opj_compress` (OpenJPEG; apt package libopenjp2-tools) when it is on the PATH.
// Without it the script writes a stream whose code blocks are all empty, which decodes to a uniform grey: the decoder
// is still loaded and run, but equal pixels then say little. writeTestDocuments() reports which of the two was used.
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { tool } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

export const HOST_KINDS = {
  truetype: 'Embedded TrueType fonts (Liberation Sans and Serif)',
  cff: 'Embedded OpenType font with CFF outlines (Source Sans 3)',
  standard14: 'Standard 14 fonts, not embedded',
  jpeg: 'JPEG image',
  png: 'PNG images, with and without alpha',
  vector: 'Vector graphics',
  transparency: 'Transparency group, constant alpha and a blend mode',
  outputintent: 'sRGB output intent, DeviceRGB content',
};
export const WASM_KINDS = {
  iccsrgb: 'ICCBased colour, a generated sRGB matrix profile (gamma 2.2)',
  iccsrgbcurve: 'ICCBased colour, a generated sRGB matrix profile with the official sRGB curve',
  iccbased: 'ICCBased colour, a generated Adobe RGB (1998) matrix profile (gamma 2.2)',
  iccp3: 'ICCBased colour, a generated Display P3 matrix profile (gamma 2.2)',
  devicecmyk: 'DeviceCMYK fills and image',
  jpx: 'JPEG 2000 image',
  jbig2: 'JBIG2 generic region',
  ccitt: 'CCITT fax, group 4',
  type4: 'Type 4 (PostScript calculator) function in a shading',
};

// ---- small encoders ---------------------------------------------------------------------------------------------
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };

/** PNG, 8 bits per channel, RGB or RGBA, no filtering. */
function encodePng(w, h, alpha, pixel) {
  const channels = alpha ? 4 : 3;
  const raw = Buffer.alloc((w * channels + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set(pixel(x, y).slice(0, channels), y * (w * channels + 1) + 1 + x * channels);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([u32(data.length), body, u32(zlib.crc32(body))]);
  };
  const ihdr = Buffer.concat([u32(w), u32(h), Buffer.from([8, alpha ? 6 : 2, 0, 0, 0])]);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

// The Huffman tables of ITU-T T.81 annex K.3 (luminance), used for all three components: [code counts by length, symbols].
const DC_TABLE = [[0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], Array.from({ length: 12 }, (_, i) => i)];
const AC_TABLE = [[0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d], [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1,
  0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56,
  0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85,
  0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa,
  0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6,
  0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa]];
/** symbol -> [code, length] for a table. */
function huffmanCodes([counts, symbols]) {
  const codes = new Map();
  let code = 0, k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < counts[length - 1]; i++) codes.set(symbols[k++], [code++, length]);
    code <<= 1;
  }
  return codes;
}

/** Baseline JPEG, three components at full resolution, one flat quantisation table. Width and height must be
 *  multiples of 8. */
function encodeJpeg(w, h, pixel) {
  const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
  const Q = 6;
  const cosTable = Array.from({ length: 8 }, (_, u) => Array.from({ length: 8 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 16)));
  const bytes = [];
  let acc = 0, nbits = 0;
  const put = (value, length) => {
    for (let i = length - 1; i >= 0; i--) {
      acc = (acc << 1) | ((value >> i) & 1);
      if (++nbits === 8) { bytes.push(acc); if (acc === 0xff) bytes.push(0); acc = 0; nbits = 0; }
    }
  };
  const magnitude = (v) => { let n = 0; for (let a = Math.abs(v); a; a >>= 1) n++; return n; };
  const bits = (v, n) => (v < 0 ? v + (1 << n) - 1 : v);
  const dcCodes = huffmanCodes(DC_TABLE), acCodes = huffmanCodes(AC_TABLE);
  const putSymbol = (codes, symbol) => put(...codes.get(symbol));
  const prevDc = [0, 0, 0];
  const block = new Float64Array(64), coef = new Int32Array(64);
  for (let by = 0; by < h; by += 8) {
    for (let bx = 0; bx < w; bx += 8) {
      for (let c = 0; c < 3; c++) {
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            const [r, g, b] = pixel(bx + x, by + y);
            const v = c === 0 ? 0.299 * r + 0.587 * g + 0.114 * b
              : c === 1 ? -0.168736 * r - 0.331264 * g + 0.5 * b + 128 : 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
            block[y * 8 + x] = v - 128;
          }
        }
        for (let v = 0; v < 8; v++) {
          for (let u = 0; u < 8; u++) {
            let sum = 0;
            for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) sum += block[y * 8 + x] * cosTable[u][x] * cosTable[v][y];
            const cu = u ? 1 : Math.SQRT1_2, cv = v ? 1 : Math.SQRT1_2;
            coef[v * 8 + u] = Math.round((0.25 * cu * cv * sum) / Q);
          }
        }
        const diff = coef[0] - prevDc[c]; prevDc[c] = coef[0];
        const dcSize = magnitude(diff);
        putSymbol(dcCodes, dcSize); if (dcSize) put(bits(diff, dcSize), dcSize);
        let run = 0;
        for (let i = 1; i < 64; i++) {
          const v = coef[ZIGZAG[i]];
          if (!v) { run++; continue; }
          while (run > 15) { putSymbol(acCodes, 0xf0); run -= 16; }
          const size = magnitude(v);
          putSymbol(acCodes, (run << 4) | size); put(bits(v, size), size); run = 0;
        }
        if (run) putSymbol(acCodes, 0x00);
      }
    }
  }
  if (nbits) put(0x7f, 8 - nbits); // pad with ones
  const seg = (marker, body) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
  return new Uint8Array(Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, Q)])),
    seg(0xc0, Buffer.concat([Buffer.from([8]), u16(h), u16(w), Buffer.from([3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0])])),
    seg(0xc4, Buffer.concat([Buffer.from([0x00]), Buffer.from(DC_TABLE[0]), Buffer.from(DC_TABLE[1])])),
    seg(0xc4, Buffer.concat([Buffer.from([0x10]), Buffer.from(AC_TABLE[0]), Buffer.from(AC_TABLE[1])])),
    seg(0xda, Buffer.from([3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0])),
    Buffer.from(bytes), Buffer.from([0xff, 0xd9]),
  ]));
}

/** An ICC version 2 matrix/TRC display profile with the given colorants (XYZ, D50) and gamma. */
function iccProfile(description, [r, g, b], gamma, parametric = false) {
  const s15 = (v) => { const x = Buffer.alloc(4); x.writeInt32BE(Math.round(v * 65536)); return x; };
  const xyz = (v) => Buffer.concat([Buffer.from('XYZ \0\0\0\0'), ...v.map(s15)]);
  const text = (str) => Buffer.concat([Buffer.from('text\0\0\0\0'), Buffer.from(str + '\0')]);
  const desc = Buffer.concat([Buffer.from('desc\0\0\0\0'), u32(description.length + 1), Buffer.from(description + '\0'),
    Buffer.alloc(8 + 3 + 67)]);
  const gammaFixed = Buffer.alloc(2); gammaFixed.writeUInt16BE(Math.round(gamma * 256));
  // A parametric curve (ICC type 'para', function 3, version 4 only) is the official sRGB curve: gamma 2.4 with a linear segment.
  const para = Buffer.concat([Buffer.from('para\0\0\0\0'), u16(3), Buffer.alloc(2),
    ...[2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].map(s15)]);
  const curve = parametric ? para
    : Buffer.concat([Buffer.from('curv\0\0\0\0'), u32(1), gammaFixed, Buffer.alloc(2)]);
  const tags = [['desc', desc], ['cprt', text('No copyright, generated test profile')], ['wtpt', xyz([0.9642, 1, 0.8249])],
    ['rXYZ', xyz(r)], ['gXYZ', xyz(g)], ['bXYZ', xyz(b)], ['rTRC', curve], ['gTRC', curve], ['bTRC', curve]];
  const pad = (buf) => Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4)]);
  let offset = 128 + 4 + 12 * tags.length;
  const table = [u32(tags.length)], data = [];
  for (const [sig, body] of tags) {
    table.push(Buffer.from(sig), u32(offset), u32(body.length));
    const padded = pad(body); data.push(padded); offset += padded.length;
  }
  const header = Buffer.alloc(128);
  header.writeUInt32BE(offset, 0); header.writeUInt32BE(parametric ? 0x04200000 : 0x02400000, 8);
  header.write('mntr', 12); header.write('RGB ', 16); header.write('XYZ ', 20);
  header.writeUInt16BE(2026, 24); header.writeUInt16BE(12, 26); header.writeUInt16BE(11, 28);
  header.write('acsp', 36);
  s15(0.9642).copy(header, 68); s15(1).copy(header, 72); s15(0.8249).copy(header, 76);
  return Buffer.concat([header, ...table, ...data]);
}
const SRGB_PROFILE = () => iccProfile('Generated sRGB-like profile',
  [[0.43607, 0.22249, 0.01392], [0.38515, 0.71687, 0.09708], [0.14307, 0.06061, 0.71410]], 2.2);
const SRGB_CURVE_PROFILE = () => iccProfile('Generated sRGB profile with the official curve',
  [[0.43607, 0.22249, 0.01392], [0.38515, 0.71687, 0.09708], [0.14307, 0.06061, 0.71410]], 2.2, true);
const WIDE_PROFILE = () => iccProfile('Generated Adobe RGB (1998) test profile',
  [[0.60974, 0.31111, 0.01947], [0.20528, 0.62567, 0.06087], [0.14919, 0.06322, 0.74457]], 2.2);
const P3_PROFILE = () => iccProfile('Generated Display P3 test profile',
  [[0.51512, 0.24120, -0.00105], [0.29198, 0.69225, 0.04189], [0.15710, 0.06657, 0.78407]], 2.2);

// JBIG2: one immediate generic region (template 0), coded with the arithmetic coder of ITU-T T.88 annex E.
const QE = [
  [0x5601, 1, 1, 1], [0x3401, 2, 6, 0], [0x1801, 3, 9, 0], [0x0ac1, 4, 12, 0], [0x0521, 5, 29, 0], [0x0221, 38, 33, 0],
  [0x5601, 7, 6, 1], [0x5401, 8, 14, 0], [0x4801, 9, 14, 0], [0x3801, 10, 14, 0], [0x3001, 11, 17, 0], [0x2401, 12, 18, 0],
  [0x1c01, 13, 20, 0], [0x1601, 29, 21, 0], [0x5601, 15, 14, 1], [0x5401, 16, 14, 0], [0x5101, 17, 15, 0], [0x4801, 18, 16, 0],
  [0x3801, 19, 17, 0], [0x3401, 20, 18, 0], [0x3001, 21, 19, 0], [0x2801, 22, 19, 0], [0x2401, 23, 20, 0], [0x2201, 24, 21, 0],
  [0x1c01, 25, 22, 0], [0x1801, 26, 23, 0], [0x1601, 27, 24, 0], [0x1401, 28, 25, 0], [0x1201, 29, 26, 0], [0x1101, 30, 27, 0],
  [0x0ac1, 31, 28, 0], [0x09c1, 32, 29, 0], [0x08a1, 33, 30, 0], [0x0521, 34, 31, 0], [0x0441, 35, 32, 0], [0x02a1, 36, 33, 0],
  [0x0221, 37, 34, 0], [0x0141, 38, 35, 0], [0x0111, 39, 36, 0], [0x0085, 40, 37, 0], [0x0049, 41, 38, 0], [0x0025, 42, 39, 0],
  [0x0015, 43, 40, 0], [0x0009, 44, 41, 0], [0x0005, 45, 42, 0], [0x0001, 45, 43, 0], [0x5601, 46, 46, 0],
];
class MqEncoder {
  A = 0x8000; C = 0; CT = 12; B = 0; started = false; out = [];
  state = new Uint8Array(65536); mps = new Uint8Array(65536);
  push() { if (this.started) this.out.push(this.B); this.started = true; }
  byteOut() {
    if (this.B === 0xff) { this.push(); this.B = Math.floor(this.C / 2 ** 20) & 0xff; this.C %= 2 ** 20; this.CT = 7; }
    else if (this.C < 0x8000000) { this.push(); this.B = Math.floor(this.C / 2 ** 19) & 0xff; this.C %= 2 ** 19; this.CT = 8; }
    else {
      this.B++;
      if (this.B === 0xff) { this.C %= 0x8000000; this.push(); this.B = Math.floor(this.C / 2 ** 20) & 0xff; this.C %= 2 ** 20; this.CT = 7; }
      else { this.push(); this.B = Math.floor(this.C / 2 ** 19) & 0xff; this.C %= 2 ** 19; this.CT = 8; }
    }
  }
  renorm() { do { this.A *= 2; this.C *= 2; if (--this.CT === 0) this.byteOut(); } while ((this.A & 0x8000) === 0); }
  encode(cx, d) {
    const [qe, nmps, nlps, sw] = QE[this.state[cx]];
    this.A -= qe;
    if (d === this.mps[cx]) {
      if ((this.A & 0x8000) === 0) { if (this.A < qe) this.A = qe; else this.C += qe; this.state[cx] = nmps; this.renorm(); }
      else this.C += qe;
    } else {
      if (this.A < qe) this.C += qe; else this.A = qe;
      if (sw) this.mps[cx] = 1 - this.mps[cx];
      this.state[cx] = nlps; this.renorm();
    }
  }
  flush() {
    const t = this.C + this.A; this.C = this.C - (this.C % 0x10000) + 0xffff; if (this.C >= t) this.C -= 0x8000;
    this.C *= 2 ** this.CT; this.byteOut(); this.C *= 2 ** this.CT; this.byteOut();
    if (this.B !== 0xff) { this.push(); this.B = 0xff; }
    this.push(); this.B = 0xac; this.push();
    return Buffer.from(this.out);
  }
}
/** An embedded JBIG2 stream (page information and one generic region), 1 = black. */
function encodeJbig2(w, h, black) {
  const get = (x, y) => (x < 0 || y < 0 || x >= w ? 0 : black(x, y));
  const around = [[-1, -2], [0, -2], [1, -2], [-2, -1], [-1, -1], [0, -1], [1, -1], [2, -1], [-4, 0], [-3, 0], [-2, 0], [-1, 0],
    [3, -1], [-3, -1], [2, -2], [-2, -2]];
  const mq = new MqEncoder();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let cx = 0;
      for (const [dx, dy] of around) cx = (cx << 1) | get(x + dx, y + dy);
      mq.encode(cx, black(x, y));
    }
  }
  const segment = (num, type, body) => Buffer.concat([u32(num), Buffer.from([type, 0, 1]), u32(body.length), body]);
  const pageInfo = Buffer.concat([u32(w), u32(h), u32(0), u32(0), Buffer.from([0, 0, 0])]);
  const region = Buffer.concat([u32(w), u32(h), u32(0), u32(0), Buffer.from([0, 0]),
    Buffer.from([3, 0xff, 0xfd, 0xff, 2, 0xfe, 0xfe, 0xfe]), mq.flush()]);
  return Buffer.concat([segment(0, 48, pageInfo), segment(1, 38, region)]);
}

/** CCITT group 4 for a page of white rows, with a black bar of 64 pixels at column 832 on the rows that
 *  `bar(row)` selects. Only the codes that needs are used (width 1728). */
function encodeCcittG4(rows, bar) {
  const bits = [];
  const put = (s) => { for (const c of s) bits.push(c === '1' ? 1 : 0); };
  let previous = false;
  for (let r = 0; r < rows; r++) {
    const now = bar(r);
    if (now && !previous) put('001' + '011010010' + '00110101' + '0000001111' + '0000110111' + '1'); // horizontal: 832 white, 64 black
    else if (now) put('111');
    else if (previous) put('0001' + '1'); // pass over the bar, then to the end of the row
    else put('1');
    previous = now;
  }
  put('000000000001000000000001'); // end of facsimile block
  while (bits.length % 8) bits.push(0);
  const out = Buffer.alloc(bits.length / 8);
  bits.forEach((bit, i) => { if (bit) out[i >> 3] |= 0x80 >> (i & 7); });
  return out;
}

/** A JPEG 2000 codestream whose code blocks are all empty: it decodes to a uniform mid-grey. Real decoders (and
 *  pdf.js) take the same path as for any picture: the decoder is loaded, then the packets are read. */
function encodeJpx(w, h, components) {
  const segment = (marker, body) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
  const siz = Buffer.concat([u16(0), u32(w), u32(h), u32(0), u32(0), u32(w), u32(h), u32(0), u32(0), u16(components),
    ...Array.from({ length: components }, () => Buffer.from([7, 1, 1]))]);
  const cod = Buffer.from([0, 0, 0, 1, 0, 0, 4, 4, 0, 1]); // LRCP, one layer, no transform, no levels, 64x64 blocks, 5-3
  const qcd = Buffer.from([0x40, 0x40]);
  const packets = Buffer.alloc(components); // one empty packet per component
  const tile = Buffer.concat([Buffer.from([0xff, 0x93]), packets]);
  const sot = Buffer.concat([u16(0), u32(12 + tile.length), Buffer.from([0, 1])]);
  return Buffer.concat([Buffer.from([0xff, 0x4f]), segment(0x51, siz), segment(0x52, cod), segment(0x5c, qcd),
    segment(0x90, sot), tile, Buffer.from([0xff, 0xd9])]);
}

/** JPEG 2000 with OpenJPEG when it is installed (components: 1 = grey, 3 = RGB), else the empty stream above. */
function makeJpx(w, h, components, pixel) {
  const exe = tool('opj_compress');
  if (!exe) return { bytes: encodeJpx(w, h, components), real: false };
  const dir = mkdtempSync(path.join(tmpdir(), 'inkvero-jpx-'));
  try {
    const raw = Buffer.alloc(w * h * components);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(pixel(x, y).slice(0, components), (y * w + x) * components);
    const input = path.join(dir, components === 1 ? 'in.pgm' : 'in.ppm');
    writeFileSync(input, Buffer.concat([Buffer.from(`${components === 1 ? 'P5' : 'P6'}\n${w} ${h}\n255\n`), raw]));
    execFileSync(exe, ['-i', input, '-o', path.join(dir, 'out.jp2'), '-r', '8'], { stdio: 'ignore' });
    return { bytes: new Uint8Array(readFileSync(path.join(dir, 'out.jp2'))), real: true };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const jpxUsed = new Set();

// ---- helpers for pages --------------------------------------------------------------------------------------------
const PAGE = [420, 300], A4 = [595.28, 841.89];
const photo = (x, y) => [Math.round((x * 255) / 320) % 256, Math.round((y * 255) / 200) % 256,
  Math.round(128 + 100 * Math.sin(x / 13) * Math.cos(y / 17)), 255];

async function newDocument(title) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  doc.setTitle(title);
  return doc;
}
async function titledPage(doc, title) {
  const page = doc.addPage(PAGE);
  page.drawText(title, { x: 12, y: PAGE[1] - 22, size: 11, font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  return page;
}
function addResource(page, kind, name, ref) {
  const resources = page.node.Resources();
  let dict = resources.lookup(PDFName.of(kind));
  if (!dict) { dict = page.doc.context.obj({}); resources.set(PDFName.of(kind), dict); }
  dict.set(PDFName.of(name), ref);
}
function addContent(page, operators) {
  page.node.addContentStream(page.doc.context.register(page.doc.context.flateStream(operators)));
}
function imageXObject(doc, dict, bytes) {
  return doc.context.register(doc.context.stream(bytes, { Type: 'XObject', Subtype: 'Image', ...dict }));
}
const flate = (b) => zlib.deflateSync(b);

// ---- the documents ----------------------------------------------------------------------------------------------
const fonts = path.join(root, 'packages/pdf-editor/fonts');
const readFont = (name) => readFileSync(path.join(fonts, name));

async function truetype() {
  const doc = await newDocument('TrueType fonts');
  const page = await titledPage(doc, HOST_KINDS.truetype);
  const sans = await doc.embedFont(readFont('LiberationSans-Regular.ttf'), { subset: true });
  const serif = await doc.embedFont(readFont('LiberationSerif-Bold.ttf'), { subset: true });
  page.drawText('Liberation Sans: the quick brown fox jumps 0123456789', { x: 12, y: 230, size: 14, font: sans });
  page.drawText('Liberation Serif Bold: pack my box with five dozen jugs', { x: 12, y: 200, size: 14, font: serif });
  page.drawText('Large 36 pt', { x: 12, y: 140, size: 36, font: sans, color: rgb(0.1, 0.3, 0.7) });
  return doc;
}
/** Source Sans 3 has CFF outlines; pdf-lib would write such a font wrongly, so the font objects are written by hand
 *  (Type 0 font, CIDFontType0, FontFile3 /OpenType, glyph ids as character codes). */
async function cff() {
  const doc = await newDocument('CFF font');
  const page = await titledPage(doc, HOST_KINDS.cff);
  const otf = readFileSync(require.resolve('source-sans/OTF/SourceSans3-Regular.otf'));
  const font = fontkit.create(otf);
  const ctx = doc.context;
  const scale = 1000 / font.unitsPerEm;
  const text = (s) => font.layout(s).glyphs.map((g) => ({ id: g.id, width: Math.round(g.advanceWidth * scale) }));
  const lines = [['OpenType CFF: Source Sans 3, embedded', 16, 230], ['The quick brown fox jumps over the lazy dog', 16, 200],
    ['Large 40 pt CFF text', 40, 140]];
  const used = new Map();
  let operators = 'BT\n';
  for (const [s, size, y] of lines) {
    const glyphs = text(s);
    glyphs.forEach((g) => used.set(g.id, g.width));
    operators += `/F1 ${size} Tf 1 0 0 1 12 ${y} Tm <${glyphs.map((g) => g.id.toString(16).padStart(4, '0')).join('')}> Tj\n`;
  }
  operators += 'ET';
  const file = ctx.register(ctx.flateStream(otf, { Subtype: 'OpenType' }));
  const bbox = [font.bbox.minX, font.bbox.minY, font.bbox.maxX, font.bbox.maxY].map((v) => Math.round(v * scale));
  const descriptor = ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'SourceSans3-Regular', Flags: 4, FontBBox: bbox,
    ItalicAngle: 0, Ascent: Math.round(font.ascent * scale), Descent: Math.round(font.descent * scale), CapHeight: 660, StemV: 80, FontFile3: file }));
  const widths = [...used].flatMap(([id, w]) => [id, [w]]);
  const cid = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'SourceSans3-Regular',
    CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 }, FontDescriptor: descriptor, DW: 1000, W: widths }));
  const type0 = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'SourceSans3-Regular', Encoding: 'Identity-H', DescendantFonts: [cid] }));
  addResource(page, 'Font', 'F1', type0);
  addContent(page, operators);
  return doc;
}
async function standard14() {
  const doc = await newDocument('Standard 14 fonts');
  const page = await titledPage(doc, HOST_KINDS.standard14);
  let y = 240;
  for (const name of ['Helvetica', 'TimesRoman', 'Courier', 'HelveticaBold', 'Symbol']) {
    const font = await doc.embedFont(StandardFonts[name]);
    page.drawText(name === 'Symbol' ? 'αβγδΩ' : `${name}: the quick brown fox`, { x: 12, y, size: 16, font });
    y -= 36;
  }
  return doc;
}
async function jpeg() {
  const doc = await newDocument('JPEG');
  const page = await titledPage(doc, HOST_KINDS.jpeg);
  page.drawImage(await doc.embedJpg(encodeJpeg(320, 200, photo)), { x: 50, y: 30, width: 320, height: 200 });
  return doc;
}
async function png() {
  const doc = await newDocument('PNG');
  const page = await titledPage(doc, HOST_KINDS.png);
  page.drawRectangle({ x: 0, y: 0, width: PAGE[0], height: 130, color: rgb(0.2, 0.7, 0.3) });
  page.drawImage(await doc.embedPng(encodePng(320, 200, false, photo)), { x: 10, y: 140, width: 192, height: 120 });
  page.drawImage(await doc.embedPng(encodePng(320, 200, true, (x, y) => {
    const d = Math.hypot(x - 160, y - 100);
    return [220, 40, 90, d < 90 ? 255 : Math.max(0, Math.round(255 - (d - 90) * 6))];
  })), { x: 210, y: 60, width: 192, height: 120 });
  return doc;
}
async function vector() {
  const doc = await newDocument('Vector');
  const page = await titledPage(doc, HOST_KINDS.vector);
  addContent(page, `q 0.1 0.4 0.8 rg 0.9 0.5 0.1 RG 4 w 1 j 1 J 30 30 m 120 250 l 210 30 l h B
0 0.6 0.4 rg 260 150 m 260 230 400 230 400 150 c 400 70 260 70 260 150 c f
0 0 0 RG 2 w [8 4] 0 d 240 40 m 400 40 l S [] 0 d
0.8 0 0.5 rg 300 160 m 380 160 l 380 240 l 300 240 l h 320 180 m 360 180 l 360 220 l 320 220 l h f* Q
q 20 200 80 60 re W n 1 0.8 0 rg 0 180 200 200 re f Q
q 0.3 w 0 0 0 RG ${Array.from({ length: 20 }, (_, i) => `${130 + i * 3} 30 m ${130 + i * 3} 90 l S`).join(' ')} Q`);
  return doc;
}
async function transparency() {
  const doc = await newDocument('Transparency');
  const page = await titledPage(doc, HOST_KINDS.transparency);
  const ctx = doc.context;
  const form = ctx.register(ctx.stream('0 0.4 1 rg 0 0 150 150 re f 1 0.2 0 rg 75 75 150 150 re f',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300], Group: { S: 'Transparency', CS: 'DeviceRGB', I: true, K: false } }));
  addResource(page, 'XObject', 'Fm0', form);
  addResource(page, 'ExtGState', 'GS0', ctx.obj({ Type: 'ExtGState', ca: 0.5, CA: 0.5, BM: 'Multiply' }));
  page.node.set(PDFName.of('Group'), ctx.obj({ S: 'Transparency', CS: 'DeviceRGB' }));
  addContent(page, 'q 0.9 0.9 0 rg 40 40 340 60 re f Q q /GS0 gs 1 0 0 1 60 20 cm /Fm0 Do Q');
  return doc;
}
async function outputIntent() {
  const doc = await newDocument('Output intent');
  const page = await titledPage(doc, HOST_KINDS.outputintent);
  const ctx = doc.context;
  const profile = ctx.register(ctx.flateStream(SRGB_PROFILE(), { N: 3, Alternate: 'DeviceRGB' }));
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([ctx.obj({ Type: 'OutputIntent', S: 'GTS_PDFA1',
    OutputConditionIdentifier: PDFString.of('sRGB'), DestOutputProfile: profile })]));
  page.drawRectangle({ x: 10, y: 200, width: 120, height: 60, color: rgb(0.9, 0.2, 0.1) });
  page.drawImage(await doc.embedJpg(encodeJpeg(320, 200, photo)), { x: 90, y: 30, width: 240, height: 150 });
  return doc;
}

async function iccBased(kind = 'iccbased', makeProfile = WIDE_PROFILE) {
  const doc = await newDocument('ICCBased');
  const page = await titledPage(doc, WASM_KINDS[kind]);
  const ctx = doc.context;
  const profile = ctx.register(ctx.flateStream(makeProfile(), { N: 3, Alternate: 'DeviceRGB' }));
  addResource(page, 'ColorSpace', 'CS0', ctx.obj([PDFName.of('ICCBased'), profile]));
  const raw = Buffer.alloc(320 * 200 * 3);
  for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) raw.set(photo(x, y).slice(0, 3), (y * 320 + x) * 3);
  addResource(page, 'XObject', 'Im0', imageXObject(doc, { Width: 320, Height: 200, BitsPerComponent: 8,
    ColorSpace: [PDFName.of('ICCBased'), profile], Filter: 'FlateDecode' }, flate(raw)));
  addContent(page, '/CS0 cs 0.9 0.1 0.1 scn 10 200 120 60 re f 0.1 0.8 0.1 scn 140 200 120 60 re f 0.1 0.2 0.95 scn 270 200 120 60 re f q 240 0 0 150 90 30 cm /Im0 Do Q');
  return doc;
}
async function deviceCmyk() {
  const doc = await newDocument('DeviceCMYK');
  const page = await titledPage(doc, WASM_KINDS.devicecmyk);
  const raw = Buffer.alloc(160 * 100 * 4);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 160; x++) raw.set([(x * 255) / 160, (y * 255) / 100, 60, 10], (y * 160 + x) * 4);
  addResource(page, 'XObject', 'Im0', imageXObject(doc, { Width: 160, Height: 100, BitsPerComponent: 8, ColorSpace: 'DeviceCMYK', Filter: 'FlateDecode' }, flate(raw)));
  addContent(page, '0 0.9 0.9 0 k 10 200 120 60 re f 1 0.3 0 0.1 k 140 200 120 60 re f 0.1 0.1 0.9 0 k 270 200 120 60 re f q 240 0 0 150 90 30 cm /Im0 Do Q');
  return doc;
}
async function jpx() {
  const doc = await newDocument('JPEG 2000');
  const page = await titledPage(doc, WASM_KINDS.jpx);
  const picture = makeJpx(320, 200, 3, photo);
  jpxUsed.add(picture.real ? 'OpenJPEG' : 'empty code blocks');
  addResource(page, 'XObject', 'Im0', imageXObject(doc, { Width: 320, Height: 200, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'JPXDecode' }, picture.bytes));
  addContent(page, 'q 320 0 0 200 50 30 cm /Im0 Do Q');
  return doc;
}
async function jbig2() {
  const doc = await newDocument('JBIG2');
  const page = await titledPage(doc, WASM_KINDS.jbig2);
  const black = (x, y) => (((x >> 4) + (y >> 4)) % 3 === 0 || (y > 60 && y < 70) || Math.hypot(x - 200, y - 100) < 40 ? 1 : 0);
  addResource(page, 'XObject', 'Im0', imageXObject(doc, { Width: 320, Height: 200, BitsPerComponent: 1, ColorSpace: 'DeviceGray', Filter: 'JBIG2Decode' }, encodeJbig2(320, 200, black)));
  addContent(page, 'q 320 0 0 200 50 30 cm /Im0 Do Q');
  return doc;
}
async function ccitt() {
  const doc = await newDocument('CCITT');
  const page = await titledPage(doc, WASM_KINDS.ccitt);
  addResource(page, 'XObject', 'Im0', imageXObject(doc, { Width: 1728, Height: 120, BitsPerComponent: 1, ColorSpace: 'DeviceGray', Filter: 'CCITTFaxDecode',
    DecodeParms: { K: -1, Columns: 1728, Rows: 120, BlackIs1: false } }, encodeCcittG4(120, (r) => r >= 30 && r < 90)));
  addContent(page, 'q 380 0 0 120 20 60 cm /Im0 Do Q');
  return doc;
}
async function type4() {
  const doc = await newDocument('Type 4 function');
  const page = await titledPage(doc, WASM_KINDS.type4);
  const ctx = doc.context;
  const fn = ctx.register(ctx.stream('{ dup 1 exch sub exch 0.5 mul 0.8 }', { FunctionType: 4, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1] }));
  addResource(page, 'Shading', 'Sh0', ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [20, 0, 400, 0], Function: fn, Extend: [true, true] }));
  addContent(page, 'q 20 30 380 230 re W n /Sh0 sh Q');
  return doc;
}

/** 100 pages: text with the word "needle" on 16 of them, a JPEG on every fifth page and a PNG with alpha on every
 *  fifth after that, scan pages (JBIG2 at 10, 40 and 70; CCITT at 25, 55 and 85; JPEG 2000 at 95), two links, a
 *  comment and three bookmarks on page 1, 50 and 100. */
async function big100() {
  const doc = await newDocument('Hundred pages');
  const ctx = doc.context;
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  const sans = await doc.embedFont(readFont('LiberationSans-Regular.ttf'), { subset: true });
  const jpg = await doc.embedJpg(encodeJpeg(320, 200, photo));
  const spot = await doc.embedPng(encodePng(320, 200, true, (x, y) => {
    const d = Math.hypot(x - 160, y - 100);
    return [220, 40, 90, d < 90 ? 255 : Math.max(0, Math.round(255 - (d - 90) * 6))];
  }));
  // the scans share their image objects
  const SW = 900, SH = 1273;
  let seed = 12345;
  const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const ink = new Uint8Array(SW * SH);
  for (let line = 0; line < 60; line++) {
    const y0 = 110 + line * 18;
    for (let x = 100; x < SW - 100;) {
      const w = 15 + Math.floor(random() * 80);
      for (let yy = 2; yy < 12; yy++) for (let xx = 0; xx < w && x + xx < SW - 100; xx++) if (random() < 0.62 || yy % 4 < 1) ink[(y0 + yy) * SW + x + xx] = 1;
      x += w + 10;
    }
  }
  const scanJpx = makeJpx(SW, SH, 1, (x, y) => [Math.max(0, Math.min(255, 215 + 30 * Math.sin(x / 70) * Math.cos(y / 90) - (ink[y * SW + x] ? 160 : 0) + ((x * 7 + y * 13) % 9)))]);
  jpxUsed.add(scanJpx.real ? 'OpenJPEG' : 'empty code blocks');
  const scans = {
    jbig2: imageXObject(doc, { Width: SW, Height: SH, BitsPerComponent: 1, ColorSpace: 'DeviceGray', Filter: 'JBIG2Decode' }, encodeJbig2(SW, SH, (x, y) => ink[y * SW + x])),
    ccitt: imageXObject(doc, { Width: 1728, Height: 2444, BitsPerComponent: 1, ColorSpace: 'DeviceGray', Filter: 'CCITTFaxDecode',
      DecodeParms: { K: -1, Columns: 1728, Rows: 2444, BlackIs1: false } }, encodeCcittG4(2444, (r) => r % 400 >= 100 && r % 400 < 140)),
    jpx: imageXObject(doc, { Width: SW, Height: SH, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'JPXDecode' }, scanJpx.bytes),
  };
  const scanAt = { 10: 'jbig2', 40: 'jbig2', 70: 'jbig2', 25: 'ccitt', 55: 'ccitt', 85: 'ccitt', 95: 'jpx' };
  const pages = [];
  for (let n = 1; n <= 100; n++) {
    const page = doc.addPage(A4);
    if (scanAt[n]) {
      addResource(page, 'XObject', 'Im0', scans[scanAt[n]]);
      addContent(page, `q ${A4[0]} 0 0 ${A4[1]} 0 0 cm /Im0 Do Q`);
      page.drawText(`Page ${n} (scan)`, { x: 20, y: 820, size: 10, font: helvetica, color: rgb(1, 0, 0) });
    } else {
      page.drawText(`Page ${n} of 100`, { x: 50, y: 790, size: 20, font: sans });
      const word = n % 7 === 0 || n === 33 || n === 50 || n === 99 ? 'needle' : 'haystack';
      for (let l = 0; l < 30; l++) page.drawText(`Line ${l + 1} on page ${n}: the quick brown fox jumps over the lazy dog, ${word} ${n * 100 + l}.`, { x: 50, y: 750 - l * 18, size: 10, font: helvetica });
      if (n % 5 === 0) page.drawImage(jpg, { x: 50, y: 120, width: 240, height: 150 });
      if (n % 5 === 1) page.drawImage(spot, { x: 320, y: 120, width: 200, height: 125 });
    }
    pages.push(page);
  }
  const uri = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 730], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.invalid/linked') } }));
  const jump = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 650, 250, 680], Border: [0, 0, 0], Dest: [pages[49].ref, PDFName.of('XYZ'), 0, 800, null] }));
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], Contents: PDFString.of('A comment on page 1'), T: PDFString.of('Tester'), Name: 'Comment', C: [1, 1, 0] }));
  pages[0].node.set(PDFName.of('Annots'), ctx.obj([uri, jump, note]));
  pages[0].drawText('web link (box at 50,700)    jump to page 50 (box at 50,650)', { x: 50, y: 630, size: 9, font: helvetica });
  const [o1, o2, o3, outline] = [ctx.nextRef(), ctx.nextRef(), ctx.nextRef(), ctx.nextRef()];
  const item = (ref, title, page, prev, next) => ctx.assign(ref, ctx.obj({ Title: PDFString.of(title), Parent: outline,
    ...(prev ? { Prev: prev } : {}), ...(next ? { Next: next } : {}), Dest: [pages[page].ref, PDFName.of('Fit')] }));
  item(o1, 'Start', 0, null, o2); item(o2, 'Middle', 49, o1, o3); item(o3, 'End', 99, o2, null);
  ctx.assign(outline, ctx.obj({ Type: 'Outlines', First: o1, Last: o3, Count: 3 }));
  doc.catalog.set(PDFName.of('Outlines'), outline);
  return doc;
}

/** A one-page document encrypted with the standard security handler, revision 2 (RC4, 40 bit): user password
 *  `userpw`, owner password `ownerpw`. Written by hand: pdf-lib does not encrypt. */
function encrypted() {
  const rc4 = (key, data) => {
    const S = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0, j = 0; i < 256; i++) { j = (j + S[i] + key[i % key.length]) & 255; [S[i], S[j]] = [S[j], S[i]]; }
    const out = Buffer.alloc(data.length);
    for (let k = 0, i = 0, j = 0; k < data.length; k++) {
      i = (i + 1) & 255; j = (j + S[i]) & 255; [S[i], S[j]] = [S[j], S[i]];
      out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
    }
    return out;
  };
  const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts)).digest();
  const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
  const pad = (pw) => Buffer.concat([Buffer.from(pw, 'latin1'), padding]).subarray(0, 32);
  const id = md5(Buffer.from('inkvero csp check'));
  const O = rc4(md5(pad('ownerpw')).subarray(0, 5), pad('userpw'));
  const P = Buffer.alloc(4); P.writeInt32LE(-4);
  const key = md5(pad('userpw'), O, P, id).subarray(0, 5);
  const U = rc4(key, padding);
  const objectKey = (n) => md5(key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])).subarray(0, 10);
  const hex = (b) => `<${b.toString('hex')}>`;
  const content = rc4(objectKey(4), Buffer.from('BT /F1 13 Tf 20 150 Td (Encrypted: the password is needed to read this page) Tj ET'));
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream')]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O ${hex(O)} /U ${hex(U)} >>`,
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [];
  let size = parts[0].length;
  objects.forEach((o, i) => {
    offsets.push(size);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(o) ? o : Buffer.from(o), Buffer.from('\nendobj\n')]);
    parts.push(chunk); size += chunk.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 6 0 R /ID [${hex(id)} ${hex(id)}] >>\nstartxref\n${size}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const BUILDERS = {
  truetype, cff, standard14, jpeg, png, vector, transparency, outputintent: outputIntent,
  iccsrgb: () => iccBased('iccsrgb', SRGB_PROFILE), iccsrgbcurve: () => iccBased('iccsrgbcurve', SRGB_CURVE_PROFILE), iccbased: () => iccBased('iccbased', WIDE_PROFILE),
  iccp3: () => iccBased('iccp3', P3_PROFILE), devicecmyk: deviceCmyk, jpx, jbig2, ccitt, type4, big100, encrypted,
};

/** Writes every document into `dir` as <name>.pdf and returns { host: [names], wasm: [names], other: [names] }. */
export async function writeTestDocuments(dir, only) {
  mkdirSync(dir, { recursive: true });
  for (const [name, build] of Object.entries(BUILDERS)) {
    if (only && !only.includes(name)) continue;
    const doc = await build();
    writeFileSync(path.join(dir, `${name}.pdf`), Buffer.isBuffer(doc) ? doc : await doc.save({ useObjectStreams: false }));
  }
  return { host: Object.keys(HOST_KINDS), wasm: Object.keys(WASM_KINDS), other: ['big100', 'encrypted'], jpx: [...jpxUsed].join(' and ') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error('Usage: node scripts/csp-test-documents.mjs <folder>'); process.exit(1); }
  const t0 = Date.now();
  const kinds = await writeTestDocuments(dir);
  console.log(`wrote ${[kinds.host, kinds.wasm, kinds.other].flat().length} documents to ${dir} in ${((Date.now() - t0) / 1000).toFixed(1)} s; JPEG 2000 pictures: ${kinds.jpx}`);
}
