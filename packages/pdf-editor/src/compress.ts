// Smaller files: "Download reduced size…".
//
//   compressPdf(bytes, opts) -> { bytes, report }
//
// Runs on the output of buildPdf() (a finished file), never on the working document.
//  1. Images. Every image XObject painted from page content (also inside form XObjects, at any depth) gets the
//     largest size it is drawn at, measured with the content walker of redact.ts, hence its pixels per inch.
//     Above the preset's target by more than OVERSAMPLE it is downsampled (area average) to the target and
//     re-encoded: photos to JPEG (`encodeJpeg`, browser canvas by default), line art / screenshots stay Flate.
//     A soft mask is downsampled with its image and stays lossless. Left alone: images also painted from
//     somewhere we cannot measure (annotation appearances, patterns, soft-mask groups, Type 3 glyphs), stencil
//     masks, 1-bit images, colour-key /Mask, indexed images with few colours, tiny images, filters we cannot
//     decode, and every result that is not at least MIN_GAIN smaller than what it replaces.
//  2. Structure: page /Thumb and /PieceInfo go, byte-identical streams are merged, uncompressed streams get
//     Flate, unreachable objects are dropped, and the file is saved with object streams. Metadata, bookmarks,
//     forms, annotations, structure tags and fonts are kept as they are.
//  3. A result that is not smaller than the input is not used: the input comes back, `report.unchanged` set.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from 'pdf-lib';
import type { PDFContext, PDFObject } from 'pdf-lib';
import { mul } from './geom';
import type { Mat } from './geom';
import { pageContent } from './pdftext';
import { browserJpeg, compsOf, dropUnreachable, readSamples, walk } from './redact';
import type { JpegDecoder } from './redact';

// ---- public contract ------------------------------------------------------------------------------------
export type Preset = 'screen' | 'balanced' | 'print';
export const PRESETS: Record<Preset, { ppi: number; quality: number; label: string; about: string }> = {
  screen: { ppi: 96, quality: 0.6, label: 'Screen', about: 'Smallest file. Images at 96 ppi: fine on screen, soft when printed.' },
  balanced: { ppi: 150, quality: 0.75, label: 'Balanced', about: 'Images at 150 ppi: sharp on screen, good enough for office printing.' },
  print: { ppi: 220, quality: 0.85, label: 'Print', about: 'Images at 220 ppi, high JPEG quality: for printing, smaller savings.' },
};
export const DEFAULT_PRESET: Preset = 'balanced';
/** Encode RGBA pixels (alpha ignored) as a JPEG of the given quality (0..1); null: cannot. */
export type JpegEncoder = (img: { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray }, quality: number) => Promise<Uint8Array | null>;
export interface CompressOptions {
  preset?: Preset;
  decodeJpeg?: JpegDecoder;
  encodeJpeg?: JpegEncoder;
}
export interface CompressReport {
  before: number;
  after: number;
  /** The result was not smaller, so the input was returned. */
  unchanged: boolean;
  images: {
    considered: number;
    downsampled: number;
    /** Lossless images re-stored as JPEG (counted in `downsampled` too). */
    converted: number;
    left: number;
    /** Why images were left as they are: reason -> count. */
    reasons: Record<string, number>;
  };
  duplicates: number;
  compressedStreams: number;
}

const OVERSAMPLE = 1.5; // downsample only above target x this
const MIN_GAIN = 0.9;   // keep a re-encoded stream only below old size x this
const MIN_SIDE = 64;    // smaller images are left alone
const MAX_FORM_DEPTH = 12;

const N = (k: string) => PDFName.of(k);
const nameOf = (o: unknown) => (o instanceof PDFName ? o.decodeText() : undefined);
const numOf = (o: unknown, d: number) => (o instanceof PDFNumber ? o.asNumber() : d);

// ---- where images are drawn ---------------------------------------------------------------------------------
interface Use { w: number; h: number } // largest drawn size along the image's x and y axes, in points
interface Uses { sizes: Map<string, Use>; refs: Map<string, PDFRef>; walked: Set<PDFDict> }

function streamData(s: PDFStream): Uint8Array {
  return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
}

