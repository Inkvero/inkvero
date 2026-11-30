// Redaction engine: really removes what lies under boxes drawn in PDF user space, then paints them black.
//
//   redactPdf(bytes, [{ pageIndex, boxes }], opts) -> { bytes, report }
//
// Per page, under every box (a convex quadrilateral in user space):
//  - text: every glyph whose box (advance x font ascent..descent, rise included) is covered by the box for at
//    least GLYPH_COVER of its area, or at its centre, is taken out of its text operator, in the page content and in every form XObject the page paints, whatever its rendering
//    mode (invisible OCR text too). Nothing else moves: the kept glyphs after a removed run are placed by an
//    absolute Tm computed from the tracked text matrix (textSplices), so the file holds no number equal to the
//    removed width (only where the next visible glyph starts, which the page shows anyway). `keepGaps`: the old
//    way, one TJ number of the removed advance. Marked-content /ActualText, /Alt and /E around removed glyphs are
//    dropped, and so are those of the structure elements that own them.
//  - images: an image XObject the box touches gets every sample whose pixel cell touches the box set to zero
//    (its /SMask and stencil /Mask too) and is re-stored with Flate. Which colour zero means does not matter:
//    the black box goes on top. Filters we cannot decode ourselves: JPEG through `decodeJpeg` (browser default),
//    anything else (JPX, JBIG2, CCITT) sends the page to the raster fallback. Inline images the box touches are
//    blanked the same way and written back as ASCIIHex; one that cannot be decoded here is removed whole.
//  - vector paths lying entirely inside one box (control points, plus stroke margin) are removed; paths only
//    partly inside stay, under the black box. Clipping paths are never touched.
//  - annotations whose /Rect touches a box: removed from /Annots and deleted, with their replies and popups; a widget is
//    unhooked from its field, and a field left without widgets is removed from the form (value included); a field
//    that keeps widgets elsewhere loses its value and their appearances (emptyField). /XFA is dropped once any
//    field is touched.
// Edited form XObjects and images are copied per page (copy-on-write); pages outside the job keep the originals.
// Then the page content is wrapped in q..Q and one opaque black polygon per box is appended.
//
// Safety net: the result is saved, read back (pdf.js + pdf-lib) and every edited page is checked: no glyph box
// touches a box, every image touching a box decodes and has only zero samples under it, no inline image or
// annotation touches a box. A page that fails, or that we could not edit with that guarantee in the first place
// (a stream pdf.js and our reader disagree on, Type 3 fonts, tiling patterns that draw text or images, a form
// painted twice needing different edits, ...), is rasterised instead: rendered by `render` (pdf.js, ~200 dpi,
// annotations off), the boxes burnt into the pixels, and the page's content replaced by that one image.
//
// Then fonts (cleanFonts): in the fonts that showed removed text, the outlines of glyphs no remaining text of the
// document uses are emptied (TrueType and CID-keyed CFF in Type0 fonts, when every use of the font can be seen;
// redactFonts.ts), and their codes leave /ToUnicode; the result is kept only if the redacted pages still pass the
// check. Other fonts are reported. With `cleanDoc`, document-level data goes too (cleanDocument).
//
// Finally every object no longer reachable from the trailer is deleted before saving: pdf-lib otherwise writes
// the replaced streams (and objects of earlier incremental revisions) back into the file.
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectParser, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream,
} from 'pdf-lib';
import type { PDFContext, PDFObject } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { apply, invert, mul } from './geom';
import type { Mat } from './geom';
import { analyzePage, tokenize } from './pdftext';
import type { Show, Unit } from './pdftext';
import { pdfjs, pdfjsTask } from './pdf';
import { getFontkit } from './fonts';
import {
  cffCharstring, cffGlyphs, emptyCff, emptyOpenTypeCff, emptyTrueType, openTypeCff, rewriteToUnicode, trueTypeClosure,
} from './redactFonts';

// ---- public contract ------------------------------------------------------------------------------------
export type Pt = [number, number];
/** A convex polygon in PDF user space (normally the 4 corners of a box). */
export type Quad = Pt[];
export interface RedactPage { pageIndex: number; boxes: Quad[] }
/** A page rendered to pixels: RGBA rows top to bottom, and the map from PDF user space to pixel coordinates. */
export interface Raster { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray; m: Mat }
export type Renderer = (pdf: PDFDocumentProxy, pageIndex: number, dpi: number) => Promise<Raster>;
/** Decode JPEG bytes to RGBA pixels (null: cannot). */
export type JpegDecoder = (bytes: Uint8Array) => Promise<{ width: number; height: number; rgba: Uint8Array | Uint8ClampedArray } | null>;
export interface RedactOptions {
  /** pdf.js handle of the same bytes (saves parsing them again); not destroyed. */
  pdf?: PDFDocumentProxy;
  render?: Renderer;
  decodeJpeg?: JpegDecoder;
  dpi?: number;
  /** Test hook: rasterise these pages (indices) without trying to edit them. */
  forceRaster?: number[];
  /** Old behaviour: each removed run becomes one TJ number of its advance (gives its width away). Default: the
   *  kept glyphs after a removed run are placed by an absolute Tm. */
  keepGaps?: boolean;
  /** Also remove document-level data: properties, XMP, attachments, JavaScript, thumbnails (cleanDocument). */
  cleanDoc?: boolean;
  /** Leave font programs alone (only report what they still hold). */
  keepFonts?: boolean;
}
export interface RedactPageReport {
  pageIndex: number; boxes: number;
  glyphs: number; images: number; inlineImages: number; paths: number; annots: number;
  fields: string[];        // full names of the form fields removed
  /** Set when the page was rasterised: why. */
  raster?: string;
}
export interface RedactReport {
  boxes: number; pages: RedactPageReport[]; fields: string[];
  /** Fields that lost their value (and appearances) because one of their widgets was under a box; the field and its
   *  other widgets stay, empty. */
  emptied: string[];
  /** The text of every removed run of glyphs (in memory only: to warn about bookmark titles, field values and
   *  comments that repeat it). Empty for rasterised pages. */
  removedText: string[];
  /** What cleanDocument removed (with `cleanDoc`). */
  cleaned: string[];
  /** Fonts that showed removed text: how many of their glyphs only removed text used, and whether those glyphs'
   *  outlines were emptied (cleanFonts). `letters` counts codes when they were not. */
  fonts: FontReport[];
}
export interface FontReport { name: string; letters: number; emptied: boolean }

const DPI = 200;
const MAX_PIXELS = 40e6;

// ---- geometry -----------------------------------------------------------------------------------------------
const EPS = 1e-9;
const project = (poly: Pt[], ax: number, ay: number): [number, number] => {
  let lo = Infinity, hi = -Infinity;
  for (const [x, y] of poly) { const v = x * ax + y * ay; if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi];
};
/** Convex polygons a and b overlap or touch (separating axis test; degenerate polygons work too). */
export function touches(a: Pt[], b: Pt[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
      const ax = y0 - y1, ay = x1 - x0;
      if (Math.abs(ax) + Math.abs(ay) < EPS) continue;
      const [alo, ahi] = project(a, ax, ay), [blo, bhi] = project(b, ax, ay);
      const tol = EPS * (Math.abs(ax) + Math.abs(ay));
      if (ahi < blo - tol || bhi < alo - tol) return false;
    }
  }
  // all edges degenerate (points): fall back to bounding boxes
  const bb = (p: Pt[]) => [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))];
  const A = bb(a), B = bb(b);
  return A[0] <= B[2] + EPS && B[0] <= A[2] + EPS && A[1] <= B[3] + EPS && B[1] <= A[3] + EPS;
}
/** Part of a polygon inside convex polygon `clip` (Sutherland-Hodgman). */
function clipConvex(p: Pt[], clip: Pt[]): Pt[] {
  const sgn = area2(clip) >= 0 ? 1 : -1;
  let out = p;
  for (let i = 0; i < clip.length && out.length; i++) {
    const [x0, y0] = clip[i], [x1, y1] = clip[(i + 1) % clip.length];
    if (Math.hypot(x1 - x0, y1 - y0) < EPS) continue;
    const side = (q: Pt) => sgn * ((x1 - x0) * (q[1] - y0) - (y1 - y0) * (q[0] - x0));
    const inp = out;
    out = [];
    for (let k = 0; k < inp.length; k++) {
      const a = inp[k], b = inp[(k + 1) % inp.length], sa = side(a), sb = side(b);
      if (sa >= 0) out.push(a);
      if ((sa >= 0) !== (sb >= 0)) { const t = sa / (sa - sb); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
    }
  }
  return out;
}
/** Share of a glyph box a redaction box must cover for the glyph to be removed (or it covers the box's centre).
 *  "Touches" is not usable: a hand-drawn box always grazes the lines above and below. */
export const GLYPH_COVER = 0.25;
/** The glyph with box `g` (convex quad) goes under redaction box `b`: `b` covers GLYPH_COVER of its area, or its centre. */
export function glyphHit(g: Pt[], b: Pt[]): boolean {
  const cx = g.reduce((a, p) => a + p[0], 0) / g.length, cy = g.reduce((a, p) => a + p[1], 0) / g.length;
  if (insideBy(b, cx, cy, 0)) return true;
  const A = Math.abs(area2(g));
  if (A < EPS) return false; // a degenerate (zero-width) glyph box: its centre decides
  return Math.abs(area2(clipConvex(g, b))) >= GLYPH_COVER * A;
}
const area2 = (p: Pt[]) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s; };
/** Point inside convex polygon `p`, at least `margin` away from every edge. */
function insideBy(p: Pt[], x: number, y: number, margin: number): boolean {
  const sgn = area2(p) >= 0 ? 1 : -1;
  for (let i = 0; i < p.length; i++) {
    const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length];
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < EPS) continue;
    const d = (sgn * ((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0))) / len;
    if (d < margin) return false;
  }
  return true;
}
const mapPoly = (m: Mat, p: Pt[]): Pt[] => p.map(([x, y]) => apply(m, x, y));
const unitSquare: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
const det = (m: Mat) => m[0] * m[3] - m[1] * m[2];

/** Clip a convex polygon to the horizontal strip y0 <= y <= y1. */
function clipStrip(p: Pt[], y0: number, y1: number): Pt[] {
  const half = (q: Pt[], keep: (y: number) => boolean, at: number): Pt[] => {
    const out: Pt[] = [];
    for (let i = 0; i < q.length; i++) {
      const a = q[i], b = q[(i + 1) % q.length];
      const ka = keep(a[1]), kb = keep(b[1]);
      if (ka) out.push(a);
      if (ka !== kb && Math.abs(b[1] - a[1]) > EPS) {
        const t = (at - a[1]) / (b[1] - a[1]);
        out.push([a[0] + t * (b[0] - a[0]), at]);
      }
    }
    return out;
  };
  return half(half(p, (y) => y >= y0, y0), (y) => y <= y1, y1);
}

/** Pixel runs of a W x H image drawn by `C` (unit square -> user space) whose cells touch any box:
 *  per row, [x0, x1) pairs (rows without any are absent). Null when nothing is touched. */
