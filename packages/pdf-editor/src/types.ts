export type ObjType =
  | 'text' | 'image' | 'link' | 'field' | 'freehand' | 'whiteout' | 'line' | 'arrow'
  | 'rect' | 'ellipse' | 'check' | 'note' | 'highlight' | 'underline' | 'strike'
  /** a pending redaction mark: a box whose content `applyRedactions` (actions.ts, redact.ts) removes; never exported as is */
  | 'redact'
  /** an insertion mark ("Insert here", PDF /Caret annotation) with a note text in `text` (caret.ts) */
  | 'caret';
/** `edittext`: click a line of the document's own text to turn it into an editable text object (replace.ts liftTextAt). */
export type Tool = ObjType | 'select' | 'crop' | 'deskew' | 'edittext';
/** Helvetica / Times / Courier: the standard PDF fonts (WinAnsi only); the Liberation faces ship with the app and
 *  are embedded in the export (fonts.ts). In a standard-font object, each run of letters outside WinAnsi is set in
 *  the matching Liberation face: `textRuns` (fonts.ts). */
export type FontName = 'Helvetica' | 'Times' | 'Courier' | 'Liberation Sans' | 'Liberation Serif' | 'Liberation Mono';
export type Glyph = 'check' | 'cross' | 'dot' | 'caret';
export type FieldKind = 'text' | 'multiline' | 'checkbox' | 'radio' | 'dropdown' | 'list';
/** A simple calculation of a text field (calc.ts): AFSimple_Calculate's SUM / PRD / AVG / MIN / MAX. */
export type CalcOp = 'sum' | 'product' | 'average' | 'min' | 'max';

export interface Rect { x: number; y: number; w: number; h: number }

/** One page of the working document. Points at a page of a loaded source PDF. */
export interface PageRec {
  id: string;
  src: number;      // index into `sources` (pdf.ts)
  index: number;    // 0-based page index inside that source
  rot: number;      // user-added rotation: 0 | 90 | 180 | 270 (clockwise), on top of the page's intrinsic /Rotate
  crop: Rect | null; // crop in FULL rotated (and straightened) display space (scale 1, y-down); null = whole page
  /** Straightening angle in degrees, clockwise as displayed, -45..45; absent or 0 = none. Rotates the page
   *  CONTENT about the centre of the full page (after `rot`, before `crop`); the page box does not change.
   *  Always read it through `skewOf` (pdf.ts). */
  skew?: number;
  /** With a skew: the page box grows to the bounding box of the turned page instead of clipping its corners
   *  (content centred; margins from `growOf`, pdf.ts). Ignored without a skew. Changed only by `skewPages`. */
  grow?: boolean;
}

/**
 * An object drawn on a page. All geometry is in the page's VISIBLE display space:
 * CSS-like, origin top-left of the (cropped, rotated) page, y down, 1 unit = 1 PDF point.
 * x/y/w/h is always the axis-aligned bounding box as displayed.
 */
export interface Obj extends Rect {
  id: string;
  page: string;     // PageRec.id
  type: ObjType;
  /** Content rotation (0|90|180|270, clockwise) for text / image / check. The content is laid out in a
   *  local box of size (lw,lh) = rot%180 ? (h,w) : (w,h), centred on the bbox centre, then rotated. */
  rot: number;
  /** line/arrow: [x1,y1,x2,y2]; freehand: [x0,y0,x1,y1,...]. Absolute display coords. bbox is derived. */
  pts?: number[];
  color: string;    // '#rrggbb' — stroke / text / glyph / highlight / note colour
  fill: string;     // '#rrggbb' or '' for none (rect, ellipse, whiteout)
  stroke: number;   // stroke width in points
  font: FontName; size: number; bold: boolean; italic: boolean; // text
  /** text only: draw with a font taken from a source PDF (used by find/replace so replaced text keeps its
   *  typeface). `key` is the pdf.js font name (see pdftext.ts scanFonts); `asc` is the baseline offset from the
   *  top of a line as a fraction of `size`. `font`/`bold`/`italic` set the letters the document font lacks, run by
   *  run (fonts.ts textRuns). */
  pf?: { src: number; key: string; asc: number; /** CSS family list when the PDF font is not embedded and a system font stands in */ css?: string };
  /** text only: distance between consecutive baselines, in points. Absent = TEXT_LINE * size. Read it through
   *  `lineStep` / `baselineAt` (below); the box top stays put and the first baseline moves by half the change. */
  lineGap?: number;
  text?: string;    // text content | note content | link target (URL, or a page number like "3")
  src?: string;     // image data URL (always image/png or image/jpeg)
  glyph?: Glyph;    // check
  kind?: FieldKind; name?: string; options?: string; // field (options: comma separated; radio: its option value)
  /** text field: its value is calculated from the fields named in `fields` (calc.ts); absent = typed in */
  calc?: { op: CalcOp; fields: string[] };
}