/** Walk every page's content and the form XObjects it paints; record each image's largest drawn size. */
function measure(lib: PDFDocument): Uses {
  const out: Uses = { sizes: new Map(), refs: new Map(), walked: new Set() };
  const visit = (content: Uint8Array, ctm: Mat, res: PDFDict | undefined, chain: string[]) => {
    const w = walk(content, ctm, res);
    const xo = res?.lookupMaybe(N('XObject'), PDFDict);
    if (!xo) return;
    out.walked.add(xo);
    for (const im of w.images) {
      const ref = xo.get(N(im.name));
      if (!(ref instanceof PDFRef)) continue;
      const m = im.ctm;
      const u = { w: Math.hypot(m[0], m[1]), h: Math.hypot(m[2], m[3]) };
      const was = out.sizes.get(ref.tag);
      out.sizes.set(ref.tag, was ? { w: Math.max(was.w, u.w), h: Math.max(was.h, u.h) } : u);
      out.refs.set(ref.tag, ref);
    }
    for (const f of w.forms) {
      const ref = xo.get(N(f.name));
      const s = xo.lookup(N(f.name));
      const tag = ref instanceof PDFRef ? ref.tag : '';
      if (!(s instanceof PDFStream) || chain.length >= MAX_FORM_DEPTH || (tag && chain.includes(tag))) continue;
      let data: Uint8Array;
      try { data = streamData(s); } catch { continue; }
      const mx = s.dict.lookupMaybe(N('Matrix'), PDFArray);
      const fm: Mat = mx && mx.size() === 6 ? (mx.asArray().map((v) => numOf(v, 0)) as Mat) : [1, 0, 0, 1, 0, 0];
      visit(data, mul(fm, f.ctm), s.dict.lookupMaybe(N('Resources'), PDFDict) ?? res, [...chain, tag]);
    }
  };
  for (let i = 0; i < lib.getPageCount(); i++) {
    let content: Uint8Array;
    try { content = pageContent(lib, i); } catch { continue; }
    visit(content, [1, 0, 0, 1, 0, 0], lib.getPage(i).node.Resources(), []);
  }
  return out;
}

/** Every dict (stream dicts included) that holds a reference, by the referenced object's tag (null: an array or
 *  the trailer, i.e. somewhere that is not a resource dict). */
function holders(ctx: PDFContext): Map<string, (PDFDict | null)[]> {
  const out = new Map<string, (PDFDict | null)[]>();
  const add = (tag: string, d: PDFDict | null) => { const l = out.get(tag) ?? []; l.push(d); out.set(tag, l); };
  const seen = new Set<unknown>();
  const scan = (o: unknown) => {
    if (o instanceof PDFStream) { scan(o.dict); return; }
    if (seen.has(o)) return;
    if (o instanceof PDFDict) {
      seen.add(o);
      for (const [, v] of o.entries()) {
        if (v instanceof PDFRef) add(v.tag, o);
        else scan(v);
      }
    } else if (o instanceof PDFArray) {
      seen.add(o);
      for (const v of o.asArray()) {
        // a reference inside an array: the array has no dict to name, so it counts as an unknown holder
        if (v instanceof PDFRef) add(v.tag, null);
        else scan(v);
      }
    }
  };
  for (const [, o] of ctx.enumerateIndirectObjects()) scan(o);
  for (const v of [ctx.trailerInfo.Root, ctx.trailerInfo.Info]) if (v instanceof PDFRef) add(v.tag, null);
  return out;
}

// ---- pixels -------------------------------------------------------------------------------------------------
interface Px { W: number; H: number; c: number; data: Uint8Array } // 8 bits per component

/** Samples of any depth to 8 bits per component (values scaled to 0..255 unless `raw`, used for indices). */
function to8(data: Uint8Array, W: number, H: number, c: number, bpc: number, raw = false): Uint8Array {
  if (bpc === 8) return data;
  const out = new Uint8Array(W * H * c);
  if (bpc === 16) { for (let i = 0; i < out.length; i++) out[i] = data[i * 2]; return out; }
  const rowBits = Math.ceil((W * c * bpc) / 8) * 8, max = (1 << bpc) - 1;
  for (let y = 0, o = 0; y < H; y++) {
    for (let i = 0; i < W * c; i++) {
      const bit = y * rowBits + i * bpc;
      const v = (data[bit >> 3] >> (8 - bpc - (bit & 7))) & max;
      out[o++] = raw ? v : Math.round((v * 255) / max);
    }
  }
  return out;
}

