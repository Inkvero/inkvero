// Where the runtime files live that are too large to bundle: the pdf.js worker and its data folders, the editor's
// Liberation fonts and the OCR engine. A host copies them next to its pages (`npx inkvero-copy-assets <dir>`) and
// tells the component where they are; nothing is fetched from a CDN.

/** Locations of the runtime files. Every URL may be absolute or relative to the page (`document.baseURI`). */
export interface InkveroAssets {
  /** Folder that holds everything below, laid out as `inkvero-copy-assets` writes it. Default: `"inkvero/"`. */
  base?: string;
  /** pdf.js folder: `pdf.worker.min.mjs`, `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/`. Default: `base + "pdfjs/"`. */
  pdfjs?: string;
  /** The pdf.js worker script. Default: `pdfjs + "pdf.worker.min.mjs"`. */
  pdfjsWorker?: string;
  /** Editor only: the Liberation fonts. Default: `base + "fonts/"`. */
  fonts?: string;
  /** Editor only: the OCR engine (`worker.min.js`, `core/`, `lang/`). Default: `base + "ocr/"`. */
  ocr?: string;
}

/** Asset locations as absolute URLs, each folder ending in a slash. */
export interface ResolvedAssets {
  pdfjs: string;
  pdfjsWorker: string;
  fonts: string;
  ocr: string;
}

export const DEFAULT_ASSET_BASE = 'inkvero/';

const pageBase = (): string | undefined =>
  typeof document !== 'undefined' && document.baseURI ? document.baseURI : undefined;

/** Absolute URL of `url` against the page; left as it is where there is no page (Node) or it cannot be parsed. */
function absolute(url: string): string {
  const base = pageBase();
  try { return base ? new URL(url, base).href : url; } catch { return url; }
}
const folder = (url: string) => (url.endsWith('/') ? url : url + '/');

/** Fill in the defaults: a string is taken as `base`. */
export function resolveAssets(input?: string | InkveroAssets | null): ResolvedAssets {
  const a: InkveroAssets = typeof input === 'string' ? { base: input } : input ?? {};
  const base = folder(a.base ?? DEFAULT_ASSET_BASE);
  const pdfjs = folder(absolute(a.pdfjs ?? base + 'pdfjs/'));
  return {
    pdfjs,
    pdfjsWorker: absolute(a.pdfjsWorker ?? pdfjs + 'pdf.worker.min.mjs'),
    fonts: folder(absolute(a.fonts ?? base + 'fonts/')),
    ocr: folder(absolute(a.ocr ?? base + 'ocr/')),
  };
}

/** The subset of pdf.js `getDocument` parameters that point at the asset folders. */
export interface PdfjsAssetParams {
  cMapUrl: string;
  cMapPacked: boolean;
  standardFontDataUrl: string;
  wasmUrl: string;
  iccUrl: string;
}
export function pdfjsAssetParams(a: ResolvedAssets): PdfjsAssetParams {
  return {
    cMapUrl: a.pdfjs + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: a.pdfjs + 'standard_fonts/', wasmUrl: a.pdfjs + 'wasm/', iccUrl: a.pdfjs + 'iccs/',
  };
}

/** pdf.js keeps one worker location per page. The first component to load a document sets it, unless the host
 *  set `GlobalWorkerOptions.workerSrc` (or `workerPort`) itself. */
export function ensureWorker(options: { workerSrc: string; workerPort?: unknown }, a: ResolvedAssets): void {
  if (!options.workerSrc && !options.workerPort) options.workerSrc = a.pdfjsWorker;
}
