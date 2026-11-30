// Image files as pages: Open and "Add PDF" turn each picked image into a one-page PDF, which is then loaded like
// any other. JPEG and PNG are embedded as they are (JPEG bytes unchanged); other formats the browser can decode
// are converted through a canvas first. Only `convertWithCanvas` needs a DOM: scripts/test-files.mjs runs the rest.
import {
  PDFDocument, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState,
} from 'pdf-lib';

export type ImageKind = 'jpeg' | 'png';
/** The format of these bytes, if pdf-lib can embed it. Trusts the bytes, not the file name or reported type. */
export function imageKind(b: Uint8Array): ImageKind | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  return null;
}

/** The first IFD of a JPEG's EXIF block (APP1 "Exif"): its entries by tag, each with the byte offset of its value
 *  field; null when there is none. `tiff`: where the TIFF header starts (value offsets count from there). */
function exifIfd0(b: Uint8Array): { v: DataView; le: boolean; tiff: number; tags: Map<number, { type: number; count: number; at: number }> } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 2;
  while (p + 4 <= v.byteLength && v.getUint8(p) === 0xff) {
    const marker = v.getUint8(p + 1), len = v.getUint16(p + 2);
    if (marker === 0xe1 && p + 18 <= v.byteLength && v.getUint32(p + 4) === 0x45786966) {
      const tiff = p + 10;
      const le = v.getUint16(tiff) === 0x4949;
      const ifd = tiff + v.getUint32(tiff + 4, le);
      const tags = new Map<number, { type: number; count: number; at: number }>();
      if (ifd + 2 > v.byteLength) return { v, le, tiff, tags };
      const count = v.getUint16(ifd, le);
      for (let i = 0; i < count; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > v.byteLength) { if (e + 10 <= v.byteLength) tags.set(v.getUint16(e, le), { type: v.getUint16(e + 2, le), count: 1, at: e + 8 }); break; }
        const tag = v.getUint16(e, le);
        if (!tags.has(tag)) tags.set(tag, { type: v.getUint16(e + 2, le), count: v.getUint32(e + 4, le), at: e + 8 });
      }
      return { v, le, tiff, tags };
    }
    if (marker === 0xda) break;
    p += 2 + len;
  }
  return null;
}

/** EXIF orientation of a JPEG (1 = upright / unknown). */
export function jpegOrientation(b: Uint8Array): number {
  const x = exifIfd0(b), t = x?.tags.get(0x0112);
  return x && t ? x.v.getUint16(t.at, x.le) : 1;
}

/** EXIF resolution of a JPEG (XResolution / YResolution, RATIONAL; ResolutionUnit 2 = inch, the default, 3 = cm), in
 *  dots per inch; null when absent or unreadable. */
function exifDpi(b: Uint8Array): { x: number; y: number } | null {
  const e = exifIfd0(b);
  if (!e) return null;
  const { v, le, tiff, tags } = e;
  const rational = (tag: number) => {
    const t = tags.get(tag);
    if (!t || t.type !== 5) return NaN;
    const at = tiff + v.getUint32(t.at, le);
    if (at + 8 > v.byteLength) return NaN;
    const den = v.getUint32(at + 4, le);
    return den ? v.getUint32(at, le) / den : NaN;
  };
  const u = tags.get(0x0128), unit = u && u.type === 3 ? v.getUint16(u.at, le) : 2;
  const k = unit === 2 ? 1 : unit === 3 ? 2.54 : 0; // 1 = no absolute unit
  const x = rational(0x011a), y = rational(0x011b);
  return k && Number.isFinite(x) && Number.isFinite(y) ? { x: x * k, y: y * k } : null;
}

/** Resolutions outside this range are taken as nonsense (editors write 0, 1 or huge values). */
const DPI_MIN = 36, DPI_MAX = 4800;

/** The resolution stored in a JPEG (JFIF header, else EXIF XResolution / YResolution) or PNG (pHYs chunk), per axis
 *  as stored; null when the file has none that can be used. */
export function imageDpi(b: Uint8Array): { x: number; y: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const dpi = (x: number, y: number) =>
    x >= DPI_MIN && x <= DPI_MAX && y >= DPI_MIN && y <= DPI_MAX ? { x, y } : null;
  const kind = imageKind(b);
  if (kind === 'jpeg') {
    let p = 2;
    while (p + 4 <= v.byteLength && v.getUint8(p) === 0xff) {
      const marker = v.getUint8(p + 1), len = v.getUint16(p + 2);
      if (marker === 0xe0 && p + 16 <= v.byteLength && v.getUint32(p + 4) === 0x4a464946) { // "JFIF"
        const unit = v.getUint8(p + 11), k = unit === 1 ? 1 : unit === 2 ? 2.54 : 0; // 0 = aspect ratio only
        const d = k ? dpi(v.getUint16(p + 12) * k, v.getUint16(p + 14) * k) : null;
        if (d) return d;
        break; // aspect ratio only or nonsense: EXIF may still say
      }
      if (marker === 0xda) break;
      p += 2 + len;
    }
    const e = exifDpi(b);
    return e && dpi(e.x, e.y);
  } else if (kind === 'png') {
    for (let p = 8; p + 12 <= v.byteLength;) {
      const len = v.getUint32(p), type = v.getUint32(p + 4);
      if (type === 0x49444154) break; // IDAT: pHYs must come before it
      if (type === 0x70485973 && len === 9 && p + 17 <= v.byteLength) { // pHYs, pixels per metre
        if (v.getUint8(p + 16) !== 1) return null;
        // whole pixels per metre: 72 dpi is stored as 2835 = 72.009 dpi
        const round = (n: number) => (Math.abs(n - Math.round(n)) < 0.02 ? Math.round(n) : n);
        return dpi(round(v.getUint32(p + 8) * 0.0254), round(v.getUint32(p + 12) * 0.0254));
      }
      p += 12 + len;
    }
  }
  return null;
}

