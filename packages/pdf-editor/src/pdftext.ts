// Low-level page-text plumbing for "rewrite" find/replace (see rewrite.ts).
//
// We never decode fonts ourselves. pdf.js already knows, for every glyph a page draws, its character code,
// Unicode value and advance width (operator list `showText` ops, with `fontExtraProperties`). What pdf.js does
// not give us is a way to edit the page, so we tokenize the page's real content stream as well and walk it with
// a small text-state interpreter. The k-th text-showing operator of the stream (Tj, TJ, ', ") is paired with
// the k-th `showText` of the operator list outside form XObjects, and every pair is checked: the glyphs' codes
// must reproduce the operand's bytes and the TJ numbers must agree. A page where anything disagrees is
// reported as not editable — callers never touch it.
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, StandardFontEmbedder, StandardFonts,
  decodePDFRawStream,
} from 'pdf-lib';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { mul } from './geom';
import type { Mat } from './geom';
import { pdfjs, sources } from './pdf';

// ---- public contract ------------------------------------------------------------------------------------
export interface GlyphInfo {
  code: number[];   // the bytes that select this glyph in a string operand for this font
  width: number;    // advance in 1/1000 text-space units (pdf.js glyph.width)
  fontChar: string; // the character pdf.js maps it to inside its loaded web font
  /** The font's /Widths gives this code 0 although the letter has a width (`width`, from the standard metrics):
   *  the 0 only stands for a code the document never draws. Whoever draws the glyph with this font must first
   *  write `width` into /Widths (writeWidths), as viewers advance a non-embedded font by /Widths. */
  fixWidth?: boolean;
}
export interface FontInfo {
  src: number;                     // index into `sources`
  css: string;                     // pdf.js loadedName (= TextItem.fontName; a CSS font-family once a page using it rendered)
  name: string;                    // BaseFont name, subset prefix included
  glyphs: Map<string, GlyphInfo>;  // Unicode of one glyph -> how to draw it; only glyphs actually seen in the document
  /** Where the font object lives: source page `page` (0-based); start from that page's /Resources, follow
   *  `forms` (XObject names, outermost first — after each step continue in that form's /Resources if it has
   *  one, else stay in the current resources), then /Font has the font under resource name `res`.
   *  `forms` is absent for fonts the page's own content uses (always preferred when there is one). */
  at: { page: number; res: string; forms?: string[] };
}

// ---- matrices -------------------------------------------------------------------------------------------
export type { Mat };
export { mul };
export const IDENT: Mat = [1, 0, 0, 1, 0, 0];

// ---- tokenizer --------------------------------------------------------------------------------------------
export type TokKind = 'num' | 'str' | 'name' | 'op' | 'kw' | '[' | ']' | '<<' | '>>' | '{' | '}' | 'img';
/** One lexical token. `s`..`e` is its byte range in the content, so anything we do not edit is copied verbatim. */
export interface Tok { k: TokKind; s: number; e: number; n?: number; b?: Uint8Array; v?: string }

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;
const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const hexVal = (c: number) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
const ascii = (d: Uint8Array, s: number, e: number) => { let r = ''; for (let i = s; i < e; i++) r += String.fromCharCode(d[i]); return r; };