export type FormValue = string | boolean | string[];

export interface DocState {
  pages: PageRec[];
  objs: Obj[];      // array order = z-order (last on top)
  /** Values typed into form fields that already exist in a source PDF. Key: `${src}:${fieldName}`.
   *  text/choice -> string, checkbox -> boolean, radio group -> string (the selected button value),
   *  list box with multiple selection -> string[] (the selected export values; never mutated, only replaced). */
  forms: Record<string, FormValue>;
  /** The bookmarks, once the user has edited them (outline.ts); absent = the sources' own outlines, as loaded.
   *  When present it is what the Bookmarks panel shows and what the export writes as /Outlines. */
  outline?: OutlineNode[];
  /** Changes to the annotations a source PDF already contains (annots.ts). Key: `${src}:${pageIndex}:${id}`, id = the
   *  pdf.js annotation id (its object ref, "12R"). Absent = unchanged. A deleted one is not drawn and not exported. */
  annots?: Record<string, AnnotMark>;
  /** Page numbers / header / footer and watermark, drawn on every page of their range (decor.ts); absent = none. */
  decor?: Decor;
}

/** A change to a source annotation (DocState.annots). */
export interface AnnotMark {
  deleted?: true;
  /** the comment text as edited (/Contents); absent = as in the file */
  contents?: string;
  /** replies written in Inkvero (exported as /Text annotations with /IRT); they go when the annotation is deleted */
  replies?: AnnotReply[];
}
export interface AnnotReply { id: string; text: string; author: string; at: number /* ms since 1970: /M */ }

export interface Decor { hf?: HeaderFooter; wm?: Watermark }
/** Header and footer texts, which may hold the tokens {page} {pages} {date} {file}. */
export interface HeaderFooter {
  top: [string, string, string]; bottom: [string, string, string]; // left, centre, right
  font: FontName; size: number; color: string;
  margin: number;   // points from the page edge to the text
  range: string;    // '' = all pages, else the syntax of ranges.ts
  start: number;    // the number the first page of the range gets
  // optional, absent = off (documents and recovery copies from before them have none)
  bold?: boolean; italic?: boolean;
  mirror?: boolean;    // on even pages (by position in the document) the left and right texts swap
  skipFirst?: boolean; // the first page of the range shows nothing; it still counts for the numbering
}
export interface Watermark {
  text: string; font: FontName; size: number; color: string; opacity: number; // 0..1
  angle: number;    // degrees, counter-clockwise as shown (45 = rising)
  range: string;
  bold?: boolean; italic?: boolean;
  behind?: boolean; // under the page's own content instead of over it
  image?: WatermarkImage; // a picture instead of the text (`text`, `font`, `size`, `color` are then unused)
}
export interface WatermarkImage {
  src: string;          // image data URL (image/png or image/jpeg), as Obj.src
  w: number; h: number; // its size in pixels
  width: number;        // shown width, percent of the page width
}
/** The header & footer or watermark panel: which one is open and the values being tried (shown, not yet applied). */
export type DecorEdit = { which: 'hf'; draft: HeaderFooter } | { which: 'wm'; draft: Watermark };

/** A bookmark of the working document (DocState.outline). `page`: the PageRec id it goes to; null = a title only.
 *  An id that is no longer in `pages` (the page was deleted) shows greyed and is left out of the export. */
export interface OutlineNode {
  id: string; title: string; page: string | null;
  open?: boolean; bold?: boolean; italic?: boolean;
  /** /C: colour of the title, RGB 0..1 (absent = black) */
  color?: [number, number, number];
  /** a bookmark that opens this web address (URI action) rather than a page */
  url?: string;
  /** a source's own bookmark that opens something other than a page (web address, file, named or other action):
   *  where it sits in that source's outline (index path) and its title there. While that source is still in the
   *  document the export copies its /A (or /Dest) unchanged; otherwise `url`, else the title only. */
  orig?: { src: number; path: number[]; title: string };
  children: OutlineNode[];
}

export interface Hit extends Rect { page: string }

