// Draws the page numbers / header / footer / watermark items (decor.ts) onto an exported page. Each item goes
// through export.ts's drawing of a text or image object, so it gets the same fonts, subsets, raster fallback and
// image cache (a watermark picture is embedded once and used by every page); this file only works out where that
// object must sit, turns it (any angle), sets the watermark's opacity and puts it over or behind the content.
import { PDFArray, PDFName, PDFPage, popGraphicsState, pushGraphicsState, setGraphicsState } from 'pdf-lib';
import type { PDFDocument, PDFFont, PDFRef } from 'pdf-lib';
import type { DecorItem } from './decor';
import { isStandard, knownFace, runFamily, runKerning, textRuns } from './fonts';
import type { TextRun } from './fonts';
import { mul, rotAbout } from './geom';
import type { Mat } from './geom';
import { TEXT_ASC, TEXT_LINE, TEXT_PAD } from './types';
import type { FontName, Obj } from './types';

/** What export.ts lends: its fonts and its drawing of one object. */
export interface DecorDraw {
  /** The font that writes the runs of `face` in `o`; null when it cannot (the object then becomes a picture). */
  font(o: Obj, face: FontName, texts: string[]): Promise<PDFFont | null>;
  /** Draw a text or image object through the display-space -> user-space matrix `inv`, onto `page` (the page
   *  being exported, or a second handle on it that writes to a content stream of its own). */
  draw(o: Obj, inv: Mat, page: PDFPage): Promise<void>;
}

/** One opacity graphics state per output document and value. */
const states = new WeakMap<PDFDocument, Map<number, PDFRef>>();
function opacityState(page: PDFPage, opacity: number) {
  const mine = states.get(page.doc) ?? new Map<number, PDFRef>();
  states.set(page.doc, mine);
  let ref = mine.get(opacity);
  if (!ref) {
    ref = page.doc.context.register(page.doc.context.obj({ Type: 'ExtGState', ca: opacity, CA: opacity }));
    mine.set(opacity, ref);
  }
  return page.node.newExtGState('GS', ref);
}

/** The width of a line as export.ts will draw it, in points. Needed before drawing, for centre / right text. */
async function lineWidth(o: Obj, runs: TextRun[], h: DecorDraw): Promise<number> {
  const fonts = new Map<FontName, PDFFont | null>();
  for (const r of runs) {
    const face = r.face!; // no document font here, so every run has a face
    if (!fonts.has(face)) fonts.set(face, await h.font(o, face, runs.filter((v) => v.face === face).map((v) => v.text)));
  }
  if ([...fonts.values()].includes(null)) return pictureWidth(o, runs);
  return runs.reduce((w, r, i) => {
    const font = fonts.get(r.face!)!;
    // Text is shown glyph after glyph without kerning, but a standard font's widthOfTextAtSize counts kerning
    // pairs. A run starts where export.ts puts it (the former); the last one ends where its glyphs do.
    if (i < runs.length - 1 || !isStandard(r.face!)) return w + font.widthOfTextAtSize(r.text, o.size);
    return w + Array.from(r.text).reduce((s, ch) => s + font.widthOfTextAtSize(ch, o.size), 0);
  }, 0);
}
/** The same for a line that will be drawn as a picture (canvas, in the faces the editor shows). */
async function pictureWidth(o: Obj, runs: TextRun[]) {
  const g = document.createElement('canvas').getContext('2d');
  if (!g) throw new Error('no 2d canvas');
  let w = 0;
  for (const r of runs) {
    g.font = `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${o.size}px ${runFamily(o, r.face)}`;
    g.fontKerning = runKerning(o, r.face);
    if (!isStandard(r.face!)) await document.fonts?.load?.(g.font, r.text).catch(() => undefined);
    w += g.measureText(r.text).width;
  }
  return w;
}

/** The text object that puts `item`'s anchor where it belongs, before any rotation. */
function textObj(item: DecorItem, width: number): Obj {
  const asc = TEXT_ASC[knownFace(item.font)];
  const before = item.align === 'left' ? 0 : item.align === 'center' ? width / 2 : width;
  return {
    id: 'decor', page: '', type: 'text', rot: 0, color: item.color, fill: '', stroke: 0,
    font: item.font, size: item.size, bold: !!item.bold, italic: !!item.italic, text: item.text,
    x: item.x - before - TEXT_PAD.x, y: item.y - TEXT_PAD.y - asc * item.size,
    w: width + 2 * TEXT_PAD.x, h: TEXT_LINE * item.size + 2 * TEXT_PAD.y,
  };
}

/** The image object of a picture item (centred on its anchor), before any rotation. */
function imageObj(item: DecorItem, image: NonNullable<DecorItem['image']>): Obj {
  return {
    id: 'decor', page: '', type: 'image', rot: 0, color: item.color, fill: '', stroke: 0,
    font: item.font, size: 0, bold: false, italic: false, src: image.src,
    x: item.x - image.w / 2, y: item.y - image.h / 2, w: image.w, h: image.h,
  };
}

/** Give the page its own list of content streams: a file may share one array between pages, and what is appended
 *  to it (here on every page, each with its own number) would show on all of them. */
function ownContents(page: PDFPage) {
  const list = page.node.Contents();
  if (list instanceof PDFArray) page.node.set(PDFName.of('Contents'), page.doc.context.obj(list.asArray()));
}

async function drawItem(page: PDFPage, item: DecorItem, inv: Mat, h: DecorDraw): Promise<void> {
  try {
    const obj = item.image
      ? imageObj(item, item.image)
      : textObj(item, await lineWidth(textObj(item, 0), textRuns(item.font, item.text), h));
    // turned about the anchor first (in display space; rotAbout is clockwise), then mapped to the page
    const m = item.angle ? mul(rotAbout(-item.angle, item.x, item.y), inv) : inv;
    const see = item.opacity < 1 ? opacityState(page, item.opacity) : null;
    if (see) page.pushOperators(pushGraphicsState(), setGraphicsState(see));
    try { await h.draw(obj, m, page); } finally { if (see) page.pushOperators(popGraphicsState()); }
  } catch (e) {
    console.warn(`[export] header / footer / watermark "${item.image ? 'picture' : item.text}":`, e);
  }
}

/** Draw the items UNDER the page's own content: into new content streams, which are then moved to the front of the
 *  page's list (what the page paints afterwards covers them, an opaque background all of them). */
async function drawBehind(page: PDFPage, items: DecorItem[], inv: Mat, h: DecorDraw): Promise<void> {
  const { node, doc } = page;
  node.normalize(); // before counting: it wraps the existing content in q / Q
  const before = node.Contents() as PDFArray | undefined;
  const count = before?.size() ?? 0;
  // a second handle on the page: what is drawn through it starts a content stream of its own
  const back = PDFPage.of(node, page.ref, doc);
  back.pushOperators(pushGraphicsState());
  for (const item of items) await drawItem(back, item, inv, h);
  back.pushOperators(popGraphicsState());
  const all = (node.Contents() as PDFArray).asArray();
  node.set(PDFName.of('Contents'), doc.context.obj([...all.slice(count), ...all.slice(0, count)]));
}

/** Add the items to the page (normalized), over its content or, for those marked `behind`, under it. `inv`: the
 *  page's display-space -> user-space matrix, as for its objects. */
export async function drawDecor(page: PDFPage, items: DecorItem[], inv: Mat, h: DecorDraw): Promise<void> {
  ownContents(page);
  const behind = items.filter((i) => i.behind);
  if (behind.length) await drawBehind(page, behind, inv, h);
  for (const item of items) if (!item.behind) await drawItem(page, item, inv, h);
}
