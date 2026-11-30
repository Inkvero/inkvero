// OCR: recognise scanned pages with tesseract.js (all local) and give them an invisible text layer.
//
// Pure parts (no DOM, tested in Node by scripts/test-ocr.mjs): wordsFromBlocks, winAnsi, linesOf, placeLine,
// textLayerOps, addTextLayer, engineCache. Browser parts: pageHasText, renderForOcr, startOcr. The run itself (busy overlay,
// cancel, one undo step) is `ocrPages` in actions.ts.
//
// Geometry. A page is recognised AS DISPLAYED but WITHOUT its crop: `full = { ...rec, crop: null }` rendered
// through makeViewport(page, full, s) + skewTransform(full, s), i.e. exactly pageMatrix(page, full, s). Image
// pixels therefore map back to PDF user space through invert(pageMatrix(page, full, s)). Each recognised line is
// drawn in user space along its baseline (on a rotated or deskewed page that is not axis-aligned) as one TJ in
// Helvetica, text rendering mode 3 (invisible), each word starting at its box (see placeLine).
import {
  PDFDocument, PDFOperator, PDFOperatorNames, StandardFonts, TextRenderingMode, beginText, endText,
  popGraphicsState, pushGraphicsState, setCharacterSpacing, setCharacterSqueeze, setFontAndSize, setTextMatrix, setTextRenderingMode,
} from 'pdf-lib';
import type { PDFContext, PDFFont } from 'pdf-lib';
import { apply, invert } from './geom';
import { assets } from './host';
import type { Mat } from './geom';
import { fullSize, getPage, pageMatrix, pdfjs, skewTransform, makeViewport } from './pdf';
import type { PageRec } from './types';

// ---- recognition output -> words ------------------------------------------------------------------------------
export interface Box { x0: number; y0: number; x1: number; y1: number }
/** One recognised word in image pixels (y down). `base` is its line's baseline, `lineH` its line's ink height
 *  (top of the tallest letter to the lowest descender, tilt removed). `eol`: last word of its line. */
export interface OcrWord { text: string; conf: number; box: Box; base: Box | null; lineH: number; eol: boolean }

/** Words below this confidence (tesseract's 0..100) are left out: on the test scans real words score 85-96 and
 *  what scores under 45 is mostly noise (stray marks, punctuation runs, a misread "%IEEE,"). */
export const MIN_CONFIDENCE = 45;

interface TBox { x0: number; y0: number; x1: number; y1: number }
/** The subset of tesseract.js's `blocks` output (worker.recognize(..., { blocks: true })) used here. */
export interface TBlock {
  paragraphs: { lines: { bbox: TBox; baseline?: TBox | null; words: { text: string; confidence: number; bbox: TBox }[] }[] }[];
}

/** Flatten tesseract's blocks into words, dropping empty and low-confidence ones. */
export function wordsFromBlocks(blocks: TBlock[] | null | undefined, minConf = MIN_CONFIDENCE): OcrWord[] {
  const out: OcrWord[] = [];
  for (const b of blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) {
    const bl = l.baseline && l.baseline.x1 > l.baseline.x0 ? { ...l.baseline } : null;
    const slope = bl ? (bl.y1 - bl.y0) / (bl.x1 - bl.x0) : 0;
    const lineH = Math.max(1, l.bbox.y1 - l.bbox.y0 - Math.abs(slope) * (l.bbox.x1 - l.bbox.x0));
    const kept = l.words.filter((w) => w.text.trim() && w.confidence >= minConf && w.bbox.x1 > w.bbox.x0);
    kept.forEach((w, i) => out.push({
      text: w.text.trim(), conf: w.confidence, box: { ...w.bbox }, base: bl, lineH, eol: i === kept.length - 1,
    }));
  }
  return out;
}

// ---- text the standard Helvetica (WinAnsi) can show ---------------------------------------------------------------
const SUBST: Record<string, string> = {
  '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\uFB05': 'st', '\uFB06': 'st',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2212': '-', '\u2032': "'", '\u2033': '"', '\u2009': ' ', '\u202F': ' ',
};
/** `text` reduced to characters in `supported` (code points): NFC first (a decomposed umlaut becomes ü), then a few
 *  substitutions (ligatures, dashes), then the letter without its accents (ā -> a); anything else is dropped. */
