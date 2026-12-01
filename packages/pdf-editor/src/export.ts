// PDF export: turns the current document state into a PDF with pdf-lib.
//
// The source of pages[0] is the *base* document and is mutated in place, so its fillable form,
// outline, metadata etc. survive. Pages of other sources are copied in. Objects are drawn in the
// page's visible display space (y down) through the inverse of the pdf.js viewport transform.
import {
  PDFDocument, PDFPage, PDFFont, PDFImage, PDFName, PDFRef, PDFHexString, PDFString,
  PDFBool, PDFOperator, PDFForm, PDFField, StandardFonts, rgb, degrees,
  PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFSignature,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, moveTo, lineTo, appendBezierCurve,
  closePath, stroke, fill, fillAndStroke, setStrokingColor, setFillingColor, setLineWidth, setLineCap,
  setLineJoin, setGraphicsState, LineCapStyle, LineJoinStyle,
  PDFDict, PDFStream, PDFObjectCopier, PDFOperatorNames, beginText, endText, setFontAndSize,
  PDFArray, PDFNumber, PDFObject, translate, drawObject, PDFNull, PDFPageLeaf, PDFPageTree,
} from 'pdf-lib';
import type { Color, PDFWidgetAnnotation } from 'pdf-lib';
import type { PDFPageProxy } from 'pdfjs-dist';
import { fullSize, getPage, growOf, makeViewport, skewOf, sources, userSkew, viewSize } from './pdf';
import { getState } from './store';
import { fontKey, scanFonts, writeWidths } from './pdftext';
import type { FontInfo } from './pdftext';
import { apply, arrowHead, GLYPHS, GLYPH_STROKE, invert, localSize, mul } from './geom';
import type { Mat } from './geom';
import { baselineAt, CSS_FONT, TEXT_ASC, TEXT_PAD } from './types';
import type { DocState, FontName, Obj, OutlineNode, PageRec } from './types';
import { docCan, fontBytes, getFontkit, isStandard, knownFace, needsShaping, parsedFont, runFamily, runKerning, textFace, textRuns } from './fonts';
import type { EmbFont, StdFont, TextRun } from './fonts';
import { displayText } from './pdftext';
import { fittedItems } from './decorMeasure';
import { drawDecor } from './decorExport';
import { dropUnreachable } from './redact';
import { applyAnnotMarks, hasMarks, tagAnnots, untagAnnots } from './annots';
import { carryCalcs, finishForms, setCalcValues, sourceCalcForms } from './formExport';
import { caretAnnot } from './caret';
import { dropSignatureLeftovers, isSignedField } from './sign';

const KAPPA = 0.5522847498;

// ---- small helpers ----------------------------------------------------------
const warn = (what: string, e: unknown) => console.warn(`[export] ${what}:`, e);

function hexColor(hex: string | undefined): Color {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return rgb(0, 0, 0);
  const n = parseInt(m[1], 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}
const comps = (hex: string) => { const c = hexColor(hex) as { red: number; green: number; blue: number }; return [c.red, c.green, c.blue]; };

/** Axis-aligned user-space rect of a display-space rect. */
function userRect(inv: Mat, x: number, y: number, w: number, h: number) {
  const [x0, y0] = apply(inv, x, y), [x1, y1] = apply(inv, x + w, y + h);
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

function dataUrlBytes(url: string): Uint8Array {
  const i = url.indexOf(',');
  const bin = atob(url.slice(i + 1));
  const out = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out;
}

const STD: Record<StdFont, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  // regular, bold, italic, bold-italic
  Helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  Times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  Courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

/** Per-export caches and shared state. */
interface Ctx {
  out: PDFDocument;
  fonts: Map<string, PDFFont>;
  images: Map<string, PDFImage>;
  pageRefs: PDFRef[];             // final page order
  /** Output page of each page of the whole document (a link's page number counts in it); null = not exported. */
  linkRefs: (PDFRef | null)[];
  radios: Map<string, PDFRadioGroup>; // obj name -> group
  usedNames: Set<string> | null;  // field names in the output form (lazy)
  hlGS: Map<PDFPage, PDFName>;
  // fonts taken from source documents (Obj.pf)
  base: number;                    // source the output document was loaded from
  curSrc: number;                  // source of the page being drawn
  fontLibs: Map<number, PDFDocument>;
  fontRefs: Map<string, PDFRef>;   // `${src}:${key}` -> font object copied into the output
  pageFonts: Map<PDFPage, Map<string, PDFName>>;
  skewedAnnots: Set<PDFDict>;      // source annotations already moved by applySkew
  annotUse: Map<PDFDict, number>;  // annotation dict -> number of output pages listing it
  made: Map<string, PDFField>;     // Inkvero field object id -> its field (formExport.ts)
}

async function getFont(ctx: Ctx, o: Obj): Promise<PDFFont> {
  const name: StdFont = isStandard(o.font) ? o.font : 'Helvetica';
  const std = STD[name][(o.bold ? 1 : 0) + (o.italic ? 2 : 0)];
  let f = ctx.fonts.get(std);
  if (!f) { f = await ctx.out.embedFont(std); ctx.fonts.set(std, f); }
  return f;
}
async function getImage(ctx: Ctx, url: string): Promise<PDFImage> {
  let img = ctx.images.get(url);
  if (!img) {
    const bytes = dataUrlBytes(url);
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50; // sniff, don't trust the MIME type
    img = isPng ? await ctx.out.embedPng(bytes) : await ctx.out.embedJpg(bytes);
    ctx.images.set(url, img);
  }
  return img;
}

// ---- path builders (display coordinates) --------------------------------------
const rectPath = (x: number, y: number, w: number, h: number) =>
  [moveTo(x, y), lineTo(x + w, y), lineTo(x + w, y + h), lineTo(x, y + h), closePath()];
function ellipsePath(cx: number, cy: number, rx: number, ry: number) {
  const kx = rx * KAPPA, ky = ry * KAPPA;
  return [
    moveTo(cx + rx, cy),
    appendBezierCurve(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry),
    appendBezierCurve(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy),
    appendBezierCurve(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry),
    appendBezierCurve(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy),
    closePath(),
  ];
}
function polyPath(pts: number[]) {
  const ops = [moveTo(pts[0], pts[1])];
  for (let i = 2; i + 1 < pts.length; i += 2) ops.push(lineTo(pts[i], pts[i + 1]));
  if (pts.length <= 2) ops.push(lineTo(pts[0], pts[1])); // single point: round cap draws a dot
  return ops;
}
const roundStroke = (color: string, w: number) =>
  [setStrokingColor(hexColor(color)), setLineWidth(w), setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round)];

/** Fill and/or stroke a closed path; stroke is kept inside the bbox (path inset by stroke/2). */
function paintBox(o: Obj, path: (x: number, y: number, w: number, h: number) => PDFOperator[]): PDFOperator[] {
  const s = o.stroke > 0 ? o.stroke : 0;
  const doFill = !!o.fill, doStroke = s > 0;
  if (!doFill && !doStroke) return [];
  const ins = Math.min(s / 2, o.w / 2, o.h / 2);
  const ops: PDFOperator[] = [];
  if (doFill) ops.push(setFillingColor(hexColor(o.fill)));
  if (doStroke) ops.push(setStrokingColor(hexColor(o.color)), setLineWidth(s), setLineJoin(LineJoinStyle.Miter));
  ops.push(...path(o.x + ins, o.y + ins, Math.max(0, o.w - 2 * ins), Math.max(0, o.h - 2 * ins)));
  ops.push(doFill && doStroke ? fillAndStroke() : doFill ? fill() : stroke());
  return ops;
}

/** Operators moving from display space into the object's local (rotated) box, y down. */
function localOps(o: Obj): PDFOperator[] {
  const { lw, lh } = localSize(o);
  const r = (((o.rot % 360) + 360) % 360) * Math.PI / 180;
  const cos = Math.round(Math.cos(r) * 1e9) / 1e9, sin = Math.round(Math.sin(r) * 1e9) / 1e9;
  return [
    concatTransformationMatrix(1, 0, 0, 1, o.x + o.w / 2, o.y + o.h / 2),
    concatTransformationMatrix(cos, sin, -sin, cos, 0, 0),
    concatTransformationMatrix(1, 0, 0, 1, -lw / 2, -lh / 2),
  ];
}

// ---- text ------------------------------------------------------------------------
const textLines = (o: Obj) => (o.text ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').split('\n');

function canEncode(font: PDFFont, lines: string[]) {
  try { for (const l of lines) font.encodeText(l); return true; } catch { return false; }
}

/** Raster fallback for text no font of ours can write, drawn run by run in the faces the editor shows (ObjView),
 *  on the same baselines. `doc`: the object's document font, for its runs. Browser only (needs a canvas). */
async function rasterText(o: Obj, runs: TextRun[][], asc: number, doc: FontInfo | null): Promise<Uint8Array> {
  const { lw, lh } = localSize(o);
  const S = 4;
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.ceil(lw * S)); cv.height = Math.max(1, Math.ceil(lh * S));
  const g = cv.getContext('2d');
  if (!g) throw new Error('no 2d canvas');
  g.scale(S, S);
  g.fillStyle = /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : '#000000';
  g.textBaseline = 'alphabetic';
  const style = `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${o.size}px `;
  for (let i = 0; i < runs.length; i++) {
    let x = TEXT_PAD.x;
    for (const r of runs[i]) {
      const text = (r.face === null && doc && displayText(doc, r.text)) || r.text;
      g.font = style + runFamily(o, r.face);
      g.fontKerning = runKerning(o, r.face); // as the editor shows it (ObjView)
      // a web font the editor has not needed yet: load it, or the canvas draws a stand-in
      if (!isStandard(r.face ?? knownFace(o.font))) await document.fonts?.load?.(g.font, text).catch(() => undefined);
      g.fillText(text, x, baselineAt(o, i, asc));
      x += g.measureText(text).width;
    }
  }
  return dataUrlBytes(cv.toDataURL('image/png'));
}

// ---- text in a face shipped with the app (fonts.ts), embedded as a subset ----------------------
const fontkitOn = new WeakSet<PDFDocument>();
/** Six capital letters from a hash: the subset tag in front of an embedded font's name. */
function subsetTag(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h >>>= 0;
  let t = '';
  for (let i = 0; i < 6; i++, h = Math.floor(h / 26)) t += String.fromCharCode(65 + (h % 26));
  return t;
}
/** `face` in the object's weight and slant, embedded once per export; null when it lacks a letter of `lines`
 *  or the text needs shaping (then the object becomes a picture). */
async function embeddedFont(ctx: Ctx, face: EmbFont, o: Obj, lines: string[]): Promise<PDFFont | null> {
  if (lines.some(needsShaping)) return null;
  const fk = await parsedFont(face, o.bold, o.italic);
  for (const l of lines) for (const ch of l) if (!fk.hasGlyphForCodePoint(ch.codePointAt(0)!)) return null;
  const key = `${face}|${o.bold ? 'b' : ''}${o.italic ? 'i' : ''}`;
  let f = ctx.fonts.get(key);
  if (!f) {
    if (!fontkitOn.has(ctx.out)) { ctx.out.registerFontkit(await getFontkit()); fontkitOn.add(ctx.out); }
    // The tag depends on the document's text, so different subsets of one face rarely share a name.
    const all = getState().doc.objs.filter((v) => v.type === 'text' && v.bold === o.bold && v.italic === o.italic && textFace(v.font, v.text ?? '') === face);
    const { decor } = getState().doc; // its letters go into the same subsets
    const tag = subsetTag(key + '\n' + all.map((v) => v.text).join('\n') + (decor ? JSON.stringify(decor) : ''));
    f = await ctx.out.embedFont(await fontBytes(face, o.bold, o.italic), { subset: true, customName: `${tag}+${fk.postscriptName ?? face.replace(/ /g, '')}` });
    ctx.fonts.set(key, f);
  }
  return f;
}

// ---- text in a font taken from a source document (Obj.pf) -----------------------------
const outFontCache = new WeakMap<PDFDocument, Map<string, PDFRef>>();
/** Font objects the output pages name in their own resources, by content key (fontKey), built once per export. */
function outFonts(ctx: Ctx): Map<string, PDFRef> {
  let m = outFontCache.get(ctx.out);
  if (m) return m;
  m = new Map();
  for (const pref of ctx.pageRefs) {
    const node = ctx.out.context.lookup(pref);
    for (const [, v] of (node instanceof PDFPageLeaf ? node.Resources() : undefined)?.lookupMaybe(PDFName.of('Font'), PDFDict)?.entries() ?? []) {
      const d = v instanceof PDFRef ? ctx.out.context.lookup(v) : undefined;
      if (v instanceof PDFRef && d instanceof PDFDict) { const key = fontKey(d); if (!m.has(key)) m.set(key, v); }
    }
  }
  outFontCache.set(ctx.out, m);
  return m;
}
/** Resource name under which `page` can use that font, adding it to the page if needed. */
async function docFont(ctx: Ctx, page: PDFPage, pf: NonNullable<Obj['pf']>): Promise<{ name: PDFName; info: FontInfo } | null> {
  const info = (await scanFonts(pf.src)).get(pf.key);
  if (!info || !sources[pf.src]) return null;
  const k = `${pf.src}:${pf.key}`;
  const mine = ctx.pageFonts.get(page) ?? new Map<string, PDFName>();
  ctx.pageFonts.set(page, mine);
  let name = mine.get(k);
  if (!name) {
    let lib = ctx.fontLibs.get(pf.src);
    if (!lib) { lib = await PDFDocument.load(sources[pf.src].bytes, { updateMetadata: false }); ctx.fontLibs.set(pf.src, lib); }
    const F = PDFName.of('Font');
    // The font may be reachable only through form XObjects: walk down to the resources that name it.
    let res = lib.getPage(info.at.page).node.Resources();
    for (const n of info.at.forms ?? []) {
      const form = res?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.lookupMaybe(PDFName.of(n), PDFStream);
      if (!form) return null;
      res = form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? res; // a form without resources uses its painter's
    }
    const raw = res?.lookupMaybe(F, PDFDict)?.get(PDFName.of(info.at.res));
    if (!raw) return null;
    const obj = raw instanceof PDFRef ? lib.context.lookup(raw) : raw;
    if (!(obj instanceof PDFDict)) return null;
    // The page may already carry this font: the very same object, or another copy of the same font (one per
    // page, or the copy made when the page was copied in from its source). Reuse it rather than add one more.
    const want = fontKey(obj);
    const same = (v: PDFObject | undefined) => {
      const d = v instanceof PDFRef ? ctx.out.context.lookup(v) : v;
      return d instanceof PDFDict && fontKey(d) === want;
    };
    for (const [n, v] of page.node.Resources()?.lookupMaybe(F, PDFDict)?.entries() ?? []) {
      if ((pf.src === ctx.base && ctx.curSrc === ctx.base && v === raw) || same(v)) { name = n; break; }
    }
    if (!name) {
      let ref = ctx.fontRefs.get(k);
      // The output was loaded from the base source, so a font object of that file is already in it.
      if (!ref && pf.src === ctx.base && raw instanceof PDFRef && same(raw)) ref = raw;
      // Another output page may carry a copy of it (pages copied in from a source other than the base).
      ref ??= outFonts(ctx).get(want);
      if (!ref) { ref = ctx.out.context.register(PDFObjectCopier.for(lib.context, ctx.out.context).copy(obj)); outFonts(ctx).set(want, ref); }
      ctx.fontRefs.set(k, ref);
      name = page.node.newFontDictionary('InkDoc', ref);
    }
    mine.set(k, name);
  }
  return { name, info };
}
let spaceCtx: CanvasRenderingContext2D | null | undefined;
/** Width the editor gives a space in a font that has no space glyph, in 1/1000 em: the fallback font's space. */
function fallbackSpace(o: Obj): number {
  if (typeof document === 'undefined') return 300;
  spaceCtx ??= document.createElement('canvas').getContext('2d');
  if (!spaceCtx) return 300;
  spaceCtx.font = `100px ${CSS_FONT[o.font] ?? CSS_FONT.Helvetica}`;
  return spaceCtx.measureText(' ').width * 10;
}
/** A line as a TJ operand in the document font's own character codes, or null if a letter is missing. */
function encodeDocLine(ctx: Ctx, info: FontInfo, line: string, o: Obj) {
  const parts: (PDFHexString | number)[] = [];
  let hex = '';
  const flush = () => { if (hex) { parts.push(PDFHexString.of(hex)); hex = ''; } };
  for (const ch of Array.from(line)) {
    const g = info.glyphs.get(ch);
    if (g) hex += g.code.map((b) => b.toString(16).padStart(2, '0')).join('');
    else if (ch === ' ') { flush(); parts.push(-fallbackSpace(o)); }
    else return null;
  }
  flush();
  return PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [ctx.out.context.obj(parts)]);
}
/** Advance of `text` in the document font as encodeDocLine draws it, in points. */
function docWidth(info: FontInfo, text: string, o: Obj): number {
  let w = 0;
  for (const ch of Array.from(text)) w += info.glyphs.get(ch)?.width ?? (ch === ' ' ? fallbackSpace(o) : 0);
  return (w * o.size) / 1000;
}