/** Tokenize a content stream. Inline images (BI … ID … EI) become a single opaque 'img' token. */
export function tokenize(d: Uint8Array): Tok[] {
  const out: Tok[] = [];
  const n = d.length;
  let i = 0, biMark = -1, biStart = 0;
  while (i < n) {
    const c = d[i];
    if (WS[c]) { i++; continue; }
    if (c === 0x25) { while (i < n && d[i] !== 10 && d[i] !== 13) i++; continue; } // % comment
    const s = i;
    if (c === 0x28) { // literal string — same rules as pdf.js's Lexer.getString
      const bytes: number[] = [];
      let depth = 1;
      i++;
      while (i < n) {
        const ch = d[i++];
        if (ch === 0x5c) {
          if (i >= n) break;
          const x = d[i++];
          if (x === 0x6e) bytes.push(10);
          else if (x === 0x72) bytes.push(13);
          else if (x === 0x74) bytes.push(9);
          else if (x === 0x62) bytes.push(8);
          else if (x === 0x66) bytes.push(12);
          else if (x === 0x0d) { if (d[i] === 0x0a) i++; }
          else if (x === 0x0a) { /* line continuation */ }
          else if (x >= 0x30 && x <= 0x37) {
            let v = x & 15;
            if (d[i] >= 0x30 && d[i] <= 0x37) { v = (v << 3) + (d[i++] & 15); if (d[i] >= 0x30 && d[i] <= 0x37) v = (v << 3) + (d[i++] & 15); }
            bytes.push(v & 255);
          } else bytes.push(x);
        } else if (ch === 0x28) { depth++; bytes.push(ch); }
        else if (ch === 0x29) { if (--depth === 0) break; bytes.push(ch); }
        else bytes.push(ch);
      }
      out.push({ k: 'str', s, e: i, b: Uint8Array.from(bytes) });
      continue;
    }
    if (c === 0x3c) {
      if (d[i + 1] === 0x3c) { out.push({ k: '<<', s, e: i + 2 }); i += 2; continue; }
      const bytes: number[] = [];
      let hi = -1;
      i++;
      while (i < n && d[i] !== 0x3e) {
        const v = hexVal(d[i++]);
        if (v < 0) continue;
        if (hi < 0) hi = v; else { bytes.push((hi << 4) | v); hi = -1; }
      }
      if (hi >= 0) bytes.push(hi << 4);
      i++; // '>'
      out.push({ k: 'str', s, e: Math.min(i, n), b: Uint8Array.from(bytes) });
      continue;
    }
    if (c === 0x3e) {
      if (d[i + 1] === 0x3e) { out.push({ k: '>>', s, e: i + 2 }); i += 2; } else { out.push({ k: 'op', s, e: i + 1, v: '>' }); i++; }
      continue;
    }
    if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d) {
      out.push({ k: String.fromCharCode(c) as TokKind, s, e: i + 1 });
      i++;
      continue;
    }
    if (c === 0x2f) { // name
      i++;
      let v = '';
      while (i < n && !WS[d[i]] && !DELIM[d[i]]) {
        if (d[i] === 0x23 && hexVal(d[i + 1]) >= 0 && hexVal(d[i + 2]) >= 0) { v += String.fromCharCode((hexVal(d[i + 1]) << 4) | hexVal(d[i + 2])); i += 3; }
        else v += String.fromCharCode(d[i++]);
      }
      out.push({ k: 'name', s, e: i, v });
      continue;
    }
    while (i < n && !WS[d[i]] && !DELIM[d[i]]) i++;
    if (i === s) { i++; continue; } // stray delimiter (e.g. ')'): skip it
    const word = ascii(d, s, i);
    if (NUM_RE.test(word)) { out.push({ k: 'num', s, e: i, n: parseFloat(word) }); continue; }
    if (word === 'true' || word === 'false' || word === 'null') { out.push({ k: 'kw', s, e: i, v: word }); continue; }
    if (word === 'BI') { biMark = out.length; biStart = s; }
    else if (word === 'ID' && biMark >= 0) {
      // Inline image: the dictionary tokens since BI plus the binary data up to EI become one opaque token.
      const dict = out.splice(biMark + 1);
      out.pop(); // BI
      const end = inlineImageEnd(d, i, dict);
      out.push({ k: 'img', s: biStart, e: end });
      i = end; biMark = -1;
      continue;
    }
    out.push({ k: 'op', s, e: i, v: word });
  }
  return out;
}
/** End offset (exclusive, after "EI") of inline image data that starts right after the ID operator at `id`. */
function inlineImageEnd(d: Uint8Array, id: number, dict: Tok[]): number {
  const n = d.length;
  let p = id;
  if (p < n && WS[d[p]]) p++; // single white-space byte after ID
  const okEI = (q: number) => d[q] === 0x45 && d[q + 1] === 0x49 && (q + 2 >= n || WS[d[q + 2]] || DELIM[d[q + 2]]);
  // Unfiltered data has a computable length.
  const get = (...keys: string[]) => {
    for (let k = 0; k + 1 < dict.length; k++) if (dict[k].k === 'name' && keys.includes(dict[k].v!)) return dict[k + 1];
    return undefined;
  };
  const w = get('W', 'Width')?.n, h = get('H', 'Height')?.n;
  const filter = get('F', 'Filter');
  const im = get('IM', 'ImageMask');
  if (!filter && w && h) {
    const bpc = im?.v === 'true' ? 1 : get('BPC', 'BitsPerComponent')?.n ?? 8;
    const cs = get('CS', 'ColorSpace');
    const comps = im?.v === 'true' ? 1 : cs?.k === 'name' ? ({ G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4 } as Record<string, number>)[cs.v!] ?? 1 : 1;
    let q = p + Math.ceil((w * bpc * comps) / 8) * h;
    while (q < n && WS[d[q]]) q++;
    if (okEI(q)) return q + 2;
  }
  // Otherwise: the first "EI" delimited by white space and followed by plain-ASCII content.
  for (let q = p; q + 1 < n; q++) {
    if (!okEI(q) || (q > p && !WS[d[q - 1]])) continue;
    let plain = true;
    for (let k = q + 2; k < Math.min(n, q + 12); k++) if (d[k] > 0x7e || (d[k] < 0x20 && !WS[d[k]])) { plain = false; break; }
    if (plain) return q + 2;
  }
  return n;
}

// ---- fonts as seen from the PDF objects ---------------------------------------------------------------------
export interface FontMeta {
  kind: 'simple' | 'composite' | 'type3';
  vertical: boolean;
  identity: boolean; // Identity-H/V: 2-byte codes
  wscale: number;    // glyph.width -> text space (0.001, or FontMatrix[0] for Type 3)
  base: string;      // BaseFont
  key: string;       // canonical content key: equal keys = interchangeable font objects
  /** FontDescriptor /Ascent and /Descent as fractions of the font size (defaults 0.95 / -0.3 when absent; redact.ts glyph boxes) */
  asc: number; desc: number;
}
const metaCache = new WeakMap<PDFDict, FontMeta>();
function fontMeta(dict: PDFDict): FontMeta {
  let m = metaCache.get(dict);
  if (m) return m;
  const ctx = dict.context;
  const name = (k: string) => { const v = dict.lookup(PDFName.of(k)); return v instanceof PDFName ? v.decodeText() : ''; };
  const sub = name('Subtype');
  const enc = dict.lookup(PDFName.of('Encoding'));
  let vertical = false, identity = false;
  if (sub === 'Type0') {
    if (enc instanceof PDFName) { const e = enc.decodeText(); vertical = /-V$/.test(e); identity = /^Identity-[HV]$/.test(e); }
    else if (enc instanceof PDFStream) { const wm = enc.dict.lookup(PDFName.of('WMode')); vertical = wm instanceof PDFNumber && wm.asNumber() === 1; }
  }
  let wscale = 0.001;
  if (sub === 'Type3') {
    const fm = dict.lookup(PDFName.of('FontMatrix'));
    const a = fm instanceof PDFArray ? fm.lookup(0) : undefined;
    wscale = a instanceof PDFNumber ? a.asNumber() : 0.001;
  }
  // Vertical extent: the descriptor of the font (of its descendant for Type0), clamped to sane values.
  let desc0: PDFDict | undefined = dict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
  if (sub === 'Type0') {
    const df = dict.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray)?.lookup(0);
    if (df instanceof PDFDict) desc0 = df.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
  }
  const dnum = (k: string) => { const v = desc0?.lookup(PDFName.of(k)); return v instanceof PDFNumber ? v.asNumber() / 1000 : NaN; };
  const a0 = dnum('Ascent'), d0 = dnum('Descent');
  m = {
    kind: sub === 'Type0' ? 'composite' : sub === 'Type3' ? 'type3' : 'simple',
    vertical, identity, wscale, base: name('BaseFont') || '(unnamed)', key: canon(dict, ctx, new Set()),
    asc: Number.isFinite(a0) && a0 > 0.3 ? Math.min(a0, 1.5) : 0.95,
    desc: Number.isFinite(d0) && d0 < 0 ? Math.max(d0, -0.6) : -0.3,
  };
  metaCache.set(dict, m);
  return m;
}
/** Canonical content key of a font dictionary: equal keys = interchangeable font objects (any document). */
export const fontKey = (dict: PDFDict): string => fontMeta(dict).key;
/** Structural fingerprint of a PDF object (refs followed, stream data hashed). */
function canon(o: unknown, ctx: PDFDict['context'], seen: Set<unknown>, depth = 0): string {
  if (o instanceof PDFRef) {
    if (seen.has(o) || depth > 12) return 'R' + o.tag;
    seen.add(o);
    const r = canon(ctx.lookup(o), ctx, seen, depth + 1);
    seen.delete(o);
    return r;
  }
  if (o instanceof PDFRawStream) {
    const c = o.contents;
    let h = 0x811c9dc5;
    for (let i = 0; i < c.length; i++) h = Math.imul(h ^ c[i], 0x01000193);
    return `S${canon(o.dict, ctx, seen, depth + 1)}#${c.length}:${(h >>> 0).toString(16)}`;
  }
  if (o instanceof PDFDict) {
    const keys = o.keys().map((k) => k.asString()).sort();
    return '<<' + keys.map((k) => k + ' ' + canon(o.get(PDFName.of(k.slice(1))), ctx, seen, depth + 1)).join(' ') + '>>';
  }
  if (o instanceof PDFArray) return '[' + o.asArray().map((v) => canon(v, ctx, seen, depth + 1)).join(' ') + ']';
  return String(o);
}