export function winAnsi(text: string, supported: ReadonlySet<number>): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    if (supported.has(ch.codePointAt(0)!)) { out += ch; continue; }
    const alt = SUBST[ch] ?? ch.normalize('NFKD').replace(/\p{M}/gu, '');
    for (const c of alt) if (supported.has(c.codePointAt(0)!)) out += c;
  }
  return out;
}

// ---- placement -------------------------------------------------------------------------------------------------
/** How to draw one recognised line: text matrix in PDF user space (unit scale, along the baseline, origin at the
 *  first word's start), font size, horizontal scale (percent), and per word: the string shown (the word, with a
 *  real space after all but the last), its character spacing (Tc) and the TJ adjustment after it (thousandths of
 *  an em) that brings the next word to its box start. `starts`: each word's start along the baseline (user units
 *  from the origin). All lengths here are as drawn in user space; textLayerOps applies the stretch `k`. */
export interface PlacedLine {
  tm: Mat; size: number; tz: number;
  /** x stretch of the text matrix (see X_STRETCH_MAX); 1 = none */
  k: number;
  words: { show: string; tc: number; after: number }[];
  starts: number[];
}

/**
 * Place one recognised line (its words in order, all with the line's `base` and `lineH`) in an image whose pixels
 * map to user space through `inv` (= invert(pageMatrix(page, full, s))). `widthOf(text, size)` is the font's
 * natural width in user units, without kerning (a PDF viewer does not kern).
 *
 * One text matrix, size and horizontal scale for the whole line: pdf.js compares each glyph's position with the
 * previous glyph's in a frame built from the CURRENT text matrix (evaluator compareWithLastPosition /
 * applyInverseRotation), so words drawn with different matrices on a tilted baseline look like separate lines to
 * it. Each word starts exactly at its box (TJ adjustment) and is exactly as wide as its box (Tc: character spacing
 * changes no matrix).
 */
export function placeLine(words: OcrWord[], inv: Mat, widthOf: (text: string, size: number) => number): PlacedLine | null {
  if (!words.length) return null;
  const first = words[0], last = words[words.length - 1], base = first.base;
  const slope = base ? (base.y1 - base.y0) / (base.x1 - base.x0) : 0;
  const by = (w: OcrWord, x: number) => (base ? base.y0 + (x - base.x0) * slope : w.box.y1);
  const [ax, ay] = apply(inv, first.box.x0, by(first, first.box.x0));
  const [bx, bY] = apply(inv, last.box.x1, by(last, last.box.x1));
  const dx = bx - ax, dy = bY - ay, len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return null;
  const ux = dx / len, uy = dy / len;
  // "up" on screen, in user space: perpendicular to the baseline, on the side of the image's -y
  const [tx, ty] = apply(inv, first.box.x0, by(first, first.box.x0) - 1);
  const flip = (tx - ax) * -uy + (ty - ay) * ux < 0 ? -1 : 1;
  const px = Math.sqrt(Math.abs(inv[0] * inv[3] - inv[1] * inv[2])); // user units per image pixel
  const size = Math.max(1, first.lineH * px);
  const along = (w: OcrWord, x: number) => {
    const [x1, y1] = apply(inv, x, by(w, x));
    return (x1 - ax) * ux + (y1 - ay) * uy;
  };
  const shown = words.map((w, i) => (i < words.length - 1 ? w.text + ' ' : w.text));
  const natural = shown.reduce((sum, t) => sum + widthOf(t, size), 0);
  if (!(natural > 0)) return null;
  const tz = (100 * len) / natural, th = tz / 100;
  const starts = words.map((w) => along(w, w.box.x0));
  const out: PlacedLine['words'] = [];
  let pen = 0, minGap = Infinity, inkEnd = 0;
  words.forEach((w, i) => {
    if (i) minGap = Math.min(minGap, starts[i] - inkEnd);
    // character spacing that makes the word's glyphs span its box (the spacing after its last glyph is not ink)
    // The gap to the next word is kept at GAP_FLOOR em or more, or pdf.js drops the space between them (a gap
    // under 0.03 em is "not a space"): shrink the word, else (one letter) move the next one along a little.
    const n = [...w.text].length;
    const floor = GAP_FLOOR * size;
    let span = along(w, w.box.x1) - starts[i];
    if (i < words.length - 1) span = Math.min(span, starts[i + 1] - starts[i] - floor);
    const raw = n > 1 ? (span / th - widthOf(w.text, size)) / (n - 1) : 0;
    const tc = Math.round(Math.max(-0.3 * size, Math.min(0.3 * size, raw)) * 1e4) / 1e4;
    inkEnd = starts[i] + (widthOf(w.text, size) + (n - 1) * tc) * th;
    if (i < words.length - 1 && starts[i + 1] < inkEnd + floor) starts[i + 1] = inkEnd + floor;
    pen += (widthOf(shown[i], size) + [...shown[i]].length * tc) * th;
    let after = 0;
    if (i < words.length - 1) {
      after = Math.round((-(starts[i + 1] - pen) * 100000) / (size * th)) / 100;
      pen += (-after * size * th) / 1000;
    }
    out.push({ show: shown[i], tc, after });
  });
  // the narrowest word gap lands at GAP_TARGET em in pdf.js's measure (see X_STRETCH_MAX)
  const k = Number.isFinite(minGap) ? Math.max(1, Math.min(X_STRETCH_MAX, Math.floor((minGap / (GAP_TARGET * size)) * 100) / 100)) : 1;
  return { tm: [ux, uy, -uy * flip, ux * flip, ax, ay], size, tz, k, words: out, starts };
}