// ---- per object ----------------------------------------------------------------------
async function drawObj(ctx: Ctx, page: PDFPage, o: Obj, inv: Mat, pageRot: number) {
  const push = (...ops: PDFOperator[]) => page.pushOperators(...ops);
  const begin = () => push(pushGraphicsState(), concatTransformationMatrix(...inv));
  const end = () => push(popGraphicsState());
  const { lw, lh } = localSize(o);

  switch (o.type) {
    case 'whiteout': {
      if (o.w <= 0 || o.h <= 0) return;
      begin(); push(setFillingColor(hexColor(o.fill || '#ffffff')), ...rectPath(o.x, o.y, o.w, o.h), fill()); end();
      return;
    }
    case 'rect': case 'ellipse': {
      const ops = paintBox(o, o.type === 'rect' ? rectPath : (x, y, w, h) => ellipsePath(x + w / 2, y + h / 2, w / 2, h / 2));
      if (ops.length) { begin(); push(...ops); end(); }
      return;
    }
    case 'highlight': {
      let gs = ctx.hlGS.get(page);
      if (!gs) {
        gs = page.node.newExtGState('GS', ctx.out.context.obj({ Type: 'ExtGState', ca: 0.4, CA: 0.4, BM: 'Multiply' }));
        ctx.hlGS.set(page, gs);
      }
      begin(); push(setGraphicsState(gs), setFillingColor(hexColor(o.color)), ...rectPath(o.x, o.y, o.w, o.h), fill()); end();
      return;
    }
    case 'underline': case 'strike': {
      if (o.stroke <= 0) return;
      // underline: stroke sits on the inside of the bbox bottom edge; strike: through the middle.
      const y = o.type === 'strike' ? o.y + o.h / 2 : o.y + o.h - Math.min(o.stroke / 2, o.h / 2);
      begin(); push(setStrokingColor(hexColor(o.color)), setLineWidth(o.stroke), setLineCap(LineCapStyle.Butt),
        moveTo(o.x, y), lineTo(o.x + o.w, y), stroke()); end();
      return;
    }
    case 'line': case 'arrow': {
      const p = o.pts;
      if (!p || p.length < 4 || o.stroke <= 0) return;
      begin();
      push(...roundStroke(o.color, o.stroke));
      if (o.type === 'arrow') {
        const a = arrowHead(p, o.stroke);
        push(moveTo(p[0], p[1]), lineTo(a.base[0], a.base[1]), stroke());
        push(setFillingColor(hexColor(o.color)), moveTo(a.tip[0], a.tip[1]), lineTo(a.left[0], a.left[1]),
          lineTo(a.right[0], a.right[1]), closePath(), fill());
      } else push(moveTo(p[0], p[1]), lineTo(p[2], p[3]), stroke());
      end();
      return;
    }
    case 'freehand': {
      if (!o.pts || o.pts.length < 2 || o.stroke <= 0) return;
      begin(); push(...roundStroke(o.color, o.stroke), ...polyPath(o.pts), stroke()); end();
      return;
    }
    case 'check': {
      const g = GLYPHS[o.glyph ?? 'check'] ?? GLYPHS.check;
      const m = Math.min(lw, lh);
      begin(); push(...localOps(o));
      if (g.lines) {
        push(...roundStroke(o.color, GLYPH_STROKE * m));
        for (const l of g.lines) push(...polyPath(l.map((v, i) => v * (i % 2 ? lh : lw))), stroke());
      }
      if (g.dot) {
        const [cx, cy, r] = g.dot;
        push(setFillingColor(hexColor(o.color)), ...ellipsePath(cx * lw, cy * lh, r * m, r * m), fill());
      }
      end();
      return;
    }
    case 'image': {
      if (!o.src || lw <= 0 || lh <= 0) return;
      const img = await getImage(ctx, o.src);
      begin(); push(...localOps(o), concatTransformationMatrix(1, 0, 0, -1, 0, lh));
      page.drawImage(img, { x: 0, y: 0, width: lw, height: lh });
      end();
      return;
    }
    case 'text': {
      const lines = textLines(o);
      if (!lines.some((l) => l.trim())) return;
      // A document font (replaced or lifted text) keeps the document's own typeface where it has the letters.
      const df = o.pf ? await docFont(ctx, page, o.pf).catch((e) => { warn('document font', e); return null; }) : null;
      // Runs of one face each, as the editor shows them (fonts.ts textRuns), on the same baselines.
      const runs = lines.map((l) => textRuns(o.font, l, df ? (ch) => docCan(df.info, ch) : undefined));
      const asc = df ? o.pf!.asc : TEXT_ASC[knownFace(o.font)];
      const faces = new Map<FontName, PDFFont | null>();
      for (const r of runs.flat()) if (r.face !== null) faces.set(r.face, null);
      for (const face of faces.keys()) {
        const texts = runs.flat().filter((r) => r.face === face).map((r) => r.text);
        const font = isStandard(face) ? await getFont(ctx, { ...o, font: face }) : await embeddedFont(ctx, face, o, texts);
        faces.set(face, font && canEncode(font, texts) ? font : null);
      }
      if ([...faces.values()].includes(null)) {
        // a letter no face of ours has (CJK, emoji), or text that needs shaping: the object as a picture
        const png = await ctx.out.embedPng(await rasterText(o, runs, asc, df?.info ?? null));
        begin(); push(...localOps(o), concatTransformationMatrix(1, 0, 0, -1, 0, lh));
        page.drawImage(png, { x: 0, y: 0, width: lw, height: lh });
        end();
        return;
      }
      const color = hexColor(o.color);
      begin(); push(...localOps(o));
      if (df && runs.some((line) => line.some((r) => r.face === null))) {
        // letters the source document never drew in this font: its /Widths must give them their width first
        const dict = page.node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict)?.lookupMaybe(df.name, PDFDict);
        const used = runs.flat().filter((r) => r.face === null).flatMap((r) => Array.from(r.text)).map((ch) => df.info.glyphs.get(ch)).filter((g) => !!g);
        if (dict) writeWidths(dict, used);
      }
      runs.forEach((line, i) => {
        const y = baselineAt(o, i, asc);
        let x = 0; // each run starts where the one before ends, by its advance in its own font
        for (const r of line) {
          if (r.face === null) {
            push(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, TEXT_PAD.x + x, y),
              beginText(), setFillingColor(color), setFontAndSize(df!.name, o.size), encodeDocLine(ctx, df!.info, r.text, o)!, endText(), popGraphicsState());
            x += docWidth(df!.info, r.text, o);
          } else {
            const font = faces.get(r.face)!;
            push(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, TEXT_PAD.x + x, y));
            page.drawText(r.text, { x: 0, y: 0, size: o.size, font, color });
            push(popGraphicsState());
            x += font.widthOfTextAtSize(r.text, o.size);
          }
        }
      });
      end();
      return;
    }
    case 'link': {
      const t = (o.text ?? '').trim();
      if (!t || o.w <= 0 || o.h <= 0) return;
      const r = userRect(inv, o.x, o.y, o.w, o.h);
      const c = ctx.out.context;
      const dict: Record<string, unknown> = {
        Type: 'Annot', Subtype: 'Link', Rect: [r.x, r.y, r.x + r.w, r.y + r.h], Border: [0, 0, 0], F: 4,
      };
      if (/^\d+$/.test(t)) {
        // The number counts pages of the whole document; a target left out of a partial export: no link at all.
        const n = Math.min(Math.max(parseInt(t, 10), 1), ctx.linkRefs.length);
        const target = ctx.linkRefs[n - 1];
        if (!target) return;
        dict.Dest = [target, 'XYZ', null, null, null];
      } else {
        const url = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : /^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(t) ? 'mailto:' + t : 'https://' + t;
        dict.A = { Type: 'Action', S: 'URI', URI: PDFString.of(url) };
      }
      page.node.addAnnot(c.register(c.obj(dict as never)));
      return;
    }
    case 'note': {
      const r = userRect(inv, o.x, o.y, o.w, o.h);
      const c = ctx.out.context;
      // Appearance: drawn in display coords through `inv`, BBox = the user-space rect, so it shows upright.
      const s = Math.min(o.w, o.h), x = o.x, y = o.y;
      const ap = c.formXObject([
        concatTransformationMatrix(...inv),
        setFillingColor(hexColor(o.color)), setStrokingColor(rgb(0.25, 0.25, 0.25)), setLineWidth(0.75),
        ...rectPath(x + 0.5, y + 0.5, o.w - 1, o.h - 1), fillAndStroke(),
        setLineWidth(Math.max(0.75, s * 0.06)), setLineCap(LineCapStyle.Round),
        ...[0.32, 0.5, 0.68].flatMap((f) => [moveTo(x + o.w * 0.22, y + o.h * f), lineTo(x + o.w * 0.78, y + o.h * f)]), stroke(),
      ], { BBox: c.obj([r.x, r.y, r.x + r.w, r.y + r.h]), Resources: c.obj({}) });
      const annot = c.obj({
        Type: 'Annot', Subtype: 'Text', Rect: [r.x, r.y, r.x + r.w, r.y + r.h],
        Contents: PDFHexString.fromText(o.text ?? ''), T: PDFHexString.fromText('Note'),
        Name: 'Comment', C: comps(o.color), F: 4, Open: false, AP: { N: c.register(ap) },
      } as never);
      page.node.addAnnot(c.register(annot));
      return;
    }
    case 'field':
      addField(ctx, page, o, inv, pageRot);
      return;
    case 'caret':
      caretAnnot(ctx.out, page, o, inv);
      return;
  }
}

// ---- user-created form fields -----------------------------------------------------------
function uniqueName(ctx: Ctx, wanted: string): string {
  const form = ctx.out.getForm();
  if (!ctx.usedNames) ctx.usedNames = new Set(form.getFields().map((f) => f.getName()));
  const base = (wanted || 'field').replace(/\./g, '_');
  let n = base, k = 2;
  while (ctx.usedNames.has(n)) n = `${base}_${k++}`;
  ctx.usedNames.add(n);
  return n;
}

function addField(ctx: Ctx, page: PDFPage, o: Obj, inv: Mat, pageRot: number) {
  try {
    const form = ctx.out.getForm();
    const r = userRect(inv, o.x, o.y, o.w, o.h);
    const opts = {
      x: r.x, y: r.y, width: r.w, height: r.h, borderWidth: 1, borderColor: rgb(0.45, 0.45, 0.45),
      backgroundColor: rgb(1, 1, 1), rotate: degrees(pageRot),
    };
    const options = (o.options ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    let field: PDFField;
    switch (o.kind ?? 'text') {
      case 'checkbox': { const f = form.createCheckBox(uniqueName(ctx, o.name ?? '')); f.addToPage(page, opts); field = f; break; }
      case 'dropdown': { const f = form.createDropdown(uniqueName(ctx, o.name ?? '')); f.addOptions(options); f.addToPage(page, opts); field = f; break; }
      case 'list': { const f = form.createOptionList(uniqueName(ctx, o.name ?? '')); f.addOptions(options); f.addToPage(page, opts); field = f; break; }
      case 'radio': {
        const key = o.name || 'radio';
        let g = ctx.radios.get(key);
        if (!g) { g = form.createRadioGroup(uniqueName(ctx, key)); ctx.radios.set(key, g); }
        const have = g.getOptions();
        let v = o.options?.trim() || `option ${have.length + 1}`, k = 2;
        const base = v;
        while (have.includes(v)) v = `${base}_${k++}`;
        g.addOptionToPage(v, page, opts);
        field = g;
        break;
      }
      default: {
        const f = form.createTextField(uniqueName(ctx, o.name ?? ''));
        if (o.kind === 'multiline') f.enableMultiline();
        f.addToPage(page, opts); field = f;
        if (o.kind === 'multiline') f.setFontSize(AUTO_SIZE); // or pdf-lib bakes a box-filling size into /DA

      }
    }
    // pdf-lib's addToPage derives the widget Rect from x/y/width/height + border + rotation in its own way;
    // force the exact rect we computed and regenerate the appearance for it.
    ctx.made.set(o.id, field);
    const ws = field.acroField.getWidgets();
    const w = ws[ws.length - 1];
    if (w) {
      w.setRectangle({ x: r.x, y: r.y, width: r.w, height: r.h });
      try {
        if (field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList) field.updateAppearances(form.getDefaultFont());
        else if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) field.updateAppearances();
      } catch (e) { warn(`appearance for field ${field.getName()}`, e); }
    }
  } catch (e) { warn(`field ${o.name}`, e); }
}

// ---- existing forms ------------------------------------------------------------------------
const hasAcroForm = (d: PDFDocument) => {
  const af = d.catalog.getAcroForm();
  return !!af && af.getAllFields().length > 0;
};

const TF = /\/(\S+)\s+(\d*\.\d+|\d+)\s+Tf/g;
const daSize = (da: string | undefined) => { const m = [...(da ?? '').matchAll(TF)].pop(); return m ? Number(m[2]) : 0; };
/** A multiline text field with an automatic font size (0, or none given): pdf-lib would scale the text until
 *  it fills the box, where viewers use a fixed size. Worse, pdf-lib then writes that size into /DA, so forms
 *  made with pdf-lib (ours included, before this) carry sizes like "60 Tf" for a 70 pt box. A size that lets
 *  one line fill most of the box is therefore treated as automatic too. Give such a field a normal size for
 *  the appearance update (the form's default size, else 12) and return a function that puts the /DA entries
 *  back, so nothing but the appearance changes. */
