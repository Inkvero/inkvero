// App-level operations: files in and out, search, scrolling and zoom.
// Nothing here throws to its caller; failures are published on the error channel (`onError`).
import { flushSync } from 'react-dom';
import { buildPdf } from './export';
import { closeDecor, startDecor } from './decorActions';
import { encryptPdf, PasswordError } from './crypt';
import { askPassword } from './passwordPrompt';
import { askReduce } from './reducePrompt';
import { compressPdf, describeReport } from './compress';
import { encryptionOf } from './pdf';
import { detectPageSkew, type SkewEstimate } from './deskew';
import { addBlankSource, addSource, skewOf, viewSize } from './pdf';
import { formatPageRanges } from './ranges';
import { findMatches, replaceAll, type FindOptions, type ReplaceResult } from './replace';
import { commitFieldReplace, findFieldMatches, planFieldReplace } from './formsearch';
import { curPage, insertBlankAfter, makeObj, pagesOfSource, SKEW_MAX, skewPages } from './ops';
import { addTextLayer, ocrEngine, pageHasText, renderForOcr, type EngineLease, type OcrLang, type OcrWord } from './ocr';
import { sources } from './pdf';
import { PDFDocument } from 'pdf-lib';
import type { Mat } from './geom';
import { addObj, checkpoint, getState, resetDoc, setDoc, setUI } from './store';
import type { Hit, PageRec } from './types';
import { moveAnnotKeys } from './annots';
import { pendingMarks, redactMarks, type RedactSummary } from './redactActions';
import { imageFileToPdf, imagePdfName, jpegOrientation } from './images';
import { askSign } from './signPrompt';
import { signedBytes, untouchedOriginal } from './signActions';
import { pdfBlobOf, printPdf, saveBlob as saveBlobIn } from '@inkvero/core/files';
import { feature, hostConfig } from './host';

// ---- error channel ----------------------------------------------------------
/** `error` is set for failures (not for notices). */
type ErrorListener = (message: string, info?: boolean, error?: Error) => void;
const errorListeners = new Set<ErrorListener>();
export function onError(listener: ErrorListener) {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
}
export function notifyError(e: unknown) {
  console.error(e);
  const error = e instanceof Error ? e : new Error(String(e));
  errorListeners.forEach((l) => l(error.message, false, error));
}

/** A notice for the user on the same channel (toasts), without logging it as an error. */
export function notify(message: string) {
  errorListeners.forEach((l) => l(message, true));
}

// ---- document loaded ----------------------------------------------------------
/** What a newly opened or created document is, for the host (PdfEditor's onDocumentLoad). */
export interface LoadedInfo { name: string; pageCount: number }
const loadListeners = new Set<(info: LoadedInfo) => void>();
export function onDocumentLoaded(listener: (info: LoadedInfo) => void) {
  loadListeners.add(listener);
  return () => { loadListeners.delete(listener); };
}
const loaded = () => {
  const { doc, ui } = getState();
  loadListeners.forEach((l) => l({ name: ui.name, pageCount: doc.pages.length }));
};

// ---- busy tasks -------------------------------------------------------------
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let queue: Promise<void> = Promise.resolve();
/** Run long operations one at a time, with the busy overlay up. */
function task(label: string, fn: () => Promise<void>): Promise<void> {
  queue = queue.then(async () => {
    setUI({ busy: label });
    try {
      await delay(16); // let the overlay paint before any heavy synchronous work
      await fn();
    } catch (e) {
      notifyError(e);
    } finally {
      setUI({ busy: '' });
    }
  });
  return queue;
}

/** A Cancel button for the busy overlay, offered by a task that can stop early (OCR). Null = no button. */
let busyCancel: (() => void) | null = null;
const cancelListeners = new Set<() => void>();
function setBusyCancel(fn: (() => void) | null) { busyCancel = fn; cancelListeners.forEach((l) => l()); }
export const subscribeBusyCancel = (l: () => void) => { cancelListeners.add(l); return () => { cancelListeners.delete(l); }; };
export const getBusyCancel = () => busyCancel;

const hasDoc = () => getState().ui.name !== '';
const mayDiscard = (what: string) =>
  !hasDoc() || !getState().ui.dirty || window.confirm(`${what}? Unsaved changes to the current document will be lost.`);

export { formatPageRanges, parsePageRanges } from './ranges';

// ---- scrolling and zoom -----------------------------------------------------
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

const viewerEl = () => document.getElementById('viewer');
const pageEl = (id: string) => document.getElementById('page-' + id);

