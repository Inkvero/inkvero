// Saving and printing a finished PDF in the browser, shared by the viewer and the editor.

/** Save `blob` as a download named `filename`. `parent` holds the temporary link (default: document.body). */
export function saveBlob(blob: Blob, filename: string, parent?: HTMLElement | null): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  (parent ?? document.body).appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A PDF as a Blob (the bytes are not copied). */
export const pdfBlobOf = (bytes: Uint8Array): Blob =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });

/** What went wrong in readInput or printPdf, for callers that show their own text (the message stays English). */
export type FileErrorCode = 'http' | 'input' | 'print-not-loaded' | 'print-blocked';

/** An Error with a `code` (and the HTTP `status` for `http`). */
export interface FileError extends Error { code: FileErrorCode; status?: number }

// an Error with a code (FileError)
const fileError = (message: string, code: FileErrorCode, status?: number): FileError =>
  Object.assign(new Error(message), status === undefined ? { code } : { code, status });

let printFrame: { el: HTMLIFrameElement; url: string } | null = null;

/** Print a PDF through the browser's own PDF viewer in a hidden frame. Rejects when the frame does not load; the
 *  print dialog itself opens a moment later (print() blocks in some browsers). `onBlocked` is told when the browser
 *  refuses to print from the frame. */
// `title`: the hidden frame's title.
export async function printPdf(blob: Blob, onBlocked: (e: Error) => void, parent?: HTMLElement | null, title = 'Print'): Promise<void> {
  const url = URL.createObjectURL(blob);
  // The previous frame must outlive its print dialog, so it is only discarded now.
  if (printFrame) { printFrame.el.remove(); URL.revokeObjectURL(printFrame.url); }
  const el = document.createElement('iframe');
  el.className = 'ui-print-frame';
  el.title = title;
  el.tabIndex = -1;
  el.setAttribute('aria-hidden', 'true');
  printFrame = { el, url };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(fileError('The print preview did not load. Download the PDF and print it instead.', 'print-not-loaded')), 20_000);
    el.onload = () => { clearTimeout(timer); resolve(); };
    el.src = url;
    (parent ?? document.body).appendChild(el);
  });
  setTimeout(() => {
    try {
      el.contentWindow!.focus();
      el.contentWindow!.print();
    } catch {
      onBlocked(fileError('This browser blocked printing. Download the PDF and print it instead.', 'print-blocked'));
    }
  }, 100);
}

/** Bytes of whatever a host passes as a document: a File or Blob, an ArrayBuffer or typed array, or a URL to fetch. */
export type PdfInput = File | Blob | ArrayBuffer | ArrayBufferView | string | URL;

export async function readInput(input: PdfInput, signal?: AbortSignal): Promise<Uint8Array> {
  if (typeof input === 'string' || input instanceof URL) {
    const r = await fetch(input, signal ? { signal } : undefined);
    if (!r.ok) throw fileError(`Could not load ${String(input)} (HTTP ${r.status}).`, 'http', r.status);
    return new Uint8Array(await r.arrayBuffer());
  }
  if (input instanceof Blob) return new Uint8Array(await input.arrayBuffer());
  if (input instanceof ArrayBuffer) return new Uint8Array(input.slice(0));
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer);
  throw fileError('Unsupported document input.', 'input');
}

/** A file name for an input: the File's own, the last part of a URL, or `fallback`. */
export function nameOf(input: PdfInput, fallback = 'document.pdf'): string {
  if (typeof File !== 'undefined' && input instanceof File && input.name) return input.name;
  if (typeof input === 'string' || input instanceof URL) {
    try {
      const last = decodeURIComponent(new URL(String(input), 'http://x/').pathname.split('/').pop() ?? '');
      if (last) return last;
    } catch { /* fall through */ }
  }
  return fallback;
}
