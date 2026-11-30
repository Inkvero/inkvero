// The annotations a source PDF already contains (comments, highlights, shapes, stamps, links): listing them in
// visible display space, deleting them (DocState.annots), converting the common kinds into Inkvero's own objects,
// keeping pdf.js from drawing deleted ones, and leaving them out of the export. Form widgets are not handled here.
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import type { PDFObject, PDFPage } from 'pdf-lib';
import { apply, baseStyle, ptsBox, withPts } from './geom';
import type { Mat } from './geom';
import { getPage, makeViewport, pageMatrix, pdfjs, skewOf, skewTransform, sources, widgetRect } from './pdf';
import { checkpoint, getState, setDoc, setSelection, setUI, uid } from './store';
import type { AnnotMark, AnnotReply, FontName, Obj, ObjType, PageRec, Rect } from './types';
import { NOTE_SIZE } from './types';

/** DocState.annots: `${pageId}:${annotationId}` -> change. Marks belong to the working page (PageRec.id), so two
 *  pages showing the same source page each have their own. */
export type AnnotMarks = Record<string, AnnotMark>;

/** An annotation of a source page, placed on a page of the working document. */
export interface SrcAnnot {
  key: string;
  /** pdf.js annotation id: the object ref, "12R" (gen 0) or "12R3" */
  id: string;
  subtype: string;
  /** visible display space, placed as a form widget is (widgetRect) */
  box: Rect;
  contents: string;
  author: string;
  color: string;          // '#rrggbb', '' = none
  stroke: number;         // border width, points
  /** Highlight / Underline / StrikeOut: each quad's 4 corners in display space (8 numbers) */
  quads?: number[][];
  /** Ink: each path, display space [x0,y0,x1,y1,...] */
  ink?: number[][];
  /** Line: [x1,y1,x2,y2] display space, and the line ending names at start and end */
  line?: number[];
  ends?: [string, string];
  url?: string;
  /** Link to a page of the same source: that page's index; null = a destination that does not resolve */
  destPage?: number | null;
  /** FreeText */
  fontSize?: number; font?: FontName; textColor?: string;
  /** FreeText content rotation, clockwise as displayed (Obj.rot) */
  textRot?: number;
  popup?: string;
  /** /IRT: the id of the annotation this one replies to */
  replyTo?: string;
}

/** The pdf.js annotation data used here (the subset of getAnnotations() entries). */
interface RawAnnot {
  id: string; subtype: string; rect: number[]; annotationFlags?: number;
  color?: ArrayLike<number> | null; borderStyle?: { width?: number };
  contentsObj?: { str?: string }; titleObj?: { str?: string };
  quadPoints?: ArrayLike<number> | null; inkLists?: ArrayLike<number>[]; lineCoordinates?: number[]; lineEndings?: string[];
  url?: string; unsafeUrl?: string; dest?: unknown;
  defaultAppearanceData?: { fontSize?: number; fontName?: string; fontColor?: ArrayLike<number> };
  textContent?: string[]; rotation?: number; popupRef?: string | null; inReplyTo?: string;
  /** resolved here: the page index a Link's destination points at */
  destPage?: number | null;
}

const SKIP = new Set(['Widget', 'Popup']);
const HIDDEN_FLAGS = 2 | 32; // Hidden, NoView

export const annotKey = (page: string, id: string) => `${page}:${id}`;
/** The page id and annotation id of a key (null for a key of the old form, see parseLegacyKey). */
export function parseKey(key: string): { page: string; id: string } | null {
  if (LEGACY.test(key)) return null;
  const i = key.lastIndexOf(':');
  return i > 0 && i < key.length - 1 ? { page: key.slice(0, i), id: key.slice(i + 1) } : null;
}
// Before 2026-11-30 marks were keyed by source page, `${src}:${pageIndex}:${id}` (shared by every working page
// showing it). Recovery copies may still hold such keys: migrateAnnotKeys turns them into page keys.
const LEGACY = /^(\d+):(\d+):([^:]+)$/;
export function parseLegacyKey(key: string): { src: number; index: number; id: string } | null {
  const m = LEGACY.exec(key);
  return m ? { src: Number(m[1]), index: Number(m[2]), id: m[3] } : null;
}
const legacyKey = (src: number, index: number, id: string) => `${src}:${index}:${id}`;
/** pdf.js id of an object ref (Ref.toString). */
export const refId = (r: PDFRef) => (r.generationNumber ? `${r.objectNumber}R${r.generationNumber}` : `${r.objectNumber}R`);

const hex2 = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
/** pdf.js colour (0..255 RGB) -> '#rrggbb'; '' for none. */
export function rgbHex(c: ArrayLike<number> | null | undefined): string {
  if (!c || c.length < 3) return '';
  return '#' + hex2(c[0]) + hex2(c[1]) + hex2(c[2]);
}
/** PDF colour array (0..1: gray, RGB or CMYK) -> '#rrggbb'; '' for none. */
export function pdfColorHex(c: number[] | null | undefined): string {
  if (!c?.length) return '';
  if (c.length === 1) return rgbHex([c[0] * 255, c[0] * 255, c[0] * 255]);
  if (c.length === 4) { const k = 1 - c[3]; return rgbHex([(1 - c[0]) * k * 255, (1 - c[1]) * k * 255, (1 - c[2]) * k * 255]); }
  if (c.length === 3) return rgbHex(c.map((v) => v * 255));
  return '';
}

// ---- reading -------------------------------------------------------------------------------------------
const rawCache = new Map<string, Promise<RawAnnot[]>>();
/** Resolved lists, for the synchronous reply lookup of the hiding code. */
const rawDone = new Map<string, RawAnnot[]>();

async function destPageOf(pdf: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  try {
    const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(d) || !d.length) return null;
    const t = d[0];
    if (typeof t === 'number') return t;
    if (t && typeof t === 'object' && 'num' in t) return await pdf.getPageIndex(t as { num: number; gen: number });
  } catch { /* a destination that does not resolve */ }
  return null;
}