/** Index of the first page whose bottom edge is below the client y coordinate (pages are stacked in order). */
function firstPageBelow(pages: PageRec[], y: number) {
  let lo = 0, hi = pages.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const el = pageEl(pages[mid].id);
    if (el && el.getBoundingClientRect().bottom <= y) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Make `ui.cur` follow the scroll position. The current page is kept while it is entirely visible,
 *  otherwise the page showing the most height wins. */
export function syncCurrentPage() {
  const viewer = viewerEl();
  const { doc, ui } = getState();
  if (!viewer || !doc.pages.length) return;
  const top = viewer.getBoundingClientRect().top, bottom = top + viewer.clientHeight;
  const cur = ui.cur ? pageEl(ui.cur)?.getBoundingClientRect() : undefined;
  if (cur && cur.top >= top - 1 && cur.bottom <= bottom + 1) return;
  let best: string | null = null, most = 0;
  for (let i = firstPageBelow(doc.pages, top); i < doc.pages.length; i++) {
    const r = pageEl(doc.pages[i].id)?.getBoundingClientRect();
    if (!r) continue;
    if (r.top >= bottom) break;
    const visible = Math.min(r.bottom, bottom) - Math.max(r.top, top);
    if (visible > most + 0.5) { most = visible; best = doc.pages[i].id; }
  }
  if (best && best !== ui.cur) setUI({ cur: best });
}

export function scrollToPage(id: string) {
  if (getState().ui.cur !== id) setUI({ cur: id });
  document.getElementById('page-' + id)?.scrollIntoView({ block: 'start', inline: 'nearest' });
}

/** Change zoom while keeping the document point under `anchor` (client coords; default: viewer centre) in place. */
export function setZoom(value: number, anchor?: { x: number; y: number }) {
  const zoom = clampZoom(value);
  const { doc, ui } = getState();
  if (zoom === ui.zoom) return;
  const viewer = viewerEl();
  if (!viewer || !doc.pages.length) { setUI({ zoom }); return; }
  const v = viewer.getBoundingClientRect();
  const ax = anchor?.x ?? v.left + viewer.clientWidth / 2;
  const ay = anchor?.y ?? v.top + viewer.clientHeight / 2;
  const el = pageEl(doc.pages[firstPageBelow(doc.pages, ay)].id);
  const before = el?.getBoundingClientRect();
  flushSync(() => setUI({ zoom }));
  if (!el || !before?.width || !before.height) return;
  const after = el.getBoundingClientRect();
  viewer.scrollLeft += after.left + ((ax - before.left) / before.width) * after.width - ax;
  viewer.scrollTop += after.top + ((ay - before.top) / before.height) * after.height - ay;
}

export function zoomStep(dir: 1 | -1) {
  const { zoom } = getState().ui;
  const next = dir === 1
    ? ZOOM_STEPS.find((z) => z > zoom + 0.001)
    : [...ZOOM_STEPS].reverse().find((z) => z < zoom - 0.001);
  if (next) setZoom(next);
}

export function fitWidth() {
  const viewer = viewerEl();
  const rec = curPage();
  if (!viewer || !rec) return;
  const style = getComputedStyle(viewer);
  const avail = viewer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  if (avail <= 0) return;
  setZoom(Math.floor((avail / viewSize(rec).w) * 1000) / 1000);
}

// ---- opening and creating ---------------------------------------------------
const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImage = (f: File) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(f.name);

/** Wait for a freshly reset document to be in the DOM, then show it from the top at fit width. */
async function showFromStart() {
  await delay(0);
  fitWidth();
  if (getState().ui.zoom > 1.5) setZoom(1.5); // fit-to-width on a wide window is uncomfortably large to start with
  viewerEl()?.scrollTo(0, 0);
}

async function createBlank(w: number, h: number) {
  const src = await addBlankSource(w, h);
  resetDoc({ pages: pagesOfSource(src), objs: [], forms: {} }, 'Untitled.pdf');
  loaded();
  await showFromStart();
}

/** addSource, asking for the password while a protected file needs one (again after a wrong one).
 *  Null when the user cancels: that file is skipped. */
async function openSource(bytes: Uint8Array, name: string): Promise<number | null> {
  let password: string | undefined;
  for (;;) {
    try {
      return await addSource(bytes, name, password);
    } catch (e) {
      if (!(e instanceof PasswordError)) throw e;
      const busy = getState().ui.busy;
      setUI({ busy: '' }); // the dialog must not sit under the busy overlay
      password = (await askPassword({ mode: 'open', name, wrong: e.wrong })) ?? undefined;
      setUI({ busy });
      if (password === undefined) return null;
    }
  }
}

/** Load PDFs, and images as one page each (images.ts), in the order given. */
async function loadPdfs(files: File[], append: boolean) {
  const pages: PageRec[] = [];
  const names: string[] = [];
  let made = false; // a document made from an image exists only in memory
  for (const file of files) {
    try {
      const image = !isPdf(file);
      const bytes = image ? await imageFileToPdf(file) : new Uint8Array(await file.arrayBuffer());
      const src = await openSource(bytes, file.name);
      if (src === null) continue;
      pages.push(...pagesOfSource(src));
      names.push(image ? imagePdfName(file.name) : file.name);
      made ||= image;
    } catch (e) {
      notifyError(e);
    }
  }
  if (!pages.length) return;
  if (append && hasDoc()) {
    checkpoint();
    setDoc((d) => ({ ...d, pages: [...d.pages, ...pages] }));
    await delay(0);
    scrollToPage(pages[0].id);
  } else {
    resetDoc({ pages, objs: [], forms: {} }, names[0] || 'Document.pdf');
    if (names.length > 1 || made) setUI({ dirty: true }); // a merge that exists only in memory
    loaded();
    await showFromStart();
  }
}

/** `asPages` (Open and "Add PDF", and a drop while no document is open): images become pages, like PDFs. Else (a
 *  drop on an open document) they are placed on the current page as image objects. */
export function openFiles(files: File[], append = false, asPages = append || !hasDoc(), ask = true): Promise<void> {
  const pdfs = files.filter((f) => isPdf(f) || (asPages && isImage(f))); // what becomes pages
  const images = files.filter((f) => !asPages && !isPdf(f) && isImage(f));
  const other = files.filter((f) => !isPdf(f) && !isImage(f));
  if (other.length) {
    notifyError(new Error(`Unsupported file: ${other.map((f) => f.name).join(', ')}. Open a PDF or an image.`));
  }
  if (!pdfs.length && !images.length) return Promise.resolve();
  if (pdfs.length && !append && ask && !mayDiscard(`Open "${pdfs[0].name}"`)) return Promise.resolve();
  return task(pdfs.length ? (append ? 'Adding pages…' : 'Opening…') : 'Adding image…', async () => {
    if (pdfs.length) await loadPdfs(pdfs, append);
    for (const image of images) {
      try { await placeImage(image); } catch (e) { notifyError(e); }
    }
  });
}

export function newBlank(w: number, h: number): Promise<void> {
  if (!mayDiscard('Start a new document')) return Promise.resolve();
  return task('Creating document…', () => createBlank(w, h));
}

export function insertBlank(): Promise<void> {
  const rec = curPage();
  if (!rec) return Promise.resolve();
  return task('Inserting page…', async () => {
    await insertBlankAfter(rec.id);
    await delay(0);
    const { cur } = getState().ui;
    if (cur) scrollToPage(cur);
  });
}

// ---- file pickers -----------------------------------------------------------
let picker: HTMLInputElement | null = null;
function pickFiles(accept: string, multiple: boolean, done: (files: File[]) => void) {
  picker?.remove();
  const input = document.createElement('input');
  picker = input;
  input.type = 'file';
  input.accept = accept;
  input.multiple = multiple;
  input.hidden = true;
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    input.remove();
    if (files.length) done(files);
  };
  input.oncancel = () => input.remove();
  (hostConfig().root ?? document.body).appendChild(input);
  input.click();
}
const PAGE_FILES = 'application/pdf,.pdf,image/jpeg,image/png,image/webp,image/gif,image/bmp,.jpg,.jpeg,.png,.webp,.gif,.bmp';
export const openDialog = () => { if (feature('open')) pickFiles(PAGE_FILES, true, (f) => void openFiles(f, false, true)); };
export const appendDialog = () => { if (feature('open')) pickFiles(PAGE_FILES, true, (f) => void openFiles(f, true)); };
export const imageDialog = () => pickFiles('image/*', false, (f) => void addImageFile(f[0]));

