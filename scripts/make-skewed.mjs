// Skewed "scan" fixtures for deskew:  node scripts/make-skewed.mjs
// Writes node_modules/.tmp/deskew/scan_<angle>.pdf (plus blank.pdf and photo.pdf). Needs poppler (pdftoppm).
//
// Each scan is page 1 of /usr/share/doc/bash/article.pdf, rasterised at 150 dpi, drawn rotated about the page
// centre on a Letter page, re-rasterised as a quality-60 JPEG and wrapped as one full-page image in a new PDF:
// a single-image scan with resampled, compressed pixels and no text layer.
//
// SIGN: `angleDeg` > 0 tilts the content CLOCKWISE AS DISPLAYED (y down: the right end of a text line sits
// lower than its left end). The same convention as SkewEstimate.angle, so detecting a scan made with
// makeScan(a) must report `a`, and it is straightened by PageRec.skew = -a. (Checked in test-deskew.mjs on a
// bar fixture, independently of the estimator.)
//
// Import it from other scripts:  const { makeScan } = await import('./make-skewed.mjs');
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { bashDoc } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_DIR = path.join(root, 'node_modules/.tmp/deskew');
const SOURCE = bashDoc('article.pdf');
const W = 612, H = 792; // Letter
mkdirSync(FIXTURE_DIR, { recursive: true });

let seq = 0;
const tmp = (ext) => path.join(FIXTURE_DIR, `tmp-${process.pid}-${seq++}${ext}`);

/** Rasterise page 1 of a PDF file; returns the output file's bytes. */
function raster(pdfPath, args) {
  const out = tmp('');
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', ...args, pdfPath, out]);
  const ext = args.includes('-png') ? '.png' : args.includes('-jpeg') ? '.jpg' : args.includes('-gray') ? '.pgm' : '.ppm';
  const bytes = readFileSync(out + ext);
  rmSync(out + ext);
  return bytes;
}

let sourcePng = null;
function articlePng() {
  if (!sourcePng) {
    const cached = path.join(FIXTURE_DIR, 'article-150.png');
    if (!existsSync(cached)) writeFileSync(cached, raster(SOURCE, ['-r', '150', '-png']));
    sourcePng = readFileSync(cached);
  }
  return sourcePng;
}

/** Draw a page with `draw(page, doc)`, rasterise it at 150 dpi as JPEG q60, wrap that JPEG as a full-page image. */
async function scanOf(draw) {
  const d = await PDFDocument.create();
  const page = d.addPage([W, H]);
  await draw(page, d);
  const vec = tmp('.pdf');
  writeFileSync(vec, await d.save());
  const jpg = raster(vec, ['-r', '150', '-jpeg', '-jpegopt', 'quality=60']);
  rmSync(vec);
  const out = await PDFDocument.create();
  const img = await out.embedJpg(jpg);
  out.addPage([W, H]).drawImage(img, { x: 0, y: 0, width: W, height: H });
  return out.save();
}

/** Draw `img` (embedded) filling w x h, rotated `cw` degrees clockwise as displayed about the page centre. */
function drawRotated(page, img, w, h, cw) {
  // pdf-lib rotates counter-clockwise (PDF y-up, which is also counter-clockwise on screen) about (x, y).
  const phi = (-cw * Math.PI) / 180, c = Math.cos(phi), s = Math.sin(phi);
  const cx = (w / 2) * c - (h / 2) * s, cy = (w / 2) * s + (h / 2) * c; // centre offset after rotation
  page.drawImage(img, { x: W / 2 - cx, y: H / 2 - cy, width: w, height: h, rotate: degrees(-cw) });
}

/** A one-image scan PDF of the bash article page, its content tilted `angleDeg` CLOCKWISE AS DISPLAYED. */
export async function makeScan(angleDeg) {
  const png = articlePng();
  return scanOf(async (page, d) => drawRotated(page, await d.embedPng(png), W, H, angleDeg));
}

/** Sign check fixture: a thick black horizontal bar through the page centre (400 x 12 pt), put through exactly
 *  the makeScan path (150 dpi PNG, drawRotated, JPEG) with the content tilted `angleDeg` clockwise as displayed. */
export async function makeBar(angleDeg) {
  const flat = await PDFDocument.create();
  flat.addPage([W, H]).drawRectangle({ x: W / 2 - 200, y: H / 2 - 6, width: 400, height: 12, color: rgb(0, 0, 0) });
  const vec = tmp('.pdf');
  writeFileSync(vec, await flat.save());
  const png = raster(vec, ['-r', '150', '-png']);
  rmSync(vec);
  return scanOf(async (page, d) => drawRotated(page, await d.embedPng(png), W, H, angleDeg));
}

/** An empty white page through the same scan pipeline. */
export const makeBlank = () => scanOf(async () => {});

/** A photo-like page: a grid of random grey tiles over a gradient (mostly dark, no text lines). */
export async function makePhoto() {
  let r = 12345;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  return scanOf(async (page) => {
    const n = 6;
    for (let y = 0; y < H; y += n) for (let x = 0; x < W; x += n) {
      const g = Math.min(1, Math.max(0, 0.15 + 0.5 * (x / W) * (y / H) + 0.35 * (rnd() - 0.5)));
      page.drawRectangle({ x, y, width: n, height: n, color: rgb(g, g, g) });
    }
  });
}

export const ANGLES = [-12, -7, -2.3, -0.4, 0, 0.4, 2.3, 7, 12];
export const fixturePath = (name) => path.join(FIXTURE_DIR, name + '.pdf');
export const scanName = (a) => `scan_${a}`;

/** Write all fixtures (skips ones that already exist unless `force`). Returns their paths. */
export async function writeFixtures(force = false) {
  const jobs = [...ANGLES.map((a) => [scanName(a), () => makeScan(a)]), ['blank', makeBlank], ['photo', makePhoto],
    ['bar_12', () => makeBar(12)]];
  const out = {};
  for (const [name, make] of jobs) {
    const f = fixturePath(name);
    if (force || !existsSync(f)) writeFileSync(f, await make());
    out[name] = f;
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await writeFixtures(true);
  for (const f of Object.values(files)) console.log(f);
}