/** The pdf.js annotations of a source page, minus widgets and popups (cached per source page). */
function rawAnnots(src: number, index: number): Promise<RawAnnot[]> {
  const k = `${src}:${index}`;
  let p = rawCache.get(k);
  if (!p) {
    p = (async () => {
      const s = sources[src];
      const page = await s.pdf.getPage(index + 1);
      const all = (await page.getAnnotations()) as RawAnnot[];
      const list: RawAnnot[] = [];
      for (const a of all) {
        if (SKIP.has(a.subtype) || ((a.annotationFlags ?? 0) & HIDDEN_FLAGS)) continue;
        const r: RawAnnot = { ...a };
        if (a.subtype === 'Link' && !a.url && a.dest !== undefined && a.dest !== null) r.destPage = await destPageOf(s.pdf, a.dest);
        list.push(r);
      }
      rawDone.set(k, list);
      return list;
    })();
    p.catch(() => rawCache.delete(k));
    rawCache.set(k, p);
  }
  return p;
}

const FONTS: [RegExp, FontName][] = [[/^(Cour|Courier)/i, 'Courier'], [/^(TiRo|Times)/i, 'Times'], [/./, 'Helvetica']];
const fontOf = (name: string | undefined): FontName => FONTS.find(([re]) => re.test(name ?? ''))![1];

/** Place one annotation on a page: `vp` = makeViewport(page, rec, 1), `k` = skewTransform(rec, 1), `m` = pageMatrix(page, rec, 1),
 *  `pageRot` = the page's displayed rotation. Pure. */
export function placeAnnot(a: RawAnnot, rec: Pick<PageRec, 'id'>, vp: Parameters<typeof widgetRect>[0], k: Mat | null, m: Mat, pageRot: number): SrcAnnot {
  const pts = (l: ArrayLike<number>) => { const o: number[] = []; for (let i = 0; i + 1 < l.length; i += 2) o.push(...apply(m, l[i], l[i + 1])); return o; };
  const s: SrcAnnot = {
    key: annotKey(rec.id, a.id), id: a.id, subtype: a.subtype,
    box: widgetRect(vp, k, a.rect),
    contents: a.contentsObj?.str ?? '', author: a.titleObj?.str ?? '',
    color: rgbHex(a.color), stroke: a.borderStyle?.width ?? 1,
  };
  if (a.popupRef) s.popup = a.popupRef;
  if (a.inReplyTo) s.replyTo = a.inReplyTo;
  if (a.quadPoints && a.quadPoints.length >= 8) {
    s.quads = [];
    for (let i = 0; i + 8 <= a.quadPoints.length; i += 8) s.quads.push(pts(Array.from(a.quadPoints).slice(i, i + 8)));
  }
  if (a.inkLists) s.ink = a.inkLists.map((l) => pts(l));
  if (a.lineCoordinates?.length === 4) {
    s.line = pts(a.lineCoordinates);
    s.ends = [a.lineEndings?.[0] ?? 'None', a.lineEndings?.[1] ?? 'None'];
  }
  if (a.url || a.unsafeUrl) s.url = a.url || a.unsafeUrl;
  if (a.destPage !== undefined) s.destPage = a.destPage;
  if (a.subtype === 'FreeText') {
    const da = a.defaultAppearanceData;
    s.fontSize = da?.fontSize || 12;
    s.font = fontOf(da?.fontName);
    s.textColor = rgbHex(da?.fontColor) || '#000000';
    s.textRot = (((pageRot - (a.rotation ?? 0)) % 360) + 360) % 360;
    if (!s.contents && a.textContent?.length) s.contents = a.textContent.join('\n');
  }
  return s;
}

/** The selection frame of an annotation on page `rec`: `box` turned by `rot` degrees (clockwise) about its centre.
 *  On a deskewed page pdf.js draws the annotation turned with the content while `box` stays upright (placed as
 *  a form widget is), so the frame turns by the page's skew. */
export function annotFrame(a: Pick<SrcAnnot, 'box'>, rec: Pick<PageRec, 'skew'>): { box: Rect; rot: number } {
  return { box: a.box, rot: skewOf(rec as PageRec) };
}
/** The axis-aligned bounds of a turned frame. */
export function frameBounds(f: { box: Rect; rot: number }): Rect {
  const { x, y, w, h } = f.box;
  if (!f.rot) return { x, y, w, h };
  const t = (f.rot * Math.PI) / 180, c = Math.abs(Math.cos(t)), s = Math.abs(Math.sin(t));
  const W = w * c + h * s, H = w * s + h * c;
  return { x: x + w / 2 - W / 2, y: y + h / 2 - H / 2, w: W, h: H };
}

/** The editable annotations of a page (everything but form widgets and popups, and not hidden ones), in
 *  /Annots order (the last is on top), placed in the page's visible display space. Deleted ones are included:
 *  filter them with `isDeleted`. */
export async function pageAnnots(rec: PageRec): Promise<SrcAnnot[]> {
  const raw = await rawAnnots(rec.src, rec.index);
  if (!raw.length) return [];
  const page: PDFPageProxy = await getPage(rec);
  const vp = makeViewport(page, rec, 1), k = skewTransform(rec, 1), m = pageMatrix(page, rec, 1);
  const rot = (page.rotate + rec.rot) % 360;
  return raw.map((a) => placeAnnot(a, rec, vp, k, m, rot));
}

/** Deleted (directly, or as a reply to a deleted annotation: those go with it). */
export function isDeleted(marks: AnnotMarks | undefined, a: Pick<SrcAnnot, 'key'>): boolean {
  return !!marks?.[a.key]?.deleted;
}

/** The ids of the annotations of working page `page` that must not show: the deleted ones, and the replies to
 *  them (any depth). `list`: the page's annotations (for the replies). */
