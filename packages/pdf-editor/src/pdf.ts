// Loaded PDFs (pdf.js) and page geometry. The coordinate model is described in packages/core/SPEC.md.
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import { ensureWorker, pdfjsAssetParams } from '@inkvero/core/assets';
import { assets, hostConfig } from './host';
import { decryptPdf } from './crypt';
import { invert, mul, rotAbout } from './geom';
import type { Mat } from './geom';
import type { PageRec } from './types';

export { pdfjs };

export interface Source {
  name: string;
  bytes: Uint8Array;        // original file bytes (for pdf-lib at export time); DECRYPTED if the file was encrypted
  pdf: PDFDocumentProxy;    // pdf.js handle (rendering, text, annotations)
  /** Per page: size at scale 1 with the page's intrinsic rotation applied, and that rotation. */
  pages: { w: number; h: number; rotate: number }[];
  /** The file was encrypted: 'password' = it needed one to open, 'restrictions' = owner password only.
   *  `bytes` are plain either way, and a save is not encrypted unless the user asks. */
  encrypted?: 'password' | 'restrictions';
}
/** Append-only registry of loaded PDFs. PageRec.src indexes into it. Never undone. */
export const sources: Source[] = [];

/** A pdf.js loading task for these bytes, with the asset folders the host configured (host.ts; the bytes are
 *  copied), and without WebAssembly when the host switched it off. Also used to read a file that is not a source
 *  (redact.ts). */
export function pdfjsTask(bytes: Uint8Array) {
  const a = assets();
  ensureWorker(pdfjs.GlobalWorkerOptions, a);
  return pdfjs.getDocument({
    data: bytes.slice(), // pdf.js detaches the buffer it is given
    ...pdfjsAssetParams(a),
    fontExtraProperties: true, // exposes real font names, which find/replace uses to pick a matching typeface
    ...(hostConfig().webAssembly ? {} : { useWasm: false }),
  });
}

/** Load a PDF into the registry. Throws Error with a user-presentable message on failure.
 *  An encrypted file is decrypted first (crypt.ts): without `password` only the empty user password is tried,
 *  and a PasswordError (crypt.ts) means the caller should ask for one and call again. The password is not kept.
 *  `was`: the `encrypted` marker of the source this one is derived from (rewrite, OCR, recovery); the bytes given
 *  are plain then, so nothing is detected, and the marker is carried over. */
export async function addSource(bytes: Uint8Array, name: string, password?: string, was?: Source['encrypted']): Promise<number> {
  const plain = await decryptPdf(bytes, password, name);
  if (plain) bytes = plain.bytes;
  const task = pdfjsTask(bytes);
  // Only reached when decryptPdf could not read the file's structure (it decrypts everything it can parse).
  task.onPassword = () => { throw new Error(`"${name}" is password-protected, and its structure is too damaged to decrypt.`); };
  let pdf: PDFDocumentProxy;
  try { pdf = await task.promise; } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(/password/i.test(msg) ? msg : `Could not read "${name}" as a PDF (${msg}).`);
  }
  const meta = await pdf.getMetadata().catch(() => null);
  if (meta && (meta.info as Record<string, unknown>)?.EncryptFilterName) {
    throw new Error(`"${name}" is encrypted, and its structure is too damaged to decrypt.`);
  }
  const pages: Source['pages'] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const p = await pdf.getPage(i);
    const vp = p.getViewport({ scale: 1 });
    pages.push({ w: vp.width, h: vp.height, rotate: p.rotate });
  }
  sources.push({ name, bytes, pdf, pages, ...((plain?.kind ?? was) && { encrypted: plain?.kind ?? was }) });
  return sources.length - 1;
}

/** How the files behind these pages were encrypted: 'password' if any needed one, else 'restrictions' if any
 *  had an owner password only; undefined for plain files. (Saved copies are plain unless the user sets a password.) */
export function encryptionOf(pages: readonly { src: number }[]): Source['encrypted'] {
  let r: Source['encrypted'];
  for (const p of pages) {
    const e = sources[p.src]?.encrypted;
    if (e === 'password') return e;
    r ??= e;
  }
  return r;
}

/** Create a source consisting of `count` blank pages of the given size (points). */
export async function addBlankSource(w: number, h: number, count = 1): Promise<number> {
  const d = await PDFDocument.create();
  for (let i = 0; i < count; i++) d.addPage([w, h]);
  return addSource(await d.save(), 'blank.pdf');
}

export const getPage = (rec: PageRec): Promise<PDFPageProxy> => sources[rec.src].pdf.getPage(rec.index + 1);

