// Import-time and first-render checks of <PdfViewer> (jsdom; pages are not rendered here: no canvas).
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { PdfViewer, type PdfViewerHandle } from '../src/index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('renders to a string without a document', () => {
  const html = renderToString(<PdfViewer />);
  expect(html).toContain('inkvero inkvero-viewer');
  expect(html).toContain('No document.');
});

test('mounts, shows the chosen toolbar items, and attaches no global key handlers', async () => {
  const added: string[] = [];
  const spy = vi.spyOn(window, 'addEventListener').mockImplementation(function (this: Window, type: string) { added.push(type); });
  const host = document.createElement('div');
  document.body.append(host);
  const ref = createRef<PdfViewerHandle>();
  const root = createRoot(host);
  await act(async () => { root.render(<PdfViewer ref={ref} toolbar={['pages', 'search']} className="mine" style={{ height: 300 }} />); });
  const el = host.firstElementChild as HTMLElement;
  expect(el.className).toBe('inkvero inkvero-viewer mine');
  expect(el.style.height).toBe('300px');
  expect(host.querySelector('[aria-label="Search text"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Print"]')).toBeNull();
  expect(ref.current?.getPageCount()).toBe(0);
  expect(ref.current?.getCurrentPage()).toBe(0);
  expect(added.filter((t) => t === 'keydown' || t === 'paste' || t === 'drop')).toEqual([]);
  await act(async () => root.unmount());
  spy.mockRestore();
  host.remove();
});

test('two viewers on one page keep their own state', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<><PdfViewer toolbar={false} /><PdfViewer sidebar={false} /></>); });
  expect(host.querySelectorAll('.inkvero-viewer')).toHaveLength(2);
  expect(host.querySelectorAll('.inkvero-viewer .ui-topbar')).toHaveLength(1);
  await act(async () => root.unmount());
  host.remove();
});
