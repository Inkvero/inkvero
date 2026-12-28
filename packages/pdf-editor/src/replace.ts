// Bulk find / replace.
// PDF text cannot be edited in place reliably, so each match in the page content is covered with a patch
// in the sampled background colour and the replacement is set on top as a text object in a matching
// font, size and colour. Matches inside text objects the user added are replaced directly.
import type { PDFPageProxy } from 'pdfjs-dist';
import { getPage, makeViewport, pageMatrix, skewTransform, sources, viewSize } from './pdf';
import { renderWith } from './annots';
import { COLUMN_GAP } from '@inkvero/core/textLine'; // a gap on a line this many sizes wide separates columns
import { scanFonts } from './pdftext';
import type { FontInfo } from './pdftext';
import { apply, baseStyle, invert } from './geom';
import type { Mat } from './geom';
import { checkpoint, getState, setDoc, setUI, uid } from './store';
import { CSS_FONT, firstBaseline, TEXT_ASC, TEXT_LINE, TEXT_PAD } from './types';
import type { FontName, Hit, Obj, PageRec, Rect } from './types';

export interface FindOptions {
  matchCase?: boolean; wholeWord?: boolean;
  /** limit to one page id */ page?: string;
  /** 'cover' (default): patch over the old text and set the new text on top.
   *  'rewrite': edit the page's own text so the old text is really gone (see rewrite.ts). */
  mode?: 'cover' | 'rewrite';
  /** cover mode: when a replacement makes a line longer than its paragraph, rewrap the rest of the paragraph
   *  (default true). */
  reflow?: boolean;
}
export interface ReplaceResult {
  replaced: number;
  /** matches left untouched */ skipped: number;
  /** why matches were skipped, ready to show to the user (empty when skipped is 0) */ reason?: string;
  /** cover mode: replaced matches set in a look-alike standard font because the document's font lacks letters the new text needs */
  substituted?: number;
  /** cover mode: replacements left running past their paragraph's right edge (no room to rewrap, or the line
   *  could not be rewrapped); rewrite mode: replaced lines that now run past it (an estimate). */
  overflowed?: number;
  /** why, ready to show to the user (empty when overflowed is 0) */ overflowReason?: string;
  /** cover mode: replacements whose paragraph needed more lines and got them by moving the text below it down */
  pushed?: number;
}

/** A text fragment. `s`/`p` are its origin in the text's own frame: `s` along the baseline direction, `p` across it. */
interface Item { str: string; s: number; p: number; cos: number; sin: number; width: number; height: number; fontName: string; angle: number }
/** Text-frame point (along, across) -> PDF user space. */
const toPdf = (it: Item, s: number, p: number): [number, number] => [s * it.cos - p * it.sin, s * it.sin + p * it.cos];
interface Run { text: string; map: { item: Item; i: number }[] } // map[k] = source of character k
interface RunMatches { rec: PageRec; run: Run; ms: { index: number; len: number }[] }
type Styles = Record<string, { ascent?: number; descent?: number; fontFamily?: string }>;

// Geometry: items, runs and the text cache are in PDF user space (they depend only on the source page). Everything
// shown or created (hits, patches, text objects) is in visible display space, reached through pageMatrix, which
// includes rot, crop and skew. Boxes are taken around the four corners of the text frame AFTER mapping, so text
// that is tilted in user space but straight on screen (an OCR layer on a deskewed scan) gets a tight box.
const textCache = new Map<string, { runs: Run[]; styles: Record<string, { ascent?: number; descent?: number; fontFamily?: string }> }>();
let measureCtx: CanvasRenderingContext2D | null = null;
function metrics(text: string, font: string) {
  measureCtx ??= document.createElement('canvas').getContext('2d')!;
  measureCtx.font = font;
  return measureCtx.measureText(text);
}
const measure = (text: string, font: string) => metrics(text, font).width;
/** x position (PDF units, relative to item start) of the gap before character i of an item. */
function offsetIn(item: Item, i: number, family: string) {
  if (i <= 0) return 0;
  if (i >= item.str.length) return item.width;
  const font = `100px ${family}`;
  const total = measure(item.str, font);
  return total ? (item.width * measure(item.str.slice(0, i), font)) / total : (item.width * i) / item.str.length;
}

async function pageText(rec: PageRec) {
  const key = `${rec.src}:${rec.index}`;
  let hit = textCache.get(key);
  if (hit) return hit;
  const page = await getPage(rec);
  const tc = await page.getTextContent();
  const runs: Run[] = [];
  let run: Run | null = null, prev: Item | null = null;
  for (const raw of tc.items) {
    if (!('str' in raw)) continue;
    const t = raw.transform as number[];
    const angle = Math.atan2(t[1], t[0]), cos = Math.cos(angle), sin = Math.sin(angle);
    const item: Item = {
      str: raw.str, s: t[4] * cos + t[5] * sin, p: -t[4] * sin + t[5] * cos, cos, sin, angle,
      width: raw.width, height: raw.height || Math.hypot(t[2], t[3]), fontName: raw.fontName,
    };
    // Join items that continue the same line (up to a generous word gap; wider means another column), so matches
    // may span the fragments PDFs split words into and the rest of a line moves along with a replacement.
    // pdf.js fills a wide gap on a line (between two columns drawn row by row, say) with a white-space item as wide
    // as the gap: that is a column break too, not a word space.
    if (!item.str.trim() && item.width >= item.height * COLUMN_GAP) { run = null; prev = null; continue; }
    const joins = prev && run && Math.abs(prev.angle - item.angle) < 0.01 && Math.abs(prev.p - item.p) < 0.5 &&
      Math.abs(prev.height - item.height) < 0.5 &&
      item.s - (prev.s + prev.width) > -0.5 && item.s - (prev.s + prev.width) < item.height * COLUMN_GAP;
    if (!joins || !run) { run = { text: '', map: [] }; runs.push(run); }
    else if (prev && item.s - (prev.s + prev.width) > item.height * 0.15 && !/\s$/.test(run.text) && !/^\s/.test(item.str)) {
      // words set apart by position only: the line needs a real space there when it is set again
      run.text += ' '; run.map.push({ item: prev, i: prev.str.length });
    }
    for (let i = 0; i < item.str.length; i++) { run.text += item.str[i]; run.map.push({ item, i }); }
    if (item.str) prev = item;
    if (raw.hasEOL) { run = null; prev = null; }
  }
  hit = { runs, styles: tc.styles as never };
  textCache.set(key, hit);
  return hit;
}

function buildRegex(query: string, o: FindOptions) {
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(o.wholeWord ? `(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])` : esc, o.matchCase ? 'gu' : 'giu');
}
const scope = (o: FindOptions) => getState().doc.pages.filter((p) => !o.page || p.id === o.page);

async function findRuns(query: string, o: FindOptions): Promise<RunMatches[]> {
  const out: RunMatches[] = [];
  if (!query) return out;
  const re = buildRegex(query, o);
  const { objs } = getState().doc;
  for (const rec of scope(o)) {
    const { runs, styles } = await pageText(rec);
    // Text already covered by a patch (e.g. an earlier replacement) is no longer on the page as far as the user can see.
    const patches = objs.filter((ob) => ob.page === rec.id && ob.type === 'whiteout');
    const M = patches.length ? pageMatrix(await getPage(rec), rec, 1) : null;
    const covered = (run: Run, index: number, len: number) => {
      if (!M) return false;
      const b = spanBox(M, run, index, index + len, styles);
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      return patches.some((p) => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h);
    };
    for (const run of runs) {
      const ms = [...run.text.matchAll(re)].filter((m) => m[0].length && !covered(run, m.index, m[0].length))
        .map((m) => ({ index: m.index, len: m[0].length }));
      if (ms.length) out.push({ rec, run, ms });
    }
  }
  return out;
}
/** Font used to estimate where characters sit inside a fragment: the document's own embedded face when
 *  pdf.js has loaded it (exact glyph widths), otherwise the generic family. */
const famOf = (styles: Styles, item: Item) => `"${item.fontName}", ${styles[item.fontName]?.fontFamily || 'sans-serif'}`;
/** Position along the baseline (text frame) of the gap before character k of a run (k may equal the run length). */
function sAt(run: Run, k: number, styles: Styles) {
  if (k >= run.map.length) { const last = run.map[run.map.length - 1].item; return last.s + last.width; }
  const { item, i } = run.map[k];
  return item.s + offsetIn(item, i, famOf(styles, item));
}
/** Display-space box (M = pageMatrix) around a stretch s0..s1 of an item's line, from descender to ascender:
 *  the bounding box of the frame's four corners as displayed. */