/** Area-average downsampling. */
export function resample(p: Px, W2: number, H2: number): Px {
  const { W, H, c, data } = p;
  const out = new Uint8Array(W2 * H2 * c);
  const sx = W / W2, sy = H / H2;
  const acc = new Float64Array(c);
  for (let y = 0; y < H2; y++) {
    const y0 = y * sy, y1 = y0 + sy;
    for (let x = 0; x < W2; x++) {
      const x0 = x * sx, x1 = x0 + sx;
      acc.fill(0);
      let wsum = 0;
      for (let j = Math.floor(y0); j < Math.min(H, Math.ceil(y1)); j++) {
        const wy = Math.min(y1, j + 1) - Math.max(y0, j);
        for (let i = Math.floor(x0); i < Math.min(W, Math.ceil(x1)); i++) {
          const wgt = wy * (Math.min(x1, i + 1) - Math.max(x0, i));
          const b = (j * W + i) * c;
          for (let k = 0; k < c; k++) acc[k] += data[b + k] * wgt;
          wsum += wgt;
        }
      }
      const o = (y * W2 + x) * c;
      for (let k = 0; k < c; k++) out[o + k] = Math.round(acc[k] / wsum);
    }
  }
  return { W: W2, H: H2, c, data: out };
}

/** Cheap "is this a photo" test: many distinct colours (5 bits per channel) in a grid sample. */
export function photoLike(p: Px): boolean {
  const n = Math.min(4096, p.W * p.H);
  const step = Math.max(1, Math.sqrt((p.W * p.H) / n));
  const seen = new Set<number>();
  let count = 0;
  for (let y = 0; y < p.H; y += step) {
    for (let x = 0; x < p.W; x += step) {
      const b = (Math.floor(y) * p.W + Math.floor(x)) * p.c;
      let key = 0;
      for (let k = 0; k < p.c; k++) key = key * 32 + (p.data[b + k] >> 3);
      seen.add(key);
      count++;
    }
  }
  return seen.size > Math.max(256, count * 0.1);
}

/** Number of colour components of a baseline/progressive JPEG (from its SOF marker), 0 if not found. */
export function jpegComponents(b: Uint8Array): number {
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return b[i + 9];
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return 0;
}

/** Default JPEG encoder (browser): canvas, JPEG at the given quality. */
export const browserJpegEncode: JpegEncoder = async (img, quality) => {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const c = new OffscreenCanvas(img.width, img.height);
  const g = c.getContext('2d');
  if (!g) return null;
  const rgba = new Uint8ClampedArray(img.width * img.height * 4);
  rgba.set(img.rgba);
  g.putImageData(new ImageData(rgba, img.width, img.height), 0, 0);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
  return blob.type === 'image/jpeg' ? new Uint8Array(await blob.arrayBuffer()) : null;
};

// ---- one image ----------------------------------------------------------------------------------------------
const KEEP_OUT = ['Filter', 'DecodeParms', 'Length', 'DL', 'SMask', 'Width', 'Height', 'BitsPerComponent'];
type Outcome = { reason: string } | { stream: PDFRawStream; converted: boolean };

function filtersOf(d: PDFDict): string[] {
  const f = d.lookup(N('Filter'));
  const list = f instanceof PDFArray ? f.asArray() : f ? [f] : [];
  return list.map((x) => nameOf(x) ?? '?');
}
const isDct = (fs: string[]) => fs.some((f) => f === 'DCTDecode' || f === 'DCT');

/** RGB / gray family of a colour space that JPEG can hold as is (null: keep the image lossless). */
function jpegSpace(cs: PDFObject | undefined, ctx: PDFContext): 1 | 3 | null {
  const o = cs instanceof PDFRef ? ctx.lookup(cs) : cs;
  const nm = nameOf(o);
  if (nm === 'DeviceGray' || nm === 'G' || nm === 'CalGray') return 1;
  if (nm === 'DeviceRGB' || nm === 'RGB' || nm === 'CalRGB') return 3;
  if (o instanceof PDFArray) {
    const fam = nameOf(o.lookup(0));
    if (fam === 'CalGray') return 1;
    if (fam === 'CalRGB') return 3;
    if (fam === 'ICCBased') { const n = compsOf(o, ctx); return n === 1 || n === 3 ? n : null; }
  }
  return null;
}