const AUTO_SIZE = 12, FILLS_BOX = 0.6;
function pinAutoSize(f: PDFTextField, form: PDFForm): () => void {
  const DA = PDFName.of('DA');
  const formDa = form.acroForm.dict.lookupMaybe(DA, PDFString, PDFHexString)?.decodeText();
  const size = daSize(formDa) || AUTO_SIZE;
  const pin = (da: string) => {
    let hit = false;
    const out = da.replace(TF, (_m, name) => { hit = true; return `/${name} ${size} Tf`; });
    return hit ? out : `${da} /Helv ${size} Tf`;
  };
  const field = f.acroField, fieldDa = field.getDefaultAppearance();
  const keep = field.dict.get(DA); // the appearance update also writes the size it used into the field's /DA
  const undo: (() => void)[] = [() => { if (keep) field.dict.set(DA, keep); else field.dict.delete(DA); }];
  let pinField = false;
  for (const w of field.getWidgets()) {
    const own = w.dict === field.dict ? undefined : w.getDefaultAppearance();
    const h = w.getRectangle().height, z = daSize(own ?? fieldDa);
    if (z && z <= FILLS_BOX * h) continue; // a real size
    if (own === undefined) { pinField = true; continue; }
    const had = w.dict.get(DA)!;
    w.setDefaultAppearance(pin(own));
    undo.push(() => w.dict.set(DA, had));
  }
  if (pinField) field.setDefaultAppearance(pin(fieldDa || formDa || '/Helv 0 Tf 0 g'));
  return () => undo.forEach((u) => u());
}

function applyForms(lib: PDFDocument, src: number, forms: DocState['forms']): boolean {
  const prefix = `${src}:`;
  const entries = Object.entries(forms).filter(([k]) => k.startsWith(prefix));
  if (!entries.length || !lib.catalog.getAcroForm()) return false;
  const form = lib.getForm();
  for (const [key, value] of entries) {
    const name = key.slice(prefix.length);
    try {
      const f = form.getFieldMaybe(name);
      if (!f) continue;
      // string[] is a multi-select list box's selection; any other field takes its first entry
      const one = Array.isArray(value) ? value[0] ?? '' : value;
      if (f instanceof PDFTextField) setTextOver(f, typeof one === 'string' ? one : one ? 'Yes' : '');
      else if (f instanceof PDFCheckBox) { if (one === true || one === 'true') f.check(); else f.uncheck(); }
      else if (f instanceof PDFRadioGroup) selectRadio(f, String(one));
      else if (f instanceof PDFOptionList && Array.isArray(value)) {
        // several selections (pdf-lib keeps /I in step); values that are not options of the list are dropped
        const valid = new Set(f.getOptions());
        const vs = value.filter((v) => valid.has(v));
        if (vs.length) f.select(vs); else f.clear();
      } else if (f instanceof PDFDropdown || f instanceof PDFOptionList) {
        const v = String(one);
        if (v) f.select(v); else f.clear();
      }
      // Regenerate this field's appearance now, so one value the standard font cannot encode does not
      // make save() skip appearance updates for every field. Viewers redraw it via NeedAppearances.
      const restore = f instanceof PDFTextField && f.isMultiline() ? pinAutoSize(f, form) : null;
      try { f.defaultUpdateAppearances(form.getDefaultFont()); } catch {
        form.markFieldAsClean(f.ref);
        form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
      } finally { restore?.(); }
    } catch (e) { warn(`form value ${key}`, e); }
  }
  return true;
}

/** setText, also for a text longer than the field's /MaxLen (a formatted display, e.g. an SSN with dashes; its /V
 *  gets the raw value afterwards: formExport.ts setCalcValues). */
function setTextOver(f: PDFTextField, t: string) {
  const ml = f.acroField.dict.get(PDFName.of('MaxLen'));
  const over = ml !== undefined && t.length > (f.getMaxLength() ?? Infinity);
  if (over) f.acroField.dict.delete(PDFName.of('MaxLen'));
  try { f.setText(t); } finally { if (over) f.acroField.dict.set(PDFName.of('MaxLen'), ml); }
}

function selectRadio(f: PDFRadioGroup, v: string) {
  if (!v) { f.clear(); return; }
  try { f.select(v); return; } catch { /* value not in pdf-lib's option list: set V / AS by hand */ }
  const on = PDFName.of(v);
  f.acroField.dict.set(PDFName.of('V'), on);
  for (const w of f.acroField.getWidgets()) w.setAppearanceState(w.getOnValue() === on ? on : PDFName.of('Off'));
}

/** Bake the form into the pages. `upright` (some page of this source is deskewed): each widget gets a content
 *  stream of its own marked with its centre, so applySkew can keep it upright like a live field. */
function flattenForm(lib: PDFDocument, upright = false) {
  if (upright) flattenUpright(lib);
  else {
    try { lib.getForm().flatten(); } catch (e) {
      warn('flatten (retrying without appearance update)', e);
      try { lib.getForm().flatten({ updateFieldAppearances: false }); } catch (e2) { warn('flatten', e2); }
    }
  }
  dropDanglingAnnots(lib);
}
/** pdf-lib's flatten deletes widget objects but can leave their refs in /Annots; copyPages would then
 *  reserve object numbers for them that never get written (an invalid xref entry). Drop dangling refs. */
function dropDanglingAnnots(lib: PDFDocument) {
  for (const p of lib.getPages()) {
    const annots = p.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const a = annots.get(i);
      if (a instanceof PDFRef && !lib.context.lookup(a)) annots.remove(i);
    }
  }
}

const UPRIGHT = PDFName.of('InkveroUpright'); // content stream key: [cx cy] of a flattened widget (removed on save)
/** What pdf-lib's form.flatten() draws (the widget's normal appearance at its Rect origin), one stream per widget.
 *  Signature widgets get no mark: they turn with the page, as the editor shows them (see turnsWithPage).
 *  `pick`: flatten only these fields (no appearance update for the others). */
function flattenUpright(lib: PDFDocument, pick?: (f: PDFField) => boolean) {
  const form = lib.getForm();
  if (!pick) try { form.updateFieldAppearances(); } catch (e) { warn('flatten: appearance update', e); }
  const c = lib.context, pages = lib.getPages();
  for (const f of form.getFields()) {
    if (pick && !pick(f)) continue;
    for (const w of f.acroField.getWidgets()) {
      try {
        const wref = c.getObjectRef(w.dict);
        const page = pages.find((p) => p.ref === w.P()) ?? (wref && lib.findPageForAnnotationRef(wref));
        let ap: PDFRef | PDFDict = w.getNormalAppearance();
        if (ap instanceof PDFDict && (f instanceof PDFCheckBox || f instanceof PDFRadioGroup)) {
          const v = f.acroField.getValue();
          ap = (ap.get(v) ?? ap.get(PDFName.of('Off'))) as PDFRef;
        }
        if (!page || !(ap instanceof PDFRef)) continue;
        const r = w.getRectangle();
        const key = page.node.newXObject('FlatWidget', ap);
        const mark = fieldType(w.dict) === 'Sig' ? {} : { InkveroUpright: [r.x + r.width / 2, r.y + r.height / 2] };
        page.node.addContentStream(c.register(c.contentStream([
          pushGraphicsState(), translate(r.x, r.y), drawObject(key), popGraphicsState(),
        ], mark)));
      } catch (e) { warn(`flatten widget of ${f.getName()}`, e); }
    }
    try { form.removeField(f); } catch (e) { warn(`flatten: remove ${f.getName()}`, e); }
  }
}

/** Drop fields of the base form whose widgets all live on pages that are no longer in the document. */
function pruneFields(out: PDFDocument) {
  if (!out.catalog.getAcroForm()) return;
  let form: PDFForm;
  try { form = out.getForm(); } catch (e) { warn('getForm', e); return; }
  const pages = out.getPages();
  const pageRefs = new Set<PDFRef>(pages.map((p) => p.ref));
  const live = new Set<unknown>();
  for (const p of pages) {
    const annots = p.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) live.add(out.context.lookup(annots.get(i)));
  }
  for (const f of form.getFields()) {
    try {
      const ws: PDFWidgetAnnotation[] = f.acroField.getWidgets();
      if (!ws.length) continue;
      const alive = ws.some((w) => live.has(w.dict) || (w.P() && pageRefs.has(w.P()!)));
      if (alive || !ws.some((w) => w.P())) continue;
      // Only unlink from the AcroForm: form.removeField() also deletes the objects, which leaves a hole
      // in pdf-lib's xref (Poppler: "Invalid XRef entry"); the widgets only sit on dropped pages anyway.
      form.acroForm.removeField(f.acroField);
    } catch (e) { warn(`prune field ${f.getName()}`, e); }
  }
}

// ---- form fields of the other sources ----------------------------------------------------------
// Pages of a source other than the base are copied in (arrangePages), but its AcroForm is not. Its fields are
// carried over as live fields: prepareCarry trims the source's field tree to the widgets on exported pages,
// arrangePages copies the trimmed roots with the very copier that copied the pages (so a widget on a copied page
// and the widget its field lists are one object), and attachCarried links them into the output form, renaming
// a root whose name is taken. Values were applied in the source beforehand (applyForms, keyed by the original
// name). Signature fields are still flattened (a signature belongs to the bytes of the file it signed).
interface Carry {
  src: number;
  acro: PDFDict;       // the source's AcroForm (source context)
  roots: PDFRef[];     // field roots to carry: source refs, output refs once arrangePages has copied them
  copier?: PDFObjectCopier;
}
const NM = (k: string) => PDFName.of(k);
const isWidgetDict = (d: PDFDict) => d.get(NM('Subtype')) === NM('Widget');
/** Keys of a field (rather than of its widget annotation) in a dict that is both (ISO 32000-1 12.7.3). */
const FIELD_KEYS = ['FT', 'Parent', 'T', 'TU', 'TM', 'Ff', 'V', 'DV', 'DA', 'Q', 'DS', 'RV', 'Opt', 'TI', 'I', 'MaxLen', 'Lock', 'SV', 'AA'];
const SHARED_KEYS = new Set(['DA', 'Q', 'AA']); // meaningful on a widget too: left on it as well

/** The /Opt of a checkbox or radio field when it lists one export value per kid (`kids` of them), else null. */
function btnOpt(d: PDFDict, kids: number): PDFArray | null {
  const opt = d.lookupMaybe(NM('Opt'), PDFArray);
  return opt && opt.size() === kids && fieldType(d) === 'Btn' ? opt : null;
}

/** Trim the source's form to what the exported pages show. `included`: page indices of this source that are
 *  exported. Null when no field has a widget on them. Mutates `lib` (a throwaway copy loaded for this export). */
function prepareCarry(lib: PDFDocument, src: number, included: Set<number>): Carry | null {
  const af = lib.catalog.getAcroForm();
  if (!af) return null;
  if (lib.getForm().getFields().some((f) => f instanceof PDFSignature)) {
    flattenUpright(lib, (f) => f instanceof PDFSignature); // no upright mark: signatures turn with a deskewed page
    dropDanglingAnnots(lib);
  }
  const c = lib.context;
  const onPage = new Set<PDFDict>();
  lib.getPages().forEach((p, i) => {
    for (const a of p.node.Annots()?.asArray() ?? []) {
      const d = c.lookup(a);
      if (!(d instanceof PDFDict) || !isWidgetDict(d)) continue;
      if (included.has(i)) onPage.add(d);
      // /P would make the copier bring the page in a second time (as an orphan); attachCarried sets it again
      d.delete(NM('P'));
    }
  });
  const seen = new Set<PDFDict>();
  const keep = (ref: PDFObject, depth: number): boolean => {
    const d = c.lookup(ref);
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 32) return false;
    seen.add(d);
    let live = isWidgetDict(d) && onPage.has(d);
    const kids = d.lookup(NM('Kids'));
    if (kids instanceof PDFArray) {
      // widgets on pages left out (and fields left without any) are dropped, so the copier never reaches them
      const all = kids.asArray(), mask = all.map((k) => keep(k, depth + 1));
      const kept = all.filter((_, i) => mask[i]);
      if (kept.length < all.length) {
        d.set(NM('Kids'), c.obj(kept));
        // a checkbox / radio /Opt holds one export value per kid, in step with /Kids
        const opt = btnOpt(d, all.length);
        if (opt) d.set(NM('Opt'), c.obj(opt.asArray().filter((_, i) => mask[i])));
      }
      live ||= kept.length > 0;
    }
    return live;
  };
  const fields = af.dict.lookup(NM('Fields'));
  const roots = fields instanceof PDFArray ? fields.asArray().filter((r): r is PDFRef => r instanceof PDFRef && keep(r, 0)) : [];
  return roots.length ? { src, acro: af.dict, roots } : null;
}

/** out.copyPages(lib, indices), with a page-aware copier (pageCopier): a reference to a page of `lib` (a link's
 *  /Dest, an annotation's /P) becomes the output page in `seed`, never a second copy of that page. The page
 *  objects get the refs `refs` (reserved by the caller, so the seed can name them before they are copied). With
 *  `cv`, the carried form roots are then copied by the same copier, onto the same objects. */
async function copyIn(out: PDFDocument, lib: PDFDocument, indices: number[], refs: PDFRef[], seed: Map<PDFRef, PDFRef>, cv?: Carry): Promise<PDFPage[]> {
  await lib.flush(); // as copyPages does: fonts embedded by applyForms get written
  const copier = pageCopier(lib, out, seed);
  const srcPages = lib.getPages();
  const copied = indices.map((i, k) => {
    const node = copier.copy(srcPages[i].node);
    out.context.assign(refs[k], node);
    return PDFPage.of(node, refs[k], out);
  });
  if (cv) {
    cv.roots = cv.roots.map((r) => copier.copy(r));
    cv.copier = copier;
  }
  return copied;
}

/** A copier from `lib` into `out` that maps the page refs in `seed` (a page of `lib` -> its output page) instead
 *  of copying them, and turns a reference to any other page or page tree node into null. pdf-lib's own copier
 *  copies whatever a page refers to, so a link to another page, or an annotation's /P, would bring that page in
 *  again as an orphan object (with its contents, and the pages its own links reach). */
function pageCopier(lib: PDFDocument, out: PDFDocument, seed: Map<PDFRef, PDFRef>): PDFObjectCopier {
  const copier = PDFObjectCopier.for(lib.context, out.context);
  // pdf-lib 1.17: private members (traversedObjects: source object -> copy; copyPDFIndirectObject: copies a ref)
  const inner = copier as unknown as { traversedObjects: Map<PDFObject, PDFObject>; copyPDFIndirectObject: (r: PDFRef) => PDFObject };
  for (const [s, o] of seed) inner.traversedObjects.set(s, o);
  const copyRef = inner.copyPDFIndirectObject;
  inner.copyPDFIndirectObject = (ref) => {
    if (!inner.traversedObjects.has(ref)) {
      const v = lib.context.lookup(ref);
      if (v instanceof PDFPageLeaf || v instanceof PDFPageTree) return PDFNull;
    }
    return copyRef(ref);
  };
  return copier;
}