export function hiddenIds(marks: AnnotMarks | undefined, page: string, list: readonly Pick<RawAnnot, 'id' | 'inReplyTo'>[]): Set<string> {
  const out = new Set<string>();
  const pre = page + ':';
  for (const k of Object.keys(marks ?? {})) if (k.startsWith(pre) && marks![k].deleted) out.add(k.slice(pre.length));
  for (let grew = out.size > 0; grew;) {
    grew = false;
    for (const a of list) if (a.inReplyTo && out.has(a.inReplyTo) && !out.has(a.id)) { out.add(a.id); grew = true; }
  }
  return out;
}

/** A stable signature of what is deleted on working page `page` (for render effects' dependencies). */
export function annotSig(marks: AnnotMarks | undefined, page: string): string {
  if (!marks) return '';
  const pre = page + ':';
  return Object.keys(marks).filter((k) => k.startsWith(pre) && marks[k].deleted).sort().join(',');
}

/** The topmost annotation (not deleted) under a point of the page, or null. */
export function annotAt(list: readonly SrcAnnot[], marks: AnnotMarks | undefined, x: number, y: number, slop = 2): SrcAnnot | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const a = list[i], b = a.box;
    if (isDeleted(marks, a) || (a.replyTo && list.some((p) => p.id === a.replyTo && isDeleted(marks, p)))) continue;
    if (x >= b.x - slop && x <= b.x + b.w + slop && y >= b.y - slop && y <= b.y + b.h + slop) {
      // a reply is not drawn (it sits on its note's spot): the click means the comment it answers
      let top = a;
      for (let p = top.replyTo && list.find((q) => q.id === top.replyTo); p; p = p.replyTo ? list.find((q) => q.id === p!.replyTo) : undefined) top = p;
      return top;
    }
  }
  return null;
}

// ---- keeping pdf.js from drawing deleted annotations -------------------------------------------------------
// pdf.js (v6) skips an annotation when the annotation storage it renders with holds `{ noView: true }` under the
// annotation's id (Annotation.mustBeViewed in the worker). But it sends the storage to the worker only in
// AnnotationMode.ENABLE_STORAGE, which would also paint every form widget into the canvas (the editor shows live
// inputs over them: ENABLE_FORMS). So the document's private transport.getRenderingIntent is wrapped: while a
// render of working page P is being started (renderWith), it adds a storage map of `noView` entries for P's
// deleted annotations and a matching cache key, whatever the annotation mode.
// Per page, without a race: PDFPageProxy.render() and getOperatorList() call getRenderingIntent synchronously at
// their start, and everything after that (the intent state, the operator list asked from the worker, which
// renders with the storage sent along) hangs on the returned cacheKey. renderWith sets the hidden set, calls,
// and clears it in the same tick, so two working pages showing one source page get two operator lists.
// This depends on pdf.js internals (pdfjs-dist 6.5.438): checkHiding verifies them once per document; if they
// changed, deleted annotations are drawn again in the editor (the export does not depend on this) and the user
// is told once. scripts/test-annots.mjs fails when it breaks.

interface Intent { cacheKey: string; annotationStorageSerializable: { map: Map<string, unknown> | null; hash: string; transfer?: unknown } }
type Transport = { getRenderingIntent?: (...args: unknown[]) => Intent };

/** What is being hidden right now (only inside renderWith). */
let current: { t: Transport; ids: string[] } | null = null;
/** Transports wrapped, and whether hiding works for them. */
const wrapped = new WeakMap<object, boolean>();
const PROBE = '0R_inkvero_probe';

const transportOf = (src: number) => (sources[src]?.pdf as unknown as { _transport?: Transport } | undefined)?._transport;

/** Wrap a document's transport (once) and check that the wrapper does what it must. false: hiding does not work. */
function checkHiding(t: Transport | undefined, page: PDFPageProxy | null): boolean {
  if (!t) return false;
  const known = wrapped.get(t);
  if (known !== undefined) return known;
  let works = false;
  try {
    const orig = t.getRenderingIntent;
    // the page's render and getOperatorList must still ask the transport for the intent (by that name)
    const proto = page && (Object.getPrototypeOf(page) as Record<string, unknown>);
    const asks = (f: unknown) => typeof f === 'function' && f.toString().includes('getRenderingIntent');
    if (typeof orig === 'function' && (!proto || (asks(proto.render) && asks(proto.getOperatorList)))) {
      const call = orig.bind(t);
      t.getRenderingIntent = (...args: unknown[]) => {
        const r = call(...args);
        const c = current;
        if (!c || c.t !== t || !c.ids.length) return r;
        const map = new Map(r.annotationStorageSerializable.map ?? []);
        for (const id of c.ids) map.set(id, { ...(map.get(id) as object | undefined), noView: true, noPrint: true });
        const hash = `${r.annotationStorageSerializable.hash}+hide:${c.ids.join(',')}`;
        return { ...r, cacheKey: `${r.cacheKey}_${hash}`, annotationStorageSerializable: { ...r.annotationStorageSerializable, map, hash } };
      };
      const mode = pdfjs.AnnotationMode.ENABLE_FORMS;
      const plain = t.getRenderingIntent('display', mode);
      current = { t, ids: [PROBE] };
      let hid: Intent;
      try { hid = t.getRenderingIntent('display', mode); } finally { current = null; }
      const entry = hid.annotationStorageSerializable?.map?.get(PROBE) as { noView?: boolean } | undefined;
      works = typeof plain?.cacheKey === 'string' && typeof hid?.cacheKey === 'string' && hid.cacheKey !== plain.cacheKey
        && entry?.noView === true && t.getRenderingIntent('display', mode).cacheKey === plain.cacheKey;
      if (!works) t.getRenderingIntent = orig;
    }
  } catch (e) {
    console.error(e);
    works = false;
  }
  wrapped.set(t, works);
  if (!works) hidingBroken();
  return works;
}