async function shrinkImage(s: PDFStream, use: Use, ppi: number, quality: number, ctx: PDFContext, mask: PDFStream | undefined,
  decodeJpeg: JpegDecoder, encodeJpeg: JpegEncoder): Promise<Outcome> {
  const d = s.dict;
  if (d.lookup(N('ImageMask'))?.toString() === 'true') return { reason: 'stencil mask' };
  const W = numOf(d.lookup(N('Width')), 0), H = numOf(d.lookup(N('Height')), 0);
  const bpc = numOf(d.lookup(N('BitsPerComponent')), 0);
  if (bpc === 1) return { reason: '1-bit' };
  if (d.has(N('Mask'))) return { reason: 'colour-key or stencil mask' };
  if (W < MIN_SIDE || H < MIN_SIDE) return { reason: 'small' };
  const f = Math.max(((use.w / 72) * ppi) / W, ((use.h / 72) * ppi) / H);
  if (f * OVERSAMPLE > 1) return { reason: 'at or below the target resolution' };
  const fs = filtersOf(d);
  if (fs.some((x) => ['JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode', 'CCF'].includes(x))) return { reason: 'cannot decode' };
  let cs = d.lookup(N('ColorSpace'));
  let csObj: PDFObject | undefined = d.get(N('ColorSpace'));
  const csArr = cs instanceof PDFRef ? ctx.lookup(cs) : cs;
  let palette: { base: number; table: Uint8Array } | null = null;
  if (csArr instanceof PDFArray && ['Indexed', 'I'].includes(nameOf(csArr.lookup(0)) ?? '')) {
    const hival = numOf(csArr.lookup(2), 0);
    if (hival < 16) return { reason: 'indexed, few colours' };
    const baseObj = csArr.get(1);
    const base = jpegSpace(baseObj, ctx);
    const t = csArr.lookup(3);
    const table = t instanceof PDFStream ? streamData(t) : t && 'asBytes' in (t as object) ? (t as unknown as { asBytes(): Uint8Array }).asBytes() : null;
    if (!base || bpc !== 8 || d.has(N('Decode')) || !table || table.length < (hival + 1) * base) return { reason: 'indexed colour space' };
    palette = { base, table };
    csObj = baseObj; cs = baseObj;
  }
  let sm: Awaited<ReturnType<typeof readSamples>>;
  try { sm = await readSamples(s, ctx, decodeJpeg); } catch { return { reason: 'cannot decode' }; }
  let px: Px = { W, H, c: sm.comps, data: to8(sm.data, W, H, sm.comps, sm.bpc, !!palette) };
  if (palette) {
    const { base, table } = palette, n = W * H, out = new Uint8Array(n * base);
    for (let i = 0; i < n; i++) for (let k = 0; k < base; k++) out[i * base + k] = table[px.data[i] * base + k];
    px = { W, H, c: base, data: out };
  }
  const W2 = Math.max(1, Math.round(W * f)), H2 = Math.max(1, Math.round(H * f));
  const small = resample(px, W2, H2);
  const space = jpegSpace(cs, ctx);
  const wantJpeg = space !== null && space === small.c && !d.has(N('Decode')) && (sm.jpeg || photoLike(small));
  let out: PDFRawStream | null = null;
  let csOut = csObj;
  if (wantJpeg) {
    const rgba = new Uint8Array(W2 * H2 * 4);
    for (let i = 0; i < W2 * H2; i++) {
      for (let k = 0; k < 3; k++) rgba[i * 4 + k] = small.data[i * small.c + (small.c === 1 ? 0 : k)];
      rgba[i * 4 + 3] = 255;
    }
    const jpg = await encodeJpeg({ width: W2, height: H2, rgba }, quality).catch(() => null);
    const n = jpg ? jpegComponents(jpg) : 0;
    if (jpg && (n === small.c || (n === 3 && small.c === 1))) {
      if (n !== small.c) csOut = N('DeviceRGB'); // a gray image the encoder wrote in colour
      out = PDFRawStream.of(ctx.obj({ Filter: 'DCTDecode' }) as PDFDict, jpg);
    }
  }
  if (!out) {
    if (sm.jpeg) return { reason: 'cannot re-encode as JPEG' };
    out = ctx.flateStream(small.data);
  }
  for (const [k, v] of d.entries()) if (!KEEP_OUT.includes(k.decodeText())) out.dict.set(k, v);
  out.dict.set(N('Width'), PDFNumber.of(W2));
  out.dict.set(N('Height'), PDFNumber.of(H2));
  out.dict.set(N('BitsPerComponent'), PDFNumber.of(8));
  if (csOut) out.dict.set(N('ColorSpace'), csOut);
  let oldSize = s instanceof PDFRawStream ? s.contents.length : Infinity;
  let newSize = out.contents.length;
  if (mask) {
    let mp: Px;
    try {
      const ms = await readSamples(mask, ctx, decodeJpeg);
      if (ms.comps !== 1) return { reason: 'soft mask cannot be read' };
      mp = { W: ms.W, H: ms.H, c: 1, data: to8(ms.data, ms.W, ms.H, 1, ms.bpc) };
    } catch { return { reason: 'soft mask cannot be read' }; }
    const mW = Math.max(1, Math.min(mp.W, Math.round((mp.W * W2) / W))), mH = Math.max(1, Math.min(mp.H, Math.round((mp.H * H2) / H)));
    const m2 = resample(mp, mW, mH);
    const mo = ctx.flateStream(m2.data);
    for (const [k, v] of mask.dict.entries()) if (!KEEP_OUT.includes(k.decodeText()) && k.decodeText() !== 'Decode') mo.dict.set(k, v);
    mo.dict.set(N('Width'), PDFNumber.of(mW));
    mo.dict.set(N('Height'), PDFNumber.of(mH));
    mo.dict.set(N('BitsPerComponent'), PDFNumber.of(8));
    if (mask.dict.has(N('Decode'))) { // normalised to 0..255 above, so the /Decode still applies as is
      mo.dict.set(N('Decode'), mask.dict.get(N('Decode'))!);
    }
    oldSize += mask instanceof PDFRawStream ? mask.contents.length : Infinity;
    newSize += mo.contents.length;
    out.dict.set(N('SMask'), ctx.register(mo));
  }
  if (newSize > oldSize * MIN_GAIN) return { reason: 'would not get smaller' };
  return { stream: out, converted: !sm.jpeg && isDct(filtersOf(out.dict)) };
}

