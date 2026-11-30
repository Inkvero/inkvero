// Deskew detection (packages/pdf-editor/src/deskew.ts) in Node:  node scripts/test-deskew.mjs
// Fixtures come from scripts/make-skewed.mjs (generated on demand into node_modules/.tmp/deskew/).
// Rasterises them with `pdftoppm -gray -r 100`, feeds estimateSkew, and checks the text-layer fallback with pdf.js.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.endsWith('?url')) return { url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(legacyWorker)), shortCircuit: true };
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    if (spec.startsWith('.') && !path.extname(spec) && ctx.parentURL?.endsWith('.ts')) {
      const f = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

const { bashDoc, skipScript } = await import('./lib/tools.mjs');
// every check here works on generated scans (rasterised from the bash article) or their renders
skipScript('deskew detection on generated scans', { tools: ['pdftoppm'], files: [bashDoc('article.pdf')] });
const fx = await import('./make-skewed.mjs');
const { estimateSkew, textSkew } = await import('../packages/pdf-editor/src/deskew.ts');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const { PDFDocument, StandardFonts, degrees } = await import('pdf-lib');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL', msg); } };

const files = await fx.writeFixtures(false);

/** pdftoppm -gray -> { gray, w, h } (binary PGM, P5, maxval 255). */
function pgm(pdfPath, dpi = 100) {
  const out = path.join(fx.FIXTURE_DIR, `t-${process.pid}`);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-gray', '-r', String(dpi), pdfPath, out]);
  const buf = readFileSync(out + '.pgm');
  rmSync(out + '.pgm');
  let pos = 0;
  const tok = () => {
    for (;;) {
      while (/\s/.test(String.fromCharCode(buf[pos]))) pos++;
      if (buf[pos] === 0x23) { while (buf[pos] !== 0x0a) pos++; continue; } // comment
      break;
    }
    const s = pos;
    while (!/\s/.test(String.fromCharCode(buf[pos]))) pos++;
    return buf.toString('latin1', s, pos);
  };
  if (tok() !== 'P5') throw new Error('not a binary PGM');
  const w = +tok(), h = +tok(), max = +tok();
  if (max !== 255) throw new Error('PGM maxval ' + max);
  pos++; // single whitespace before the raster
  return { gray: new Uint8Array(buf.buffer, buf.byteOffset + pos, w * h), w, h };
}

function timed(img, reps = 5) {
  let est, best = Infinity;
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    est = estimateSkew(img.gray, img.w, img.h);
    best = Math.min(best, performance.now() - t0);
  }
  return { est, ms: best };
}
const fmt = (e) => `angle ${String(e.angle).padStart(6)}  conf ${e.confidence.toFixed(2).padStart(6)}  ok ${e.ok}${e.reason ? '  ' + e.reason : ''}`;

// --- 1. Sign convention, checked on a fixture without the estimator -----------------------------------------
// bar_12 goes through exactly the makeScan path (drawRotated) with a horizontal bar through the page centre.
// Clockwise as displayed (y down) means its right end is lower; fit a line to the bar's dark pixels and check the
// slope is +tan 12 and the bar still passes through the centre (rotation about the page centre).
{
  const { gray, w, h } = pgm(files.bar_12);
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (gray[y * w + x] < 128) { n++; sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx), deg = (Math.atan(slope) * 180) / Math.PI;
  const mx = sx / n - w / 2, my = sy / n - h / 2;
  console.log(`sign: bar_12 fitted slope ${deg.toFixed(2)} deg (y down, + = right end lower, i.e. clockwise), centroid offset (${mx.toFixed(1)}, ${my.toFixed(1)}) px`);
  ok(n > 1000 && Math.abs(deg - 12) < 0.3, 'makeScan convention: bar_12 should slope 12 deg clockwise as displayed');
  ok(Math.abs(mx) < 2 && Math.abs(my) < 2, 'makeScan rotates about the page centre');
}

// --- 2. Accuracy on the scans ------------------------------------------------------------------------------
console.log('\nangle    estimate');
let worstMs = 0;
for (const a of fx.ANGLES) {
  const img = pgm(files[fx.scanName(a)]);
  const { est, ms } = timed(img);
  worstMs = Math.max(worstMs, ms);
  const err = Math.abs(est.angle - a);
  console.log(`${String(a).padStart(5)}    ${fmt(est)}  err ${err.toFixed(2)}  ${ms.toFixed(1)} ms  (${img.w}x${img.h})`);
  ok(est.ok, `scan ${a}: should be ok`);
  ok(err <= 0.15, `scan ${a}: error ${err.toFixed(3)} > 0.15`);
  if (a === 0) ok(est.ok && est.angle === 0, 'scan 0: should report already straight (ok, angle 0)');
}