/**
 * The text matrix's x axis may be stretched by a factor k (and the horizontal scale shrunk by it), which draws
 * exactly the same glyphs in the same places. What it changes is pdf.js's text extraction, which measures the gap
 * between two glyphs in text-space units (posX difference / textAdvanceScale) against the font size
 * (pdf.worker.mjs evaluator, getTextContent: NOT_A_SPACE_FACTOR 0.03, TRACKING_SPACE_FACTOR 0.102,
 * compareWithLastPosition, shouldAddWhitespace). A gap between 0.03 and 0.102 em right after a space glyph ends the
 * item and adds a separate " " item: so with every word gap of a line in that window, every word is its own item
 * on the line, with no line break, and the text layer and the editor's search boxes (which spread an item's letters
 * evenly over its width) place every word exactly. Without it the line is one item (gaps of 0.102-0.6 em become a
 * space inside the item) and words drift by up to a few points where the gaps are uneven. k is chosen per line so
 * the narrowest gap measures GAP_TARGET em: gaps up to 2.2 times as wide still split; wider ones become a space
 * inside an item, as without the stretch. A gap under 0.03 em would lose its space, hence the margin, and k = 1
 * when the narrowest gap is already that small.
 */
export const X_STRETCH_MAX = 50;
const GAP_TARGET = 0.045;
/** Smallest word gap drawn, in em (pdf.js reads a gap under 0.03 em as no space). */
const GAP_FLOOR = 0.06;

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
/** Content-stream operators drawing `lines` as invisible text in font resource `fontKey` (a PDFFont of the
 *  document whose context is `ctx` encodes the strings). Wrapped in q/Q and BT/ET, from the default user space. */
export function textLayerOps(lines: PlacedLine[], font: PDFFont, fontKey: string, ctx: PDFContext): PDFOperator[] {
  const ops: PDFOperator[] = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
  let size = -1, tz = -1, tc = 0;
  for (const l of lines) {
    const k = l.k;
    const s = r4(l.size), z = r4(l.tz / k);
    if (s !== size) { ops.push(setFontAndSize(fontKey, s)); size = s; }
    if (z !== tz) { ops.push(setCharacterSqueeze(z)); tz = z; }
    const m = l.tm;
    ops.push(setTextMatrix(r4(m[0] * k), r4(m[1] * k), r4(m[2]), r4(m[3]), r4(m[4]), r4(m[5])));
    for (const w of l.words) {
      // Tc is in unscaled text space: x k (matrix) / k (Tz) = as computed
      if (w.tc !== tc) { ops.push(setCharacterSpacing(w.tc)); tc = w.tc; }
      const arr = ctx.obj(w.after ? [font.encodeText(w.show), w.after] : [font.encodeText(w.show)]);
      ops.push(PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [arr]));
    }
  }
  ops.push(endText(), popGraphicsState());
  return ops;
}

/** The standard Helvetica for this document, embedded once (cached on the document object). */
const fonts = new WeakMap<PDFDocument, Promise<PDFFont>>();
const helvetica = (lib: PDFDocument) => {
  let f = fonts.get(lib);
  if (!f) { f = lib.embedFont(StandardFonts.Helvetica); fonts.set(lib, f); }
  return f;
};