// ---- structure ----------------------------------------------------------------------------------------------
function hashBytes(b: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Point every reference to a key of `map` at its value instead. */
function remap(ctx: PDFContext, map: Map<string, PDFRef>) {
  const seen = new Set<unknown>();
  const fix = (o: unknown) => {
    if (o instanceof PDFStream) { fix(o.dict); return; }
    if (seen.has(o)) return;
    if (o instanceof PDFDict) {
      seen.add(o);
      for (const [k, v] of o.entries()) {
        if (v instanceof PDFRef) { const to = map.get(v.tag); if (to) o.set(k, to); }
        else fix(v);
      }
    } else if (o instanceof PDFArray) {
      seen.add(o);
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        if (v instanceof PDFRef) { const to = map.get(v.tag); if (to) o.set(i, to); }
        else fix(v);
      }
    }
  };
  for (const [, o] of ctx.enumerateIndirectObjects()) fix(o);
}

/** Merge byte-identical streams (same dict, same data), repeated while merges make more streams equal. */
function dedupe(ctx: PDFContext): number {
  let total = 0;
  for (let pass = 0; pass < 4; pass++) {
    const groups = new Map<string, { ref: PDFRef; s: PDFRawStream }[]>();
    const map = new Map<string, PDFRef>();
    for (const [ref, o] of ctx.enumerateIndirectObjects()) {
      if (!(o instanceof PDFRawStream)) continue;
      const type = nameOf(o.dict.lookup(N('Type')));
      if (type === 'XRef' || type === 'ObjStm') continue;
      const dict = o.dict.entries().filter(([k]) => k.decodeText() !== 'Length').map(([k, v]) => k.toString() + ' ' + v.toString()).join('\n');
      const key = hashBytes(o.contents) + ':' + o.contents.length + ':' + dict;
      const g = groups.get(key) ?? [];
      const twin = g.find((x) => sameBytes(x.s.contents, o.contents));
      if (twin) map.set(ref.tag, twin.ref);
      else { g.push({ ref, s: o }); groups.set(key, g); }
    }
    if (!map.size) break;
    remap(ctx, map);
    total += map.size;
  }
  return total;
}

