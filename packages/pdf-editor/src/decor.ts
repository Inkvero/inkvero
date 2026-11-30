// Page numbers, headers, footers and a watermark (DocState.decor): what is drawn on a page, and where. Pure; no
// DOM, no store. The editor (components/DecorLayer.tsx) and the export (decorExport.ts) both draw these items, so
// that what is shown is what is saved. Nothing is stored per page: the items follow the page's current position.
import { checkPageRanges } from './ranges';
import { TEXT_ASC, TEXT_LINE } from './types';
import type { Decor, DecorEdit, FontName, HeaderFooter, Watermark } from './types';

/** One line of text on a page. (x, y) is the anchor on the BASELINE in visible display space: `align` says which
 *  point of the line sits there. The line is rotated by `angle` degrees (counter-clockwise as shown) about it.
 *  With `image` it is a picture instead (`text` ''): `image.w` x `image.h` points, centred on (x, y) and rotated
 *  about that point. `behind`: under the page's own content. */
export interface DecorItem {
  text: string; x: number; y: number; align: 'left' | 'center' | 'right';
  font: FontName; size: number; color: string; opacity: number; angle: number;
  bold?: true; italic?: true; behind?: true;
  image?: { src: string; w: number; h: number };
}

/** Width of one line of text at size 1, in the faces it is set in (decorMeasure.ts). */
export type Measure = (text: string, style: { font: FontName; bold?: boolean; italic?: boolean }) => number;

/** What the tokens of a header / footer expand to, apart from the numbers. `name`: the document's file name.
 *  `measure`: needed to fit long header / footer texts to the page (`fitRow`); without it they are left as typed. */
export interface DecorContext { name: string; date: Date | string; measure?: Measure }

export const TOKENS = ['{page}', '{pages}', '{date}', '{file}'] as const;

export const newHeaderFooter = (): HeaderFooter =>
  ({ top: ['', '', ''], bottom: ['', '', ''], font: 'Helvetica', size: 10, color: '#222222', margin: 28, range: '', start: 1 });
export const newWatermark = (): Watermark =>
  ({ text: 'DRAFT', font: 'Helvetica', size: 96, color: '#808080', opacity: 0.25, angle: 45, range: '' });

/** Local calendar date as YYYY-MM-DD. */
export function localDate(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
export const today = () => localDate(new Date());

/** The 1-based numbers of the pages a stored range covers in a document of `total` pages; '' = all of them.
 *  Lenient about the end of the document (pages deleted since the range was typed): numbers past it are left out.
 *  Text that is no range at all covers nothing. */
export function rangePages(range: string, total: number): number[] {
  if (!range.trim()) return Array.from({ length: total }, (_, i) => i + 1);
  const largest = Math.max(total, ...(range.match(/\d+/g) ?? []).map(Number));
  const r = checkPageRanges(range, Math.min(largest, Math.max(total, 100_000)));
  return 'pages' in r ? r.pages.filter((n) => n <= total) : [];
}

/** What is wrong with a range typed in a panel (as Extract words it), or null. Empty means all pages. */
export function rangeError(range: string, total: number): string | null {
  if (!range.trim()) return null;
  const r = checkPageRanges(range, total);
  return 'error' in r ? r.error : null;
}

export function expandTokens(text: string, v: { page: number; pages: number; date: string; file: string }): string {
  // one pass: a file name that contains "{page}" stays as it is
  return text.replace(/\{(page|pages|date|file)\}/g, (_, k: keyof typeof v) => String(v[k]));
}

/** One line: line breaks and tabs become spaces, other control characters go. */
// eslint-disable-next-line no-control-regex
const oneLine = (t: string) => t.replace(/\r\n|[\r\n\t\p{Zl}\p{Zp}]/gu, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

const hasText = (hf: HeaderFooter) => [...hf.top, ...hf.bottom].some((t) => t.trim() !== '');
/** Whether a setting draws anything at all (one that does not is not kept in the document). */
export const drawsSomething = (v: HeaderFooter | Watermark): boolean => ('text' in v ? !!v.image || v.text.trim() !== '' : hasText(v));

const OPTIONAL = ['bold', 'italic', 'mirror', 'skipFirst', 'behind', 'image'] as const;
/** The setting without the optional keys that are off, so that switching one on and off again is no change. */
function tidy<T extends HeaderFooter | Watermark>(value: T): T {
  const off = OPTIONAL.filter((k) => k in value && !(value as unknown as Record<string, unknown>)[k]);
  if (!off.length) return value;
  const out = { ...value } as unknown as Record<string, unknown>;
  for (const k of off) delete out[k];
  return out as unknown as T;
}

/** Equality of two stored settings (plain JSON data; a key holding undefined counts as absent). Unlike comparing
 *  their JSON it does not copy a picture's data URL each time. */
export function sameSetting(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameSetting(x[k], y[k]));
}

/** `decor` with one of its two settings replaced (`undefined`, or one that draws nothing: removed). Undefined when
 *  neither is left, so that the document has no `decor` key. */
export function setDecorPart(decor: Decor | undefined, which: 'hf' | 'wm', value: HeaderFooter | Watermark | undefined): Decor | undefined {
  const next: Decor = { ...decor };
  delete next[which];
  if (value && drawsSomething(value)) Object.assign(next, { [which]: tidy(value) });
  return next.hf || next.wm ? next : undefined;
}

/** What the editor shows: the document's settings, with the one being edited in a panel replaced by its draft. */
export function withDraft(decor: Decor | undefined, edit: DecorEdit | null): Decor | undefined {
  return edit ? setDecorPart(decor, edit.which, edit.draft) : decor;
}

const ALIGN = ['left', 'center', 'right'] as const;

/** A watermark picture is stored at most this many pixels long. */
export const IMAGE_MAX = 1600;
/** `w` x `h` pixels scaled down (never up) so that neither side exceeds `max`, in whole pixels. */
export function fitPixels(w: number, h: number, max = IMAGE_MAX): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** A header / footer text is made smaller down to this share of its size before it is cut. */
export const MIN_SHRINK = 0.6;
const ELLIPSIS = '…';
/** No character of the shipped faces is wider than this many ems (the three-em dash). */
const WIDEST = 3;
const graphemes = (t: string) => (typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter().segment(t), (g) => g.segment) : Array.from(t));