let told = false;
function hidingBroken() {
  if (told) return;
  told = true;
  console.error(`Inkvero: pdf.js ${pdfjs.version ?? '(unknown version)'} no longer lets deleted annotations be hidden ` +
    '(the private PDFDocumentProxy._transport.getRenderingIntent changed; src/annots.ts). Deleted annotations are ' +
    'drawn again in the editor; saved files are not affected.');
  // (imported when needed: actions.ts imports this module)
  void import('./actions').then((m) => m.notify('Deleted comments and mark-up may still show on the pages here. They are left out of the saved file.')).catch(() => {});
}

/** Call before rendering a page (page canvas, thumbnail): reads the page's annotations, which the replies to
 *  deleted ones are found in. Cheap when nothing on that page is deleted. */
export async function prepareRender(rec: Pick<PageRec, 'id' | 'src' | 'index'>): Promise<void> {
  const marks = getState().doc.annots;
  const pre = rec.id + ':';
  if (!Object.keys(marks ?? {}).some((k) => k.startsWith(pre) && marks![k].deleted)) return;
  await rawAnnots(rec.src, rec.index).catch(() => []);
}

/** Start a render of working page `rec` (`start` calls page.render or page.getOperatorList and returns at once)
 *  with the page's deleted annotations (as the document stands now) left out. `page`: the page proxy rendered.
 *  Every render of a page with its annotations must go through this. */
export function renderWith<T>(rec: Pick<PageRec, 'id' | 'src' | 'index'>, page: PDFPageProxy | null, start: () => T): T {
  const ids = [...hiddenIds(getState().doc.annots, rec.id, rawDone.get(`${rec.src}:${rec.index}`) ?? [])].sort();
  if (!ids.length) return start();
  const t = transportOf(rec.src);
  if (!checkHiding(t, page)) return start();
  current = { t: t!, ids };
  try { return start(); } finally { current = null; }
}

// ---- conversion ------------------------------------------------------------------------------------------
const ARROWS = /Arrow$/;

/** The Inkvero object type an annotation can become, or null (delete only). `pageNum` resolves a Link's
 *  destination page to its 1-based page number in the working document (null: not in it). */
export function convertKind(a: SrcAnnot, pageNum?: (index: number) => number | null): ObjType | null {
  switch (a.subtype) {
    case 'Highlight': return a.quads?.length ? 'highlight' : null;
    case 'Underline': return a.quads?.length ? 'underline' : null;
    case 'StrikeOut': return a.quads?.length ? 'strike' : null;
    case 'Square': return 'rect';
    case 'Circle': return 'ellipse';
    case 'Line': return a.line ? (a.ends?.some((e) => ARROWS.test(e)) ? 'arrow' : 'line') : null;
    case 'Ink': return a.ink?.some((p) => p.length >= 2) ? 'freehand' : null;
    case 'FreeText': return 'text';
    case 'Text': return 'note';
    case 'Caret': return 'caret';
    case 'Link':
      if (a.url) return 'link';
      if (a.destPage !== undefined && a.destPage !== null && pageNum?.(a.destPage)) return 'link';
      return null;
    default: return null;
  }
}

/** What pdf.js does not report and a conversion needs, read from the file itself (convertExtras). */
export interface AnnotExtras { fill?: string; rect?: number[] }

const mk = (type: ObjType, page: string, box: Rect, extra: Partial<Obj> = {}): Obj =>
  ({ ...baseStyle(type), id: uid(), page, ...box, rot: 0, ...extra, type });

/** Inkvero objects for an annotation (none when it cannot be converted). Pure apart from fresh ids.
 *  `page`: the PageRec id; `pageNum`: see convertKind; `replies`: the annotations answering this one (a note
 *  takes their text along); `extras.rect` (the /Rect minus /RD, placed like `box`) and `extras.fill` (/IC). */
export function annotToObjs(a: SrcAnnot, page: string, opts: { pageNum?: (index: number) => number | null; replies?: readonly SrcAnnot[]; extras?: AnnotExtras & { box?: Rect } } = {}): Obj[] {
  const type = convertKind(a, opts.pageNum);
  if (!type) return [];
  const color = a.color;
  const stroke = Math.max(0, a.stroke);
  switch (type) {
    case 'highlight': case 'underline': case 'strike':
      return a.quads!.map((q) => mk(type, page, ptsBox(q), {
        color: color || baseStyle(type).color, ...(type === 'highlight' ? {} : { stroke: 1 }),
      }));
    case 'rect': case 'ellipse': {
      const box = opts.extras?.box ?? a.box;
      return [mk(type, page, box, { color: color || '#000000', stroke: color ? stroke : 0, fill: opts.extras?.fill ?? '' })];
    }
    case 'line': case 'arrow': {
      const l = a.line!;
      // an arrow head at the start only: the arrow runs the other way
      const rev = type === 'arrow' && !ARROWS.test(a.ends![1]);
      const pts = rev ? [l[2], l[3], l[0], l[1]] : [...l];
      return [withPts(mk(type, page, ptsBox(pts), { color: color || '#000000', stroke: stroke || 1 }), pts)];
    }
    case 'freehand':
      return a.ink!.filter((p) => p.length >= 2).map((p) =>
        withPts(mk('freehand', page, ptsBox(p), { color: color || '#000000', stroke: stroke || 1 }), p.length === 2 ? [...p, ...p] : p));
    case 'text':
      return [mk('text', page, a.box, {
        text: a.contents, size: a.fontSize ?? 12, font: a.font ?? 'Helvetica', color: a.textColor ?? '#000000', rot: a.textRot ?? 0,
      })];
    case 'note': case 'caret': {
      const cx = a.box.x + a.box.w / 2, cy = a.box.y + a.box.h / 2;
      const more = (opts.replies ?? []).map((r) => (r.author ? `${r.author}: ${r.contents}` : r.contents)).filter((t) => t.trim());
      const text = [a.contents, ...more].filter((t) => t).join('\n\n');
      if (type === 'caret') return [mk('caret', page, a.box, { text, color: color || baseStyle('caret').color })];
      return [mk('note', page, { x: cx - NOTE_SIZE / 2, y: cy - NOTE_SIZE / 2, w: NOTE_SIZE, h: NOTE_SIZE }, { text, color: color || baseStyle('note').color })];
    }
    case 'link': {
      const n = a.url ? null : opts.pageNum!(a.destPage!);
      return [mk('link', page, a.box, { text: a.url ?? String(n) })];
    }
    default: return [];
  }
}