// ---- images -----------------------------------------------------------------
const readDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result as string);
  r.onerror = () => reject(new Error('Could not read the image file.'));
  r.readAsDataURL(blob);
});
const decodeImage = (url: string, name: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error(`"${name}" is not an image this browser can read.`));
  img.src = url;
});

/** Turn any browser-readable image into a PNG or JPEG data URL (what Obj.src allows). */
async function loadImage(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  // Trust the file's bytes over its reported type: a mislabelled file would break the export.
  const type = png ? 'image/png' : jpg ? 'image/jpeg' : file.type || (/\.svg$/i.test(file.name) ? 'image/svg+xml' : '');
  let src = await readDataUrl(new Blob([bytes], { type }));
  const img = await decodeImage(src, file.name);
  const w = img.naturalWidth || 300, h = img.naturalHeight || 300;
  // pdf-lib ignores EXIF orientation, so bake a rotated JPEG into upright pixels.
  const rotated = jpg && jpegOrientation(bytes) > 1;
  if (!(png || jpg) || rotated) {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not convert the image.');
    ctx.drawImage(img, 0, 0, w, h);
    src = rotated ? canvas.toDataURL('image/jpeg', 0.92) : canvas.toDataURL('image/png');
    if (!/^data:image\/(png|jpeg);/.test(src)) throw new Error(`"${file.name}" is too large to convert.`);
  }
  return { src, w, h };
}

async function placeImage(file: File) {
  const image = await loadImage(file);
  if (!hasDoc()) await createBlank(595, 842);
  const rec = curPage();
  if (!rec) return;
  const page = viewSize(rec);
  const k = Math.min(1, (page.w * 0.6) / image.w, (page.h * 0.6) / image.h);
  const w = image.w * k, h = image.h * k;
  const obj = makeObj('image', rec.id, { x: (page.w - w) / 2, y: (page.h - h) / 2, w, h }, { src: image.src });
  checkpoint();
  addObj(obj);
  setUI({ sel: obj.id, editing: null, tool: 'select' });
}

