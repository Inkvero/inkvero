// What <PdfViewer> hands to pdf.js's getDocument, with and without `webAssembly={false}` (jsdom; getDocument is
// replaced so that its argument can be read; nothing is rendered).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as pdfjs from 'pdfjs-dist';
import { PdfViewer, type PdfViewerProps } from '../src/index';

vi.mock('pdfjs-dist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pdfjs-dist')>();
  return {
    ...actual,
    // a loading task that never settles: the viewer stays in its loading state
    getDocument: vi.fn(() => ({ promise: new Promise(() => {}), destroy: vi.fn(async () => {}), onPassword: null })),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getDocument = vi.mocked(pdfjs.getDocument);
const BYTES = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]); // "%PDF-1.7"
const ASSETS = 'https://cdn.example/viewer/';

/** The getDocument argument of the released viewer, key for key. */
const TODAY = {
  data: BYTES,
  cMapUrl: 'https://cdn.example/viewer/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: 'https://cdn.example/viewer/pdfjs/standard_fonts/',
  wasmUrl: 'https://cdn.example/viewer/pdfjs/wasm/',
  iccUrl: 'https://cdn.example/viewer/pdfjs/iccs/',
};

/** Mount a viewer with these props and return the one argument it passed to getDocument. */
async function argumentFor(props: PdfViewerProps): Promise<Record<string, unknown>> {
  getDocument.mockClear();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<PdfViewer {...props} />); });
  await act(async () => root.unmount());
  host.remove();
  expect(getDocument).toHaveBeenCalledTimes(1);
  return getDocument.mock.calls[0][0] as Record<string, unknown>;
}

test('without the prop the document is opened exactly as before', async () => {
  const arg = await argumentFor({ file: BYTES, assets: ASSETS });
  expect(arg).toStrictEqual(TODAY);
  expect('useWasm' in arg).toBe(false);
});

test('webAssembly={true} opens it exactly as before', async () => {
  const arg = await argumentFor({ file: BYTES, assets: ASSETS, webAssembly: true });
  expect(arg).toStrictEqual(TODAY);
  expect('useWasm' in arg).toBe(false);
});

test('webAssembly={false} adds useWasm: false and nothing else', async () => {
  const arg = await argumentFor({ file: BYTES, assets: ASSETS, webAssembly: false });
  expect(arg).toStrictEqual({ ...TODAY, useWasm: false });
});

test('only the boolean false switches WebAssembly off', async () => {
  for (const value of [undefined, null, 0, '', 'false', 'no']) {
    const arg = await argumentFor({ file: BYTES, assets: ASSETS, webAssembly: value as unknown as boolean });
    expect(arg).toStrictEqual(TODAY);
  }
});

test('no host input reaches getDocument beyond the document bytes and the asset folders', async () => {
  const stray = {
    data: new Uint8Array([1, 2, 3]), url: 'https://evil.example/x.pdf', useWasm: true, worker: {}, workerSrc: 'https://evil.example/w.js',
    wasmUrl: 'https://evil.example/wasm/', isEvalSupported: true, password: 'p', disableFontFace: true,
  };
  for (const webAssembly of [undefined, false]) {
    const arg = await argumentFor({
      ...(stray as object),
      file: BYTES,
      assets: { base: ASSETS, ...stray } as unknown as PdfViewerProps['assets'],
      ...(webAssembly === false ? { webAssembly } : {}),
    } as PdfViewerProps);
    expect(arg).toStrictEqual(webAssembly === false ? { ...TODAY, useWasm: false } : TODAY);
  }
});