// --- 3. Not ok ---------------------------------------------------------------------------------------------
{
  const blank = timed(pgm(files.blank)).est, photo = timed(pgm(files.photo)).est;
  console.log(`\nblank    ${fmt(blank)}\nphoto    ${fmt(photo)}`);
  ok(!blank.ok && blank.reason === 'blank' && blank.angle === 0, 'blank page should be not ok (blank)');
  ok(!photo.ok && photo.reason === 'dense' && photo.angle === 0, 'photo page should be not ok (dense)');
  // all-white and all-black buffers, a tiny buffer
  ok(estimateSkew(new Uint8Array(850 * 1100).fill(255), 850, 1100).reason === 'blank', 'all white -> blank');
  ok(estimateSkew(new Uint8Array(850 * 1100), 850, 1100).reason === 'blank', 'all black -> blank (no contrast)');
  ok(estimateSkew(new Uint8Array(100), 10, 10).reason === 'blank', 'tiny image -> blank');
  // beyond the search range: must not claim a confident in-range angle
  const far = path.join(fx.FIXTURE_DIR, 'scan_20.pdf');
  if (!existsSync(far)) writeFileSync(far, await fx.makeScan(20));
  const e20 = timed(pgm(far), 1).est;
  console.log(`scan 20  ${fmt(e20)}  (outside the +-15 range)`);
  ok(!e20.ok, 'scan 20 (out of range) should be not ok');
  // a narrower range moves the edge in
  const e7 = estimateSkew(pgm(files.scan_7).gray, ...(({ w, h }) => [w, h])(pgm(files.scan_7)), { range: 7 });
  console.log(`scan 7, range 7  ${fmt(e7)}`);
  ok(!e7.ok && e7.reason === 'edge', 'scan 7 with range 7 should be edge');
}

// --- 4. Timing at the browser's size (long side 1400 px) ---------------------------------------------------
{
  const img = pgm(files.scan_7, 127); // Letter at 127 dpi ~ 1080 x 1400
  const { est, ms } = timed(img, 10);
  console.log(`\ntiming: ${img.w}x${img.h} ${ms.toFixed(1)} ms (best of 10), ${fmt(est)}; worst 100 dpi scan ${worstMs.toFixed(1)} ms`);
  ok(ms < 50, `estimateSkew too slow: ${ms.toFixed(1)} ms`);
  ok(est.ok && Math.abs(est.angle - 7) <= 0.15, 'scan 7 at 127 dpi');
}

// --- 5. Text-layer fallback (pdf.js in Node) ---------------------------------------------------------------
{
  // Lines of text drawn with pdf-lib rotate -5 (pdf-lib is counter-clockwise) = 5 clockwise as displayed.
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  for (const [tilt, pageRot] of [[5, 0], [-3, 0], [0, 0], [5, 90]]) {
    const p = d.addPage([612, 792]);
    if (pageRot) p.setRotation(degrees(pageRot));
    for (let i = 0; i < 20; i++) p.drawText('The quick brown fox jumps over the lazy dog ' + i, { x: 80, y: 700 - i * 30, size: 12, font, rotate: degrees(-tilt) });
  }
  const bytes = await d.save();
  const doc = await pdf.pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i); const vp = p.getViewport({ scale: 1 });
    pages.push({ w: vp.width, h: vp.height, rotate: p.rotate });
  }
  pdf.sources.push({ name: 'text.pdf', bytes, pdf: doc, pages });
  const src = pdf.sources.length - 1;
  const rec = (index, extra = {}) => ({ id: 'p' + index, src, index, rot: 0, crop: null, ...extra });
  const cases = [
    [rec(0), 5, 'text tilted 5 cw'],
    [rec(1), -3, 'text tilted 3 ccw'],
    [rec(2), 0, 'straight text'],
    [rec(3), 5, 'text tilted 5 cw on a /Rotate 90 page'],
    [rec(0, { rot: 90 }), 5, 'text tilted 5 cw, user rot 90'],
    [rec(0, { skew: -5 }), 0, 'text tilted 5 cw, already skew -5 (remaining 0)'],
    [rec(0, { skew: -2 }), 3, 'text tilted 5 cw, skew -2 (remaining 3)'],
  ];
  console.log('');
  for (const [r, want, label] of cases) {
    const e = await textSkew(r);
    console.log(`text: ${label.padEnd(48)} ${e ? fmt(e) : 'null'}`);
    ok(e && e.ok && Math.abs(e.angle - want) <= 0.05, `textSkew ${label}: want ${want}, got ${e?.angle}`);
  }
}

// sideways pages: the same scan turned 90 / 180 / 270 degrees must report the same tilt
{
  const turn = ({ gray, w, h }) => { const t = new Uint8Array(gray.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) t[x * h + (h - 1 - y)] = gray[y * w + x]; return { gray: t, w: h, h: w }; };
  for (const a of [7, -2.3, 0]) {
    let img = pgm(files['scan_' + a]);
    for (const q of [90, 180, 270]) {
      img = turn(img);
      const e = estimateSkew(img.gray, img.w, img.h);
      ok(e.ok && Math.abs(e.angle - a) <= 0.15, `scan_${a} turned ${q}: got ${e.angle} ok=${e.ok} ${e.reason ?? ''}`);
    }
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
