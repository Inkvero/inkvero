// How wide a header / footer text will be, for fitting it to the page (decor.ts fitRow). The editor and the export
// both measure here, with the advance widths the export places glyphs by (standard fonts: their metrics tables;
// Liberation faces: the font file), so that a long text is made smaller and cut at the same place in both.
import { StandardFontEmbedder, StandardFonts } from 'pdf-lib';
import type { Font as FkFont } from '@pdf-lib/fontkit';
import { decorItems } from './decor';
import type { DecorContext, DecorItem, Measure } from './decor';
import { isStandard, knownFace, needsShaping, parsedFont, runFamily, runKerning, textRuns } from './fonts';
import type { EmbFont, StdFont, TextRun } from './fonts';
import type { Decor, FontName } from './types';

const STD: Record<StdFont, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  // regular, bold, italic, bold-italic
  Helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  Times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  Courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};
type Style = Parameters<Measure>[1];

const metrics = new Map<StandardFonts, StandardFontEmbedder>();
/** Glyph after glyph without kerning, as a text object is drawn. WinAnsi only (textRuns sees to that). */
function standardWidth(face: StdFont, style: Style, text: string) {
  const name = STD[face][(style.bold ? 1 : 0) + (style.italic ? 2 : 0)];
  let m = metrics.get(name);
  if (!m) {
    m = StandardFontEmbedder.for(name as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
    metrics.set(name, m);
  }
  let w = 0;
  for (const ch of text) w += m.widthOfTextAtSize(ch, 1);
  return w;
}

/** Liberation faces read so far, by `key`. */
const faces = new Map<string, FkFont>();
const key = (face: EmbFont, style: Style) => `${face}|${style.bold ? 1 : 0}|${style.italic ? 1 : 0}`;
let canvas: CanvasRenderingContext2D | null | undefined;
/** A line the export draws as a picture (letters no face has, or text that needs shaping): measured as it is drawn,
 *  on a canvas in the editor's faces. Without a canvas: one em per character. */
function pictureWidth(style: Style, runs: TextRun[]) {
  if (typeof document !== 'undefined') canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return runs.reduce((w, r) => w + Array.from(r.text).length, 0);
  let w = 0;
  for (const r of runs) {
    canvas.font = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}100px ${runFamily(style, r.face)}`;
    canvas.fontKerning = runKerning(style, r.face);
    w += canvas.measureText(r.text).width / 100;
  }
  return w;
}

/** A measure for one pass over the items. `missing`: the faces it needed and does not have yet (the widths given
 *  for those are estimates); `loadFaces` reads them, after which the pass is to be repeated. */
export function createMeasure(): { measure: Measure; missing: string[] } {
  const missing: string[] = [];
  const measure: Measure = (text, style) => {
    const runs = textRuns(style.font, text);
    let w = 0;
    for (const r of runs) {
      const face = knownFace(r.face as FontName); // no document font here, so every run has a face
      if (isStandard(face)) { w += standardWidth(face, style, r.text); continue; }
      const k = key(face, style), font = faces.get(k);
      if (!font) {
        if (!missing.includes(k)) missing.push(k);
        w += Array.from(r.text).length * 0.6;
        continue;
      }
      if (needsShaping(r.text)) return pictureWidth(style, runs);
      for (const ch of r.text) {
        const c = ch.codePointAt(0)!;
        if (!font.hasGlyphForCodePoint(c)) return pictureWidth(style, runs);
        w += font.glyphForCodePoint(c).advanceWidth / font.unitsPerEm;
      }
    }
    return w;
  };
  return { measure, missing };
}

/** Read the faces a measure reported missing. False when one could not be read. */
export async function loadFaces(keys: string[]): Promise<boolean> {
  try {
    await Promise.all(keys.map(async (k) => {
      const [face, bold, italic] = k.split('|');
      faces.set(k, await parsedFont(face as EmbFont, bold === '1', italic === '1'));
    }));
    return true;
  } catch (e) {
    console.warn('[decor] font for measuring:', e);
    return false;
  }
}

/** `decorItems` with the fonts it needs for measuring read first (the export). */
export async function fittedItems(
  decor: Decor | undefined, pageNo: number, total: number, size: { w: number; h: number }, ctx: DecorContext,
): Promise<DecorItem[]> {
  for (;;) {
    const m = createMeasure();
    const items = decorItems(decor, pageNo, total, size, { ...ctx, measure: m.measure });
    if (!m.missing.length || !(await loadFaces(m.missing))) return items;
  }
}