export const addImageFile = (file: File): Promise<void> => task('Adding image…', () => placeImage(file));

// ---- export -----------------------------------------------------------------
/** Blur the focused field so that any pending edit is committed before exporting. */
const commitEdits = () => { (document.activeElement as HTMLElement | null)?.blur?.(); };
const pdfBlob = async (only?: string[], password?: string) => {
  let bytes = await buildPdf(only && { only });
  if (password) bytes = await encryptPdf(bytes, password); // AES-256; only when asked for (crypt.ts)
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
};
const saveBlob = (blob: Blob, filename: string) => saveBlobIn(blob, filename, hostConfig().root);

/** The document as Download saves it: pending redactions applied first (one undo step, like Download), edits
 *  committed, an unchanged signed file returned as its own bytes so its signature stays valid. Throws on failure. */
export async function savedBytes(): Promise<Uint8Array> {
  if (!hasDoc()) throw new Error('No document is open.');
  commitEdits();
  let bytes: Uint8Array | null = null, failed: unknown = null;
  await task('Preparing document…', async () => {
    try {
      await ensureRedacted();
      bytes = (await untouchedOriginal()) ?? (await buildPdf());
    } catch (e) { failed = e; }
  });
  if (failed) throw failed;
  if (!bytes) throw new Error('The document could not be saved.');
  return bytes;
}

/** The download name of the edited document. */
const editedName = () => `${getState().ui.name.replace(/\.pdf$/i, '')}-edited.pdf`;

/** Download: saves a file, or hands the bytes to the host when it asked for them (PdfEditor's onSave). */
export function download(): Promise<void> {
  if (!hasDoc()) return Promise.resolve();
  commitEdits();
  return task('Preparing download…', async () => {
    await ensureRedacted();
    const doc = getState().doc;
    const same = await untouchedOriginal(); // an unchanged signed file: its own bytes, so the signature stays valid
    const { onSave } = hostConfig();
    if (onSave) await onSave(same ?? await buildPdf(), editedName());
    else saveBlob(same ? pdfBlobOf(same) : await pdfBlob(), editedName());
    if (getState().doc === doc) setUI({ dirty: false });
  });
}

/** Download a smaller copy (compress.ts) at a preset the user picks (Cancel: nothing happens); a notice gives
 *  the size before and after. */
export async function downloadReduced(): Promise<void> {
  if (!hasDoc() || getState().ui.busy) return;
  commitEdits();
  const { name } = getState().ui;
  const preset = await askReduce(name);
  if (!preset) return;
  return task('Reducing file size…', async () => {
    await ensureRedacted();
    const doc = getState().doc;
    const bytes = new Uint8Array(await (await pdfBlob()).arrayBuffer());
    const r = await compressPdf(bytes, { preset });
    saveBlob(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), `${name.replace(/\.pdf$/i, '')}-reduced.pdf`);
    if (getState().doc === doc) setUI({ dirty: false });
    notify(describeReport(r.report));
  });
}

/** Download, encrypted with a password the user types twice (Cancel: nothing happens). */
export async function downloadProtected(): Promise<void> {
  if (!hasDoc() || getState().ui.busy) return;
  commitEdits();
  const { name } = getState().ui;
  const password = await askPassword({ mode: 'protect', name, was: encryptionOf(getState().doc.pages) });
  if (!password) return;
  return task('Encrypting download…', async () => {
    await ensureRedacted();
    const doc = getState().doc;
    saveBlob(await pdfBlob(undefined, password), `${name.replace(/\.pdf$/i, '')}-edited.pdf`);
    if (getState().doc === doc) setUI({ dirty: false });
  });
}

/** Download with a certificate signature (sign.ts, signActions.ts; the dialog in signPrompt.ts). Cancel: nothing
 *  happens. The certificate file and password live only in this call. */
export async function downloadSigned(): Promise<void> {
  if (!hasDoc() || getState().ui.busy) return;
  commitEdits();
  const { name, sel, cur } = getState().ui, { pages, objs } = getState().doc;
  const pic = objs.find((o) => o.id === sel && o.type === 'image');
  const answer = await askSign({
    name, pages: pages.length, cur: Math.max(1, pages.findIndex((p) => p.id === cur) + 1),
    picture: pic ? { id: pic.id, page: pages.findIndex((p) => p.id === pic.page) + 1 } : null,
  });
  if (!answer) return;
  return task('Signing download…', async () => {
    await ensureRedacted();
    const doc = getState().doc;
    const bytes = await signedBytes(answer);
    saveBlob(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), `${name.replace(/\.pdf$/i, '')}-signed.pdf`);
    if (getState().doc === doc) setUI({ dirty: false });
  });
}

/** Save the pages with these PageRec ids (in document order) as a new PDF. The open document is left as it is:
 *  not marked clean or dirty. Named `<name>-pages-<ranges>.pdf`, e.g. `report-pages-2-5,9.pdf`. */
