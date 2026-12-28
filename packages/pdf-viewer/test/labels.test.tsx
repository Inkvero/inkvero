// The labels prop and the error codes in jsdom: how labels fall back, that a change of labels shows everywhere, the
// password text's bold file name, the code, details and cause of every error given to onError, and that without
// labels the first render is the released one. pdf.js is replaced by a small fake document (no canvas here).
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist';
import {
  defaultViewerLabels, PdfViewer, ViewerError, type PdfViewerProps, type ViewerErrorCode, type ViewerLabels,
} from '../src/index';
import { resolveLabels } from '../src/labels';
import { RELEASED_RENDER } from './released-render';

// ---- a fake pdf.js --------------------------------------------------------------------------------------------
interface FakeOptions {
  pages?: number;
  /** getDocument's promise rejects with this. */
  reject?: unknown;
  /** Ask for a password first. */
  password?: boolean;
  /** What a page's render does: a rejection reason, or nothing (resolves). */
  render?: (page: number) => unknown;
  outline?: unknown[];
  annots?: unknown[];
}
const fake: { options: FakeOptions; renders: number[] } = { options: {}, renders: [] };

function fakePage(n: number) {
  const vp = (scale: number) => ({
    width: 600 * scale, height: 800 * scale, transform: [scale, 0, 0, -scale, 0, 800 * scale],
    rawDims: { pageWidth: 600, pageHeight: 800 },
    convertToViewportPoint: (x: number, y: number) => [x * scale, (800 - y) * scale],
  });
  return {
    pageNumber: n, view: [0, 0, 600, 800],
    getViewport: ({ scale }: { scale: number }) => vp(scale),
    getTextContent: async () => ({ items: [{ str: 'alpha beta', transform: [10, 0, 0, 10, 40, 700], width: 50, height: 10, hasEOL: false }], styles: {} }),
    getAnnotations: async () => fake.options.annots ?? [],
    render: () => {
      fake.renders.push(n);
      const reason = fake.options.render?.(n);
      return { promise: reason === undefined ? Promise.resolve() : Promise.reject(reason), cancel: () => {} };
    },
  };
}

vi.mock('pdfjs-dist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pdfjs-dist')>();
  class TextLayer { textDivs: HTMLElement[] = []; render() { return Promise.resolve(); } cancel() {} }
  return {
    ...actual,
    TextLayer,
    getDocument: vi.fn(() => {
      let settle!: (v: unknown) => void, fail!: (e: unknown) => void;
      const promise = new Promise((res, rej) => { settle = res; fail = rej; });
      promise.catch(() => {});
      const pages = Array.from({ length: fake.options.pages ?? 3 }, (_, i) => fakePage(i + 1));
      const doc = {
        numPages: pages.length,
        getPage: async (n: number) => pages[n - 1],
        getOutline: async () => fake.options.outline ?? null,
        getMetadata: async () => ({ info: {} }),
        getDestination: async () => null,
        getPageIndex: async () => 0,
        loadingTask: { destroy: async () => {} },
      };
      const task = {
        promise,
        onPassword: null as null | ((update: (pw: string) => void, reason: number) => void),
        destroy: vi.fn(async () => { fail(Object.assign(new Error('Worker was destroyed'), { name: 'AbortException' })); }),
      };
      queueMicrotask(() => {
        const o = fake.options;
        if (o.reject !== undefined) { fail(o.reject); return; }
        if (o.password) {
          const ask = (reason: number) => task.onPassword?.((pw) => { if (pw === 'right') settle(doc); else ask(actual.PasswordResponses.INCORRECT_PASSWORD); }, reason);
          ask(actual.PasswordResponses.NEED_PASSWORD);
          return;
        }
        settle(doc);
      });
      return task;
    }),
  };
});

