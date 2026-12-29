// Changes of the file prop and of the props that reopen it (jsdom): a file cleared and then set again opens again,
// and a change of the name, the assets or the WebAssembly setting with the same file opens it exactly once more. pdf.js
// is replaced by a fake whose destroyed documents refuse page requests, as pdf.js does.
import { act, createRef, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PdfViewer, type PdfViewerHandle, type PdfViewerProps } from '../src/index';

let opened = 0;
let destroyed = 0;
function fakePdf(pageCount: number) {
  let dead = false;
  const page = (n: number) => ({
    pageNumber: n, view: [0, 0, 600, 800], rotate: 0,
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale, height: 800 * scale, scale, rotation: 0, transform: [scale, 0, 0, -scale, 0, 800 * scale],
      rawDims: { pageWidth: 600, pageHeight: 800 }, convertToViewportPoint: (x: number, y: number) => [x * scale, (800 - y) * scale],
    }),
    getTextContent: async () => ({ items: [], styles: {} }),
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
    getAnnotations: async () => [],
    cleanup: () => {},
  });
  return {
    numPages: pageCount,
    loadingTask: { destroy: async () => { if (!dead) destroyed++; dead = true; } },
    getMetadata: async () => ({ info: {} }),
    getOutline: async () => null,
    getDestination: async () => null,
    getPageIndex: async () => 0,
    // a destroyed pdf.js document has no transport any more: the call throws at once
    getPage: (n: number) => {
      if (dead) throw new TypeError("Cannot read properties of null (reading 'sendWithPromise')");
      return Promise.resolve(page(n));
    },
  };
}

vi.mock('pdfjs-dist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pdfjs-dist')>();
  class TextLayer { textDivs: HTMLElement[] = []; render() { return Promise.resolve(); } cancel() {} }
  return {
    ...actual,
    TextLayer,
    getDocument: (arg: { data: Uint8Array }) => {
      opened++;
      const promise = Promise.resolve(fakePdf(arg.data[0]));
      return { promise, destroy: async () => {}, onPassword: null };
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoObserver { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoObserver;
(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = NoObserver;
HTMLCanvasElement.prototype.getContext = (() => null) as never;
Element.prototype.scrollIntoView = function scrollIntoView() {};

const tick = () => act(async () => { await new Promise((r) => setImmediate(r)); });
const A = new Uint8Array([3, 37, 80, 68, 70]); // the first byte is the fake's page count
const B = new Uint8Array([5, 37, 80, 68, 70]);

async function mount(strict: boolean) {
  const host = document.createElement('div');
  document.body.append(host);
  const ref = createRef<PdfViewerHandle>();
  const root = createRoot(host);
  const loads: number[] = [];
  const errors: unknown[] = [];
  const uncaught: unknown[] = [];
  const onWindowError = (e: ErrorEvent) => { uncaught.push(e.error); e.preventDefault(); };
  window.addEventListener('error', onWindowError);
  const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { uncaught.push(a[0]); });
  const render = async (props: Partial<PdfViewerProps>) => {
    const el = (
      <PdfViewer ref={ref} assets="https://cdn.example/v/" sidebar={false} {...props}
        onDocumentLoad={(d) => loads.push(d.pageCount)} onError={(e) => errors.push(e)} />
    );
    await act(async () => { root.render((strict ? <StrictMode>{el}</StrictMode> : el) as ReactNode); });
    for (let k = 0; k < 10; k++) await tick();
  };
  const mounted = () => host.querySelector('.inkvero-viewer') !== null && ref.current !== null;
  const unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
    window.removeEventListener('error', onWindowError);
    spy.mockRestore();
  };
  return { ref, loads, errors, uncaught, render, mounted, unmount };
}

describe.each([false, true])('document changes (StrictMode %s)', (strict) => {
  beforeEach(() => { opened = 0; destroyed = 0; });

  test('the same file again after clearing it opens again', async () => {
    const v = await mount(strict);
    await v.render({ file: A });
    expect(v.loads).toEqual([3]);
    await v.render({ file: null });
    await v.render({ file: A });
    expect(v.uncaught).toEqual([]);
    expect(v.errors).toEqual([]);
    expect(v.mounted()).toBe(true);
    expect(v.loads).toEqual([3, 3]);
    expect(v.ref.current?.getPageCount()).toBe(3);
    await v.unmount();
  });

  test('another file after clearing opens it', async () => {
    const v = await mount(strict);
    await v.render({ file: A });
    await v.render({ file: null });
    await v.render({ file: B });
    expect(v.uncaught).toEqual([]);
    expect(v.errors).toEqual([]);
    expect(v.mounted()).toBe(true);
    expect(v.loads).toEqual([3, 5]);
    expect(v.ref.current?.getPageCount()).toBe(5);
    await v.unmount();
  });

  test.each([
    ['fileName', { fileName: 'other.pdf' }],
    ['assets', { assets: 'https://cdn.example/w/' }],
    ['webAssembly', { webAssembly: false }],
  ] as const)('a change of %s with the same file opens it exactly once more', async (_, change) => {
    const v = await mount(strict);
    await v.render({ file: A });
    expect(v.loads).toEqual([3]);
    const before = destroyed;
    await v.render({ file: A, ...change });
    expect(v.uncaught).toEqual([]);
    expect(v.errors).toEqual([]);
    expect(v.mounted()).toBe(true);
    expect(v.loads).toEqual([3, 3]);
    expect(destroyed - before).toBe(1); // the earlier load is closed
    expect(v.ref.current?.getPageCount()).toBe(3);
    await v.unmount();
  });
});
