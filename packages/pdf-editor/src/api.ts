// The public types of @inkvero/pdf-editor.
import type { CSSProperties } from 'react';
import type { InkveroAssets } from '@inkvero/core/assets';
import type { PdfInput } from '@inkvero/core/files';

export type { InkveroAssets, PdfInput };

/** Entry points that can be hidden. Every one is shown unless set to `false`. */
export interface EditorFeatures {
  /** Open, New, Add pages, and dropping files on the editor. */
  open?: boolean;
  /** Print. */
  print?: boolean;
  /** OCR (Pages tab). */
  ocr?: boolean;
  /** Certificate signatures: Download signed… and the Signed chip. */
  sign?: boolean;
  /** Handwritten signature pictures (Insert tab). */
  signature?: boolean;
  /** Redaction (Insert tab). */
  redact?: boolean;
  /** Deskew (Pages tab). */
  deskew?: boolean;
  /** Headers, footers, page numbers and watermark (Pages tab). */
  decor?: boolean;
  /** Extract and split pages (Pages tab). */
  extract?: boolean;
  /** Download with password… */
  protect?: boolean;
  /** Download reduced size… */
  reduce?: boolean;
  /** Export as images… */
  exportImages?: boolean;
}

/** A document the editor has opened or created. */
export interface EditorDocumentInfo {
  /** File name shown in the editor. */
  name: string;
  pageCount: number;
}

export interface PdfEditorProps {
  /** The document to open. Without one the editor shows its open / new screen. A new value opens that document
   *  (unsaved changes to the current one are dropped: check `isDirty()` first if that matters). */
  file?: PdfInput | null;
  /** Name for `file` when it carries none (an ArrayBuffer, a Uint8Array, a Blob). Default: from the File or URL. */
  fileName?: string;
  /** Where the runtime files are (pdf.js worker and data, fonts, OCR). A string is a base folder. Default `"inkvero/"`
   *  relative to the page. See `inkvero-copy-assets`. */
  assets?: string | InkveroAssets;
  /** Entry points to hide. */
  features?: EditorFeatures;
  /** When given, Download hands the saved bytes here instead of saving a file in the browser. */
  onSave?: (bytes: Uint8Array, name: string) => void | Promise<void>;
  /** The document gained or lost unsaved changes. */
  onChange?: (dirty: boolean) => void;
  /** A document was opened or created. */
  onDocumentLoad?: (info: EditorDocumentInfo) => void;
  /** Something failed (the editor also shows it). */
  onError?: (error: Error) => void;
  /** Keyboard shortcuts (Ctrl/Cmd+S, O, P, Z, …) and paste also act while focus is on the page body rather than in
   *  the editor. Default `true`; with `false` they act only while focus is inside the editor. */
  globalShortcuts?: boolean;
  /** Ask before the browser leaves the page while there are unsaved changes. Default `true`. */
  warnOnUnload?: boolean;
  /** With `false` the editor never compiles WebAssembly: pdf.js uses its JavaScript decoders, and OCR (which exists
   *  only as WebAssembly) is removed as with `features={{ ocr: false }}`. Default `true`. */
  webAssembly?: boolean;
  /** Keep a recovery copy of unsaved work in the browser (IndexedDB) and offer it after a reload. Default `true`. */
  recovery?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** The imperative handle (`ref`) of <PdfEditor>. */
export interface PdfEditorHandle {
  /** Open a document, replacing the current one without asking. */
  open(file: PdfInput, fileName?: string): Promise<void>;
  /** The document as Download would save it (pending redactions are applied first, as Download does). */
  getPdf(): Promise<Uint8Array>;
  /** There are changes since the document was opened or last saved. */
  isDirty(): boolean;
  undo(): void;
  redo(): void;
}