const libCache = new Map<number, Promise<PDFDocument>>();
/** /IC (fill) and /RD (the drawn rectangle inside /Rect) of a Square or Circle, read with pdf-lib. */
async function readExtras(src: number, id: string): Promise<AnnotExtras> {
  let p = libCache.get(src);
  if (!p) { p = PDFDocument.load(sources[src].bytes, { updateMetadata: false }); libCache.set(src, p); p.catch(() => libCache.delete(src)); }
  const lib = await p;
  const m = /^(\d+)R(\d*)$/.exec(id);
  if (!m) return {};
  const d = lib.context.lookup(PDFRef.of(Number(m[1]), Number(m[2] || 0)));
  if (!(d instanceof PDFDict)) return {};
  const nums = (k: string) => {
    const v = d.lookup(PDFName.of(k));
    return v instanceof PDFArray ? v.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : NaN)) : null;
  };
  const out: AnnotExtras = {};
  const ic = nums('IC');
  if (ic && ic.every((v) => Number.isFinite(v))) out.fill = pdfColorHex(ic);
  const r = nums('Rect'), rd = nums('RD');
  if (r?.length === 4 && rd?.length === 4 && rd.every((v) => Number.isFinite(v) && v >= 0)) {
    const x0 = Math.min(r[0], r[2]), y0 = Math.min(r[1], r[3]), x1 = Math.max(r[0], r[2]), y1 = Math.max(r[1], r[3]);
    if (x1 - x0 > rd[0] + rd[2] && y1 - y0 > rd[1] + rd[3]) out.rect = [x0 + rd[0], y0 + rd[1], x1 - rd[2], y1 - rd[3]];
  }
  return out;
}

/** 1-based number of the first page of the working document showing page `index` of source `src`, or null. */
export function pageNumIn(pages: readonly PageRec[], src: number, index: number): number | null {
  const i = pages.findIndex((p) => p.src === src && p.index === index);
  return i < 0 ? null : i + 1;
}

// ---- actions ---------------------------------------------------------------------------------------------
/** What the user calls each kind of annotation (properties bar). */
const KIND: Record<string, string> = {
  Text: 'Comment', FreeText: 'Text box', Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Strikeout',
  Squiggly: 'Squiggly underline', Square: 'Rectangle', Circle: 'Ellipse', Line: 'Line', Ink: 'Drawing', Link: 'Link',
  Stamp: 'Stamp', FileAttachment: 'File attachment', Polygon: 'Polygon', PolyLine: 'Polyline', Caret: 'Caret',
  Sound: 'Sound', Redact: 'Redaction mark',
};
export const annotKindName = (subtype: string) => KIND[subtype] ?? subtype;

/** The PDF mark-up annotation types: links and the technical kinds are not comments (and take no replies). */
export const MARKUP = new Set([
  'Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly',
  'StrikeOut', 'Stamp', 'Caret', 'Ink', 'FileAttachment', 'Sound', 'Redact',
]);
/** Whether the comment (/Contents) of an annotation can be edited in place: anything but links and widgets, and
 *  not a FreeText, whose text is its appearance (that one is edited by "Make editable"). */
export const canEditText = (a: Pick<SrcAnnot, 'subtype'>) => !['Link', 'Widget', 'Popup', 'FreeText'].includes(a.subtype);
/** Whether replies can be added to an annotation. */
export const canReply = (a: Pick<SrcAnnot, 'subtype'>) => MARKUP.has(a.subtype);

/** The comment of an annotation as it stands (edited, or as in the file). */
export const annotText = (marks: AnnotMarks | undefined, a: Pick<SrcAnnot, 'key' | 'contents'>) => marks?.[a.key]?.contents ?? a.contents;

/** A mark with one change, or undefined when nothing is left in it. */
function tidy(m: AnnotMark): AnnotMark | undefined {
  const out: AnnotMark = {};
  if (m.deleted) out.deleted = true;
  if (m.contents !== undefined) out.contents = m.contents;
  if (m.replies?.length) out.replies = m.replies;
  return Object.keys(out).length ? out : undefined;
}
function withMark(marks: AnnotMarks | undefined, key: string, fn: (m: AnnotMark) => AnnotMark): AnnotMarks {
  const out = { ...marks };
  const m = tidy(fn(out[key] ?? {}));
  if (m) out[key] = m; else delete out[key];
  return out;
}

/** Set the comment of a source annotation (one undo step; none when the text does not change). `original` is the
 *  text in the file: going back to it drops the edit. */
export function setAnnotText(key: string, text: string, original: string): boolean {
  const marks = getState().doc.annots;
  if (text === (marks?.[key]?.contents ?? original)) return false;
  checkpoint();
  setDoc((d) => ({ ...d, annots: withMark(d.annots, key, (m) => ({ ...m, contents: text === original ? undefined : text })) }));
  return true;
}

// The name written as /T of the replies: asked once per browser.
const AUTHOR_KEY = 'inkvero-author';
function localStore(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}
/** The saved author name, or null when it was never asked. */
export function savedAuthor(): string | null {
  try { return localStore()?.getItem(AUTHOR_KEY) ?? null; } catch { return null; }
}
export const authorName = () => savedAuthor()?.trim() || 'Me';
export function saveAuthor(name: string) {
  try { localStore()?.setItem(AUTHOR_KEY, name.trim() || 'Me'); } catch { /* storage blocked or full: asked again next time */ }
}