// ---- pdf.js side --------------------------------------------------------------------------------------------
/** The fields of a pdf.js glyph object we rely on (present with fontExtraProperties: true). */
export interface PjGlyph { originalCharCode: number; unicode: string; fontChar: string; width: number; isSpace: boolean }
export interface PjShow { css: string; size: number; glyphs: (PjGlyph | number)[] }
/** pdf.js's view of one content stream: its text operators, and the form XObjects it paints, in order. */
export interface PjNode { shows: PjShow[]; forms: PjNode[] }

async function pdfjsTree(page: PDFPageProxy): Promise<PjNode> {
  const OPS = pdfjs.OPS;
  const ol = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
  const root: PjNode = { shows: [], forms: [] };
  const nodes: PjNode[] = [root];
  let css = '', size = 0;
  const stack: [string, number][] = [];
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    const cur = nodes[nodes.length - 1];
    if (fn === OPS.setFont) { css = a[0]; size = a[1]; }
    else if (fn === OPS.save) stack.push([css, size]);
    else if (fn === OPS.restore) { const t = stack.pop(); if (t) [css, size] = t; }
    else if (fn === OPS.paintFormXObjectBegin) {
      const n: PjNode = { shows: [], forms: [] };
      cur.forms.push(n); nodes.push(n); stack.push([css, size]);
    } else if (fn === OPS.paintFormXObjectEnd) {
      if (nodes.length > 1) nodes.pop();
      const t = stack.pop(); if (t) [css, size] = t;
    } else if (fn === OPS.showText) cur.shows.push({ css, size, glyphs: a[0] });
  }
  return root;
}
/** Every text operator pdf.js reports for a stream, including the forms it paints. */
export function pjShowsDeep(n: PjNode, out: PjShow[] = []): PjShow[] {
  out.push(...n.shows);
  for (const f of n.forms) pjShowsDeep(f, out);
  return out;
}

// ---- interpreter --------------------------------------------------------------------------------------------
export interface GlyphItem { g: true; code: number[]; u: string; w: number; fontChar: string; adv: number }
export interface NumItem { g: false; v: number; adv: number }
export type ShowItem = GlyphItem | NumItem;
/** One text-showing operator of a content stream, validated against pdf.js. */
export interface Show {
  b0: number; b1: number;          // byte range: first operand .. end of operator
  op: 'Tj' | 'TJ' | "'" | '"';
  aw: number; ac: number;          // operands of " (word / char spacing it sets)
  items: ShowItem[];               // glyphs and TJ numbers in order; adv = advance in text space (Th applied)
  css: string;                     // pdf.js loadedName
  res: string | null;              // font resource name (null: font came from an ExtGState)
  font: PDFDict;                   // the font dictionary the operator draws with
  fontAt: string[];                // XObject names (from the page) of the stream whose Tf selected the font
  meta: FontMeta;
  size: number; Tc: number; Tw: number; Th: number;
  rise: number;                    // Ts (text rise) in effect
  mode: number;                    // Tr (text render mode) in effect; 3 and 7 paint nothing
  M: Mat;                          // Tm × CTM at the start of the operator
  Tm: Mat; Tlm: Mat;              // text and text line matrices (text space, no CTM) at the start of the operator (redact.ts)
  carried: boolean;                // start point continues from the previous show op (no BT/Td/TD/Tm/T* in between)
  total: number;                   // total advance (text space)
}
/** One painted content stream: the page's own content, or one painting (Do) of a form XObject. A form painted
 *  twice gives two units (each with its own CTM and inherited state) sharing `form`. */
