import { memo, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { mul, type Mat } from '@inkvero/core/matrix';
import { lineRange, spanBox, type SpanBox } from '@inkvero/core/textLine';
import { pageLinks, pdfjs, textContent, type Box, type Link, type PDFDocumentProxy, type PDFPageProxy } from './doc';

const MAX_PIXELS = 16e6; // canvas pixel budget per page

export interface PageProps {
  pdf: PDFDocumentProxy;
  index: number;
  w: number;
  h: number;
  zoom: number;
  /** Near the visible part of the scroll container: render it. */
  near: boolean;
  /** The search hits on this page (drawn only while the page is near). */
  hits: Box[][] | undefined;
  /** Index into `hits` of the current match on this page, or -1. */
  active: number;
  flash: Box | null;
  onLink: (link: Link) => void;
  /** Tooltip of a link to another place in the document. */
  linkTitle: string;
  /** Drawing the page failed (not cancelled); `error` is what pdf.js threw. */
  onRenderError: (index: number, error: unknown) => void;
}

/** One page: the rendered canvas, the selectable text, search hits and links. Layers are laid out at scale 1 and
 *  scaled by CSS, so only the canvas is redrawn when the zoom changes. */
export const Page = memo(function Page({ pdf, index, w, h, zoom, near, hits, active, flash, onLink, linkTitle, onRenderError }: PageProps): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [links, setLinks] = useState<Link[]>([]);

  useEffect(() => {
    if (!near) return;
    let dead = false;
    void pdf.getPage(index + 1).then((p) => {
      if (dead) return;
      setPage(p);
      pageLinks(p).then((l) => { if (!dead) setLinks(l); }, () => {});
    }, () => {});
    return () => { dead = true; };
  }, [pdf, index, near]);

  // The canvas, redrawn a moment after the zoom settles; the old picture stays (stretched) meanwhile.
  useEffect(() => {
    if (!near) {
      // far from view: give the pixels back (a page at a high zoom holds up to 64 MB)
      const el = canvas.current;
      if (el && el.width) { el.width = 0; el.height = 0; }
      return;
    }
    if (!page) return;
    let dead = false;
    let task: ReturnType<PDFPageProxy['render']> | null = null;
    const timer = setTimeout(async () => {
      let scale = zoom * Math.min(2, window.devicePixelRatio || 1);
      if (w * h * scale * scale > MAX_PIXELS) scale = Math.sqrt(MAX_PIXELS / (w * h));
      const viewport = page.getViewport({ scale });
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(viewport.width));
      off.height = Math.max(1, Math.round(viewport.height));
      task = page.render({ canvas: off, viewport });
      try {
        await task.promise;
      } catch (e) {
        if (!dead && (e as { name?: unknown } | null)?.name !== 'RenderingCancelledException') onRenderError(index, e);
        return;
      }
      const el = canvas.current;
      if (dead || !el) return;
      el.width = off.width;
      el.height = off.height;
      el.getContext('2d')?.drawImage(off, 0, 0);
    }, 60);
    return () => { dead = true; clearTimeout(timer); task?.cancel(); };
  }, [page, near, zoom, w, h]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="page" data-page-number={index + 1} style={{ width: w * zoom, height: h * zoom }}>
      <canvas ref={canvas} className="page-canvas" style={{ width: w * zoom, height: h * zoom }} aria-hidden="true" />
      <div className="layer" style={{ width: w, height: h, transform: `scale(${zoom})` }}>
        {page && near && <TextLayer page={page} />}
        {near && hits?.map((boxes, i) => boxes.map((b, k) => (
          <div key={i + ':' + k} className={'search-hit' + (i === active ? ' on' : '')} style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />
        )))}
        {flash && <div className="flash" style={{ left: flash.x, top: flash.y, width: flash.w, height: flash.h }} />}
        {links.map((l, i) => (
          l.url
            ? <a key={i} className="link" href={l.url} target="_blank" rel="noopener noreferrer" title={l.url}
                style={{ left: l.box.x, top: l.box.y, width: l.box.w, height: l.box.h }} />
            : <a key={i} className="link" href="#" title={linkTitle}
                style={{ left: l.box.x, top: l.box.y, width: l.box.w, height: l.box.h }}
                onClick={(e) => { e.preventDefault(); onLink(l); }} />
        ))}
      </div>
    </div>
  );
});