/** Add a reply to a source annotation (one undo step). Returns its id, or null for an empty text. */
export function addReply(key: string, text: string, author = authorName()): string | null {
  if (!text.trim()) return null;
  const r: AnnotReply = { id: uid(), text, author, at: Date.now() };
  checkpoint();
  setDoc((d) => ({ ...d, annots: withMark(d.annots, key, (m) => ({ ...m, replies: [...(m.replies ?? []), r] })) }));
  return r.id;
}
/** Change the text of a reply (one undo step; none when unchanged). An empty text deletes it. */
export function editReply(key: string, id: string, text: string): boolean {
  const r = getState().doc.annots?.[key]?.replies?.find((x) => x.id === id);
  if (!r || r.text === text) return false;
  if (!text.trim()) { deleteReply(key, id); return true; }
  checkpoint();
  setDoc((d) => ({ ...d, annots: withMark(d.annots, key, (m) => ({ ...m, replies: m.replies?.map((x) => (x.id === id ? { ...x, text, at: Date.now() } : x)) })) }));
  return true;
}
/** Delete a reply (one undo step). */
export function deleteReply(key: string, id: string) {
  if (!getState().doc.annots?.[key]?.replies?.some((x) => x.id === id)) return;
  checkpoint();
  setDoc((d) => ({ ...d, annots: withMark(d.annots, key, (m) => ({ ...m, replies: m.replies?.filter((x) => x.id !== id) })) }));
}

/** The marks with `key` deleted: its edit and replies go, and so do the Inkvero replies to the source replies
 *  that go with it (those known from the pages read so far). `pages`: the document's pages. */
export function markDeleted(marks: AnnotMarks | undefined, key: string, pages: readonly PageRec[]): AnnotMarks {
  const out: AnnotMarks = { ...marks, [key]: { deleted: true } };
  const p = parseKey(key);
  const rec = p && pages.find((r) => r.id === p.page);
  if (!p || !rec) return out;
  const gone = hiddenIds(out, p.page, rawDone.get(`${rec.src}:${rec.index}`) ?? []);
  for (const id of gone) {
    const k = annotKey(p.page, id), m = out[k];
    if (k !== key && m && !m.deleted) { const t = tidy({ ...m, replies: undefined, contents: undefined }); if (t) out[k] = t; else delete out[k]; }
  }
  return out;
}

/** Delete the selected source annotation (Delete key). false when none is selected. */
export function deleteSelectedAnnot(): boolean {
  const k = getState().ui.annot;
  if (!k) return false;
  deleteAnnot(k);
  return true;
}

/** A click (select tool, not on an object) at (x,y) of page `rec`: select the topmost source annotation there, or
 *  drop the annotation selection. UI state only. */
export async function selectAnnotAt(rec: PageRec, x: number, y: number): Promise<SrcAnnot | null> {
  const list = await pageAnnots(rec).catch(() => []);
  const { doc, ui } = getState();
  if (ui.tool !== 'select' && ui.tool !== 'image') return null;
  const a = annotAt(list, doc.annots, x, y);
  if (a) setUI({ annot: a.key, sel: null, sels: [], editing: null, cur: rec.id });
  else if (ui.annot) setUI({ annot: null });
  return a;
}

/** Delete a source annotation (one undo step). */
export function deleteAnnot(key: string) {
  checkpoint();
  setDoc((d) => ({ ...d, annots: markDeleted(d.annots, key, d.pages) }));
  // (setDoc does not touch the UI) the selection goes with it
  setSelection([]);
}

/** Turn a source annotation shown on page `rec` into Inkvero objects and delete it (one undo step); the new
 *  objects are selected. Returns their ids ([] when the annotation cannot be converted). */
export async function convertAnnot(rec: PageRec, key: string): Promise<string[]> {
  const list = await pageAnnots(rec);
  const a = list.find((x) => x.key === key);
  if (!a) return [];
  const pages = getState().doc.pages;
  const pageNum = (i: number) => pageNumIn(pages, rec.src, i);
  let extras: AnnotExtras & { box?: Rect } = {};
  if (a.subtype === 'Square' || a.subtype === 'Circle') {
    extras = await readExtras(rec.src, a.id).catch(() => ({}));
    if (extras.rect) {
      const page = await getPage(rec);
      extras.box = widgetRect(makeViewport(page, rec, 1), skewTransform(rec, 1), extras.rect);
    }
  }
  const marks = getState().doc.annots;
  // the note takes the replies along: the file's (as edited) and Inkvero's
  const replies = [
    ...list.filter((r) => r.replyTo === a.id).map((r) => ({ ...r, contents: annotText(marks, r) })),
    ...(marks?.[key]?.replies ?? []).map((r) => ({ ...a, author: r.author, contents: r.text })),
  ];
  const objs = annotToObjs({ ...a, contents: annotText(marks, a) }, rec.id, { pageNum, replies, extras });
  if (!objs.length) return [];
  checkpoint();
  setDoc((d) => ({ ...d, objs: [...d.objs, ...objs], annots: markDeleted(d.annots, key, d.pages) }));
  setSelection(objs.map((o) => o.id));
  return objs.map((o) => o.id);
}

// ---- sources and pages -------------------------------------------------------------------------------
/** The marks after the pages of source `fromSrc` were moved to `toSrc` (a modified copy whose object numbers are
 *  the same: pdf-lib keeps them on save). Marks are keyed by working page, which keeps its id when its source
 *  changes: nothing moves, the input is returned. (Kept for the callers that repoint pages.) */
export function moveAnnotKeys(annots: AnnotMarks | undefined, _fromSrc: number, _toSrc: number): AnnotMarks | undefined {
  return annots;
}

/** Source indices in keys of the old form rewritten through `to` (autosave remapSources); page keys stay. */
export function remapAnnotKeys(annots: AnnotMarks | undefined, to: (i: number) => number): AnnotMarks | undefined {
  if (!annots || !Object.keys(annots).some((k) => LEGACY.test(k))) return annots;
  const out: AnnotMarks = {};
  for (const [k, v] of Object.entries(annots)) {
    const p = parseLegacyKey(k);
    out[p ? legacyKey(to(p.src), p.index, p.id) : k] = v;
  }
  return out;
}