export interface Unit {
  ok: boolean;
  reason?: string;
  inherited?: boolean;             // failed only because an enclosing stream failed
  vertical?: boolean;              // failed because it shows text in a vertical (WMode 1) font
  form: PDFRef | null;             // the form XObject (null: the page's own content; also null for a direct, unreferenced form)
  stream: PDFStream | null;
  names: string[];                 // XObject resource names from the page down to this form ([] for the page)
  parent: Unit | null;
  ownRes: boolean;                 // has its own /Resources (the page always counts as having them)
  content: Uint8Array;
  shows: Show[];
  children: Unit[];
  pj: PjNode;
  /** CTM at the start of the stream (the form's /Matrix included); identity for the page. */
  ctm0: Mat;
}
export interface PageText {
  ok: boolean;                     // the page's own content validated
  reason?: string;
  content: Uint8Array;             // all content streams, decoded and joined the way pdf.js joins them
  shows: Show[];                   // the page's own text operators
  units: Unit[];                   // the page unit first, then every form painting, depth first
}

/** Decoded page content: every /Contents stream, each followed by a newline (as pdf.js concatenates them). */
export function pageContent(lib: PDFDocument, index: number): Uint8Array {
  const node = lib.getPage(index).node;
  const c = node.get(PDFName.of('Contents'));
  const list: unknown[] = [];
  const resolved = c instanceof PDFRef ? lib.context.lookup(c) : c;
  if (resolved instanceof PDFArray) for (let i = 0; i < resolved.size(); i++) list.push(resolved.lookup(i));
  else if (resolved) list.push(resolved);
  const parts: Uint8Array[] = [];
  for (const s of list) parts.push(streamBytes(s));
  const len = parts.reduce((a, p) => a + p.length + 1, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; out[o++] = 0x0a; }
  return out;
}
function streamBytes(s: unknown): Uint8Array {
  if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
  if (s instanceof PDFStream) return s.getContents();
  throw new Error('content is not a stream');
}

interface GS { ctm: Mat; Tc: number; Tw: number; Th: number; TL: number; Tfs: number; rise: number; Tr: number; res: string | null; font: PDFDict | null; fontAt: string[] }
const MAX_DEPTH = 12;

/** Tokenize, interpret and validate one page of a source, and every form XObject it paints. `src`: an index into
 *  `sources`, or a pdf.js document of the same file as `lib` (redact.ts reads files that are not sources). */
export async function analyzePage(lib: PDFDocument, src: number | PDFDocumentProxy, index: number): Promise<PageText> {
  const pj = await pdfjsTree(await (typeof src === 'number' ? sources[src].pdf : src).getPage(index + 1));
  const page: Unit = {
    ok: true, form: null, stream: null, names: [], parent: null, ownRes: true, content: new Uint8Array(0), shows: [], children: [], pj, ctm0: IDENT,
  };
  const units: Unit[] = [page];
  try { page.content = pageContent(lib, index); } catch (e) {
    page.ok = false;
    page.reason = `its content stream could not be decoded (${e instanceof Error ? e.message : e})`;
  }
  if (page.ok) {
    const gs: GS = { ctm: IDENT, Tc: 0, Tw: 0, Th: 1, TL: 0, Tfs: 0, rise: 0, Tr: 0, res: null, font: null, fontAt: [] };
    interpret(page, lib.getPage(index).node.Resources(), gs, units, new Map(), 0);
  }
  return { ok: page.ok, reason: page.reason, content: page.content, shows: page.shows, units };
}

function failUnit(u: Unit, reason: string, inherited = false) {
  u.ok = false; u.reason = reason; u.shows = []; u.inherited = inherited || undefined;
  for (const c of u.children) failUnit(c, 'the stream that paints it could not be matched up', true);
}

