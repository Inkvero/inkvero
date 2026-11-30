import { memo, useEffect, useRef, useState, type DragEvent } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import { scrollToPage } from '../actions';
import { getPage, makeViewport, skewOf, skewTransform, viewSize } from '../pdf';
import { movePage } from '../ops';
import { useStore } from '../store';
import { LONG_PRESS_MS, TAP_SLOP } from '../touch';
import type { Obj, PageRec } from '../types';
import { ObjView } from './ObjView';
import { annotSig, prepareRender, renderWith } from '../annots';
import { DecorLayer } from './DecorLayer';

const THUMB_W = 110;
const THUMB_MAX_H = 180;
/** Drag data type for reordering; distinct from 'Files' so window-level file drop ignores it. */
const DRAG_TYPE = 'application/x-inkvero-page';

/** Insertion point while dragging: before (or after) the page at `index`. */
interface Drop { index: number; after: boolean }

export function Thumbs() {
  const pages = useStore((s) => s.doc.pages);
  const cur = useStore((s) => s.ui.cur);
  const [drop, setDrop] = useState<Drop | null>(null);
  const list = useRef<HTMLOListElement>(null);

  // Keep the current page's thumbnail in view.
  useEffect(() => {
    list.current?.querySelector('.ui-thumb.active')?.scrollIntoView({ block: 'nearest' });
  }, [cur, pages]);

  // Touch: HTML drag and drop does not start from a finger in most browsers. A long press picks a page up (the list
  // stops scrolling), moving shows the insertion line, lifting the finger drops it. A short drag still scrolls.
  const touch = useRef<{ id: string; pointer: number; x: number; y: number; timer: number; on: boolean } | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const dropAt = (x: number, y: number): Drop | null => {
    const li = document.elementFromPoint(x, y)?.closest<HTMLElement>('.ui-thumb[data-index]');
    if (!li || !list.current?.contains(li)) return null;
    const r = li.getBoundingClientRect();
    return { index: Number(li.dataset.index), after: y > r.top + r.height / 2 };
  };
  const stopTouch = () => {
    const t = touch.current;
    if (t) clearTimeout(t.timer);
    touch.current = null;
    setLifted(null); setDrop(null);
  };
  // registered for the whole gesture (a listener added once the press is long would come too late for the browser's
  // scroll decision): stops the scroll only while a page is picked up
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const block = (e: TouchEvent) => { if (touch.current?.on && e.cancelable) e.preventDefault(); };
    el.addEventListener('touchmove', block, { passive: false });
    return () => el.removeEventListener('touchmove', block);
  }, []);
  useEffect(() => () => { if (touch.current) clearTimeout(touch.current.timer); }, []);

  const target = (e: DragEvent<HTMLElement>, index: number): Drop => {
    const r = e.currentTarget.getBoundingClientRect();
    return { index, after: e.clientY > r.top + r.height / 2 };
  };

  return (
    <ol
      className="ui-thumbs" ref={list} aria-label="Pages"
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null); }}
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch' || !e.isPrimary) return;
        const id = (e.target as Element).closest<HTMLElement>('.ui-thumb[data-id]')?.dataset.id;
        if (!id) return;
        stopTouch();
        const t = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY, on: false, timer: 0 };
        t.timer = window.setTimeout(() => {
          if (touch.current !== t) return;
          t.on = true;
          setLifted(id);
          navigator.vibrate?.(10);
        }, LONG_PRESS_MS);
        touch.current = t;
      }}
      onPointerMove={(e) => {
        const t = touch.current;
        if (!t || t.pointer !== e.pointerId) return;
        if (!t.on) { if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > TAP_SLOP) stopTouch(); return; } // a scroll
        // near the top or bottom edge the list scrolls under the finger
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientY < r.top + 40) e.currentTarget.scrollTop -= 12;
        else if (e.clientY > r.bottom - 40) e.currentTarget.scrollTop += 12;
        const next = dropAt(e.clientX, e.clientY);
        if (next?.index !== drop?.index || next?.after !== drop?.after) setDrop(next);
      }}
      onPointerUp={(e) => {
        const t = touch.current;
        if (!t || t.pointer !== e.pointerId) return;
        const to = t.on ? dropAt(e.clientX, e.clientY) : null;
        stopTouch();
        if (!to) return;
        const from = pages.findIndex((p) => p.id === t.id);
        const at = to.index + (to.after ? 1 : 0);
        if (from < 0 || at === from || at === from + 1) return;
        movePage(t.id, at > from ? at - 1 : at);
        requestAnimationFrame(() => scrollToPage(t.id));
      }}
      onPointerCancel={(e) => { if (touch.current?.pointer === e.pointerId) stopTouch(); }}
      // a long press would open the browser's menu for the page picture
      onContextMenu={(e) => { if (touch.current) e.preventDefault(); }}
    >
      {pages.map((rec, i) => (
        <li
          key={rec.id} draggable data-id={rec.id} data-index={i}
          className={[
            'ui-thumb', rec.id === cur ? 'active' : '', rec.id === lifted ? 'lifted' : '',
            drop?.index === i ? (drop.after ? 'drop-after' : 'drop-before') : '',
          ].join(' ')}
          onDragStart={(e) => {
            if (touch.current) { e.preventDefault(); return; } // a finger: the long-press path above moves the page
            e.dataTransfer.setData(DRAG_TYPE, rec.id); e.dataTransfer.effectAllowed = 'move';
          }}
          onDragEnd={() => setDrop(null)}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const next = target(e, i);
            if (next.index !== drop?.index || next.after !== drop.after) setDrop(next);
          }}
          onDrop={(e) => {
            const id = e.dataTransfer.getData(DRAG_TYPE);
            if (!id) return;
            e.preventDefault();
            setDrop(null);
            const { index, after } = target(e, i);
            const from = pages.findIndex((p) => p.id === id);
            if (from < 0) return;
            const at = index + (after ? 1 : 0); // position in the list before removal
            movePage(id, at > from ? at - 1 : at);
            requestAnimationFrame(() => scrollToPage(id));
          }}
        >
          {/* not a <button>: Firefox will not start a drag from inside one */}
          <div
            className="ui-thumb-body" role="button" tabIndex={0}
            aria-label={`Page ${i + 1}`} aria-current={rec.id === cur ? 'page' : undefined} title={`Page ${i + 1} — drag to reorder`}
            onClick={() => scrollToPage(rec.id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); scrollToPage(rec.id); } }}
          >
            <ThumbCanvas rec={rec} />
            <span>{i + 1}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

