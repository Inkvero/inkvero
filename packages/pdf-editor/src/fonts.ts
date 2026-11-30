// Fonts shipped with the editor (the package's fonts/ folder, see the README there): Liberation Sans / Serif / Mono, which
// cover Latin (with Latin Extended), Greek and Cyrillic and have the same metrics as Arial / Times New Roman /
// Courier New, the faces the editor shows for Helvetica / Times / Courier.
//
// The rule, shared by the editor (ObjView) and the export (export.ts) so that what you see is what is saved:
// a text object keeps its font, and each run of characters that font cannot write is set in a fallback face,
// `textRuns(font, line, doc)`. A standard font (Helvetica, Times, Courier) writes WinAnsi, the only encoding the
// 14 standard PDF fonts have; other letters go to the matching Liberation face. A document font (Obj.pf) writes
// the glyphs the document showed; other letters go to the object's `font`, by the same rule. The export embeds
// a Liberation face as a subset; a character it lacks as well (CJK, emoji), or text that needs shaping, makes
// the export draw that object as a picture (raster fallback).
import type { Font as FkFont } from '@pdf-lib/fontkit';
import { CSS_FONT } from './types';
import type { FontName } from './types';
import { assets } from './host';

export type StdFont = 'Helvetica' | 'Times' | 'Courier';
export type EmbFont = Exclude<FontName, StdFont>;

/** Font menu order: the standard fonts, then the embedded ones. */
export const FONT_NAMES: FontName[] = ['Helvetica', 'Times', 'Courier', 'Liberation Sans', 'Liberation Serif', 'Liberation Mono'];
const STANDARD: ReadonlySet<string> = new Set<StdFont>(['Helvetica', 'Times', 'Courier']);
export const isStandard = (f: FontName): f is StdFont => STANDARD.has(f);
/** The embedded face that stands in for a standard font when the text needs letters outside WinAnsi. */
export const COUNTERPART: Record<StdFont, EmbFont> = { Helvetica: 'Liberation Sans', Times: 'Liberation Serif', Courier: 'Liberation Mono' };
const FILE: Record<EmbFont, string> = { 'Liberation Sans': 'LiberationSans', 'Liberation Serif': 'LiberationSerif', 'Liberation Mono': 'LiberationMono' };

// WinAnsiEncoding: printable ASCII, Latin-1 from 0xA0, and these 27 characters at 0x80..0x9F.
const WIN_EXTRA = new Set(Array.from('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ', (c) => c.codePointAt(0)!));
const winAnsi = (c: number) => (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_EXTRA.has(c);
/** Every character can be written in a standard font (line breaks and tabs do not count: the layout handles them). */
export function isWinAnsi(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 10 && c !== 13 && c !== 9 && !winAnsi(c)) return false;
  }
  return true;
}

/** Text that needs shaping the export does not do (it places glyphs one after the other, left to right):
 *  right-to-left scripts and combining marks. Such an object is exported as a picture even when the face has
 *  the glyphs. */