/** The output refs of source objects `refs` that `copier` has copied (the others are left out). */
function copiedRefs(copier: PDFObjectCopier, refs: readonly PDFObject[]): PDFObject[] {
  const done = (copier as unknown as { traversedObjects: Map<PDFObject, PDFObject> }).traversedObjects; // pdf-lib 1.17
  return refs.flatMap((r) => { const o = done.get(r); return o ? [o] : []; });
}

/** Make the link annotations of the pages of `lib` that are exported (`kept`: page indices) valid for the output,
 *  before the pages are copied or rearranged. A link (or another annotation's /Dest or GoTo action) to a page of
 *  `lib` that is not exported is removed (a dead clickable area is worse than none; for other annotations only the
 *  destination goes). An integer page index (valid only for remote GoToR, which is left alone) becomes the page's
 *  ref. For a source other than the base (`copied`), named destinations are resolved to explicit ones (its name
 *  tree is not carried), a name that does not resolve removes the link, and an /P that is not an exported page is
 *  dropped. The base's links to pages it keeps are not touched otherwise. */
function prepareLinks(lib: PDFDocument, kept: Set<number>, copied: boolean) {
  const c = lib.context, pages = lib.getPages(), refs = pages.map((p) => p.ref);
  const keptRefs = new Set([...kept].map((i) => refs[i]));
  let names: Map<string, PDFObject> | undefined;
  const lazyNames = () => (names ??= namedDests(lib));
  const isName = (v: PDFObject | undefined) => {
    const o = v instanceof PDFRef ? c.lookup(v) : v;
    return o instanceof PDFName || o instanceof PDFString || o instanceof PDFHexString;
  };
  /** 'drop' the annotation, or keep it (after fixing its destination in place). */
  const fix = (d: PDFDict): 'drop' | 'keep' => {
    const link = d.get(NM('Subtype')) === NM('Link');
    let holder: PDFDict | undefined, key: 'Dest' | 'D' | undefined;
    if (d.get(NM('Dest'))) { holder = d; key = 'Dest'; }
    else {
      const a = d.lookupMaybe(NM('A'), PDFDict);
      if (a && a.lookupMaybe(NM('S'), PDFName) === NM('GoTo')) { holder = a; key = 'D'; }
    }
    if (copied && d.get(NM('P')) instanceof PDFRef && !keptRefs.has(d.get(NM('P')) as PDFRef)) d.delete(NM('P'));
    if (!holder || !key) return 'keep';
    const v = holder.get(NM(key));
    const lose = () => {
      if (link) return 'drop' as const;
      if (key === 'Dest') d.delete(NM('Dest')); else d.delete(NM('A'));
      return 'keep' as const;
    };
    const arr = explicitDest(lib, lazyNames, v);
    if (!arr) return copied && isName(v) ? lose() : 'keep'; // broken in its own file: the base's is left as it was
    const i = destIndex(lib, arr, refs);
    if (i < 0) return 'keep';
    if (!kept.has(i)) return lose();
    const t = arr.get(0);
    if (!(t instanceof PDFRef) || (copied && isName(v))) holder.set(NM(key), c.obj([refs[i], ...arr.asArray().slice(1)]));
    return 'keep';
  };
  for (const i of kept) {
    const node = pages[i].node, annots = node.Annots();
    if (!annots) continue;
    const all = annots.asArray();
    const keep = all.filter((a) => { const d = c.lookup(a); return !(d instanceof PDFDict) || fix(d) === 'keep'; });
    if (keep.length < all.length) node.set(NM('Annots'), c.obj(keep)); // a fresh array: the old one may be shared
  }
}

/** A widget of its own for a further copy of a page (copies made by one copier share their widget objects),
 *  joined to the same field, so the field keeps one value shown on every copy. A field merged with its only
 *  widget is split into a field with two widget kids. Returns the new widget's ref, or null. */
function addWidgetFor(c: PDFDocument['context'], cv: Carry, d: PDFDict, ref: PDFObject): PDFRef | null {
  if (!(ref instanceof PDFRef)) return null;
  const merged = !!d.get(NM('T'));
  const parent = merged ? undefined : d.lookupMaybe(NM('Parent'), PDFDict);
  const kids = parent?.lookupMaybe(NM('Kids'), PDFArray);
  if (!merged && !kids) return null;
  const copy = d.clone(c);
  const ap = d.lookupMaybe(NM('AP'), PDFDict);
  if (ap) copy.set(NM('AP'), ap.clone(c)); // pdf-lib sets appearances per widget
  const copyRef = c.register(copy);
  if (parent && kids) {
    const opt = btnOpt(parent, kids.size()), at = kids.indexOf(ref);
    kids.push(copyRef);
    if (opt && at !== undefined && at >= 0) opt.push(opt.get(at)); // the copy has the same export value
    return copyRef;
  }
  const field = c.obj({});
  for (const k of FIELD_KEYS) {
    const v = d.get(NM(k));
    if (v === undefined) continue;
    field.set(NM(k), v);
    if (!SHARED_KEYS.has(k)) { d.delete(NM(k)); copy.delete(NM(k)); }
  }
  const fieldRef = c.register(field);
  const opt = btnOpt(field, 1);
  if (opt) field.set(NM('Opt'), c.obj([opt.get(0), opt.get(0)]));
  field.set(NM('Kids'), c.obj([ref, copyRef]));
  d.set(NM('Parent'), fieldRef); copy.set(NM('Parent'), fieldRef);
  const up = field.lookupMaybe(NM('Parent'), PDFDict)?.lookupMaybe(NM('Kids'), PDFArray);
  if (up) { const i = up.indexOf(ref); if (i !== undefined && i >= 0) up.set(i, fieldRef); }
  else cv.roots = cv.roots.map((r) => (r === ref ? fieldRef : r));
  return copyRef;
}

/** Two font resources that viewers would treat alike: the same object, or the same non-embedded Type1 font. */
function sameFont(c: PDFDocument['context'], a: PDFObject, b: PDFObject): boolean {
  if (a === b) return true;
  const x = c.lookup(a), y = c.lookup(b);
  const std = (d: PDFObject | undefined) => (d instanceof PDFDict && d.get(NM('Subtype')) === NM('Type1') && !d.get(NM('FontDescriptor')) ? d.get(NM('BaseFont')) : undefined);
  return !!std(x) && std(x) === std(y);
}

/** Link the carried fields into the output form, after arrangePages (and pruneFields, so names freed by pages
 *  left out are free). A page used more than once gets widgets of its own (addWidgetFor); every carried widget
 *  gets /P = its page; a root whose name is taken (by a base field or one carried before) is renamed like
 *  uniqueName does (`name_2`); the source's /DR fonts, /DA and /Q come along (a font name that means another
 *  font in the output is renamed in the carried /DA strings); NeedAppearances is carried over. */
function attachCarried(out: PDFDocument, pages: PageRec[], pdfPages: PDFPage[], carry: Map<number, Carry>) {
  if (!carry.size) return;
  const c = out.context;
  const done = new Set<string>();
  pages.forEach((rec, i) => {
    const cv = carry.get(rec.src);
    if (!cv) return;
    const page = pdfPages[i], k = `${rec.src}:${rec.index}`;
    const annots = page.node.Annots();
    if (done.has(k) && annots) {
      page.node.set(NM('Annots'), c.obj(annots.asArray().map((a) => {
        const d = c.lookup(a);
        return d instanceof PDFDict && isWidgetDict(d) ? addWidgetFor(c, cv, d, a) ?? a : a;
      })));
    }
    done.add(k);
    for (const a of page.node.Annots()?.asArray() ?? []) {
      const d = c.lookup(a);
      if (d instanceof PDFDict && isWidgetDict(d)) d.set(NM('P'), page.ref);
    }
  });

  const acro = out.catalog.getOrCreateAcroForm();
  let fields = acro.dict.lookupMaybe(NM('Fields'), PDFArray);
  if (!fields) { fields = c.obj([]); acro.dict.set(NM('Fields'), fields); }
  const nameOf = (r: PDFObject) => {
    const d = c.lookup(r);
    return d instanceof PDFDict ? d.lookupMaybe(NM('T'), PDFString, PDFHexString)?.decodeText() : undefined;
  };
  const taken = new Set(fields.asArray().map(nameOf));
  for (const cv of carry.values()) {
    const renames = new Map<string, string>();
    const srcFonts = cv.acro.lookupMaybe(NM('DR'), PDFDict)?.lookupMaybe(NM('Font'), PDFDict);
    if (srcFonts && cv.copier) {
      let dr = acro.dict.lookupMaybe(NM('DR'), PDFDict);
      if (!dr) { dr = c.obj({}); acro.dict.set(NM('DR'), dr); }
      let fonts = dr.lookupMaybe(NM('Font'), PDFDict);
      if (!fonts) { fonts = c.obj({}); dr.set(NM('Font'), fonts); }
      for (const [name, v] of srcFonts.entries()) {
        const mine = cv.copier.copy(v);
        const have = fonts.get(name);
        if (!have) { fonts.set(name, mine); continue; }
        if (sameFont(c, have, mine)) continue;
        const base = `${name.decodeText()}_${cv.src}`;
        let n = base, k = 2;
        while (fonts.get(NM(n))) n = `${base}_${k++}`;
        fonts.set(NM(n), mine);
        renames.set(name.decodeText(), n);
      }
    }
    const da = cv.acro.lookupMaybe(NM('DA'), PDFString, PDFHexString)?.decodeText();
    const q = cv.acro.lookupMaybe(NM('Q'), PDFNumber);
    const fix = (s: string) => s.replace(/\/([^\s/[\]()<>{}%]+)(\s+(?:\d*\.\d+|\d+)\s+Tf)/g, (m, n: string, rest: string) => (renames.has(n) ? `/${renames.get(n)}${rest}` : m));
    const seen = new Set<PDFDict>();
    const walk = (r: PDFObject, depth: number) => {
      const d = c.lookup(r);
      if (!(d instanceof PDFDict) || seen.has(d) || depth > 32) return;
      seen.add(d);
      const s = d.lookupMaybe(NM('DA'), PDFString, PDFHexString)?.decodeText();
      if (s !== undefined && fix(s) !== s) d.set(NM('DA'), PDFString.of(fix(s)));
      for (const kid of d.lookupMaybe(NM('Kids'), PDFArray)?.asArray() ?? []) walk(kid, depth + 1);
    };
    const renamedFields = new Map<string, string>();
    for (const r of cv.roots) {
      const d = c.lookup(r);
      if (!(d instanceof PDFDict)) continue;
      // what the fields inherited from their own AcroForm, they now carry themselves
      if (da !== undefined && !d.get(NM('DA'))) d.set(NM('DA'), PDFString.of(da));
      if (q && !d.get(NM('Q'))) d.set(NM('Q'), q);
      if (renames.size) walk(r, 0);
      const t = nameOf(r);
      if (t !== undefined) {
        let n = t, k = 2;
        while (taken.has(n)) n = `${t}_${k++}`;
        if (n !== t) { d.set(NM('T'), PDFHexString.fromText(n)); renamedFields.set(t, n); }
        taken.add(n);
      }
      fields.push(r);
    }
    // its calculation order, and its calculate scripts following renamed fields (formExport.ts carryCalcs)
    try {
      const co = cv.copier ? copiedRefs(cv.copier, cv.acro.lookupMaybe(NM('CO'), PDFArray)?.asArray() ?? []) : [];
      const left = carryCalcs(out, cv.roots, co, renamedFields);
      if (left) warn(`calculations of source #${cv.src}`, `${left} script(s) mention a renamed field but are not recognised: left unchanged`);
    } catch (e) { warn(`calculations of source #${cv.src}`, e); }
    if (cv.acro.lookup(NM('NeedAppearances')) === PDFBool.True) acro.dict.set(NM('NeedAppearances'), PDFBool.True);
  }
}

// ---- deskew ----------------------------------------------------------------------------------
/** Turn the page's existing content by the user-space matrix `U` (PageRec.skew): wrap its content streams in
 *  `q U cm ... Q`. Must run before any operator for user objects is pushed, so those land after the closing
 *  `Q` and stay upright (they and the crop live in the straightened space). The page box, /Rotate and the
 *  page object are untouched. Existing annotations are carried along: point lists (QuadPoints, InkList,
 *  Vertices, L, CL) are mapped exactly; annotations with an appearance turn with the content (turnAppearance);
 *  widgets and popups stay upright: Rect keeps its size and its centre goes through U (an upright annotation
 *  with points and no /AP gets a Rect grown to hold them); that includes the live widgets carried over from
 *  other sources (attachCarried). Widgets flattened by the fallback flattenForm (UPRIGHT streams) stay outside
 *  the wrap and are only moved, like live widgets; flattened signatures (no mark) turn with the content.
 *  Unbalanced q/Q in the source content can still escape the wrap (as with any content-stream wrapping). */