/** Split words into lines at their `eol` flags. */
export function linesOf(words: OcrWord[]): OcrWord[][] {
  const out: OcrWord[][] = [];
  let cur: OcrWord[] = [];
  for (const w of words) { cur.push(w); if (w.eol) { out.push(cur); cur = []; } }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Add `words` (image pixels, mapped to user space by `inv`) to page `index` of `lib` as invisible Helvetica text,
 * one text-showing operation per line. The existing content is wrapped in q/Q first so whatever graphics state it
 * leaves behind cannot move the text. Returns the number of words drawn (a word is dropped when nothing of it is
 * left after reducing it to WinAnsi).
 */
export async function addTextLayer(lib: PDFDocument, index: number, words: OcrWord[], inv: Mat): Promise<number> {
  const font = await helvetica(lib);
  const supported = new Set(font.getCharacterSet());
  // per character: pdf-lib's widthOfTextAtSize applies kerning, which a PDF viewer does not
  const widthOf = (t: string, s: number) => { let w = 0; for (const c of t) w += font.widthOfTextAtSize(c, s); return w; };
  const placed: PlacedLine[] = [];
  let n = 0;
  for (const line of linesOf(words)) {
    const kept = line.map((w) => ({ ...w, text: winAnsi(w.text, supported).trim() })).filter((w) => w.text);
    const p = placeLine(kept, inv, widthOf);
    if (p) { placed.push(p); n += kept.length; }
  }
  if (!placed.length) return 0;
  const page = lib.getPage(index);
  const ctx = lib.context;
  const start = ctx.register(ctx.contentStream([pushGraphicsState()]));
  const end = ctx.register(ctx.contentStream([popGraphicsState()]));
  page.node.wrapContentStreams(start, end);
  const key = page.node.newFontDictionary(font.name, font.ref);
  page.pushOperators(...textLayerOps(placed, font, key.asString().slice(1), ctx));
  return n;
}

// ---- browser: what to recognise and how ------------------------------------------------------------------------
/** A page counts as already having text when pdf.js finds more than this many non-space characters on it. */
export const OWN_TEXT_MIN = 10;
export async function pageHasText(rec: PageRec): Promise<boolean> {
  const page = await getPage(rec);
  const tc = await page.getTextContent();
  let n = 0;
  for (const it of tc.items) if ('str' in it) n += it.str.replace(/\s+/g, '').length;
  return n > OWN_TEXT_MIN;
}

/** Recognition resolution: 300 dpi (what tesseract is tuned for), capped by pixel count for large pages. */
export const OCR_DPI = 300;
export const OCR_MAX_PIXELS = 12_000_000;

/** Render the whole page (crop ignored, rot and skew applied) at about OCR_DPI as a grey PGM image, plus the
 *  matrix from its pixels back to PDF user space. */
export async function renderForOcr(rec: PageRec): Promise<{ image: Uint8Array; inv: Mat; dpi: number }> {
  const full: PageRec = { ...rec, crop: null };
  const page = await getPage(full);
  const f = fullSize(full);
  const s = Math.min(OCR_DPI / 72, Math.sqrt(OCR_MAX_PIXELS / (f.w * f.h)));
  const w = Math.max(1, Math.round(f.w * s)), h = Math.max(1, Math.round(f.h * s));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This page is too large to recognise.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  await page.render({
    canvas, viewport: makeViewport(page, full, s), transform: skewTransform(full, s) ?? undefined,
    annotationMode: pdfjs.AnnotationMode.DISABLE, // the page's own content only, not form fields or comments
  }).promise;
  const rgba = ctx.getImageData(0, 0, w, h).data;
  canvas.width = canvas.height = 0;
  const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);
  const image = new Uint8Array(head.length + w * h);
  image.set(head);
  for (let i = 0, j = 0, o = head.length; i < w * h; i++, j += 4) image[o + i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return { image, inv: invert(pageMatrix(page, full, s)), dpi: Math.round(s * 72) };
}

export type OcrLang = 'eng' | 'deu';
export interface OcrEngine {
  recognize(image: Uint8Array, dpi: number, onProgress: (p: number) => void): Promise<OcrWord[]>;
  terminate(): Promise<void>;
}

/** Start one tesseract.js worker (LSTM only) for `langs`, everything served from the host's OCR folder (host.ts; copied
 *  there by `inkvero-copy-assets`): the worker script, the wasm core and the language data. Nothing comes from a CDN. */
export async function startOcr(langs: OcrLang[], onStatus: (status: string, progress: number) => void): Promise<OcrEngine> {
  const T = await import('tesseract.js');
  const createWorker = T.createWorker ?? (T as unknown as { default: typeof T }).default.createWorker;
  const base = assets().ocr;
  let onJob: ((p: number) => void) | null = null;
  let fail: ((e: unknown) => void) | null = null;
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  const worker = await Promise.race([failed, createWorker(langs.join('+'), 1 /* OEM.LSTM_ONLY */, {
    workerPath: base + 'worker.min.js',
    corePath: base + 'core/', // a directory: the worker picks the relaxed-SIMD, SIMD or plain LSTM build
    langPath: base + 'lang/',
    gzip: true,
    cacheMethod: 'none', // served locally already; no second copy in IndexedDB
    workerBlobURL: false,
    logger: (m) => {
      if (m.status === 'recognizing text') onJob?.(m.progress);
      else onStatus(m.status, m.progress);
    },
    // tesseract.js rethrows worker errors from its message handler unless this is set; and a failed language
    // load leaves createWorker pending forever, so the first error also ends the wait here.
    errorHandler: (e) => fail?.(e),
  })]).finally(() => { fail = null; }).catch((e) => {
    throw new Error(`The text recognition engine could not start (${e instanceof Error ? e.message : String(e ?? 'unknown error')}).`);
  });
  await worker.setParameters({ tessedit_pageseg_mode: '3' as never }); // fully automatic layout (columns, blocks)
  return {
    async recognize(image, dpi, onProgress) {
      onJob = onProgress;
      try {
        await worker.setParameters({ user_defined_dpi: String(dpi) } as never);
        const r = await worker.recognize(image as never, {}, { blocks: true, text: false });
        return wordsFromBlocks(r.data.blocks as unknown as TBlock[]);
      } finally { onJob = null; }
    },
    async terminate() { await worker.terminate(); },
  };
}

// ---- one engine kept between runs ----------------------------------------------------------------------------
/** A kept engine in use. `release` hands it back (once); `broken`: a recognition failed, do not keep it. */
export interface EngineLease { engine: OcrEngine; release(broken?: boolean): void }

/**
 * Keeps at most one engine (the languages last asked for), so that starting it (slow the first time) can happen
 * ahead of a run and happens once. `warm` starts it, if need be, without using it; `lease` gives it to a run,
 * joining a start already under way. Asking for other languages retires the old engine, which is terminated as
 * soon as it has started and nobody uses it. A failed start is forgotten, so the next call tries again.
 */
export function engineCache(start: typeof startOcr) {
  type Status = (status: string, progress: number) => void;
  interface Slot {
    key: string; engine: Promise<OcrEngine>; ready: boolean; users: number; retired: boolean; listeners: Set<Status>;
  }
  let cur: Slot | null = null;
  /** Terminate a retired engine nobody uses (each slot gets here once). */
  const end = (s: Slot) => { void s.engine.then((e) => e.terminate()).catch(() => {}); };
  const retire = (s: Slot) => {
    if (s.retired) return;
    s.retired = true;
    if (cur === s) cur = null;
    if (!s.users) end(s);
  };
  const slotFor = (langs: OcrLang[]): Slot => {
    const key = langs.join('+');
    if (cur?.key === key) return cur;
    if (cur) retire(cur);
    const listeners = new Set<Status>();
    const engine = start(langs, (status, p) => { for (const l of listeners) l(status, p); });
    const s: Slot = { key, engine, ready: false, users: 0, retired: false, listeners };
    cur = s;
    engine.then(() => { s.ready = true; }, () => retire(s));
    return s;
  };
  return {
    /** The engine for `langs` has started and is kept. */
    ready: (langs: OcrLang[]) => cur?.key === langs.join('+') && cur.ready,
    /** Start the engine for `langs` in the background. Resolves to whether it started; never rejects. */
    warm: (langs: OcrLang[]): Promise<boolean> => slotFor(langs).engine.then(() => true, () => false),
    async lease(langs: OcrLang[], onStatus: Status = () => {}): Promise<EngineLease> {
      const s = slotFor(langs);
      s.users++;
      s.listeners.add(onStatus);
      let engine: OcrEngine;
      try { engine = await s.engine; } catch (e) { s.users--; throw e; } finally { s.listeners.delete(onStatus); }
      let held = true;
      return {
        engine,
        release(broken = false) {
          if (!held) return;
          held = false;
          s.users--;
          if (s.retired) { if (!s.users) end(s); } else if (broken) retire(s);
        },
      };
    },
  };
}
/** The app's engine: warmed when the OCR panel opens, used by `ocrPages`, kept for the next run. */
export const ocrEngine = engineCache(startOcr);
