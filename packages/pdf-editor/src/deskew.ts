// Deskew detection: how far is a page's content tilted as displayed?
// estimateSkew is pure (no DOM) and is tested in Node by scripts/test-deskew.mjs; detectPageSkew is the thin
// browser wrapper that renders the page and falls back to the text layer.
import { getPage, makeViewport, pageMatrix, skewTransform, viewSize } from './pdf';
import { renderWith } from './annots';
import type { PageRec } from './types';

export interface SkewEstimate {
  /** Tilt of the content as displayed, degrees, clockwise on screen (y down), to 0.05. 0 when !ok.
   *  Straighten with `skew = skewOf(rec) - angle`. Snapped to 0 when |angle| < 0.1 (already straight). */
  angle: number;
  /** Image estimate: peak score / median coarse score (needs >= MIN_CONFIDENCE). Text fallback: share of the
   *  text width whose angle is within 1 degree of the reported one (0..1). */
  confidence: number;
  /** true also for a confident "already straight" (angle 0). */
  ok: boolean;
  reason?: 'blank' | 'dense' | 'flat' | 'edge';
}

// Thresholds, tuned on scripts/make-skewed.mjs fixtures (see the report in test-deskew.mjs output).
const MARGIN = 0.04;         // ignore this fraction of the image on every side (scanner edges, punch holes)
const MIN_CONTRAST = 40;     // Otsu class means closer than this (0..255) = nothing but paper noise
const MIN_POINTS = 2000;     // fewer feature points = blank
const MIN_DARK = 0.005;      // under 0.5% dark = blank
const MAX_DARK = 0.4;        // over 40% dark = photo / dense artwork
const MIN_CONFIDENCE = 1.5;  // peak / median coarse score
const EDGE = 0.25;           // best angle this close to the search limit = the real tilt may lie beyond it
const STRAIGHT = 0.1;        // |angle| below this reports 0

const notOk = (reason: SkewEstimate['reason'], confidence = 0): SkewEstimate => ({ angle: 0, confidence, ok: false, reason });

/** Otsu threshold over a 256-bin histogram: returns [threshold, dark class mean, light class mean]. */
function otsu(hist: Float64Array, total: number): [number, number, number] {
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let w0 = 0, sum0 = 0, best = -1, t = 0, m0 = 0, m1 = 0;
  for (let i = 0; i < 255; i++) {
    w0 += hist[i]; sum0 += i * hist[i];
    const w1 = total - w0;
    if (!w0 || !w1) continue;
    const a = sum0 / w0, b = (sumAll - sum0) / w1, v = w0 * w1 * (a - b) * (a - b);
    if (v > best) { best = v; t = i; m0 = a; m1 = b; }
  }
  return [t, m0, m1];
}

/**
 * Projection-profile skew estimate. Pure, no DOM. `gray` = 1 byte per pixel, row-major, 0 = black.
 * Feature points are dark pixels with a light pixel below (the bottom edges of glyphs, i.e. baselines); for each
 * candidate angle a they are projected onto the axis perpendicular to a line tilted a clockwise
 * (y*cos a - x*sin a) and the histogram's sum of squares is the score: it peaks when text lines fall into bins.
 */
type Opts = { range?: number; coarse?: number; fine?: number };
/** Pure: no DOM. gray = 1 byte per pixel, row-major, 0 = black. Looks for text lines running across the image
 *  first; when none stand out, for lines running up or down it (a sideways page), by turning the image 90deg,
 *  which keeps the sense of the tilt. */