function frameBox(M: Mat, it: Item, s0: number, s1: number, lo: number, hi: number): Rect {
  const c = [toPdf(it, s0, lo), toPdf(it, s1, lo), toPdf(it, s0, hi), toPdf(it, s1, hi)].map((q) => apply(M, q[0], q[1]));
  const xs = c.map((q) => q[0]), ys = c.map((q) => q[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
const vExtent = (it: Item, styles: Styles) => {
  const st = styles[it.fontName] ?? {};
  return [it.p + (st.descent || -0.22) * it.height, it.p + (st.ascent || 0.9) * it.height];
};
/** Display-space box covering characters from..to (exclusive) of a run. */
function spanBox(M: Mat, run: Run, from: number, to: number, styles: Styles): Rect {
  let lo = Infinity, hi = -Infinity;
  for (let k = from; k < to; k++) { const [a, b] = vExtent(run.map[k].item, styles); lo = Math.min(lo, a); hi = Math.max(hi, b); }
  return frameBox(M, run.map[from].item, sAt(run, from, styles), sAt(run, to, styles), lo, hi);
}

/** Largest tilt from a right angle, as displayed, that cover mode still treats as straight: 0.01 of a quarter
 *  turn = 0.9 degrees (the tolerance used before skew existed, so unskewed pages behave exactly as before). */
const STRAIGHT = 0.01;
/** How text whose baseline runs at `angle` (radians, PDF user space) reads on screen through M (= pageMatrix):
 *  0, 90, 180 or 270 degrees clockwise, or null when it is not within STRAIGHT of a right angle as displayed.
 *  Exported for tests. */
export function shownQuarter(M: ArrayLike<number>, angle: number): number | null {
  const c = Math.cos(angle), s = Math.sin(angle);
  const q = Math.atan2(M[1] * c + M[3] * s, M[0] * c + M[2] * s) / (Math.PI / 2);
  if (Math.abs(q - Math.round(q)) > STRAIGHT) return null;
  return (((Math.round(q) * 90) % 360) + 360) % 360;
}

/** Number of matches (page content + added text objects) and their boxes, for previewing. */
export async function findMatches(query: string, o: FindOptions = {}): Promise<{ count: number; hits: Hit[] }> {
  const hits: Hit[] = [];
  for (const { rec, run, ms } of await findRuns(query, o)) {
    const M = pageMatrix(await getPage(rec), rec, 1);
    const { styles } = await pageText(rec);
    for (const m of ms) hits.push({ page: rec.id, ...spanBox(M, run, m.index, m.index + m.len, styles) });
  }
  let inObjs = 0;
  if (query) {
    const re = buildRegex(query, o);
    for (const ob of getState().doc.objs) if (ob.type === 'text' && (!o.page || ob.page === o.page)) inObjs += [...(ob.text ?? '').matchAll(re)].length;
  }
  return { count: hits.length + inObjs, hits };
}

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
/** Background = most common colour on the box perimeter; ink = the interior colour furthest from it. */
function sampleColors(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  x = Math.max(0, Math.floor(x)); y = Math.max(0, Math.floor(y));
  w = Math.min(cw - x, Math.ceil(w)); h = Math.min(ch - y, Math.ceil(h));
  if (w < 2 || h < 2) return { bg: '#ffffff', fg: '#111111', ink: false };
  const d = ctx.getImageData(x, y, w, h).data;
  const px = (i: number, j: number) => { const k = (j * w + i) * 4; return [d[k], d[k + 1], d[k + 2]] as const; };
  const counts = new Map<number, { n: number; c: readonly [number, number, number] }>();
  const tally = (c: readonly [number, number, number]) => {
    const key = ((c[0] >> 3) << 10) | ((c[1] >> 3) << 5) | (c[2] >> 3);
    const e = counts.get(key); if (e) e.n++; else counts.set(key, { n: 1, c });
  };
  for (let i = 0; i < w; i++) { tally(px(i, 0)); tally(px(i, h - 1)); }
  for (let j = 0; j < h; j++) { tally(px(0, j)); tally(px(w - 1, j)); }
  let bg: readonly [number, number, number] = [255, 255, 255], best = 0;
  for (const e of counts.values()) if (e.n > best) { best = e.n; bg = e.c; }
  let fg: readonly [number, number, number] = [17, 17, 17], far = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const c = px(i, j);
    const dist = (c[0] - bg[0]) ** 2 + (c[1] - bg[1]) ** 2 + (c[2] - bg[2]) ** 2;
    if (dist > far) { far = dist; fg = c; }
  }
  return { bg: hex(...bg), fg: far > 60 * 60 ? hex(...fg) : '#111111', ink: far > 60 * 60 };
}

interface PdfFont { name?: string; fallbackName?: string; bold?: boolean; black?: boolean; italic?: boolean; isMonospace?: boolean; isSerifFont?: boolean; systemFontInfo?: { css?: string } }
const MONO = /courier|mono|consol|menlo|typewriter|cmtt|cmsltt|cmitt|cmtcsc|lmtt/i;
const SANS = /sans|arial|helvet|calibri|verdana|tahoma|segoe|roboto|inter(?![a-z])|cmss|lmss|gothic|grotesk|futura|avenir|lato|myriad|frutiger|univers|din(?![a-z])/i;
const SERIF = /times|serif|georgia|garamond|minion|cambria|palatino|^cm|^lm|^sfr|book|century|charter|baskerville|didot|caslon|utopia|nimbusrom|roman|antiqua/i;
/** Closest standard typeface for a PDF font. The font's real name is the best evidence; pdf.js's own
 *  serif/sans guess is only a fallback (it calls Computer Modern Roman sans-serif, for one). */
function fontOf(f: PdfFont | undefined, family: string): { font: FontName; bold: boolean; italic: boolean } {
  const n = (f?.name || f?.systemFontInfo?.css || '').replace(/^[A-Z]{6}\+/, '');
  const fb = f?.fallbackName || family;
  const font: FontName = MONO.test(n) || (f?.isMonospace && !SANS.test(n) && !SERIF.test(n)) ? 'Courier'
    : SANS.test(n) ? 'Helvetica' : SERIF.test(n) || f?.isSerifFont ? 'Times'
    : fb === 'serif' ? 'Times' : fb === 'monospace' ? 'Courier' : 'Helvetica';
  return {
    font,
    bold: !!(f?.bold || f?.black) || /bold|black|heavy|semibold|demi|cmbx|cmssbx|[-_,]bd?$/i.test(n),
    italic: !!f?.italic || /italic|oblique|slant|cmti|cmsl|cmbxti|cmbxsl|cmssi|cmitt|cmmi|[-_,](it|bi)$/i.test(n),
  };
}


// ---- page context, font choice and text placement (shared by replace, reflow and lift) ------------------------
/** Colours under a display-space box grown by `pad`: background, ink, and whether there is ink at all. */
type Sampler = (b: Rect, pad: number) => { box: Rect; bg: string; fg: string; ink: boolean };
interface PageCtx {
  rec: PageRec; page: PDFPageProxy; M: Mat; runs: Run[]; styles: Styles;
  docFonts: Map<string, FontInfo> | null;
  sample: Sampler;
  /** false: the page was not rendered, so colours are defaults and fonts may be unresolved (geometry only) */
  rendered: boolean;
}
const S = 2; // sampling render scale
const grow = (b: Rect, pad: number): Rect => ({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 });

async function pageCtx(rec: PageRec, render = true): Promise<PageCtx> {
  const page = await getPage(rec);
  let sample: Sampler = (b, pad) => ({ box: grow(b, pad), bg: '#ffffff', fg: '#111111', ink: false });
  if (render) {
    const size = viewSize(rec);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(size.w * S); canvas.height = Math.ceil(size.h * S);
    // as on screen, skew included, so samples come from where the text is displayed; also resolves font objects
    await renderWith(rec, page, () => page.render({ canvas, viewport: makeViewport(page, rec, S), transform: skewTransform(rec, S) ?? undefined })).promise; // (deleted annotations left out: annots.ts)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    sample = (b, pad) => {
      const box = grow(b, pad);
      return { box, ...sampleColors(ctx, box.x * S, box.y * S, box.w * S, box.h * S) };
    };
  }
  const M = pageMatrix(page, rec, 1);
  const { runs, styles } = await pageText(rec);
  const docFonts = await scanFonts(rec.src).catch(() => null);
  return { rec, page, M, runs, styles, docFonts, sample, rendered: render };
}

interface FontPick {
  /** the text to set (in a standard font a few characters are swapped and small caps become capitals) */ text: string;
  own: boolean; fi?: FontInfo; style: ReturnType<typeof fontOf>; fs: number; css: string; sys?: string;
  /** some or all of its visible letters are set in a look-alike standard font */ substitute: boolean;
  /** the document's font is a small-caps face: a lower-case letter it lacks is set as a capital at SC_SIZE */ sc?: boolean;
}
/** Small-caps faces, by name (Computer Modern's cmcsc / cmtcsc, "...SmallCaps", "...-SC"). */
const SMALL_CAPS = /cmcsc|cmtcsc|smallcap|[-_]sc\d*$/i;
/** Size of a capital standing in for a small-caps letter, as a fraction of the font size. */
const SC_SIZE = 0.82;
/** A letter of F's text that is set as a capital at SC_SIZE: a lower-case letter a small-caps document font lacks. */
const scLacks = (F: FontPick, ch: string) => !!F.sc && !!F.fi && ch !== ch.toUpperCase() && !F.fi.glyphs.has(ch);
/** Whether the document's font `fi` has every letter of `text` (embedded fonts are usually subsets; a space or
 *  line break it lacks is fine: only a gap). */
const hasAll = (fi: FontInfo, text: string) => Array.from(text).every((ch) => ch === ' ' || ch === '\n' || fi.glyphs.has(ch));
/** How a stretch of text in the font of `item` is set: in the document's own font whenever the page has it.
 *  Letters its subset lacks are set one by one in the fallback face by the text object itself (fonts.ts
 *  textRuns, in editor and export; advanceOf measures them the same way), so the rest of the line keeps its
 *  font. Only a font that could not be read goes to the closest standard typeface as a whole. */
function pickFont(pc: PageCtx, item: Item, text: string): FontPick {
  let pf: PdfFont | undefined;
  try { pf = pc.page.commonObjs.get(item.fontName) as PdfFont; } catch { /* font not resolved */ }
  const style = fontOf(pf, pc.styles[item.fontName]?.fontFamily ?? '');
  const fi = pc.docFonts?.get(item.fontName);
  const own = !!fi;
  let fs = Math.round(item.height * 100) / 100;
  let substitute = !!fi && !hasAll(fi, text);
  if (!fi) {
    // Look-alike standard font: swap the few characters it cannot encode, approximate small caps.
    text = text.replace(/−/g, '–').replace(/[‐‑]/g, '-').replace(/ﬁ/g, 'fi').replace(/ﬂ/g, 'fl');
    if (SMALL_CAPS.test(pf?.name ?? '')) { text = text.toUpperCase(); fs = Math.round(fs * SC_SIZE * 100) / 100; }
    if (text.trim()) substitute = true;
  }
  // A font that is not embedded is drawn by pdf.js with a system font; an embedded one has its own web font.
  const sys = own ? pf?.systemFontInfo?.css : undefined;
  const variant = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}`;
  const css = fi ? `${sys ? variant : ''}${fs}px ${sys ?? `"${fi.css}"`}, ${CSS_FONT[style.font]}`
    : `${variant}${fs}px ${CSS_FONT[style.font]}`;
  return { text, own, fi, style, fs, css, sys, substitute, ...(fi && SMALL_CAPS.test(pf?.name ?? '') ? { sc: true } : null) };
}
/** Advance of one line of text set as `F`. In the document's font it is known exactly from the PDF's own glyph widths. */
function advanceOf(F: FontPick, text = F.text) {
  if (!F.own) return metrics(text, F.css).width;
  // a letter the font has no glyph for: drawn in the fallback face
  const variant = `${F.style.italic ? 'italic ' : ''}${F.style.bold ? 'bold ' : ''}`;
  const lacks = (ch: string) => measure(ch, `${variant}100px ${CSS_FONT[F.style.font]}`) * 10;
  // in a small-caps face: a capital at SC_SIZE, in the document's font when it has it (see placeRun)
  const up = (ch: string) => {
    const u = ch.toUpperCase();
    return (Array.from(u).every((c) => F.fi!.glyphs.has(c)) ? Array.from(u).reduce((a, c) => a + F.fi!.glyphs.get(c)!.width, 0) : lacks(u)) * SC_SIZE;
  };
  return Array.from(text).reduce((a, ch) => a + ((scLacks(F, ch) ? up(ch) : F.fi!.glyphs.get(ch)?.width ?? lacks(ch)) / 1000) * F.fs, 0);
}
/** Ink colour of an item, sampled over its whole box. */
function fgOf(pc: PageCtx, it: Item) {
  const [lo, hi] = vExtent(it, pc.styles);
  return pc.sample(frameBox(pc.M, it, it.s, it.s + it.width, lo, hi), 0).fg;
}
/** A text object (lines split on \n) whose first baseline starts at `at` (PDF user space), read at T degrees on
 *  screen; with `gap`, its lines are that far apart (Obj.lineGap). */
function placeText(pc: PageCtx, T: number, F: FontPick, at: [number, number], color: string, gap?: number): Obj {
  const cos = Math.cos((T * Math.PI) / 180), sin = Math.sin((T * Math.PI) / 180);
  const rows = F.text.split('\n');
  const m = metrics(rows[0], F.css);
  const advance = Math.max(...rows.map((r) => advanceOf(F, r)));
  // Where the browser puts the baseline inside a line box of this font (half-leading + ascent).
  const A = m.fontBoundingBoxAscent, D = m.fontBoundingBoxDescent;
  const asc = F.own && A + D > 0 ? ((TEXT_LINE * F.fs - (A + D)) / 2 + A) / F.fs : TEXT_ASC[F.style.font];
  const lw = advance + TEXT_PAD.x * 2, lh = (gap ?? F.fs * TEXT_LINE) * rows.length + TEXT_PAD.y * 2;
  // Place the local text box so its first baseline starts at `at`, then rotate with the page.
  const [ax, ay] = apply(pc.M, at[0], at[1]); // the baseline point as displayed
  // first baseline from the box top (types.ts: box top = baseline - TEXT_PAD.y - half-leading - ascent)
  const vx = TEXT_PAD.x - lw / 2, vy = firstBaseline({ font: F.style.font, size: F.fs, lineGap: gap }, asc) - lh / 2;
  const cx = ax - (vx * cos - vy * sin), cy = ay - (vx * sin + vy * cos);
  const [w, h] = T % 180 ? [lh, lw] : [lw, lh];
  return {
    ...baseStyle('text'), ...F.style, id: uid(), page: pc.rec.id, x: cx - w / 2, y: cy - h / 2, w, h,
    rot: T, size: F.fs, color, text: F.text, ...(gap === undefined ? null : { lineGap: gap }),
    ...(F.own ? { pf: { src: pc.rec.src, key: F.fi!.css, asc, css: F.sys } } : null),
  };
}
/** One line of text set as `F`, starting at `at(0)` (`at(x)`: the point x further along the baseline, PDF user
 *  space): one text object, except in a small-caps document font whose subset lacks a lower-case letter the text
 *  needs. The text object's own per-letter fallback would draw that letter as an ordinary lower-case one, so such
 *  letters are set apart as capitals at SC_SIZE of the size, in the document's font when it has the capital, else
 *  in the look-alike standard font; the rest stays in objects of the document's font. */
function placeRun(pc: PageCtx, T: number, F: FontPick, at: (x: number) => [number, number], color: string): Obj[] {
  const chars = Array.from(F.text);
  if (!F.sc || !chars.some((ch) => scLacks(F, ch))) return [placeText(pc, T, F, at(0), color)];
  const fs = Math.round(F.fs * SC_SIZE * 100) / 100;
  const variant = `${F.style.italic ? 'italic ' : ''}${F.style.bold ? 'bold ' : ''}`;
  const pieces: { F: FontPick; text: string }[] = [];
  const kindOf = (ch: string) => (!scLacks(F, ch) ? 0 : Array.from(ch.toUpperCase()).every((c) => F.fi!.glyphs.has(c)) ? 1 : 2);
  for (let i = 0; i < chars.length;) {
    const k = kindOf(chars[i]);
    let j = i;
    while (j < chars.length && kindOf(chars[j]) === k) j++;
    const t = chars.slice(i, j).join('');
    const G: FontPick = k === 0 ? F
      : k === 1 ? { ...F, sc: false, fs, css: F.css.replace(/^(.*?)[\d.]+px/, `$1${fs}px`) }
      : { ...F, own: false, fi: undefined, sc: false, fs, css: `${variant}${fs}px ${CSS_FONT[F.style.font]}`, substitute: true };
    pieces.push({ F: G, text: k ? t.toUpperCase() : t });
    i = j;
  }
  const out: Obj[] = [];
  let x = 0;
  for (const p of pieces) {
    const G = { ...p.F, text: p.text };
    if (p.text.trim()) out.push(placeText(pc, T, G, at(x), color));
    x += advanceOf(G);
  }
  return out;
}
const patchOver = (pc: PageCtx, b: Rect): Obj => {
  const cover = pc.sample(b, 0.6);
  return { ...baseStyle('whiteout'), id: uid(), page: pc.rec.id, ...cover.box, fill: cover.bg };
};

/** Cover characters from..to of a run and set them again, with the matches `ms` (all inside from..to) replaced,
 *  as same-font text objects starting where the first character was (or `shift` further along the baseline).
 *  Nothing is committed. `end`: where the new text ends along the baseline (text frame of the run's items).
 *  `drop`: set this much lower (pt, across the baseline): a line moved down by a rewrap above it. */
function layoutSpan(pc: PageCtx, run: Run, from: number, to: number, ms: { index: number; len: number }[], replacement: string, T: number, shift = 0, drop = 0) {
  const patch = patchOver(pc, spanBox(pc.M, run, from, to, pc.styles));
  const segs: { item: Item; text: string }[] = [];
  const push = (item: Item, ch: string) => {
    const last = segs[segs.length - 1];
    if (last && last.item.fontName === item.fontName && Math.abs(last.item.height - item.height) < 0.01) last.text += ch;
    else segs.push({ item, text: ch });
  };
  let mi = 0;
  for (let k = from; k < to;) {
    if (mi < ms.length && ms[mi].index === k) { push(run.map[k].item, replacement); k += ms[mi].len; mi++; }
    else { push(run.map[k].item, run.text[k]); k++; }
  }
  let cursor = sAt(run, from, pc.styles) + shift; // `shift`: set this much further along than the original
  let substitute = false;
  const objs: Obj[] = [];
  for (const seg of segs) {
    if (!seg.text) continue;
    const F = pickFont(pc, seg.item, seg.text);
    if (F.substitute) substitute = true;
    const x = cursor; cursor += advanceOf(F);
    if (!F.text.trim()) continue;
    const it = seg.item;
    objs.push(...placeRun(pc, T, F, (dx) => toPdf(it, x + dx, it.p - drop), fgOf(pc, it)));
  }
  return { patch, objs, substitute, end: cursor };
}

// ---- lines and paragraphs as the user sees them ------------------------------------------------------------
// A piece is a run (see pageText: items on one baseline and of one size, split where the gap exceeds 1.2 x the
// font size, so columns with a normal gutter stay apart) minus what is under a patch, trimmed of white space.
// A line is what the user sees as one line of one column: the pieces next to each other on (about) one baseline,
// e.g. "for a" + "UNIX" in small caps a size smaller + "command name ...". A paragraph is found from a line by
// walking to the nearest line above / below that overlaps it horizontally (same column).
interface Line {
  /** its pieces in reading order (just itself for a line of one piece); run / a / b / item are the first one's */
  parts: Line[];
  run: Run; a: number; b: number;  // visible characters a..b-1 of the run
  item: Item;                      // the item of its first character: font, size and text frame
  angle: number; T: number | null; // baseline angle (PDF user space); how it reads on screen (null: at a slant)
  font: string; size: number;      // the font and size of most of its characters
  mixed: boolean;                  // more than one font or size on the line (always so with several pieces)
  P0: [number, number]; P1: [number, number]; // baseline start / end, PDF user space
  box: Rect;                       // display space, descender to ascender
  whole: boolean;                  // nothing of its run is under a patch
  /** a line none of whose original text shows any more: the text objects an earlier edit set there (their ids);
   *  its one piece is itself, with an empty run (see objectLines) */ virtual?: string[];
  /** a line that starts with a list marker (a bullet, see markLines): this line is its text only, from the first
   *  character after the marker and its spaces; `marker` is the whole line as drawn, marker included */ marker?: Line;
}
const isSpace = (ch: string) => /\s/.test(ch);
function baselinePt(run: Run, k: number, styles: Styles): [number, number] {
  const it = k < run.map.length ? run.map[k].item : run.map[run.map.length - 1].item;
  return toPdf(it, sAt(run, k, styles), it.p);
}
/** Per run of the page: which of its characters are under a patch (null: none of them). */
function hiddenChars(pc: PageCtx): (run: Run) => boolean[] | null {
  const { M, styles } = pc;
  const patches = getState().doc.objs.filter((ob) => ob.page === pc.rec.id && ob.type === 'whiteout');
  const under = (b: Rect) => {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    return patches.some((p) => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h);
  };
  return (run) => {
    if (!patches.length) return null;
    const h = run.map.map((_, k) => under(spanBox(M, run, k, k + 1, styles)));
    return h.some(Boolean) ? h : null;
  };
}
/** Where the first baseline of a text object starts, in display space (the inverse of placeText). */
function anchorOf(o: Obj): [number, number] {
  const T = o.rot ?? 0, cos = Math.cos((T * Math.PI) / 180), sin = Math.sin((T * Math.PI) / 180);
  const [lw, lh] = T % 180 ? [o.h, o.w] : [o.w, o.h];
  const vx = TEXT_PAD.x - lw / 2, vy = firstBaseline(o) - lh / 2;
  return [o.x + o.w / 2 + vx * cos - vy * sin, o.y + o.h / 2 + vx * sin + vy * cos];
}
function visibleLines(pc: PageCtx): Line[] {
  const { M, styles } = pc;
  const hiddenOf = hiddenChars(pc);
  const out: Line[] = [];
  const counted = new Map<Line, Map<string, { n: number; font: string; size: number }>>();
  for (const run of pc.runs) {
    const n = run.map.length;
    const hidden = hiddenOf(run);
    const whole = !hidden;
    for (let k = 0; k < n;) {
      if (hidden?.[k]) { k++; continue; }
      let e = k;
      while (e < n && !hidden?.[e]) e++;
      let a = k, b = e;
      while (a < b && isSpace(run.text[a])) a++;
      while (b > a && isSpace(run.text[b - 1])) b--;
      if (a < b) {
        const counts = new Map<string, { n: number; font: string; size: number }>();
        for (let j = a; j < b; j++) {
          if (isSpace(run.text[j])) continue;
          const it = run.map[j].item, key = `${it.fontName}|${Math.round(it.height * 100)}`;
          const c = counts.get(key);
          if (c) c.n++; else counts.set(key, { n: 1, font: it.fontName, size: it.height });
        }
        const top = [...counts.values()].sort((x, y) => y.n - x.n)[0];
        const item = run.map[a].item;
        const piece: Line = {
          parts: [], run, a, b, item, angle: item.angle, T: shownQuarter(M, item.angle), font: top.font, size: top.size, mixed: counts.size > 1,
          P0: baselinePt(run, a, styles), P1: baselinePt(run, b, styles), box: spanBox(M, run, a, b, styles), whole,
        };
        piece.parts.push(piece);
        out.push(piece);
        counted.set(piece, counts);
      }
      k = e;
    }
  }
  return joinPieces(out, counted);
}
/** Pieces less than 0.5 x size apart across the baseline and less than COLUMN_GAP x size apart along it (or
 *  overlapping) are one line; in another column (wider gap) they are not. */
function joinPieces(pieces: Line[], counted: Map<Line, Map<string, { n: number; font: string; size: number }>>): Line[] {
  const geo = (l: Line, ref: Item) => ({
    s0: l.P0[0] * ref.cos + l.P0[1] * ref.sin, s1: l.P1[0] * ref.cos + l.P1[1] * ref.sin, p: -l.P0[0] * ref.sin + l.P0[1] * ref.cos,
  });
  const rows: Line[][] = [];
  const left = new Set(pieces);
  for (const seed of pieces) {
    if (!left.has(seed)) continue;
    left.delete(seed);
    const row = [seed];
    for (let grew = true; grew;) {
      grew = false;
      for (const q of left) {
        const ref = row[0].item;
        if (Math.abs(q.angle - row[0].angle) > 1e-3 || q.T !== row[0].T) continue;
        const g = geo(q, ref);
        if (row.some((r) => {
          const h = geo(r, ref), size = Math.max(r.size, q.size);
          return Math.abs(h.p - g.p) < 0.5 * size && g.s0 < h.s1 + COLUMN_GAP * size && h.s0 < g.s1 + COLUMN_GAP * size;
        })) { row.push(q); left.delete(q); grew = true; }
      }
    }
    rows.push(row);
  }
  return rows.map((row) => {
    if (row.length === 1) return row[0];
    const ref = row[0].item;
    row.sort((x, y) => geo(x, ref).s0 - geo(y, ref).s0);
    // font and size of most characters of the whole line, so a word in small caps does not decide it
    const tally = new Map<string, { n: number; font: string; size: number }>();
    for (const r of row) for (const [k, c] of counted.get(r)!) {
      const t = tally.get(k);
      if (t) t.n += c.n; else tally.set(k, { ...c });
    }
    const top = [...tally.values()].sort((x, y) => y.n - x.n)[0];
    const first = row[0], last = row[row.length - 1];
    const x0 = Math.min(...row.map((r) => r.box.x)), y0 = Math.min(...row.map((r) => r.box.y));
    const x1 = Math.max(...row.map((r) => r.box.x + r.box.w)), y1 = Math.max(...row.map((r) => r.box.y + r.box.h));
    // the frame of a piece in the line's main font and size, so the line's baseline is the body text's
    const main = row.find((r) => r.font === top.font && Math.abs(r.size - top.size) < 0.01) ?? first;
    const m = main.item, pm = geo(main, m).p;
    return {
      ...first, parts: row, item: m, font: top.font, size: top.size, mixed: true,
      P0: toPdf(m, geo(first, m).s0, pm), P1: toPdf(m, geo(last, m).s1, pm), box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, whole: row.every((r) => r.whole),
    };
  });
}
/** Bullets that mark a list item in any font (U+F0A7 and U+F0B7: the private-use bullets of Word's symbol fonts). */
const LIST_MARKS = new Set(['\u2022', '\u2023', '\u2043', '\u25AA', '\u25AB', '\u25CF', '\u25E6', '\u25A0', '\u25A1', '\u2219', '\u00B7', '\uF0A7', '\uF0B7']);
/** Fonts any of whose glyphs in front of a line's text is a list marker. */
const SYMBOL_FONT = /symbol|wingding|dingbat|zapf/i;
function fontNameOf(pc: PageCtx, item: Item): string {
  let name = pc.docFonts?.get(item.fontName)?.name ?? '';
  try { name ||= (pc.page.commonObjs.get(item.fontName) as PdfFont)?.name ?? ''; } catch { /* font not resolved */ }
  return name;
}
/** Lines as Cover's rewrap sees them: a list marker is not the start of its line's text. The marker is the first
 *  character of a line's first piece when it is in a symbol font or one of LIST_MARKS, and is followed by white space
 *  in that piece (or, when the piece is that one character alone, by the next piece at least 0.3 x size after it).
 *  Such a line becomes its text only (Line.marker keeps the line as drawn), so it starts, and its paragraph's left
 *  edge is, where the first character after the marker and its spaces starts, and the marker is never covered or set
 *  again by a rewrap. Numbered items ("1.", "a)") and ASCII hyphens stay text. */
function markLines(pc: PageCtx, lines: Line[]): Line[] {
  return lines.map((L) => {
    const f = L.parts[0];
    if (L.virtual || f.a >= f.b) return L;
    const text = f.run.text.slice(f.a, f.b), ch = String.fromCodePoint(text.codePointAt(0)!);
    const item = f.run.map[f.a].item;
    if (!LIST_MARKS.has(ch) && !SYMBOL_FONT.test(fontNameOf(pc, item))) return L;
    let rest: Line[];
    if (text.length === ch.length) {
      const next = L.parts[1], along = (q: [number, number]) => q[0] * item.cos + q[1] * item.sin;
      if (!next || along(next.P0) - along(f.P1) < 0.3 * L.size) return L;
      rest = L.parts.slice(1);
    } else {
      if (!isSpace(text[ch.length])) return L;
      let a = f.a + ch.length;
      while (a < f.b && isSpace(f.run.text[a])) a++;
      const piece: Line = { ...f, parts: [], a, item: f.run.map[a].item, P0: baselinePt(f.run, a, pc.styles), box: spanBox(pc.M, f.run, a, f.b, pc.styles) };
      piece.parts.push(piece);
      rest = [piece, ...L.parts.slice(1)];
    }
    const first = rest[0];
    if (L.parts.length === 1 || rest.length === 1) {
      const line: Line = { ...first, parts: [], marker: L };
      line.parts.push(line);
      return line;
    }
    // several pieces: the line's frame and baseline stay those of its main piece (joinPieces)
    const m = L.item, sOf = (q: [number, number]) => q[0] * m.cos + q[1] * m.sin, pOf = (q: [number, number]) => -q[0] * m.sin + q[1] * m.cos;
    const x0 = Math.min(...rest.map((r) => r.box.x)), y0 = Math.min(...rest.map((r) => r.box.y));
    const x1 = Math.max(...rest.map((r) => r.box.x + r.box.w)), y1 = Math.max(...rest.map((r) => r.box.y + r.box.h));
    return {
      ...L, parts: rest, run: first.run, a: first.a, b: first.b, P0: toPdf(m, sOf(first.P0), pOf(L.P0)),
      box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, whole: rest.every((r) => r.whole), marker: L,
    };
  });
}
/** The line under display point (x, y): boxes grown by a little slack (0.2 x size, at least 1 pt); a box that
 *  contains the point without slack wins, then the nearest baseline as displayed. */
function lineAt(pc: PageCtx, lines: Line[], x: number, y: number): Line | null {
  let best: Line | null = null, bk = Infinity;
  for (const l of lines) {
    const b = l.box, slack = Math.max(1, 0.2 * l.size);
    if (x < b.x - slack || x > b.x + b.w + slack || y < b.y - slack || y > b.y + b.h + slack) continue;
    const inside = x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
    const [x0, y0] = apply(pc.M, ...l.P0), [x1, y1] = apply(pc.M, ...l.P1);
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const d = Math.abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / len;
    const key = (inside ? 0 : 1e6) + d;
    if (key < bk) { bk = key; best = l; }
  }
  return best;
}

const rgbOf = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const colourDist = (a: string, b: string) => { const p = rgbOf(a), q = rgbOf(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
/** Ink colours closer than this are the same colour (anti-aliasing and JPEG noise vary the darkest pixel). */
const SAME_INK = 60;

interface Geo { s0: number; s1: number; p: number }
interface Para {
  /** the paragraph's lines, top to bottom */ lines: Line[];
  /** the lines around it in the same column with the same style and leading (the paragraph is part of it) */ block: Line[];
  /** distance between baselines; null for a block of one line */ lead: number | null;
  /** left edge (first-line indent not included) and right edge (the block's widest line), along the baseline */ left: number; right: number;
  /** text frame everything is measured in (the frame of the line the paragraph was found from) */ ref: Item;
  geo: (l: Line) => Geo;
}
/** The paragraph around line L. Rules (size = L's font size):
 *  - same column: the next line above / below is the nearest one (baseline more than 0.6 x size away, so
 *    super- and subscripts are passed over) that overlaps the current line along the baseline;
 *  - same style: same font, size and on-screen direction as L, and (when the page was rendered) the same ink colour;
 *  - consistent leading: every gap between baselines is within max(0.5 pt, 0.1 x size) of the leading, which is
 *    the smallest gap among the first two on either side that another of them agrees with (else the smallest
 *    one if at most 1.75 x size); a gap over 2.2 x size always ends it;
 *  - common left edge: a line that starts more than max(1 pt, 0.15 x size) right of the block's left edge
 *    begins a paragraph (first-line indent); so a short line followed by an indented one ends one;
 *  - list items (Cover's lines, see markLines): a line with a list marker begins a paragraph, whose left edge is
 *    where the line's text starts; the lines after it continue it while they start within max(1 pt, 0.15 x size)
 *    of that edge. */
function paragraphOf(pc: PageCtx, lines: Line[], L: Line, colours = true): Para {
  const ref = L.item, { cos, sin } = ref;
  const cache = new Map<Line, Geo>();
  const geo = (l: Line): Geo => {
    let g = cache.get(l);
    if (!g) {
      g = { s0: l.P0[0] * cos + l.P0[1] * sin, s1: l.P1[0] * cos + l.P1[1] * sin, p: -l.P0[0] * sin + l.P0[1] * cos };
      cache.set(l, g);
    }
    return g;
  };
  const size = L.size, tolY = Math.max(0.5, 0.1 * size), tolX = Math.max(1, 0.15 * size);
  const inks = new Map<Line, string>();
  const ink = (l: Line) => { let c = inks.get(l); if (c === undefined) { c = fgOf(pc, l.item); inks.set(l, c); } return c; };
  const like = (l: Line) => l.T === L.T && l.font === L.font && Math.abs(l.size - size) < 0.01 &&
    (!colours || !pc.rendered || colourDist(ink(l), ink(L)) <= SAME_INK);
  const next = (cur: Line, dir: 1 | -1) => {
    const c = geo(cur);
    let best: Line | null = null, gap = Infinity;
    for (const l of lines) {
      if (l === cur || Math.abs(l.angle - L.angle) > 1e-3) continue;
      const q = geo(l), d = dir * (c.p - q.p); // dir 1: below (smaller p in the text frame)
      if (d < 0.6 * size || d >= gap) continue;
      if (Math.min(c.s1, q.s1) - Math.max(c.s0, q.s0) <= 0) continue;
      best = l; gap = d;
    }
    return best ? { l: best, gap } : null;
  };
  const chain = (dir: 1 | -1) => {
    const out: { l: Line; gap: number }[] = [];
    for (let cur = L; out.length < 1000;) {
      const n = next(cur, dir);
      if (!n || n.gap > 2.2 * size || !like(n.l)) break;
      out.push(n); cur = n.l;
    }
    return out;
  };
  const up = chain(-1), down = chain(1);
  const gaps = [up[0], up[1], down[0], down[1]].flatMap((n) => (n ? [n.gap] : [])).sort((a, b) => a - b);
  let lead: number | null = gaps.find((g, i) => gaps.some((h, j) => j !== i && Math.abs(g - h) <= tolY)) ?? null;
  if (lead === null && gaps.length && gaps[0] <= 1.75 * size) lead = gaps[0];
  const take = (ch: { l: Line; gap: number }[]) => {
    const out: Line[] = [];
    for (const n of ch) { if (lead === null || Math.abs(n.gap - lead) > tolY) break; out.push(n.l); }
    return out;
  };
  const block = [...take(up).reverse(), L, ...take(down)];
  const left = Math.min(...block.map((l) => geo(l).s0)), right = Math.max(...block.map((l) => geo(l).s1));
  // the block's paragraphs, top to bottom: an indented line begins one; so does a line with a list marker (Cover's
  // lines, markLines), and the lines after it continue its paragraph only while they start where its text starts
  const i = block.indexOf(L);
  let st = 0, list = !!block[0].marker, edge = list ? geo(block[0]).s0 : left;
  for (let j = 1; j <= i; j++) {
    const l = block[j], s = geo(l).s0;
    if (!(l.marker || (list ? Math.abs(s - edge) > tolX : s > left + tolX))) continue;
    st = j; list = !!l.marker; edge = list ? s : left;
  }
  let en = i;
  while (en + 1 < block.length) {
    const l = block[en + 1], s = geo(l).s0;
    if (l.marker || (list ? Math.abs(s - edge) > tolX : s > left + tolX)) break;
    en++;
  }
  return { lines: block.slice(st, en + 1), block, lead: block.length > 1 ? lead : null, left: edge, right, ref, geo };
}

// ---- reflow -----------------------------------------------------------------------------------------------
/** A line may end this far (pt) past the paragraph's right edge before it counts as too long. */
const REFLOW_TOL = 0.5;
/** Added lines must stay this far (pt) inside the visible page. */
const PAGE_MARGIN = 36;
/** One style run's look on a line: the font and size (those of `item`, see pickFont), the ink (null: the
 *  paragraph's body ink, which every line takes from its own first item as before), and the baseline offset `dp`
 *  (pt, across the baseline, up positive) from the line's body baseline: a raised footnote mark, a lowered index. */
interface RunStyle { key: string; item: Item; dp: number; ink: string | null }
/** A character of the text being rewrapped and its style run. Code units, as in Run.text. */
interface SChar { ch: string; st: RunStyle }
/** A word (never broken) with the white space before it (' ' or ''); a word also breaks after a hyphen between
 *  letters. Its characters may belong to several style runs ("(ksh)" with ksh in bold). */
interface STok {
  sep: string; word: SChar[];
  /** it starts a line after a line-end hyphen that is only a word break (softHyphen): when the word before it ends up
   *  on the same line, that hyphen goes */ soft?: boolean;
  /** whether that hyphen goes is not known yet (soft is set for now): a plan that puts this word on the same line
   *  as the one before it stops and asks (planReflow returns 'ask'); the two halves */ ask?: [string, string];
}
/** Tokens of one line as set: a soft line-end hyphen (STok.soft) between two of them is dropped. */
const dehyphen = (toks: STok[]) => toks.map((t, i) => (toks[i + 1]?.soft && t.word.at(-1)?.ch === '-' ? { ...t, word: t.word.slice(0, -1) } : t));
/** A stretch of a line in one style run: one text object. */
interface Seg { st: RunStyle; text: string }
function styledTokens(chars: SChar[]): STok[] {
  const text = chars.map((c) => c.ch).join('');
  const out: STok[] = [];
  for (const m of text.matchAll(/(\s*)(\S+)/g)) {
    let at = m.index + m[1].length;
    m[2].split(/(?<=\p{L}-)(?=\p{L})/u).forEach((w, i) => {
      out.push({ sep: i ? '' : m[1] ? ' ' : '', word: chars.slice(at, at + w.length) });
      at += w.length;
    });
  }
  return out;
}
/** A line of words as style runs, in order. The space between two words goes with the run before it, unless only
 *  the word after it is in the body style (so "the *eval* builtin" is "the ", "eval", " builtin"). */
function segsOf(toks: STok[], bodyKey: string): Seg[] {
  const segs: Seg[] = [];
  const put = (st: RunStyle, s: string) => {
    const last = segs[segs.length - 1];
    if (last && last.st.key === st.key) last.text += s; else segs.push({ st, text: s });
  };
  toks.forEach((t, i) => {
    if (i && t.sep) {
      const a = toks[i - 1].word[toks[i - 1].word.length - 1].st, b = t.word[0].st;
      put(a.key === b.key || a.key === bodyKey || b.key !== bodyKey ? a : b, t.sep);
    }
    for (const c of t.word) put(c.st, c.ch);
  });
  return segs;
}

/** Why a paragraph could not be rewrapped (planReflow), and the words to tell the user (`p`: its / their). */
const BLOCKED = {
  noroom: () => 'there was no room to rewrap',
  covered: (p: string) => `part of ${p} paragraph is already under a patch (an earlier edit)`,
  done: (p: string) => `${p} paragraph has a line another replacement already set again`,
  span: () => 'a match runs across pieces of a line that are set apart',
  font: (p: string) => `${p} paragraph uses a font whose letters cannot be measured`,
  baseline: (p: string) => `${p} paragraph has raised or lowered text that cannot be placed on a new line`,
  long: (p: string) => `${p} paragraph would need too many new lines`,
  full: (p: string) => `the page is full: the text below ${p} paragraph cannot move further down`,
  rule: (p: string) => `a rule below ${p} paragraph keeps the text under it from moving down`,
  drawing: (p: string) => `a picture or drawing below ${p} paragraph keeps the text under it from moving down`,
  object: (p: string) => `something added on the page below ${p} paragraph is in the way`,
};
type Blocked = keyof typeof BLOCKED;

/** What a Cover replace keeps per page while it works through the page's matches top to bottom. */
interface PageWork {
  re: RegExp; replacement: string;
  msOf: Map<Run, { index: number; len: number }[]>;
  /** runs already set again (never set twice) */ done: Set<Run>;
  /** runs moved down (pt, across the baseline) by rewraps above them that needed more lines; set at the end of the
   *  page unless a later replacement sets them again (lower by this much) */ drop: Map<Run, number>;
  /** the page's text objects from before this replace, with their first baseline start in PDF user space */
  pre: { ob: Obj; at: [number, number] }[];
  /** of those: taken into a rewrap (set again with their line, so removed) */ absorbed: Set<string>;
  /** of those: moved, display-space offset */ moved: Map<string, [number, number]>;
  /** the words of the page's document as far as read so far (docWords; null: reflow off, every line-end hyphen is
   *  kept), the line-end hyphens decided for this replace (key `before|after`), and those a plan needs decided */
  words: DocWords | null; soft: Map<string, boolean>; asks: Map<string, [string, string]>;
}
/** The words of a document's text, lower case: `plain` without a hyphen, `hyph` the hyphenated ones that appear
 *  within a line ("drop-in"), from the pages in `read` (`complete`: all of them). Built lazily, per source: only when
 *  a rewrap brings a line-end hyphen and the rest of its word onto one line (wordsFor). */
interface DocWords { plain: Set<string>; hyph: Set<string>; read: Set<number>; complete: boolean; queue: Promise<unknown> }
const wordsCache = new Map<number, DocWords>();
function docWords(src: number): DocWords {
  let w = wordsCache.get(src);
  if (!w) wordsCache.set(src, w = { plain: new Set(), hyph: new Set(), read: new Set(), complete: false, queue: Promise.resolve() });
  return w;
}
/** Longest time (ms) a replace spends reading further pages for the hyphen rule; then it decides with what it has. */
const WORDS_BUDGET = 300;
/** Read enough of source `src` to decide the line-end hyphens `pairs` (before, after): first the pages whose text
 *  this page load has read already, page `index` and its neighbours; the rest of the document only while some pair
 *  is found neither joined nor hyphenated, for at most WORDS_BUDGET ms. One reader per source at a time. */
function wordsFor(src: number, index: number, pairs: [string, string][], budget = WORDS_BUDGET): Promise<DocWords> {
  const w = docWords(src);
  const n = sources[src]?.pdf.numPages ?? 0;
  const add = async (i: number) => {
    if (w.read.has(i) || i < 0 || i >= n) return;
    const { runs } = await pageText({ id: '', src, index: i, rot: 0, crop: null } as PageRec);
    for (const r of runs) for (const m of r.text.matchAll(/\p{L}+(?:-\p{L}+)*/gu)) (m[0].includes('-') ? w.hyph : w.plain).add(m[0].toLowerCase());
    w.read.add(i);
    if (w.read.size >= n) w.complete = true;
  };
  const known = () => pairs.every(([a, b]) => w.plain.has((a + b).toLowerCase()) || w.hyph.has(`${a}-${b}`.toLowerCase()));
  const run = async () => {
    const near = [index, index - 1, index + 1];
    for (const k of textCache.keys()) { const m = /^(\d+):(\d+)$/.exec(k); if (m && Number(m[1]) === src) near.push(Number(m[2])); }
    for (const i of near) await add(i);
    const t0 = performance.now();
    for (let i = 0; i < n && !w.complete && !known() && performance.now() - t0 < budget; i++) await add(i);
    return w;
  };
  const p = w.queue.then(run, run);
  w.queue = p.catch(() => {});
  return p;
}
/** Whether a hyphen at a line end between `before` (the text up to it, hyphen excluded) and `after` (the next line)
 *  only breaks a word, so it goes when the two halves meet on one line: the next line starts with a lower-case
 *  letter and the joined word appears unhyphenated in the document, or the hyphenated form never appears within a
 *  line. A real compound ("drop-in", found within a line, "dropin" nowhere) keeps it. `undefined`: not known from
 *  the pages read so far (the caller reads more, wordsFor, and asks again through `decided`). */
function softHyphen(words: DocWords | null, before: string, after: string, decided?: Map<string, boolean>): boolean | undefined {
  const a = /\p{L}+$/u.exec(before)?.[0], b = /^\p{Ll}\p{L}*/u.exec(after)?.[0];
  if (!words || !a || !b) return false;
  const joined = (a + b).toLowerCase(), hy = `${a}-${b}`.toLowerCase();
  if (words.plain.has(joined)) return true;
  if (words.hyph.has(hy)) return false;
  if (words.complete) return true;
  return decided?.get(`${a}|${b}`);
}
/** Decide the line-end hyphens a plan asked about (W.asks), reading more of the document if needed. What is still
 *  unknown when the reading stops (time budget) keeps its hyphen. */
async function decideHyphens(W: PageWork, rec: PageRec) {
  const pairs = [...W.asks.values()];
  W.asks.clear();
  const w = await wordsFor(rec.src, rec.index, pairs).catch(() => null);
  for (const [a, b] of pairs) W.soft.set(`${a}|${b}`, softHyphen(w, a, b) ?? false);
}
/** planReflow, with the line-end hyphens it runs into decided first (a plan that joins an undecided one asks). */
async function planReflowAsync(rec: PageRec, ...args: Parameters<typeof planReflow>): Promise<ReflowPlan | Blocked | 'fits'> {
  const W = args[4];
  for (;;) {
    const plan = planReflow(...args);
    if (plan !== 'ask') return plan;
    await decideHyphens(W, rec); // decides the pair asked about, so each round gets further
  }
}
const dropOf = (W: PageWork, l: Line) => W.drop.get(l.parts[0].run) ?? 0;
/** Display-space offset of moving down by d (pt, across the baseline of `it`'s frame). */
function downBy(M: Mat, it: Item, d: number): [number, number] {
  const [vx, vy] = toPdf(it, 0, -d);
  return [M[0] * vx + M[2] * vy, M[1] * vx + M[3] * vy];
}
/** An earlier edit's text object on a line being rewrapped: where it starts and ends along the baseline, its rise,
 *  and an item of the page in its font (what it was set from). */
interface ObjOn { ob: Obj; s0: number; s1: number; dp: number; item: Item }
const shifted = (b: Rect, v: [number, number]): Rect => ({ ...b, x: b.x + v[0], y: b.y + v[1] });
const meets = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Advance of a text object's first line as displayed. */
const advOfObj = (o: Obj) => ((o.rot ?? 0) % 180 ? o.h : o.w) - 2 * TEXT_PAD.x;

/** An item of the page in the document font `key` at `size`: what an earlier edit's text object was set from. */
function fontItem(pc: PageCtx, key: string, size: number): Item | null {
  for (const r of pc.runs) for (const { item } of r.map) {
    if (pc.docFonts?.get(item.fontName)?.css === key && Math.abs(Math.round(item.height * 100) / 100 - size) < 0.01) return item;
  }
  return null;
}
/** Advance of a text object's first line: measured as it was set (the document's font) when it can be, else as
 *  displayed (the editor sizes boxes from the DOM). */
function objAdvance(pc: PageCtx, ob: Obj): number {
  const it = ob.pf ? fontItem(pc, ob.pf.key, ob.size) : null;
  const a = it ? advanceOf(pickFont(pc, it, (ob.text ?? '').split('\n')[0])) : NaN;
  return Number.isFinite(a) ? a : advOfObj(ob);
}
/** Lines none of whose original text shows any more (an earlier replacement or Edit text set them again whole, or
 *  a push moved them): the earlier edit's one-line text objects in the document's font, grouped by baseline and
 *  chained along it like joinPieces, that are not next to a visible line. They take part in paragraphs and
 *  rewraps like any line (planReflow takes their objects in). */
function objectLines(pc: PageCtx, W: PageWork, visible: Line[]): Line[] {
  type O = { ob: Obj; it: Item; s0: number; s1: number; p: number };
  const os: O[] = [];
  for (const { ob, at } of W.pre) {
    if (!ob.pf || !ob.text?.trim() || ob.text.includes('\n')) continue;
    const it = fontItem(pc, ob.pf.key, ob.size);
    if (!it || shownQuarter(pc.M, it.angle) !== (ob.rot ?? 0)) continue;
    const s0 = at[0] * it.cos + at[1] * it.sin, p = -at[0] * it.sin + at[1] * it.cos;
    os.push({ ob, it, s0, s1: s0 + objAdvance(pc, ob), p });
  }
  const left = new Set(os), out: Line[] = [];
  const onLine = (a: O, b: O) => Math.abs(a.it.angle - b.it.angle) < 1e-3 && Math.abs(a.p - b.p) < 0.5 * Math.max(a.it.height, b.it.height);
  for (const seed of os) {
    if (!left.has(seed)) continue;
    left.delete(seed);
    const g = [seed];
    for (let grew = true; grew;) {
      grew = false;
      for (const q of left) {
        if (!g.some((r) => onLine(r, q) && q.s0 < r.s1 + COLUMN_GAP * r.it.height && r.s0 < q.s1 + COLUMN_GAP * r.it.height)) continue;
        g.push(q); left.delete(q); grew = true;
      }
    }
    // the body: the object with the longest text; its baseline is the line's
    const m = g.reduce((a, b) => ((b.ob.text ?? '').length > (a.ob.text ?? '').length ? b : a));
    const s0 = Math.min(...g.map((x) => x.s0)), s1 = Math.max(...g.map((x) => x.s1)), size = m.it.height;
    // next to a visible line (part of it hidden): planReflow finds these objects from that line
    if (visible.some((l) => Math.abs(l.angle - m.it.angle) < 1e-3 && Math.abs(-l.P0[0] * m.it.sin + l.P0[1] * m.it.cos - m.p) < 0.5 * size &&
      s0 < l.P1[0] * m.it.cos + l.P1[1] * m.it.sin + COLUMN_GAP * size && l.P0[0] * m.it.cos + l.P0[1] * m.it.sin < s1 + COLUMN_GAP * size)) continue;
    const item: Item = { ...m.it, str: '', s: s0, p: m.p, width: s1 - s0 };
    const [lo, hi] = vExtent(item, pc.styles);
    const run: Run = { text: '', map: [] };
    const line: Line = {
      parts: [], run, a: 0, b: 0, item, angle: item.angle, T: shownQuarter(pc.M, item.angle), font: item.fontName, size, mixed: false,
      P0: toPdf(item, s0, m.p), P1: toPdf(item, s1, m.p), box: frameBox(pc.M, item, s0, s1, lo, hi), whole: false, virtual: g.map((x) => x.ob.id),
    };
    line.parts.push(line);
    out.push(line);
  }
  return out;
}

interface ReflowPlan {
  patches: Obj[]; texts: Obj[]; runs: Run[]; replaced: number; substitute: boolean;
  /** text objects of an earlier edit on the rewrapped lines, now part of the new text */ absorbed: string[];
  /** the text below moved down this far (pt, across the baseline of `ref`'s frame): its lines and the text objects
   *  among them */ push?: { lines: Line[]; D: number; objs: string[]; ref: Item };
}
/** Rewrap paragraph `para` from its line k on: greedy fill to the paragraph's width (first-line indent kept, each
 *  line starts where it started), carrying the words that no longer fit to the next line. A line that receives
 *  no carried words is left alone, so text is never pulled up. Words still carried after the last line go on
 *  new lines below at the paragraph's leading: into blank space below it, or else the text below in the same column
 *  moves down to make room (planPush).
 *  A line is a sequence of style runs (font and size, ink, baseline offset): every word keeps its run (or runs) and
 *  is measured in its own font, and each new line is set as one text object per run, one after another along the
 *  baseline. Justified lines become ragged right. A line part of which an earlier replacement set again takes that
 *  replacement's text objects (in the document's font) as part of its text; they are set again with it.
 *  `onlyIfLong`: 'fits' when line k, as replaced, still fits the paragraph. */
function planReflow(pc: PageCtx, lines: Line[], para: Para, k: number, W: PageWork, T: number, onlyIfLong = false): ReflowPlan | Blocked | 'fits' | 'ask' {
  const P = para.lines, { geo, ref } = para;
  const frame = (q: [number, number]): [number, number] => [q[0] * ref.cos + q[1] * ref.sin, -q[0] * ref.sin + q[1] * ref.cos];
  // style runs: the body style is the paragraph's own font and size, on the baseline, in its ink
  const body = P[k], bodyKey = `${body.font}|${Math.round(body.size * 100)}||0`;
  const fgs = new Map<Item, string>();
  const fg = (it: Item) => { let c = fgs.get(it); if (c === undefined) { c = fgOf(pc, it); fgs.set(it, c); } return c; };
  const bodyInk = pc.rendered ? fg(ref) : '';
  const styles = new Map<string, RunStyle>();
  const styleKey = (it: Item, dp: number, ink: string | null): RunStyle => {
    const key = `${it.fontName}|${Math.round(it.height * 100)}|${ink ?? ''}|${Math.round(dp * 100)}`;
    let st = styles.get(key);
    if (!st) { st = { key, item: it, dp: Math.round(dp * 100) / 100, ink }; styles.set(key, st); }
    return st;
  };
  const styleOf = (it: Item, ln: Line): RunStyle | null => {
    let dp = frame(toPdf(it, it.s, it.p))[1] - geo(ln).p;
    if (Math.abs(dp) < 0.5) dp = 0; // the same baseline (pageText joins items up to 0.5 pt apart)
    else if (Math.abs(dp) >= 0.5 * Math.max(it.height, ln.size)) return null; // not a raised or lowered run of this line
    return styleKey(it, dp, pc.rendered && colourDist(fg(it), bodyInk) > SAME_INK ? fg(it) : null);
  };
  const itemOfFont = (key: string, size: number) => fontItem(pc, key, size);
  /** The text objects of an earlier edit on line ln (null: none; 'covered': some that cannot be taken in). The
   *  line's visible pieces and the objects near its baseline are chained along it like joinPieces does. */
  const objsOn = (ln: Line): ObjOn[] | null | 'covered' => {
    const g = geo(ln), size = ln.size;
    const cand = W.pre.flatMap(({ ob, at }) => {
      if (W.absorbed.has(ob.id) || (ob.rot ?? 0) !== T || !ob.text?.trim()) return [];
      const [s0, p] = frame(at);
      if (Math.abs(p - g.p) >= 0.5 * Math.max(size, ob.size) || s0 < para.left - 1) return [];
      return [{ ob, s0, s1: s0 + objAdvance(pc, ob), dp: Math.abs(p - g.p) < 0.5 ? 0 : p - g.p }];
    });
    if (!cand.length) return null;
    const spans = [{ s0: g.s0, s1: g.s1, c: null as (typeof cand)[number] | null }, ...cand.map((c) => ({ s0: c.s0, s1: c.s1, c }))].sort((a, b) => a.s0 - b.s0);
    // the stretch around the visible pieces with no gap wider than a column gap
    const at = spans.findIndex((x) => !x.c);
    let a = at, b = at;
    while (a > 0 && spans[a].s0 - spans[a - 1].s1 < COLUMN_GAP * size) a--;
    let reach = spans[at].s1;
    while (b + 1 < spans.length && spans[b + 1].s0 - reach < COLUMN_GAP * size) { b++; reach = Math.max(reach, spans[b].s1); }
    const mine = spans.slice(a, b + 1).flatMap((x) => (x.c ? [x.c] : []));
    if (!mine.length) return null;
    const out: ObjOn[] = [];
    for (const c of mine) {
      if (!c.ob.pf || c.ob.text!.includes('\n')) return 'covered';
      const item = itemOfFont(c.ob.pf.key, c.ob.size);
      if (!item) return 'covered';
      out.push({ ...c, item });
    }
    return out;
  };
  const absorbed: string[] = [];
  /** The characters of a line with the matches replaced (a replacement takes the run of the match's first
   *  character, as in layoutSpan), its pieces (and an earlier edit's text objects) joined by a space where they are
   *  set apart; `s0`: where it starts along the baseline. */
  const charsOf = (ln: Line): { chars: SChar[]; text: string; n: number; s0: number; objs: string[] } | Blocked => {
    const chars: SChar[] = [];
    let n = 0;
    const objs = ln.whole ? null : objsOn(ln);
    if (objs === 'covered') return 'covered';
    type Src = { s0: number; s1: number; part?: Line; obj?: ObjOn };
    const srcs: Src[] = [...(ln.virtual ? [] : ln.parts).map((q) => ({ s0: geo(q).s0, s1: geo(q).s1, part: q })), ...(objs ?? []).map((c) => ({ s0: c.s0, s1: c.s1, obj: c }))];
    if (!srcs.length) return 'covered';
    if (objs) srcs.sort((a, b) => a.s0 - b.s0);
    let prev: Src | null = null;
    for (const src of srcs) {
      if (prev && chars.length) {
        const pq = prev.part, q = src.part;
        if ((pq && isSpace(pq.run.text[pq.b] ?? '')) || (q && isSpace(q.run.text[q.a - 1] ?? '')) || src.s0 - prev.s1 > 0.15 * ln.size) {
          chars.push({ ch: ' ', st: chars[chars.length - 1].st });
        }
      }
      prev = src;
      if (src.obj) {
        const c = src.obj;
        const st = styleKey(c.item, c.dp, pc.rendered && colourDist(c.ob.color, bodyInk) > SAME_INK ? c.ob.color : null);
        const text = c.ob.text!.replace(W.re, () => { n++; return W.replacement; }).trim();
        for (const u of text.split('')) chars.push({ ch: u, st });
        continue;
      }
      const q = src.part!, { run } = q;
      const ms = W.msOf.get(run) ?? [];
      // every match of the run inside a piece of this line
      if (ms.some((m) => !ln.parts.some((r) => r.run === run && m.index >= r.a && m.index + m.len <= r.b))) return 'span';
      let mi = 0;
      while (mi < ms.length && ms[mi].index < q.a) mi++;
      for (let j = q.a; j < q.b;) {
        // white space is never set on its own: the run it goes with is chosen between words (segsOf)
        const st = isSpace(run.text[j]) && chars.length ? chars[chars.length - 1].st : styleOf(run.map[j].item, ln);
        if (!st) return 'baseline';
        if (mi < ms.length && ms[mi].index === j) {
          for (const ch of W.replacement) for (const u of ch.split('')) chars.push({ ch: u, st });
          j += ms[mi].len; mi++; n++;
        } else { chars.push({ ch: run.text[j], st }); j++; }
      }
    }
    return { chars, text: chars.map((c) => c.ch).join(''), n, s0: objs ? srcs[0].s0 : geo(ln).s0, objs: (objs ?? []).map((c) => c.ob.id) };
  };
  const widthOf = (toks: STok[]) => segsOf(dehyphen(toks), bodyKey).reduce((w, sg) => w + advanceOf(pickFont(pc, sg.st.item, sg.text)), 0);
  const fill = (toks: STok[], width: number): [STok[], STok[]] => {
    let n = 1;
    while (n < toks.length && widthOf(toks.slice(0, n + 1)) <= width + 0.01) n++;
    return [toks.slice(0, n), toks.slice(n)];
  };
  /** a line as set puts an undecided line-end hyphen's halves together: noted in W.asks */
  const joinsAsk = (toks: STok[]) => {
    const t = toks.find((x, i) => i > 0 && x.ask);
    if (t?.ask) W.asks.set(t.ask.join('|'), t.ask);
    return !!t;
  };
  const d0 = dropOf(W, P[k]);
  const rows: { line?: Line; toks: STok[]; at: [number, number] }[] = [];
  let carry: STok[] = [], hyphen = false, replaced = 0, prevText = '';
  for (let i = k; i < P.length && (i === k || carry.length); i++) {
    const ln = P[i];
    if (ln.parts.some((q) => W.done.has(q.run))) return 'done';
    if (dropOf(W, ln) !== d0) return 'noroom'; // (lines of one paragraph always move together)
    const lc = charsOf(ln);
    if (typeof lc === 'string') return lc;
    const own = styledTokens(lc.chars);
    if (carry.length && own.length) {
      // a line-end hyphen not known to be a word break or part of a compound counts as a break for now: while the
      // halves stay on separate lines that makes no difference (a line without the hyphen is narrower, so one
      // that cannot take the word then cannot take it with the hyphen either); when they meet, the plan asks
      const soft = hyphen ? softHyphen(W.words, prevText.slice(0, -1), lc.text, W.soft) : false;
      const ask = soft === undefined ? [/\p{L}+$/u.exec(prevText.slice(0, -1))![0], /^\p{Ll}\p{L}*/u.exec(lc.text)![0]] as [string, string] : null;
      own[0] = { ...own[0], sep: hyphen ? '' : ' ', ...(soft !== false ? { soft: true } : null), ...(ask ? { ask } : null) };
    }
    hyphen = /\p{L}-$/u.test(lc.text);
    prevText = lc.text;
    const [fit, rest] = fill([...carry, ...own], para.right - lc.s0);
    if (joinsAsk(fit)) return 'ask';
    rows.push({ line: ln, toks: fit, at: d0 || lc.s0 !== geo(ln).s0 ? toPdf(ref, lc.s0, geo(ln).p - d0) : ln.P0 });
    carry = rest; replaced += lc.n;
    absorbed.push(...lc.objs);
  }
  if (onlyIfLong && rows.length === 1 && !carry.length) return 'fits';
  let push: ReflowPlan['push'];
  if (carry.length) {
    // More lines than the paragraph had: into blank space below it, else the text below moves down.
    const last = P[P.length - 1], pLast = geo(last).p - d0;
    if (para.lead === null) return 'noroom';
    const lead = para.lead;
    const vs = viewSize(pc.rec);
    const bg = pc.sample(last.box, 0.6).bg;
    const objs = W.pre.map((x) => x.ob).concat(getState().doc.objs.filter((ob) => ob.page === pc.rec.id && ob.type !== 'whiteout' && ob.type !== 'text'))
      .filter((ob) => !W.absorbed.has(ob.id) && !absorbed.includes(ob.id))
      .map((ob) => { const m = W.moved.get(ob.id); return m ? shifted(ob, m) : ob; });
    const base = rows.length;
    let room: true | Blocked = true;
    for (let j = 1; carry.length; j++) {
      if (j > 200) return 'long';
      const p = pLast - lead * j;
      // how far the carried runs reach below and above the baseline: descender to ascender, and the band where
      // their letters go (clear of the line above's descenders)
      let lo = Infinity, hi = -Infinity, inkLo = Infinity, inkHi = -Infinity;
      for (const t of carry) for (const { st } of t.word) {
        const fs = pc.styles[st.item.fontName] ?? {}, h = st.item.height;
        lo = Math.min(lo, st.dp + (fs.descent || -0.22) * h); hi = Math.max(hi, st.dp + (fs.ascent || 0.9) * h);
        inkLo = Math.min(inkLo, st.dp - 0.1 * h); inkHi = Math.max(inkHi, st.dp + 0.7 * h);
      }
      const box = frameBox(pc.M, ref, para.left, para.right, p + lo, p + hi);
      const near = grow(box, 0.2 * last.size);
      // the pixels must be blank where the new letters go
      const s = room === true ? pc.sample(frameBox(pc.M, ref, para.left, para.right, p + inkLo, p + inkHi), 0) : null;
      if (box.x < PAGE_MARGIN || box.y < PAGE_MARGIN || box.x + box.w > vs.w - PAGE_MARGIN || box.y + box.h > vs.h - PAGE_MARGIN ||
        lines.some((l) => !P.includes(l) && meets(shifted(l.box, downBy(pc.M, ref, dropOf(W, l))), near)) || objs.some((ob) => meets(ob, box)) ||
        (s && pc.rendered && (s.ink || colourDist(s.bg, bg) > SAME_INK / 2))) room = 'noroom';
      const [fit, rest] = fill(carry, para.right - para.left);
      if (joinsAsk(fit)) return 'ask';
      rows.push({ toks: fit, at: toPdf(ref, para.left, p) });
      carry = rest;
    }
    if (room !== true) {
      const pushed = planPush(pc, lines, para, lead * (rows.length - base), d0, W, T, absorbed);
      if (typeof pushed === 'string') return pushed;
      push = pushed;
    }
  }
  const patches: Obj[] = [], texts: Obj[] = [], markerRuns: Run[] = [];
  let substitute = false;
  for (const r of rows) {
    if (r.line && !r.line.virtual) patches.push(patchOver(pc, r.line.box)); // (a virtual line's original is patched already)
    if (r.line?.marker && d0) {
      // a list item moved down by a rewrap above: its marker moves down with it, unchanged
      const o = r.line.marker.parts[0], f = r.line.parts[0];
      const lay = layoutSpan(pc, o.run, o.a, o.run === f.run ? f.a : o.b, [], '', T, 0, d0);
      patches.push(lay.patch); texts.push(...lay.objs);
      if (o.run !== f.run) markerRuns.push(o.run);
    }
    const [s0, p0] = frame(r.at);
    const color = fgOf(pc, (r.line ?? P[P.length - 1]).item);
    let x = 0;
    for (const sg of segsOf(dehyphen(r.toks), bodyKey)) {
      const F = pickFont(pc, sg.st.item, sg.text);
      const adv = advanceOf(F);
      const blank = !F.text.trim();
      if (!blank && !(adv > 0 && Number.isFinite(adv))) return 'font';
      if (!blank) {
        if (F.substitute) substitute = true;
        const x0 = x;
        texts.push(...placeRun(pc, T, F, (dx) => (x0 + dx === 0 && sg.st.dp === 0 ? r.at : toPdf(ref, s0 + x0 + dx, p0 + sg.st.dp)), sg.st.ink ?? color));
      }
      x += adv;
    }
  }
  return { patches, texts, runs: [...rows.flatMap((r) => r.line?.parts.map((q) => q.run) ?? []), ...markerRuns], replaced, substitute, absorbed, push };
}

/** Make room for D more points of paragraph `para` by moving the text below it in the same column down by D:
 *  the lines below that overlap the paragraph along the baseline, top to bottom, down to the column's foot, and
 *  the text objects among them. Gaps between paragraphs are kept (nothing is squeezed); only blank space at the
 *  foot of what moves is used up. What moves ends
 *  - at a foot block, which stays: footnotes (a run of lines in markedly smaller print at the bottom) or a page
 *    number / running footer (a line or two after a gap of 2.5 x size or more);
 *  - at ink that is not text (a rule, an image, a table border), found in the gaps between the lines or beside
 *    them within the column: the page content cannot be edited, so only the text above it moves;
 *  and must not go below the page's text block: its lowest baseline before the change (an inch above the page's
 *  foot on a page whose text ends early). Returns what moves, or why it cannot: 'full', 'rule', 'drawing',
 *  'object' (something added on the page), 'noroom' (text of another column in the way). `d0`: how far the
 *  paragraph has been moved already. */
function planPush(pc: PageCtx, lines: Line[], para: Para, D: number, d0: number, W: PageWork, T: number, absorbed: string[]):
  { lines: Line[]; D: number; objs: string[]; ref: Item } | Blocked {
  const P = para.lines, last = P[P.length - 1], { geo, ref } = para, size = last.size;
  const frame = (q: [number, number]): [number, number] => [q[0] * ref.cos + q[1] * ref.sin, -q[0] * ref.sin + q[1] * ref.cos];
  const pLast = geo(last).p;
  const same = (l: Line) => l.T === T && Math.abs(l.angle - ref.angle) < 1e-3;
  const below = lines.filter((l) => !P.includes(l) && same(l) && geo(l).p < pLast - 0.6 * size &&
    Math.min(geo(l).s1, para.right) - Math.max(geo(l).s0, para.left) > 0).sort((a, b) => geo(b).p - geo(a).p);
  // the foot block
  let foot = below.length;
  for (const n of [1, 2]) {
    const i = below.length - n;
    if (i < 0) break;
    const above = i ? below[i - 1] : last;
    if (geo(above).p - geo(below[i]).p >= 2.5 * size && geo(below[i]).p - geo(below[below.length - 1]).p <= 2.5 * size) { foot = i; break; }
  }
  while (foot > 0 && below[foot - 1].size < 0.9 * size) foot--;
  const feet = new Set(below.slice(foot));
  const band = (l: Line): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (const q of l.parts) { const [a, b] = vExtent(q.item, pc.styles); lo = Math.min(lo, a); hi = Math.max(hi, b); }
    return [lo, hi];
  };
  const inkIn = (s0: number, s1: number, p0: number, p1: number) =>
    pc.rendered && p1 - p0 >= 1 && s1 - s0 >= 1 && pc.sample(frameBox(pc.M, ref, s0, s1, p0, p1), 0).ink;
  /** A rule (ink at most 3 pt thick across the baseline) or a picture / drawing, in the given band. */
  const kind = (p0: number, p1: number): 'rule' | 'drawing' => {
    let top = -Infinity, bot = Infinity;
    for (let p = p0; p < p1; p += 1) if (inkIn(para.left, para.right, p, Math.min(p + 1, p1))) { bot = Math.min(bot, p); top = Math.max(top, p + 1); }
    return top - bot <= 3 ? 'rule' : 'drawing';
  };
  // what moves: down to the foot block or the first ink that is not text
  let end = foot;
  for (let i = 0, prev = last; i < foot; i++) {
    const l = below[i], g = geo(l), [lo, hi] = band(l);
    if (inkIn(para.left, para.right, hi + 0.5, band(prev)[0] - 0.5)) { end = i; break; } // between two lines
    // (not beside a line part of which is under a patch: what was there before still shows in the pixels)
    if (l.whole && !below.some((x) => x !== l && Math.abs(geo(x).p - g.p) < 0.5 * size) &&
      (inkIn(para.left, g.s0 - 1, lo, hi) || inkIn(g.s1 + 1, para.right, lo, hi))) { end = i; break; } // beside it
    prev = l;
  }
  const region = below.slice(0, end);
  if (region.some((l) => l.parts.some((q) => W.done.has(q.run)))) return 'noroom';
  const lastR = region.length ? region[region.length - 1] : last;
  const dR = region.length ? dropOf(W, region[0]) : d0;
  if (region.some((l) => dropOf(W, l) !== dR)) return 'noroom';
  // where the last line that moves goes: not below the text block
  const vs = viewSize(pc.rec), inv = invert(pc.M);
  const ps = [[0, 0], [vs.w, 0], [0, vs.h], [vs.w, vs.h]].map(([x, y]) => frame(apply(inv, x, y))[1]);
  const pageLo = Math.min(...ps), pageHi = Math.max(...ps);
  const body = lines.filter((l) => same(l) && l.size >= 0.9 * size && !feet.has(l)).map((l) => geo(l).p);
  const lowest = Math.min(pLast, ...body);
  const limit = lowest - pageLo <= 0.2 * (pageHi - pageLo) ? lowest : pageLo + 72;
  const [loR] = band(lastR);
  const newP = geo(lastR).p - dR - D;
  if (newP < limit - 0.01) return 'full';
  if (!inside(shifted(lastR.box, downBy(pc.M, ref, dR + D)), vs)) return 'full';
  // the space it moves into: blank, no other text, nothing added on the page
  const sweepLo = loR - dR - D - 0.2 * size, sweepHi = loR - dR - 0.5;
  if (inkIn(para.left, para.right, sweepLo, sweepHi)) return kind(sweepLo, sweepHi);
  const sweep = frameBox(pc.M, ref, para.left, para.right, sweepLo, sweepHi);
  const moving = new Set([...P, ...region]);
  for (const l of lines) {
    if (moving.has(l) || !meets(sweep, shifted(l.box, downBy(pc.M, ref, dropOf(W, l))))) continue;
    return feet.has(l) ? 'full' : 'noroom';
  }
  // text objects among the lines that move move with them; anything else added there is in the way
  // (in the page's original layout: they have moved with their lines so far)
  const top = pLast - 0.6 * size, bottom = geo(lastR).p - 0.5 * size;
  const objs: string[] = [];
  const taken = new Set(W.pre.flatMap(({ ob, at }) => {
    if (W.absorbed.has(ob.id) || absorbed.includes(ob.id) || (ob.rot ?? 0) !== T || !region.length) return [];
    const [s, p] = frame(at);
    return s >= para.left - 1 && s <= para.right && p <= top && p >= bottom ? [ob.id] : [];
  }));
  const area = frameBox(pc.M, ref, para.left, para.right, sweepLo, band(last)[0] - d0);
  for (const ob of getState().doc.objs) {
    if (ob.page !== pc.rec.id || ob.type === 'whiteout' || W.absorbed.has(ob.id) || absorbed.includes(ob.id)) continue;
    if (taken.has(ob.id)) { objs.push(ob.id); continue; }
    const m = W.moved.get(ob.id);
    if (meets(m ? shifted(ob, m) : ob, ob.type === 'text' ? sweep : area)) return 'object';
  }
  return { lines: region, D, objs, ref };
}
/** A display-space box inside the visible page, PAGE_MARGIN clear of its edges. */
const inside = (b: Rect, vs: { w: number; h: number }) =>
  b.x >= PAGE_MARGIN && b.y >= PAGE_MARGIN && b.x + b.w <= vs.w - PAGE_MARGIN && b.y + b.h <= vs.h - PAGE_MARGIN;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Replace every match. One undo step.
 *  From the first match on a line to the end of that run of text, the original is covered and the line is
 *  set again with the replacements applied, so longer or shorter replacements push the rest of the line
 *  along instead of overlapping it; pieces of the line after a run that grew (a word a size smaller, a raised
 *  mark) are set again further along rather than drawn over. With `reflow` (default), a line that grows past
 *  its paragraph's right edge rewraps the rest of the paragraph (planReflow), and when the paragraph needs more
 *  lines than there is blank space for, the text below it in its column moves down (planPush). A page's matches
 *  are worked through top to bottom, so a paragraph that has been moved down is rewrapped where it now is. */
export async function replaceAll(query: string, replacement: string, o: FindOptions = {}): Promise<ReplaceResult> {
  if (!query) return { replaced: 0, skipped: 0 };
  if (o.mode === 'rewrite') {
    const over = await rewriteOverflow(query, replacement, o).catch(() => 0);
    const r = await (await import('./rewrite')).rewriteAll(query, replacement, o);
    return r.replaced && over ? { ...r, overflowed: over, overflowReason: `${plural(over, 'replaced line now runs', 'replaced lines now run')} past the paragraph’s right edge (Rewrite text does not rewrap).` } : r;
  }
  const re = buildRegex(query, o);
  const found = await findRuns(query, o);
  // every patch goes under every new text: a patch over where a piece of a line WAS must not hide the grown
  // text that is now set there
  const covers: Obj[] = [], added: Obj[] = [];
  const moved = new Map<string, [number, number]>(); // existing text objects pushed along their line (or down)
  const absorbed = new Set<string>(); // existing text objects set again as part of a rewrapped line
  let replaced = 0, skipped = 0, substituted = 0, pushed = 0;
  const blocked = new Map<Blocked, number>();
  const block = (b: Blocked, n: number) => blocked.set(b, (blocked.get(b) ?? 0) + n);
  const byPage = new Map<PageRec, RunMatches[]>();
  for (const f of found) byPage.set(f.rec, [...(byPage.get(f.rec) ?? []), f]);
  // matches inside text objects an earlier edit set in the document's font may need a rewrap too
  const objHit = (ob: Obj) => ob.type === 'text' && !!ob.pf && !!ob.text && !ob.text.includes('\n') && [...ob.text.matchAll(re)].length > 0;
  if (o.reflow !== false) {
    for (const rec of scope(o)) if (!byPage.has(rec) && getState().doc.objs.some((ob) => ob.page === rec.id && objHit(ob))) byPage.set(rec, []);
  }

  for (const [rec, list] of byPage) {
    const pc = await pageCtx(rec);
    let lines: Line[] | null = null;
    const inv = invert(pc.M);
    const W: PageWork = {
      re, replacement, msOf: new Map(list.map((f) => [f.run, f.ms])), done: new Set(), drop: new Map(), absorbed, moved,
      words: o.reflow === false ? null : docWords(rec.src), soft: new Map(), asks: new Map(),
      pre: getState().doc.objs.filter((ob) => ob.page === rec.id && ob.type === 'text').map((ob) => ({ ob, at: apply(inv, ...anchorOf(ob)) })),
    };
    const { done } = W;
    const hiddenOf = hiddenChars(pc);
    const ends = new Map<Run, number>(); // where a run set again now ends along its baseline (its items' frame)
    const allLines = () => { const v = markLines(pc, visibleLines(pc)); return [...v, ...objectLines(pc, W, v)]; };
    // Text objects already on the page (set by an earlier replacement, or typed there) that start on the baseline
    // of `it` at or after `from` along it move `by` further along, so text that grew in front of them is not
    // drawn over them.
    const push = (it: Item, T: number, from: number, by: number) => {
      const dx = pc.M[0] * it.cos * by + pc.M[2] * it.sin * by, dy = pc.M[1] * it.cos * by + pc.M[3] * it.sin * by;
      for (const { ob, at: [ux, uy] } of W.pre) {
        if ((ob.rot ?? 0) !== T || absorbed.has(ob.id)) continue;
        if (Math.abs(-ux * it.sin + uy * it.cos - it.p) > 0.5 * it.height || ux * it.cos + uy * it.sin < from - 0.5) continue;
        const m = moved.get(ob.id) ?? [0, 0];
        moved.set(ob.id, [m[0] + dx, m[1] + dy]);
      }
    };
    /** Take a rewrap plan: its patches and text, and the text below moved down. */
    const take = (plan: ReflowPlan) => {
      covers.push(...plan.patches); added.push(...plan.texts);
      replaced += plan.replaced;
      if (plan.substitute) substituted += plan.replaced;
      for (const r of plan.runs) done.add(r);
      for (const id of plan.absorbed) absorbed.add(id);
      if (!plan.push) return;
      const { lines: region, D, objs, ref } = plan.push;
      for (const l of region) for (const q of (l.marker ?? l).parts) W.drop.set(q.run, (W.drop.get(q.run) ?? 0) + D);
      if (region.length || objs.length) pushed += plan.replaced;
      for (const id of objs) {
        const v = downBy(pc.M, ref, D), m = moved.get(id) ?? [0, 0];
        moved.set(id, [m[0] + v[0], m[1] + v[1]]);
      }
    };
    // top to bottom (in each text direction), so text moved down by a rewrap above is rewrapped where it now is
    const order: { f?: RunMatches; ob?: Obj; a: number; p: number }[] = list.map((f) => {
      const it = f.run.map[f.ms[0].index].item;
      return { f, a: Math.round(it.angle * 1000), p: it.p };
    });
    if (o.reflow !== false) {
      for (const { ob, at } of W.pre) {
        const it = objHit(ob) ? fontItem(pc, ob.pf!.key, ob.size) : null;
        if (it) order.push({ ob, a: Math.round(it.angle * 1000), p: -at[0] * it.sin + at[1] * it.cos });
      }
    }
    order.sort((x, y) => x.a - y.a || y.p - x.p);

    for (const { f, ob } of order) {
      if (ob) {
        // A match inside an earlier edit's text object: when its line now runs long, rewrap the paragraph with the
        // object taken in. Otherwise (it fits, or cannot be rewrapped: reported) it is replaced in place below.
        if (absorbed.has(ob.id)) continue;
        const all = (lines ??= allLines());
        // its line: a virtual one made of it, or else the nearest visible line on its baseline part of which is hidden
        const at = W.pre.find((x) => x.ob === ob)!.at, it = fontItem(pc, ob.pf!.key, ob.size)!;
        const along = (q: [number, number]) => q[0] * it.cos + q[1] * it.sin, across = (q: [number, number]) => -q[0] * it.sin + q[1] * it.cos;
        const L = all.find((l) => l.virtual?.includes(ob.id)) ?? all
          .filter((l) => !l.whole && !l.virtual && Math.abs(l.angle - it.angle) < 1e-3 && Math.abs(across(at) - across(l.P0)) < 0.5 * l.size)
          .sort((x, y) => Math.abs(along(at) - along(x.P1)) - Math.abs(along(at) - along(y.P1)))[0];
        if (!L || L.T === null || L.T !== (ob.rot ?? 0)) continue;
        const para = paragraphOf(pc, all, L);
        if (para.block.length < 2) continue;
        const plan = await planReflowAsync(rec, pc, all, para, para.lines.indexOf(L), W, L.T, true);
        if (typeof plan === 'object' && plan.absorbed.includes(ob.id)) take(plan);
        else if (plan !== 'fits') block(typeof plan === 'string' ? plan : 'covered', [...ob.text!.matchAll(re)].length);
        continue;
      }
      const { run, ms } = f!;
      if (done.has(run)) continue; // set again by a paragraph rewrap
      // Text at right angles ON SCREEN is fine (landscape pages are often stored that way, and tilted scan text
      // becomes straight once the page is deskewed); anything that is displayed skewed is left alone.
      const T = shownQuarter(pc.M, run.map[0].item.angle); // how the text reads on screen
      if (T === null) { skipped += ms.length; continue; }
      const first = ms[0].index, end = run.map.length;
      const it0 = run.map[first].item;
      const along = (q: [number, number]) => q[0] * it0.cos + q[1] * it0.sin;
      const dropRun = W.drop.get(run) ?? 0; // moved down by a rewrap above: the whole line is set again lower
      const hidden = hiddenOf(run);
      if (hidden) {
        // Part of this run is already under a patch (an earlier replacement set it again as text objects). With
        // reflow, a line that now runs long is rewrapped with its paragraph, the earlier replacement's text taken in.
        if (o.reflow !== false) {
          const all = (lines ??= allLines());
          const L = all.find((l) => l.parts.some((q) => q.run === run && q.a <= first && first < q.b));
          if (L && L.T === T) {
            const para = paragraphOf(pc, all, L);
            if (para.block.length > 1) {
              const plan = await planReflowAsync(rec, pc, all, para, para.lines.indexOf(L), W, T, true);
              if (typeof plan === 'object') { take(plan); continue; }
              if (plan !== 'fits') block(plan, ms.length);
            }
          }
        }
        // Otherwise only its visible stretches are set again, each from its first match on; what follows a stretch
        // that grew (later stretches, the earlier replacement's text) moves along. Such a line is not rewrapped.
        done.add(run);
        let shift = 0;
        for (let k = 0; k < end;) {
          if (hidden[k]) { k++; continue; }
          let e = k;
          while (e < end && !hidden[e]) e++;
          const mine = ms.filter((m) => m.index >= k && m.index + m.len <= e);
          const from = shift > REFLOW_TOL || dropRun ? k : mine[0]?.index;
          if (from !== undefined && run.text.slice(from, e).trim()) {
            const part = layoutSpan(pc, run, from, e, mine, replacement, T, shift, dropRun);
            ends.set(run, part.end);
            covers.push(part.patch); added.push(...part.objs);
            replaced += mine.length;
            if (part.substitute) substituted += mine.length;
            const itF = run.map[from].item, was = along(baselinePt(run, e, pc.styles));
            const grew = along(toPdf(itF, part.end, itF.p)) - was;
            if (grew > shift + REFLOW_TOL) { push(it0, T, was, grew - shift); shift = grew; }
          }
          k = e;
        }
        if (shift > REFLOW_TOL) {
          // visible pieces of other runs further along the line
          const all = (lines ??= allLines());
          const L = all.find((l) => l.parts.some((q) => q.run === run));
          const at = L ? L.parts.findLastIndex((q) => q.run === run) : -1;
          for (const q of L ? L.parts.slice(at + 1) : []) {
            const qms = W.msOf.get(q.run) ?? [];
            if (done.has(q.run) || !q.whole) break;
            const next = layoutSpan(pc, q.run, q.a, q.b, qms, replacement, T, shift, W.drop.get(q.run) ?? 0);
            done.add(q.run); ends.set(q.run, next.end);
            covers.push(next.patch); added.push(...next.objs);
            replaced += qms.length;
            if (next.substitute) substituted += qms.length;
          }
        }
        continue;
      }
      // a line moved down is set again from its start
      let from = first;
      if (dropRun) { from = 0; while (from < first && isSpace(run.text[from])) from++; }
      const lay = layoutSpan(pc, run, from, end, ms, replacement, T, 0, dropRun);

      const endPt = toPdf(it0, lay.end, it0.p);
      // Only a line that now ends further along than it did can have outgrown its paragraph.
      const growth = along(endPt) - along(baselinePt(run, end, pc.styles));
      let tail: Line[] = []; // pieces of the line after this run (a word in small caps, a raised mark, ...)
      if (growth > REFLOW_TOL) {
        const all = (lines ??= allLines());
        let L = all.find((l) => l.parts.some((q) => q.run === run && q.a <= first && first < q.b));
        if (L) tail = L.parts.slice(L.parts.findIndex((q) => q.run === run) + 1);
        if (o.reflow === false) L = undefined;
        // where the line now ends, in the paragraph's frame: the end of this run, or of the pieces after it moved along
        const proj = (q: [number, number]) => (L ? q[0] * L.item.cos + q[1] * L.item.sin : 0);
        const endS = tail.length ? proj(tail[tail.length - 1].P1) + growth : proj(endPt);
        if (L && L.T === T) {
          const para = paragraphOf(pc, all, L);
          if (para.block.length > 1 && endS > para.right + REFLOW_TOL) {
            const plan = await planReflowAsync(rec, pc, all, para, para.lines.indexOf(L), W, T);
            if (typeof plan === 'object') { take(plan); continue; }
            if (plan !== 'fits') block(plan, ms.length);
          }
        }
      }
      done.add(run); ends.set(run, lay.end);
      covers.push(lay.patch);
      replaced += ms.length;
      added.push(...lay.objs);
      if (lay.substitute) substituted += ms.length;
      // The rest of the line moves along with the grown run instead of being drawn over.
      if (growth > REFLOW_TOL) push(it0, T, along(baselinePt(run, end, pc.styles)), growth);
      let shift = growth;
      for (const q of tail) {
        const qms = W.msOf.get(q.run) ?? [];
        if (done.has(q.run) || qms.some((m) => m.index < q.a || m.index + m.len > q.b)) break;
        const next = layoutSpan(pc, q.run, q.a, q.b, qms, replacement, T, shift, W.drop.get(q.run) ?? 0);
        done.add(q.run); ends.set(q.run, next.end);
        covers.push(next.patch); added.push(...next.objs);
        replaced += qms.length;
        if (next.substitute) substituted += qms.length;
        const it = q.run.map[q.a].item;
        shift = along(toPdf(it, next.end, it.p)) - along(baselinePt(q.run, q.b, pc.styles));
      }
    }
    // Lines moved down that no replacement set again: lifted as they are, lower. A line with a run set again by a
    // replacement above was set whole (from its start, lower) there; its other pieces are set here.
    if (W.drop.size) {
      for (const L of (lines ??= allLines())) {
        if (L.T === null || L.virtual) continue; // (a virtual line's objects moved with it)
        // Each piece follows the one before it as set again (natural word spacing, so a justified stretch ends
        // earlier): the gap between them is kept, but a word space wider than a natural one becomes a natural one.
        // Not across text under a patch (an earlier edit's objects there keep their places).
        let prevEnd: number | null = null, prevWas = 0, prevItem: Item | null = null;
        for (const q of (L.marker ?? L).parts) { // (a list marker moves down with its line)
          const d = W.drop.get(q.run), s0 = sAt(q.run, q.a, pc.styles), s1 = sAt(q.run, q.b, pc.styles);
          if (!d || done.has(q.run) || !q.whole) {
            prevEnd = q.whole ? ends.get(q.run) ?? (d ? null : s1) : null; prevWas = s1; prevItem = q.item;
            if (!d || done.has(q.run)) continue;
          }
          let shift = 0;
          if (prevEnd !== null && prevItem) {
            const gap = s0 - prevWas, space = advanceOf(pickFont(pc, prevItem, ' '));
            shift = prevEnd + (gap > 0.15 * L.size && space > 0 ? Math.min(gap, space) : gap) - s0;
          }
          const lay = layoutSpan(pc, q.run, q.a, q.b, [], '', L.T, shift, d);
          covers.push(lay.patch); added.push(...lay.objs);
          prevEnd = q.whole ? lay.end : null; prevWas = s1; prevItem = q.item;
        }
      }
    }
  }

  // Text objects the user added are plain strings: replace in place. One that an earlier replacement or Edit text
  // set in the document's font (`pf`) is sized again as placeText sizes a new one, its first baseline staying where
  // it starts, and the text objects after it on that baseline move along by what its first line grew. (The editor
  // measures every text box again from the DOM; typed text has nothing set after it on purpose, so it stays.)
  // (those taken into a rewrapped line are gone: their text is part of the new line)
  const objs = getState().doc.objs.filter((ob) => !absorbed.has(ob.id));
  const refit = new Map<string, Rect>(); // id -> new box, in the object's position before any `moved`
  const isHit = (ob: Obj) => ob.type === 'text' && !(o.page && ob.page !== o.page) && !!ob.text && [...ob.text.matchAll(re)].length > 0;
  for (const ob of objs) {
    if (!ob.pf || !isHit(ob)) continue;
    const fi = [...((await scanFonts(ob.pf.src).catch(() => null))?.values() ?? [])].find((f) => f.css === ob.pf!.key);
    if (!fi) continue;
    const F = { own: true, fi, style: { font: ob.font, bold: ob.bold, italic: ob.italic }, fs: ob.size } as FontPick;
    const text = ob.text!.replace(re, () => replacement), rows = text.split('\n');
    const T = ob.rot ?? 0, lw = Math.max(...rows.map((r) => advanceOf(F, r))) + TEXT_PAD.x * 2;
    const lh = (ob.lineGap ?? ob.size * TEXT_LINE) * rows.length + TEXT_PAD.y * 2;
    const [w, h] = T % 180 ? [lh, lw] : [lw, lh];
    const nb = { ...ob, text, w, h }, [ax, ay] = anchorOf(ob), [bx, by] = anchorOf(nb);
    refit.set(ob.id, { x: ob.x + ax - bx, y: ob.y + ay - by, w, h });
    const grew = advanceOf(F, rows[0]) - advanceOf(F, ob.text!.split('\n')[0]);
    if (grew <= REFLOW_TOL) continue; // as with the runs: a shorter text leaves a gap, nothing is pulled back
    // display space: the baseline runs along (cos T, sin T); what started at or after this line's old end moves
    const cos = Math.cos((T * Math.PI) / 180), sin = Math.sin((T * Math.PI) / 180);
    const end = ax * cos + ay * sin + advanceOf(F, ob.text!.split('\n')[0]);
    for (const nx of objs) {
      if (nx === ob || nx.type !== 'text' || nx.page !== ob.page || (nx.rot ?? 0) !== T) continue;
      const [qx, qy] = anchorOf(nx);
      if (Math.abs(-(qx - ax) * sin + (qy - ay) * cos) > 0.5 * ob.size || qx * cos + qy * sin < end - 0.5) continue;
      const m = moved.get(nx.id) ?? [0, 0];
      moved.set(nx.id, [m[0] + grew * cos, m[1] + grew * sin]);
    }
  }
  let objHits = 0;
  const nextObjs = objs.map((ob0) => {
    const mv = moved.get(ob0.id), rb = refit.get(ob0.id);
    const ob = mv ? { ...ob0, x: ob0.x + mv[0], y: ob0.y + mv[1] } : ob0;
    if (!isHit(ob)) return ob;
    objHits += [...ob.text!.matchAll(re)].length;
    const fit = rb ? { x: rb.x + (mv?.[0] ?? 0), y: rb.y + (mv?.[1] ?? 0), w: rb.w, h: rb.h } : null;
    return { ...ob, ...fit, text: ob.text!.replace(re, () => replacement) };
  });
  replaced += objHits;
  if (replaced) {
    checkpoint();
    setDoc((d) => ({ ...d, objs: [...nextObjs, ...covers, ...added] }));
    setUI({ hits: [], hit: 0, sel: null, editing: null });
  }
  const overflowed = [...blocked.values()].reduce((a, n) => a + n, 0);
  const why = [
    ...[...blocked].sort(([a], [b]) => Number(b === 'noroom') - Number(a === 'noroom')).map(([b, n]) => `${plural(n, 'replacement runs', 'replacements run')} past the right margin because ${BLOCKED[b](n === 1 ? 'its' : 'their')}.`),
  ].filter(Boolean).join(' ');
  return {
    replaced, skipped, substituted, ...(pushed ? { pushed } : null),
    reason: skipped ? 'Skewed text (not horizontal or at a right angle as shown) is left as it is.' : undefined,
    ...(overflowed ? { overflowed, overflowReason: why } : null),
  };
}

/** Rewrite mode (rewrite.ts) edits the text in place and never rewraps. Estimate, before it runs, how many lines
 *  with matches will end past their paragraph's right edge: each match grows its line by the replacement's
 *  width in the document's font (from its glyph widths) minus the width the match takes now. Matches whose
 *  letters the font lacks are skipped by rewrite mode and do not count. */
async function rewriteOverflow(query: string, replacement: string, o: FindOptions): Promise<number> {
  let n = 0;
  const byPage = new Map<PageRec, RunMatches[]>();
  for (const f of await findRuns(query, o)) byPage.set(f.rec, [...(byPage.get(f.rec) ?? []), f]);
  for (const [rec, list] of byPage) {
    const pc = await pageCtx(rec, false);
    const lines = visibleLines(pc);
    for (const { run, ms } of list) {
      const L = lines.find((l) => l.parts.some((q) => q.run === run && q.a <= ms[0].index && ms[0].index < q.b));
      if (!L || L.T === null) continue;
      let growth = 0;
      for (const m of ms) {
        const it = run.map[m.index].item, fi = pc.docFonts?.get(it.fontName);
        const chars = Array.from(replacement);
        if (!fi || !chars.every((ch) => ch === ' ' || fi.glyphs.has(ch))) continue;
        const w = chars.reduce((a, ch) => a + ((fi.glyphs.get(ch)?.width ?? 250) / 1000) * it.height, 0);
        growth += w - (sAt(run, m.index + m.len, pc.styles) - sAt(run, m.index, pc.styles));
      }
      if (growth <= REFLOW_TOL) continue;
      const para = paragraphOf(pc, lines, L, false);
      if (para.block.length > 1 && para.geo(L).s1 + growth > para.right + REFLOW_TOL) n++;
    }
  }
  return n;
}

// ---- lift: edit the document's own text in place ----------------------------------------------------------
/** A paragraph is lifted as one object (its lines `lineGap` apart) only if no original baseline is further than
 *  this (x size) from where the object will draw it. */
const LIFT_DRIFT = 0.05;
const SLANT = 'This text is shown at a slant (not horizontal or at a right angle as shown), so it is left as it is.';

/** Turn the line (or paragraph) of the document's own text under a point into an editable text object: the
 *  original is covered with a patch in the background colour and a text object in the document's font is put
 *  on top. One undo step. Resolves to the new text object's id, or null with `reason` when there is no
 *  editable text there. x, y: the page's visible display space (same space as Obj coordinates). */
export async function liftTextAt(pageId: string, x: number, y: number, whole: 'line' | 'paragraph' = 'line'): Promise<{ id: string | null; reason?: string }> {
  const rec = getState().doc.pages.find((p) => p.id === pageId);
  if (!rec) return { id: null, reason: 'That page is no longer in the document.' };
  const pc = await pageCtx(rec);
  const lines = visibleLines(pc);
  const L = lineAt(pc, lines, x, y);
  if (!L) return { id: null, reason: 'There is no text of the document here to edit.' };
  if (L.T === null) return { id: null, reason: SLANT };
  const T = L.T;
  const group = whole === 'paragraph' ? paragraphOf(pc, lines, L) : null;
  const added: Obj[] = [];
  let id: string | null = null;
  const one = group && group.lines.length > 1 ? liftParagraph(pc, group, T) : null;
  if (one) {
    added.push(...one.patches, one.obj);
    id = one.obj.id;
  } else {
    const texts: Obj[] = [];
    for (const l of group?.lines ?? [L]) {
      const mine: Obj[] = [];
      for (const q of l.parts) {
        const lay = layoutSpan(pc, q.run, q.a, q.b, [], '', T);
        added.push(lay.patch);
        mine.push(...lay.objs);
      }
      texts.push(...mine);
      if (l === L) {
        // several fonts or pieces on the line make several objects: the one under the point
        const dist = (b: Rect) => Math.hypot(Math.max(b.x - x, 0, x - b.x - b.w), Math.max(b.y - y, 0, y - b.y - b.h));
        id = mine.reduce<Obj | null>((a, ob) => (!a || dist(ob) < dist(a) ? ob : a), null)?.id ?? null;
      }
    }
    added.push(...texts);
  }
  if (!id) return { id: null, reason: 'There is no text of the document here to edit.' };
  // A second request for the same line may have finished while this one was waiting.
  const c = { x: L.box.x + L.box.w / 2, y: L.box.y + L.box.h / 2 };
  if (getState().doc.objs.some((ob) => ob.page === rec.id && ob.type === 'whiteout' && c.x >= ob.x && c.x <= ob.x + ob.w && c.y >= ob.y && c.y <= ob.y + ob.h)) {
    return { id: null, reason: 'This text has already been made editable.' };
  }
  checkpoint();
  setDoc((d) => ({ ...d, objs: [...d.objs, ...added] }));
  return { id };
}

/** A whole paragraph as ONE text object, lines joined with \n (a first-line indent becomes leading spaces), with
 *  a patch per line. Its lines are set the paragraph's leading apart (Obj.lineGap: the mean distance between its
 *  first and last baselines), with its first baseline on the original one. Null when the leading is not consistent
 *  (a baseline further than LIFT_DRIFT x size from where the object would draw it), or a line mixes fonts or sizes
 *  (a text object has one font). */
function liftParagraph(pc: PageCtx, para: Para, T: number): { patches: Obj[]; obj: Obj } | null {
  const P = para.lines, first = P[0], { geo } = para;
  if (P.some((l) => l.mixed)) return null;
  const rows = P.map((l) => l.run.text.slice(l.a, l.b));
  const probe = pickFont(pc, first.item, rows.join('\n'));
  const gap = (geo(first).p - geo(P[P.length - 1]).p) / (P.length - 1);
  if (!(gap > 0)) return null;
  for (let i = 1; i < P.length; i++) {
    if (Math.abs(geo(first).p - geo(P[i]).p - i * gap) > LIFT_DRIFT * probe.fs) return null;
  }
  const indent = geo(first).s0 - para.left;
  const space = advanceOf(probe, ' ');
  const n = indent > Math.max(1, 0.15 * first.size) && space > 0 ? Math.round(indent / space) : 0;
  const F = pickFont(pc, first.item, ' '.repeat(n) + rows.join('\n'));
  const obj = placeText(pc, T, F, toPdf(para.ref, para.left, geo(first).p), fgOf(pc, first.item), gap);
  return { patches: P.map((l) => patchOver(pc, l.box)), obj };
}

/** For tests: the line under a point and its paragraph, without changing the document. */
export async function lineInfoAt(pageId: string, x: number, y: number) {
  const rec = getState().doc.pages.find((p) => p.id === pageId);
  if (!rec) return null;
  const pc = await pageCtx(rec, false);
  const lines = visibleLines(pc);
  const L = lineAt(pc, lines, x, y);
  if (!L) return null;
  const text = (l: Line) => l.parts.map((q) => q.run.text.slice(q.a, q.b)).join(' ');
  const para = paragraphOf(pc, lines, L, false);
  return { text: text(L), T: L.T, box: L.box, paragraph: para.lines.map(text), block: para.block.map(text), lead: para.lead, left: para.left, right: para.right };
}
