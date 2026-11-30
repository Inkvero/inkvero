// The app side of certificate signatures (engine: sign.ts).
//  - `signedBytes`: the document as Download would save it, then signed (the last step; nothing may touch the bytes
//    afterwards). The visible box is placed in display space (a page corner, or the selected picture's box) and
//    mapped to the page's user space here.
//  - `signaturesOf`: the signatures a source file already has, checked once against its bytes as opened.
//  - `untouchedOriginal`: for plain Download of a signed file that was not changed at all, its original bytes (so
//    the signature stays valid); null otherwise.
import { buildPdf } from './export';
import { apply, invert, type Mat } from './geom';
import { getPage, makeViewport, sources, viewSize } from './pdf';
import { checkSignatures, signPdf, type SignAppearance, type SigReport } from './sign';
import type { SignAnswer, SignCorner } from './signPrompt';
import { getState } from './store';
import type { PageRec } from './types';

/** Size of the box "Show on page" draws in a corner, and its distance from the page edges (points). */
export const CORNER_BOX = { w: 190, h: 46, margin: 24 };

function cornerBox(rec: PageRec, corner: SignCorner) {
  const { w: W, h: H } = viewSize(rec);
  const w = Math.min(CORNER_BOX.w, W - 8), h = Math.min(CORNER_BOX.h, H - 8);
  const m = Math.max(4, Math.min(CORNER_BOX.margin, (W - w) / 2, (H - h) / 2));
  return { x: corner[1] === 'l' ? m : W - m - w, y: corner[0] === 't' ? m : H - m - h, w, h };
}

const dataUrlBytes = (url: string) => {
  const b64 = url.slice(url.indexOf(',') + 1);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

/** The current document, built like Download (call ensureRedacted first) and signed. Throws SignError / Error. */
export async function signedBytes(a: SignAnswer): Promise<Uint8Array> {
  const doc = getState().doc;
  let appearance: SignAppearance | undefined;
  let omit: string[] | undefined;
  let box: { x: number; y: number; w: number; h: number } | null = null;
  let index = -1;
  let image: Uint8Array | undefined;
  if (a.place.kind === 'corner') {
    index = Math.min(Math.max(1, a.place.page), doc.pages.length) - 1;
    box = cornerBox(doc.pages[index], a.place.corner);
  } else if (a.place.kind === 'picture') {
    const id = a.place.id;
    const o = doc.objs.find((x) => x.id === id && x.type === 'image');
    if (!o?.src) throw new Error('The selected picture is no longer in the document.');
    index = doc.pages.findIndex((p) => p.id === o.page);
    if (index < 0) throw new Error('The selected picture is no longer in the document.');
    box = { x: o.x, y: o.y, w: o.w, h: o.h };
    image = dataUrlBytes(o.src);
    omit = [o.id]; // drawn as the signature's appearance, not also on the page
  }
  if (box && index >= 0) {
    const rec = doc.pages[index];
    const pj = await getPage(rec);
    // objects are exported through this same mapping (buildPdf), skew or not
    const inv = invert(makeViewport(pj, rec, 1).transform as Mat);
    const [x1, y1] = apply(inv, box.x, box.y);
    const [x2, y2] = apply(inv, box.x + box.w, box.y + box.h);
    appearance = { page: index, rect: [x1, y1, x2, y2], rotate: (pj.rotate + rec.rot) % 360, image };
  }
  const bytes = await buildPdf(omit && { omit });
  const r = await signPdf(bytes, a.p12, a.password, { reason: a.reason, location: a.location, appearance });
  return r.bytes;
}

// ---- signatures a source already has ------------------------------------------------------------------------
export interface SourceSignatures {
  /** Index into `sources`. */
  src: number;
  name: string;
  /** The file was encrypted: its bytes here are decrypted, so its signatures cannot be checked. */
  encrypted: boolean;
  sigs: SigReport[];
}
const cache = new Map<number, Promise<SourceSignatures>>();
const BYTE_RANGE = Array.from('/ByteRange', (c) => c.charCodeAt(0));
function hasByteRange(b: Uint8Array): boolean {
  for (let i = b.indexOf(0x2f); i >= 0; i = b.indexOf(0x2f, i + 1)) {
    let k = 1;
    while (k < BYTE_RANGE.length && b[i + k] === BYTE_RANGE[k]) k++;
    if (k === BYTE_RANGE.length) return true;
  }
  return false;
}

/** The signature fields with a value in source `src`, checked against its bytes (cached: sources never change). */
export function signaturesOf(src: number): Promise<SourceSignatures> {
  let p = cache.get(src);
  if (!p) {
    p = (async () => {
      const s = sources[src];
      const base = { src, name: s?.name ?? '', encrypted: !!s?.encrypted, sigs: [] as SigReport[] };
      if (!s) return base;
      // cheap test first: pdf.js's /SigFlags reading, or a /ByteRange anywhere in the raw bytes (a signature
      // dictionary is normally plain text); only then is the file parsed with pdf-lib
      const meta = await s.pdf.getMetadata().catch(() => null);
      const flagged = !!(meta?.info as { IsSignaturesPresent?: boolean } | undefined)?.IsSignaturesPresent;
      if (!flagged && !hasByteRange(s.bytes)) return base;
      let sigs: SigReport[] = [];
      try { sigs = await checkSignatures(s.bytes); } catch (e) { console.warn('[sign] reading signatures failed', e); }
      if (s.encrypted) {
        sigs = sigs.map((r) => ({ ...r, state: 'unknown', detail: 'The file was encrypted; its signatures cannot be checked here.' }));
      }
      return { ...base, sigs };
    })();
    cache.set(src, p);
  }
  return p;
}

/** The signatures of every source with a page in the document (in order of first page). */
export async function documentSignatures(pages: readonly PageRec[]): Promise<SourceSignatures[]> {
  const srcs = [...new Set(pages.map((p) => p.src))];
  return (await Promise.all(srcs.map(signaturesOf))).filter((s) => s.sigs.length);
}

/** The original bytes of the open file, when the document is exactly that file, unchanged, and the file is signed:
 *  saving those keeps the signature valid. Null otherwise (the normal export then removes stale signatures). */
export async function untouchedOriginal(): Promise<Uint8Array | null> {
  const { doc, ui } = getState();
  if (ui.dirty || !doc.pages.length) return null;
  // nothing but the pages: no objects, form values, bookmarks, annotation changes, decorations (whatever the
  // document state holds besides `pages` must be empty; a non-empty one goes through the normal export)
  const empty = (v: unknown) => v == null || (Array.isArray(v) ? !v.length : typeof v === 'object' && !Object.keys(v).length);
  if (!Object.entries(doc).every(([k, v]) => k === 'pages' || empty(v))) return null;
  const src = doc.pages[0].src, s = sources[src];
  if (!s || s.encrypted || doc.pages.length !== s.pages.length) return null;
  const same = doc.pages.every((p, i) => p.src === src && p.index === i && !p.rot && !p.crop && !p.skew);
  if (!same) return null;
  const { sigs } = await signaturesOf(src);
  return sigs.length ? s.bytes : null;
}