// ---- jsdom stand-ins ------------------------------------------------------------------------------------------
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class Observer { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext'];
Element.prototype.scrollIntoView = () => {};

beforeEach(() => { fake.options = {}; fake.renders = []; vi.mocked(pdfjs.getDocument).mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// ---- label sets -----------------------------------------------------------------------------------------------
const KEYS = Object.keys(defaultViewerLabels) as (keyof ViewerLabels)[];
const isFn = (k: keyof ViewerLabels) => typeof defaultViewerLabels[k] === 'function';
/** Every string value ⟦<tag>:<key>⟧, every function (...a) => '⟦<tag>:<key>|' + a.join('|') + '⟧'. */
function markers(tag = 'k'): ViewerLabels {
  return Object.fromEntries(KEYS.map((k) => [k, isFn(k) ? (...a: unknown[]) => `⟦${tag}:${k}|${a.join('|')}⟧` : `⟦${tag}:${k}⟧`])) as unknown as ViewerLabels;
}
/** Sample arguments by the name of each function key's parameters. */
const SAMPLE: Record<string, unknown[]> = {};
for (const k of KEYS) {
  const f = defaultViewerLabels[k];
  if (typeof f !== 'function') continue;
  const names = /\(([^)]*)\)/.exec(String(f))![1].split(',').map((s) => s.trim().replace(/:.*/, '')).filter(Boolean);
  SAMPLE[k] = names.map((n) => ({ shortcut: 'Ctrl+F', percent: 125, total: 12, current: 3, name: 'report.pdf', page: 3, count: 5, time: Date.UTC(2026, 11, 3, 12), address: 'https://example.com/a.pdf', status: 404, reason: 'Invalid PDF structure.' } as Record<string, unknown>)[n]);
}
const call = (l: ViewerLabels, k: keyof ViewerLabels): string => {
  const v = l[k];
  return typeof v === 'function' ? (v as (...a: unknown[]) => string)(...SAMPLE[k]) : v;
};

// ---- mounting -------------------------------------------------------------------------------------------------
interface Mounted { host: HTMLElement; root: Root; errors: ViewerError[]; render: (p: Partial<PdfViewerProps>) => Promise<void>; unmount: () => Promise<void> }
async function mount(props: Partial<PdfViewerProps>): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const errors: ViewerError[] = [];
  let current: Partial<PdfViewerProps> = props;
  const render = async (p: Partial<PdfViewerProps>) => {
    current = { ...current, ...p };
    const el: ReactElement = <PdfViewer {...current} onError={(e) => errors.push(e)} />;
    await act(async () => { root.render(el); });
  };
  await render({});
  return { host, root, errors, render, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}
/** Let promises and short timers run until `cond` holds. */
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}
const BYTES = new Uint8Array([37, 80, 68, 70]);
const ready = (m: Mounted) => until(() => !!m.host.querySelector('.ui-pages'));

/** Every text and shown attribute under `el`, as one list. */
function shown(el: Element): string[] {
  const out: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) { if (/\S/.test((n as Text).data)) out.push((n as Text).data); return; }
    if (n.nodeType !== 1) return;
    for (const a of ['title', 'placeholder', 'aria-label', 'alt']) { const v = (n as Element).getAttribute(a); if (v) out.push(v); }
    n.childNodes.forEach(walk);
  };
  walk(el);
  return out;
}
const strip = (s: string) => { let t = s, prev; do { prev = t; t = t.replace(/⟦[^⟦⟧]*⟧/g, ''); } while (t !== prev); return t; };

// ---- what every error given to onError must be -----------------------------------------------------------------
function checkError(e: ViewerError, code: ViewerErrorCode, cause?: { value: unknown }): void {
  expect(e).toBeInstanceOf(ViewerError);
  expect(e).toBeInstanceOf(Error);
  expect(e.name).toBe('Error');
  expect(e.code).toBe(code);
  expect(e.details).toBeTypeOf('object');
  for (const [k, v] of Object.entries(e.details)) {
    expect(['status', 'page', 'reason']).toContain(k);
    if (k === 'reason') expect(['input', 'not-loaded', 'failed']).toContain(v);
    else { expect(v).toBeTypeOf('number'); expect(Number.isInteger(v)).toBe(true); }
  }
  if (cause) expect(e.cause).toBe(cause.value);
  else expect('cause' in e).toBe(false);
  const free = cause && (cause.value instanceof Error ? cause.value.message : String(cause.value));
  if (free) expect(JSON.stringify(e.details)).not.toContain(free);
}