/** PDF's page size limits, in points. */
export const PAGE_MAX = 14400, PAGE_MIN = 3;

/** Page size in points for an image of `w` x `h` pixels: 72 dpi unless `dpi` says otherwise, scaled (keeping the
 *  proportions) so that neither side exceeds PAGE_MAX. A side that would be under PAGE_MIN is raised to it. */
export function imagePageSize(w: number, h: number, dpi?: { x: number; y: number } | null) {
  let pw = (w * 72) / (dpi?.x ?? 72), ph = (h * 72) / (dpi?.y ?? 72);
  const up = Math.max(1, PAGE_MIN / Math.min(pw, ph));
  const k = Math.min(up, PAGE_MAX / Math.max(pw, ph));
  pw *= k; ph *= k;
  const fit = (v: number) => Math.min(PAGE_MAX, Math.max(PAGE_MIN, Math.round(v * 1e4) / 1e4));
  return { w: fit(pw), h: fit(ph) };
}

/** Where a point of the stored image (u right, v down, both 0..1) is shown, per EXIF orientation. */
const ORIENT: Record<number, (u: number, v: number) => [number, number]> = {
  1: (u, v) => [u, v], 2: (u, v) => [1 - u, v], 3: (u, v) => [1 - u, 1 - v], 4: (u, v) => [u, 1 - v],
  5: (u, v) => [v, u], 6: (u, v) => [1 - v, u], 7: (u, v) => [1 - v, 1 - u], 8: (u, v) => [v, 1 - u],
};

/** A one-page PDF showing the JPEG or PNG across the whole page. A JPEG's bytes go in unchanged: an EXIF
 *  rotation is applied by the page's drawing matrix, not by re-encoding. */
export async function imagePdf(bytes: Uint8Array): Promise<Uint8Array> {
  const kind = imageKind(bytes);
  if (!kind) throw new Error('Not a JPEG or PNG image.');
  const doc = await PDFDocument.create();
  const own = new Uint8Array(bytes); // pdf-lib reads the whole underlying buffer: give it one of exactly this file
  const img = kind === 'jpeg' ? await doc.embedJpg(own) : await doc.embedPng(own);
  const o = kind === 'jpeg' ? jpegOrientation(own) : 1;
  const map = ORIENT[o] ?? ORIENT[1];
  const turned = o >= 5 && o <= 8;
  const d = imageDpi(own);
  const size = imagePageSize(
    turned ? img.height : img.width, turned ? img.width : img.height, d && turned ? { x: d.y, y: d.x } : d,
  );
  const page = doc.addPage([size.w, size.h]);
  // PDF image space: the unit square, t up (t = 1 is the first row). Page space: y up.
  const at = (s: number, t: number) => { const [x, y] = map(s, 1 - t); return [x * size.w, (1 - y) * size.h]; };
  const [e, f] = at(0, 0), [sx, sy] = at(1, 0), [tx, ty] = at(0, 1);
  const name = page.node.newXObject('Image', img.ref);
  page.pushOperators(
    pushGraphicsState(), concatTransformationMatrix(sx - e, sy - f, tx - e, ty - f, e, f), drawObject(name), popGraphicsState(),
  );
  return doc.save();
}

/** Decode any image the browser can read and re-encode it: JPEG for an opaque WebP / AVIF (lossy formats, where
 *  PNG would be many times larger), else PNG. */
export async function convertWithCanvas(file: File): Promise<Uint8Array> {
  const unreadable = () => new Error(`"${file.name}" is not an image this browser can read.`);
  const url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(unreadable());
      img.src = url;
    });
    canvas.width = img.naturalWidth || 300;
    canvas.height = img.naturalHeight || 300; // an SVG may have no size of its own
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error(`"${file.name}" is too large to convert.`);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let type = 'image/png';
    if (/\.(webp|avif)$/i.test(file.name) || /^image\/(webp|avif)$/.test(file.type)) {
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let opaque = true;
      for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) { opaque = false; break; }
      if (opaque) type = 'image/jpeg';
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
    if (!blob) throw new Error(`"${file.name}" is too large to convert.`);
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(url);
  }
}

/** The document name for pages made from an image: `photo.jpg` -> `photo.pdf`. */
export const imagePdfName = (name: string) => `${name.replace(/\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i, '') || 'image'}.pdf`;

/** An image file as a one-page PDF. `convert` handles what is not JPEG or PNG. */
export async function imageFileToPdf(file: File, convert: (f: File) => Promise<Uint8Array> = convertWithCanvas): Promise<Uint8Array> {
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (!imageKind(bytes)) bytes = new Uint8Array(await convert(file));
  try {
    return await imagePdf(bytes);
  } catch (e) {
    throw new Error(`Could not read "${file.name}" as an image (${e instanceof Error ? e.message : String(e)}).`);
  }
}
