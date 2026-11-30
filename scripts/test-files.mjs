// Images to pages, pages to images, split into files:  node scripts/test-files.mjs
// (packages/pdf-editor/src/images.ts, src/imageExport.ts, src/split.ts, and the app side in src/actions.ts / src/fileActions.ts.)
// Needs Poppler (pdftoppm, pdfimages) and unzip. Drawing pages on a canvas needs a browser: a stand-in is used.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolveObjectURL } from 'node:buffer';
import { deflateSync } from 'node:zlib';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { skipScript } = await import('./lib/tools.mjs');
// the JPEG fixture, the embedded-image and render checks and the zip checks all read with these tools
skipScript('images, split and zip checks', { tools: ['pdftoppm', 'pdfimages', 'pdftotext', 'unzip'] });
const OUT = path.join(root, 'node_modules/.tmp/test-files');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
const assets = path.join(root, 'node_modules/pdfjs-dist') + '/';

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
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (url.endsWith('/src/host.ts')) return { ...r, source: String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: assets, pdfjsWorker: legacyWorker })});`) };
    return r;
  },
});

// Enough of a DOM for actions.ts: downloads are recorded instead of saved.
const downloads = [];
globalThis.document = {
  activeElement: null,
  body: { appendChild() {} },
  getElementById: () => null,
  createElement: () => ({
    click() { downloads.push({ name: this.download, blob: resolveObjectURL(this.href) }); },
    remove() {},
    getContext: () => ({ font: '', measureText: () => ({ width: 0 }) }),
  }),
};
const realTimeout = globalThis.setTimeout; // saveBlob revokes its URL after a minute: do not wait for that
globalThis.setTimeout = (fn, ms, ...a) => { const t = realTimeout(fn, ms, ...a); if (ms >= 60_000) t.unref(); return t; };

const { PDFDocument, StandardFonts } = await import('pdf-lib');
const images = await import('../packages/pdf-editor/src/images.ts');
const split = await import('../packages/pdf-editor/src/split.ts');
const { zip, crc32 } = await import('../packages/pdf-editor/src/zip.ts');
const imageExport = await import('../packages/pdf-editor/src/imageExport.ts');

let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL', msg, extra); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const out = (name, bytes) => { const f = path.join(OUT, name); writeFileSync(f, bytes); return f; };

// ---- image fixtures -------------------------------------------------------------------
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([u32(data.length), body, u32(crc32(body))]); };
/** An RGB PNG; `ppm`: pixels per metre for a pHYs chunk. */
function png(w, h, pixel = () => [200, 30, 30], ppm) {
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (1 + w * 3) + 1 + x * 3);
  const ihdr = Buffer.concat([u32(w), u32(h), Buffer.from([8, 2, 0, 0, 0])]);
  const phys = ppm ? [chunk('pHYs', Buffer.concat([u32(ppm[0]), u32(ppm[1]), Buffer.from([1])]))] : [];
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...phys, chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
/** Four coloured quarters, 40 x 20 px: red, green / blue, white. Made into a JPEG by Poppler. */
const QUARTERS = [[220, 20, 20], [20, 170, 20], [20, 20, 220], [250, 250, 250]];
async function quarterJpeg() {
  const d = await PDFDocument.create();
  const p = d.addPage([40, 20]);
  const img = await d.embedPng(png(40, 20, (x, y) => QUARTERS[(y < 10 ? 0 : 2) + (x < 20 ? 0 : 1)]));
  p.drawImage(img, { x: 0, y: 0, width: 40, height: 20 });
  const f = out('quarters.pdf', await d.save());
  execFileSync('pdftoppm', ['-jpeg', '-r', '72', '-singlefile', f, path.join(OUT, 'quarters')]);
  return new Uint8Array(readFileSync(path.join(OUT, 'quarters.jpg')));
}
/** `jpg` with its JFIF header replaced: `density` [unit, x, y]; `orientation`: an EXIF APP1 segment. */
function retag(jpg, { density, orientation } = {}) {
  let rest = Buffer.from(jpg.subarray(2));
  while (rest[0] === 0xff && (rest[1] === 0xe0 || rest[1] === 0xe1)) rest = rest.subarray(2 + rest.readUInt16BE(2));
  const parts = [Buffer.from([0xff, 0xd8])];
  if (density) {
    const [unit, x, y] = density;
    parts.push(Buffer.from([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, unit, x >> 8, x & 255, y >> 8, y & 255, 0, 0]));
  }
  if (orientation) {
    const tiff = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
    const body = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
    parts.push(Buffer.from([0xff, 0xe1, 0, body.length + 2]), body);
  }
  return new Uint8Array(Buffer.concat([...parts, rest]));
}
const pageSizes = async (bytes) => (await PDFDocument.load(bytes)).getPages().map((p) => [p.getWidth(), p.getHeight()]);
/** The first page of `pdf` drawn by Poppler at 72 dpi: { w, h, at(fx, fy) -> [r, g, b] }. */
function raster(pdf, name) {
  execFileSync('pdftoppm', ['-r', '72', '-singlefile', out(name + '.pdf', pdf), path.join(OUT, name)]);
  const b = readFileSync(path.join(OUT, name + '.ppm'));
  const m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(b.subarray(0, 40).toString('latin1'));
  const w = +m[1], h = +m[2], data = b.subarray(m[0].length);
  return { w, h, at: (fx, fy) => { const i = (Math.floor(fy * h) * w + Math.floor(fx * w)) * 3; return [data[i], data[i + 1], data[i + 2]]; } };
}

// ---- image -> PDF ----------------------------------------------------------------------
const jpg = await quarterJpeg();
ok(images.imageKind(jpg) === 'jpeg' && images.imageKind(png(2, 2)) === 'png' && images.imageKind(new Uint8Array([71, 73, 70])) === null, 'kinds');

eq(await pageSizes(await images.imagePdf(png(300, 200))), [[300, 200]], 'png without dpi: 72 dpi');
eq(images.imageDpi(png(10, 10, undefined, [5906, 5906])), { x: 150, y: 150 }, 'pHYs 150 dpi');
eq(images.imageDpi(png(10, 10, undefined, [2835, 2835])), { x: 72, y: 72 }, 'pHYs 72 dpi rounds');
eq(await pageSizes(await images.imagePdf(png(300, 150, undefined, [5906, 5906]))), [[144, 72]], 'png at 150 dpi');
eq(images.imageDpi(retag(jpg, { density: [1, 300, 300] })), { x: 300, y: 300 }, 'JFIF dots per inch');
eq(images.imageDpi(retag(jpg, { density: [2, 100, 100] })), { x: 254, y: 254 }, 'JFIF dots per cm');
eq(images.imageDpi(retag(jpg, { density: [0, 1, 1] })), null, 'JFIF aspect ratio only');
eq(images.imageDpi(retag(jpg, { density: [1, 1, 1] })), null, 'nonsense dpi ignored');
eq(images.imageDpi(retag(jpg)), null, 'no JFIF header');
eq(await pageSizes(await images.imagePdf(retag(jpg, { density: [1, 144, 144] }))), [[20, 10]], 'jpeg at 144 dpi');
// EXIF resolution (APP1): XResolution / YResolution rationals, ResolutionUnit
function exifJpeg(base, { x, y, unit, orientation, le = false, jfif }) {
  const ents = [];
  if (orientation) ents.push([0x0112, 3, 1, orientation]);
  ents.push([0x011a, 5, 1, 'x'], [0x011b, 5, 1, 'y']);
  if (unit) ents.push([0x0128, 3, 1, unit]);
  const ifdLen = 2 + ents.length * 12 + 4, data = 8 + ifdLen;
  const t = Buffer.alloc(data + 16);
  const w16 = (o, n) => (le ? t.writeUInt16LE(n, o) : t.writeUInt16BE(n, o)), w32 = (o, n) => (le ? t.writeUInt32LE(n, o) : t.writeUInt32BE(n, o));
  t.write(le ? 'II' : 'MM', 0, 'latin1'); w16(2, 42); w32(4, 8); w16(8, ents.length);
  ents.forEach(([tag, type, count, val], i) => {
    const e = 10 + i * 12;
    w16(e, tag); w16(e + 2, type); w32(e + 4, count);
    if (type === 3) w16(e + 8, val); else w32(e + 8, val === 'x' ? data : data + 8);
  });
  w32(data, x[0]); w32(data + 4, x[1]); w32(data + 8, y[0]); w32(data + 12, y[1]);
  const body = Buffer.concat([Buffer.from('Exif\0\0'), t]);
  const rest = Buffer.from(retag(base, jfif ? { density: jfif } : {}).subarray(2));
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body, rest]));
}
eq(images.imageDpi(exifJpeg(jpg, { x: [300, 1], y: [300, 1] })), { x: 300, y: 300 }, 'EXIF 300 dpi (unit absent = inch)');
eq(images.imageDpi(exifJpeg(jpg, { x: [1000, 10], y: [2000, 10], unit: 3, le: true })), { x: 254, y: 508 }, 'EXIF dots per cm, little-endian, per axis');
eq(images.imageDpi(exifJpeg(jpg, { x: [200, 1], y: [200, 1], jfif: [0, 1, 1] })), { x: 200, y: 200 }, 'JFIF aspect ratio only: EXIF resolution used');
eq(images.imageDpi(exifJpeg(jpg, { x: [300, 1], y: [300, 1], jfif: [1, 150, 150] })), { x: 150, y: 150 }, 'JFIF density wins over EXIF');
eq(images.imageDpi(exifJpeg(jpg, { x: [300, 1], y: [300, 1], unit: 1 })), null, 'EXIF without an absolute unit ignored');
eq(images.imageDpi(exifJpeg(jpg, { x: [300, 0], y: [300, 1] })), null, 'EXIF zero denominator ignored');
const exO = exifJpeg(jpg, { x: [144, 1], y: [144, 1], orientation: 6 });
eq([images.jpegOrientation(exO), images.imageDpi(exO)], [6, { x: 144, y: 144 }], 'EXIF orientation still read next to the resolution');
eq(await pageSizes(await images.imagePdf(exifJpeg(jpg, { x: [144, 1], y: [144, 1] }))), [[20, 10]], 'jpeg at 144 dpi (EXIF)');

eq(images.imagePageSize(800, 600), { w: 800, h: 600 }, 'size 72 dpi');
eq(images.imagePageSize(28800, 14400), { w: 14400, h: 7200 }, 'wide image capped');
eq(images.imagePageSize(100, 57600), { w: 25, h: 14400 }, 'tall image capped');
eq(images.imagePageSize(1, 1), { w: 3, h: 3 }, 'tiny image raised to the minimum');
eq(images.imagePageSize(100000, 2), { w: 14400, h: 3 }, 'extreme proportions stay within the limits');
eq(await pageSizes(await images.imagePdf(png(15000, 4))), [[14400, 3.84]], 'cap through to the PDF');

// the JPEG goes in byte for byte, also from a view into a larger buffer and with an EXIF rotation
const embedded = (pdf, name) => {
  execFileSync('pdfimages', ['-j', out(name + '.pdf', pdf), path.join(OUT, name)]);
  return readFileSync(path.join(OUT, name + '-000.jpg'));
};
ok(embedded(await images.imagePdf(jpg), 'same').equals(Buffer.from(jpg)), 'JPEG bytes unchanged');
const padded = new Uint8Array(jpg.length + 64); padded.set(jpg, 32);
ok(embedded(await images.imagePdf(padded.subarray(32, 32 + jpg.length)), 'view').equals(Buffer.from(jpg)), 'JPEG from a subarray unchanged');
const turned = retag(jpg, { orientation: 6 });
ok(images.jpegOrientation(turned) === 6 && images.jpegOrientation(jpg) === 1, 'EXIF orientation read');
ok(embedded(await images.imagePdf(turned), 'turned').equals(Buffer.from(turned)), 'rotated JPEG not re-encoded');

// every EXIF orientation: where the stored quarters (TL red, TR green, BL blue, BR white) must appear
const SHOWN = { 1: 'RGBW', 2: 'GRWB', 3: 'WBGR', 4: 'BWRG', 5: 'RBGW', 6: 'BRWG', 7: 'WGBR', 8: 'GWRB' };
const letter = ([r, g, b]) => (r > 200 && g > 200 && b > 200 ? 'W' : r > g && r > b ? 'R' : g > b ? 'G' : 'B');
for (let o = 1; o <= 8; o++) {
  const pdf = await images.imagePdf(retag(jpg, { orientation: o }));
  eq(await pageSizes(pdf), [o > 4 ? [20, 40] : [40, 20]], `orientation ${o}: page size`);
  const r = raster(pdf, 'o' + o);
  eq([[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([x, y]) => letter(r.at(x, y))).join(''), SHOWN[o], `orientation ${o}: picture`);
}
eq(await pageSizes(await images.imagePdf(retag(jpg, { orientation: 6, density: [1, 144, 72] }))), [[20, 20]], 'dpi per axis follows the rotation');

eq(images.imagePdfName('Photo.JPG'), 'Photo.pdf', 'name from image');
eq(images.imagePdfName('a.b.webp'), 'a.b.pdf', 'name keeps inner dots');
eq(images.imagePdfName('.png'), 'image.pdf', 'name never empty');
let converted = 0;
const viaConvert = await images.imageFileToPdf(new File([new Uint8Array([71, 73, 70, 56])], 'x.gif'), async () => { converted++; return png(7, 9); });
eq([converted, await pageSizes(viaConvert)], [1, [[7, 9]]], 'other formats go through the converter');
await images.imageFileToPdf(new File([jpg], 'mislabelled.png', { type: 'image/png' }), async () => { converted++; return png(1, 1); });
ok(converted === 1, 'a JPEG is never converted, whatever its name says');
await images.imageFileToPdf(new File([new Uint8Array([0xff, 0xd8, 0xff, 0])], 'bad.jpg')).then(() => ok(false, 'broken JPEG throws'), (e) => ok(/bad\.jpg/.test(e.message), 'broken JPEG named', e.message));

// ---- image export: sizes and names ------------------------------------------------------
const a4 = imageExport.renderSize(595.28, 841.89, 150);
eq([a4.w, a4.h, a4.dpi, a4.capped], [1240, 1754, 150, false], 'A4 at 150 dpi');
const big = imageExport.renderSize(2384, 3370, 300); // A0
ok(big.capped && big.w * big.h <= 40e6 && big.w * big.h > 39.9e6 && big.dpi < 300, 'A0 at 300 dpi capped to 40 MP', JSON.stringify(big));
const strip = imageExport.renderSize(14400, 3, 300);
ok(strip.capped && strip.w <= 16384 && strip.h >= 1, 'long strip capped by side', JSON.stringify(strip));
eq(imageExport.imageNames('Report.pdf', [3], 12, 'png'), { file: 'Report-p3.png', entries: ['Report-p3.png'] }, 'one page');
eq(imageExport.imageNames('Report.pdf', [2, 11], 12, 'jpeg'), { file: 'Report-images.zip', entries: ['Report-p02.jpg', 'Report-p11.jpg'] }, 'several pages');
eq(imageExport.cappedNote([], 300), '', 'no note');
ok(/page 4 at 212 dpi/.test(imageExport.cappedNote([{ page: 4, dpi: 212 }], 300)), 'capped note');
// resolution tags in exported images
{
  const chunks = (b) => { const v = Buffer.from(b), r = []; for (let p = 8; p + 12 <= v.length; p += 12 + v.readUInt32BE(p)) r.push([v.subarray(p + 4, p + 8).toString('latin1'), v.readUInt32BE(p + 8 + v.readUInt32BE(p)) === crc32(v.subarray(p + 4, p + 8 + v.readUInt32BE(p)))]); return r; };
  const src = png(30, 20);
  const t = imageExport.pngWithDpi(src, 150);
  eq(chunks(t), [['IHDR', true], ['pHYs', true], ['IDAT', true], ['IEND', true]], 'PNG: pHYs right after IHDR, every CRC right');
  eq([images.imageDpi(t), t.length - src.length], [{ x: 150, y: 150 }, 21], 'PNG: 150 dpi read back');
  const again = imageExport.pngWithDpi(png(30, 20, undefined, [2835, 2835]), 300);
  eq([chunks(again).map((c) => c[0]), images.imageDpi(again)], [['IHDR', 'pHYs', 'IDAT', 'IEND'], { x: 300, y: 300 }], 'PNG: an existing pHYs is replaced, not doubled');
  eq(await pageSizes(await images.imagePdf(t)), [[14.4, 9.6]], 'PNG: pdf-lib still reads it (a 150 dpi page)');
  const jt = imageExport.jpegWithDpi(retag(jpg, { density: [0, 1, 1] }), 300);
  eq([images.imageDpi(jt), jt.length], [{ x: 300, y: 300 }, retag(jpg, { density: [0, 1, 1] }).length], 'JPEG: JFIF density set in place');
  const bare = retag(jpg), jb = imageExport.jpegWithDpi(bare, 72);
  eq([images.imageDpi(jb), jb.length - bare.length, jb[2], jb[3]], [{ x: 72, y: 72 }, 18, 0xff, 0xe0], 'JPEG: a JFIF header added after SOI');
  const pj = execFileSync('pdfimages', ['-list', out('tagged.pdf', await images.imagePdf(jb))]).toString();
  ok(/jpeg/.test(pj), 'JPEG: still a valid JPEG for Poppler', pj);
  ok(imageExport.withDpi(t, 72)[0] === 0x89 && images.imageDpi(imageExport.withDpi(jb, 96)).x === 96 && imageExport.withDpi(new Uint8Array([1, 2]), 72).length === 2, 'withDpi picks the format by the bytes');
}
const fake = { render: async (i) => ({ bytes: new Uint8Array([i]), dpi: i ? 100 : 150, capped: !!i }), close: async () => {} };
const ran = await imageExport.writeImages(fake, [4, 9], ['a', 'b']);
eq([ran.entries.map((e) => [e.name, e.bytes[0]]), ran.capped], [[['a', 0], ['b', 1]], [{ page: 9, dpi: 100 }]], 'writeImages');
ok(await imageExport.writeImages(fake, [4, 9], ['a', 'b'], async (i) => i < 1) === null, 'writeImages cancelled');

// ---- split planning -----------------------------------------------------------------------
const plan = (spec, count = 12, base = 'doc') => split.planSplit(spec, count, base);
const brief = (p) => p.error ?? p.parts.map((x) => [x.name, x.pages.join(' ')]);
eq(brief(plan({ by: 'parts', text: '1-3; 4-6; 7-' })), [['doc-1-3.pdf', '1 2 3'], ['doc-4-6.pdf', '4 5 6'], ['doc-7-12.pdf', '7 8 9 10 11 12']], 'parts');
eq(brief(plan({ by: 'parts', text: '1, 3\n\n 2 ;\n-2;' })), [['doc-1,3.pdf', '1 3'], ['doc-2.pdf', '2'], ['doc-1-2.pdf', '1 2']], 'new lines, commas, overlap, blanks');
eq(plan({ by: 'parts', text: '2;2;2' }).parts.map((p) => p.name), ['doc-2.pdf', 'doc-2-2.pdf', 'doc-2-3.pdf'], 'repeated part names told apart');
const odd = Array.from({ length: 60 }, (_, i) => 2 * i + 1).join(',');
eq(plan({ by: 'parts', text: odd }, 200).parts[0].name, 'doc-part-1.pdf', 'long range text shortened');
ok(/Enter one range per file/.test(plan({ by: 'parts', text: ' ; ' }).error), 'parts empty');
ok(/^File 2 \("9-20"\): This document has 12 pages/.test(plan({ by: 'parts', text: '1; 9-20' }).error), 'parts out of range', plan({ by: 'parts', text: '1; 9-20' }).error);
ok(/File 1 .*backwards/.test(plan({ by: 'parts', text: '5-2' }).error), 'parts backwards');
ok(/not a page or range/.test(plan({ by: 'parts', text: 'abc' }).error), 'parts text');
eq(split.pagesLeftOut(plan({ by: 'parts', text: '2-3; 5' }, 6).parts, 6), [1, 4, 6], 'pages left out');

eq(brief(plan({ by: 'every', text: ' 5 ' })), [['doc-1-5.pdf', '1 2 3 4 5'], ['doc-6-10.pdf', '6 7 8 9 10'], ['doc-11-12.pdf', '11 12']], 'every 5');
eq(plan({ by: 'every', text: '1' }, 3).parts.map((p) => p.name), ['doc-1.pdf', 'doc-2.pdf', 'doc-3.pdf'], 'every 1');
for (const [text, re] of [['', /Enter the number/], ['0', /whole number/], ['-2', /whole number/], ['1.5', /whole number/], ['x', /whole number/], ['12', /all 12 pages/], ['99', /11 or less/]]) {
  ok(re.test(plan({ by: 'every', text }).error ?? ''), `every "${text}"`, JSON.stringify(plan({ by: 'every', text })));
}
ok(/only 1 page/.test(plan({ by: 'every', text: '1' }, 1).error), 'every, one page');

const ids = Array.from({ length: 12 }, (_, i) => 'p' + (i + 1));
const mark = (title, page, children = []) => ({ title, page: page === null ? null : 'p' + page, children });
const marks = [mark('Intro: a/b?', 3), mark('Part', null, [mark('x', 8), mark('y', 6)]), mark('Same page', 6), mark('Gone', 99), mark('Web link', null), mark('...', 10)];
eq(brief(plan({ by: 'bookmarks', marks, pageIds: ids })), [
  ['01-Before first bookmark.pdf', '1 2'], ['02-Intro- a-b-.pdf', '3 4 5'], ['03-Part.pdf', '6 7 8 9'], ['04-Bookmark.pdf', '10 11 12'],
], 'bookmarks');
eq(plan({ by: 'bookmarks', marks: [mark('B', 7), mark('A', 1)], pageIds: ids }).parts.map((p) => [p.name, p.pages.length]), [['01-A.pdf', 6], ['02-B.pdf', 6]], 'bookmarks in page order');
eq(plan({ by: 'bookmarks', marks: ids.map((_, i) => mark('s', i + 1)).concat(), pageIds: ids }).parts.length, 12, 'one file per bookmark');
ok(/No top-level bookmark/.test(plan({ by: 'bookmarks', marks: [mark('w', null)], pageIds: ids }).error), 'bookmarks without pages');
ok(/start on page 1/.test(plan({ by: 'bookmarks', marks: [mark('all', 1)], pageIds: ids }).error), 'single bookmark on page 1');

// deeper levels: level N splits at every bookmark of levels 1 to N
eq([split.markLevels([]), split.markLevels([mark('a', 1)]), split.markLevels(marks), split.markLevels([mark('a', 1, [mark('b', 2, [mark('c', 3, [mark('d', 4)])])])])], [0, 1, 2, 3], 'markLevels, at most 3');
const nested = [mark('One', 1, [mark('One.a', 3, [mark('One.a.i', 4)]), mark('One.b', 6)]), mark('Two', 8, [mark('Two.a', 8)])];
const at = (level) => plan({ by: 'bookmarks', marks: nested, pageIds: ids, level }).parts.map((p) => `${p.name}:${p.pages[0]}-${p.pages.at(-1)}`);
eq(at(1), ['01-One.pdf:1-7', '02-Two.pdf:8-12'], 'level 1');
eq(plan({ by: 'bookmarks', marks: nested, pageIds: ids }), plan({ by: 'bookmarks', marks: nested, pageIds: ids, level: 1 }), 'level 1 is the default');
eq(at(2), ['01-One.pdf:1-2', '02-One.a.pdf:3-5', '03-One.b.pdf:6-7', '04-Two.pdf:8-12'], 'level 2: a parent names the file on a shared page');
eq(at(3), ['01-One.pdf:1-2', '02-One.a.pdf:3-3', '03-One.a.i.pdf:4-5', '04-One.b.pdf:6-7', '05-Two.pdf:8-12'], 'level 3');
ok(/All top-level bookmarks start on page 1/.test(plan({ by: 'bookmarks', marks: [mark('all', 1, [mark('in', 5)])], pageIds: ids }).error), 'top level alone cannot split');
eq(plan({ by: 'bookmarks', marks: [mark('all', 1, [mark('in', 5)])], pageIds: ids, level: 2 }).parts.map((p) => p.pages.length), [4, 8], '...level 2 can');
ok(/levels 1 to 2 points to a page/.test(plan({ by: 'bookmarks', marks: [mark('w', null, [mark('v', null)])], pageIds: ids, level: 2 }).error), 'level 2: no pages');
ok(/levels 1 to 3 start on page 1/.test(plan({ by: 'bookmarks', marks: [mark('a', 1, [mark('b', 1)])], pageIds: ids, level: 3 }).error), 'level 3: all on page 1');

eq(split.safeFileName('  .hidden: "q" <x>|y*  '), 'hidden- -q- -x--y-', 'safe name');
eq(split.safeFileName('a\tb\nc\u0000d‮e'), 'a b c d e', 'controls removed');
eq(Array.from(split.safeFileName('é😀'.repeat(80))).length, 60, 'long title cut by characters');
eq(split.safeFileName('../..'), '-', 'no path tricks');
eq(split.uniqueNames(['A.pdf', 'a.pdf', 'a-2.pdf']), ['A.pdf', 'a-2.pdf', 'a-2-2.pdf'], 'unique ignoring case');
eq(plan({ by: 'every', text: '6' }, 12, 'x/y').parts[0].name, 'x-y-1-6.pdf', 'no folder from the base name');

// ---- zip round trip -------------------------------------------------------------------------
const entries = [{ name: 'a-1-3.pdf', bytes: new Uint8Array([1, 2, 3]) }, { name: '02-Überblick 😀.pdf', bytes: new Uint8Array(70000).fill(7) }, { name: 'empty', bytes: new Uint8Array() }];
const zf = out('t.zip', zip(entries));
ok(/No errors detected/.test(execFileSync('unzip', ['-t', zf]).toString()), 'unzip -t');
for (const e of [entries[0]]) ok(execFileSync('unzip', ['-p', zf, e.name]).equals(Buffer.from(e.bytes)), `unzip -p ${e.name}`);
ok(execFileSync('unzip', ['-p', zf, '02-*.pdf'], { maxBuffer: 1e6 }).equals(Buffer.from(entries[1].bytes)), 'unzip -p, large UTF-8 entry');

// ---- the app side: open images and PDFs, split the document -------------------------------------
const actions = await import('../packages/pdf-editor/src/actions.ts');
const files = await import('../packages/pdf-editor/src/fileActions.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const errors = [];
actions.onError((m, info) => errors.push([m, !!info]));
const realError = console.error; console.error = () => {};

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
for (let i = 1; i <= 3; i++) doc.addPage([200, 300]).drawText(`PAGE-${i}`, { x: 20, y: 20, size: 12, font });
const pdfFile = new File([await doc.save()], 'three.pdf', { type: 'application/pdf' });
const state = () => store.getState();
const sizes = async () => {
  const { viewSize } = await import('../packages/pdf-editor/src/pdf.ts');
  return state().doc.pages.map((p) => { const s = viewSize(p); return [Math.round(s.w), Math.round(s.h)]; });
};

eq(state().ui.name, '', 'no document open yet');
await actions.openFiles([new File([png(30, 40)], 'dropped.png', { type: 'image/png' }), new File([png(20, 10)], 'two.png', { type: 'image/png' })]); // a drop: no asPages given
eq([state().ui.name, await sizes(), state().doc.objs.length], ['dropped.pdf', [[30, 40], [20, 10]], 0], 'Images dropped with no document open become pages (as Open does), no image object');
store.setUI({ dirty: false });
await actions.openFiles([new File([png(120, 80)], 'scan.png', { type: 'image/png' })], false, true);
eq([state().ui.name, state().ui.dirty, await sizes()], ['scan.pdf', true, [[120, 80]]], 'Open an image: a one-page document');
store.setUI({ dirty: false });
await actions.openFiles([new File([jpg], 'q.jpg', { type: 'image/jpeg' }), pdfFile, new File([png(50, 60)], 'z.png', { type: 'image/png' })], false, true);
eq([state().ui.name, await sizes()], ['q.pdf', [[40, 20], [200, 300], [200, 300], [200, 300], [50, 60]]], 'Open mixed files in picked order');
await actions.openFiles([new File([png(11, 22)], 'more.png', { type: 'image/png' }), new File([new Uint8Array([0xff, 0xd8, 0xff, 0])], 'broken.jpg', { type: 'image/jpeg' })], true);
eq((await sizes()).length, 5 + 1, 'Add PDF appends an image page; a broken file is skipped');
ok(state().doc.objs.length === 0, 'no image objects were made');
ok(errors.some(([m, info]) => !info && /broken\.jpg/.test(m)), 'the broken file is reported', JSON.stringify(errors));

// split writes through the download path; each file has its pages
errors.length = 0;
const p = split.planSplit({ by: 'parts', text: '1; 2-4; 5-' }, 6, 'q');
await files.splitDocument(p.parts);
eq([downloads.length, downloads[0]?.name], [1, 'q-split.zip'], 'one download');
const saved = out('split.zip', new Uint8Array(await downloads[0].blob.arrayBuffer()));
ok(/No errors detected/.test(execFileSync('unzip', ['-t', saved]).toString()), 'split zip is sound');
const read = (name) => new Uint8Array(execFileSync('unzip', ['-p', saved, name], { maxBuffer: 5e7 }));
eq(await Promise.all(p.parts.map(async (x) => (await pageSizes(read(x.name))).length)), [1, 3, 2], 'page counts of the parts');
eq((await pageSizes(read('q-5-6.pdf'))), [[50, 60], [11, 22]], 'pages of the last part');
ok(execFileSync('pdftotext', [out('part2.pdf', read('q-2-4.pdf')), '-']).toString().replace(/\s+/g, ' ').trim() === 'PAGE-1 PAGE-2 PAGE-3', 'content of the middle part');
eq([state().doc.pages.length, state().ui.busy, actions.getBusyCancel()], [6, '', null], 'document untouched, overlay gone');
eq(errors, [], 'no errors');

// Cancel: nothing is saved
const stop = actions.subscribeBusyCancel(() => actions.getBusyCancel()?.());
await files.splitDocument(p.parts);
stop();
eq([downloads.length, state().ui.busy, actions.getBusyCancel()], [1, '', null], 'cancelled split saves nothing');
ok(errors.some(([m, info]) => info && /Cancelled/.test(m)), 'cancel is said');

// pending redaction marks are applied before anything is written
errors.length = 0;
const { makeObj } = await import('../packages/pdf-editor/src/ops.ts');
const target = state().doc.pages[1];
store.addObj(makeObj('redact', target.id, { x: 0, y: 250, w: 200, h: 50 }));
await files.splitDocument(split.planSplit({ by: 'parts', text: '2' }, 6, 'q').parts);
ok(downloads.length === 2 && !state().doc.objs.some((o) => o.type === 'redact'), 'redaction applied, then saved', JSON.stringify(errors));
if (downloads[1]) {
  const f = out('red.zip', new Uint8Array(await downloads[1].blob.arrayBuffer()));
  const text = execFileSync('pdftotext', [out('red.pdf', new Uint8Array(execFileSync('unzip', ['-p', f, 'q-2.pdf']))), '-']).toString();
  ok(!/PAGE-1/.test(text), 'the redacted text is not in the split file', text);
}
console.error = realError;

console.log(fail ? `${pass} passed, ${fail} failed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);