const ThumbCanvas = memo(function ThumbCanvas({ rec }: { rec: PageRec }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  /** Signature of what is currently painted on the canvas. */
  const painted = useRef('');
  const { w, h } = viewSize(rec);
  const scale = Math.min(THUMB_W / w, THUMB_MAX_H / h);
  const annotsSig = useStore((s) => annotSig(s.doc.annots, rec.id)); // deleted source annotations (annots.ts)
  const signature = [rec.src, rec.index, rec.rot, rec.crop?.x, rec.crop?.y, rec.crop?.w, rec.crop?.h, skewOf(rec), !!rec.grow, annotsSig].join(':');

  useEffect(() => {
    const el = ref.current!;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries[entries.length - 1].isIntersecting),
      { root: el.closest('.ui-thumbs'), rootMargin: '200px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || painted.current === signature) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    (async () => {
      const page = await getPage(rec);
      await prepareRender(rec);
      if (cancelled) return;
      const k = scale * (window.devicePixelRatio || 1);
      // Render off screen: no flicker, and never two render tasks on one canvas.
      const buffer = document.createElement('canvas');
      buffer.width = Math.max(1, Math.round(w * k));
      buffer.height = Math.max(1, Math.round(h * k));
      // k is the full CSS-point -> canvas-pixel scale, which is what skewTransform needs
      task = renderWith(rec, page, () => page.render({ canvas: buffer, viewport: makeViewport(page, rec, k), transform: skewTransform(rec, k) ?? undefined }));
      await task.promise;
      const canvas = ref.current;
      if (cancelled || !canvas) return;
      canvas.width = buffer.width;
      canvas.height = buffer.height;
      canvas.getContext('2d')?.drawImage(buffer, 0, 0);
      painted.current = signature;
    })().catch((e) => {
      if (!cancelled && (e as Error)?.name !== 'RenderingCancelledException') console.warn('Thumbnail failed', e);
    });
    return () => { cancelled = true; task?.cancel(); };
  }, [visible, signature, rec, w, h, scale]);

  return (
    <div className="thumb-surface" style={{ width: w * scale, height: h * scale }}>
      <canvas ref={ref} style={{ width: w * scale, height: h * scale }} />
      {visible && <DecorLayer page={rec.id} w={w} h={h} scale={scale} />}
      {visible && <ThumbObjs page={rec.id} w={w} h={h} scale={scale} />}
    </div>
  );
});

/** The page's own objects (same ObjView as the main surface, so geometry, rotation and crop cannot drift),
 *  scaled down and non-interactive. Subscribes to its page's objects only; the PDF raster is untouched. */
const ThumbObjs = memo(function ThumbObjs({ page, w, h, scale }: { page: string; w: number; h: number; scale: number }) {
  const cache = useRef<Obj[]>([]);
  const objs = useStore((s) => {
    const all = s.doc.objs, prev = cache.current;
    let n = 0, same = true;
    for (const o of all) if (o.page === page) { if (prev[n] !== o) same = false; n++; }
    if (same && n === prev.length) return prev;
    return (cache.current = all.filter((o) => o.page === page));
  });
  if (!objs.length) return null;
  return (
    <div className="page thumb-objs" aria-hidden style={{ width: w * scale, height: h * scale }}>
      <div className="layer" style={{ width: w, height: h, transform: `scale(${scale})` }}>
        {objs.map((o) => <ObjView key={o.id} o={o} live={false} editing={false} />)}
      </div>
    </div>
  );
});