// =================================================================================================================
describe('resolveLabels: fallback to the English default', () => {
  test('nothing given: the defaults', () => {
    for (const k of KEYS) expect(call(resolveLabels(undefined), k)).toBe(call(defaultViewerLabels, k));
  });
  test('a usable text or function is used', () => {
    const m = resolveLabels(markers());
    for (const k of KEYS) expect(call(m, k)).toMatch(new RegExp(`^⟦k:${k}`));
  });
  const bad: [string, unknown][] = [['undefined', undefined], ['empty', ''], ['spaces', '  \n\t'], ['a number', 5], ['null', null], ['an object', {}]];
  for (const [what, value] of bad) {
    test(`${what} for every key falls back`, () => {
      const l = resolveLabels(Object.fromEntries(KEYS.map((k) => [k, value])) as Partial<ViewerLabels>);
      for (const k of KEYS) expect(call(l, k)).toBe(call(defaultViewerLabels, k));
    });
  }
  test('a function where a text is expected falls back', () => {
    const l = resolveLabels(Object.fromEntries(KEYS.filter((k) => !isFn(k)).map((k) => [k, () => 'x'])) as Partial<ViewerLabels>);
    for (const k of KEYS) expect(call(l, k)).toBe(call(defaultViewerLabels, k));
  });
  test('a text where a function is expected falls back', () => {
    const l = resolveLabels(Object.fromEntries(KEYS.filter(isFn).map((k) => [k, 'plain'])) as Partial<ViewerLabels>);
    for (const k of KEYS) expect(call(l, k)).toBe(call(defaultViewerLabels, k));
  });
  const badFns: [string, () => unknown][] = [
    ['throws', () => { throw new Error('no'); }], ['returns a number', () => 7], ['returns undefined', () => undefined],
    ['returns an empty string', () => ''], ['returns spaces', () => '   '], ['returns an object', () => ({ toString: () => 'x' })],
  ];
  for (const [what, fn] of badFns) {
    test(`a function that ${what} falls back`, () => {
      const l = resolveLabels(Object.fromEntries(KEYS.filter(isFn).map((k) => [k, fn])) as Partial<ViewerLabels>);
      for (const k of KEYS) expect(call(l, k)).toBe(call(defaultViewerLabels, k));
    });
  }
  test('unknown keys are ignored', () => {
    const l = resolveLabels({ nonsense: 'x' } as Partial<ViewerLabels>);
    expect('nonsense' in l).toBe(false);
  });
});

describe('unusable labels show the English default in place', () => {
  const allBad = () => Object.fromEntries(KEYS.map((k) => [k, isFn(k) ? () => '' : '  '])) as Partial<ViewerLabels>;
  const scenes: [string, Partial<PdfViewerProps>, (m: Mounted) => Promise<void>][] = [
    ['empty', {}, async () => {}],
    ['document with thumbnails', { file: BYTES }, ready],
    ['bookmarks', { file: BYTES, sidebar: 'bookmarks' }, (m) => until(() => /bookmarks/.test(m.host.textContent ?? ''))],
    ['comments', { file: BYTES, sidebar: 'comments' }, (m) => until(() => /comment/.test(m.host.textContent ?? ''))],
    ['error', { file: {} as unknown as Uint8Array }, (m) => until(() => !!m.host.querySelector('[role=alert]'))],
  ];
  for (const [name, props, wait] of scenes) {
    test(name, async () => {
      fake.options = { annots: [{ id: '1', subtype: 'Square', rect: [10, 10, 50, 50], modificationDate: 'D:20261203120000Z' }] };
      const a = await mount(props); await wait(a);
      const b = await mount({ ...props, labels: allBad() }); await wait(b);
      expect(shown(b.host)).toEqual(shown(a.host));
      await a.unmount(); await b.unmount();
    });
  }
});