/** Interpret one content stream (recursing into the forms it paints) and validate it against pdf.js. */
function interpret(unit: Unit, resources: PDFDict | undefined, gs0: GS, all: Unit[], cssOf: Map<PDFDict, string>, depth: number): void {
  const content = unit.content, pj = unit.pj;
  const fail = (reason: string) => { failUnit(unit, reason); };
  const toks = tokenize(content);
  const sub = (k: string) => { const d = resources?.lookup(PDFName.of(k)); return d instanceof PDFDict ? d : undefined; };
  const fontDict = sub('Font'), gsDict = sub('ExtGState'), xoDict = sub('XObject');
  const lookupFont = (res: string): PDFDict | null => { const f = fontDict?.lookup(PDFName.of(res)); return f instanceof PDFDict ? f : null; };

  let gs: GS = { ...gs0 };
  const gstack: GS[] = [];
  let Tm: Mat = IDENT, Tlm: Mat = IDENT;
  let moved = true, formIdx = 0;
  const shows: Show[] = unit.shows;

  // Operand stack: values with the byte offset where each started.
  type Val = number | Uint8Array | string | Val[] | null | boolean | { dict: true };
  const stack: { v: Val; s: number }[] = [];
  const nest: { arr: Val[]; s: number; dict: boolean }[] = [];
  const pushVal = (v: Val, s: number) => { if (nest.length) nest[nest.length - 1].arr.push(v); else stack.push({ v, s }); };
  const num = (k: number) => { const x = stack[stack.length - k]?.v; return typeof x === 'number' ? x : NaN; };

  for (const t of toks) {
    switch (t.k) {
      case 'num': pushVal(t.n!, t.s); continue;
      case 'str': pushVal(t.b!, t.s); continue;
      case 'name': pushVal('/' + t.v, t.s); continue;
      case 'kw': pushVal(t.v === 'true' ? true : t.v === 'false' ? false : null, t.s); continue;
      case '[': case '<<': nest.push({ arr: [], s: t.s, dict: t.k === '<<' }); continue;
      case ']': case '>>': { const a = nest.pop(); if (a) pushVal(a.dict ? { dict: true } : a.arr, a.s); continue; }
      case '{': case '}': continue;
      case 'img': stack.length = 0; nest.length = 0; continue;
    }
    // operator
    const op = t.v!;
    nest.length = 0;
    switch (op) {
      case 'q': gstack.push({ ...gs }); break;
      case 'Q': { const g = gstack.pop(); if (g) gs = g; break; }
      case 'cm': if (stack.length >= 6) gs.ctm = mul([num(6), num(5), num(4), num(3), num(2), num(1)], gs.ctm); break;
      case 'BT': Tm = Tlm = IDENT; moved = true; break;
      case 'Tf': {
        const r = stack[stack.length - 2]?.v;
        gs.res = typeof r === 'string' ? r.slice(1) : null;
        gs.font = gs.res ? lookupFont(gs.res) : null;
        gs.fontAt = unit.names;
        gs.Tfs = num(1);
        break;
      }
      case 'Td': Tlm = Tm = mul([1, 0, 0, 1, num(2), num(1)], Tlm); moved = true; break;
      case 'TD': gs.TL = -num(1); Tlm = Tm = mul([1, 0, 0, 1, num(2), num(1)], Tlm); moved = true; break;
      case 'Tm': Tlm = Tm = [num(6), num(5), num(4), num(3), num(2), num(1)]; moved = true; break;
      case 'T*': Tlm = Tm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); moved = true; break;
      case 'TL': gs.TL = num(1); break;
      case 'Tc': gs.Tc = num(1); break;
      case 'Tw': gs.Tw = num(1); break;
      case 'Tz': gs.Th = num(1) / 100; break;
      case 'Ts': gs.rise = num(1); break;
      case 'Tr': gs.Tr = num(1); break;
      case 'gs': {
        const r = stack[stack.length - 1]?.v;
        const g = typeof r === 'string' && gsDict ? gsDict.lookup(PDFName.of(r.slice(1))) : undefined;
        const f = g instanceof PDFDict ? g.lookup(PDFName.of('Font')) : undefined;
        if (f instanceof PDFArray) {
          const fd = f.lookup(0), sz = f.lookup(1);
          gs.font = fd instanceof PDFDict ? fd : null; gs.res = null;
          if (sz instanceof PDFNumber) gs.Tfs = sz.asNumber();
        }
        break;
      }
      case 'Do': {
        const r = stack[stack.length - 1]?.v;
        if (typeof r !== 'string' || !xoDict) break;
        const name = r.slice(1);
        const raw = xoDict.get(PDFName.of(name));
        const xo = raw instanceof PDFRef ? xoDict.context.lookup(raw) : raw;
        if (!(xo instanceof PDFStream)) break;
        const st = xo.dict.lookup(PDFName.of('Subtype'));
        if (!(st instanceof PDFName) || st.decodeText() !== 'Form') break; // images: nothing to pair
        const node = pj.forms[formIdx++];
        if (!node) { fail('it paints more forms than pdf.js reports'); return; }
        const ownRes = xo.dict.lookup(PDFName.of('Resources'));
        const child: Unit = {
          ok: true, form: raw instanceof PDFRef ? raw : null, stream: xo, names: [...unit.names, name], parent: unit,
          ownRes: ownRes instanceof PDFDict, content: new Uint8Array(0), shows: [], children: [], pj: node, ctm0: IDENT,
        };
        unit.children.push(child);
        all.push(child);
        let cycle = false;
        for (let a: Unit | null = unit; a; a = a.parent) if (child.form && a.form === child.form) cycle = true;
        if (cycle || depth >= MAX_DEPTH) { failUnit(child, cycle ? 'the form paints itself' : 'forms are nested too deeply'); break; }
        try { child.content = streamBytes(xo); } catch (e) {
          failUnit(child, `its content stream could not be decoded (${e instanceof Error ? e.message : e})`);
          break;
        }
        const m = xo.dict.lookup(PDFName.of('Matrix'));
        const fm: Mat = m instanceof PDFArray && m.size() === 6
          ? (m.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0)) as Mat) : IDENT;
        child.ctm0 = mul(fm, gs.ctm);
        // A form without /Resources uses those of the stream that paints it (as pdf.js does).
        interpret(child, ownRes instanceof PDFDict ? ownRes : resources, { ...gs, ctm: mul(fm, gs.ctm) }, all, cssOf, depth + 1);
        break;
      }
      case 'Tj': case 'TJ': case "'": case '"': {
        let operands: Val[];
        let b0: number, aw = 0, ac = 0;
        if (op === '"') {
          if (stack.length < 3) { fail('a " operator has too few operands'); return; }
          aw = num(3); ac = num(2); b0 = stack[stack.length - 3].s;
          gs.Tw = aw; gs.Tc = ac;
        } else b0 = stack[stack.length - 1]?.s ?? t.s;
        const top = stack[stack.length - 1]?.v;
        if (op === 'TJ') operands = Array.isArray(top) ? top : [];
        else operands = top instanceof Uint8Array ? [top] : [];
        if (op === "'" || op === '"') { Tlm = Tm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); moved = true; }
        if (!gs.font && !gs.res) break; // pdf.js drops text shown before any font is set — so do we
        const pjs = pj.shows[shows.length];
        if (!pjs) { fail(`the content has more text operators than pdf.js reports (${pj.shows.length})`); return; }
        if (!gs.font) { fail(`font /${gs.res} is not in the resources`); return; }
        const meta = fontMeta(gs.font);
        if (meta.vertical) { fail('it has vertical text'); unit.vertical = true; return; }
        const prev = cssOf.get(gs.font);
        if (prev && prev !== pjs.css) { fail(`font /${gs.res ?? '?'} maps to two pdf.js fonts`); return; }
        cssOf.set(gs.font, pjs.css);
        if (Math.abs(pjs.size - gs.Tfs) > 1e-3) { fail(`font size differs from pdf.js (${gs.Tfs} vs ${pjs.size})`); return; }
        const items: ShowItem[] = [];
        let gi = 0;
        const G = pjs.glyphs;
        for (const el of operands) {
          if (typeof el === 'number') {
            if (op !== 'TJ') continue;
            const g = G[gi++];
            if (typeof g !== 'number' || Math.abs(g - el) > 1e-3) { fail('a TJ adjustment differs from pdf.js'); return; }
            items.push({ g: false, v: el, adv: (-el / 1000) * gs.Tfs * gs.Th });
          } else if (el instanceof Uint8Array) {
            const seg = alignString(el, G, gi, meta);
            if (!seg) { fail('glyph codes differ from pdf.js'); return; }
            for (const [g, code] of seg) {
              const sp = code.length === 1 && code[0] === 32;
              items.push({
                g: true, code, u: g.unicode ?? '', w: g.width, fontChar: g.fontChar ?? '',
                adv: (g.width * meta.wscale * gs.Tfs + gs.Tc + (sp ? gs.Tw : 0)) * gs.Th,
              });
            }
            gi += seg.length;
          }
        }
        if (gi !== G.length) { fail('pdf.js reports more glyphs than the operator shows'); return; }
        const total = items.reduce((a, it) => a + it.adv, 0);
        shows.push({
          b0, b1: t.e, op: op as Show['op'], aw, ac, items, css: pjs.css, res: gs.res, font: gs.font, fontAt: gs.fontAt, meta,
          size: gs.Tfs, Tc: gs.Tc, Tw: gs.Tw, Th: gs.Th, rise: gs.rise, mode: gs.Tr, M: mul(Tm, gs.ctm), Tm, Tlm, carried: !moved, total,
        });
        Tm = mul([1, 0, 0, 1, total, 0], Tm);
        moved = false;
        break;
      }
    }
    stack.length = 0;
  }
  if (shows.length !== pj.shows.length) { fail(`pdf.js reports ${pj.shows.length} text operators, the content has ${shows.length}`); return; }
  if (formIdx !== pj.forms.length) fail(`pdf.js reports ${pj.forms.length} painted forms, the content paints ${formIdx}`);
}