const TOL = 1e-6;
export function coverage(C: Mat, W: number, H: number, boxes: Quad[]): Map<number, number[]> | null {
  if (Math.abs(det(C)) < 1e-12 || W < 1 || H < 1) return null;
  const P = mul(invert(C), [W, 0, 0, -H, 0, H]); // user -> pixel
  const runs = new Map<number, number[]>();
  for (const box of boxes) {
    const q = mapPoly(P, box);
    // a cell counts when it overlaps the box by more than TOL pixel (cells that only touch an edge do not)
    const ys = q.map((v) => v[1]);
    const r0 = Math.max(0, Math.floor(Math.min(...ys) + TOL)), r1 = Math.min(H, Math.ceil(Math.max(...ys) - TOL)) - 1;
    for (let j = r0; j <= r1; j++) {
      const s = clipStrip(q, j, j + 1);
      if (!s.length) continue;
      const xs = s.map((v) => v[0]);
      const lo = Math.max(0, Math.floor(Math.min(...xs) + TOL)), hi = Math.min(W, Math.ceil(Math.max(...xs) - TOL));
      if (lo >= hi) continue;
      const list = runs.get(j) ?? [];
      list.push(lo, hi);
      runs.set(j, list);
    }
  }
  return runs.size ? runs : null;
}
/** A box in visible display space as a quadrilateral in PDF user space. `M` = pageMatrix(page, rec, 1) (pdf.ts),
 *  which includes /Rotate, the user's rotation, crop and deskew: on a deskewed page the quad is tilted. */
export function displayToUser(M: Mat, r: { x: number; y: number; w: number; h: number }): Quad {
  return mapPoly(invert(M), [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]);
}
const runsKey = (r: Map<number, number[]> | null) => (r ? [...r].sort((a, b) => a[0] - b[0]).map(([j, l]) => j + ':' + l.join(',')).join(';') : '');

// ---- small PDF helpers -----------------------------------------------------------------------------------------
const N = (k: string) => PDFName.of(k);
const nameOf = (o: unknown) => (o instanceof PDFName ? o.decodeText() : undefined);
const numOf = (o: unknown, d: number) => (o instanceof PDFNumber ? o.asNumber() : d);
const fmt = (n: number) => { const r = Math.round(n * 1000) / 1000; return Object.is(r, -0) ? '0' : String(r); };
const full = (n: number) => (Object.is(n, -0) ? '0' : Number.isInteger(n) ? String(n) : n.toFixed(10).replace(/0+$/, '').replace(/\.$/, ''));
const hex = (codes: number[]) => '<' + codes.map((c) => c.toString(16).padStart(2, '0')).join('') + '>';
const enc = new TextEncoder();
function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
interface Splice { b0: number; b1: number; text: string }
function splice(content: Uint8Array, list: Splice[]): Uint8Array {
  const sp = [...list].sort((a, b) => a.b0 - b.b0);
  const chunks: Uint8Array[] = [];
  let at = 0;
  for (const s of sp) {
    if (s.b0 < at) throw new Fallback('overlapping edits in one content stream');
    chunks.push(content.subarray(at, s.b0), enc.encode(s.text));
    at = s.b1;
  }
  chunks.push(content.subarray(at));
  return concat(chunks);
}
/** A reason to rasterise the page instead of editing it. */
class Fallback extends Error {}

/** Resources a Do inside `u` resolves against: its own if it has them (the page always does), else its painter's. */
const ownerOf = (u: Unit): Unit => (u.parent === null || u.ownRes ? u : ownerOf(u.parent));
function resOf(lib: PDFDocument, index: number, u: Unit): PDFDict | undefined {
  const o = ownerOf(u);
  if (!o.parent) return lib.getPage(index).node.Resources();
  return o.stream!.dict.lookupMaybe(N('Resources'), PDFDict);
}

// ---- content walker: images, inline images, paths, marked content -------------------------------------------
export interface ImgPaint { name: string; ctm: Mat }
interface Inline { s: number; e: number; ctm: Mat }
interface PathRec { b0: number; b1: number; pts: Pt[]; margin: number; clip: boolean; paint: boolean }
interface MC { open: number; close: number; dict: { s: number; e: number; mcid?: number; text: boolean } | null; named: string | null }
export interface Walk { images: ImgPaint[]; inlines: Inline[]; paths: PathRec[]; mcs: MC[]; minDepth: number; depth: number; inBT: boolean; patterns: string[]; forms: ImgPaint[] }

export function walk(content: Uint8Array, ctm0: Mat, res: PDFDict | undefined): Walk {
  const toks = tokenize(content);
  const xo = res?.lookupMaybe(N('XObject'), PDFDict);
  const out: Walk = { images: [], inlines: [], paths: [], mcs: [], minDepth: 0, depth: 0, inBT: false, patterns: [], forms: [] };
  let ctm = ctm0, lw = 1, ml = 10;
  const stack: { ctm: Mat; lw: number; ml: number }[] = [];
  const mcStack: MC[] = [];
  let ops: (number | string | null)[] = []; // operands: numbers, names ('/x'), others null
  let opStart = -1;
  let path: PathRec | null = null;
  let dictTok: { s: number; e: number; mcid?: number; text: boolean } | null = null;
  let nest = 0, dictStart = -1, dictText = false, dictMcid: number | undefined, lastName = '';
  const scale = () => Math.max(Math.hypot(ctm[0], ctm[1]), Math.hypot(ctm[2], ctm[3]));
  const addPt = (x: number, y: number) => { path!.pts.push(apply(ctm, x, y)); };
  for (const t of toks) {
    if (t.k !== 'op') {
      if (opStart < 0) opStart = t.s;
      if (t.k === '<<' || t.k === '[') {
        if (nest++ === 0 && t.k === '<<') { dictStart = t.s; dictText = false; dictMcid = undefined; }
        continue;
      }
      if (t.k === '>>' || t.k === ']') {
        if (--nest === 0) { if (t.k === '>>' && dictStart >= 0) { dictTok = { s: dictStart, e: t.e, mcid: dictMcid, text: dictText }; ops.push(null); } else ops.push(null); dictStart = -1; }
        if (nest < 0) nest = 0;
        continue;
      }
      if (nest > 0) {
        if (t.k === 'name') { lastName = t.v!; if (['ActualText', 'Alt', 'E'].includes(t.v!)) dictText = true; }
        else if (t.k === 'num' && lastName === 'MCID') dictMcid = t.n;
        if (t.k !== 'name') lastName = '';
        continue;
      }
      if (t.k === 'img') {
        out.inlines.push({ s: t.s, e: t.e, ctm });
        ops = []; opStart = -1; dictTok = null;
        continue;
      }
      ops.push(t.k === 'num' ? t.n! : t.k === 'name' ? '/' + t.v : null);
      continue;
    }
    const op = t.v!;
    const n = (k: number) => { const v = ops[ops.length - k]; return typeof v === 'number' ? v : 0; };
    const start = opStart >= 0 ? opStart : t.s;
    switch (op) {
      case 'q': stack.push({ ctm, lw, ml }); out.depth++; break;
      case 'Q': { const g = stack.pop(); if (g) ({ ctm, lw, ml } = g); out.depth--; out.minDepth = Math.min(out.minDepth, out.depth); break; }
      case 'cm': ctm = mul([n(6), n(5), n(4), n(3), n(2), n(1)], ctm); break;
      case 'w': lw = n(1); break;
      case 'M': ml = n(1); break;
      case 'BT': out.inBT = true; break;
      case 'ET': out.inBT = false; break;
      case 'm': case 'l': case 'c': case 'v': case 'y': case 're': case 'h': {
        if (!path) path = { b0: start, b1: 0, pts: [], margin: 0, clip: false, paint: false };
        if (op === 're') { const [x, y, w, h] = [n(4), n(3), n(2), n(1)]; addPt(x, y); addPt(x + w, y); addPt(x + w, y + h); addPt(x, y + h); }
        else if (op !== 'h') { const k = { m: 2, l: 2, c: 6, v: 4, y: 4 }[op]!; for (let i = k; i > 0; i -= 2) addPt(n(i), n(i - 1)); }
        break;
      }
      case 'W': case 'W*': if (path) path.clip = true; break;
      case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'n': {
        if (path) {
          const stroke = /^[SsBb]/.test(op);
          path.b1 = t.e;
          path.paint = op !== 'n';
          // stroke: half the width, times the miter limit for sharp joins; a hairline is one device pixel
          path.margin = stroke ? Math.max(1, (lw * scale() * Math.max(ml, 1)) / 2) : 0;
          out.paths.push(path);
          path = null;
        }
        break;
      }
      case 'Do': {
        const nm = ops[ops.length - 1];
        if (typeof nm !== 'string' || !xo) break;
        const x = xo.lookup(N(nm.slice(1)));
        if (x instanceof PDFStream && nameOf(x.dict.lookup(N('Subtype'))) === 'Image') out.images.push({ name: nm.slice(1), ctm });
        else if (x instanceof PDFStream && nameOf(x.dict.lookup(N('Subtype'))) === 'Form') out.forms.push({ name: nm.slice(1), ctm }); // compress.ts
        break;
      }
      case 'scn': case 'SCN': { const nm = ops[ops.length - 1]; if (typeof nm === 'string') out.patterns.push(nm.slice(1)); break; }
      case 'BMC': case 'BDC': {
        const prop = ops[ops.length - 1];
        const mc: MC = { open: t.e, close: content.length, dict: op === 'BDC' && dictTok ? dictTok : null, named: op === 'BDC' && typeof prop === 'string' ? prop.slice(1) : null };
        mcStack.push(mc); out.mcs.push(mc);
        break;
      }
      case 'EMC': { const mc = mcStack.pop(); if (mc) mc.close = t.s; break; }
    }
    ops = []; opStart = -1; dictTok = null; nest = 0;
  }
  return out;
}

// ---- image samples ------------------------------------------------------------------------------------------
const PLAIN_FILTERS = new Set(['FlateDecode', 'Fl', 'LZWDecode', 'LZW', 'ASCII85Decode', 'A85', 'ASCIIHexDecode', 'AHx', 'RunLengthDecode', 'RL']);
const LONG: Record<string, string> = { Fl: 'FlateDecode', LZW: 'LZWDecode', A85: 'ASCII85Decode', AHx: 'ASCIIHexDecode', RL: 'RunLengthDecode', DCT: 'DCTDecode' };

export function compsOf(cs: PDFObject | undefined, ctx: PDFContext): number | null {
  const o = cs instanceof PDFRef ? ctx.lookup(cs) : cs;
  const nm = nameOf(o);
  if (nm) return ({ DeviceGray: 1, G: 1, CalGray: 1, DeviceRGB: 3, RGB: 3, CalRGB: 3, DeviceCMYK: 4, CMYK: 4 } as Record<string, number>)[nm] ?? null;
  if (!(o instanceof PDFArray) || !o.size()) return null;
  const fam = nameOf(o.lookup(0));
  switch (fam) {
    case 'CalGray': case 'Indexed': case 'I': case 'Separation': return 1;
    case 'CalRGB': case 'Lab': return 3;
    case 'ICCBased': { const s = o.lookup(1); return s instanceof PDFStream ? numOf(s.dict.lookup(N('N')), 0) || null : null; }
    case 'DeviceN': { const a = o.lookup(1); return a instanceof PDFArray ? a.size() : null; }
    default: return null;
  }
}
export interface Samples { data: Uint8Array; W: number; H: number; bpc: number; comps: number; jpeg?: boolean }