export const needsShaping = (text: string) => /[\p{M}\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(text);

/** `font` if it is one of ours, else Helvetica (an unknown name counts as Helvetica). */
export const knownFace = (font: FontName): FontName => (CSS_FONT[font] ? font : 'Helvetica');
/** The fallback face of a text object whose text needs letters outside WinAnsi: the Liberation counterpart of a
 *  standard font, else the font itself. Used where one face must stand for the object (the subset tag in
 *  export.ts, the font menu's hint); the letters themselves are set by `textRuns`. */
export function textFace(font: FontName, text: string): FontName {
  const f = knownFace(font);
  return isStandard(f) && !isWinAnsi(text) ? COUNTERPART[f] : f;
}

/** A piece of one line of a text object set in one face. `face` null = the object's document font (Obj.pf). */
export interface TextRun { text: string; face: FontName | null }
/** Whether a document font (pdftext.ts FontInfo) can write `ch`: a glyph the document showed, or a space (drawn
 *  as a gap when the font has no space glyph). */
export const docCan = (info: { glyphs: Map<string, unknown> }, ch: string) => ch === ' ' || info.glyphs.has(ch);
const COMMON = /^\p{Script=Common}$/u;
/**
 * One line of a text object as runs of one face each (see the top of this file). `doc`: for an object with a
 * document font, whether that font can write a character (`docCan`); absent = no document font (or it could
 * not be loaded). Each character goes to the first face that can write it: the document font, then `font`
 * (a standard font: WinAnsi only), then the Liberation counterpart. Characters of no particular script (spaces,
 * digits, punctuation) lying between two characters of the same fallback face join that face, so "Привет, мир"
 * in Helvetica is one Liberation Sans run, not three. Returns [] for an empty line.
 */
export function textRuns(font: FontName, line: string, doc?: (ch: string) => boolean): TextRun[] {
  const f = knownFace(font);
  const chars = Array.from(line);
  const own = (ch: string): FontName => (isStandard(f) && !isWinAnsi(ch) ? COUNTERPART[f] : f);
  const primary: FontName | null = doc ? null : f;
  const faces = chars.map((ch) => (doc?.(ch) ? null : own(ch)));
  for (let i = 0; i < chars.length;) {
    if (faces[i] !== primary || !COMMON.test(chars[i])) { i++; continue; }
    let j = i;
    while (j < chars.length && faces[j] === primary && COMMON.test(chars[j])) j++;
    const before = i > 0 ? faces[i - 1] : primary, after = j < chars.length ? faces[j] : primary;
    // only WinAnsi ones: every fallback face writes those (a standard font nothing else, Liberation all of them)
    if (before !== primary && before === after && isWinAnsi(chars.slice(i, j).join(''))) {
      for (let k = i; k < j; k++) faces[k] = before;
    }
    i = j;
  }
  const runs: TextRun[] = [];
  chars.forEach((ch, i) => {
    const last = runs[runs.length - 1];
    if (last && last.face === faces[i]) last.text += ch; else runs.push({ text: ch, face: faces[i] });
  });
  return runs;
}

/** CSS font-family of a run as the editor shows it (and the raster fallback draws it): a document font's web
 *  font with the object's own font behind it (for a space it lacks), else the face's CSS_FONT list. */
export function runFamily(o: { font: FontName; pf?: { key: string; css?: string } }, face: FontName | null): string {
  return face === null && o.pf ? `${o.pf.css ?? `"${o.pf.key}"`}, ${CSS_FONT[knownFace(o.font)]}` : CSS_FONT[face ?? knownFace(o.font)];
}
/** The CSS unicode-range of everything a standard font cannot write (all of Unicode but WinAnsi). */
export function nonWinAnsiRange(): string {
  const hex = (c: number) => c.toString(16).toUpperCase();
  const out: string[] = [];
  let from = 0;
  const gap = (to: number) => { if (to > from) out.push(to - 1 > from ? `U+${hex(from)}-${hex(to - 1)}` : `U+${hex(from)}`); };
  const can = [...WIN_EXTRA];
  for (let c = 0x20; c <= 0xff; c++) if (winAnsi(c)) can.push(c);
  for (const c of can.sort((a, b) => a - b)) { gap(c); from = c + 1; }
  gap(0x110000);
  return out.join(', ');
}
/** CSS family name of a Liberation face restricted to the letters its standard font cannot write (registered below). */
export const fallbackFamily = (std: StdFont) => `Inkvero Fallback ${COUNTERPART[std]}`;
/** CSS font-family of a text box WHILE it is edited: one list for the whole text, which must send every letter to
 *  the face `textRuns` gives it when the box is not being edited. For a standard font that means the Liberation
 *  counterpart ahead of CSS_FONT for the letters outside WinAnsi only (CSS_FONT alone would show them in the
 *  system's Arial / Times / Courier). `inDoc`: the text is set in its document font first. */
export function editFamily(o: { font: FontName; pf?: { key: string; css?: string } }, inDoc: boolean): string {
  const f = knownFace(o.font);
  const list = isStandard(f) ? `"${fallbackFamily(f)}", ${CSS_FONT[f]}` : CSS_FONT[f];
  return inDoc && o.pf ? `${o.pf.css ?? `"${o.pf.key}"`}, ${list}` : list;
}
/** CSS font-kerning of a run: none for a Liberation face, whose glyphs the export places by their advance widths
 *  alone; the browser's default for a standard font; a document-font run follows the object's font. */
export const runKerning = (o: { font: FontName }, face: FontName | null): 'auto' | 'none' => (isStandard(face ?? knownFace(o.font)) ? 'auto' : 'none');

/** CSS family name under which the app registers an embedded face (the first family in its CSS_FONT list). */
export const cssFamily = (face: EmbFont) => /^"([^"]+)"/.exec(CSS_FONT[face])![1];
export const fontFile = (face: EmbFont, bold: boolean, italic: boolean) =>
  `${FILE[face]}-${bold ? (italic ? 'BoldItalic' : 'Bold') : italic ? 'Italic' : 'Regular'}.ttf`;