export function estimateSkew(gray: Uint8Array, w: number, h: number, opts: Opts = {}): SkewEstimate {
  const across = estimateRows(gray, w, h, opts);
  if (across.ok || across.reason !== 'flat') return across;
  const turned = new Uint8Array(gray.length); // 90deg clockwise: (x, y) -> (h - 1 - y, x), size h x w
  for (let y = 0; y < h; y++) for (let x = 0, i = y * w; x < w; x++, i++) turned[x * h + (h - 1 - y)] = gray[i];
  const along = estimateRows(turned, h, w, opts);
  return along.ok ? along : across;
}
function estimateRows(gray: Uint8Array, w: number, h: number, opts: Opts): SkewEstimate {
  const range = opts.range ?? 15, coarse = opts.coarse ?? 0.5, fine = opts.fine ?? 0.05;
  const x0 = Math.floor(w * MARGIN), x1 = w - x0, y0 = Math.floor(h * MARGIN), y1 = h - y0;
  if (x1 - x0 < 16 || y1 - y0 < 16) return notOk('blank');

  const hist = new Float64Array(256);
  for (let y = y0; y < y1; y++) for (let i = y * w + x0, e = y * w + x1; i < e; i++) hist[gray[i]]++;
  const total = (x1 - x0) * (y1 - y0);
  const [t, m0, m1] = otsu(hist, total);
  if (m1 - m0 < MIN_CONTRAST) return notOk('blank');
  let dark = 0;
  for (let i = 0; i <= t; i++) dark += hist[i];
  if (dark / total < MIN_DARK) return notOk('blank');
  if (dark / total > MAX_DARK) return notOk('dense');

  // feature points, relative to the image centre so projections stay small
  const cx = w / 2, cy = h / 2;
  let px = new Float32Array(65536), py = new Float32Array(65536), n = 0;
  for (let y = y0; y < y1 - 1; y++) {
    const row = y * w;
    for (let x = x0; x < x1; x++) {
      if (gray[row + x] <= t && gray[row + w + x] > t) {
        if (n === px.length) {
          const nx = new Float32Array(n * 2), ny = new Float32Array(n * 2);
          nx.set(px); ny.set(py); px = nx; py = ny;
        }
        px[n] = x - cx; py[n] = y - cy; n++;
      }
    }
  }
  if (n < MIN_POINTS) return notOk('blank');

  const off = Math.ceil(Math.hypot(w, h) / 2) + 2;
  const bins = new Int32Array(2 * off + 1);
  const score = (deg: number) => {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    bins.fill(0);
    for (let i = 0; i < n; i++) bins[Math.round(py[i] * c - px[i] * s) + off]++;
    let sum = 0;
    for (let i = 0; i < bins.length; i++) { const b = bins[i]; if (b) sum += b * b; }
    return sum;
  };

  const steps = Math.round(range / coarse);
  const coarseScores: number[] = [];
  let bestK = 0, bestS = -1;
  for (let k = -steps; k <= steps; k++) {
    const s = score(k * coarse);
    coarseScores.push(s);
    if (s > bestS) { bestS = s; bestK = k; }
  }
  const sorted = [...coarseScores].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1] || 1;

  // fine search around the coarse best, then a parabola through the best fine sample and its neighbours
  const centre = bestK * coarse, m = Math.round(coarse / fine);
  const fineScores: number[] = [];
  let bestJ = 0, bestF = -1;
  for (let j = -m; j <= m; j++) {
    const s = score(centre + j * fine);
    fineScores.push(s);
    if (s > bestF) { bestF = s; bestJ = j; }
  }
  let angle = centre + bestJ * fine;
  const i = bestJ + m;
  if (i > 0 && i < fineScores.length - 1) {
    const a = fineScores[i - 1], b = fineScores[i], c = fineScores[i + 1], d = a - 2 * b + c;
    if (d < 0) angle += (0.5 * (a - c) / d) * fine;
  }
  const confidence = bestF / median;
  if (confidence < MIN_CONFIDENCE) return notOk('flat', confidence);
  if (Math.abs(angle) > range - EDGE) return notOk('edge', confidence);
  angle = Math.round(angle / 0.05) * 0.05;
  if (Math.abs(angle) < STRAIGHT) angle = 0;
  return { angle: +angle.toFixed(2), confidence, ok: true };
}

/** Exported for tests. Width-weighted median angle of the page's text items as displayed (current skew included), mod 90, or null. */
export async function textSkew(rec: PageRec): Promise<SkewEstimate | null> {
  const page = await getPage(rec);
  const [a, b, c, d] = pageMatrix(page, rec, 1);
  const tc = await page.getTextContent();
  const items: { deg: number; wt: number }[] = [];
  for (const raw of tc.items) {
    if (!('str' in raw) || !raw.str.trim()) continue;
    const t = raw.transform as number[];
    const dx = a * t[0] + c * t[1], dy = b * t[0] + d * t[1]; // baseline direction as displayed (y down)
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    deg = ((((deg + 45) % 90) + 90) % 90) - 45; // mod 90 into [-45, 45)
    const wt = Math.abs(raw.width) || raw.str.length;
    items.push({ deg, wt });
  }
  if (items.length < 5) return null;
  items.sort((p, q) => p.deg - q.deg);
  const total = items.reduce((s, it) => s + it.wt, 0);
  let acc = 0, med = 0;
  for (const it of items) { acc += it.wt; if (acc >= total / 2) { med = it.deg; break; } }
  const near = items.reduce((s, it) => s + (Math.abs(it.deg - med) <= 1 ? it.wt : 0), 0) / total;
  if (near < 0.5) return null;
  let angle = Math.round(med / 0.05) * 0.05;
  if (Math.abs(angle) < STRAIGHT) angle = 0;
  return { angle: +angle.toFixed(2), confidence: near, ok: true };
}

/** Browser only. Renders the page as currently shown (rot, crop and its existing skew) at ~100 dpi and estimates
 *  the REMAINING tilt. Falls back to the text layer's angles when the image gives no confident answer. */
export async function detectPageSkew(rec: PageRec): Promise<SkewEstimate> {
  const page = await getPage(rec);
  const vs = viewSize(rec);
  const scale = Math.min(100 / 72, 1400 / Math.max(vs.w, vs.h));
  const w = Math.max(1, Math.round(vs.w * scale)), h = Math.max(1, Math.round(vs.h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  await renderWith(rec, page, () => page.render({ canvas, viewport: makeViewport(page, rec, scale), transform: skewTransform(rec, scale) ?? undefined })).promise; // (deleted annotations left out: annots.ts)
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  canvas.width = canvas.height = 0;
  const est = estimateSkew(gray, w, h);
  if (est.ok) return est;
  try {
    return (await textSkew(rec)) ?? est;
  } catch {
    return est;
  }
}