export function extractPages(ids: string[]): Promise<void> {
  if (!hasDoc()) return Promise.resolve();
  commitEdits();
  const want = new Set(ids);
  const nums = getState().doc.pages.flatMap((p, i) => (want.has(p.id) ? [i + 1] : []));
  if (!nums.length) return Promise.resolve();
  const only = getState().doc.pages.filter((p) => want.has(p.id)).map((p) => p.id);
  const name = `${getState().ui.name.replace(/\.pdf$/i, '')}-pages-${formatPageRanges(nums)}.pdf`;
  return task('Extracting pages…', async () => { await ensureRedacted(); saveBlob(await pdfBlob(only), name); });
}

/** Save a file another module makes (fileActions.ts: split, export as images) the way a download is saved: edits
 *  committed, pending redactions applied first, the busy overlay up with Cancel. `make` shows its steps with
 *  `progress`, which resolves false once cancelled; it then resolves null and nothing is saved. */
export function saveMadeFile(
  label: string, make: (progress: (label: string) => Promise<boolean>) => Promise<{ name: string; blob: Blob } | null>,
): Promise<void> {
  if (!hasDoc()) return Promise.resolve();
  commitEdits();
  return task(label, async () => {
    await ensureRedacted();
    let cancelled = false;
    setBusyCancel(() => { cancelled = true; setBusyCancel(null); setUI({ busy: 'Cancelling…' }); });
    try {
      const file = await make(async (step) => {
        if (!cancelled) setUI({ busy: step });
        await delay(16); // let the label paint and a click on Cancel through
        return !cancelled;
      });
      if (file) saveBlob(file.blob, file.name);
    } finally {
      setBusyCancel(null);
    }
  });
}

// The "Export as images" panel is open or not (a tiny store, like Extract's). It shares the same corner.
let imagesOpen = false;
const imagesListeners = new Set<() => void>();
const setImages = (v: boolean) => { if (imagesOpen !== v) { imagesOpen = v; imagesListeners.forEach((l) => l()); } };
export const subscribeExportImages = (l: () => void) => { imagesListeners.add(l); return () => { imagesListeners.delete(l); }; };
export const isExportImagesOpen = () => imagesOpen;
export function openExportImages() {
  if (getState().ui.tool === 'deskew') closeDeskew();
  closeExtract();
  closeOcr();
  closeDecor();
  setImages(true);
}
export const closeExportImages = () => setImages(false);

// The Extract panel is open or not; a tiny store of its own, since the shared UI state has no field for it.
let extractOpen = false;
const extractListeners = new Set<() => void>();
const setExtract = (v: boolean) => { extractOpen = v; extractListeners.forEach((l) => l()); };
export const subscribeExtract = (l: () => void) => { extractListeners.add(l); return () => { extractListeners.delete(l); }; };
export const isExtractOpen = () => extractOpen;
export function openExtract() {
  if (getState().ui.tool === 'deskew') closeDeskew(); // both panels sit in the same corner
  closeOcr();
  closeDecor();
  closeExportImages();
  setExtract(true);
}
export const closeExtract = () => setExtract(false);

export function printDoc(): Promise<void> {
  if (!hasDoc() || !feature('print')) return Promise.resolve();
  commitEdits();
  return task('Preparing to print…', async () => {
    await ensureRedacted();
    await printPdf(await pdfBlob(), notifyError, hostConfig().root);
  });
}

// ---- redaction --------------------------------------------------------------
/** Apply the pending redaction marks (redactActions.ts) behind the busy overlay, one undo step, and tell the user
 *  what was done. Null when there were none or it failed (the error is reported). */
export async function applyRedactions(): Promise<RedactSummary | null> {
  let result: RedactSummary | null = null;
  await task('Redacting…', async () => {
    result = await redactMarks();
    if (result) notify(result.message);
  });
  return result;
}
/** Inside a task that writes a file: apply pending marks first, so no file keeps content under a mark. Throws
 *  (failing that task) if redaction fails. */
async function ensureRedacted() {
  if (!pendingMarks().length) return;
  const busy = getState().ui.busy;
  setUI({ busy: 'Applying redactions…' });
  const r = await redactMarks();
  setUI({ busy });
  if (r) notify(`Pending redactions were applied first. ${r.message}`);
}

// ---- search and replace -----------------------------------------------------
/** Centre a box of a page in the viewer (search results; also the Comments panel). */
export function scrollToHit(hit: Hit) {
  const viewer = viewerEl(), el = pageEl(hit.page);
  if (!viewer || !el) return;
  setUI({ cur: hit.page });
  const { zoom } = getState().ui;
  const v = viewer.getBoundingClientRect(), p = el.getBoundingClientRect();
  viewer.scrollTop += p.top + (hit.y + hit.h / 2) * zoom - (v.top + viewer.clientHeight / 2);
  const left = p.left + hit.x * zoom, right = left + hit.w * zoom;
  if (left < v.left || right > v.left + viewer.clientWidth) {
    viewer.scrollLeft += (left + right) / 2 - (v.left + viewer.clientWidth / 2);
  }
}