/** Undo a PNG (>= 10) or TIFF (2) predictor. */
function unpredict(d: Uint8Array, parms: PDFDict | undefined): Uint8Array {
  const pred = numOf(parms?.lookup(N('Predictor')), 1);
  if (pred <= 1) return d;
  const colors = numOf(parms?.lookup(N('Colors')), 1), bpc = numOf(parms?.lookup(N('BitsPerComponent')), 8), cols = numOf(parms?.lookup(N('Columns')), 1);
  const rowBytes = Math.ceil((colors * bpc * cols) / 8), bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  if (pred === 2) {
    if (bpc !== 8) throw new Fallback('an image uses a TIFF predictor with ' + bpc + ' bits');
    const out = d.slice();
    for (let r = 0; r + rowBytes <= out.length; r += rowBytes) for (let i = colors; i < rowBytes; i++) out[r + i] = (out[r + i] + out[r + i - colors]) & 255;
    return out;
  }
  const rows = Math.floor(d.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  for (let r = 0; r < rows; r++) {
    const type = d[r * (rowBytes + 1)], src = r * (rowBytes + 1) + 1, o = r * rowBytes, up = o - rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const x = d[src + i], a = i >= bpp ? out[o + i - bpp] : 0, b = r ? out[up + i] : 0, c = r && i >= bpp ? out[up + i - bpp] : 0;
      let v: number;
      switch (type) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: throw new Fallback('an image has a corrupt PNG predictor');
      }
      out[o + i] = v & 255;
    }
  }
  return out;
}

/** Raw samples of an image stream (null: no samples, e.g. a JPEG and no decoder). Throws Fallback when the
 *  image cannot be read safely. */
export async function readSamples(s: PDFStream, ctx: PDFContext, decodeJpeg: JpegDecoder | undefined): Promise<Samples> {
  if (!(s instanceof PDFRawStream)) throw new Fallback('an image is not a plain stream');
  const d = s.dict;
  const W = numOf(d.lookup(N('Width')), 0), H = numOf(d.lookup(N('Height')), 0);
  const mask = d.lookup(N('ImageMask'))?.toString() === 'true';
  const bpc = mask ? 1 : numOf(d.lookup(N('BitsPerComponent')), 0);
  const comps = mask ? 1 : compsOf(d.lookup(N('ColorSpace')), ctx);
  if (!W || !H) throw new Fallback('an image has no size');
  const f0 = d.lookup(N('Filter'));
  const filters = (f0 instanceof PDFArray ? f0.asArray().map((x) => nameOf(x instanceof PDFRef ? ctx.lookup(x) : x) ?? '?') : f0 ? [nameOf(f0) ?? '?'] : []).map((f) => LONG[f] ?? f);
  const p0 = d.lookup(N('DecodeParms'));
  const parmsAt = (i: number) => { const p = p0 instanceof PDFArray ? p0.lookup(i) : i === filters.length - 1 ? p0 : undefined; return p instanceof PDFDict ? p : undefined; };
  const last = filters[filters.length - 1];
  const prefix = last === 'DCTDecode' ? filters.slice(0, -1) : filters;
  for (let i = 0; i < prefix.length; i++) {
    if (!PLAIN_FILTERS.has(prefix[i])) throw new Fallback(`an image is stored as ${prefix[i]}, which cannot be decoded here`);
    if (i < filters.length - 1 && numOf(parmsAt(i)?.lookup(N('Predictor')), 1) > 1) throw new Fallback('an image has a predictor on an inner filter');
  }
  let data: Uint8Array;
  try {
    const tmp = d.clone(ctx);
    if (prefix.length) tmp.set(N('Filter'), ctx.obj(prefix.map((f) => N(f)))); else tmp.delete(N('Filter'));
    tmp.delete(N('DecodeParms'));
    data = decodePDFRawStream(PDFRawStream.of(tmp, s.contents)).decode();
  } catch (e) { throw new Fallback(`an image could not be decoded (${e instanceof Error ? e.message : e})`); }
  if (last !== 'DCTDecode') data = unpredict(data, parmsAt(filters.length - 1));
  if (last === 'DCTDecode') {
    if (!decodeJpeg) throw new Fallback('a JPEG image cannot be decoded here');
    if (comps !== 1 && comps !== 3) throw new Fallback('a JPEG image has ' + comps + ' colour components');
    if (d.lookup(N('Decode'))) throw new Fallback('a JPEG image has a /Decode array');
    const img = await decodeJpeg(data).catch(() => null);
    if (!img || img.width !== W || img.height !== H) throw new Fallback('a JPEG image could not be decoded');
    const out = new Uint8Array(W * H * comps);
    for (let i = 0, o = 0; i < W * H; i++) for (let c = 0; c < comps; c++) out[o++] = img.rgba[i * 4 + c];
    return { data: out, W, H, bpc: 8, comps, jpeg: true };
  }
  if (!comps || ![1, 2, 4, 8, 16].includes(bpc)) throw new Fallback('an image has a colour space or bit depth that cannot be read here');
  const need = Math.ceil((W * comps * bpc) / 8) * H;
  if (data.length < need) throw new Fallback('an image has less data than its size needs');
  return { data: data.length === need ? data : data.slice(0, need), W, H, bpc, comps };
}
/** Zero the samples of the pixels in `runs`. */
function zeroRuns(sm: Samples, runs: Map<number, number[]>) {
  const rowBytes = Math.ceil((sm.W * sm.comps * sm.bpc) / 8), pix = sm.comps * sm.bpc;
  for (const [j, list] of runs) {
    for (let k = 0; k < list.length; k += 2) {
      let b = j * rowBytes * 8 + list[k] * pix;
      const e = j * rowBytes * 8 + list[k + 1] * pix;
      while (b < e && b % 8) { sm.data[b >> 3] &= ~(0x80 >> (b % 8)); b++; }
      while (b + 8 <= e) { sm.data[b >> 3] = 0; b += 8; }
      while (b < e) { sm.data[b >> 3] &= ~(0x80 >> (b % 8)); b++; }
    }
  }
}
function allZero(sm: Samples, runs: Map<number, number[]>): boolean {
  const rowBytes = Math.ceil((sm.W * sm.comps * sm.bpc) / 8), pix = sm.comps * sm.bpc;
  for (const [j, list] of runs) {
    for (let k = 0; k < list.length; k += 2) {
      for (let b = j * rowBytes * 8 + list[k] * pix, e = j * rowBytes * 8 + list[k + 1] * pix; b < e; b++) if (sm.data[b >> 3] & (0x80 >> (b % 8))) return false;
    }
  }
  return true;
}
const DROP_IMAGE_KEYS = ['/Filter', '/DecodeParms', '/Length', '/DL', '/Alternates', '/Metadata', '/OPI', '/SMask', '/Mask'];
/** A redacted copy of an image (and of its soft mask / stencil mask), not yet registered. */
async function redactImage(s: PDFStream, C: Mat, boxes: Quad[], ctx: PDFContext, decodeJpeg: JpegDecoder | undefined): Promise<{ stream: PDFRawStream; pixels: number }> {
  const sm = await readSamples(s, ctx, decodeJpeg);
  const runs = coverage(C, sm.W, sm.H, boxes);
  let pixels = 0;
  if (runs) { zeroRuns(sm, runs); for (const l of runs.values()) for (let k = 0; k < l.length; k += 2) pixels += l[k + 1] - l[k]; }
  const out = ctx.flateStream(sm.data);
  for (const [k, v] of s.dict.entries()) if (!DROP_IMAGE_KEYS.includes(k.asString())) out.dict.set(k, v);
  if (sm.jpeg) { out.dict.set(N('BitsPerComponent'), PDFNumber.of(8)); out.dict.delete(N('Decode')); }
  for (const key of ['SMask', 'Mask']) {
    const m = s.dict.lookup(N(key));
    if (m instanceof PDFStream) out.dict.set(N(key), ctx.register((await redactImage(m, C, boxes, ctx, decodeJpeg)).stream));
    else if (m) out.dict.set(N(key), s.dict.get(N(key))!); // colour-key array
  }
  return { stream: out, pixels };
}
/** Every sample of the image (and its masks) under a box is zero. */
async function imageClean(s: PDFStream, C: Mat, boxes: Quad[], ctx: PDFContext): Promise<boolean> {
  const f = s.dict.lookup(N('Filter'));
  if ([f instanceof PDFArray ? f.asArray() : [f]].flat().some((x) => ['DCTDecode', 'DCT'].includes(nameOf(x) ?? ''))) return false;
  let sm: Samples;
  try { sm = await readSamples(s, ctx, undefined); } catch { return false; }
  const runs = coverage(C, sm.W, sm.H, boxes);
  if (runs && !allZero(sm, runs)) return false;
  for (const key of ['SMask', 'Mask']) {
    const m = s.dict.lookup(N(key));
    if (m instanceof PDFStream && !(await imageClean(m, C, boxes, ctx))) return false;
  }
  return true;
}

