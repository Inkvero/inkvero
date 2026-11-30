// Export pages as images: sizes, file names and the renderer. The pages are first written as a PDF (buildPdf, so
// the images show the document as it will be saved) and that file is drawn with pdf.js. Only `openRenderer` needs
// a browser: scripts/test-files.mjs runs the rest with a stand-in.
import { pdfjsTask } from './pdf';
import { crc32 } from './zip';
import type { ZipEntry } from './zip';

export type ImageFormat = 'png' | 'jpeg';
export const DPI_CHOICES = [72, 150, 300] as const;
/** Largest canvas drawn: about 40 megapixels, and no side longer than browsers handle. */
export const MAX_PIXELS = 40_000_000;
export const MAX_SIDE = 16384;

/** Canvas size for a page of `w` x `h` points at `dpi`. A page too large for it gets a lower resolution:
 *  `capped`, with the `dpi` actually used. */
export function renderSize(w: number, h: number, dpi: number) {
  const want = dpi / 72;
  const most = Math.min(Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / w, MAX_SIDE / h);
  const capped = most < want;
  const scale = capped ? most : want;
  // rounded down when capped, so that the limits hold
  const px = (v: number) => Math.max(1, capped ? Math.floor(v * scale) : Math.round(v * scale));
  return { scale, w: px(w), h: px(h), dpi: capped ? Math.max(1, Math.floor(scale * 72)) : dpi, capped };
}

const ext = (format: ImageFormat) => (format === 'png' ? 'png' : 'jpg');

/** The file to save for these document page numbers: one image `name-p3.png`, or the ZIP `name-images.zip` whose
 *  entries are numbered with enough zeros to sort in page order. `docName`: the document's file name. */
export function imageNames(docName: string, nums: number[], count: number, format: ImageFormat) {
  const base = docName.replace(/\.pdf$/i, '').replace(/[/\\]/g, '-') || 'document';
  const width = nums.length > 1 ? String(count).length : 1;
  const entries = nums.map((n) => `${base}-p${String(n).padStart(width, '0')}.${ext(format)}`);
  return { file: nums.length === 1 ? entries[0] : `${base}-images.zip`, entries };
}

export interface RenderedImage { bytes: Uint8Array; dpi: number; capped: boolean }
export interface Renderer {
  /** Draw page `index` (0-based) of the PDF. */
  render(index: number): Promise<RenderedImage>;
  close(): Promise<void>;
}
export interface RenderOptions { format: ImageFormat; dpi: number; /** JPEG only, 0..1 */ quality: number }

/** Draws the pages of `pdf` to image files on a canvas. */
export async function openRenderer(pdf: Uint8Array, o: RenderOptions): Promise<Renderer> {
  const task = pdfjsTask(pdf);
  const doc = await task.promise;
  return {
    async render(index) {
      const page = await doc.getPage(index + 1);
      const base = page.getViewport({ scale: 1 });
      const size = renderSize(base.width, base.height, o.dpi);
      const canvas = document.createElement('canvas');
      canvas.width = size.w; canvas.height = size.h;
      try {
        if (!canvas.getContext('2d')) throw new Error(`Page ${index + 1} is too large to draw.`);
        await page.render({ canvas, viewport: page.getViewport({ scale: size.scale }), background: '#ffffff' }).promise;
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, `image/${o.format}`, o.quality));
        if (!blob) throw new Error('The browser could not make an image of this size. Choose a lower resolution.');
        // the resolution the pixels really have (a capped page: its own scale)
        const bytes = withDpi(new Uint8Array(await blob.arrayBuffer()), size.capped ? size.scale * 72 : o.dpi);
        return { bytes, dpi: size.dpi, capped: size.capped };
      } finally {
        canvas.width = canvas.height = 0; // free the pixels now, not at the next collection
        page.cleanup();
      }
    },
    close: () => task.destroy(),
  };
}

export interface ImageRun {
  entries: ZipEntry[];
  /** Pages drawn below the chosen resolution: document page number and the dpi used. */
  capped: { page: number; dpi: number }[];
}