/** Bumped whenever something else takes over `ui.hits`, so a slower request cannot overwrite it. */
let hitsRun = 0;

export function clearHits() {
  hitsRun++;
  if (getState().ui.hits.length) setUI({ hits: [], hit: 0 });
}

/** Find `query` and publish the boxes of the matches that are on a visible part of their page.
 *  `count` is the engine's total (it includes added text objects). Null = superseded by a newer request.
 *  With `mode: 'rewrite'` the matches are those rewrite mode works on (its own planning pass), so the count is
 *  what a replace in that mode changes or reports as skipped. */
async function showMatches(query: string, options: FindOptions, startAtCurrent: boolean) {
  const run = ++hitsRun;
  const { pages } = getState().doc;
  const inText = options.mode === 'rewrite'
    ? import('./rewrite').then((m) => m.planRewrite(query, options))
    : findMatches(query, options);
  // page text and form field values; a page's field hits come after its text hits
  const [found, inFields] = await Promise.all([inText, findFieldMatches(query, options)]);
  if (run !== hitsRun || getState().doc.pages !== pages) return null;
  const order = new Map(pages.map((p, i) => [p.id, i]));
  const all = [...found.hits, ...inFields.hits].sort((a, b) => order.get(a.page)! - order.get(b.page)!); // stable
  const hits = all.filter((h) => {
    const size = viewSize(pages[order.get(h.page)!]);
    return h.x + h.w > 0 && h.y + h.h > 0 && h.x < size.w && h.y < size.h; // not cropped away
  });
  const from = startAtCurrent ? order.get(getState().ui.cur ?? '') ?? 0 : 0;
  const hit = Math.max(0, hits.findIndex((h) => order.get(h.page)! >= from));
  setUI({ hits, hit });
  return { count: found.count + inFields.count, hits, active: hits[hit] as Hit | undefined };
}

/** Search the page text and form field values. Resolves with the published hits, or null if superseded or failed. */
export async function search(query: string): Promise<Hit[] | null> {
  clearHits();
  if (!query.trim()) return null;
  try {
    const found = await showMatches(query, {}, false);
    if (found?.active) scrollToHit(found.active);
    return found?.hits ?? null;
  } catch (e) {
    notifyError(e);
    return null;
  }
}

/** Highlight what a replace would touch (`options.mode` as for replaceMatches). Resolves with the number of
 *  matches, or null if superseded. */
export async function previewMatches(query: string, options: FindOptions, scroll: boolean): Promise<number | null> {
  try {
    const found = await showMatches(query, options, true);
    if (scroll && found?.active) scrollToHit(found.active);
    return found?.count ?? null;
  } catch (e) {
    notifyError(e);
    return 0;
  }
}

/** Replace every match behind the busy overlay (one undo step). Null if it failed. */
export async function replaceMatches(query: string, replacement: string, options: FindOptions): Promise<ReplaceResult | null> {
  hitsRun++; // a preview still in flight must not repaint old matches
  let result: ReplaceResult | null = null;
  await task('Replacing…', async () => {
    // field values are worked out first (a rewrite may move pages to a new source), then set in the same undo step
    const before = getState().doc;
    const fields = await planFieldReplace(query, replacement, options);
    result = commitFieldReplace(fields, before, await replaceAll(query, replacement, options));
  });
  return result;
}

export function gotoHit(delta: number) {
  const { hits, hit } = getState().ui;
  if (!hits.length) return;
  const next = (((hit + delta) % hits.length) + hits.length) % hits.length;
  setUI({ hit: next });
  scrollToHit(hits[next]);
}

// ---- deskew -----------------------------------------------------------------
/** Smallest remaining tilt (degrees) worth correcting automatically. */
const SKEW_MIN = 0.1;
const round1 = (v: number) => Math.round(v * 10) / 10;
/** The total skew that straightens `rec` given the content's remaining tilt. */
export const straightenAngle = (rec: PageRec, estimate: SkewEstimate) =>
  round1(Math.max(-SKEW_MAX, Math.min(SKEW_MAX, skewOf(rec) - estimate.angle)));

export function openDeskew() { closeDecor(); closeOcr(); closeExtract(); closeExportImages(); setUI({ tool: 'deskew', sel: null, editing: null }); }
/** Leave the deskew tool and drop any unapplied preview. */
export function closeDeskew() { setUI({ tool: 'select', skewPreview: null }); }

/** Estimate the remaining tilt of a page. Null if the page is gone or detection failed (the error is reported). */
export async function deskewDetect(id: string): Promise<SkewEstimate | null> {
  const rec = getState().doc.pages.find((p) => p.id === id);
  if (!rec) return null;
  try { return await detectPageSkew(rec); } catch (e) { notifyError(e); return null; }
}

/** Set the page's total skew (one undo step). Clears the preview. `grow`: grow the page box to keep the turned
 *  corners (PageRec.grow) instead of clipping them. */