// ---- inline images --------------------------------------------------------------------------------------------
const INLINE_KEYS: Record<string, string> = { BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width', L: 'Length' };
const INLINE_CS: Record<string, string> = { G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed' };
/** Inline image `im` of `content` as its dictionary (as written, abbreviations included) and an equivalent image
 *  stream (full key names, colour space resolved against `res`) that readSamples can read. Null: not understood. */
function inlineImage(content: Uint8Array, im: Inline, res: PDFDict | undefined, ctx: PDFContext): { dict: PDFDict; stream: PDFRawStream } | null {
  const sub = content.subarray(im.s + 2, im.e);
  const id = tokenize(sub).find((t) => t.k === 'op');
  if (!id || id.v !== 'ID') return null;
  let dict: PDFDict;
  try {
    const o = PDFObjectParser.forBytes(concat([enc.encode('<<'), sub.subarray(0, id.s), enc.encode('>>')]), ctx).parseObject();
    if (!(o instanceof PDFDict)) return null;
    dict = o;
  } catch { return null; }
  const long = ctx.obj({}) as PDFDict;
  for (const [k, v0] of dict.entries()) {
    const key = INLINE_KEYS[k.decodeText()] ?? k.decodeText();
    let v: PDFObject = v0;
    if (key === 'ColorSpace') {
      const nm = nameOf(v);
      if (nm && INLINE_CS[nm]) v = N(INLINE_CS[nm]);
      else if (nm) { const r = res?.lookupMaybe(N('ColorSpace'), PDFDict)?.get(N(nm)); if (!r) return null; v = r; }
      else if (v instanceof PDFArray && nameOf(v.get(0)) === 'I') { const a = v.clone(ctx); a.set(0, N('Indexed')); const b = nameOf(a.get(1)); if (b && INLINE_CS[b]) a.set(1, N(INLINE_CS[b])); v = a; }
    }
    long.set(N(key), v);
  }
  const data = sub.subarray(id.e + 1, Math.max(id.e + 1, sub.length - 2)); // after "ID" and one white-space byte, up to "EI"
  return { dict, stream: PDFRawStream.of(long, data) };
}
/** Replacement for inline image `im` with the samples under the boxes zeroed, stored as ASCIIHex (no binary that a
 *  reader could take for "EI"). Null: it cannot be decoded here (the caller removes it whole). */
async function redactInline(content: Uint8Array, im: Inline, boxes: Quad[], res: PDFDict | undefined, ctx: PDFContext, decodeJpeg: JpegDecoder | undefined): Promise<string | null> {
  const ii = inlineImage(content, im, res, ctx);
  if (!ii) return null;
  let sm: Samples;
  try { sm = await readSamples(ii.stream, ctx, decodeJpeg); } catch (e) { if (e instanceof Fallback) return null; throw e; }
  const runs = coverage(im.ctm, sm.W, sm.H, boxes);
  if (runs) zeroRuns(sm, runs);
  const keys: string[] = [];
  for (const [k, v] of ii.dict.entries()) {
    const key = INLINE_KEYS[k.decodeText()] ?? k.decodeText();
    if (['Filter', 'DecodeParms', 'Length'].includes(key) || (sm.jpeg && key === 'BitsPerComponent')) continue;
    keys.push(`${k.toString()} ${v.toString()}`);
  }
  if (sm.jpeg) keys.push('/BPC 8');
  let h = '';
  for (let i = 0; i < sm.data.length; i++) h += (i && i % 64 === 0 ? '\n' : '') + sm.data[i].toString(16).padStart(2, '0');
  return ` BI ${keys.join(' ')} /F /AHx ID\n${h}>\nEI `;
}
/** Every sample of inline image `im` under a box is zero (false: it cannot be read without a JPEG decoder, or not). */
async function inlineClean(content: Uint8Array, im: Inline, boxes: Quad[], res: PDFDict | undefined, ctx: PDFContext): Promise<boolean> {
  const ii = inlineImage(content, im, res, ctx);
  if (!ii) return false;
  let sm: Samples;
  try { sm = await readSamples(ii.stream, ctx, undefined); } catch { return false; }
  const runs = coverage(im.ctm, sm.W, sm.H, boxes);
  return !runs || allZero(sm, runs);
}

// ---- text ------------------------------------------------------------------------------------------------------
/** The quadrilateral of glyph item `i` of a text operator, in user space. */
function glyphQuads(s: Show): (Pt[] | null)[] {
  let x = 0;
  return s.items.map((it) => {
    const x0 = x;
    x += it.adv;
    if (!it.g) return null;
    const gw = it.w * s.meta.wscale * s.size * s.Th;
    const xa = Math.min(x0, x0 + gw), xb = Math.max(x0, x0 + gw);
    const y0 = s.rise + s.meta.desc * s.size, y1 = s.rise + s.meta.asc * s.size;
    const ya = Math.min(y0, y1), yb = Math.max(y0, y1);
    return mapPoly(s.M, [[xa, ya], [xb, ya], [xb, yb], [xa, yb]]);
  });
}
/** Splice that rewrites text operator `s` without the glyphs flagged in `del`, keeping every advance: each removed
 *  run becomes one TJ number of its advance. Used only with `keepGaps` (the number gives the removed width away). */
function gapSplice(s: Show, del: boolean[]): Splice {
  const unit = (s.size * s.Th) / 1000;
  if (Math.abs(unit) < 1e-12) throw new Fallback('text is shown at size 0');
  const parts: string[] = [];
  let run: number[] | null = null, gap = 0;
  const flushRun = () => { if (run) { parts.push(hex(run)); run = null; } };
  const flushGap = () => { if (Math.abs(gap) > 1e-9) parts.push(fmt(gap)); gap = 0; };
  s.items.forEach((it, i) => {
    if (it.g && !del[i]) { flushGap(); (run ??= []).push(...it.code); return; }
    flushRun();
    gap += it.g ? -it.adv / unit : it.v; // a removed glyph turns into a TJ number of its full advance
  });
  flushRun(); flushGap();
  return { b0: s.b0, b1: s.b1, text: ` ${prefixOf(s)}[${parts.join(' ')}] TJ ` };
}
/** The text of each run of consecutive removed glyphs of `s`. */
function removedRuns(s: Show, del: boolean[]): string[] {
  const out: string[] = [];
  let cur = '';
  s.items.forEach((it, i) => {
    if (!it.g) return;
    if (del[i]) cur += it.u;
    else if (cur) { out.push(cur); cur = ''; }
  });
  if (cur) out.push(cur);
  return out;
}
/** What a ' or " operator does before it shows anything (moves to the next line; " also sets Tw and Tc). */
const prefixOf = (s: Show) => (s.op === "'" ? 'T* ' : s.op === '"' ? `${full(s.aw)} Tw ${full(s.ac)} Tc T* ` : '');
const matOp = (m: Mat) => `${m.map(full).join(' ')} Tm`;
/** Splices for the text operators of one stream (`del[i]`: the glyphs operator i loses, null = none).
 *  Every stretch of kept glyphs that follows removed ones starts with an absolute Tm computed from the tracked text
 *  matrix, so no number in the file equals the advance of what was removed (only where the next visible glyph
 *  starts remains, which the page shows anyway). Numbers inside or next to a removed run go with it. After an
 *  operator that set Tm, the line matrix is put back (`Tlm Tm`), so later Td / TD / T* / ' / " land where they
 *  did; a text operator that continues from a rewritten one (no positioning in between) gets an absolute start. */
function textSplices(shows: Show[], del: (boolean[] | null)[], keepGaps: boolean): Splice[] {
  const out: Splice[] = [];
  let dirty = false; // the text matrix here may differ from the original's
  shows.forEach((s, i) => {
    const d = del[i];
    const needStart = dirty && s.carried;
    if (!d && !needStart) { dirty = false; return; }
    if (keepGaps && d && !needStart) { out.push(gapSplice(s, d)); dirty = false; return; }
    const parts: string[] = [];
    let tj: string[] = [], run: number[] | null = null, num = 0, x = 0, broken = needStart, usedTm = false;
    const flushRun = () => { if (run) { tj.push(hex(run)); run = null; } };
    const flushTJ = () => { flushRun(); if (tj.length) parts.push(`[${tj.join(' ')}] TJ`); tj = []; };
    s.items.forEach((it, k) => {
      if (it.g && !d?.[k]) {
        if (broken) { flushTJ(); parts.push(matOp(mul([1, 0, 0, 1, x, 0], s.Tm))); usedTm = true; broken = false; }
        else if (Math.abs(num) > 1e-12) { flushRun(); tj.push(full(num)); }
        num = 0;
        (run ??= []).push(...it.code);
      } else if (it.g) { broken = true; num = 0; flushRun(); }
      else if (!broken) num += it.v;
      x += it.adv;
    });
    flushTJ();
    if (usedTm) parts.push(matOp(s.Tlm));
    out.push({ b0: s.b0, b1: s.b1, text: ` ${prefixOf(s)}${parts.join(' ')} ` });
    dirty = true;
  });
  return out;
}

// ---- fonts -------------------------------------------------------------------------------------------------------
interface FontHit { ref: PDFRef | undefined; name: string; codes: Map<string, number[]> }
/** The font dictionary (indirect) of text operator `s` of a page's units; undefined when it came from an
 *  ExtGState or is a direct object. */
function fontRefOf(lib: PDFDocument, index: number, units: Unit[], s: Show): PDFRef | undefined {
  if (!s.res) return undefined;
  const at = s.fontAt.join('/');
  const u = units.find((x) => x.names.join('/') === at);
  const raw = u ? resOf(lib, index, u)?.lookupMaybe(N('Font'), PDFDict)?.get(N(s.res)) : undefined;
  return raw instanceof PDFRef ? raw : undefined;
}
const FONT_PROGRAMS = ['FontFile', 'FontFile2', 'FontFile3'];
/** The font program (FontFile*) of a font dictionary (of its descendant for Type0), with its key. */
function programOf(d: PDFDict): { ref: PDFRef; key: string; desc: PDFDict; cid: PDFDict | null } | null {
  let f = d, cid: PDFDict | null = null;
  if (nameOf(d.lookup(N('Subtype'))) === 'Type0') {
    const df = d.lookupMaybe(N('DescendantFonts'), PDFArray)?.lookup(0);
    if (!(df instanceof PDFDict)) return null;
    f = cid = df;
  }
  const desc = f.lookupMaybe(N('FontDescriptor'), PDFDict);
  for (const key of FONT_PROGRAMS) {
    const r = desc?.get(N(key));
    if (r instanceof PDFRef) return { ref: r, key, desc: desc!, cid };
  }
  return null;
}
const streamData = (s: PDFStream) => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents());
const sameBytes = (a: Uint8Array | null, b: Uint8Array | null) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

/** Empty the outlines of glyphs that no remaining text of the document uses, in the fonts that showed removed text
 *  (`hits`). Only where every use of the font program can be seen: each of its font dictionaries is a Type0 font
 *  with Identity-H/V encoding, reached only from the font resources of pages and forms whose text was read
 *  (analyzePage) — not from annotation appearances, the form's /DR, an ExtGState, a Type 3 font or a page that
 *  could not be read. TrueType (glyf) and CID-keyed CFF only (redactFonts.ts). Their ToUnicode loses the emptied
 *  codes. The others are reported with the number of codes only removed text used. */
async function cleanFonts(lib: PDFDocument, pdf: PDFDocumentProxy, hits: Map<string, FontHit>): Promise<FontReport[]> {
  const ctx = lib.context;
  const used = new Map<string, Set<string>>();   // font dictionary tag -> codes remaining text shows
  const allowed = new Set<PDFDict>();             // font resource dictionaries of streams that were read
  const unknown = new Set<string>();
  for (let i = 0; i < lib.getPageCount(); i++) {
    let units: Unit[] = [];
    try { units = (await analyzePage(lib, pdf, i)).units; } catch { /* nothing read: its fonts stay unknown */ }
    for (const u of units) {
      const fd = resOf(lib, i, u)?.lookupMaybe(N('Font'), PDFDict);
      if (!u.ok) { for (const v of fd?.values() ?? []) if (v instanceof PDFRef) unknown.add(v.tag); continue; }
      if (fd) allowed.add(fd);
      for (const s of u.shows) {
        const ref = fontRefOf(lib, i, units, s);
        if (!ref) continue;
        const set = used.get(ref.tag) ?? new Set<string>();
        for (const it of s.items) if (it.g) set.add(it.code.join(','));
        used.set(ref.tag, set);
      }
    }
  }
  // every font dictionary and the program it uses; everything that points at a font dictionary
  const fonts = new Map<string, { ref: PDFRef; d: PDFDict; prog: ReturnType<typeof programOf> }>();
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (o instanceof PDFDict && nameOf(o.lookup(N('Type'))) === 'Font' && !['CIDFontType0', 'CIDFontType2'].includes(nameOf(o.lookup(N('Subtype'))) ?? '')) fonts.set(ref.tag, { ref, d: o, prog: programOf(o) });
  }
  const holders = new Map<string, unknown[]>();
  const seen = new Set<unknown>();
  const roots: PDFObject[] = []; // what draws text we did not read: appearance streams, the form's /DR, Type 3 glyphs, patterns
  const visit = (o: unknown, depth: number) => {
    if (depth > 64 || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFStream) { visit(o.dict, depth + 1); return; }
    if (o instanceof PDFDict) {
      for (const k of ['AP', 'DR']) { const v = o.get(N(k)); if (v) roots.push(v); }
      if (o.has(N('PatternType')) || nameOf(o.lookup(N('Subtype'))) === 'Type3') { const v = o.get(N('Resources')); if (v) roots.push(v); }
      const gf = o.lookup(N('Font'));
      if (gf instanceof PDFArray) roots.push(gf); // an ExtGState that sets a font
    }
    const kids = o instanceof PDFDict ? o.values() : o instanceof PDFArray ? o.asArray() : [];
    for (const v of kids) {
      if (v instanceof PDFRef) { if (fonts.has(v.tag)) holders.set(v.tag, [...(holders.get(v.tag) ?? []), o]); }
      else visit(v, depth + 1);
    }
  };
  for (const [, o] of ctx.enumerateIndirectObjects()) visit(o, 0);
  // every font those can reach is in use in ways we cannot see
  const reached = new Set<unknown>();
  const SKIP = new Set(['Parent', 'P', 'Pg', 'Dest', 'A', 'AA', 'Annots', 'Popup', 'IRT', 'Kids', 'Fields', 'StructParent', 'Metadata']);
  const spread = (o: unknown, depth: number) => {
    if (depth > 200 || reached.has(o)) return;
    reached.add(o);
    if (o instanceof PDFRef) { if (fonts.has(o.tag)) unknown.add(o.tag); spread(ctx.lookup(o), depth + 1); return; }
    if (o instanceof PDFStream) { spread(o.dict, depth + 1); return; }
    if (o instanceof PDFArray) { for (const v of o.asArray()) spread(v, depth + 1); return; }
    if (o instanceof PDFDict) for (const [k, v] of o.entries()) if (!SKIP.has(k.decodeText())) spread(v, depth + 1);
  };
  for (const r of roots) spread(r, 0);
  const known = (tag: string) => !unknown.has(tag) && (holders.get(tag) ?? []).every((h) => h instanceof PDFDict && allowed.has(h));

  const out: FontReport[] = [];
  const done = new Set<string>();
  const codesOf = (tag: string | undefined, h?: FontHit) => (h ? [...h.codes.values()] : [...(used.get(tag!) ?? [])].map((k) => k.split(',').map(Number)));
  for (const h of hits.values()) {
    const tag = h.ref?.tag;
    const f = tag ? fonts.get(tag) : undefined;
    const prog = f?.prog;
    if (prog && done.has(prog.ref.tag)) continue;
    const fallback = () => {
      const u = used.get(tag ?? '') ?? new Set<string>();
      const n = [...h.codes.keys()].filter((k) => !u.has(k)).length;
      if (n) out.push({ name: h.name.replace(/^[A-Z]{6}\+/, ''), letters: n, emptied: false });
    };
    if (!f || !prog || !prog.cid) { fallback(); continue; }
    done.add(prog.ref.tag);
    const group = [...fonts.values()].filter((x) => x.prog?.ref.tag === prog.ref.tag);
    const sub = nameOf(prog.cid.lookup(N('Subtype')));
    const progStream = ctx.lookup(prog.ref);
    const ok = group.every((x) => x.prog?.cid === prog.cid && known(x.ref.tag) && /^Identity-[HV]$/.test(nameOf(x.d.lookup(N('Encoding'))) ?? ''));
    if (!ok || !(progStream instanceof PDFStream)) { fallback(); continue; }
    let data: Uint8Array;
    try { data = streamData(progStream); } catch { fallback(); continue; }
    // CID -> glyph id
    let gidOf: (cid: number) => number, num: number;
    const fileSub = nameOf(progStream.dict.lookup(N('Subtype')));
    const cff = prog.key === 'FontFile3' ? (fileSub === 'OpenType' ? openTypeCff(data) : fileSub === 'CIDFontType0C' ? data : null) : null;
    if (sub === 'CIDFontType2' && prog.key === 'FontFile2') {
      const m = prog.cid.lookup(N('CIDToGIDMap'));
      let map: Uint8Array | null = null;
      if (m instanceof PDFStream) { try { map = streamData(m); } catch { fallback(); continue; } }
      else if (m && nameOf(m) !== 'Identity') { fallback(); continue; }
      gidOf = map ? (c) => (2 * c + 1 < map.length ? (map[2 * c] << 8) | map[2 * c + 1] : 0) : (c) => c;
      const cl = trueTypeClosure(data, new Set());
      if (!cl) { fallback(); continue; }
      num = cl.num;
    } else if (sub === 'CIDFontType0' && cff) {
      const g = cffGlyphs(cff);
      if (!g) { fallback(); continue; }
      gidOf = (c) => g.gidOfCid.get(c) ?? 0;
      num = g.num;
    } else { fallback(); continue; }
    const cidOf = (code: number[]) => (code.length === 2 ? code[0] * 256 + code[1] : -1);
    const usedG = new Set<number>([0]);
    for (const x of group) for (const c of codesOf(x.ref.tag)) usedG.add(gidOf(cidOf(c)));
    const removedG = new Set<number>();
    for (const x of hits.values()) if (x.ref && group.some((g) => g.ref.tag === x.ref!.tag)) for (const c of codesOf(undefined, x)) removedG.add(gidOf(cidOf(c)));
    let keep = usedG;
    if (sub === 'CIDFontType2') keep = trueTypeClosure(data, usedG)!.keep;
    const letters = [...removedG].filter((g) => g < num && !keep.has(g)).length;
    if (!letters) continue;
    const dropNames = group.every((x) => x.d.lookup(N('ToUnicode')) instanceof PDFStream);
    let fresh: Uint8Array | null;
    if (sub === 'CIDFontType2') fresh = emptyTrueType(data, keep, dropNames);
    else fresh = fileSub === 'OpenType' ? emptyOpenTypeCff(data, keep, dropNames) : emptyCff(data, keep);
    // check: the kept glyphs are unchanged, the others are empty
    if (fresh) {
      try {
        if (sub === 'CIDFontType2') {
          const fk = await getFontkit();
          const a = fk.create(data as never) as unknown as { getGlyph(g: number): { path: { toSVG(): string; commands: unknown[] } } };
          const b = fk.create(fresh as never) as unknown as typeof a;
          for (const g of keep) if (g < num && a.getGlyph(g).path.toSVG() !== b.getGlyph(g).path.toSVG()) fresh = null;
          for (const g of removedG) if (fresh && g < num && !keep.has(g) && b.getGlyph(g).path.commands.length) fresh = null;
        } else {
          const c2 = fileSub === 'OpenType' ? openTypeCff(fresh) : fresh;
          for (const g of keep) if (g < num && !sameBytes(cffCharstring(cff!, g), cffCharstring(c2!, g))) fresh = null;
        }
      } catch { fresh = null; }
    }
    const name = h.name.replace(/^[A-Z]{6}\+/, '');
    if (!fresh) { out.push({ name, letters, emptied: false }); continue; }
    const ns = ctx.flateStream(fresh);
    for (const [k, v] of progStream.dict.entries()) if (!['/Filter', '/DecodeParms', '/Length', '/Length1', '/Length2', '/Length3', '/DL'].includes(k.asString())) ns.dict.set(k, v);
    if (prog.key === 'FontFile2') ns.dict.set(N('Length1'), PDFNumber.of(fresh.length));
    prog.desc.set(N(prog.key), ctx.register(ns));
    // ToUnicode without the emptied codes (a new stream per font: another font may share the old one)
    for (const x of group) {
      const tu = x.d.lookup(N('ToUnicode'));
      if (!(tu instanceof PDFStream)) continue;
      let t: Uint8Array | null = null;
      try { t = rewriteToUnicode(streamData(tu), (code) => { const g = gidOf(code); return g >= num || !keep.has(g); }); } catch { t = null; }
      if (t) x.d.set(N('ToUnicode'), ctx.register(ctx.flateStream(t)));
    }
    out.push({ name, letters, emptied: true });
  }
  return out;
}