/** Source indices that keys of the old form refer to (autosave usedSources). Page keys name no source. */
export function annotSources(annots: AnnotMarks | undefined): number[] {
  const s = new Set<number>();
  for (const k of Object.keys(annots ?? {})) { const p = parseLegacyKey(k); if (p) s.add(p.src); }
  return [...s];
}

/** Turn keys of the old form (`${src}:${index}:${id}`, recovery copies written before 2026-11-30) into page keys:
 *  every working page showing that source page gets the mark (that is what it meant then); a page key already
 *  there wins. A key no page shows is dropped. Returns the input when there is nothing to turn. */
export function migrateAnnotKeys(annots: AnnotMarks | undefined, pages: readonly Pick<PageRec, 'id' | 'src' | 'index'>[]): AnnotMarks | undefined {
  if (!annots || !Object.keys(annots).some((k) => LEGACY.test(k))) return annots;
  const out: AnnotMarks = {};
  for (const [k, v] of Object.entries(annots)) if (!LEGACY.test(k)) out[k] = v;
  for (const [k, v] of Object.entries(annots)) {
    const p = parseLegacyKey(k);
    if (!p) continue;
    for (const r of pages) {
      const nk = annotKey(r.id, p.id);
      if (r.src === p.src && r.index === p.index && !(nk in out)) out[nk] = v;
    }
  }
  return out;
}

/** The marks with working page `to` given a copy of the marks of page `from` (for a page that is a copy of
 *  another: it starts out looking like the original). Marks `to` had before are replaced. */
export function copyAnnotMarks(annots: AnnotMarks | undefined, from: string, to: string): AnnotMarks | undefined {
  if (!annots) return annots;
  const pf = from + ':', pt = to + ':';
  const out: AnnotMarks = {};
  for (const [k, v] of Object.entries(annots)) if (!k.startsWith(pt)) out[k] = v;
  for (const [k, v] of Object.entries(annots)) {
    if (k.startsWith(pf)) out[pt + k.slice(pf.length)] = { ...v, ...(v.replies && { replies: v.replies.map((r) => ({ ...r })) }) };
  }
  return out;
}

// ---- export ------------------------------------------------------------------------------------------
// Marks are applied per output page, after the pages are copied (a source page used twice gets two /Annots).
// Copies get new object numbers, so before copying every annotation of a source is tagged with its id in the
// source file (tagAnnots); copies carry the tag, applyAnnotMarks reads it, untagAnnots removes it before saving.
const TAG = PDFName.of('InkveroAnnotId');
const N = (k: string) => PDFName.of(k);

/** Whether any mark names one of these working pages. */
export function hasMarks(annots: AnnotMarks | undefined, pages: readonly Pick<PageRec, 'id'>[]): boolean {
  if (!annots) return false;
  const ids = new Set(pages.map((p) => p.id));
  return Object.keys(annots).some((k) => { const p = parseKey(k); return !!p && ids.has(p.page); });
}

/** Tag every annotation listed on a page of `lib` with its id in that file (before pages are copied). */
export function tagAnnots(lib: PDFDocument) {
  for (const p of lib.getPages()) {
    for (const a of p.node.Annots()?.asArray() ?? []) {
      if (!(a instanceof PDFRef)) continue;
      const d = lib.context.lookup(a);
      if (d instanceof PDFDict && !d.has(TAG)) d.set(TAG, PDFString.of(refId(a)));
    }
  }
}
/** Remove the tags of tagAnnots from every object of `lib`. */
export function untagAnnots(lib: PDFDocument) {
  for (const [, o] of lib.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.has(TAG)) o.delete(TAG);
}

/** Apply the marks to the output pages (`pages`: each output page of `lib` with its working page id): on every
 *  page, its deleted annotations go, with their /Popup and every annotation replying to them (/IRT, any depth)
 *  and those replies' popups; an edited one gets the new /Contents and /M = `now` and loses /RC (rich text that
 *  would contradict it); a reply becomes a /Text annotation with /IRT = its parent and the parent's /Rect and
 *  /C, added to that page. A page with an edit or a reply first gets its own copy of every annotation it shares
 *  with another output page (one copyPages call shares them between copies), with /Popup, /Parent and /IRT
 *  pointed at the copies. Each touched page gets a fresh /Annots array; annotations without a mark are not
 *  changed. An annotation is known by its tag (tagAnnots), else by its own object ref. */