export function deskewApply(id: string, angle: number, grow = false) {
  skewPages({ [id]: angle }, grow);
  if (getState().ui.skewPreview) setUI({ skewPreview: null });
}

/** Turn every page by the change the panel shows on page `id` (`angle` minus that page's applied skew), on top of
 *  each page's own skew, so `id` ends at `angle` exactly as Apply would leave it. One undo step. `changed`: pages
 *  whose skew or box changed; `capped`: 1-based numbers of pages that hit the ±SKEW_MAX limit. */
export function deskewAngleAll(id: string, angle: number, grow = false): { delta: number; changed: number; total: number; capped: number[] } {
  const { pages } = getState().doc;
  const rec = pages.find((p) => p.id === id);
  const out = { delta: 0, changed: 0, total: pages.length, capped: [] as number[] };
  if (!rec) return out;
  out.delta = angle - skewOf(rec);
  const angles: Record<string, number> = {};
  pages.forEach((p, i) => {
    const t = skewOf(p) + out.delta;
    if (Math.abs(t) > SKEW_MAX + 1e-9) out.capped.push(i + 1);
    angles[p.id] = t;
  });
  const before = getState().doc;
  skewPages(angles, grow);
  const after = getState().doc;
  if (after !== before) out.changed = after.pages.filter((p, i) => p !== before.pages[i]).length;
  if (getState().ui.skewPreview) setUI({ skewPreview: null });
  return out;
}

/** Detect and straighten every page in one undo step. Pages left as they were are listed by 1-based number:
 *  `straight` needed nothing, `unclear` could not be measured (blank, a photo, no clear tilt, an error). */
export async function deskewAll(): Promise<{ done: number; total: number; straight: number[]; unclear: number[] }> {
  const pages = getState().doc.pages.slice();
  const out = { done: 0, total: pages.length, straight: [] as number[], unclear: [] as number[] };
  if (!pages.length) return out;
  setUI({ skewPreview: null });
  await task('Straightening pages…', async () => {
    const angles: Record<string, number> = {};
    let failed = false;
    for (let i = 0; i < pages.length; i++) {
      setUI({ busy: `Straightening pages… ${i + 1} of ${pages.length}` });
      await delay(0); // let the label paint and input events through
      try {
        const est = await detectPageSkew(pages[i]);
        const t = est.ok ? straightenAngle(pages[i], est) : null;
        if (t === null) out.unclear.push(i + 1);
        else if (Math.abs(t - skewOf(pages[i])) < SKEW_MIN) out.straight.push(i + 1);
        else { angles[pages[i].id] = t; out.done++; }
      } catch (e) {
        if (!failed) notifyError(e);
        failed = true;
        out.unclear.push(i + 1);
      }
    }
    if (out.done) skewPages(angles);
  });
  return out;
}

// ---- OCR --------------------------------------------------------------------
// The OCR panel is open or not (a tiny store, like Extract's). It shares the corner with Deskew and Extract.
let ocrOpen = false;
const ocrListeners = new Set<() => void>();
const setOcr = (v: boolean) => { if (ocrOpen !== v) { ocrOpen = v; ocrListeners.forEach((l) => l()); } };
export const subscribeOcr = (l: () => void) => { ocrListeners.add(l); return () => { ocrListeners.delete(l); }; };
export const isOcrOpen = () => ocrOpen;
export function openOcr() {
  if (!feature('ocr')) return;
  if (getState().ui.tool === 'deskew') closeDeskew();
  closeExtract();
  closeDecor();
  closeExportImages();
  setOcr(true);
}
export function closeOcr() { setOcr(false); }

/** Open the header & footer or watermark panel (decorActions.ts); it shares the corner with those above. */
export function openDecor(which: 'hf' | 'wm') {
  if (getState().ui.tool === 'deskew') closeDeskew();
  closeExtract();
  closeOcr();
  closeExportImages();
  startDecor(which);
}

/** Outcome of an OCR run, as 1-based page numbers. `done` got a text layer; `hadText` were skipped because they
 *  already have text; `noText` gave no words; `failed` could not be read; `notDone` were left when cancelled. */
export interface OcrResult {
  total: number; done: number[]; hadText: number[]; noText: number[]; failed: number[]; notDone: number[]; cancelled: boolean;
}

/**
 * Recognise the text of these pages (PageRec ids) and give them an invisible text layer, as one undo step: each
 * source involved is copied once with the text added (ocr.ts addTextLayer), loaded as a new source, and the
 * document's pages are repointed at it (as rewriteAll does). Pages that already have text are skipped unless
 * `force`. One tesseract worker serves the run and is kept for the next one (ocr.ts ocrEngine; the panel warms it).
 * The busy overlay offers Cancel, which stops after the current page (at once while the engine is still starting)
 * and keeps what is done. Null when there was nothing to do.
 */