describe('labels changed while mounted show after the next render', () => {
  const noFirstSet = (m: Mounted) => {
    const all = shown(m.host).join('\n');
    expect(all).not.toContain('⟦k:');
    expect(all).toContain('⟦k2:');
  };
  test('toolbar, empty state', async () => {
    const m = await mount({ labels: markers() });
    expect(shown(m.host).join('')).toContain('⟦k:noDocument⟧');
    await m.render({ labels: markers('k2') });
    noFirstSet(m); expect(shown(m.host).join('')).toContain('⟦k2:noDocument⟧');
    await m.unmount();
  });
  test('loading', async () => {
    const m = await mount({ file: 'https://example.com/held.pdf', labels: markers() });
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    expect(m.host.textContent).toContain('⟦k:opening|held.pdf⟧');
    await m.render({ labels: markers('k2') });
    expect(m.host.textContent).toContain('⟦k2:opening|held.pdf⟧');
    noFirstSet(m);
    await m.unmount();
  });
  test('password prompt (with its live status) and locked', async () => {
    fake.options = { password: true };
    const m = await mount({ file: BYTES, labels: markers() });
    await until(() => !!m.host.querySelector('.ui-password'));
    const input = m.host.querySelector<HTMLInputElement>('.ui-password input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'wrong');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { m.host.querySelector<HTMLFormElement>('.ui-password')!.requestSubmit(); });
    await until(() => (m.host.querySelector('.ui-password [role=status]')?.textContent ?? '') !== '');
    expect(m.host.querySelector('.ui-password [role=status]')!.textContent).toBe('⟦k:passwordWrong⟧');
    await m.render({ labels: markers('k2') });
    noFirstSet(m);
    expect(m.host.querySelector('.ui-password [role=status]')!.textContent).toBe('⟦k2:passwordWrong⟧');
    expect(m.errors).toHaveLength(0); // never while the prompt is open
    await act(async () => { m.host.querySelector<HTMLButtonElement>('.ui-password button[type=button]')!.click(); });
    await until(() => !!m.host.querySelector('.ui-viewer-empty'));
    expect(m.host.querySelector('.ui-viewer-empty')!.textContent).toBe('⟦k2:locked|⟦k2:untitled⟧⟧');
    await m.render({ labels: markers('k3') });
    expect(m.host.querySelector('.ui-viewer-empty')!.textContent).toBe('⟦k3:locked|⟦k3:untitled⟧⟧');
    await m.unmount();
  });
  test('error', async () => {
    const m = await mount({ file: {} as unknown as Uint8Array, labels: markers() });
    await until(() => !!m.host.querySelector('[role=alert]'));
    expect(m.host.querySelector('[role=alert]')!.textContent).toBe('⟦k:errorInput⟧');
    await m.render({ labels: markers('k2') });
    expect(m.host.querySelector('[role=alert]')!.textContent).toBe('⟦k2:errorInput⟧');
    expect(m.errors.map((e) => e.message)).toEqual(['⟦k:errorInput⟧']); // an error already given keeps its text
    await m.unmount();
  });
  for (const view of ['thumbnails', 'bookmarks', 'comments'] as const) {
    test(`document with the sidebar on ${view}`, async () => {
      fake.options = {
        outline: [{ title: '⟦d:start⟧', dest: [0, { name: 'XYZ' }, 0, 700, 0], url: null, items: [] }],
        annots: [{ id: '1', subtype: 'Text', rect: [10, 10, 50, 50], modificationDate: 'D:20261203120000Z' },
          { id: '2', subtype: 'Link', rect: [60, 60, 90, 90], dest: [0, { name: 'XYZ' }, 0, 700, 0] }],
      };
      const m = await mount({ file: BYTES, sidebar: view, labels: markers() });
      await ready(m);
      await until(() => !/Reading/.test(m.host.textContent ?? '') && !!m.host.querySelector('.ui-sidebar') && !/⟦k:reading/.test(shown(m.host).join('')));
      await until(() => !!m.host.querySelector('a.link'));
      const before = shown(m.host).join('\n');
      expect(strip(before)).not.toMatch(/\p{L}/u);
      await m.render({ labels: markers('k2') });
      noFirstSet(m);
      expect(strip(shown(m.host).join('\n'))).not.toMatch(/\p{L}/u);
      await m.unmount();
    });
  }
  test('the search status', async () => {
    const m = await mount({ file: BYTES, sidebar: false, labels: markers() });
    await ready(m);
    const input = m.host.querySelector<HTMLInputElement>('.ui-search input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'alpha');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await until(() => /searchStatus/.test(m.host.querySelector('.ui-search-status')!.textContent ?? ''));
    expect(m.host.querySelector('.ui-search-status')!.textContent).toBe('⟦k:searchStatus|1|3⟧');
    await m.render({ labels: markers('k2') });
    expect(m.host.querySelector('.ui-search-status')!.textContent).toBe('⟦k2:searchStatus|1|3⟧');
    noFirstSet(m);
    await m.unmount();
  });
});

describe('the bold file name in passwordMessage', () => {
  const prompt = async (message: (name: string) => string) => {
    fake.options = { password: true };
    const m = await mount({ file: BYTES, fileName: 'plan.pdf', labels: { passwordMessage: message } });
    await until(() => !!m.host.querySelector('.ui-password'));
    const p = m.host.querySelector('.ui-password p:not([role])')!;
    return { m, p };
  };
  test('default: the name in bold, then the sentence (as released)', async () => {
    const { m, p } = await prompt(defaultViewerLabels.passwordMessage);
    expect(p.innerHTML).toBe('<b>plan.pdf</b> is password-protected. Enter its password to open it.');
    await m.unmount();
  });
  test('the name twice: only the first occurrence in bold, the full text kept', async () => {
    const text = (n: string) => `Die Datei ${n} ist geschützt (${n}).`;
    const { m, p } = await prompt(text);
    expect(p.querySelectorAll('b')).toHaveLength(1);
    expect(p.innerHTML).toBe('Die Datei <b>plan.pdf</b> ist geschützt (plan.pdf).');
    expect(p.textContent).toBe(text('plan.pdf'));
    await m.unmount();
  });
  test('no name in the text: no bold element, the full text kept', async () => {
    const { m, p } = await prompt(() => 'Diese Datei ist geschützt.');
    expect(p.querySelectorAll('b')).toHaveLength(0);
    expect(p.textContent).toBe('Diese Datei ist geschützt.');
    await m.unmount();
  });
});

describe('errors given to onError: code, details, cause, message', () => {
  test('HTTP error: LOAD_FAILED with the status', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
    const m = await mount({ file: 'https://example.com/missing.pdf' });
    await until(() => m.errors.length > 0);
    const [e] = m.errors;
    checkError(e, 'LOAD_FAILED', { value: e.cause });
    expect(e.cause).toBeInstanceOf(Error);
    expect(e.details).toEqual({ status: 404 });
    expect(e.message).toBe('Could not load https://example.com/missing.pdf (HTTP 404).');
    expect(m.host.querySelector('[role=alert]')!.textContent).toBe(e.message);
    await m.unmount();
  });
  test('unsupported input: LOAD_FAILED, reason input', async () => {
    const m = await mount({ file: {} as unknown as Uint8Array });
    await until(() => m.errors.length > 0);
    const [e] = m.errors;
    checkError(e, 'LOAD_FAILED', { value: e.cause });
    expect(e.details).toEqual({ reason: 'input' });
    expect(e.message).toBe('Unsupported document input.');
    expect('status' in (e.cause as object)).toBe(false); // no status key on errors other than a failed download
    await m.unmount();
  });
  for (const [label, thrown] of [
    ['without a status', { code: 'http' }],
    ['with a status that is not a whole number from 100 to 599', { code: 'http', status: 'x' }],
    ['with status 99', { code: 'http', status: 99 }],
    ['with status 600', { code: 'http', status: 600 }],
    ['with status 404.5', { code: 'http', status: 404.5 }],
  ] as const) {
    test(`a thrown { code: 'http' } ${label}: an ordinary LOAD_FAILED, no status`, async () => {
      const blob = new Blob(['x']);
      blob.arrayBuffer = () => Promise.reject(thrown);
      const m = await mount({ file: blob });
      await until(() => m.errors.length > 0);
      const [e] = m.errors;
      checkError(e, 'LOAD_FAILED', { value: thrown });
      expect(e.details).toEqual({});
      expect(e.message).not.toMatch(/HTTP|NaN/);
      await m.unmount();
    });
  }
  for (const [name, code] of [['InvalidPDFException', 'INVALID_PDF'], ['FormatError', 'INVALID_PDF'], ['UnknownErrorException', 'LOAD_FAILED']] as const) {
    test(`pdf.js rejects with ${name}: ${code}, the exception in cause`, async () => {
      const thrown = Object.assign(new Error('Invalid PDF structure.'), { name });
      fake.options = { reject: thrown };
      const m = await mount({ file: BYTES });
      await until(() => m.errors.length > 0);
      const [e] = m.errors;
      checkError(e, code, { value: thrown });
      expect(e.details).toEqual({});
      expect(e.message).toBe('Could not read "document.pdf" as a PDF (Invalid PDF structure.).');
      await m.unmount();
    });
  }
  for (const how of ['Cancel', 'Escape']) {
    test(`password prompt closed by ${how}: PASSWORD_REQUIRED, never while it is open`, async () => {
      fake.options = { password: true };
      const m = await mount({ file: BYTES, fileName: 'plan.pdf' });
      await until(() => !!m.host.querySelector('.ui-password'));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(m.errors).toHaveLength(0);
      await act(async () => {
        if (how === 'Cancel') m.host.querySelector<HTMLButtonElement>('.ui-password button[type=button]')!.click();
        else m.host.querySelector('.ui-password input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await until(() => m.errors.length > 0);
      const [e] = m.errors;
      checkError(e, 'PASSWORD_REQUIRED');
      expect(e.details).toEqual({});
      expect(e.message).toBe('"plan.pdf" is password-protected.');
      expect(m.host.querySelector('.ui-viewer-empty')!.textContent).toBe(e.message);
      await m.unmount();
    });
  }
  test('the prompt closed by unmounting or a new file: no error', async () => {
    fake.options = { password: true };
    const m = await mount({ file: BYTES });
    await until(() => !!m.host.querySelector('.ui-password'));
    fake.options = {};
    await m.render({ file: new Uint8Array([37, 80, 68, 70, 1]) });
    await ready(m);
    await m.unmount();
    expect(m.errors).toHaveLength(0);
  });
  test('a thrown string while loading: LOAD_FAILED, the string in cause and as the text', async () => {
    const blob = new Blob(['x']);
    blob.arrayBuffer = () => Promise.reject('blob read refused');
    const m = await mount({ file: blob });
    await until(() => m.errors.length > 0);
    const [e] = m.errors;
    checkError(e, 'LOAD_FAILED', { value: 'blob read refused' });
    expect(e.message).toBe('blob read refused');
    await m.unmount();
  });
  test('a network failure: LOAD_FAILED named Error, the TypeError in cause, its text as the message', async () => {
    const thrown = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', () => Promise.reject(thrown));
    const m = await mount({ file: 'https://example.com/a.pdf' });
    await until(() => m.errors.length > 0);
    const [e] = m.errors;
    checkError(e, 'LOAD_FAILED', { value: thrown });
    expect(e).not.toBeInstanceOf(TypeError);
    expect(e.message).toBe('Failed to fetch');
    expect(String(e)).toBe('Error: Failed to fetch');
    await m.unmount();
  });
  test('labels give the message (the code stays)', async () => {
    const m = await mount({ file: {} as unknown as Uint8Array, labels: markers() });
    await until(() => m.errors.length > 0);
    checkError(m.errors[0], 'LOAD_FAILED', { value: m.errors[0].cause });
    expect(m.errors[0].message).toBe('⟦k:errorInput⟧');
    await m.unmount();
  });
});

describe('print failures: PRINT_BLOCKED', () => {
  const printing = async (labels?: Partial<ViewerLabels>) => {
    const m = await mount({ file: BYTES, sidebar: false, ...(labels ? { labels } : {}) });
    await ready(m);
    return m;
  };
  const clickPrint = (m: Mounted) => act(async () => { m.host.querySelector<HTMLButtonElement>('button[aria-label="Print"], button[aria-label="⟦k:print⟧"]')!.click(); });

  test('the preview does not load in 20 s: reason not-loaded', async () => {
    for (const labels of [undefined, markers()]) {
      vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:held', revokeObjectURL: () => {} }));
      const m = await printing(labels);
      vi.useFakeTimers();
      await clickPrint(m);
      const frame = m.host.querySelector('iframe.ui-print-frame')!;
      expect(frame.getAttribute('title')).toBe(labels ? '⟦k:printFrame⟧' : 'Print');
      await act(async () => { await vi.advanceTimersByTimeAsync(20_001); });
      vi.useRealTimers();
      await until(() => m.errors.length > 0);
      const [e] = m.errors;
      checkError(e, 'PRINT_BLOCKED', { value: e.cause });
      expect((e.cause as { code?: string }).code).toBe('print-not-loaded');
      expect(e.details).toEqual({ reason: 'not-loaded' });
      expect(e.message).toBe(labels ? '⟦k:errorPrintNotLoaded⟧' : 'The print preview did not load. Download the PDF and print it instead.');
      await m.unmount();
      vi.unstubAllGlobals();
    }
  });
  test('the browser refuses to print', async () => {
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:held', revokeObjectURL: () => {} }));
    const m = await printing();
    await clickPrint(m);
    const frame = m.host.querySelector<HTMLIFrameElement>('iframe.ui-print-frame')!;
    Object.defineProperty(frame, 'contentWindow', { value: { focus() {}, print() { throw new Error('refused'); } } });
    await act(async () => { frame.onload?.(new Event('load')); });
    await until(() => m.errors.length > 0);
    const [e] = m.errors;
    checkError(e, 'PRINT_BLOCKED', { value: e.cause });
    expect((e.cause as { code?: string }).code).toBe('print-blocked');
    expect(e.details).toEqual({});
    expect(e.message).toBe('This browser blocked printing. Download the PDF and print it instead.');
    await m.unmount();
  });
  test('any other failure while printing: reason failed', async () => {
    const thrown = new Error('no object URLs here');
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => { throw thrown; }, revokeObjectURL: () => {} }));
    const m = await printing();
    await clickPrint(m);
    await until(() => m.errors.length > 0);
    const [e] = m.errors;
    checkError(e, 'PRINT_BLOCKED', { value: thrown });
    expect(e.details).toEqual({ reason: 'failed' });
    expect(e.message).toBe('no object URLs here');
    await m.unmount();
  });
});

describe('a page that cannot be drawn: RENDER_FAILED', () => {
  test('reported once per page and document, with the page from 1, and nothing new on screen', async () => {
    const thrown = new Error('render failed');
    fake.options = { render: () => thrown };
    const m = await mount({ file: BYTES, sidebar: false });
    await ready(m);
    const before = shown(m.host);
    await until(() => m.errors.length > 0);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    const pages = [...new Set(fake.renders)];
    expect(m.errors.map((e) => e.details.page).sort()).toEqual(pages.sort());
    const [e] = m.errors;
    checkError(e, 'RENDER_FAILED', { value: thrown });
    expect(e.details).toEqual({ page: fake.renders[0] });
    expect(e.message).toBe(`Page ${fake.renders[0]} could not be shown.`);
    // drawn again at another zoom: the same pages fail again, but are not reported again
    const renders = fake.renders.length;
    await act(async () => { m.host.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.click(); });
    await until(() => fake.renders.length > renders);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(new Set(fake.renders.slice(renders)).size).toBeGreaterThan(0);
    expect(m.errors).toHaveLength(pages.length);
    expect(shown(m.host).filter((t) => !before.includes(t)).filter((t) => !/%$/.test(t))).toEqual([]);
    await m.unmount();
  });
  test('labels give its text', async () => {
    fake.options = { render: () => new Error('x') };
    const m = await mount({ file: BYTES, sidebar: false, labels: markers() });
    await ready(m);
    await until(() => m.errors.length > 0);
    expect(m.errors[0].message).toBe(`⟦k:errorRender|${fake.renders[0]}⟧`);
    await m.unmount();
  });
  test('a cancelled render is not reported', async () => {
    fake.options = { render: () => Object.assign(new Error('Rendering cancelled'), { name: 'RenderingCancelledException' }) };
    const m = await mount({ file: BYTES, sidebar: false });
    await ready(m);
    await until(() => fake.renders.length >= 1);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(m.errors).toHaveLength(0);
    await m.unmount();
  });
});

describe('without labels the first render is the released one', () => {
  // only the split of text into text nodes may differ (<!-- --> between adjacent text parts)
  const join = (html: string) => html.replaceAll('<!-- -->', '');
  const cases: Record<string, ReactElement> = {
    plain: <PdfViewer />,
    subset: <PdfViewer toolbar={['pages', 'search']} sidebar={false} />,
    file: <PdfViewer file={new Uint8Array([1])} />,
    named: <PdfViewer file="docs/a.pdf" />,
  };
  for (const [name, el] of Object.entries(cases)) {
    test(name, () => { expect(join(renderToString(el))).toBe(join(RELEASED_RENDER[name])); });
  }
});

describe('exports, docs and the compiled example', () => {
  const root = path.resolve(__dirname, '../../..');
  test('the package entry exports the labels and the error class', async () => {
    const entry = await import('../src/index');
    expect(entry.defaultViewerLabels).toBe(defaultViewerLabels);
    expect(entry.ViewerError).toBe(ViewerError);
    expect(Object.isFrozen(defaultViewerLabels)).toBe(true);
  });
  test('the key table in docs/viewer.md is the keys and defaults of defaultViewerLabels', () => {
    const md = readFileSync(path.join(root, 'docs/viewer.md'), 'utf8');
    const rows = [...md.matchAll(/^\| `([A-Za-z]+)` \| (`[^`]*`|text) \| (.*?) \| [^|]+ \|$/gm)].map((r) => ({ key: r[1], args: r[2], text: r[3] }));
    expect(rows.map((r) => r.key)).toEqual(KEYS);
    for (const r of rows) {
      const k = r.key as keyof ViewerLabels;
      const f = defaultViewerLabels[k];
      const params = typeof f === 'function' ? /\(([^)]*)\)/.exec(String(f))![1].split(',').map((p) => p.trim().replace(/:.*/, '')).filter(Boolean) : [];
      expect(r.args).toBe(typeof f === 'function' ? '`' + params.join(', ') + '`' : 'text');
      if (k === 'commentDate') { expect(r.text).toBe('the date in the browser’s locale, such as `Dec 3, 2026`'); continue; }
      const text = typeof f === 'function' ? (f as (...a: string[]) => string)(...params.map((p) => `{${p}}`)) : f;
      expect(r.text).toBe('`' + text + '`');
    }
  });
  test('the example in docs/viewer.md is test/labels-example.tsx, word for word', () => {
    const md = readFileSync(path.join(root, 'docs/viewer.md'), 'utf8');
    const file = readFileSync(path.join(__dirname, 'labels-example.tsx'), 'utf8');
    const block = /<!-- example: packages\/pdf-viewer\/test\/labels-example\.tsx -->\n```tsx\n([\s\S]*?)```/.exec(md);
    expect(block).not.toBeNull();
    expect(block![1]).toBe(file);
    expect(file).toContain('const all: Required<ViewerLabels> = defaultViewerLabels;');
  });
});