export function applyAnnotMarks(lib: PDFDocument, pages: readonly { page: PDFPage; id: string }[], annots: AnnotMarks | undefined, now = new Date()) {
  if (!annots || !hasMarks(annots, pages)) return;
  const c = lib.context;
  const uses = new Map<PDFDict, number>();
  for (const { page } of pages) {
    for (const a of page.node.Annots()?.asArray() ?? []) { const d = c.lookup(a); if (d instanceof PDFDict) uses.set(d, (uses.get(d) ?? 0) + 1); }
  }
  const idOf = (o: PDFObject | undefined): string | null => {
    if (!(o instanceof PDFRef)) return null;
    const d = c.lookup(o), t = d instanceof PDFDict ? d.get(TAG) : undefined;
    return t instanceof PDFString ? t.asString() : refId(o);
  };
  for (const { page, id } of pages) {
    const pre = id + ':';
    const mine = Object.entries(annots).filter(([k]) => k.startsWith(pre)).map(([k, v]) => [k.slice(pre.length), v] as const);
    const node = page.node, arr = node.Annots();
    if (!mine.length || !arr) continue;
    let all = arr.asArray();
    // this page's own copies of shared annotations
    if (mine.some(([, v]) => !v.deleted && (v.contents !== undefined || v.replies?.length))) {
      const copies = new Map<PDFRef, PDFRef>();
      all = all.map((a) => {
        const d = c.lookup(a);
        if (!(a instanceof PDFRef) || !(d instanceof PDFDict) || d.get(N('Subtype')) === N('Widget') || (uses.get(d) ?? 0) < 2) return a;
        uses.set(d, uses.get(d)! - 1);
        const copy = d.clone(c);
        if (copy.get(N('P'))) copy.set(N('P'), page.ref);
        const ref = c.register(copy);
        copies.set(a, ref);
        return ref;
      });
      for (const ref of copies.values()) {
        const d = c.lookup(ref, PDFDict);
        for (const k of ['Popup', 'Parent', 'IRT']) {
          const v = d.get(N(k));
          if (v instanceof PDFRef && copies.has(v)) d.set(N(k), copies.get(v)!);
        }
      }
    }
    // deleted ones, with what goes with them
    const dicts = all.map((a) => c.lookup(a));
    const gone = new Set(mine.filter(([, v]) => v.deleted).map(([k]) => k));
    for (let grew = gone.size > 0; grew;) {
      grew = false;
      all.forEach((a, j) => {
        const d = dicts[j], aid = idOf(a);
        if (!(d instanceof PDFDict) || !aid || gone.has(aid)) return;
        const irt = idOf(d.get(N('IRT'))), parent = idOf(d.get(N('Parent')));
        const popupOf = d.get(N('Subtype')) === N('Popup') && parent && gone.has(parent);
        if ((irt && gone.has(irt)) || popupOf) { gone.add(aid); grew = true; }
      });
    }
    all.forEach((a, j) => { // the popups named by deleted annotations (also when the popup does not name its parent)
      const d = dicts[j], aid = idOf(a);
      if (d instanceof PDFDict && aid && gone.has(aid)) { const pp = idOf(d.get(N('Popup'))); if (pp) gone.add(pp); }
    });
    const keep = all.filter((a) => { const aid = idOf(a); return !aid || !gone.has(aid); });
    // edits and replies
    const added: PDFRef[] = [];
    for (const [aid, v] of mine) {
      if (v.deleted || (v.contents === undefined && !v.replies?.length)) continue;
      const ref = keep.find((a): a is PDFRef => a instanceof PDFRef && idOf(a) === aid);
      const d = ref && c.lookup(ref);
      if (!ref || !(d instanceof PDFDict)) continue; // gone with something deleted, or not in the file
      if (v.contents !== undefined) {
        d.set(N('Contents'), pdfText(v.contents));
        d.set(N('M'), PDFString.fromDate(now));
        d.delete(N('RC'));
      }
      added.push(...replyDicts(lib, ref, d, v.replies ?? [], now));
    }
    node.set(N('Annots'), c.obj([...keep, ...added]));
  }
}

const pdfText = (t: string) => (/^[\x20-\x7e]*$/.test(t) && !/[\\()]/.test(t) ? PDFString.of(t) : PDFHexString.fromText(t));

/** /Text annotations for Inkvero's replies to annotation `ref` (dict `d`), registered in `lib`. */
function replyDicts(lib: PDFDocument, ref: PDFRef, d: PDFDict, replies: readonly AnnotReply[], now: Date): PDFRef[] {
  const c = lib.context;
  const rect = d.get(N('Rect')), color = d.get(N('C'));
  const out: PDFRef[] = [];
  for (const r of replies) {
    if (!r.text.trim()) continue;
    const reply = c.obj({ Type: 'Annot', Subtype: 'Text', F: 4 | 8 | 16, Name: 'Comment', Open: false });
    if (rect) reply.set(N('Rect'), rect.clone(c));
    if (color) reply.set(N('C'), color.clone(c));
    reply.set(N('IRT'), ref);
    reply.set(N('Contents'), pdfText(r.text));
    reply.set(N('T'), pdfText(r.author || 'Me'));
    reply.set(N('M'), PDFString.fromDate(new Date(r.at || now.getTime())));
    out.push(c.register(reply));
  }
  return out;
}

// The two below work on marks of the old form (`${src}:${index}:${id}`) on a source document before its pages are
// copied, as the export did until 2026-11-30. The export no longer uses them (marks of the old form are turned
// into page marks when a recovery copy is read: migrateAnnotKeys); scripts/test-export.mjs still loads the
// committed export.ts, which imports them.

/** Remove the deleted annotations (marks of the old form) of source `src` from the pages of `lib`. */
export function dropDeletedAnnots(lib: PDFDocument, src: number, annots: AnnotMarks | undefined) {
  if (!annots) return;
  const pages = lib.getPages();
  const byPage = new Map<number, AnnotMarks>();
  for (const [k, v] of Object.entries(annots)) {
    const p = parseLegacyKey(k);
    if (!p || p.src !== src || !v.deleted) continue;
    const m = byPage.get(p.index) ?? {};
    m[`p:${p.id}`] = { deleted: true }; byPage.set(p.index, m);
  }
  for (const [i, m] of byPage) if (pages[i]) applyAnnotMarks(lib, [{ page: pages[i], id: 'p' }], m);
}

/** Write the comment edits and replies (marks of the old form) of source `src` into `lib`. */
export function writeAnnotEdits(lib: PDFDocument, src: number, annots: AnnotMarks | undefined, now = new Date()) {
  if (!annots) return;
  const pages = lib.getPages();
  const byPage = new Map<number, AnnotMarks>();
  for (const [k, v] of Object.entries(annots)) {
    const p = parseLegacyKey(k);
    if (!p || p.src !== src || v.deleted || (v.contents === undefined && !v.replies?.length)) continue;
    const m = byPage.get(p.index) ?? {};
    m[`p:${p.id}`] = v; byPage.set(p.index, m);
  }
  for (const [i, m] of byPage) if (pages[i]) applyAnnotMarks(lib, [{ page: pages[i], id: 'p' }], m, now);
}
