import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import { getPage, pageMatrix, pdfjs, skewOf, viewSize } from '../pdf';
import { mul } from '../geom';
import type { Mat } from '../geom';
import type { PageRec } from '../types';
import { lineRange, spanBox } from '@inkvero/core/textLine';
import type { SpanBox } from '@inkvero/core/textLine';

type TextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

/** Raw pdf.js text content per source page (what pdf.js's TextLayer consumes; replace.ts keeps only its own runs).
 *  Same parameters as pdf.js's own viewer: marked content kept, normalisation left to copy time. */
const contentCache = new Map<string, Promise<TextContent>>();
function textContent(page: PDFPageProxy, key: string): Promise<TextContent> {
  let p = contentCache.get(key);
  if (!p) {
    p = page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
    contentCache.set(key, p);
    p.catch(() => contentCache.delete(key));
  }
  return p;
}

/**
 * The page's own text as transparent, selectable spans (pdf.js TextLayer), laid over the raster.
 *
 * pdf.js lays the spans out at scale 1 in the page's UNROTATED box: local (lx, ly) = (ux - x0, y0 + h - uy) for
 * viewBox [x0, y0, x0 + w, y0 + h], positions as percentages of a w x h container. Undoing that flip (F) and
 * applying pageMatrix(page, rec, 1) (viewport rotation + crop offset, then skew) gives one CSS matrix that takes
 * the container into the layer's scale-1 visible display space; the layer's own scale(zoom) does the rest. So the
 * spans are built once per source page and never rebuilt for zoom, rotation, crop or skew.
 */
export const TextLayer = memo(function TextLayer({ rec, live, hidden }: { rec: PageRec; live: boolean; hidden: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);

  useEffect(() => {
    let dead = false;
    let tl: InstanceType<typeof pdfjs.TextLayer> | null = null;
    let boxes: SpanBox[] = []; // the text items' frames, in the order of tl.textDivs
    const el = box.current!;
    const end = () => { delete el.dataset.selecting; };
    (async () => {
      const pg = await getPage(rec);
      if (dead) return;
      setPage(pg);
      const tc = await textContent(pg, `${rec.src}:${rec.index}`);
      if (dead) return;
      const viewport = pg.getViewport({ scale: 1 });
      tl = new pdfjs.TextLayer({ textContentSource: tc, container: el, viewport });
      boxes = tc.items.flatMap((it) => ('str' in it ? [spanBox(it)] : []));
      // pdf.js sizes the container with round(down, ...px, 1px); span positions are percentages of it, so use
      // the exact box (and avoid depending on CSS round() support)
      const { pageWidth, pageHeight } = viewport.rawDims as { pageWidth: number; pageHeight: number };
      el.style.width = pageWidth + 'px';
      el.style.height = pageHeight + 'px';
      await tl.render();
      if (dead) return;
      // pdf.js's selection aid: while selecting, this covers the gaps between spans so the selection does not jump
      const eoc = document.createElement('div');
      eoc.className = 'endOfContent';
      el.append(eoc);
    })().catch((e) => {
      if (!dead && e?.name !== 'AbortException') console.error('text layer failed', e);
    });
    let touch = false; // the press is a finger: taps count as clicks too, but three taps are not a line selection
    const begin = (e: PointerEvent) => { el.dataset.selecting = ''; touch = e.pointerType === 'touch'; };
    // the copied text: plain and normalised, as pdf.js's viewer does (the HTML of transparent spans is useless);
    // stopping it here also keeps the app's object clipboard out of it
    const copy = (e: ClipboardEvent) => {
      const text = window.getSelection()?.toString();
      if (!text || !e.clipboardData) return;
      e.clipboardData.setData('text/plain', pdfjs.normalizeUnicode(text).replace(/\0/g, ''));
      e.preventDefault();
      e.stopPropagation();
    };
    // A triple-click selects the visible line of the column under the pointer (a line is often several text items:
    // a bold word, a change of font), not the one item native selection takes. Single, double (word) and
    // quadruple clicks, and drags, stay native.
    const line = (e: MouseEvent) => {
      if (e.detail !== 3 || e.button !== 0 || !tl || touch) return;
      const divs = tl.textDivs;
      if (boxes.length !== divs.length) return; // pdf.js stopped adding items (a huge page): indices do not match
      let hit = divs.indexOf(e.target as HTMLElement);
      if (hit < 0 || boxes[hit]?.blank) {
        // in a gap between items (the selection aid takes the pointer there): the nearest item on screen
        let best = Infinity;
        hit = -1;
        divs.forEach((d, i) => {
          if (!d.isConnected || boxes[i]?.blank) return;
          const r = d.getBoundingClientRect();
          const dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right), dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
          const dist = dx * dx + dy * dy;
          if (dist < best) { best = dist; hit = i; }
        });
        if (hit < 0 || best > 400) return; // nothing within 20 px: leave it to the browser
      }
      const [a, b] = lineRange(boxes, hit);
      const first = divs[a], last = divs[b], sel = window.getSelection();
      if (!sel || !first.isConnected || !last.isConnected) return;
      e.preventDefault(); // instead of the browser's own triple-click selection
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(last, last.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(range);
    };
    el.addEventListener('pointerdown', begin);
    el.addEventListener('mousedown', line);
    el.addEventListener('copy', copy);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    return () => {
      dead = true;
      tl?.cancel();
      el.replaceChildren();
      end();
      el.removeEventListener('pointerdown', begin);
      el.removeEventListener('mousedown', line);
      el.removeEventListener('copy', copy);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
    };
    // the text depends only on the source page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec.src, rec.index]);

  const m = useMemo(() => {
    if (!page) return null;
    const [x0, , , y1] = page.view; // viewBox [x0, y0, x1, y1], as pdf.js's rawDims
    const F: Mat = [1, 0, 0, -1, x0, y1]; // container -> PDF user space
    return mul(F, pageMatrix(page, rec, 1));
    // rec is fully described by these fields here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, rec.src, rec.index, rec.rot, rec.crop, skewOf(rec), !!rec.grow]);

  const { w, h } = viewSize(rec);
  return (
    // the clip is the visible page: a skewed layer's corners or a crop's outside must not catch the pointer
    <div className="tl-clip" style={{ width: w, height: h }} hidden={hidden || !m}>
      <div ref={box} className={'textLayer' + (live ? ' live' : '')}
        style={{ transform: m ? `matrix(${m.map((v) => +v.toFixed(6)).join(',')})` : undefined }} />
    </div>
  );
});
