// Touch-screen behaviour of the viewer (the DOM side of src/touch.ts), used by App.tsx:
//  - two-finger pinch on the viewer -> the app's own zoom, anchored at the pinch centre (the browser's page zoom
//    never sees it). While the fingers move only a CSS transform scales the pages; the zoom is set (and the pages
//    re-rendered) once, when the pinch ends. Touch events, not pointer events: once the browser has a two-finger
//    gesture, pointer events get cancelled under `touch-action: pan-x pan-y`, while a non-passive touchmove can
//    still be prevented (pdf.js's viewer does the same). Safari's own gesture events are only kept from zooming the
//    page; on a Mac trackpad (no touches) they zoom the app, as Ctrl+wheel does in the other browsers.
//  - a field or text being edited stays above the on-screen keyboard; `--kb` on <html> is the height the keyboard
//    takes from the bottom (iOS / Android without interactive-widget), used by the panels pinned bottom-right.
//  - the touch switches (touch.ts store) as React state, and coarse / narrow media queries.
import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { setZoom, ZOOM_MAX, ZOOM_MIN } from './actions';
import { getState } from './store';
import { pinchAt, pinchStarted, pinchTransform, revealDelta, subscribeTouchPrefs, touchPrefs, type PinchStart, type Pt, type TouchPrefs } from './touch';

const pt = (t: Touch): Pt => ({ x: t.clientX, y: t.clientY });

export function usePinchZoom(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let start: PinchStart | null = null, origin: Pt = { x: 0, y: 0 }, last: Pt[] = [], frame = 0;
    let pages: HTMLElement | null = null;
    const show = () => {
      frame = 0;
      if (!start || !pages || last.length < 2) return;
      const p = pinchAt(start, last[0], last[1], ZOOM_MIN, ZOOM_MAX);
      const t = pinchTransform(origin, p.from, p.to, p.scale);
      pages.style.transform = `translate(${t.x}px, ${t.y}px) scale(${p.scale})`;
    };
    const finish = () => {
      if (!start) return;
      cancelAnimationFrame(frame); frame = 0;
      const p = last.length >= 2 ? pinchAt(start, last[0], last[1], ZOOM_MIN, ZOOM_MAX) : null;
      start = null;
      if (pages) { pages.style.transform = ''; pages.style.transformOrigin = ''; pages.style.willChange = ''; }
      pages = null;
      if (!p) return;
      setZoom(p.zoom, p.from); // the content under the start centre stays there...
      el.scrollBy(p.from.x - p.to.x, p.from.y - p.to.y); // ...then follows the fingers' pan
    };
    const onStart = (e: TouchEvent) => {
      // not cancelable: the browser is already scrolling with the first finger, and keeps the gesture (a pan: the
      // viewer does not allow its pinch-zoom)
      if (e.touches.length !== 2 || start || !e.cancelable) return;
      e.preventDefault();
      pages = el.querySelector<HTMLElement>('.ui-pages');
      if (!pages) return;
      last = [pt(e.touches[0]), pt(e.touches[1])];
      start = { a: last[0], b: last[1], zoom: getState().ui.zoom };
      const r = pages.getBoundingClientRect();
      origin = { x: r.left, y: r.top };
      pages.style.transformOrigin = '0 0';
      pages.style.willChange = 'transform';
      pinchStarted(); // pages drop a drag or drawing the first finger began
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      if (e.cancelable) e.preventDefault();
      if (e.touches.length < 2) return;
      last = [pt(e.touches[0]), pt(e.touches[1])];
      if (!frame) frame = requestAnimationFrame(show);
    };
    const onEnd = (e: TouchEvent) => { if (start && e.touches.length < 2) finish(); };
    // Safari: gesture events come with a touch pinch (already handled above: only stop the page zoom) and with a
    // Mac trackpad pinch (no touches): that one zooms the app, as Ctrl+wheel does elsewhere.
    let gz = 0;
    const onGStart = (e: Event) => { e.preventDefault(); gz = getState().ui.zoom; };
    const onGChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (start || !g.scale || !gz) return;
      setZoom(gz * g.scale, g.clientX !== undefined && g.clientY !== undefined ? { x: g.clientX, y: g.clientY } : undefined);
    };
    const onGEnd = (e: Event) => { e.preventDefault(); gz = 0; };
    const opts = { passive: false, capture: true } as const;
    el.addEventListener('touchstart', onStart, opts);
    el.addEventListener('touchmove', onMove, opts);
    el.addEventListener('touchend', onEnd, opts);
    el.addEventListener('touchcancel', onEnd, opts);
    el.addEventListener('gesturestart', onGStart, opts);
    el.addEventListener('gesturechange', onGChange, opts);
    el.addEventListener('gestureend', onGEnd, opts);
    return () => {
      finish();
      el.removeEventListener('touchstart', onStart, opts);
      el.removeEventListener('touchmove', onMove, opts);
      el.removeEventListener('touchend', onEnd, opts);
      el.removeEventListener('touchcancel', onEnd, opts);
      el.removeEventListener('gesturestart', onGStart, opts);
      el.removeEventListener('gesturechange', onGChange, opts);
      el.removeEventListener('gestureend', onGEnd, opts);
    };
  }, [ref]);
}