/** Pair the bytes of one string operand with pdf.js glyphs starting at G[from]. Returns [glyph, code bytes][] or null. */
function alignString(bytes: Uint8Array, G: (PjGlyph | number)[], from: number, meta: FontMeta): [PjGlyph, number[]][] | null {
  const out: [PjGlyph, number[]][] = [];
  if (meta.kind !== 'composite') {
    for (let i = 0; i < bytes.length; i++) {
      const g = G[from + i];
      if (!g || typeof g === 'number' || g.originalCharCode !== bytes[i]) return null;
      out.push([g, [bytes[i]]]);
    }
    return out;
  }
  // Composite font: code lengths come from its CMap. Identity-H/V is always 2 bytes; otherwise find the
  // (normally unique) split of the bytes into 1–4 byte big-endian codes equal to the glyphs' codes.
  const lens = meta.identity ? [2] : [1, 2, 3, 4];
  const solve = (p: number, k: number): boolean => {
    if (p === bytes.length) return true;
    const g = G[from + k];
    if (!g || typeof g === 'number') return false;
    for (const L of lens) {
      if (p + L > bytes.length) break;
      let v = 0;
      for (let j = 0; j < L; j++) v = v * 256 + bytes[p + j];
      if (v !== g.originalCharCode) continue;
      out.push([g, Array.from(bytes.subarray(p, p + L))]);
      if (solve(p + L, k + 1)) return true;
      out.pop();
    }
    return false;
  };
  return solve(0, 0) ? out : null;
}

// ---- font inventory -----------------------------------------------------------------------------------------
const fontCache = new Map<number, Promise<Map<string, FontInfo>>>();
const fontsNow = new Map<number, Map<string, FontInfo>>();
/** A font from a finished scan, without waiting (undefined until scanFonts(src) has resolved). */
export const knownFont = (src: number, key: string): FontInfo | undefined => fontsNow.get(src)?.get(key);
/** `text` as it must be typed for the browser to draw it with pdf.js's web font for this PDF font: pdf.js
 *  often moves a subset font's glyphs to private code points. Null if a letter is not in the font. */
export function displayText(font: FontInfo, text: string): string | null {
  let out = '';
  for (const ch of Array.from(text)) {
    const g = font.glyphs.get(ch);
    // pdf.js never draws a space through the web font (it only advances), so its fontChar for one is not reliable.
    if (/\s/.test(ch)) out += ch; else if (g) out += g.fontChar; else return null;
  }
  return out;
}
/** Scan every page of a source once (cached per src) and return its fonts keyed by `css`. */
export function scanFonts(src: number): Promise<Map<string, FontInfo>> {
  let p = fontCache.get(src);
  if (!p) { p = doScan(src); fontCache.set(src, p); p.then((m) => fontsNow.set(src, m), () => fontCache.delete(src)); }
  return p;
}