/** Flate every stream stored without a filter (when that makes it smaller). */
function compressPlain(ctx: PDFContext): number {
  let n = 0;
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream) || o.dict.has(N('Filter')) || o.contents.length < 64) continue;
    const type = nameOf(o.dict.lookup(N('Type')));
    if (type === 'XRef' || type === 'ObjStm') continue;
    const z = ctx.flateStream(o.contents);
    if (z.contents.length >= o.contents.length * MIN_GAIN) continue;
    for (const [k, v] of o.dict.entries()) if (!['Length', 'DecodeParms'].includes(k.decodeText())) z.dict.set(k, v);
    ctx.assign(ref, z);
    n++;
  }
  return n;
}

// ---- driver -------------------------------------------------------------------------------------------------
export async function compressPdf(bytes: Uint8Array, opts: CompressOptions = {}): Promise<{ bytes: Uint8Array; report: CompressReport }> {
  const { ppi, quality } = PRESETS[opts.preset ?? DEFAULT_PRESET];
  const decodeJpeg = opts.decodeJpeg ?? browserJpeg, encodeJpeg = opts.encodeJpeg ?? browserJpegEncode;
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = lib.context;
  const report: CompressReport = {
    before: bytes.length, after: bytes.length, unchanged: false,
    images: { considered: 0, downsampled: 0, converted: 0, left: 0, reasons: {} }, duplicates: 0, compressedStreams: 0,
  };
  const leave = (why: string) => { report.images.left++; report.images.reasons[why] = (report.images.reasons[why] ?? 0) + 1; };

  // images
  const uses = measure(lib);
  const held = holders(ctx);
  const images: [PDFRef, PDFStream][] = [];
  const masks = new Set<string>();
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (!(o instanceof PDFStream) || nameOf(o.dict.lookup(N('Subtype'))) !== 'Image') continue;
    images.push([ref, o]);
    for (const k of ['SMask', 'Mask']) { const m = o.dict.get(N(k)); if (m instanceof PDFRef) masks.add(m.tag); }
  }
  for (const [ref, s] of images) {
    if (masks.has(ref.tag)) continue; // handled with its image
    report.images.considered++;
    const use = uses.sizes.get(ref.tag);
    const hs = held.get(ref.tag) ?? [];
    if (!use) { leave('not drawn on a page'); continue; }
    if (hs.some((h) => !h || !uses.walked.has(h))) { leave('also used where its size is unknown'); continue; }
    let mask: PDFStream | undefined;
    const mref = s.dict.get(N('SMask'));
    if (mref) {
      const m = s.dict.lookup(N('SMask'));
      if (!(mref instanceof PDFRef) || !(m instanceof PDFStream) || (held.get(mref.tag) ?? []).length !== 1) { leave('shared or unusual soft mask'); continue; }
      mask = m;
    }
    const r = await shrinkImage(s, use, ppi, quality, ctx, mask, decodeJpeg, encodeJpeg);
    if ('reason' in r) { leave(r.reason); continue; }
    ctx.assign(ref, r.stream);
    report.images.downsampled++;
    if (r.converted) report.images.converted++;
  }

  // structure
  for (let i = 0; i < lib.getPageCount(); i++) {
    const node = lib.getPage(i).node;
    node.delete(N('Thumb'));
    node.delete(N('PieceInfo'));
  }
  lib.catalog.delete(N('PieceInfo'));
  dropUnreachable(lib);
  report.compressedStreams = compressPlain(ctx);
  report.duplicates = dedupe(ctx);
  dropUnreachable(lib);
  const out = await lib.save({ useObjectStreams: true, updateFieldAppearances: false });
  if (out.length >= bytes.length) { report.unchanged = true; return { bytes, report }; }
  report.after = out.length;
  return { bytes: out, report };
}

/** One line for the user: sizes before and after and what was done. */
export function describeReport(r: CompressReport): string {
  const mb = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
  if (r.unchanged) return `This file could not be made smaller (${mb(r.before)}). It was downloaded as it is.`;
  const pct = Math.round((1 - r.after / r.before) * 100);
  const parts = [`Reduced from ${mb(r.before)} to ${mb(r.after)} (${Math.min(pct, 99)}% smaller).`];
  const { considered, downsampled } = r.images;
  if (considered) parts.push(`${downsampled} of ${considered} image${considered === 1 ? '' : 's'} downsampled.`);
  if (r.duplicates) parts.push(`${r.duplicates} duplicate object${r.duplicates === 1 ? '' : 's'} merged.`);
  return parts.join(' ');
}