interface Fitted { text: string; size: number }
/** `text` in at most `share` points: as it is, else smaller (down to MIN_SHRINK), else at that smallest size cut
 *  short with an ellipsis. Null when not even the ellipsis fits. `width`: at size 1. */
function fitText(text: string, size: number, share: number, width: (t: string) => number): (Fitted & { width: number }) | null {
  const room = share + 1e-6;
  const full = width(text) * size;
  if (full <= room) return { text, size, width: full };
  const least = size * MIN_SHRINK;
  const smaller = (size * share) / full;
  if (smaller >= least) return { text, size: smaller, width: share };
  if (full * MIN_SHRINK <= room) return { text, size: least, width: full * MIN_SHRINK };
  const chars = graphemes(text);
  const cut = (n: number) => chars.slice(0, n).join('').trimEnd() + ELLIPSIS;
  let lo = 0, hi = chars.length - 1; // the longest beginning that fits with the ellipsis
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (width(cut(mid)) * least <= room) lo = mid; else hi = mid - 1;
  }
  const out = cut(lo), w = width(out) * least;
  return w <= room ? { text: out, size: least, width: w } : null;
}

/** The three texts of a header or footer line (left, centre, right; '' = none) fitted into the `avail` points
 *  between the side margins so that they never overlap; null = nothing in that place. The centre text comes first
 *  and may take the whole width; left and right get what it leaves on each side, less `size` (one em) between two
 *  texts. Without a centre text, left and right share the width: each at least half, more when the other needs less. */
export function fitRow(texts: string[], size: number, avail: number, width: (t: string) => number): (Fitted | null)[] {
  const has = texts.map((t) => t.trim() !== '');
  const fit = (i: number, share: number) => (has[i] ? fitText(texts[i], size, share, width) : null);
  const strip = (f: (Fitted & { width: number }) | null): Fitted | null => f && { text: f.text, size: f.size };
  const gap = size;
  if (has[1]) {
    const centre = fit(1, avail);
    const side = (avail - (centre?.width ?? 0)) / 2 - gap;
    return [strip(fit(0, side)), strip(centre), strip(fit(2, side))];
  }
  if (!has[0] || !has[2]) return [strip(fit(0, avail)), null, strip(fit(2, avail))];
  const both = avail - gap, half = both / 2;
  const l = width(texts[0]) * size, r = width(texts[2]) * size;
  const left = l <= half ? l : r <= half ? both - r : half;
  const right = r <= half ? r : l <= half ? both - l : half;
  return [strip(fit(0, left)), null, strip(fit(2, right))];
}