// ---- per-page plan ---------------------------------------------------------------------------------------------
interface ImageEdit { slot: string; owner: string; name: string; stream: PDFRawStream; key: string }
interface PagePlan {
  content: Uint8Array;                    // new page content (without wrapper and boxes)
  depthFix: { pre: number; post: number; et: boolean };
  forms: Map<string, { unit: Unit; bytes: Uint8Array }>; // form ref tag -> its copy's content
  formSlots: Map<string, { owner: string; name: string; tag: string }>;
  images: ImageEdit[];
  mcids: Set<number> | 'all';             // marked content on this page that lost text (for the structure tree)
  removed: string[];                      // the text of each removed run of glyphs
  fontHits: Map<string, FontHit>;         // fonts that lost glyphs (by font dictionary)
  stats: { glyphs: number; images: number; inlineImages: number; paths: number };
}

function hasContentPattern(res: PDFDict | undefined, ctx: PDFContext): boolean {
  const pats = res?.lookupMaybe(N('Pattern'), PDFDict);
  if (!pats) return false;
  for (const [, v] of pats.entries()) {
    const p = v instanceof PDFRef ? ctx.lookup(v) : v;
    if (!(p instanceof PDFStream) || numOf(p.dict.lookup(N('PatternType')), 0) !== 1) continue;
    let bytes: Uint8Array;
    try { bytes = p instanceof PDFRawStream ? decodePDFRawStream(p).decode() : p.getContents(); } catch { return true; }
    if (tokenize(bytes).some((t) => t.k === 'img' || (t.k === 'op' && ['BT', 'Do', 'Tj', 'TJ'].includes(t.v!)))) return true;
  }
  return false;
}

