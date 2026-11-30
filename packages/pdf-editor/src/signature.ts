// The reusable signature (components/SignatureDialog.tsx): the pure parts. Cropping and white removal on RGBA
// pixels, pen-stroke smoothing, choosing script faces, where a placed signature goes, and the list of saved
// signatures in localStorage (this browser only, never sent anywhere; broken or full storage fails soft).
// Nothing here touches the DOM, so all of it runs in Node: scripts/test-signature.mjs.
import type { Rect } from './types';

/** A signature as it is saved and placed: a cropped, transparent PNG data URL and its size in pixels. */
export interface Signature { src: string; w: number; h: number }
export interface SavedSignature extends Signature { id: string }

// ---- pixels -----------------------------------------------------------------
/** RGBA pixels, 4 bytes each, row by row (the shape of a canvas ImageData). */
export interface Bitmap { data: Uint8ClampedArray; width: number; height: number }

/** Alpha below this counts as empty when cropping (stray, practically invisible pixels). */
export const MIN_ALPHA = 8;

/** The smallest rectangle holding every visible pixel, widened by `pad` (within the image); null = all empty. */
export function alphaBounds({ data, width, height }: Bitmap, pad = 0, minAlpha = MIN_ALPHA): Rect | null {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width * 4 + 3; x < width; x++, i += 4) {
      if (data[i] < minAlpha) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** A copy of the pixels inside `r` (which must lie within the image). */
export function cropBitmap({ data, width }: Bitmap, r: Rect): Bitmap {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const from = ((r.y + y) * width + r.x) * 4;
    out.set(data.subarray(from, from + r.w * 4), y * r.w * 4);
  }
  return { data: out, width: r.w, height: r.h };
}

/** The image cut down to its visible pixels (plus `pad`); null when there are none. */
export function tightCrop(image: Bitmap, pad = 0): Bitmap | null {
  const r = alphaBounds(image, pad);
  return r && cropBitmap(image, r);
}

/** A pixel whose darkest channel reaches WHITE is paper; between FADE and WHITE it fades out (soft edges). */
export const WHITE = 232, FADE = 192;

/** Make near-white pixels transparent, in place. Coloured ink stays: one of its channels is dark. */
export function whiteToTransparent(data: Uint8ClampedArray, fade = FADE, white = WHITE): void {
  for (let i = 0; i < data.length; i += 4) {
    const low = Math.min(data[i], data[i + 1], data[i + 2]);
    if (low <= fade) continue;
    data[i + 3] = low >= white ? 0 : Math.round((data[i + 3] * (white - low)) / (white - fade));
  }
}

/** Lowest paper level paperWhite returns: anything darker is taken to be ink whatever the picture looks like. */
export const WHITE_MIN = 96;
/** The fade's lower end for a paper level `white`: the default gap (FADE..WHITE) scaled with it. */
export const fadeFor = (white: number) => Math.round((white * FADE) / WHITE);

/** The paper of a photo or scan of a signature, as a level of the darkest channel (what whiteToTransparent keys
 *  on): the brightest dominant tone, i.e. the highest peak of the level histogram at or above the median (paper
 *  is most of the picture), and from there down to where that hump fades out (1% of its peak), so shading and
 *  noise of the paper go too. White paper gives WHITE, the fixed default; greyish paper a lower level; never
 *  below WHITE_MIN. Transparent pixels are not counted; large pictures are sampled. */
export function paperWhite(data: Uint8ClampedArray): number {
  const hist = new Float64Array(256);
  let n = 0;
  const step = 4 * Math.max(1, Math.floor(data.length / 4 / 250_000));
  for (let i = 0; i + 3 < data.length; i += step) {
    if (data[i + 3] < 128) continue;
    hist[Math.min(data[i], data[i + 1], data[i + 2])]++;
    n++;
  }
  if (!n) return WHITE;
  let med = 0;
  for (let acc = hist[0]; acc * 2 < n && med < 255;) acc += hist[++med];
  const sm = (v: number) => { let t = 0; for (let k = Math.max(0, v - 2); k <= Math.min(255, v + 2); k++) t += hist[k]; return t; };
  let peak = med;
  for (let v = med; v <= 255; v++) if (sm(v) > sm(peak)) peak = v;
  const floor = sm(peak) * 0.01;
  let edge = peak;
  while (edge > 0 && sm(edge - 1) > floor) edge--;
  return Math.max(WHITE_MIN, Math.min(WHITE, edge));
}

