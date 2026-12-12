// Reading a document with pdf.js for the viewer: loading (with a password when needed), page sizes, text for
// search, bookmarks, comments and links. Everything here belongs to one viewer instance: the caller owns the
// returned objects and nothing is kept at module level.
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import { ensureWorker, pdfjsAssetParams, type ResolvedAssets } from '@inkvero/core/assets';

export { pdfjs };
export type { PDFDocumentProxy, PDFPageProxy, PageViewport };

/** Asks for a password; resolves null when the user gives up. `wrong`: the previous one did not fit. */
export type AskPassword = (wrong: boolean) => Promise<string | null>;

export class PasswordCancelled extends Error {
  constructor(name: string) {
    super(`"${name}" is password-protected.`);
    this.name = 'PasswordCancelled';
  }
}

/** Open `bytes` (a copy is handed to pdf.js). Rejects with PasswordCancelled when the user cancels the password.
 *  With `webAssembly` false, pdf.js is told not to compile WebAssembly (its JavaScript decoders are used). */
export async function openDocument(bytes: Uint8Array, name: string, assets: ResolvedAssets, webAssembly: boolean, ask: AskPassword, signal: AbortSignal): Promise<PDFDocumentProxy> {
  ensureWorker(pdfjs.GlobalWorkerOptions, assets);
  const task = pdfjs.getDocument({ data: bytes.slice(), ...pdfjsAssetParams(assets), ...(webAssembly ? {} : { useWasm: false }) });
  let cancelled = false;
  task.onPassword = (update: (password: string) => void, reason: number) => {
    void ask(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then((pw) => {
      if (pw === null) { cancelled = true; void task.destroy(); } else update(pw);
    });
  };
  const stop = () => { void task.destroy(); };
  signal.addEventListener('abort', stop);
  try {
    return await task.promise;
  } catch (e) {
    if (cancelled) throw new PasswordCancelled(name);
    if (signal.aborted) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Could not read "${name}" as a PDF (${msg}).`);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** Size of each page at scale 1 as shown (its own /Rotate applied), in points. */
export async function pageSizes(pdf: PDFDocumentProxy): Promise<{ w: number; h: number }[]> {
  const out: { w: number; h: number }[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
    out.push({ w: vp.width, h: vp.height });
  }
  return out;
}

// ---- text and search ----------------------------------------------------------------------------------------
type TextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;
type AnyItem = TextContent['items'][number];
type TextItem = Extract<AnyItem, { str: string }>;
const isText = (it: AnyItem): it is TextItem => 'str' in it;

/** The page's text as one string, and where each text item starts in it. */
export interface PageText { text: string; items: TextItem[]; starts: number[] }

export function pageText(tc: TextContent): PageText {
  const items = tc.items.filter(isText);
  let text = '';
  const starts: number[] = [];
  for (const it of items) {
    starts.push(text.length);
    text += it.str;
    if (it.hasEOL) text += '\n';
  }
  return { text, items, starts };
}

/** A rectangle in the page's scale-1 display space (y down). */
export interface Box { x: number; y: number; w: number; h: number }

/** Folding for matching: case-insensitive, any run of white space matches any other. */
const fold = (s: string) => s.toLocaleLowerCase();

/** The matches of `query` in a page's text, each as one or more boxes (one per text item it touches). */
export function findInPage(t: PageText, query: string, vp: PageViewport): Box[][] {
  const q = fold(query.trim()).replace(/\s+/g, ' ');
  if (!q) return [];
  // the page text with white space collapsed, and for each folded character its index in `t.text`
  const map: number[] = [];
  let hay = '';
  for (let i = 0; i < t.text.length; i++) {
    const c = t.text[i];
    if (/\s/.test(c)) { if (hay.endsWith(' ')) continue; hay += ' '; map.push(i); continue; }
    const f = fold(c);
    for (let k = 0; k < f.length; k++) { hay += f[k]; map.push(i); }
  }
  const out: Box[][] = [];
  for (let at = hay.indexOf(q); at >= 0; at = hay.indexOf(q, at + q.length)) {
    out.push(boxesOf(t, map[at], map[at + q.length - 1] + 1, vp));
  }
  return out;
}

/** Boxes covering characters [from, to) of the page text. Positions inside an item are proportional to the
 *  character count (pdf.js gives the item's width, not each glyph's). */
function boxesOf(t: PageText, from: number, to: number, vp: PageViewport): Box[] {
  const boxes: Box[] = [];
  t.items.forEach((it, i) => {
    const s = t.starts[i], e = s + it.str.length;
    if (e <= from || s >= to || !it.str.length) return;
    const a = (Math.max(from, s) - s) / it.str.length, b = (Math.min(to, e) - s) / it.str.length;
    const [m0, m1, m2, m3, m4, m5] = it.transform;
    const size = Math.hypot(m2, m3) || it.height || 10;
    const ux = Math.hypot(m0, m1) || 1;
    const dx = m0 / ux, dy = m1 / ux; // the baseline direction
    const nx = -dy, ny = dx; // up from the baseline
    const w = it.width;
    const pts = [
      [m4 + dx * w * a - nx * size * 0.2, m5 + dy * w * a - ny * size * 0.2],
      [m4 + dx * w * b - nx * size * 0.2, m5 + dy * w * b - ny * size * 0.2],
      [m4 + dx * w * b + nx * size * 0.9, m5 + dy * w * b + ny * size * 0.9],
      [m4 + dx * w * a + nx * size * 0.9, m5 + dy * w * a + ny * size * 0.9],
    ].map(([x, y]) => vp.convertToViewportPoint(x, y) as number[]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    boxes.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y });
  });
  return boxes;
}

// ---- bookmarks ----------------------------------------------------------------------------------------------
export interface Bookmark {
  title: string;
  bold: boolean;
  italic: boolean;
  /** Target page (0-based) and vertical position in display space at scale 1, when the bookmark has one. */
  page: number | null;
  top: number | null;
  url: string | null;
  items: Bookmark[];
}

type Dest = string | unknown[] | null;

/** Page index (0-based) and top (scale-1 display space) of a destination, or null. */
export async function resolveDest(pdf: PDFDocumentProxy, dest: Dest): Promise<{ page: number; top: number | null } | null> {
  try {
    const arr = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(arr) || !arr.length) return null;
    const ref = arr[0];
    const page = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
    const kind = (arr[1] as { name?: string } | undefined)?.name;
    const y = kind === 'XYZ' ? arr[3] : kind === 'FitH' || kind === 'FitBH' ? arr[2] : kind === 'FitR' ? arr[5] : null;
    if (typeof y !== 'number') return { page, top: null };
    const vp = (await pdf.getPage(page + 1)).getViewport({ scale: 1 });
    const [, top] = vp.convertToViewportPoint(0, y) as number[];
    return { page, top: Math.max(0, top) };
  } catch {
    return null;
  }
}

interface RawOutline { title: string; bold?: boolean; italic?: boolean; dest: Dest; url: string | null; items: RawOutline[] }

export async function loadBookmarks(pdf: PDFDocumentProxy): Promise<Bookmark[]> {
  const raw = ((await pdf.getOutline()) ?? []) as unknown as RawOutline[];
  const walk = async (list: RawOutline[]): Promise<Bookmark[]> => Promise.all(list.map(async (o) => {
    const d = o.dest ? await resolveDest(pdf, o.dest) : null;
    return {
      title: o.title, bold: !!o.bold, italic: !!o.italic, page: d?.page ?? null, top: d?.top ?? null,
      url: o.url ?? null, items: await walk(o.items ?? []),
    };
  }));
  return walk(raw);
}

// ---- annotations: comments and links ------------------------------------------------------------------------
interface RawAnnot {
  id: string;
  subtype: string;
  rect: number[];
  contentsObj?: { str?: string };
  titleObj?: { str?: string };
  modificationDate?: string | null;
  inReplyTo?: string;
  replyType?: string;
  color?: Uint8ClampedArray | number[] | null;
  url?: string;
  unsafeUrl?: string;
  dest?: Dest;
  action?: string;
}

/** Annotation kinds the comments list shows, with their labels. */
const COMMENT_KINDS: Record<string, string> = {
  Text: 'Note', FreeText: 'Text box', Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Strikeout',
  Squiggly: 'Squiggly', Square: 'Rectangle', Circle: 'Ellipse', Line: 'Line', Ink: 'Drawing', Polygon: 'Polygon',
  PolyLine: 'Polyline', Stamp: 'Stamp', Caret: 'Insert', FileAttachment: 'Attachment', Sound: 'Sound',
};

export interface Comment {
  id: string;
  page: number;
  kind: string;
  label: string;
  author: string;
  text: string;
  date: string;
  color: string | null;
  box: Box;
  replies: Comment[];
}

const cssColor = (c: RawAnnot['color']) => (c && c.length >= 3 ? `rgb(${c[0]} ${c[1]} ${c[2]})` : null);

/** "D:20240131120000+01'00'" -> a short local date; '' when missing or unreadable. */
export function pdfDate(s: string | null | undefined): string {
  const d = s ? pdfjs.PDFDateString.toDateObject(s) : null;
  return d ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
}

const rectBox = (vp: PageViewport, r: number[]): Box => {
  const [ax, ay] = vp.convertToViewportPoint(r[0], r[1]) as number[];
  const [bx, by] = vp.convertToViewportPoint(r[2], r[3]) as number[];
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
};

/** The comments and mark-up of one page, replies under the comment they answer. */
export async function pageComments(page: PDFPageProxy): Promise<Comment[]> {
  const raw = (await page.getAnnotations({ intent: 'display' })) as RawAnnot[];
  const vp = page.getViewport({ scale: 1 });
  const byId = new Map<string, Comment>();
  const top: Comment[] = [];
  const all = raw.filter((a) => COMMENT_KINDS[a.subtype]).map((a) => {
    const c: Comment = {
      id: a.id, page: page.pageNumber - 1, kind: a.subtype, label: COMMENT_KINDS[a.subtype],
      author: a.titleObj?.str ?? '', text: a.contentsObj?.str ?? '', date: pdfDate(a.modificationDate),
      color: cssColor(a.color), box: rectBox(vp, a.rect), replies: [],
    };
    byId.set(a.id, c);
    return { a, c };
  });
  for (const { a, c } of all) {
    const parent = a.inReplyTo && a.replyType !== 'Group' ? byId.get(a.inReplyTo) : undefined;
    if (parent && parent !== c) parent.replies.push(c);
    else top.push(c);
  }
  return top;
}

export interface Link { box: Box; url: string | null; dest: Dest }

/** The page's link areas: a web address, or a place in the document. */
export async function pageLinks(page: PDFPageProxy): Promise<Link[]> {
  const raw = (await page.getAnnotations({ intent: 'display' })) as RawAnnot[];
  const vp = page.getViewport({ scale: 1 });
  return raw.filter((a) => a.subtype === 'Link' && (a.url || a.dest)).map((a) => ({
    box: rectBox(vp, a.rect), url: a.url ?? null, dest: a.dest ?? null,
  }));
}

/** Document title from the Info dictionary, if any. */
export async function documentTitle(pdf: PDFDocumentProxy): Promise<string | undefined> {
  const meta = await pdf.getMetadata().catch(() => null);
  const t = (meta?.info as { Title?: unknown } | undefined)?.Title;
  return typeof t === 'string' && t.trim() ? t.trim() : undefined;
}

/** The text content pdf.js's TextLayer and search use (as pdf.js's own viewer reads it). */
export const textContent = (page: PDFPageProxy): Promise<TextContent> =>
  page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
