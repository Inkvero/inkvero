// Tab / Shift+Tab between the live form fields of the editor (PageView's FormWidget) in reading order
// (formOrder.ts, the same order the export gives the saved file), across pages, wrapping at the ends.
import type { KeyboardEvent } from 'react';
import { getPage, makeViewport, skewTransform, widgetRect } from './pdf';
import { getState } from './store';
import { readingOrder } from './formOrder';
import type { PageRec } from './types';

/** A field widget the editor shows as a live control: `id` is the pdf.js annotation id. */
interface Stop { id: string; group?: string }

/* eslint-disable @typescript-eslint/no-explicit-any -- pdf.js annotation data is untyped */
const annCache = new Map<string, Promise<any[]>>();
const annotsOf = (rec: PageRec) => {
  const key = `${rec.src}:${rec.index}`;
  let p = annCache.get(key);
  if (!p) { p = getPage(rec).then((pg) => pg.getAnnotations()); annCache.set(key, p); }
  return p;
};

/** The widgets of a page that PageView turns into controls one can type in or pick from (the same test as
 *  there, read-only ones left out: they cannot take the focus), in reading order. */
const ready = new WeakMap<PageRec, Stop[]>(); // stops already worked out, so Tab can act at once
async function stopsOf(rec: PageRec): Promise<Stop[]> {
  const known = ready.get(rec);
  if (known) return known;
  const [anns, page] = await Promise.all([annotsOf(rec), getPage(rec)]);
  const vp = makeViewport(page, rec, 1), k = skewTransform(rec, 1);
  const list = anns.filter((a: any) => {
    if (a.subtype !== 'Widget' || a.hidden || !a.fieldName || a.readOnly) return false;
    return (a.fieldType === 'Btn' && (a.checkBox || a.radioButton)) || a.fieldType === 'Ch' || a.fieldType === 'Tx';
  });
  const items = list.map((a: any) => ({ ...widgetRect(vp, k, a.rect), group: a.radioButton ? `${rec.src}:${a.fieldName}` : undefined }));
  const stops = readingOrder(items).map((i) => ({ id: list[i].id as string, group: items[i].group }));
  ready.set(rec, stops);
  return stops;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The stop after (dir 1) or before (dir -1) widget `id` on page `pageId`: [page id, annotation id], or null when
 *  there is no other one. The buttons of a radio group are one stop (the first one met). */
export async function nextStop(pageId: string, id: string, dir: 1 | -1): Promise<[string, string] | null> {
  const pages = getState().doc.pages;
  const at = pages.findIndex((p) => p.id === pageId);
  if (at < 0) return null;
  return walk(pages, at, id, dir, await stopsOf(pages[at]), stopsOf);
}
/** The same without waiting, when the stops of every page it has to look at are already known; undefined when
 *  they are not (the caller then waits). Typing right after Tab must land in the next field, not the old one. */
function nextStopNow(pageId: string, id: string, dir: 1 | -1): [string, string] | null | undefined {
  const pages = getState().doc.pages;
  const at = pages.findIndex((p) => p.id === pageId);
  const here = at < 0 ? undefined : ready.get(pages[at]);
  if (!here) return at < 0 ? null : undefined;
  let missing = false;
  const r = walk(pages, at, id, dir, here, (rec) => { const s = ready.get(rec); if (!s) missing = true; return s ?? []; });
  return missing || r instanceof Promise ? undefined : r;
}
type Got = [string, string] | null;
function walk(pages: PageRec[], at: number, id: string, dir: 1 | -1, here: Stop[], of: (rec: PageRec) => Stop[] | Promise<Stop[]>): Got | Promise<Got> {
  const pageId = pages[at].id;
  const me = here.findIndex((s) => s.id === id);
  const group = here[me]?.group;
  const pick = (list: Stop[]) => (dir > 0 ? list : [...list].reverse()).find((s) => s.id !== id && (!group || s.group !== group));
  // the rest of this page, then the other pages, then the start of this page
  const after = me < 0 ? [] : dir > 0 ? here.slice(me + 1) : here.slice(0, me);
  const hit = pick(after);
  if (hit) return [pageId, hit.id];
  const wrapUp = (): Got => {
    const wrap = pick(dir > 0 ? here.slice(0, Math.max(me, 0)) : here.slice(me + 1));
    return wrap ? [pageId, wrap.id] : null;
  };
  const from = (n: number): Got | Promise<Got> => {
    for (; n < pages.length; n++) {
      const rec = pages[(at + dir * n + pages.length * n) % pages.length];
      const list = of(rec);
      if (list instanceof Promise) return list.then((l): Got | Promise<Got> => { const s = pick(l); return s ? [rec.id, s.id] : from(n + 1); });
      const s = pick(list);
      if (s) return [rec.id, s.id];
    }
    return wrapUp();
  };
  return from(1);
}
/** Work out the stops of a page and its neighbours ahead of time (called when a field takes the focus). */
export function warmStops(pageId: string) {
  const pages = getState().doc.pages, at = pages.findIndex((p) => p.id === pageId);
  for (const rec of [pages[at], pages[at + 1], pages[at - 1]]) if (rec) void stopsOf(rec).catch(() => {});
}

/** Focus the control of widget `id` on page `pageId`, scrolling the page into view (and waiting for it to render
 *  its controls) if need be. */
export function focusStop(pageId: string, id: string) {
  const find = () => document.querySelector<HTMLElement>(`#page-${CSS.escape(pageId)} [data-fw="${CSS.escape(id)}"]`)
    ?.querySelector<HTMLElement>('input, select, textarea') ?? null;
  let el = find();
  if (!el) document.getElementById('page-' + pageId)?.scrollIntoView({ block: 'center' });
  let frames = 0;
  const go = () => {
    el = el ?? find();
    if (!el) { if (++frames < 120) requestAnimationFrame(go); return; }
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  go();
}

/** onKeyDown of a form widget's wrapper (it carries `data-fw` = the annotation id, inside `#page-<id>`): Tab and
 *  Shift+Tab go to the next / previous field. Anything else is left alone. */
export function fieldTabKey(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
  const id = e.currentTarget.dataset.fw, page = e.currentTarget.closest('.page')?.id.replace(/^page-/, '');
  if (!id || !page) return;
  e.preventDefault();
  const dir = e.shiftKey ? -1 : 1, now = nextStopNow(page, id, dir);
  if (now !== undefined) { if (now) focusStop(now[0], now[1]); return; }
  void nextStop(page, id, dir).then((s) => { if (s) focusStop(s[0], s[1]); })
    .catch((err) => console.warn('moving to the next field failed', err));
}
