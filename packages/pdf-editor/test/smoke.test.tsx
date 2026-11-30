// Import-time and first-render checks of <PdfEditor> (jsdom; no document is opened here: no canvas, no worker).
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { PdfEditor, type PdfEditorHandle } from '../src/index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('renders the open screen to a string', () => {
  const html = renderToString(<PdfEditor recovery={false} />);
  expect(html).toContain('inkvero inkvero-editor');
  expect(html).toContain('Open PDF');
});

test('mounts inside its container, leaves the page title alone, and exposes its handle', async () => {
  document.title = 'Host page';
  const host = document.createElement('div');
  document.body.append(host);
  const ref = createRef<PdfEditorHandle>();
  const root = createRoot(host);
  await act(async () => { root.render(<PdfEditor ref={ref} recovery={false} className="mine" />); });
  const el = host.firstElementChild as HTMLElement;
  expect(el.className).toBe('inkvero inkvero-editor mine');
  expect(el.querySelector('.ui-welcome')).not.toBeNull();
  expect(document.title).toBe('Host page');
  expect(ref.current?.isDirty()).toBe(false);
  expect(typeof ref.current?.getPdf).toBe('function');
  await expect(ref.current!.getPdf()).rejects.toThrow(/No document/);
  await act(async () => root.unmount());
  host.remove();
});

test('feature switches hide entry points', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<PdfEditor recovery={false} features={{ open: false, print: false }} />); });
  expect(host.textContent).not.toContain('Open PDF');
  expect(host.querySelector('[aria-label="Print"]')).toBeNull();
  await act(async () => { root.render(<PdfEditor recovery={false} />); });
  expect(host.textContent).toContain('Open PDF');
  expect(host.querySelector('[aria-label="Print"]')).not.toBeNull();
  await act(async () => root.unmount());
  host.remove();
});