/** whiteToTransparent keyed on the paper level `white` (paperWhite, or what the user set). */
export const removeBackground = (data: Uint8ClampedArray, white: number): void =>
  whiteToTransparent(data, fadeFor(white), white);

/** (w, h) scaled down, keeping the aspect ratio, to fit in (maxW, maxH); never scaled up; at least 1 x 1. */
export function fitWithin(w: number, h: number, maxW: number, maxH: number): { w: number; h: number } {
  const k = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

// ---- pen strokes ------------------------------------------------------------
/** A sampled pointer position; `p` is the pressure, 0..1 (0.5 = none known). */
export interface StrokePoint { x: number; y: number; p: number }
/** A piece of a stroke: a quadratic curve from (x0,y0) over (cx,cy) to (x1,y1), drawn `w` wide. */
export interface Segment { x0: number; y0: number; cx: number; cy: number; x1: number; y1: number; w: number }

/** The pressure to record: pens and pressure-sensing touch screens report one; anything else counts as medium. */
export const pressureOf = (type: string, pressure: number): number =>
  type !== 'mouse' && pressure > 0 && pressure < 1 ? pressure : 0.5;

/** Take the jitter out of a stroke: each inner point (and its pressure) moves toward its neighbours (weights
 *  1-2-1), `passes` times. The two end points stay where they are; the input is not modified. */
export function smoothStroke(points: readonly StrokePoint[], passes = 2): StrokePoint[] {
  let out = points.slice();
  for (let n = 0; n < passes; n++) {
    out = out.map((q, i, a) => {
      if (i === 0 || i === a.length - 1) return q;
      const l = a[i - 1], r = a[i + 1];
      return { x: (l.x + 2 * q.x + r.x) / 4, y: (l.y + 2 * q.y + r.y) / 4, p: (l.p + 2 * q.p + r.p) / 4 };
    });
  }
  return out;
}

/** Line width at pressure `p`: `base` at medium pressure, from half of it to one and a half times it. */
export const pressureWidth = (base: number, p: number): number => base * (0.5 + Math.min(1, Math.max(0, p)));

/** The curves that draw a stroke: through the midpoints between samples, bending toward each sample, so the line
 *  has no corners. It starts at the first point and ends at the last. A single point gives a dot (round caps). */
export function strokeSegments(points: readonly StrokePoint[], base: number): Segment[] {
  const n = points.length;
  if (!n) return [];
  const seg = (a: { x: number; y: number }, c: { x: number; y: number }, b: { x: number; y: number }, p: number): Segment =>
    ({ x0: a.x, y0: a.y, cx: c.x, cy: c.y, x1: b.x, y1: b.y, w: pressureWidth(base, p) });
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const first = points[0], last = points[n - 1];
  if (n < 3) return [seg(first, mid(first, last), last, (first.p + last.p) / 2)];
  const start = mid(first, points[1]);
  const out = [seg(first, mid(first, start), start, first.p)];
  for (let i = 1; i < n - 1; i++) out.push(seg(mid(points[i - 1], points[i]), points[i], mid(points[i], points[i + 1]), points[i].p));
  const end = mid(points[n - 2], last);
  out.push(seg(end, mid(end, last), last, last.p));
  return out;
}

// ---- script faces -----------------------------------------------------------
/** Handwriting faces that come with macOS, Windows (or Office) and Linux, most signature-like first. */
export const SCRIPT_FACES = [
  'Snell Roundhand', 'Segoe Script', 'Bradley Hand', 'Lucida Handwriting', 'Savoye LET', 'Apple Chancery',
  'Brush Script MT', 'Ink Free', 'Noteworthy', 'Z003', 'URW Chancery L', 'Dancing Script', 'Freestyle Script',
  'French Script MT', 'TeX Gyre Chorus', 'SignPainter',
] as const;

export interface Face { label: string; /** CSS font-family list, `cursive` last */ family: string }

/** Up to `max` of SCRIPT_FACES that this browser really has. `measure(font)` is the width of some fixed text set
 *  in the CSS font shorthand `font`: a missing face measures exactly like the generic family after it. Two names
 *  for one design (equal widths) are offered once. With fewer than three, the generic `cursive` is added. */
export function availableFaces(measure: (font: string) => number, max = 4): Face[] {
  const generics = ['monospace', 'serif'].map((g) => ({ g, w: measure(`72px ${g}`) }));
  const seen = new Set<string>();
  const out: Face[] = [];
  for (const name of SCRIPT_FACES) {
    if (out.length >= max) break;
    const widths = generics.map(({ g }) => measure(`72px "${name}", ${g}`));
    if (widths.every((w, i) => w === generics[i].w)) continue;
    const key = widths.join();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: name, family: `"${name}", cursive` });
  }
  if (out.length < 3) out.push({ label: 'Cursive', family: 'cursive' });
  return out;
}