async function doScan(src: number): Promise<Map<string, FontInfo>> {
  const lib = await PDFDocument.load(sources[src].bytes, { updateMetadata: false });
  const fonts = new Map<string, FontInfo>();
  const keyOf = new Map<string, string>();          // css -> canonical font key
  const codeLen = new Map<string, number | null>(); // composite css -> consistent code length (null: varies)
  const extra: PjShow[] = [];                        // text we could not pair with the content (forms, failed pages)
  const add = (fi: FontInfo, u: string, info: GlyphInfo) => { if (u && !fi.glyphs.has(u)) fi.glyphs.set(u, info); };
  // Single-byte codes each font (by content key) draws, whatever Unicode they map to (or none).
  const drawn = new Map<string, Set<number>>();
  const drew = (css: string, code: number[]) => {
    const k = keyOf.get(css);
    if (k === undefined || code.length !== 1) return;
    let set = drawn.get(k);
    if (!set) drawn.set(k, (set = new Set()));
    set.add(code[0]);
  };
  for (let i = 0; i < sources[src].pdf.numPages; i++) {
    const a = await analyzePage(lib, src, i);
    for (const u of a.units) {
      if (!u.ok) { if (!u.inherited) extra.push(...pjShowsDeep(u.pj)); continue; }
      for (const s of u.shows) {
        if (s.meta.kind === 'type3' || !s.res) continue; // Type 3: not a web font; nothing to set text in
        let fi = fonts.get(s.css);
        const at = s.fontAt.length ? { page: i, res: s.res, forms: s.fontAt } : { page: i, res: s.res };
        if (!fi) {
          fi = { src, css: s.css, name: s.meta.base, glyphs: new Map(), at };
          fonts.set(s.css, fi);
          keyOf.set(s.css, s.meta.key);
        } else if (fi.at.forms && !s.fontAt.length) fi.at = at; // prefer a page-level location
        for (const it of s.items) {
          if (!it.g) continue;
          add(fi, it.u, { code: it.code, width: it.w, fontChar: it.fontChar });
          drew(s.css, it.code);
          if (s.meta.kind === 'composite') {
            const L = codeLen.get(s.css);
            codeLen.set(s.css, L === undefined || L === it.code.length ? it.code.length : null);
          } else codeLen.set(s.css, 1);
        }
      }
    }
  }
  // Glyphs pdf.js drew from fonts we know, outside the paired content: codes follow from the code length.
  for (const s of extra) {
    const fi = fonts.get(s.css), L = codeLen.get(s.css);
    if (!fi || !L) continue;
    for (const g of s.glyphs) {
      if (typeof g === 'number') continue;
      const code: number[] = [];
      for (let j = L - 1; j >= 0; j--) code.push(Math.floor(g.originalCharCode / 256 ** j) % 256);
      add(fi, g.unicode, { code, width: g.width, fontChar: g.fontChar });
      drew(s.css, code);
    }
  }
  // Interchangeable font objects (same dictionary, same font program — e.g. one copy per page) share glyphs.
  const groups = new Map<string, FontInfo[]>();
  for (const [css, fi] of fonts) { const k = keyOf.get(css)!; groups.set(k, [...(groups.get(k) ?? []), fi]); }
  const share = () => {
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const union = new Map<string, GlyphInfo>();
      for (const fi of list) for (const [u, g] of fi.glyphs) if (!union.has(u)) union.set(u, g);
      for (const fi of list) for (const [u, g] of union) if (!fi.glyphs.has(u)) fi.glyphs.set(u, g);
    }
  };
  // First the glyphs drawn anywhere with any copy of a font, so that what follows knows every code it draws.
  share();
  // A non-embedded standard font draws every letter of its encoding, not only the ones the document shows.
  for (const fi of fonts.values()) {
    try { await addEncodingGlyphs(lib, src, fi, drawn.get(keyOf.get(fi.css)!) ?? new Set()); } catch { /* keep the glyphs seen */ }
  }
  share();
  return fonts;
}

// ---- non-embedded standard fonts: the whole encoding ---------------------------------------------------------
/** The standard font a non-embedded BaseFont stands for (the 14 names and the usual Arial / Times New Roman /
 *  Courier New aliases); null for anything else, Symbol and ZapfDingbats included. */
export function standardFace(base: string): StandardFonts | null {
  const n = base.replace(/^[A-Z]{6}\+/, '').toLowerCase().replace(/[\s_,-]/g, '');
  const fam = /^(helvetica|arial)/.test(n) ? 'Helvetica' : /^times/.test(n) ? 'Times' : /^courier/.test(n) ? 'Courier' : null;
  if (!fam) return null;
  const rest = n.replace(/^(helvetica|arial|timesnewroman|timesroman|times|couriernew|courier)/, '').replace(/(psmt|mt|ps)$/, '').replace(/^ps/, '');
  if (!/^(|bold|italic|oblique|bolditalic|boldoblique|roman|regular|normal)$/.test(rest)) return null; // Arial Narrow, Black, …
  const b = rest.includes('bold'), i = /italic|oblique/.test(rest);
  const key = fam === 'Times' ? (b && i ? 'TimesRomanBoldItalic' : b ? 'TimesRomanBold' : i ? 'TimesRomanItalic' : 'TimesRoman')
    : `${fam}${b ? 'Bold' : ''}${i ? 'Oblique' : ''}`;
  return StandardFonts[key as keyof typeof StandardFonts] ?? null;
}
const STD_ENC = new Set(['WinAnsiEncoding', 'MacRomanEncoding', 'StandardEncoding']);
let nameToUni: Map<string, string> | null = null;
/** Unicode of a glyph name: the WinAnsi names (pdf-lib's table), uniXXXX and uXXXX[XX]. */
function glyphUnicode(name: string): string | null {
  if (!nameToUni) {
    nameToUni = new Map();
    const enc = StandardFontEmbedder.for(StandardFonts.Helvetica as never).encoding;
    for (const cp of [...enc.supportedCodePoints].sort((a, b) => a - b)) {
      const g = enc.encodeUnicodeCodePoint(cp).name;
      if (!nameToUni.has(g)) nameToUni.set(g, String.fromCodePoint(cp));
    }
  }
  const u = nameToUni.get(name);
  if (u) return u;
  const m = /^uni([0-9A-F]{4})$/.exec(name) ?? /^u([0-9A-F]{4,6})$/.exec(name);
  return m ? String.fromCodePoint(parseInt(m[1], 16)) : null;
}
/** The font dictionary a FontInfo's `at` names. */
function fontDictAt(lib: PDFDocument, at: FontInfo['at']): PDFDict | undefined {
  let res = lib.getPage(at.page).node.Resources();
  for (const n of at.forms ?? []) {
    const form = res?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.lookupMaybe(PDFName.of(n), PDFStream);
    if (!form) return undefined;
    res = form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? res;
  }
  return res?.lookupMaybe(PDFName.of('Font'), PDFDict)?.lookupMaybe(PDFName.of(at.res), PDFDict);
}
/** The fields of pdf.js's font object (fontExtraProperties) used below. */
interface PjFont { toFontChar?: Map<number, number>; differences?: Map<number, string> | string[]; defaultEncoding?: string[]; widths?: Record<number, number>; isSymbolicFont?: boolean }
/** For a simple font that is not embedded, whose BaseFont is a standard text font and whose encoding is a
 *  standard one (with /Differences applied): add every letter its 256 codes can show, with the code, the width
 *  (pdf.js's, which come from /Widths or the standard metrics; else the standard metrics) and the character
 *  pdf.js's own web font for it draws the glyph with.
 *
 *  Only letters the document never draws in this font get here (the glyphs drawn are already in the table).
 *  Some writers (Word, for one) put 0 in /Widths for every such unused code: that 0 is no width of the letter,
 *  so the letter gets its standard width and `fixWidth` (it is drawn only after /Widths is corrected). A 0 the
 *  standard metrics agree with is a real width, and so is a 0 of a code the document draws under another
 *  Unicode (/ToUnicode): that letter counts as missing. A code outside FirstChar..LastChar, or past the end of a
 *  short /Widths, would be drawn with /MissingWidth or 0, which is no width of the letter either: such codes stay
 *  out (the letter counts as missing). */