async function planPage(lib: PDFDocument, pdf: PDFDocumentProxy, index: number, boxes: Quad[], decodeJpeg: JpegDecoder | undefined, keepGaps: boolean): Promise<PagePlan> {
  const ctx = lib.context;
  const pt = await analyzePage(lib, pdf, index);
  const plan: PagePlan = {
    content: pt.content, depthFix: { pre: 1, post: 1, et: false }, forms: new Map(), formSlots: new Map(), images: [], mcids: new Set(), removed: [], fontHits: new Map(),
    stats: { glyphs: 0, images: 0, inlineImages: 0, paths: 0 },
  };
  const edited = new Map<Unit, Uint8Array>();
  const imgSlots = new Map<string, { owner: string; name: string; ref: PDFObject; paints: { C: Mat; hit: boolean }[] }>();
  const ownerKey = (u: Unit): string => {
    const o = ownerOf(u);
    if (!o.parent) return 'page';
    if (!o.form) throw new Fallback('a form XObject is stored inline (no object to copy)');
    return o.form.tag;
  };
  for (const u of pt.units) {
    if (!u.ok) throw new Fallback(`${u.parent ? 'a form XObject' : 'the page content'} could not be read safely: ${u.reason}`);
    const res = resOf(lib, index, u);
    if (hasContentPattern(res, ctx)) throw new Fallback('it uses a tiling pattern that draws text or images');
    const w = walk(u.content, u.ctm0, res);
    if (!u.parent) {
      plan.depthFix = { pre: 1 + Math.max(0, -w.minDepth), post: 1 + Math.max(0, -w.minDepth) + w.depth, et: w.inBT };
    }
    const splices: Splice[] = [];
    const hitAt: number[] = [];
    // text
    const dels = u.shows.map((s) => {
      if (s.meta.kind === 'type3') throw new Fallback('it has text in a Type 3 font');
      const del = glyphQuads(s).map((g) => !!g && boxes.some((b) => glyphHit(g, b)));
      const n = del.filter(Boolean).length;
      if (!n) return null;
      plan.stats.glyphs += n;
      hitAt.push(s.b0);
      plan.removed.push(...removedRuns(s, del));
      const ref = fontRefOf(lib, index, pt.units, s);
      const key = ref?.tag ?? '?' + s.meta.base;
      const h = plan.fontHits.get(key) ?? { ref, name: s.meta.base, codes: new Map() };
      s.items.forEach((it, k) => { if (it.g && del[k]) h.codes.set(it.code.join(','), it.code); });
      plan.fontHits.set(key, h);
      return del;
    });
    splices.push(...textSplices(u.shows, dels, keepGaps));
    // marked content around removed text: its alternate texts go
    for (const mc of w.mcs) {
      if (!hitAt.some((b) => b >= mc.open && b < mc.close)) continue;
      if (u.parent) plan.mcids = 'all';
      else if (mc.dict?.mcid !== undefined && plan.mcids !== 'all') plan.mcids.add(mc.dict.mcid);
      if (mc.dict?.text) splices.push({ b0: mc.dict.s, b1: mc.dict.e, text: mc.dict.mcid !== undefined ? `<</MCID ${mc.dict.mcid}>>` : '<<>>' });
      if (mc.named) {
        const pd = res?.lookupMaybe(N('Properties'), PDFDict)?.lookup(N(mc.named));
        if (pd instanceof PDFDict && ['ActualText', 'Alt', 'E'].some((k) => pd.has(N(k)))) throw new Fallback('removed text sits in marked content with a shared alternate text');
      }
    }
    // inline images: blanked under the boxes when they can be decoded here, else removed whole
    for (const im of w.inlines) {
      if (!boxes.some((b) => touches(mapPoly(im.ctm, unitSquare), b))) continue;
      splices.push({ b0: im.s, b1: im.e, text: (await redactInline(u.content, im, boxes, res, ctx, decodeJpeg)) ?? ' ' });
      plan.stats.inlineImages++;
    }
    // paths entirely inside one box
    for (const p of w.paths) {
      if (p.clip || !p.paint || !p.pts.length) continue;
      if (!boxes.some((b) => p.pts.every(([x, y]) => insideBy(b, x, y, p.margin)))) continue;
      splices.push({ b0: p.b0, b1: p.b1, text: ' ' });
      plan.stats.paths++;
    }
    // image XObjects: collect every painting per resource slot
    for (const im of w.images) {
      const owner = ownerKey(u);
      const slot = owner + '/' + im.name;
      const xo = res?.lookupMaybe(N('XObject'), PDFDict);
      const e = imgSlots.get(slot) ?? { owner, name: im.name, ref: xo!.get(N(im.name))!, paints: [] };
      e.paints.push({ C: im.ctm, hit: boxes.some((b) => touches(mapPoly(im.ctm, unitSquare), b)) });
      imgSlots.set(slot, e);
    }
    if (splices.length) edited.set(u, splice(u.content, splices));
  }

  // images: one redacted copy per slot; every painting of the slot must want the same pixels gone
  for (const [slot, e] of imgSlots) {
    if (!e.paints.some((p) => p.hit)) continue;
    const s = e.ref instanceof PDFRef ? ctx.lookup(e.ref) : e.ref;
    if (!(s instanceof PDFStream)) throw new Fallback('an image is not a stream');
    const W = numOf(s.dict.lookup(N('Width')), 0), H = numOf(s.dict.lookup(N('Height')), 0);
    const keys = new Set(e.paints.map((p) => runsKey(coverage(p.C, W, H, boxes))));
    if (keys.size > 1) throw new Fallback('an image under a box is drawn more than once on the page');
    const r = await redactImage(s, e.paints[0].C, boxes, ctx, decodeJpeg);
    plan.images.push({ slot, owner: e.owner, name: e.name, stream: r.stream, key: [...keys][0] });
    plan.stats.images++;
  }

  // forms: a copy for every form whose content or resources change, and for the forms that paint those
  const needs = new Set<string>(plan.images.filter((i) => i.owner !== 'page').map((i) => i.owner));
  for (const u of edited.keys()) if (u.parent) { if (!u.form) throw new Fallback('a form XObject is stored inline (no object to copy)'); needs.add(u.form.tag); }
  let grew = true;
  while (grew) {
    grew = false;
    for (const u of pt.units) {
      if (!u.parent || !u.form || !needs.has(u.form.tag)) continue;
      const slot = ownerKey(u.parent) + '/' + u.names[u.names.length - 1];
      if (!plan.formSlots.has(slot)) { plan.formSlots.set(slot, { owner: ownerKey(u.parent), name: u.names[u.names.length - 1], tag: u.form.tag }); grew = true; }
      const own = ownerKey(u.parent);
      if (own !== 'page' && !needs.has(own)) { needs.add(own); grew = true; }
    }
  }
  for (const u of pt.units) {
    if (!u.parent || !u.form || !needs.has(u.form.tag)) continue;
    const bytes = edited.get(u) ?? u.content;
    const prev = plan.forms.get(u.form.tag);
    if (prev && (prev.bytes.length !== bytes.length || prev.bytes.some((v, i) => v !== bytes[i]))) throw new Fallback('a form XObject drawn more than once on the page needs different edits');
    plan.forms.set(u.form.tag, { unit: u, bytes });
  }
  const page = pt.units[0];
  plan.content = edited.get(page) ?? page.content;
  return plan;
}

const boxOps = (boxes: Quad[]) => boxes.map((b) =>
  `q 0 g ${b.map(([x, y], i) => `${full(x)} ${full(y)} ${i ? 'l' : 'm'}`).join(' ')} h f Q`).join('\n');

function applyPlan(lib: PDFDocument, index: number, plan: PagePlan, boxes: Quad[]) {
  const ctx = lib.context;
  const node = lib.getPage(index).node;
  const cloneRes = (r: PDFDict | undefined) => {
    const res = r ? r.clone(ctx) : ctx.obj({});
    const x0 = res.lookupMaybe(N('XObject'), PDFDict);
    const xo = x0 ? x0.clone(ctx) : ctx.obj({});
    res.set(N('XObject'), xo);
    return { res, xo };
  };
  const xos = new Map<string, PDFDict>();
  const pr = cloneRes(node.Resources());
  node.set(N('Resources'), pr.res);
  xos.set('page', pr.xo);
  const refs = new Map<string, PDFRef>();
  for (const [tag, f] of plan.forms) {
    const orig = f.unit.stream!;
    const copy = ctx.flateStream(f.bytes);
    for (const [k, v] of orig.dict.entries()) if (!['/Filter', '/DecodeParms', '/Length', '/DL', '/PieceInfo'].includes(k.asString())) copy.dict.set(k, v);
    if (f.unit.ownRes) {
      const c = cloneRes(orig.dict.lookupMaybe(N('Resources'), PDFDict));
      copy.dict.set(N('Resources'), c.res);
      xos.set(tag, c.xo);
    }
    refs.set(tag, ctx.register(copy));
  }
  for (const s of plan.formSlots.values()) xos.get(s.owner)!.set(N(s.name), refs.get(s.tag)!);
  for (const im of plan.images) xos.get(im.owner)!.set(N(im.name), ctx.register(im.stream));
  writeContent(lib, index, plan.content, plan.depthFix, boxes);
}
/** Page content = the given content wrapped in balanced q..Q (and a closing ET if it leaves one open), then the
 *  black boxes. The page's thumbnail and private application data go too: both can show the old content. */
function writeContent(lib: PDFDocument, index: number, content: Uint8Array, fix: PagePlan['depthFix'], boxes: Quad[]) {
  const ctx = lib.context;
  const node = lib.getPage(index).node;
  const body = concat([enc.encode('q\n'.repeat(fix.pre)), content, enc.encode('\n' + (fix.et ? 'ET\n' : '') + 'Q\n'.repeat(fix.post) + boxOps(boxes) + '\n')]);
  node.set(N('Contents'), ctx.register(ctx.flateStream(body)));
  node.delete(N('Thumb'));
  node.delete(N('PieceInfo'));
}

// ---- annotations and fields --------------------------------------------------------------------------------------
function fieldName(d: PDFDict): string {
  const parts: string[] = [];
  for (let f: PDFDict | undefined = d, i = 0; f && i < 32; f = f.lookupMaybe(N('Parent'), PDFDict), i++) {
    const t = f.lookup(N('T'));
    if (t && 'decodeText' in t) parts.unshift((t as unknown as { decodeText(): string }).decodeText());
  }
  return parts.join('.');
}
/** Remove the annotations of page `index` whose /Rect touches a box, the replies to them (transitively, by /IRT) and
 *  their popups. Returns how many and the fields removed. */