// ---- placing ----------------------------------------------------------------
export const PLACED_WIDTH = 160, PLACED_MAX_HEIGHT = 120;

interface ClientBox { left: number; top: number; right: number; bottom: number }

/** The middle of the part of a page that shows in the viewer, in the page's display coordinates (`size`: the page
 *  at scale 1). The middle of the page when it is not showing or cannot be measured. */
export function visibleCentre(page: ClientBox | undefined, view: ClientBox | undefined, size: { w: number; h: number }) {
  const middle = { x: size.w / 2, y: size.h / 2 };
  if (!page || !view || page.right <= page.left || page.bottom <= page.top) return middle;
  const left = Math.max(page.left, view.left), right = Math.min(page.right, view.right);
  const top = Math.max(page.top, view.top), bottom = Math.min(page.bottom, view.bottom);
  if (right <= left || bottom <= top) return middle;
  return {
    x: (((left + right) / 2 - page.left) / (page.right - page.left)) * size.w,
    y: (((top + bottom) / 2 - page.top) / (page.bottom - page.top)) * size.h,
  };
}

/** The box a new signature gets: PLACED_WIDTH wide (less for a tall picture or a small page), the picture's aspect
 *  ratio, centred on `at` and moved as far as needed to lie on the page. */
export function signatureBox(page: { w: number; h: number }, image: { w: number; h: number }, at: { x: number; y: number }): Rect {
  const ratio = image.h / image.w;
  const w = Math.min(PLACED_WIDTH, page.w * 0.9, Math.min(PLACED_MAX_HEIGHT, page.h * 0.9) / ratio);
  const h = w * ratio;
  const on = (v: number, room: number) => Math.min(Math.max(0, v), Math.max(0, room));
  return { x: on(at.x - w / 2, page.w - w), y: on(at.y - h / 2, page.h - h), w, h };
}

// ---- saved signatures -------------------------------------------------------
export const SIGNATURE_KEY = 'inkvero-signatures';
export const SIGNATURE_CAP = 10;
export type SignatureStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** localStorage, or null where the browser blocks it (merely reading the property can throw). */
export function signatureStorage(): SignatureStorage | null {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    s.getItem(SIGNATURE_KEY);
    return s;
  } catch {
    return null;
  }
}

const isSaved = (v: unknown): v is SavedSignature => {
  const s = v as Partial<SavedSignature> | null;
  return !!s && typeof s.id === 'string' && typeof s.src === 'string' && s.src.startsWith('data:image/png;base64,')
    && Number.isFinite(s.w) && Number.isFinite(s.h) && s.w! > 0 && s.h! > 0;
};

/** The saved signatures, newest first. Unreadable storage or contents give what can be read, at worst nothing. */
export function loadSignatures(store = signatureStorage()): SavedSignature[] {
  try {
    const v: unknown = JSON.parse(store?.getItem(SIGNATURE_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter(isSaved).slice(0, SIGNATURE_CAP) : [];
  } catch {
    return [];
  }
}

/** `list` is what is stored afterwards. `error`: '' = done; otherwise nothing changed, because the storage is
 *  full ('full') or cannot be used ('blocked'). */
export interface StoreResult { list: SavedSignature[]; error: '' | 'full' | 'blocked' }

function writeSignatures(next: SavedSignature[], store: SignatureStorage | null): StoreResult {
  if (!store) return { list: [], error: 'blocked' };
  try {
    if (next.length) store.setItem(SIGNATURE_KEY, JSON.stringify(next));
    else store.removeItem(SIGNATURE_KEY);
    return { list: next, error: '' };
  } catch (e) {
    const full = /quota/i.test((e as Error | null)?.name ?? '');
    return { list: loadSignatures(store), error: full ? 'full' : 'blocked' };
  }
}

/** Put a signature first in the list. The same picture is kept once; beyond SIGNATURE_CAP the oldest go. */
export function saveSignature(sig: SavedSignature, store = signatureStorage()): StoreResult {
  const rest = loadSignatures(store).filter((s) => s.src !== sig.src && s.id !== sig.id);
  return writeSignatures([sig, ...rest].slice(0, SIGNATURE_CAP), store);
}

export function deleteSignature(id: string, store = signatureStorage()): StoreResult {
  return writeSignatures(loadSignatures(store).filter((s) => s.id !== id), store);
}