export interface UI {
  name: string;           // document file name ('' = no document open)
  tool: Tool;
  sel: string | null;     // selected Obj id (the primary one when several are selected)
  /** The whole selection when two or more objects are selected (includes `sel`; may span pages), else [].
   *  Read it through `selection()` and change it through `setSelection()` (store.ts); setting `sel` alone resets it. */
  sels: string[];
  editing: string | null; // Obj id being text-edited (text or note)
  cur: string | null;     // current PageRec id
  zoom: number;           // 1 = 100% (1 PDF point = 1 CSS px)
  defaults: Partial<Record<ObjType, Partial<Obj>>>; // remembered style per tool
  hits: Hit[]; hit: number; // search results (visible display space) and active index
  busy: string;           // non-empty = show a busy overlay with this message
  dirty: boolean;
  /** Deskew tool: angle being tried on a page, not yet applied (the document is untouched). */
  skewPreview: { page: string; angle: number; /** preview the grown page box (PageRec.grow) */ grow?: boolean } | null;
  /** The selected source annotation (DocState.annots key, annots.ts); cleared when an object is selected, the tool
   *  or the page set changes. */
  annot: string | null;
  /** The open header & footer / watermark panel and its draft (the document is untouched); null = closed. */
  decorEdit: DecorEdit | null;
}
export interface State { doc: DocState; ui: UI }

export const CSS_FONT: Record<FontName, string> = {
  Helvetica: 'Arial, Helvetica, sans-serif',
  Times: '"Times New Roman", Times, serif',
  Courier: '"Courier New", Courier, monospace',
  // web fonts registered by fonts.ts (its cssFamily reads the first name); the rest is for letters they lack
  'Liberation Sans': '"Inkvero Liberation Sans", Arial, Helvetica, sans-serif',
  'Liberation Serif': '"Inkvero Liberation Serif", "Times New Roman", Times, serif',
  'Liberation Mono': '"Inkvero Liberation Mono", "Courier New", Courier, monospace',
};
/** Text layout constants shared by the editor DOM and the PDF export. */
export const TEXT_LINE = 1.2;                 // line-height multiplier
export const TEXT_PAD = { x: 2, y: 1 };       // padding inside the text box
/** Baseline offset from the top of a line, as a fraction of font size (CSS line-height 1.2): half-leading
 *  plus ascent, (TEXT_LINE + (ascent + descent) / unitsPerEm) / 2 with the font's hhea ascent and (negative)
 *  descent, which browsers use for these fonts. Liberation has the vertical metrics of Arial / Times New Roman /
 *  Courier New. */
export const TEXT_ASC: Record<FontName, number> = {
  Helvetica: 0.9465, Times: 0.9375, Courier: 0.8665,
  'Liberation Sans': 0.9467, 'Liberation Serif': 0.9374, 'Liberation Mono': 0.8661, // (1854,-434) (1825,-443) (1705,-615) / 2048
};
/** Line spacing of a text object (Obj.lineGap): the CSS line-height in points, and the distance between baselines. */
export const lineStep = (o: Pick<Obj, 'size' | 'lineGap'>): number => o.lineGap ?? TEXT_LINE * o.size;
/** The baseline offset of a text object's own font, as a fraction of size: `pf.asc` for a document font, else
 *  TEXT_ASC of `font` (the face that sets the line box: per-letter fallback faces do not move the baseline). */
export const ascOf = (o: Pick<Obj, 'font' | 'pf'>): number => o.pf?.asc ?? TEXT_ASC[o.font] ?? TEXT_ASC.Helvetica;
/** Baseline of line `i` (0-based), from the top of the text object's local box, y down. With line-height L the
 *  browser puts the baseline (L - TEXT_LINE * size) / 2 below where it is at TEXT_LINE (half-leading changes
 *  with L, the ascent does not), so the box top stays where it is:
 *    baselineAt(o, i) = TEXT_PAD.y + (lineGap - TEXT_LINE * size) / 2 + asc * size + i * lineGap.
 *  Without `lineGap` this is exactly the expression used before lineGap existed (same floating point result).
 *  `asc` defaults to ascOf(o). */
export function baselineAt(o: Pick<Obj, 'font' | 'pf' | 'size' | 'lineGap'>, i: number, asc = ascOf(o)): number {
  return o.lineGap === undefined
    ? TEXT_PAD.y + i * o.size * TEXT_LINE + asc * o.size
    : TEXT_PAD.y + i * o.lineGap + (o.lineGap - TEXT_LINE * o.size) / 2 + asc * o.size;
}
/** First baseline of a text object from the top of its local box: baselineAt(o, 0). */
export const firstBaseline = (o: Pick<Obj, 'font' | 'pf' | 'size' | 'lineGap'>, asc = ascOf(o)): number => baselineAt(o, 0, asc);
export const NOTE_SIZE = 22;