function removeAnnots(lib: PDFDocument, index: number, boxes: Quad[], gone: Set<string>): { count: number; fields: string[]; emptied: string[] } {
  const ctx = lib.context;
  const node = lib.getPage(index).node;
  const annots = node.lookupMaybe(N('Annots'), PDFArray);
  if (!annots) return { count: 0, fields: [], emptied: [] };
  const items = annots.asArray().map((raw) => ({ raw, d: raw instanceof PDFRef ? ctx.lookup(raw) : raw }));
  const kill = new Set<PDFObject>();
  for (const { raw, d } of items) {
    if (!(d instanceof PDFDict)) continue;
    const r = d.lookupMaybe(N('Rect'), PDFArray);
    if (!r || r.size() < 4) continue;
    const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => numOf(r.lookup(i), 0));
    if (boxes.some((b) => touches([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], b))) kill.add(raw);
  }
  // replies (/IRT) to removed annotations, and replies to those, wherever their own Rect lies: a reply quotes or
  // answers what is removed
  for (let grew = kill.size > 0; grew;) {
    grew = false;
    for (const { raw, d } of items) {
      if (kill.has(raw) || !(d instanceof PDFDict)) continue;
      const to = d.get(N('IRT'));
      if (to && kill.has(to)) { kill.add(raw); grew = true; }
    }
  }
  // popups of removed annotations, and the popup an annotation points at
  for (const { raw, d } of items) {
    if (!(d instanceof PDFDict)) continue;
    const parent = d.get(N('Parent'));
    if (nameOf(d.lookup(N('Subtype'))) === 'Popup' && parent && [...kill].some((k) => k === parent)) kill.add(raw);
    if (kill.has(raw)) { const pop = d.get(N('Popup')); if (pop) kill.add(pop); }
  }
  if (!kill.size) return { count: 0, fields: [], emptied: [] };
  const keep = items.filter((x) => !kill.has(x.raw)).map((x) => x.raw);
  node.set(N('Annots'), ctx.obj(keep));
  const fields: string[] = [], emptied: string[] = [];
  let count = 0;
  for (const raw of kill) {
    const d = raw instanceof PDFRef ? ctx.lookup(raw) : raw;
    if (items.some((x) => x.raw === raw)) count++;
    if (d instanceof PDFDict && nameOf(d.lookup(N('Subtype'))) === 'Widget') {
      const r = unhookWidget(lib, raw, d);
      fields.push(...r.removed); emptied.push(...r.emptied);
    }
    if (raw instanceof PDFRef) { gone.add(raw.tag); ctx.delete(raw); }
  }
  return { count, fields, emptied: emptied.filter((f) => !fields.includes(f)) };
}
/** Empty form field `f` that keeps other widgets: no value (its own, or one it inherits), no appearance that shows
 *  it. Check boxes and radio buttons are turned off. */
function emptyField(f: PDFDict) {
  let ft: string | undefined;
  for (let a: PDFDict | undefined = f, i = 0; a && i < 32; a = a.lookupMaybe(N('Parent'), PDFDict), i++) {
    ft ??= nameOf(a.lookup(N('FT')));
    for (const k of ['V', 'DV', 'RV', 'I']) a.delete(N(k));
  }
  if (ft === 'Btn') f.set(N('V'), N('Off'));
  const kids = f.lookupMaybe(N('Kids'), PDFArray);
  for (const k of kids?.asArray() ?? []) {
    const w = f.context.lookup(k);
    if (!(w instanceof PDFDict) || w.has(N('T'))) continue;
    if (ft === 'Btn') { if (w.has(N('AS'))) w.set(N('AS'), N('Off')); } else w.delete(N('AP'));
  }
}
/** Take a widget out of its field; remove fields left without widgets (walking up). A field that keeps other
 *  widgets loses its value instead (emptyField). Returns the names of the removed and of the emptied fields. */
function unhookWidget(lib: PDFDocument, raw: PDFObject, w: PDFDict): { removed: string[]; emptied: string[] } {
  const ctx = lib.context;
  const form = lib.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  form?.delete(N('XFA'));
  const out: string[] = [];
  // the field the widget belongs to: itself (merged dictionary) or its parent
  const field = w.has(N('T')) ? undefined : w.lookupMaybe(N('Parent'), PDFDict);
  // the widget may itself be a field (merged dictionary) or a kid of one
  let child: PDFObject = raw, node: PDFDict = w;
  for (let depth = 0; depth < 32; depth++) {
    const isField = node.has(N('T')) || node.has(N('FT'));
    const parentRef = node.get(N('Parent'));
    const parent = node.lookupMaybe(N('Parent'), PDFDict);
    const list = parent ? parent.lookupMaybe(N('Kids'), PDFArray) : form?.lookupMaybe(N('Fields'), PDFArray);
    if (isField) out.push(fieldName(node));
    if (list) {
      const rest = list.asArray().filter((k) => k !== child);
      if (parent) parent.set(N('Kids'), ctx.obj(rest)); else form!.set(N('Fields'), ctx.obj(rest));
      if (parent && rest.length === 0) { if (child !== raw && child instanceof PDFRef) ctx.delete(child); child = parentRef!; node = parent; continue; }
    }
    if (child !== raw && child instanceof PDFRef) ctx.delete(child);
    break;
  }
  const emptied: string[] = [];
  if (field && (field.lookupMaybe(N('Kids'), PDFArray)?.size() ?? 0) > 0) { emptyField(field); emptied.push(fieldName(field)); }
  return { removed: [...new Set(out.filter(Boolean))], emptied: emptied.filter(Boolean) };
}

// ---- structure tree -------------------------------------------------------------------------------------------
/** Drop /ActualText /Alt /E of structure elements (and their ancestors) that own redacted marked content, and
 *  OBJR kids that point at removed annotations. `hits`: page ref tag -> MCIDs (or 'all'). */
function cleanStruct(lib: PDFDocument, hits: Map<string, Set<number> | 'all'>, gone: Set<string>) {
  const ctx = lib.context;
  const root = lib.catalog.lookupMaybe(N('StructTreeRoot'), PDFDict);
  if (!root) return;
  const seen = new Set<PDFDict>();
  const strip = (d: PDFDict) => { for (const k of ['ActualText', 'Alt', 'E']) d.delete(N(k)); };
  const visit = (el: PDFDict, pg: string | undefined, path: PDFDict[], depth: number): void => {
    if (seen.has(el) || depth > 200) return;
    seen.add(el);
    const p = el.get(N('Pg'));
    const page = p instanceof PDFRef ? p.tag : pg;
    const k0 = el.get(N('K'));
    const kids = k0 instanceof PDFArray ? k0.asArray() : k0 !== undefined ? [k0] : [];
    let hit = false;
    const keep: PDFObject[] = [];
    for (const k of kids) {
      const d = k instanceof PDFRef ? ctx.lookup(k) : k;
      if (d instanceof PDFNumber) { const h = page ? hits.get(page) : undefined; if (h && (h === 'all' || h.has(d.asNumber()))) hit = true; keep.push(k); continue; }
      if (d instanceof PDFDict) {
        const type = nameOf(d.lookup(N('Type')));
        if (type === 'OBJR') { const o = d.get(N('Obj')); if (o instanceof PDFRef && gone.has(o.tag)) continue; keep.push(k); continue; }
        if (type === 'MCR') {
          const mp = d.get(N('Pg')), pgk = mp instanceof PDFRef ? mp.tag : page;
          const h = pgk ? hits.get(pgk) : undefined;
          if (h && (h === 'all' || h.has(numOf(d.lookup(N('MCID')), -1)))) hit = true;
          keep.push(k); continue;
        }
        visit(d, page, [...path, el], depth + 1);
      }
      keep.push(k);
    }
    if (keep.length !== kids.length) el.set(N('K'), ctx.obj(keep));
    if (hit) { strip(el); for (const a of path) strip(a); }
  };
  const k0 = root.get(N('K'));
  for (const k of k0 instanceof PDFArray ? k0.asArray() : k0 ? [k0] : []) {
    const d = k instanceof PDFRef ? ctx.lookup(k) : k;
    if (d instanceof PDFDict) visit(d, undefined, [], 0);
  }
}

// ---- document-level data ---------------------------------------------------------------------------------------
const isJs = (o: PDFObject | undefined, ctx: PDFContext, depth = 0): boolean => {
  const d = o instanceof PDFRef ? ctx.lookup(o) : o;
  if (!(d instanceof PDFDict) || depth > 32) return false;
  if (nameOf(d.lookup(N('S'))) === 'JavaScript') return true;
  const nx = d.get(N('Next'));
  const list = nx instanceof PDFArray ? nx.asArray() : nx ? [nx] : [];
  return list.some((x) => isJs(x, ctx, depth + 1));
};
/** Remove what a document says about itself and what it carries besides its pages: the Info dictionary, XMP
 *  metadata (catalog, pages, any stream), /PieceInfo, page thumbnails, embedded files (the name tree, /AF, /Collection,
 *  FileAttachment annotations) and JavaScript (the name tree, /OpenAction, /A and /AA of the catalog, pages,
 *  bookmarks and non-field annotations). Form field scripts (formatting, calculation) stay. Returns what went. */
export function cleanDocument(lib: PDFDocument): string[] {
  const ctx = lib.context, cat = lib.catalog;
  const done = new Set<string>();
  if (ctx.trailerInfo.Info) {
    const info = ctx.lookup(ctx.trailerInfo.Info);
    if (info instanceof PDFDict && info.keys().length) done.add('document properties');
    ctx.trailerInfo.Info = undefined;
  }
  const names = cat.lookupMaybe(N('Names'), PDFDict);
  if (names?.has(N('EmbeddedFiles'))) { names.delete(N('EmbeddedFiles')); done.add('attachments'); }
  if (names?.has(N('JavaScript'))) { names.delete(N('JavaScript')); done.add('JavaScript'); }
  if (cat.has(N('Collection'))) { cat.delete(N('Collection')); done.add('attachments'); }
  if (isJs(cat.get(N('OpenAction')), ctx)) { cat.delete(N('OpenAction')); done.add('JavaScript'); }
  // FileAttachment annotations
  for (const page of lib.getPages()) {
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    if (!annots) continue;
    const keep = annots.asArray().filter((a) => {
      const d = a instanceof PDFRef ? ctx.lookup(a) : a;
      const file = d instanceof PDFDict && nameOf(d.lookup(N('Subtype'))) === 'FileAttachment';
      if (file) done.add('attachments');
      return !file;
    });
    if (keep.length !== annots.size()) page.node.set(N('Annots'), ctx.obj(keep));
  }
  // every dictionary of the file (direct ones inside indirect objects too)
  const seen = new Set<unknown>();
  const visit = (o: unknown, depth: number) => {
    if (depth > 64 || seen.has(o)) return;
    seen.add(o);
    const d = o instanceof PDFStream ? o.dict : o;
    if (d instanceof PDFArray) { for (const v of d.asArray()) if (!(v instanceof PDFRef)) visit(v, depth + 1); return; }
    if (!(d instanceof PDFDict)) return;
    for (const [k, label] of [['Metadata', 'XMP metadata'], ['PieceInfo', 'private application data'], ['Thumb', 'page thumbnails'], ['AF', 'attachments']] as const) {
      if (d.has(N(k))) { d.delete(N(k)); done.add(label); }
    }
    const field = nameOf(d.lookup(N('Subtype'))) === 'Widget' || d.has(N('FT')) || (d.has(N('Kids')) && d.has(N('T')));
    if (!field) {
      if (isJs(d.get(N('A')), ctx)) { d.delete(N('A')); done.add('JavaScript'); }
      const aa = d.lookupMaybe(N('AA'), PDFDict);
      if (aa) {
        for (const [k, v] of aa.entries()) if (isJs(v, ctx)) { aa.delete(k); done.add('JavaScript'); }
        if (!aa.keys().length) d.delete(N('AA'));
      }
    }
    for (const v of d.values()) if (!(v instanceof PDFRef)) visit(v, depth + 1);
  };
  for (const [, o] of ctx.enumerateIndirectObjects()) visit(o, 0);
  return [...done];
}