/**
 * The page's own text as transparent, selectable spans (pdf.js TextLayer) at scale 1. pdf.js lays the spans out in
 * the page's unrotated box (y flipped from PDF user space); undoing that flip and applying the scale-1 viewport
 * (the page's /Rotate) gives one CSS matrix into the layer's display space.
 */
const TextLayer = memo(function TextLayer({ page }: { page: PDFPageProxy }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let dead = false;
    let tl: InstanceType<typeof pdfjs.TextLayer> | null = null;
    let boxes: SpanBox[] = [];
    const el = box.current!;
    const end = () => { delete el.dataset.selecting; };
    (async () => {
      const tc = await textContent(page);
      if (dead) return;
      const viewport = page.getViewport({ scale: 1 });
      tl = new pdfjs.TextLayer({ textContentSource: tc, container: el, viewport });
      boxes = tc.items.flatMap((it) => ('str' in it ? [spanBox(it)] : []));
      const { pageWidth, pageHeight } = viewport.rawDims as { pageWidth: number; pageHeight: number };
      el.style.width = pageWidth + 'px';
      el.style.height = pageHeight + 'px';
      await tl.render();
      if (dead) return;
      // pdf.js's selection aid: while selecting, it covers the gaps between spans so the selection does not jump
      const eoc = document.createElement('div');
      eoc.className = 'endOfContent';
      el.append(eoc);
    })().catch((e: unknown) => {
      if (!dead && (e as { name?: string })?.name !== 'AbortException') console.error('text layer failed', e);
    });
    let touch = false;
    const begin = (e: PointerEvent) => { el.dataset.selecting = ''; touch = e.pointerType === 'touch'; };
    // copy plain, normalised text, as pdf.js's viewer does (the HTML of transparent spans is useless)
    const copy = (e: ClipboardEvent) => {
      const text = window.getSelection()?.toString();
      if (!text || !e.clipboardData) return;
      e.clipboardData.setData('text/plain', pdfjs.normalizeUnicode(text).replace(/\0/g, ''));
      e.preventDefault();
    };
    // a triple-click selects the visible line of the column under the pointer (core/textLine.ts)
    const line = (e: MouseEvent) => {
      if (e.detail !== 3 || e.button !== 0 || !tl || touch) return;
      const divs = tl.textDivs;
      if (boxes.length !== divs.length) return;
      const hit = divs.indexOf(e.target as HTMLElement);
      if (hit < 0 || boxes[hit]?.blank) return;
      const [a, b] = lineRange(boxes, hit);
      const first = divs[a], last = divs[b], sel = window.getSelection();
      if (!sel || !first?.isConnected || !last?.isConnected) return;
      e.preventDefault();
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
    };
  }, [page]);

  const m = useMemo(() => {
    const [x0, , , y1] = page.view;
    const F: Mat = [1, 0, 0, -1, x0, y1]; // container -> PDF user space
    return mul(F, page.getViewport({ scale: 1 }).transform as Mat);
  }, [page]);

  const vp = page.getViewport({ scale: 1 });
  return (
    <div className="tl-clip" style={{ width: vp.width, height: vp.height }}>
      <div ref={box} className="textLayer live" style={{ transform: `matrix(${m.map((v) => +v.toFixed(6)).join(',')})` }} />
    </div>
  );
});

/** A small picture of a page for the thumbnails, drawn once it scrolls into view. */
export const Thumb = memo(function Thumb({ pdf, index, w, h, width }: { pdf: PDFDocumentProxy; index: number; w: number; h: number; width: number }): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  const scale = width / Math.max(w, h * 0.75);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let dead = false;
    let task: ReturnType<PDFPageProxy['render']> | null = null;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      void pdf.getPage(index + 1).then(async (p) => {
        if (dead) return;
        const k = scale * Math.min(2, window.devicePixelRatio || 1);
        const viewport = p.getViewport({ scale: k });
        el.width = Math.max(1, Math.round(viewport.width));
        el.height = Math.max(1, Math.round(viewport.height));
        task = p.render({ canvas: el, viewport });
        await task.promise.catch(() => {});
      }, () => {});
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => { dead = true; io.disconnect(); task?.cancel(); };
  }, [pdf, index, scale]);
  return <canvas ref={ref} style={{ width: w * scale, height: h * scale }} />;
});