async function addEncodingGlyphs(lib: PDFDocument, src: number, fi: FontInfo, drawn: Set<number>): Promise<void> {
  const dict = fontDictAt(lib, fi.at);
  if (!dict) return;
  const nm = (d: PDFDict | undefined, k: string) => { const v = d?.lookup(PDFName.of(k)); return v instanceof PDFName ? v.decodeText() : undefined; };
  const sub = nm(dict, 'Subtype');
  if (sub !== 'Type1' && sub !== 'TrueType' && sub !== 'MMType1') return;
  const fd = dict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
  if (fd && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => fd.get(PDFName.of(k)))) return; // embedded
  const face = standardFace(nm(dict, 'BaseFont') ?? '');
  if (!face) return;
  const encV = dict.lookup(PDFName.of('Encoding'));
  if (encV instanceof PDFName) { if (!STD_ENC.has(encV.decodeText())) return; }
  else if (encV instanceof PDFDict) { const be = nm(encV, 'BaseEncoding'); if (be !== undefined && !STD_ENC.has(be)) return; if (be === undefined && sub !== 'Type1') return; }
  else if (encV !== undefined || sub !== 'Type1') return; // a Type 1 font without /Encoding uses StandardEncoding
  const page = await sources[src].pdf.getPage(fi.at.page + 1);
  let f: PjFont | undefined;
  try { f = page.commonObjs.get(fi.css) as PjFont; } catch { return; }
  if (!f?.toFontChar || !f.defaultEncoding || f.isSymbolicFont) return;
  const afm = StandardFontEmbedder.for(face as never).font;
  // With /Widths, a code outside FirstChar..LastChar has no width of its own: leave such codes out.
  const num = (k: string) => { const v = dict.lookup(PDFName.of(k)); return v instanceof PDFNumber ? v.asNumber() : undefined; };
  const hasW = !!dict.get(PDFName.of('Widths')), first = num('FirstChar') ?? 0, last = num('LastChar') ?? 255;
  const W = dict.lookup(PDFName.of('Widths'));
  const fileWidth = (code: number) => { const v = W instanceof PDFArray ? W.lookup(code - first) : undefined; return v instanceof PDFNumber ? v.asNumber() : undefined; };
  const diff = f.differences;
  for (let code = 0; code < 256; code++) {
    const name = (diff instanceof Map ? diff.get(code) : diff?.[code]) || f.defaultEncoding[code];
    if (!name || name === '.notdef' || (hasW && (code < first || code > last))) continue;
    const u = glyphUnicode(name);
    const fc = f.toFontChar.get(code);
    if (!u || fc === undefined || fi.glyphs.has(u) || (/\s/.test(u) && u !== ' ')) continue;
    const std = afm.getWidthOfGlyph(name);
    // /Widths too short for the code: viewers draw it with 0 or /MissingWidth, no width of the letter
    if (hasW && fileWidth(code) === undefined) continue;
    // A code the document draws (under whatever Unicode its /ToUnicode gives) keeps its 0: that is a real
    // width, and correcting it would move the text already there. Offered as another letter it is missing.
    if (hasW && fileWidth(code) === 0 && drawn.has(code)) continue;
    if (hasW && fileWidth(code) === 0) {
      // the placeholder 0 of an unused code: the standard width or nothing (never a guess)
      if (typeof std !== 'number') continue;
      fi.glyphs.set(u, { code: [code], width: std, fontChar: String.fromCodePoint(fc), ...(std > 0 ? { fixWidth: true } : null) });
      continue;
    }
    const width = f.widths?.[code] ?? std;
    if (typeof width !== 'number') continue;
    fi.glyphs.set(u, { code: [code], width, fontChar: String.fromCodePoint(fc) });
  }
}

/** Before drawing `glyphs` with the simple font `dict`: give every glyph marked `fixWidth` its width in the
 *  font's /Widths, where it is 0 (a code the document never drew, so no text already there changes). The array
 *  is replaced by a corrected copy (an indirect object), so a /Widths array other fonts may share stays as it is. */
const ownWidths = new WeakSet<PDFArray>(); // corrected copies made here: belong to one font, edited in place
export function writeWidths(dict: PDFDict, glyphs: Iterable<GlyphInfo>): void {
  const W = dict.lookup(PDFName.of('Widths'));
  const F = dict.lookup(PDFName.of('FirstChar'));
  if (!(W instanceof PDFArray)) return;
  const first = F instanceof PDFNumber ? F.asNumber() : 0;
  let copy: PDFArray | null = ownWidths.has(W) ? W : null;
  for (const g of glyphs) {
    if (!g.fixWidth || g.code.length !== 1) continue;
    const i = g.code[0] - first;
    if (i < 0 || i >= W.size()) continue;
    const v = (copy ?? W).lookup(i);
    if (!(v instanceof PDFNumber) || v.asNumber() !== 0) continue;
    if (!copy) {
      copy = dict.context.obj([]);
      for (let k = 0; k < W.size(); k++) copy.push(W.lookup(k) ?? PDFNumber.of(0));
    }
    copy.set(i, PDFNumber.of(g.width));
  }
  if (copy && copy !== W) { ownWidths.add(copy); dict.set(PDFName.of('Widths'), dict.context.register(copy)); }
}