// ---- garbage collection ---------------------------------------------------------------------------------------
/** Delete every indirect object not reachable from the trailer (Root, Info). */
export function dropUnreachable(lib: PDFDocument): number {
  const ctx = lib.context;
  const seen = new Set<string>();
  const todo: unknown[] = [ctx.trailerInfo.Root, ctx.trailerInfo.Info];
  while (todo.length) {
    const o = todo.pop();
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue;
      seen.add(o.tag);
      todo.push(ctx.lookup(o));
    } else if (o instanceof PDFDict) todo.push(...o.values());
    else if (o instanceof PDFArray) todo.push(...o.asArray());
    else if (o instanceof PDFStream) todo.push(o.dict);
  }
  let n = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.tag)) { ctx.delete(ref); n++; }
  return n;
}

// ---- raster fallback ------------------------------------------------------------------------------------------
async function rasterPage(lib: PDFDocument, pdf: PDFDocumentProxy, index: number, boxes: Quad[], render: Renderer, dpi: number) {
  const ctx = lib.context;
  const r = await render(pdf, index, dpi);
  const W = r.width, H = r.height;
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { // composite on white
    const a = r.rgba[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round(r.rgba[i * 4 + c] * a + 255 * (1 - a));
  }
  const C = mul([W, 0, 0, -H, 0, H], invert(r.m)); // unit square -> user space
  const runs = coverage(C, W, H, boxes);
  if (runs) zeroRuns({ data: rgb, W, H, bpc: 8, comps: 3 }, runs);
  const img = ctx.flateStream(rgb, { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
  const node = lib.getPage(index).node;
  node.set(N('Resources'), ctx.obj({ XObject: { RdIm: ctx.register(img) } }));
  const content = enc.encode(`q ${C.map(full).join(' ')} cm /RdIm Do Q`);
  writeContent(lib, index, content, { pre: 1, post: 1, et: false }, boxes);
}

/** Default renderer (browser): pdf.js on a canvas, page content only, unrotated. */
export const browserRender: Renderer = async (pdf, index, dpi) => {
  if (typeof document === 'undefined') throw new Error('Rasterising a page needs a browser.');
  const page = await pdf.getPage(index + 1);
  const vp1 = page.getViewport({ scale: 1, rotation: 0 });
  const s = Math.min(dpi / 72, Math.sqrt(MAX_PIXELS / (vp1.width * vp1.height)));
  const vp = page.getViewport({ scale: s, rotation: 0 });
  const w = Math.max(1, Math.ceil(vp.width)), h = Math.max(1, Math.ceil(vp.height));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('This page is too large to rasterise.');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  await page.render({ canvas, viewport: vp, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
  const rgba = g.getImageData(0, 0, w, h).data;
  canvas.width = canvas.height = 0;
  return { width: w, height: h, rgba, m: vp.transform as unknown as Mat };
};
/** Default JPEG decoder (browser): the image's stored values, no colour management. */
export const browserJpeg: JpegDecoder = async (bytes) => {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return null;
  const bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d');
  if (!g) return null;
  g.drawImage(bmp, 0, 0);
  const out = { width: bmp.width, height: bmp.height, rgba: g.getImageData(0, 0, bmp.width, bmp.height).data };
  bmp.close();
  return out;
};

// ---- verification ---------------------------------------------------------------------------------------------
/** Re-read page `index` of the result: null if nothing survives under the boxes, else what does. */
export async function verifyPage(lib: PDFDocument, pdf: PDFDocumentProxy, index: number, boxes: Quad[]): Promise<string | null> {
  const ctx = lib.context;
  const pt = await analyzePage(lib, pdf, index);
  for (const u of pt.units) {
    if (!u.ok) return `the result could not be read back: ${u.reason}`;
    for (const s of u.shows) {
      if (s.meta.kind === 'type3') return 'text in a Type 3 font remains';
      if (glyphQuads(s).some((g) => g && boxes.some((b) => glyphHit(g, b)))) return 'a glyph under a box remains';
    }
    const res = resOf(lib, index, u);
    if (hasContentPattern(res, ctx)) return 'a tiling pattern that draws text or images remains';
    const w = walk(u.content, u.ctm0, res);
    for (const im of w.inlines) {
      if (boxes.some((b) => touches(mapPoly(im.ctm, unitSquare), b)) && !(await inlineClean(u.content, im, boxes, res, ctx))) return 'inline image data under a box remains';
    }
    const xo = res?.lookupMaybe(N('XObject'), PDFDict);
    for (const im of w.images) {
      if (!boxes.some((b) => touches(mapPoly(im.ctm, unitSquare), b))) continue;
      const s = xo?.lookup(N(im.name));
      if (!(s instanceof PDFStream) || !(await imageClean(s, im.ctm, boxes, ctx))) return 'image data under a box remains';
    }
  }
  const annots = lib.getPage(index).node.lookupMaybe(N('Annots'), PDFArray);
  for (const a of annots?.asArray() ?? []) {
    const d = a instanceof PDFRef ? ctx.lookup(a) : a;
    const r = d instanceof PDFDict ? d.lookupMaybe(N('Rect'), PDFArray) : undefined;
    if (!r || r.size() < 4) continue;
    const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => numOf(r.lookup(i), 0));
    if (boxes.some((b) => touches([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], b))) return 'an annotation under a box remains';
  }
  return null;
}

// ---- driver ---------------------------------------------------------------------------------------------------
const save = (lib: PDFDocument) => { dropUnreachable(lib); return lib.save({ updateFieldAppearances: false }); };

/** Redact pages of a PDF. Throws (with a user-presentable message) if a page could neither be edited nor
 *  rasterised with the guarantee; the input bytes are never modified. */
export async function redactPdf(bytes: Uint8Array, jobs: RedactPage[], opts: RedactOptions = {}): Promise<{ bytes: Uint8Array; report: RedactReport }> {
  const render = opts.render ?? browserRender, dpi = opts.dpi ?? DPI;
  const decodeJpeg = opts.decodeJpeg ?? browserJpeg;
  const own: { destroy(): Promise<void> }[] = []; // loading tasks we started (destroying one frees its document)
  const open = (b: Uint8Array) => { const t = pdfjsTask(b); own.push(t); return t.promise; };
  try {
    const pdf = opts.pdf ?? await open(bytes);
    const lib = await PDFDocument.load(bytes, { updateMetadata: false });
    const byPage = new Map<number, Quad[]>();
    for (const j of jobs) {
      const boxes = j.boxes.filter((b) => b.length >= 3 && b.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])));
      if (j.pageIndex < 0 || j.pageIndex >= lib.getPageCount() || !boxes.length) continue;
      byPage.set(j.pageIndex, [...(byPage.get(j.pageIndex) ?? []), ...boxes]);
    }
    const report: RedactReport = { boxes: 0, pages: [], fields: [], emptied: [], removedText: [], cleaned: [], fonts: [] };
    const fontHits = new Map<string, FontHit>();
    const reps = new Map<number, RedactPageReport>();
    const gone = new Set<string>();
    const hits = new Map<string, Set<number> | 'all'>();
    const pageTag = (i: number) => lib.getPage(i).ref.tag;
    const toRaster: number[] = [];
    for (const [index, boxes] of [...byPage].sort((a, b) => a[0] - b[0])) {
      const rep: RedactPageReport = { pageIndex: index, boxes: boxes.length, glyphs: 0, images: 0, inlineImages: 0, paths: 0, annots: 0, fields: [] };
      reps.set(index, rep);
      report.pages.push(rep);
      report.boxes += boxes.length;
      const a = removeAnnots(lib, index, boxes, gone);
      rep.annots = a.count; rep.fields = a.fields;
      report.emptied.push(...a.emptied);
      if (opts.forceRaster?.includes(index)) { rep.raster = 'requested'; toRaster.push(index); continue; }
      try {
        const plan = await planPage(lib, pdf, index, boxes, decodeJpeg, !!opts.keepGaps);
        report.removedText.push(...plan.removed);
        for (const [k, h] of plan.fontHits) {
          const e = fontHits.get(k);
          if (e) for (const [c, v] of h.codes) e.codes.set(c, v); else fontHits.set(k, h);
        }
        Object.assign(rep, plan.stats);
        applyPlan(lib, index, plan, boxes);
        hits.set(pageTag(index), plan.mcids);
      } catch (e) {
        if (!(e instanceof Fallback)) throw e;
        rep.raster = e.message;
        toRaster.push(index);
      }
    }
    if (opts.cleanDoc) report.cleaned = cleanDocument(lib);
    // read the edited pages back; pages that fail join the raster list
    let out = await save(lib);
    if (byPage.size > toRaster.length) {
      const lib2 = await PDFDocument.load(out, { updateMetadata: false });
      const pdf2 = await open(out);
      for (const [index, boxes] of byPage) {
        if (toRaster.includes(index)) continue;
        const why = await verifyPage(lib2, pdf2, index, boxes);
        if (why) { reps.get(index)!.raster = `check after editing failed: ${why}`; toRaster.push(index); }
      }
    }
    if (toRaster.length) {
      const lib3 = await PDFDocument.load(out, { updateMetadata: false });
      for (const index of toRaster) {
        await rasterPage(lib3, pdf, index, byPage.get(index)!, render, dpi);
        Object.assign(reps.get(index)!, { glyphs: 0, images: 0, inlineImages: 0, paths: 0 });
        hits.set(lib3.getPage(index).ref.tag, 'all');
      }
      cleanStruct(lib3, hits, gone);
      out = await save(lib3);
      const lib4 = await PDFDocument.load(out, { updateMetadata: false });
      const pdf4 = await open(out);
      for (const index of toRaster) {
        const why = await verifyPage(lib4, pdf4, index, byPage.get(index)!);
        if (why) throw new Error(`Redaction failed on page ${index + 1}: ${why}. Nothing was changed.`);
      }
    } else if (hits.size || gone.size) {
      const lib3 = await PDFDocument.load(out, { updateMetadata: false });
      cleanStruct(lib3, hits, gone);
      out = await save(lib3);
    }
    // fonts: empty the outlines only removed text used; keep the result only if every redacted page still passes
    if (fontHits.size && !opts.keepFonts) {
      const lib5 = await PDFDocument.load(out, { updateMetadata: false });
      report.fonts = await cleanFonts(lib5, await open(out), fontHits);
      if (report.fonts.some((f) => f.emptied)) {
        const o2 = await save(lib5);
        const lib6 = await PDFDocument.load(o2, { updateMetadata: false });
        const pdf6 = await open(o2);
        let clean = true;
        for (const [index, boxes] of byPage) if (await verifyPage(lib6, pdf6, index, boxes)) clean = false;
        if (clean) out = o2;
        else for (const f of report.fonts) f.emptied = false;
      }
    }
    report.fields = [...new Set(report.pages.flatMap((p) => p.fields))];
    report.emptied = [...new Set(report.emptied)].filter((f) => !report.fields.includes(f));
    return { bytes: out, report };
  } finally {
    for (const d of own) void d.destroy();
  }
}