function applySkew(ctx: Ctx, page: PDFPage, U: Mat) {
  const c = ctx.out.context;
  // pdf-lib's normalize() turns a single stream into an array and wraps it in its own q/Q (idempotent).
  page.node.normalize();
  const old = page.node.Contents();
  if (old instanceof PDFArray && old.size() > 0) {
    const start = c.register(c.contentStream([pushGraphicsState(), concatTransformationMatrix(...U)]));
    const end = c.register(c.contentStream([popGraphicsState()]));
    const inner: PDFObject[] = [], flat: PDFObject[] = [];
    for (const r of old.asArray()) {
      const s = c.lookup(r);
      const at = s instanceof PDFStream ? nums(s.dict, 'InkveroUpright') : null;
      if (!at || at.length !== 2) { inner.push(r); continue; }
      const [x, y] = apply(U, at[0], at[1]);
      flat.push(c.register(c.contentStream([pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, x - at[0], y - at[1])])), r, end);
    }
    // A fresh array: the old one may be an indirect object shared with other pages.
    page.node.set(PDFName.of('Contents'), c.obj([start, ...inner, end, ...flat]));
  }
  const annots = page.node.Annots();
  if (!annots) return;
  const mapPts = (p: number[]) => p.flatMap((_, i) => (i % 2 || i + 1 >= p.length ? [] : apply(U, p[i], p[i + 1])));
  const entries = annots.asArray();
  let replaced = false;
  const copies = new Map<PDFRef, PDFRef>(); // shared annotation -> this page's copy (to relink /Popup etc.)
  for (let i = 0; i < entries.length; i++) {
    let d = c.lookupMaybe(entries[i], PDFDict);
    if (!d) continue;
    const isWidget = d.get(PDFName.of('Subtype')) === PDFName.of('Widget');
    // Duplicated pages copied in one copyPages call share their annotation objects. Give this page its own
    // copy so each page moves by its own skew. A widget copy becomes a second widget of the same field. The
    // last page still listing the shared object keeps it (no object left behind on no page).
    const uses = ctx.annotUse.get(d) ?? 0;
    if (uses > 1) {
      const old = entries[i] instanceof PDFRef ? entries[i] as PDFRef : undefined;
      const made = isWidget ? copyWidget(ctx, d, old, page) : null;
      const copy = isWidget ? made?.[0] : d.clone(c);
      if (copy) {
        ctx.annotUse.set(d, uses - 1);
        if (!isWidget && d.get(PDFName.of('P'))) copy.set(PDFName.of('P'), page.ref);
        const ref = made?.[1] ?? c.register(copy);
        if (old) copies.set(old, ref);
        entries[i] = ref;
        d = copy;
        replaced = true;
      } else if (ctx.skewedAnnots.has(d)) { warn('skew', 'widget shared between pages: moved once only'); continue; }
      else warn('skew', 'widget shared between pages: moved for all of them');
    }
    ctx.skewedAnnots.add(d);
    // Text markup without an appearance: pdf.js draws each quad as its axis-aligned box, so turned quads alone
    // would still show upright. Give it pdf.js's drawing of the unturned quads (before they are mapped) to turn.
    const markBox = turnsWithPage(d) && !d.get(PDFName.of('AP')) ? markupAppearance(c, d) : null;
    const pts: number[] = [], before: number[] = [];
    const quads: number[] = [];
    for (const k of ['QuadPoints', 'Vertices', 'L', 'CL']) {
      const p = nums(d, k);
      if (p) { const m = mapPts(p); before.push(...p.slice(0, m.length)); pts.push(...m); if (k === 'QuadPoints') quads.push(...m); d.set(PDFName.of(k), c.obj(m)); }
    }
    const ink = d.lookupMaybe(PDFName.of('InkList'), PDFArray);
    if (ink) {
      const paths: number[][] = [];
      for (let j = 0; j < ink.size(); j++) {
        const a = ink.lookupMaybe(j, PDFArray);
        const p = a ? a.asArray().map((v) => c.lookup(v)) : [];
        if (!a || !p.every((v) => v instanceof PDFNumber)) { paths.length = 0; break; }
        const raw = (p as PDFNumber[]).map((v) => v.asNumber());
        paths.push(mapPts(raw));
        before.push(...raw.slice(0, raw.length - (raw.length % 2)));
      }
      if (paths.length === ink.size()) { d.set(PDFName.of('InkList'), c.obj(paths)); pts.push(...paths.flat()); }
    }
    const r = nums(d, 'Rect');
    if (r && r.length === 4) {
      const rect = [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
      if (turnsWithPage(d) && !d.get(PDFName.of('AP'))) { shapeAppearance(c, d, rect); freeTextAppearance(ctx, d, rect); }
      // a generated text-markup appearance is drawn into its own BBox (pdf.js's rect for it), not into /Rect
      const turned = turnsWithPage(d) ? turnAppearance(c, d, markBox ?? rect, U) : null;
      let box: number[];
      if (turned) {
        box = turned;
        // pdf.js drops all QuadPoints (and with them a Highlight/Link) if one lies outside Rect. They lie inside
        // the turned appearance unless its Matrix rotates; only then grow Rect (the appearance then scales a little).
        box = growBox(box, quads);
      } else if (!d.get(PDFName.of('AP')) && pts.length && d.get(PDFName.of('Subtype')) !== PDFName.of('Link') && turnsWithPage(d)) {
        // Drawn by the viewer from its (now turned) points (Line, Ink, Polygon, PolyLine...), clipped to Rect:
        // Rect = their bounding box plus the margin the original Rect left on every side of the original points.
        const o = growBox([Infinity, Infinity, -Infinity, -Infinity], before);
        const m = Math.max(0, Math.min(o[0] - rect[0], o[1] - rect[1], rect[2] - o[2], rect[3] - o[3]));
        const p = growBox([Infinity, Infinity, -Infinity, -Infinity], pts);
        box = [p[0] - m, p[1] - m, p[2] + m, p[3] + m];
      } else if (!d.get(PDFName.of('AP')) && d.get(PDFName.of('Subtype')) === PDFName.of('Text')) {
        // A note icon without an appearance is drawn upright, 22 pt square, at the top-left corner of Rect
        // (pdf.js; Poppler alike): move Rect so that the icon's centre goes through U, size kept.
        const [ix, iy] = apply(U, rect[0] + 11, rect[3] - 11);
        box = [ix - 11, iy + 11 - (rect[3] - rect[1]), ix - 11 + (rect[2] - rect[0]), iy + 11];
      } else {
        // Upright: Rect keeps its size and its centre goes through U.
        const w = (rect[2] - rect[0]) / 2, h = (rect[3] - rect[1]) / 2;
        const [cx, cy] = apply(U, (rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2);
        box = [cx - w, cy - h, cx + w, cy + h];
        // Without an appearance stream the viewer draws from the points, and a Link's QuadPoints are ignored
        // if any lies outside Rect: grow Rect to hold them. With one, keep the size (Rect scales the appearance).
        if (!d.get(PDFName.of('AP'))) box = growBox(box, pts);
      }
      d.set(PDFName.of('Rect'), c.obj(box));
    }
  }
  if (replaced) {
    page.node.set(PDFName.of('Annots'), c.obj(entries)); // fresh array: the old one may be shared too
    // A copied markup annotation still points at the shared /Popup (and a copied popup at the shared /Parent,
    // a reply at the shared /IRT), which sit on another page: point them at this page's copies.
    for (const ref of copies.values()) {
      const d = c.lookup(ref, PDFDict);
      const keys = d.get(PDFName.of('Subtype')) === PDFName.of('Popup') ? ['Parent'] : d.get(PDFName.of('Subtype')) === PDFName.of('Widget') ? [] : ['Popup', 'IRT'];
      for (const k of keys) {
        const v = d.get(PDFName.of(k));
        if (v instanceof PDFRef && copies.has(v)) d.set(PDFName.of(k), copies.get(v)!);
      }
    }
  }
}

/** A numeric array entry, or null. */
function nums(d: PDFDict, key: string): number[] | null {
  const a = d.lookupMaybe(PDFName.of(key), PDFArray);
  if (!a) return null;
  const out: number[] = [];
  for (let i = 0; i < a.size(); i++) {
    const v = a.lookup(i);
    if (!(v instanceof PDFNumber)) return null;
    out.push(v.asNumber());
  }
  return out;
}
const growBox = (box: number[], pts: number[]) => {
  const b = [...box];
  for (let k = 0; k + 1 < pts.length; k += 2) {
    b[0] = Math.min(b[0], pts[k]); b[1] = Math.min(b[1], pts[k + 1]); b[2] = Math.max(b[2], pts[k]); b[3] = Math.max(b[3], pts[k + 1]);
  }
  return b;
};
/** Bounding box [x0,y0,x1,y1] of the four corners of `b` mapped through `m`. */
function boxThrough(m: ArrayLike<number>, b: number[]) {
  const ps = [apply(m, b[0], b[1]), apply(m, b[2], b[1]), apply(m, b[0], b[3]), apply(m, b[2], b[3])];
  const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The field type of a widget (FT is inheritable from the field). */
function fieldType(d: PDFDict): string | undefined {
  for (let n: PDFDict | undefined = d, k = 0; n && k < 32; n = n.lookupMaybe(PDFName.of('Parent'), PDFDict), k++) {
    const ft = n.lookupMaybe(PDFName.of('FT'), PDFName);
    if (ft) return ft.decodeText();
  }
  return undefined;
}
/** Does this annotation's appearance turn with the page content on a skewed page? Everything the editor paints
 *  from the file's appearance onto the (rotated) page raster: all annotations except popups (a viewer window)
 *  and form widgets, which stay upright (Inkvero regenerates them; the editor shows them as upright controls).
 *  Signature widgets turn: pdf.js paints them into the page raster in the editor and nothing regenerates them. */
function turnsWithPage(d: PDFDict): boolean {
  const sub = d.get(PDFName.of('Subtype'));
  if (sub === PDFName.of('Popup')) return false;
  if (sub === PDFName.of('Widget')) return fieldType(d) === 'Sig';
  return true;
}

/** Give a Square or Circle annotation that has no appearance stream the one pdf.js draws for it (and so the editor
 *  shows), so that it can turn with a skewed page: border width from /BS /W (default 1; a width over half the
 *  box is taken as 1), else /Border [h v w], else none; stroke /C (black when absent or empty), fill /IC, both in
 *  their own colour space (gray, RGB or CMYK), opacity /CA; solid (pdf.js ignores dashes and other border styles
 *  here). Like pdf.js, nothing is made when there is neither a border nor a fill. Other subtypes are left alone
 *  (FreeText: freeTextAppearance). */
function shapeAppearance(c: PDFDocument['context'], d: PDFDict, rect: number[]) {
  const sub = d.get(PDFName.of('Subtype'));
  if (sub !== PDFName.of('Square') && sub !== PDFName.of('Circle')) return;
  const [x0, y0, x1, y1] = rect;
  if (!(x1 > x0 && y1 > y0)) return;
  let w = 0;
  const bs = d.lookupMaybe(PDFName.of('BS'), PDFDict);
  const setW = (v: PDFObject | undefined) => {
    if (v instanceof PDFName) { w = 0; return; }
    if (!(v instanceof PDFNumber)) return;
    const n = v.asNumber();
    w = n > 0 && (n > (x1 - x0) / 2 || n > (y1 - y0) / 2) ? 1 : n;
  };
  if (bs) {
    const t = bs.lookupMaybe(PDFName.of('Type'), PDFName);
    w = 1;
    if (!t || t === PDFName.of('Border')) setW(bs.lookup(PDFName.of('W')));
  } else if (d.get(PDFName.of('Border'))) {
    const a = d.lookupMaybe(PDFName.of('Border'), PDFArray);
    w = 1;
    if (a && a.size() >= 3) setW(a.lookup(2)); else if (a && a.size() === 0) w = 0;
  }
  w = Math.max(0, w);
  const colour = (key: string, fill: boolean): string | null => {
    const v = nums(d, key);
    const op = (n: number) => (fill ? ['g', '', 'rg', 'k'] : ['G', '', 'RG', 'K'])[n - 1];
    if (v && (v.length === 1 || v.length === 3 || v.length === 4)) return `${v.map(fmt).join(' ')} ${op(v.length)}`;
    return fill ? null : '0 0 0 RG'; // pdf.js: no usable /C draws black
  };
  const stroke = colour('C', false)!, fill = colour('IC', true);
  if (w === 0 && !fill) return;
  const ca = d.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber();
  const ops = ['q', ca !== undefined ? '/GS0 gs' : '', `${fmt(w)} w`, stroke, fill ?? ''];
  if (sub === PDFName.of('Square')) {
    ops.push(`${fmt(x0 + w / 2)} ${fmt(y0 + w / 2)} ${fmt(x1 - x0 - w)} ${fmt(y1 - y0 - w)} re`);
  } else {
    const k = (4 / 3) * Math.tan(Math.PI / 8);
    const l = x0 + w / 2, t = y1 - w / 2, r = x1 - w / 2, b = y0 + w / 2;
    const xm = (l + r) / 2, ym = (t + b) / 2, ox = ((r - l) / 2) * k, oy = ((b - t) / 2) * k;
    const P = (...v: number[]) => v.map(fmt).join(' ');
    ops.push(`${P(xm, b)} m`, `${P(xm + ox, b, r, ym + oy, r, ym)} c`, `${P(r, ym - oy, xm + ox, t, xm, t)} c`,
      `${P(xm - ox, t, l, ym - oy, l, ym)} c`, `${P(l, ym + oy, xm - ox, b, xm, b)} c`, 'h');
  }
  ops.push(fill ? 'B' : 'S', 'Q');
  const extra: Record<string, unknown> = { Type: 'XObject', Subtype: 'Form', BBox: rect };
  if (ca !== undefined) extra.Resources = { ExtGState: { GS0: { Type: 'ExtGState', CA: ca, ...(fill ? { ca } : null) } } };
  const ap = c.flateStream(ops.filter(Boolean).join('\n'), extra as never);
  d.set(PDFName.of('AP'), c.obj({ N: c.register(ap) }));
}
const fmt = (n: number) => String(Math.round(n * 10000) / 10000);

/** Give a Highlight / Underline / StrikeOut / Squiggly annotation that has no appearance stream the one pdf.js draws
 *  for it (and so the editor shows), from its unturned QuadPoints, so that it can turn with a skewed page: pdf.js
 *  draws such an annotation from the axis-aligned box of each quad, so turned quads alone still show upright (and
 *  larger). Per quad (its box, as pdf.js takes it): Highlight fills it, blend mode Multiply; Underline a 0.571 pt
 *  line 1.3 above the bottom; StrikeOut a 1 pt line through the middle; Squiggly a 1 pt zigzag along the bottom.
 *  Colour /C in its own space; as in pdf.js no /C (or one of another length) is black, an empty /C is the default
 *  (yellow for Highlight, else black). /CA is the fill (Highlight) or stroke opacity. Returns the appearance's
 *  BBox, which is where pdf.js puts the annotation, or null when nothing is made (no usable QuadPoints). */
function markupAppearance(c: PDFDocument['context'], d: PDFDict): number[] | null {
  const kind = ['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].find((k) => d.get(PDFName.of('Subtype')) === PDFName.of(k));
  const q = kind ? nums(d, 'QuadPoints') : null;
  if (!q || q.length === 0 || q.length % 8) return null;
  const hl = kind === 'Highlight';
  const v = nums(d, 'C');
  const op = (n: number) => (hl ? ['g', '', 'rg', 'k'] : ['G', '', 'RG', 'K'])[n - 1];
  const colour = v && (v.length === 1 || v.length === 3 || v.length === 4) ? `${v.map(fmt).join(' ')} ${op(v.length)}`
    : v && v.length === 0 && hl ? '1 1 0 rg' : hl ? '0 0 0 rg' : '0 0 0 RG';
  const ca = d.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber();
  const ops = ['/GS0 gs', 'q', hl ? '' : kind === 'Underline' ? '[] 0 d 0.571 w' : '[] 0 d 1 w', colour];
  const bbox = [Infinity, Infinity, -Infinity, -Infinity];
  const P = (...n: number[]) => n.map(fmt).join(' ');
  for (let i = 0; i < q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]], ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    let b = [x0, y0, x1, y1];
    if (hl) ops.push(`${P(x0, y1)} m`, `${P(x1, y1)} l`, `${P(x1, y0)} l`, `${P(x0, y0)} l`, 'f');
    else if (kind === 'Underline') ops.push(`${P(x0, y0 + 1.3)} m`, `${P(x1, y0 + 1.3)} l`, 'S');
    else if (kind === 'StrikeOut') ops.push(`${P(x0, (y0 + y1) / 2)} m`, `${P(x1, (y0 + y1) / 2)} l`, 'S');
    else {
      const dy = (y1 - y0) / 6;
      let x = x0, shift = dy;
      ops.push(`${P(x, y0 + shift)} m`);
      do { x += 2; shift = shift === 0 ? dy : 0; ops.push(`${P(x, y0 + shift)} l`); } while (x < x1);
      ops.push('S');
      b = [x0, y0 - 2 * dy, x1, y1]; // pdf.js's box reaches 2 dy up; this one holds the quad too (QuadPoints inside Rect)
    }
    bbox[0] = Math.min(bbox[0], b[0]); bbox[1] = Math.min(bbox[1], b[1]); bbox[2] = Math.max(bbox[2], b[2]); bbox[3] = Math.max(bbox[3], b[3]);
  }
  if (!(bbox[2] > bbox[0] && bbox[3] > bbox[1])) return null;
  ops.push('Q');
  const gs: Record<string, unknown> = { Type: 'ExtGState', ...(hl ? { BM: 'Multiply' } : null), ...(ca !== undefined ? (hl ? { ca } : { CA: ca }) : null) };
  const ap = c.flateStream(ops.filter(Boolean).join('\n'), { Type: 'XObject', Subtype: 'Form', BBox: bbox, Resources: { ExtGState: { GS0: gs } } } as never);
  d.set(PDFName.of('AP'), c.obj({ N: c.register(ap) }));
  return bbox;
}
/** The plain text of rich text (/RC: XHTML): paragraphs and <br> as line breaks, tags dropped, entities decoded. */
export function richToPlain(rc: string): string {
  const ent: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return rc.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p\s*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== '#') return ent[e.toLowerCase()] ?? m;
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }).replace(/\n$/, '');
}