/** Size of the source page as displayed (user rotation applied), before any growth (PageRec.grow), scale 1. */
export function baseSize(rec: PageRec) {
  const p = sources[rec.src].pages[rec.index];
  return rec.rot % 180 ? { w: p.h, h: p.w } : { w: p.w, h: p.h };
}
/** Margin added on the left/right (x) and top/bottom (y) of a grown straightened page (PageRec.grow): the full page
 *  becomes the bounding box of the turned source page, with the source page centred in it. 0 when not grown. */
export function growOf(rec: PageRec): { x: number; y: number } {
  const a = skewOf(rec);
  if (!rec.grow || !a) return { x: 0, y: 0 };
  const b = baseSize(rec), r = Math.abs(a) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return { x: Math.max(0, (b.w * c + b.h * s - b.w) / 2), y: Math.max(0, (b.w * s + b.h * c - b.h) / 2) };
}
/** Size of the whole page as displayed (user rotation and growth applied, crop ignored), scale 1. */
export function fullSize(rec: PageRec) {
  const b = baseSize(rec), g = growOf(rec);
  return { w: b.w + 2 * g.x, h: b.h + 2 * g.y };
}
/** Size of the visible page (crop applied), scale 1. This is the space Obj coordinates live in. */
export function viewSize(rec: PageRec) {
  return rec.crop ? { w: rec.crop.w, h: rec.crop.h } : fullSize(rec);
}
/** pdf.js viewport mapping PDF user space -> visible display space * scale (a grown page's margin included).
 *  NOTE: viewport.width/height stay the SOURCE page size; use viewSize(rec) * scale for canvas size. */
export function makeViewport(page: PDFPageProxy, rec: PageRec, scale: number): PageViewport {
  const g = growOf(rec);
  return page.getViewport({
    scale, rotation: (page.rotate + rec.rot) % 360,
    offsetX: (g.x - (rec.crop?.x ?? 0)) * scale, offsetY: (g.y - (rec.crop?.y ?? 0)) * scale,
  });
}

/** NOTE: makeViewport does NOT include PageRec.skew (pdf.js viewports only do multiples of 90). For a skewed
 *  page pass `skewTransform` to page.render and map points with `pageMatrix`. */
export const skewOf = (rec: PageRec): number => rec.skew || 0;

/** Extra transform for a skewed page, in visible display space x scale (apply it AFTER the viewport
 *  transform; this is what pdf.js's `page.render({ transform })` does). null when the page is not skewed.
 *  When rendering to a canvas with a device-pixel ratio, `scale` must be the full CSS-to-canvas scale. */
export function skewTransform(rec: PageRec, scale: number): Mat | null {
  const a = skewOf(rec);
  if (!a) return null;
  const f = fullSize(rec);
  return rotAbout(a, (f.w / 2 - (rec.crop?.x ?? 0)) * scale, (f.h / 2 - (rec.crop?.y ?? 0)) * scale);
}
/** PDF user space -> visible display space x scale, skew included. Use this, not viewport.transform, to map points. */
export function pageMatrix(page: PDFPageProxy, rec: PageRec, scale: number): Mat {
  const v = makeViewport(page, rec, scale).transform as unknown as Mat;
  const k = skewTransform(rec, scale);
  return k ? mul(v, k) : ([...v] as Mat);
}
/** User-space matrix that realises the skew in an exported page: wrap the page content in `q U cm ... Q`.
 *  Identity when the page is not skewed. Independent of crop and growth (the source page's centre is fixed). */
export function userSkew(page: PDFPageProxy, rec: PageRec): Mat {
  const v0 = page.getViewport({ scale: 1, rotation: (page.rotate + rec.rot) % 360 }).transform as unknown as Mat;
  const f = baseSize(rec);
  return mul(mul(v0, rotAbout(skewOf(rec), f.w / 2, f.h / 2)), invert(v0));
}

/** Map a PDF-space rectangle [x1,y1,x2,y2] to a normalised display-space Rect.
 *  (pdf.js v6 removed PageViewport.convertToViewportRectangle — use this instead.) */
export function toViewRect(vp: PageViewport, r: ArrayLike<number>) {
  const [ax, ay] = vp.convertToViewportPoint(r[0], r[1]) as number[];
  const [bx, by] = vp.convertToViewportPoint(r[2], r[3]) as number[];
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

/** Where the editor (and the export) puts a form widget: its PDF rect [x1,y1,x2,y2] in visible display space,
 *  kept upright on a deskewed page with its centre moved by the skew. `vp` = makeViewport(page, rec, 1),
 *  `k` = skewTransform(rec, 1). */
export function widgetRect(vp: PageViewport, k: Mat | null, r: ArrayLike<number>) {
  const b = toViewRect(vp, r);
  if (!k) return b;
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const x = k[0] * cx + k[2] * cy + k[4], y = k[1] * cx + k[3] * cy + k[5];
  return { x: x - b.w / 2, y: y - b.h / 2, w: b.w, h: b.h };
}
