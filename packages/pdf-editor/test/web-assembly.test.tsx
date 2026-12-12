// What <PdfEditor> hands to pdf.js's getDocument, with and without `webAssembly={false}`, and that without
// WebAssembly the editor offers no OCR and never starts its engine (jsdom; getDocument is replaced so that its
// argument can be read, and the OCR engine is watched).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as pdfjs from 'pdfjs-dist';
import { PdfEditor, type PdfEditorProps } from '../src/index';
import { pdfjsTask } from '../src/pdf';
import { feature, hostConfig } from '../src/host';
import { isOcrOpen, openOcr, closeOcr, ocrPages } from '../src/actions';
import { ocrEngine } from '../src/ocr';
import { Ocr } from '../src/components/Ocr';
import { setDoc } from '../src/store';

vi.mock('pdfjs-dist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pdfjs-dist')>();
  return {
    ...actual,
    getDocument: vi.fn(() => ({ promise: new Promise(() => {}), destroy: vi.fn(async () => {}), onPassword: null })),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getDocument = vi.mocked(pdfjs.getDocument);
const BYTES = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]); // "%PDF-1.7"
const ASSETS = 'https://cdn.example/editor/';

/** The getDocument argument of the released editor, key for key. */
const TODAY = {
  data: BYTES,
  cMapUrl: 'https://cdn.example/editor/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: 'https://cdn.example/editor/pdfjs/standard_fonts/',
  wasmUrl: 'https://cdn.example/editor/pdfjs/wasm/',
  iccUrl: 'https://cdn.example/editor/pdfjs/iccs/',
  fontExtraProperties: true,
};

/** Mount an editor with these props, run `inside` while it is mounted, then unmount. */
async function withEditor(props: PdfEditorProps, inside: (host: HTMLElement) => Promise<void> | void) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<PdfEditor recovery={false} {...props} />); });
  try { await inside(host); } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

/** The one argument the editor passes to getDocument when it opens a document with these props. */
async function argumentFor(props: PdfEditorProps): Promise<Record<string, unknown>> {
  let arg: Record<string, unknown> = {};
  await withEditor(props, () => {
    getDocument.mockClear();
    pdfjsTask(BYTES);
    expect(getDocument).toHaveBeenCalledTimes(1);
    arg = getDocument.mock.calls[0][0] as Record<string, unknown>;
  });
  return arg;
}

test('without the prop documents are opened exactly as before', async () => {
  const arg = await argumentFor({ assets: ASSETS });
  expect(arg).toStrictEqual(TODAY);
  expect('useWasm' in arg).toBe(false);
});

test('webAssembly={true} opens them exactly as before', async () => {
  const arg = await argumentFor({ assets: ASSETS, webAssembly: true });
  expect(arg).toStrictEqual(TODAY);
  expect('useWasm' in arg).toBe(false);
});

test('webAssembly={false} adds useWasm: false and nothing else', async () => {
  expect(await argumentFor({ assets: ASSETS, webAssembly: false })).toStrictEqual({ ...TODAY, useWasm: false });
  // and a later editor without the prop is back to the default
  expect(await argumentFor({ assets: ASSETS })).toStrictEqual(TODAY);
});

test('only the boolean false switches WebAssembly off', async () => {
  for (const value of [undefined, null, 0, '', 'false', 'no']) {
    expect(await argumentFor({ assets: ASSETS, webAssembly: value as unknown as boolean })).toStrictEqual(TODAY);
  }
});

test('no host input reaches getDocument beyond the document bytes and the asset folders', async () => {
  const stray = {
    data: new Uint8Array([1, 2, 3]), url: 'https://evil.example/x.pdf', useWasm: true, worker: {}, workerSrc: 'https://evil.example/w.js',
    wasmUrl: 'https://evil.example/wasm/', isEvalSupported: true, password: 'p', fontExtraProperties: false,
  };
  for (const webAssembly of [undefined, false]) {
    const arg = await argumentFor({
      ...(stray as object),
      assets: { base: ASSETS, ...stray } as unknown as PdfEditorProps['assets'],
      features: { ...stray, ocr: true } as unknown as PdfEditorProps['features'],
      ...(webAssembly === false ? { webAssembly } : {}),
    } as PdfEditorProps);
    expect(arg).toStrictEqual(webAssembly === false ? { ...TODAY, useWasm: false } : TODAY);
  }
});

describe('OCR without WebAssembly', () => {
  const page = { id: 'p1', src: 0, index: 0, rot: 0, crop: null };
  afterEach(() => {
    closeOcr();
    setDoc((d) => ({ ...d, pages: [] }), false);
    vi.restoreAllMocks();
  });

  test('the OCR feature reads as off, also when the host turns it on', async () => {
    await withEditor({ webAssembly: false }, () => { expect(feature('ocr')).toBe(false); });
    await withEditor({ webAssembly: false, features: { ocr: true } }, () => { expect(hostConfig().features.ocr).toBe(false); });
    await withEditor({}, () => { expect(feature('ocr')).toBe(true); });
  });

  test('no OCR panel, no warm-up and no OCR run: the engine is never started', async () => {
    const warm = vi.spyOn(ocrEngine, 'warm');
    const lease = vi.spyOn(ocrEngine, 'lease');
    await withEditor({ webAssembly: false }, async () => {
      setDoc((d) => ({ ...d, pages: [page] }), false);
      // the panel component as the editor mounts it: it shows nothing, even if asked to open
      const panelHost = document.createElement('div');
      document.body.append(panelHost);
      const panelRoot = createRoot(panelHost);
      await act(async () => { panelRoot.render(<Ocr />); });
      await act(async () => { openOcr(); });
      expect(isOcrOpen()).toBe(false);
      expect(panelHost.querySelector('.ui-ocr')).toBeNull();
      expect(await ocrPages([page.id], ['eng'], true)).toBeNull();
      await act(async () => panelRoot.unmount());
      panelHost.remove();
    });
    expect(warm).not.toHaveBeenCalled();
    expect(lease).not.toHaveBeenCalled();
  });

  test('with WebAssembly the same steps open the panel and warm the engine (the check above can fail)', async () => {
    const warm = vi.spyOn(ocrEngine, 'warm').mockResolvedValue(false);
    await withEditor({}, async () => {
      setDoc((d) => ({ ...d, pages: [page] }), false);
      const panelHost = document.createElement('div');
      document.body.append(panelHost);
      const panelRoot = createRoot(panelHost);
      await act(async () => { panelRoot.render(<Ocr />); });
      await act(async () => { openOcr(); });
      expect(isOcrOpen()).toBe(true);
      expect(panelHost.querySelector('.ui-ocr')).not.toBeNull();
      await act(async () => panelRoot.unmount());
      panelHost.remove();
    });
    expect(warm).toHaveBeenCalled();
  });
});