/** Draw every page of `renderer`'s PDF; page `i` of it is document page `nums[i]` and is called `names[i]`.
 *  `step` is called before each page and says whether to go on; null when it said no. */
export async function writeImages(
  renderer: Renderer, nums: number[], names: string[], step: (index: number) => Promise<boolean> = async () => true,
): Promise<ImageRun | null> {
  const out: ImageRun = { entries: [], capped: [] };
  for (let i = 0; i < nums.length; i++) {
    if (!await step(i)) return null;
    const img = await renderer.render(i);
    out.entries.push({ name: names[i], bytes: img.bytes });
    if (img.capped) out.capped.push({ page: nums[i], dpi: img.dpi });
  }
  return out;
}

/** What to tell the user about pages drawn below the chosen resolution; '' when there are none. */
export function cappedNote(capped: ImageRun['capped'], dpi: number): string {
  if (!capped.length) return '';
  const list = capped.slice(0, 8).map((c) => `page ${c.page} at ${c.dpi} dpi`).join(', ');
  const more = capped.length > 8 ? ` and ${capped.length - 8} more` : '';
  return `Too large for ${dpi} dpi, so exported at a lower resolution: ${list}${more}.`;
}

// ---- resolution tags -------------------------------------------------------------------------------
/** A PNG with a pHYs chunk saying `dpi` (pixels per metre, as the format stores it) right after IHDR; any pHYs it
 *  had is dropped. Bytes that are not a PNG come back unchanged. */
export function pngWithDpi(b: Uint8Array, dpi: number): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 33 || v.getUint32(0) !== 0x89504e47 || v.getUint32(12) !== 0x49484452) return b; // signature, IHDR first
  const ppm = Math.max(1, Math.round(dpi / 0.0254));
  const chunk = new Uint8Array(21), c = new DataView(chunk.buffer);
  c.setUint32(0, 9); c.setUint32(4, 0x70485973); c.setUint32(8, ppm); c.setUint32(12, ppm); chunk[16] = 1; // metre
  c.setUint32(17, crc32(chunk.subarray(4, 17)));
  const ihdrEnd = 8 + 12 + v.getUint32(8);
  const parts: Uint8Array[] = [b.subarray(0, ihdrEnd), chunk];
  for (let p = ihdrEnd; p < b.length;) {
    const end = p + 12 + (p + 8 <= b.length ? v.getUint32(p) : 0);
    if (p + 8 > b.length || end > b.length) { parts.push(b.subarray(p)); break; } // damaged tail: kept as it is
    if (v.getUint32(p + 4) !== 0x70485973) parts.push(b.subarray(p, end));
    p = end;
  }
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}

/** A JPEG whose JFIF header (APP0) says `dpi` (dots per inch, whole numbers); a JFIF header is added after SOI when
 *  there is none. Bytes that are not a JPEG come back unchanged. */
export function jpegWithDpi(b: Uint8Array, dpi: number): Uint8Array {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
  const d = Math.max(1, Math.min(65535, Math.round(dpi)));
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 18 && b[2] === 0xff && b[3] === 0xe0 && v.getUint32(6) === 0x4a464946 && b[10] === 0 && v.getUint16(4) >= 16) {
    const out = b.slice(), w = new DataView(out.buffer);
    out[13] = 1; w.setUint16(14, d); w.setUint16(16, d); // units: dots per inch
    return out;
  }
  const app0 = new Uint8Array([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, d >> 8, d & 255, d >> 8, d & 255, 0, 0]);
  const out = new Uint8Array(b.length + app0.length);
  out.set(b.subarray(0, 2)); out.set(app0, 2); out.set(b.subarray(2), 2 + app0.length);
  return out;
}

/** The image file with its resolution written in (PNG pHYs or JPEG JFIF), by what the bytes are. */
export const withDpi = (b: Uint8Array, dpi: number): Uint8Array =>
  b[0] === 0x89 ? pngWithDpi(b, dpi) : b[0] === 0xff ? jpegWithDpi(b, dpi) : b;