const isEditable = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));

/** Keep the focused field or text editor in `ref` (the viewer) visible above the on-screen keyboard, and publish
 *  the keyboard's height as `--kb` on <html>. */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    // iOS zooms the whole page into a field whose text is under 16 px (most PDF form fields, the text editor);
    // maximum-scale stops that there and, on iOS only, still lets the user pinch-zoom the page
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    if (ios && meta && !/maximum-scale/.test(meta.content)) meta.content += ', maximum-scale=1';
    let timer = 0;
    const reveal = () => {
      const el = ref.current, f = document.activeElement;
      if (!el || !isEditable(f) || !el.contains(f)) return;
      const r = f.getBoundingClientRect(), v = el.getBoundingClientRect();
      const top = Math.max(v.top, vv ? vv.offsetTop : 0);
      const bottom = Math.min(v.bottom, vv ? vv.offsetTop + vv.height : window.innerHeight);
      const d = revealDelta(r.top, r.bottom, top, bottom, 24);
      if (d) el.scrollBy(0, d);
    };
    const onResize = () => {
      if (vv) {
        const kb = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
        root.style.setProperty('--kb', Math.round(kb) + 'px');
      }
      reveal();
    };
    // the keyboard is still sliding in when focus lands: look again once it settled
    const onFocus = () => { clearTimeout(timer); timer = window.setTimeout(reveal, 350); };
    vv?.addEventListener('resize', onResize);
    vv?.addEventListener('scroll', onResize);
    document.addEventListener('focusin', onFocus);
    return () => {
      clearTimeout(timer);
      vv?.removeEventListener('resize', onResize);
      vv?.removeEventListener('scroll', onResize);
      document.removeEventListener('focusin', onFocus);
      root.style.removeProperty('--kb');
    };
  }, [ref]);
}

export const useTouchPrefs = (): TouchPrefs => useSyncExternalStore(subscribeTouchPrefs, touchPrefs, touchPrefs);

function mediaStore(query: string) {
  const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query) : null;
  return {
    sub: (f: () => void) => { mq?.addEventListener('change', f); return () => mq?.removeEventListener('change', f); },
    get: () => !!mq?.matches,
  };
}
/** Some pointer of the device is a finger (a tablet, or a touch laptop: shows the touch-only switches). */
const coarse = mediaStore('(any-pointer: coarse)');
export const useCoarse = () => useSyncExternalStore(coarse.sub, coarse.get, coarse.get);
/** The sidebar is a drawer over the viewer below this width (styles/shell.css uses the same number). */
export const narrow = mediaStore('(max-width: 799px)');
export const useNarrow = () => useSyncExternalStore(narrow.sub, narrow.get, narrow.get);