/** `fitRow`, measuring only when the texts could be too wide at all (measuring may need a font to be loaded). */
function fittedRow(texts: string[], hf: HeaderFooter, avail: number, measure: Measure | undefined): (Fitted | null)[] {
  const asTyped = texts.map((t) => (t.trim() ? { text: t, size: hf.size } : null));
  // margins that leave no room for even an ellipsis: nothing sensible to fit to
  if (!measure || avail < hf.size) return asTyped;
  const bound = fitRow(texts, hf.size, avail, (t) => Array.from(t).length * WIDEST);
  if (bound.every((f, i) => f?.text === asTyped[i]?.text && f?.size === asTyped[i]?.size)) return asTyped;
  const style = { font: hf.font, bold: !!hf.bold, italic: !!hf.italic };
  return fitRow(texts, hf.size, avail, (t) => measure(t, style));
}

/** The items of page `pageNo` (1-based position in doc.pages) of `total`, on a page whose visible size is `size`.
 *  The watermark comes first (headers and footers are drawn over it).
 *  Header: the line box (height TEXT_LINE * size, baseline TEXT_ASC down it, as a text object's) starts `margin`
 *  below the top edge; footer: it ends `margin` above the bottom edge. Left / right text is `margin` in from the
 *  side. Texts too wide for the page are made smaller or cut (`fitRow`), on the same baseline. With `mirror` the
 *  left and right texts change places on even pages. Watermark: the middle of its line box (or of its picture) is
 *  the page centre, and it is rotated about that point. */
export function decorItems(
  decor: Decor | undefined, pageNo: number, total: number, size: { w: number; h: number }, ctx: DecorContext,
): DecorItem[] {
  const out: DecorItem[] = [];
  if (!decor) return out;
  const { w, h } = size;
  const wm = decor.wm;
  if (wm && rangePages(wm.range, total).includes(pageNo)) {
    const common = { opacity: Math.max(0, Math.min(1, wm.opacity)), angle: wm.angle, ...(wm.behind && { behind: true as const }) };
    const pic = wm.image;
    const text = oneLine(wm.text);
    if (pic) {
      if (pic.width > 0 && pic.w > 0 && pic.h > 0) {
        const iw = (w * pic.width) / 100;
        out.push({
          text: '', x: w / 2, y: h / 2, align: 'center', font: wm.font, size: 0, color: wm.color, ...common,
          image: { src: pic.src, w: iw, h: (iw * pic.h) / pic.w },
        });
      }
    } else if (wm.size > 0 && text.trim()) {
      // from the middle of the line box down to the baseline, turned with the text
      const d = ((TEXT_ASC[wm.font] ?? TEXT_ASC.Helvetica) - TEXT_LINE / 2) * wm.size;
      const a = (wm.angle * Math.PI) / 180;
      out.push({
        text, x: w / 2 + d * Math.sin(a), y: h / 2 + d * Math.cos(a), align: 'center',
        font: wm.font, size: wm.size, color: wm.color, ...common, ...faceFlags(wm),
      });
    }
  }
  const hf = decor.hf;
  if (hf && hf.size > 0) {
    const pages = rangePages(hf.range, total);
    const at = pages.indexOf(pageNo);
    if (at >= 0 && !(hf.skipFirst && at === 0)) {
      const values = {
        page: hf.start + at, pages: hf.start + pages.length - 1,
        date: typeof ctx.date === 'string' ? ctx.date : localDate(ctx.date),
        file: ctx.name.replace(/\.pdf$/i, ''),
      };
      const swap = !!hf.mirror && pageNo % 2 === 0;
      const asc = TEXT_ASC[hf.font] ?? TEXT_ASC.Helvetica;
      const rows = [
        { texts: hf.top, y: hf.margin + asc * hf.size },
        { texts: hf.bottom, y: h - hf.margin - (TEXT_LINE - asc) * hf.size },
      ];
      for (const row of rows) {
        const slots = swap ? [row.texts[2], row.texts[1], row.texts[0]] : row.texts;
        const texts = slots.map((t) => oneLine(expandTokens(t, values)));
        fittedRow(texts, hf, w - 2 * hf.margin, ctx.measure).forEach((f, i) => {
          if (!f) return;
          out.push({
            text: f.text, x: [hf.margin, w / 2, w - hf.margin][i], y: row.y, align: ALIGN[i],
            font: hf.font, size: f.size, color: hf.color, opacity: 1, angle: 0, ...faceFlags(hf),
          });
        });
      }
    }
  }
  return out;
}

const faceFlags = (v: { bold?: boolean; italic?: boolean }) =>
  ({ ...(v.bold && { bold: true as const }), ...(v.italic && { italic: true as const }) });