// ---- font bytes (export) ------------------------------------------------------------------------
const baseUrl = () => assets().fonts;
let loader = async (file: string): Promise<Uint8Array> => {
  const r = await fetch(baseUrl() + file);
  if (!r.ok) throw new Error(`font ${file}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
};
const bytesCache = new Map<string, Promise<Uint8Array>>();
const parsedCache = new Map<string, Promise<FkFont>>();
/** Tests (Node) read the files from disk instead of fetching them. */
export function setFontLoader(fn: (file: string) => Promise<Uint8Array>) { loader = fn; bytesCache.clear(); parsedCache.clear(); }

/** The font program of a face, fetched once per page load. */
export function fontBytes(face: EmbFont, bold: boolean, italic: boolean): Promise<Uint8Array> {
  const file = fontFile(face, bold, italic);
  let p = bytesCache.get(file);
  if (!p) {
    p = loader(file);
    p.catch(() => bytesCache.delete(file)); // try again next time
    bytesCache.set(file, p);
  }
  return p;
}
type Fontkit = typeof import('@pdf-lib/fontkit');
let fkMod: Promise<Fontkit> | undefined;
/** fontkit, loaded on first use (it is large and only an export with an embedded face needs it). */
export const getFontkit = () => (fkMod ??= import('@pdf-lib/fontkit').then((m) => (m as { default?: Fontkit }).default ?? m));
/** The face parsed by fontkit (glyph coverage, PostScript name), once per page load. */
export function parsedFont(face: EmbFont, bold: boolean, italic: boolean): Promise<FkFont> {
  const file = fontFile(face, bold, italic);
  let p = parsedCache.get(file);
  if (!p) {
    p = Promise.all([getFontkit(), fontBytes(face, bold, italic)]).then(([fk, b]) => fk.create(b));
    p.catch(() => parsedCache.delete(file));
    parsedCache.set(file, p);
  }
  return p;
}

// ---- editor: web fonts, and a signal when one finishes loading --------------------------------------
let epoch = 0;
const subs = new Set<() => void>();
/** Changes whenever a web font finishes loading: a text box measured before that must be measured again. */
export const fontsLoaded = {
  subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn); }; },
  get: () => epoch,
};
/** The FontFaces registered for the current font folder (host.ts), and that folder. */
let registered: { url: string; faces: FontFace[] } | null = null;
/** Register the shipped fonts with the page, from the font folder the host configured. Fetched only when some text
 *  uses a face. Called when the editor mounts and again when the folder changes; registering twice is a no-op. */
export function registerWebFonts() {
  if (typeof document === 'undefined' || !document.fonts || typeof FontFace === 'undefined') return;
  if (registered?.url === baseUrl()) return;
  if (registered) for (const f of registered.faces) document.fonts.delete(f);
  else document.fonts.addEventListener('loadingdone', () => { epoch++; for (const fn of subs) fn(); });
  const faces: FontFace[] = [];
  const add = (f: FontFace) => { faces.push(f); document.fonts.add(f); };
  // `block`: no flash of a stand-in font.
  for (const face of FONT_NAMES) {
    if (isStandard(face)) continue;
    for (const bold of [false, true]) for (const italic of [false, true]) {
      add(new FontFace(cssFamily(face), `url("${baseUrl()}${fontFile(face, bold, italic)}") format("truetype")`,
        { weight: bold ? '700' : '400', style: italic ? 'italic' : 'normal', display: 'block' }));
    }
  }
  // The same Liberation files again, for the letters outside WinAnsi of a box being edited (editFamily). No
  // kerning, as for the other Liberation runs (browsers without that descriptor ignore it).
  const unicodeRange = nonWinAnsiRange();
  for (const std of Object.keys(COUNTERPART) as StdFont[]) {
    for (const bold of [false, true]) for (const italic of [false, true]) {
      add(new FontFace(fallbackFamily(std), `url("${baseUrl()}${fontFile(COUNTERPART[std], bold, italic)}") format("truetype")`,
        { weight: bold ? '700' : '400', style: italic ? 'italic' : 'normal', display: 'block', unicodeRange, featureSettings: '"kern" 0' }));
    }
  }
  registered = { url: baseUrl(), faces };
}