export async function ocrPages(ids: string[], langs: OcrLang[], force: boolean): Promise<OcrResult | null> {
  if (!feature('ocr')) return null;
  const want = new Set(ids);
  const scope = getState().doc.pages.map((rec, i) => ({ rec, num: i + 1 })).filter((p) => want.has(p.rec.id));
  if (!scope.length) return null;
  const out: OcrResult = { total: scope.length, done: [], hadText: [], noText: [], failed: [], notDone: [], cancelled: false };
  await task('Checking pages for text…', async () => {
    // one recognition per source page, however many pages of the document show it
    const targets = new Map<string, { rec: PageRec; nums: number[] }>();
    for (const p of scope) {
      const k = `${p.rec.src}:${p.rec.index}`;
      const t = targets.get(k);
      if (t) t.nums.push(p.num); else targets.set(k, { rec: p.rec, nums: [p.num] });
    }
    const todo: { rec: PageRec; nums: number[] }[] = [];
    for (const t of targets.values()) {
      if (!force && await pageHasText(t.rec).catch(() => false)) out.hadText.push(...t.nums); else todo.push(t);
    }
    if (!todo.length) return;

    let cancelled = false;
    let stopWaiting = () => {};
    const stopped = new Promise<null>((resolve) => { stopWaiting = () => resolve(null); });
    setBusyCancel(() => { cancelled = true; stopWaiting(); setBusyCancel(null); setUI({ busy: 'Stopping after this page…' }); });
    const found = new Map<number, { index: number; nums: number[]; words: OcrWord[]; inv: Mat }[]>(); // by source
    let lease: EngineLease | null = null;
    let broken = false;
    try {
      setUI({ busy: 'Starting text recognition…' });
      try {
        const starting = ocrEngine.lease(langs, (status, p) => {
          if (!cancelled) setUI({ busy: `Starting text recognition… (${status}, ${Math.round(p * 100)}%)` });
        });
        lease = await Promise.race([starting, stopped]);
        // cancelled while the engine was starting: it goes on starting and is kept for next time
        if (!lease) void starting.then((l) => l.release(), () => {});
      } catch (e) {
        notifyError(e);
        out.failed.push(...todo.flatMap((t) => t.nums));
        return;
      }
      let reported = false;
      for (let i = 0; i < todo.length; i++) {
        if (cancelled) { out.notDone.push(...todo.slice(i).flatMap((t) => t.nums)); break; }
        const t = todo[i];
        const label = `Recognising text on page ${t.nums[0]} (${i + 1} of ${todo.length})`;
        setUI({ busy: label + '…' });
        await delay(0); // let the label paint and input events through
        try {
          const img = await renderForOcr(t.rec);
          let shown = -1;
          const words = await lease!.engine.recognize(img.image, img.dpi, (p) => {
            const pc = Math.round(p * 100);
            if (!cancelled && pc !== shown) { shown = pc; setUI({ busy: `${label}… ${pc}%` }); }
          }).catch((e) => { broken = true; throw e; });
          if (!words.length) { out.noText.push(...t.nums); continue; }
          const list = found.get(t.rec.src) ?? [];
          list.push({ index: t.rec.index, nums: t.nums, words, inv: img.inv });
          found.set(t.rec.src, list);
        } catch (e) {
          if (!reported) notifyError(e);
          reported = true;
          out.failed.push(...t.nums);
        }
      }
    } finally {
      setBusyCancel(null);
      out.cancelled = cancelled;
      lease?.release(broken);
    }
    if (!found.size) return;

    setUI({ busy: 'Adding the recognised text…' });
    await delay(0);
    const newSrc = new Map<number, number>();
    for (const [src, pages] of found) {
      const lib = await PDFDocument.load(sources[src].bytes, { updateMetadata: false });
      let any = false;
      for (const p of pages) {
        if (await addTextLayer(lib, p.index, p.words, p.inv)) { out.done.push(...p.nums); any = true; } else out.noText.push(...p.nums);
      }
      if (any) newSrc.set(src, await addSource(await lib.save({ updateFieldAppearances: false }), sources[src].name, undefined, sources[src].encrypted));
    }
    if (!newSrc.size) return;
    // Repoint every page of those sources and move their form values (one undo step). Obj.pf.src is left alone:
    // the old source stays loaded, and pdf.js font keys belong to the document they were read from.
    checkpoint();
    setDoc((d) => {
      const forms = { ...d.forms };
      for (const [k, v] of Object.entries(d.forms)) {
        const i = k.indexOf(':');
        const to = newSrc.get(Number(k.slice(0, i)));
        if (to !== undefined) forms[`${to}:${k.slice(i + 1)}`] = v;
      }
      let annots = d.annots; // source annotation marks follow (object numbers survive the save)
      for (const [from, to] of newSrc) annots = moveAnnotKeys(annots, from, to);
      return { ...d, forms, annots, pages: d.pages.map((p) => (newSrc.has(p.src) ? { ...p, src: newSrc.get(p.src)! } : p)) };
    });
    setUI({ hits: [], hit: 0 });
  });
  for (const k of ['done', 'hadText', 'noText', 'failed', 'notDone'] as const) out[k].sort((a, b) => a - b);
  return out;
}