/** What a /DA string sets: the font resource name and size (Tf), the fill (text) and stroke colours as operators. */
export function parseDA(da: string): { font: string; size: number; fill: string; stroke: string } {
  const out = { font: '', size: 0, fill: '', stroke: '' };
  const stack: string[] = [];
  for (const t of da.match(/\/[^\s/[\]()<>{}%]+|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z*'"]+/g) ?? []) {
    if (t[0] === '/' || /^[-+.\d]/.test(t)) { stack.push(t); continue; }
    const nums = (n: number) => stack.slice(-n).map(Number);
    if (t === 'Tf' && stack.length >= 2) { out.font = stack[stack.length - 2].replace(/^\//, ''); out.size = Number(stack[stack.length - 1]) || 0; }
    else if ((t === 'g' || t === 'G') && stack.length >= 1) out[t === 'g' ? 'fill' : 'stroke'] = `${nums(1).map(fmt).join(' ')} ${t}`;
    else if ((t === 'rg' || t === 'RG') && stack.length >= 3) out[t === 'rg' ? 'fill' : 'stroke'] = `${nums(3).map(fmt).join(' ')} ${t}`;
    else if ((t === 'k' || t === 'K') && stack.length >= 4) out[t === 'k' ? 'fill' : 'stroke'] = `${nums(4).map(fmt).join(' ')} ${t}`;
    stack.length = 0;
  }
  return out;
}

/** Break text into lines no wider than `width` (`measure` gives a string's width): the text's own line breaks,
 *  then at spaces, a word wider than the line at any character. Trailing spaces of a line are dropped (pdf.js). */
export function wrapText(text: string, width: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r\n?|\n/)) {
    let line = '';
    for (const word of para.trimEnd().split(' ')) {
      const cand = line ? `${line} ${word}` : word;
      if (measure(cand) <= width || (!line && !word)) { line = cand; continue; }
      if (line) out.push(line.trimEnd());
      line = word;
      while (line.length > 1 && measure(line) > width) { // a word wider than the line: at any character
        let k = 1;
        while (k < line.length && measure(line.slice(0, k + 1)) <= width) k++;
        out.push(line.slice(0, k));
        line = line.slice(k);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** Give a FreeText annotation that has no appearance stream one, so that it turns with a skewed page as the
 *  editor (pdf.js) shows it. Laid out here: font from the /DA font name (Courier, Times or else Helvetica, bold
 *  and italic from the name; a standard font), size from /DA (10 when 0 or absent, as pdf.js), text colour from
 *  the /DA fill colour (black), text from /Contents (else the plain text of /RC), lines broken at the width
 *  inside /RD and the border, line height 1.35 x size and the first baseline one size below the top (pdf.js's
 *  FreeText layout), aligned by /Q, clipped to the box; background /C, border /BS (/W, /S /D dash) or /Border
 *  in the /DA stroke colour (black), opacity /CA. pdf.js itself shrinks a line that is too wide instead of
 *  breaking it. Left as it is: text a standard font cannot encode (outside WinAnsi), a /Rotate, and an empty
 *  box. Never touches one that has an appearance. */
function freeTextAppearance(ctx: Ctx, d: PDFDict, rect: number[]) {
  const N = (k: string) => PDFName.of(k);
  if (d.get(N('Subtype')) !== N('FreeText') || d.get(N('AP'))) return;
  if (((d.lookupMaybe(N('Rotate'), PDFNumber)?.asNumber() ?? 0) % 360 + 360) % 360) return;
  const w = rect[2] - rect[0], h = rect[3] - rect[1];
  if (!(w > 0 && h > 0)) return;
  const str = (k: string) => d.lookupMaybe(N(k), PDFString, PDFHexString)?.decodeText();
  const contents = str('Contents'), rc = str('RC');
  const text = (contents ?? (rc ? richToPlain(rc) : '')).replace(/\t/g, ' ');
  const da = parseDA(str('DA') ?? '');
  const size = da.size > 0 ? da.size : 10;
  // full names, or Acrobat's short ones (Cour, CoBo, TiRo, TiIt, HeBo, ...)
  const face: StdFont = /^Cour/i.test(da.font) || /^Co(Bo|BO|Ob|BI)$/.test(da.font) ? 'Courier'
    : /^(Times|TiRo)/i.test(da.font) || /^Ti(Bo|It|BI)$/.test(da.font) ? 'Times' : 'Helvetica';
  const bold = /bold|^(HeBo|HeBO|HeBI|TiBo|TiBI|CoBo|CoBO)/i.test(da.font);
  const italic = /italic|oblique|^(HeOb|HeBO|HeBI|TiIt|TiBI|CoOb|CoBO)/i.test(da.font);
  const std = STD[face][(bold ? 1 : 0) + (italic ? 2 : 0)];
  let font = ctx.fonts.get(std);
  const lines0 = text.split(/\r\n?|\n/);
  try {
    font ??= ctx.out.embedStandardFont(std);
    for (const l of lines0) font.encodeText(l); // throws for a character the font cannot encode
  } catch { return; }
  ctx.fonts.set(std, font);
  // the box inside /RD, the border inside that
  const rd = nums(d, 'RD');
  const r = rd?.length === 4 && rd.every((v) => v >= 0) && w > rd[0] + rd[2] && h > rd[1] + rd[3]
    ? [rd[0], rd[1], w - rd[2], h - rd[3]] : [0, 0, w, h];
  let bw = 0, dash = '';
  const bs = d.lookupMaybe(N('BS'), PDFDict);
  if (bs) {
    bw = bs.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? 1;
    if (bs.lookupMaybe(N('S'), PDFName) === N('D')) dash = `[${(nums(bs, 'D') ?? [3]).map(fmt).join(' ')}] 0 d`;
  } else {
    const b = nums(d, 'Border');
    if (b && b.length >= 3) bw = b[2];
  }
  bw = Math.max(0, Math.min(bw, (r[2] - r[0]) / 2, (r[3] - r[1]) / 2));
  const bg = nums(d, 'C');
  const fillOp = (v: number[]) => `${v.map(fmt).join(' ')} ${['g', '', 'rg', 'k'][v.length - 1]}`;
  const hasBg = !!bg && [1, 3, 4].includes(bg.length);
  const inner = [r[0] + bw, r[1] + bw, r[2] - bw, r[3] - bw];
  const tw = inner[2] - inner[0];
  if (!(tw > 0 && inner[3] > inner[1])) return;
  if (!text.trim() && !hasBg && !bw) return;
  const measure = (s: string) => font!.widthOfTextAtSize(s, size);
  const lines = text.trim() ? wrapText(text, tw, measure) : [];
  const q = d.lookupMaybe(N('Q'), PDFNumber)?.asNumber() ?? 0;
  const ca = d.lookupMaybe(N('CA'), PDFNumber)?.asNumber();
  const ops: string[] = ['q'];
  if (ca !== undefined) ops.push('/GS0 gs');
  if (hasBg) ops.push(fillOp(bg!), `${fmt(r[0])} ${fmt(r[1])} ${fmt(r[2] - r[0])} ${fmt(r[3] - r[1])} re f`);
  if (bw > 0) {
    ops.push(`${fmt(bw)} w`, da.stroke || '0 G');
    if (dash) ops.push(dash);
    ops.push(`${fmt(r[0] + bw / 2)} ${fmt(r[1] + bw / 2)} ${fmt(r[2] - r[0] - bw)} ${fmt(r[3] - r[1] - bw)} re S`);
  }
  if (lines.length) {
    ops.push(`${fmt(inner[0])} ${fmt(inner[1])} ${fmt(tw)} ${fmt(inner[3] - inner[1])} re W n`, 'BT', `/F0 ${fmt(size)} Tf`, da.fill || '0 g');
    lines.forEach((l, i) => {
      const lw = measure(l);
      const x = inner[0] + (q === 1 ? (tw - lw) / 2 : q === 2 ? tw - lw : 0);
      const y = inner[3] - size - i * 1.35 * size;
      if (y + size < inner[1]) return; // wholly below the box
      ops.push(`1 0 0 1 ${fmt(x)} ${fmt(y)} Tm`, `${font!.encodeText(l).toString()} Tj`);
    });
    ops.push('ET');
  }
  ops.push('Q');
  const c = ctx.out.context;
  const res: Record<string, unknown> = { Font: { F0: font.ref } };
  if (ca !== undefined) res.ExtGState = { GS0: { Type: 'ExtGState', CA: ca, ca } };
  const ap = c.flateStream(ops.join('\n'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], Resources: res } as never);
  d.set(N('AP'), c.obj({ N: c.register(ap) }));
}


/** Turn an annotation's appearance streams (/AP N, D, R, each a stream or a dict of state streams) with the page
 *  content, without touching the (possibly shared) original streams. Returns the new Rect, or null when there is
 *  no usable appearance (the caller then keeps the old behaviour).
 *
 *  A viewer draws a form with BBox B, Matrix M into Rect R (ISO 32000-1 12.5.5) by mapping bbox(M·B) onto R with
 *  a scale + translate A (scales sx, sy per axis), so the page shows U·A·M·B after the skew. Each stream gets a
 *  copy with Matrix' = M·S·L, S = diag(sx, sy), L = the linear part of U, and Rect' = bbox(U·A·M·B) of the normal
 *  appearance. Since U·A = L·S + const, bbox(M'·B) has exactly the size of Rect', so the viewer's new fit is a pure
 *  translation and the drawing lands exactly where U puts the old one, for uniform and non-uniform fits alike.
 *  (With Matrix' = M·L alone, a non-uniform fit would be applied after the rotation: the drawing would come out
 *  sheared and Rect' would have to differ.) Streams other than the normal one get the same Rect'; that is exact
 *  as long as their M·B are axis-aligned (no rotating Matrix), else they shift or scale slightly. */
function turnAppearance(c: PDFDocument['context'], d: PDFDict, rect: number[], U: Mat): number[] | null {
  const ap = d.lookupMaybe(PDFName.of('AP'), PDFDict);
  if (!ap) return null;
  const rw = rect[2] - rect[0], rh = rect[3] - rect[1];
  if (!(rw > 0 && rh > 0)) return null;
  const L: Mat = [U[0], U[1], U[2], U[3], 0, 0];
  const fitOf = (s: PDFStream) => {
    const B = nums(s.dict, 'BBox');
    if (!B || B.length !== 4) return null;
    const m = nums(s.dict, 'Matrix');
    const M = (m && m.length === 6 ? m : [1, 0, 0, 1, 0, 0]) as Mat;
    const bb = [Math.min(B[0], B[2]), Math.min(B[1], B[3]), Math.max(B[0], B[2]), Math.max(B[1], B[3])];
    const q = boxThrough(M, bb);
    if (!(q[2] - q[0] > 0 && q[3] - q[1] > 0)) return null;
    const sx = rw / (q[2] - q[0]), sy = rh / (q[3] - q[1]);
    const A: Mat = [sx, 0, 0, sy, rect[0] - q[0] * sx, rect[1] - q[1] * sy];
    return { bb, M, sx, sy, A };
  };
  // the normal appearance shown now fixes Rect'
  const nv = ap.lookup(PDFName.of('N'));
  let shown: PDFStream | undefined;
  if (nv instanceof PDFStream) shown = nv;
  else if (nv instanceof PDFDict) {
    const as = d.lookupMaybe(PDFName.of('AS'), PDFName);
    const v = as ? nv.lookup(as) : undefined;
    shown = v instanceof PDFStream ? v : nv.values().map((x) => c.lookup(x)).find((x): x is PDFStream => x instanceof PDFStream);
  }
  const f0 = shown && fitOf(shown);
  if (!f0) return null;
  const rect2 = boxThrough(mul(mul(f0.M, f0.A), U), f0.bb);

  const done = new Map<PDFStream, PDFRef>();
  const turn = (s: PDFStream): PDFRef | null => {
    if (done.has(s)) return done.get(s)!;
    const f = fitOf(s);
    if (!f) return null;
    let copy: PDFStream;
    try { copy = s.clone(c); } catch (e) { warn('skew: copy appearance', e); return null; }
    copy.dict.set(PDFName.of('Matrix'), c.obj(mul(mul(f.M, [f.sx, 0, 0, f.sy, 0, 0]), L)));
    const ref = c.register(copy);
    done.set(s, ref);
    return ref;
  };
  const out = c.obj({});
  for (const [k, v] of ap.entries()) {
    const key = k.asString();
    const val = c.lookup(v);
    if (!['/N', '/D', '/R'].includes(key)) out.set(k, v);
    else if (val instanceof PDFStream) out.set(k, turn(val) ?? v);
    else if (val instanceof PDFDict) {
      const states = c.obj({});
      for (const [st, sv] of val.entries()) {
        const sval = c.lookup(sv);
        states.set(st, sval instanceof PDFStream ? turn(sval) ?? sv : sv);
      }
      out.set(k, states);
    } else out.set(k, v);
  }
  d.set(PDFName.of('AP'), out); // a fresh dict: the old one may be shared
  return rect2;
}

/** A second widget for the field of shared widget `d`, for `page` (null when that cannot be done cleanly). It
 *  gets its own /AP dict (pdf-lib sets appearances per widget) and joins the field's /Kids, so the field keeps
 *  one value for all its widgets. A widget merged with its field (no /Parent) is copied as a field of its own
 *  only when the form does not list it: shared widgets come from pages duplicated by one copyPages call, whose
 *  copied fields are not in the AcroForm anyway. */
function copyWidget(ctx: Ctx, d: PDFDict, ref: PDFRef | undefined, page: PDFPage): [PDFDict, PDFRef] | null {
  const c = ctx.out.context;
  const parent = d.lookupMaybe(PDFName.of('Parent'), PDFDict);
  const kids = parent?.lookupMaybe(PDFName.of('Kids'), PDFArray);
  if (parent && !kids) return null;
  if (!parent) {
    const fields = ctx.out.catalog.getAcroForm()?.dict.lookupMaybe(PDFName.of('Fields'), PDFArray);
    if (!ref || fields?.asArray().some((x) => x === ref)) return null;
  }
  const copy = d.clone(c);
  const ap = d.lookupMaybe(PDFName.of('AP'), PDFDict);
  if (ap) copy.set(PDFName.of('AP'), ap.clone(c));
  copy.set(PDFName.of('P'), page.ref);
  const copyRef = c.register(copy);
  if (kids) kids.push(copyRef);
  return [copy, copyRef];
}

// ---- page arrangement ----------------------------------------------------------------------
const INHERITABLE = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

async function arrangePages(out: PDFDocument, base: number, pages: PageRec[], libs: Map<number, PDFDocument>, carry: Map<number, Carry>): Promise<PDFPage[]> {
  const original = out.getPages().slice();
  const identity = pages.length === original.length && pages.every((p, i) => p.src === base && p.index === i);
  if (identity) return original;

  // Copy pages from other sources (one copyPages call per source so shared resources are copied once),
  // and duplicates of base pages (before the base tree is touched).
  const result: (PDFPage | null)[] = pages.map(() => null);
  const bySrc = new Map<number, number[]>(); // src -> positions in `pages`
  const seenBase = new Set<number>();
  pages.forEach((p, i) => {
    if (p.src === base && !seenBase.has(p.index)) { seenBase.add(p.index); result[i] = original[p.index]; return; }
    const list = bySrc.get(p.src) ?? []; list.push(i); bySrc.set(p.src, list);
  });
  // Links to pages that are not exported go, before anything is copied (prepareLinks).
  for (const s of new Set(pages.map((p) => p.src))) {
    try { prepareLinks(s === base ? out : libs.get(s)!, new Set(pages.filter((p) => p.src === s).map((p) => p.index)), s !== base); }
    catch (e) { warn(`links of source #${s}`, e); }
  }
  for (const [src, pos] of bySrc) {
    const lib = src === base ? out : libs.get(src)!;
    const cv = src === base ? undefined : carry.get(src);
    const indices = pos.map((i) => pages[i].index);
    // Page refs inside the copies map to the first output page of that source page: a base page itself, else
    // its first copy (refs reserved here so the seed can name them).
    const refs = pos.map(() => out.context.nextRef());
    const srcRefs = lib.getPages().map((p) => p.ref);
    const seed = new Map<PDFRef, PDFRef>();
    if (src === base) for (const j of seenBase) seed.set(srcRefs[j], srcRefs[j]);
    else indices.forEach((j, k) => { if (!seed.has(srcRefs[j])) seed.set(srcRefs[j], refs[k]); });
    const copied = await copyIn(out, lib, indices, refs, seed, cv);
    pos.forEach((i, k) => { result[i] = copied[k]; });
  }

  // Leaves moved to the root lose whatever they inherited from intermediate nodes: materialise it.
  for (const p of original) {
    for (const k of INHERITABLE) {
      const name = PDFName.of(k);
      if (p.node.get(name)) continue;
      const v = p.node.getInheritableAttribute(name);
      if (v) p.node.set(name, v);
    }
  }
  for (let i = original.length - 1; i >= 0; i--) out.removePage(i);
  for (const p of result) out.addPage(p!);
  return result as PDFPage[];
}

// ---- outline (bookmarks) --------------------------------------------------------------------
/** An outline item while the output outline is rebuilt. `gone`: it points at a page that is not in the output. */
interface ONode { ref: PDFRef; dict: PDFDict; open: boolean; gone: boolean; kids: ONode[] }
const ON = (k: string) => PDFName.of(k);

/** The named destinations of a document (catalog /Dests and the /Names /Dests name tree), by name. */
function namedDests(lib: PDFDocument): Map<string, PDFObject> {
  const out = new Map<string, PDFObject>();
  const seen = new Set<PDFDict>();
  const walk = (n: PDFDict | undefined, depth: number) => {
    if (!n || seen.has(n) || depth > 32) return;
    seen.add(n);
    const names = n.lookupMaybe(ON('Names'), PDFArray);
    for (let i = 0; names && i + 1 < names.size(); i += 2) {
      const k = names.lookup(i);
      if ((k instanceof PDFString || k instanceof PDFHexString) && !out.has(k.decodeText())) out.set(k.decodeText(), names.get(i + 1));
    }
    const kids = n.lookupMaybe(ON('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(lib.catalog.lookupMaybe(ON('Names'), PDFDict)?.lookupMaybe(ON('Dests'), PDFDict), 0);
  for (const [k, v] of lib.catalog.lookupMaybe(ON('Dests'), PDFDict)?.entries() ?? []) if (!out.has(k.decodeText())) out.set(k.decodeText(), v);
  return out;
}

/** An explicit destination array for a /Dest or GoTo /D value (array, name, string, or a dict with /D). */
function explicitDest(lib: PDFDocument, names: () => Map<string, PDFObject>, v: PDFObject | undefined, depth = 0): PDFArray | undefined {
  if (!v || depth > 4) return undefined;
  const o = v instanceof PDFRef ? lib.context.lookup(v) : v;
  if (o instanceof PDFArray) return o;
  if (o instanceof PDFDict) return explicitDest(lib, names, o.get(ON('D')), depth + 1);
  if (o instanceof PDFName || o instanceof PDFString || o instanceof PDFHexString) return explicitDest(lib, names, names().get(o.decodeText()), depth + 1);
  return undefined;
}

/** Where an outline item goes: an explicit destination, `undefined` for no page destination (title only, URI or
 *  another action), `null` for a page destination that cannot be resolved (already broken in the file). */
function itemDest(lib: PDFDocument, names: () => Map<string, PDFObject>, item: PDFDict): PDFArray | null | undefined {
  const dest = item.get(ON('Dest'));
  if (dest) return explicitDest(lib, names, dest) ?? null;
  const a = item.lookupMaybe(ON('A'), PDFDict);
  if (a && a.lookupMaybe(ON('S'), PDFName) === ON('GoTo')) return explicitDest(lib, names, a.get(ON('D'))) ?? null;
  return undefined;
}

/** The target page of an explicit destination as an index into `pageRefs` (the document's pages), or -1. */
function destIndex(lib: PDFDocument, d: PDFArray, pageRefs: PDFRef[]): number {
  const t = d.size() ? d.get(0) : undefined;
  if (t instanceof PDFRef) return pageRefs.indexOf(t);
  const n = t && lib.context.lookup(t);
  return n instanceof PDFNumber && Number.isInteger(n.asNumber()) && n.asNumber() >= 0 && n.asNumber() < pageRefs.length ? n.asNumber() : -1;
}

/** Outline items of `lib` as a tree (null when the outline is malformed: an item that is not an indirect dict). */
function readOutline(lib: PDFDocument, mark: (item: PDFDict) => Pick<ONode, 'gone'> & { dict?: PDFDict }): ONode[] | null {
  const root = lib.catalog.lookupMaybe(ON('Outlines'), PDFDict);
  if (!root) return [];
  const seen = new Set<PDFRef>();
  let bad = false;
  const list = (parent: PDFDict, depth: number): ONode[] => {
    const out: ONode[] = [];
    for (let r = parent.get(ON('First')); r && !bad;) {
      if (!(r instanceof PDFRef) || seen.has(r) || depth > 64) { bad = bad || !(r instanceof PDFRef) || depth > 64; break; }
      seen.add(r);
      const d = lib.context.lookup(r);
      if (!(d instanceof PDFDict)) { bad = true; break; }
      const m = mark(d);
      out.push({ ref: r, dict: m.dict ?? d, open: (d.lookupMaybe(ON('Count'), PDFNumber)?.asNumber() ?? 0) > 0, gone: m.gone, kids: list(d, depth + 1) });
      r = d.get(ON('Next'));
    }
    return out;
  };
  const items = list(root, 0);
  return bad ? null : items;
}

/** Drop the items that are gone, promoting their remaining children into their place. */
const pruneOutline = (nodes: ONode[]): ONode[] => nodes.flatMap((n) => {
  const kids = pruneOutline(n.kids);
  if (n.gone) return kids;
  n.kids = kids;
  return [n];
});

/** Write Parent/Prev/Next/First/Last/Count of `nodes` (children of `parent`); returns the number of items
 *  visible under `parent` when it is open. */
function linkOutline(parent: PDFRef, nodes: ONode[]): number {
  let visible = 0;
  nodes.forEach((n, i) => {
    const d = n.dict;
    d.set(ON('Parent'), parent);
    if (i > 0) d.set(ON('Prev'), nodes[i - 1].ref); else d.delete(ON('Prev'));
    if (i + 1 < nodes.length) d.set(ON('Next'), nodes[i + 1].ref); else d.delete(ON('Next'));
    const v = linkOutline(n.ref, n.kids);
    if (n.kids.length) {
      d.set(ON('First'), n.kids[0].ref); d.set(ON('Last'), n.kids[n.kids.length - 1].ref);
      d.set(ON('Count'), PDFNumber.of(n.open ? v : -v)); // ISO 32000-1 12.3.3: negative = closed
    } else { d.delete(ON('First')); d.delete(ON('Last')); d.delete(ON('Count')); }
    visible += 1 + (n.open ? v : 0);
  });
  return visible;
}

/** Make the output outline valid for the exported pages. The base document's items whose destination page
 *  (direct /Dest, named destination or GoTo action) is no longer in the page tree are removed, their children
 *  promoted into their place; items without a page destination are kept. Other sources' outlines are copied
 *  in after it, in the order those sources first appear, each item pointing at the first output copy of its
 *  page (a fresh dict: Title, C, F, an explicit /Dest, or a URI / Named / GoToR action); items whose page was
 *  not brought in are dropped by the same rule. Nothing is touched when nothing would change.
 *  `before`: the base document's page refs before arrangePages. */
function fixOutline(out: PDFDocument, base: number, before: PDFRef[], pages: PageRec[], pdfPages: PDFPage[], libs: Map<number, PDFDocument>) {
  const now = new Set(pdfPages.map((p) => p.ref));
  const lazy = (lib: PDFDocument) => { let m: Map<string, PDFObject> | undefined; return () => (m ??= namedDests(lib)); };
  let changed = false;
  const baseNames = lazy(out);
  const moved = pdfPages.length !== before.length || pdfPages.some((p, i) => p.ref !== before[i]);
  const baseItems = readOutline(out, (item) => {
    const d = itemDest(out, baseNames, item);
    const i = d ? destIndex(out, d, before) : -1;
    const gone = i >= 0 && !now.has(before[i]);
    changed ||= gone;
    // an integer page index (only valid for remote files) would now be another page: point it at the page itself
    if (d && i >= 0 && !gone && moved && !(d.get(0) instanceof PDFRef)) d.set(0, before[i]);
    return { gone };
  });
  if (!baseItems) { warn('outline', 'malformed outline left as it is'); return; }

  // first output page of each (source, page index)
  const firstOut = new Map<string, PDFRef>();
  pages.forEach((p, i) => { if (!firstOut.has(`${p.src}:${p.index}`)) firstOut.set(`${p.src}:${p.index}`, pdfPages[i].ref); });
  const others: ONode[] = [];
  const c = out.context;
  for (const s of new Set(pages.map((p) => p.src))) {
    if (s === base) continue;
    const lib = libs.get(s)!;
    const refs = lib.getPages().map((p) => p.ref);
    const names = lazy(lib);
    const copier = PDFObjectCopier.for(lib.context, c);
    const items = readOutline(lib, (item) => {
      const fresh = c.obj({});
      for (const k of ['Title', 'C', 'F']) { const v = item.get(ON(k)); if (v) fresh.set(ON(k), copier.copy(v)); }
      if (!fresh.get(ON('Title'))) fresh.set(ON('Title'), PDFHexString.fromText(''));
      const d = itemDest(lib, names, item);
      if (d) {
        const i = destIndex(lib, d, refs);
        const to = i >= 0 ? firstOut.get(`${s}:${i}`) : undefined;
        if (i >= 0 && !to) return { gone: true, dict: fresh };
        if (to) fresh.set(ON('Dest'), c.obj([to, ...d.asArray().slice(1).map((v) => copier.copy(v))]));
      } else if (d === undefined) {
        const a = item.lookupMaybe(ON('A'), PDFDict);
        const kind = a?.lookupMaybe(ON('S'), PDFName)?.decodeText();
        if (a && (kind === 'URI' || kind === 'Named' || kind === 'GoToR')) {
          const shallow = a.clone(lib.context);
          shallow.delete(ON('Next')); // a chained action could lead anywhere in the source
          fresh.set(ON('A'), copier.copy(shallow));
        }
      } // d === null: broken in its own file, kept as a title
      return { gone: false, dict: fresh };
    });
    if (!items) { warn('outline', `malformed outline of source #${s} not copied`); continue; }
    // the item dicts are fresh: give them refs of the output
    const reg = (ns: ONode[]) => { for (const n of ns) { n.ref = c.register(n.dict); reg(n.kids); } };
    const kept = pruneOutline(items);
    reg(kept);
    others.push(...kept);
  }
  if (!changed && !others.length) return;

  const items = [...pruneOutline(baseItems), ...others];
  const catalog = out.catalog;
  if (!items.length) {
    catalog.delete(ON('Outlines'));
    if (catalog.lookupMaybe(ON('PageMode'), PDFName) === ON('UseOutlines')) catalog.delete(ON('PageMode'));
    return;
  }
  const had = catalog.get(ON('Outlines'));
  let rootRef: PDFRef;
  if (had instanceof PDFRef) rootRef = had;
  else {
    rootRef = c.register(catalog.lookupMaybe(ON('Outlines'), PDFDict) ?? c.obj({ Type: 'Outlines' }));
    catalog.set(ON('Outlines'), rootRef);
  }
  const root = c.lookup(rootRef, PDFDict);
  root.set(ON('First'), items[0].ref);
  root.set(ON('Last'), items[items.length - 1].ref);
  root.set(ON('Count'), PDFNumber.of(linkOutline(rootRef, items)));
}

/** Write the user's edited bookmarks (doc.outline) as the document's outline, replacing whatever the base had:
 *  fresh item dicts with /Title, /Dest [page /XYZ null null null] to the output page of the node's PageRec, /F for
 *  bold / italic, /C for a colour, /Count signed by the open state. A node whose page is not in this output
 *  (deleted, or left out of a partial export) is dropped, its children promoted into its place; a node without a
 *  page is a title only, unless it opens something else: the source item's own /A or /Dest (`orig`, while that
 *  source is in the output: as it is for the base document, copied without /Next for another source, and only a
 *  URI / Named / GoToR / Launch / JavaScript action, which cannot drag pages along), else a URI action to `url`.
 *  The base's old item objects stay in the file, unreferenced. */
function writeEditedOutline(out: PDFDocument, nodes: OutlineNode[], pages: PageRec[], pdfPages: PDFPage[], libs?: Map<number, PDFDocument>, base?: number) {
  const c = out.context;
  const refOf = new Map(pages.map((p, i) => [p.id, pdfPages[i].ref]));
  const trees = new Map<number, ONode[] | null>();
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim() || 'Untitled';
  /** the source's own item a node came from (null when that source is not in the output or the item is not found) */
  const origItem = (o: NonNullable<OutlineNode['orig']>): { lib: PDFDocument; item: PDFDict } | null => {
    const lib = libs?.get(o.src);
    if (!lib) return null;
    if (!trees.has(o.src)) trees.set(o.src, readOutline(lib, () => ({ gone: false })));
    let list = trees.get(o.src), n: ONode | undefined;
    for (const i of o.path) { n = list?.[i]; list = n?.kids; }
    const t = n?.dict.lookupMaybe(ON('Title'), PDFString, PDFHexString)?.decodeText();
    return n && t !== undefined && norm(t) === o.title ? { lib, item: n.dict } : null;
  };
  const copyAction = (o: NonNullable<OutlineNode['orig']>, dict: PDFDict): boolean => {
    const f = origItem(o);
    if (!f) return false;
    if (o.src === base) {
      for (const k of ['A', 'Dest']) { const v = f.item.get(ON(k)); if (v) dict.set(ON(k), v); }
      return !!(dict.get(ON('A')) || dict.get(ON('Dest')));
    }
    const a = f.item.lookupMaybe(ON('A'), PDFDict);
    const kind = a?.lookupMaybe(ON('S'), PDFName)?.decodeText();
    if (!a || !['URI', 'Named', 'GoToR', 'Launch', 'JavaScript'].includes(kind ?? '')) return false;
    const shallow = a.clone(f.lib.context);
    shallow.delete(ON('Next')); // a chained action could lead anywhere in the source
    dict.set(ON('A'), PDFObjectCopier.for(f.lib.context, c).copy(shallow));
    return true;
  };
  const conv = (ns: OutlineNode[]): ONode[] => ns.map((n) => {
    const dict = c.obj({});
    dict.set(ON('Title'), PDFHexString.fromText(n.title));
    const to = n.page === null ? undefined : refOf.get(n.page);
    if (to) dict.set(ON('Dest'), c.obj([to, 'XYZ', null, null, null]));
    else if (n.page === null && !(n.orig && copyAction(n.orig, dict)) && n.url) dict.set(ON('A'), c.obj({ S: 'URI', URI: PDFHexString.of(Array.from(new TextEncoder().encode(n.url), (b) => b.toString(16).padStart(2, '0')).join('')) }));
    if (n.color) dict.set(ON('C'), c.obj(n.color.map((v) => Math.max(0, Math.min(1, v)))));
    const flags = (n.italic ? 1 : 0) | (n.bold ? 2 : 0);
    if (flags) dict.set(ON('F'), PDFNumber.of(flags));
    return { ref: c.nextRef(), dict, open: !!n.open, gone: n.page !== null && !to, kids: conv(n.children) };
  });
  const items = pruneOutline(conv(nodes));
  const reg = (ns: ONode[]) => { for (const n of ns) { c.assign(n.ref, n.dict); reg(n.kids); } };
  reg(items);
  const catalog = out.catalog;
  if (!items.length) {
    catalog.delete(ON('Outlines'));
    if (catalog.lookupMaybe(ON('PageMode'), PDFName) === ON('UseOutlines')) catalog.delete(ON('PageMode'));
    return;
  }
  const rootRef = c.register(c.obj({ Type: 'Outlines' }));
  catalog.set(ON('Outlines'), rootRef);
  const root = c.lookup(rootRef, PDFDict);
  root.set(ON('First'), items[0].ref);
  root.set(ON('Last'), items[items.length - 1].ref);
  root.set(ON('Count'), PDFNumber.of(linkOutline(rootRef, items)));
}

/** After the pages are arranged (and the outline is fixed, which still resolves names to removed pages): the base
 *  document's /OpenAction to a page that is not exported is dropped, and its named destinations (catalog /Dests
 *  and the /Names /Dests name tree) of such pages are removed, the tree kept valid (empty nodes removed, /Limits
 *  recomputed). An integer page index in what is kept becomes the page's ref. Nothing happens when the pages are
 *  the base's own, all of them, in their order. `before`: the base's page refs before arrangePages. */
function fixDests(out: PDFDocument, before: PDFRef[], pdfPages: PDFPage[]) {
  const moved = pdfPages.length !== before.length || pdfPages.some((p, i) => p.ref !== before[i]);
  if (!moved) return;
  const c = out.context, catalog = out.catalog;
  const now = new Set(pdfPages.map((p) => p.ref));
  /** -1: no page of this document (or not a destination); else the index into `before`. */
  const target = (v: PDFObject | undefined, names: () => Map<string, PDFObject>): { i: number; arr?: PDFArray } => {
    const arr = explicitDest(out, names, v);
    return arr ? { i: destIndex(out, arr, before), arr } : { i: -1 };
  };
  const relink = (t: { i: number; arr?: PDFArray }) => { if (t.arr && t.i >= 0 && !(t.arr.get(0) instanceof PDFRef)) t.arr.set(0, before[t.i]); };
  const gone = (t: { i: number }) => t.i >= 0 && !now.has(before[t.i]);

  let names: Map<string, PDFObject> | undefined;
  const lazyNames = () => (names ??= namedDests(out));
  const open = catalog.get(ON('OpenAction'));
  if (open) {
    const o = open instanceof PDFRef ? c.lookup(open) : open;
    const goTo = o instanceof PDFArray || (o instanceof PDFDict && o.lookupMaybe(ON('S'), PDFName) === ON('GoTo'));
    const t = goTo ? target(open, lazyNames) : { i: -1 };
    if (gone(t)) catalog.delete(ON('OpenAction'));
    else relink(t);
  }

  const none = () => new Map<string, PDFObject>(); // names inside the dictionaries are not followed further
  const dests = catalog.lookupMaybe(ON('Dests'), PDFDict);
  if (dests) {
    for (const [k, v] of dests.entries()) {
      const t = target(v, none);
      if (gone(t)) dests.delete(k); else relink(t);
    }
  }

  // name tree: prune the leaves, drop nodes left empty, recompute /Limits on the way up
  const str = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o : undefined);
  const seen = new Set<PDFDict>();
  /** Returns [first key, last key] of what remains under `n`, or null when nothing does. */
  const prune = (n: PDFDict, depth: number, root: boolean): [PDFObject, PDFObject] | null => {
    if (seen.has(n) || depth > 32) return null;
    seen.add(n);
    let first: PDFObject | undefined, last: PDFObject | undefined;
    const kids = n.lookupMaybe(ON('Kids'), PDFArray);
    if (kids) {
      const keep: PDFObject[] = [];
      for (let i = 0; i < kids.size(); i++) {
        const k = kids.lookupMaybe(i, PDFDict);
        const lim = k ? prune(k, depth + 1, false) : null;
        if (!lim) continue;
        keep.push(kids.get(i));
        first ??= lim[0]; last = lim[1];
      }
      if (keep.length < kids.size()) n.set(ON('Kids'), c.obj(keep));
    }
    const arr = n.lookupMaybe(ON('Names'), PDFArray);
    if (arr) {
      const keep: PDFObject[] = [];
      for (let i = 0; i + 1 < arr.size(); i += 2) {
        const k = str(arr.lookup(i));
        const t = target(arr.get(i + 1), none);
        if (k && gone(t)) continue;
        relink(t);
        keep.push(arr.get(i), arr.get(i + 1));
        first ??= arr.get(i); last = arr.get(i);
      }
      if (keep.length < arr.size()) n.set(ON('Names'), c.obj(keep));
    }
    if (!first || !last) return null;
    if (!root && n.get(ON('Limits'))) n.set(ON('Limits'), c.obj([first, last]));
    return [first, last];
  };
  const tree = catalog.lookupMaybe(ON('Names'), PDFDict);
  const root = tree?.lookupMaybe(ON('Dests'), PDFDict);
  if (tree && root && !prune(root, 0, true)) tree.delete(ON('Dests'));
}

// ---- main ----------------------------------------------------------------------------------
/** The current document as a PDF. `only`: export just the pages with these PageRec ids (in document order;
 *  unknown ids are ignored), each exactly as in a full export. */
export async function buildPdf(opts?: { only?: string[]; omit?: string[] }): Promise<Uint8Array> {
  const doc = getState().doc;
  if (!doc.pages.length) throw new Error('The document has no pages.');
  const want = opts?.only && new Set(opts.only);
  const pages = want ? doc.pages.filter((p) => want.has(p.id)) : doc.pages;
  if (!pages.length) throw new Error('None of the selected pages is in the document.');
  // a pending redaction mark must never end up in a file as a mere drawing over content that is still there
  if (doc.objs.some((o) => o.type === 'redact')) throw new Error('The document has redaction marks that are not applied yet. Apply them first.');
  const base = pages[0].src;

  const libs = new Map<number, PDFDocument>();
  for (const s of new Set(pages.map((p) => p.src))) {
    const src = sources[s];
    if (!src) throw new Error(`Missing source document #${s}.`);
    libs.set(s, await PDFDocument.load(src.bytes, { updateMetadata: false }));
  }
  const carry = new Map<number, Carry>();
  // changes to the sources' own annotations are per working page: applied after the pages are copied (annots.ts)
  const marked = hasMarks(doc.annots, pages);
  // the sources' own calculated fields get their up-to-date values (calcLive.ts)
  const calc = await sourceCalcForms(doc);
  for (const [s, lib] of libs) {
    if (marked) tagAnnots(lib);
    applyForms(lib, s, calc.forms);
    setCalcValues(lib, s, calc.calcs);
    // a signature value belongs to the bytes of the file it signed, and this is a new file: flatten the signed
    // fields (their appearance stays on the page, the signature is gone) rather than leave one viewers call broken
    if (s === base && hasAcroForm(lib) && lib.getForm().getFields().some((f) => isSignedField(f.acroField.dict))) {
      flattenUpright(lib, (f) => isSignedField(f.acroField.dict));
      dropDanglingAnnots(lib);
      dropSignatureLeftovers(lib);
    }
    // copyPages does not carry the AcroForm: other sources' fields are carried over (prepareCarry, attachCarried)
    if (s === base || !hasAcroForm(lib)) continue;
    try {
      const cv = prepareCarry(lib, s, new Set(pages.filter((p) => p.src === s).map((p) => p.index)));
      if (cv) carry.set(s, cv);
    } catch (e) {
      // fall back to baking them into their pages
      warn(`form fields of source #${s} (flattened instead)`, e);
      flattenForm(lib, pages.some((p) => p.src === s && !!skewOf(p)));
    }
  }
  const out = libs.get(base)!;

  const before = out.getPages().map((p) => p.ref);
  const pdfPages = await arrangePages(out, base, pages, libs, carry);
  // deleted source annotations, edited comments and Inkvero's replies, on each output page (before the deskew
  // below turns what is left, and before shared annotations are counted for it)
  if (marked) applyAnnotMarks(out, pages.map((p, i) => ({ page: pdfPages[i], id: p.id })), doc.annots);
  pruneFields(out);
  try { attachCarried(out, pages, pdfPages, carry); } catch (e) { warn('form fields of other sources', e); }
  try {
    if (doc.outline) writeEditedOutline(out, doc.outline, pages, pdfPages, libs, base);
    else fixOutline(out, base, before, pages, pdfPages, libs);
  } catch (e) { warn('outline', e); }
  try { fixDests(out, before, pdfPages); } catch (e) { warn('destinations', e); }

  const outOf = new Map(pages.map((p, i) => [p.id, pdfPages[i].ref]));
  const ctx: Ctx = {
    out, fonts: new Map(), images: new Map(), pageRefs: pdfPages.map((p) => p.ref),
    linkRefs: doc.pages.map((p) => outOf.get(p.id) ?? null),
    radios: new Map(), usedNames: null, hlGS: new Map(),
    base, curSrc: base, fontLibs: new Map(), fontRefs: new Map(), pageFonts: new Map(), skewedAnnots: new Set(),
    annotUse: new Map(), made: new Map(),
  };
  for (const p of pdfPages) {
    const annots = p.node.Annots();
    for (const a of annots?.asArray() ?? []) {
      const d = out.context.lookupMaybe(a, PDFDict);
      if (d) ctx.annotUse.set(d, (ctx.annotUse.get(d) ?? 0) + 1);
    }
  }
  const objsByPage = new Map<string, Obj[]>();
  for (const o of doc.objs) {
    if (opts?.omit?.includes(o.id)) continue; // drawn elsewhere (a signature's appearance: signActions.ts)
    const l = objsByPage.get(o.page) ?? []; l.push(o); objsByPage.set(o.page, l);
  }

  const stamp = { name: getState().ui.name, date: new Date() };
  for (let i = 0; i < pages.length; i++) {
    const rec = pages[i], page = pdfPages[i];
    const pj: PDFPageProxy = await getPage(rec);
    const rotation = (pj.rotate + rec.rot) % 360;
    page.setRotation(degrees(rotation));
    const grow = growOf(rec);
    if (rec.crop || grow.x || grow.y) {
      // display space of the full (possibly grown) page -> user space; a grown page's box reaches past the source page
      const vp = pj.getViewport({ scale: 1, rotation, offsetX: grow.x, offsetY: grow.y });
      const userBox = (r: { x: number; y: number; w: number; h: number }) => {
        const [x0, y0] = vp.convertToPdfPoint(r.x, r.y);
        const [x1, y1] = vp.convertToPdfPoint(r.x + r.w, r.y + r.h);
        return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
      };
      if (grow.x || grow.y) { // the MediaBox must hold the grown box (CropBox is clipped to it)
        const f = fullSize(rec), g = userBox({ x: 0, y: 0, ...f }), m = page.getMediaBox();
        const x = Math.min(g.x, m.x), y = Math.min(g.y, m.y);
        page.setMediaBox(x, y, Math.max(g.x + g.w, m.x + m.width) - x, Math.max(g.y + g.h, m.y + m.height) - y);
      }
      const c = userBox(rec.crop ?? { x: 0, y: 0, ...fullSize(rec) });
      page.setCropBox(c.x, c.y, c.w, c.h);
    }
    // Before any user object: those, like the crop above, are in the straightened space and stay outside.
    if (skewOf(rec)) applySkew(ctx, page, userSkew(pj, rec));
    const objs = objsByPage.get(rec.id);
    // Page numbers, header / footer, watermark: numbered within the whole document, also for a partial export.
    const deco = await fittedItems(doc.decor, doc.pages.indexOf(rec) + 1, doc.pages.length, viewSize(rec), stamp);
    if (!objs?.length && !deco.length) continue;
    const inv = invert(makeViewport(pj, rec, 1).transform as Mat);
    page.node.normalize();
    ctx.curSrc = rec.src;
    if (deco.length) { // over the page's content (a `behind` watermark under it), under the user's objects
      await drawDecor(page, deco, inv, {
        font: async (o, face, texts) => {
          const f = isStandard(face) ? await getFont(ctx, { ...o, font: face }) : await embeddedFont(ctx, face, o, texts);
          return f && canEncode(f, texts) ? f : null;
        },
        draw: (o, m, on) => drawObj(ctx, on, o, m, rotation),
      });
    }
    for (const o of objs ?? []) {
      try { await drawObj(ctx, page, o, inv, rotation); } catch (e) { warn(`object ${o.type} ${o.id}`, e); }
    }
  }

  // calculated fields, and the tab order of the form fields on every page (formExport.ts)
  await finishForms(out, pages, pdfPages, doc.objs, ctx.made);

  // the marks of flattened widgets (flattenUpright) have done their job
  for (const p of pdfPages) {
    const cs = p.node.Contents();
    for (const r of cs instanceof PDFArray ? cs.asArray() : []) {
      const st = out.context.lookup(r);
      if (st instanceof PDFStream) st.dict.delete(UPRIGHT);
    }
  }

  // pdf-lib writes every object it holds, also ones nothing points to any more: the content of deleted pages,
  // removed annotations, replaced streams. They must not end up in the saved file.
  if (marked) untagAnnots(out);
  try { dropUnreachable(out); } catch (e) { warn('dropping unreferenced objects', e); }
  try {
    return await out.save();
  } catch (e) {
    warn('save (retrying without appearance update)', e);
    const af = out.catalog.getAcroForm();
    if (af) af.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
    return out.save({ updateFieldAppearances: false });
  }
}
